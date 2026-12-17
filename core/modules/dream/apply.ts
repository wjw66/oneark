import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ReviewDecisionInput,
  ReviewDecisionResult,
  TodoPriority,
  WorkbenchGoal,
  WorkbenchReview,
} from '../../../contracts';
import type { DataDb } from '../../storage/data-db';
import type { ReviewRowFull } from '../../storage/dream-repository';
import type { IndexDb } from '../../storage/index-db';
import { StorageError } from '../../storage/errors';
import { resolveVaultFilePath } from '../../vault/path';
import { executeTask } from '../tasks/service';
import { replaceMarkdownBlockLines } from '../memory/writer';
import { assertSafeRelativeVaultPath } from './handoff';

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

interface RollbackTaskPayload {
  kind: 'task';
  taskId: string;
}

interface RollbackFilePayload {
  kind: 'file';
  relPath: string;
  existed: boolean;
  previousHash: string;
  afterHash: string;
}

interface RollbackDigestPayload {
  kind: 'capture_digest';
  reviewId: string;
}

interface RollbackGoalPayload {
  kind: 'goal';
  previousGoal: WorkbenchGoal | null;
}

type RollbackPayload =
  | RollbackTaskPayload
  | RollbackFilePayload
  | RollbackDigestPayload
  | RollbackGoalPayload;

function reviewPayload(row: ReviewRowFull): Record<string, unknown> {
  try {
    return JSON.parse(row.payload_json || '{}') ?? {};
  } catch {
    return {};
  }
}

function legacyGoalValue(row: ReviewRowFull, previous: WorkbenchGoal | null, editedText: string): WorkbenchGoal {
  const payload = reviewPayload(row);
  return {
    title: (typeof payload.title === 'string' && payload.title.trim()) || previous?.title || row.title,
    stage: (typeof payload.stage === 'string' && payload.stage.trim()) || previous?.stage || '',
    nextStep: editedText || row.suggestion || previous?.nextStep || '',
    pendingNote: (typeof payload.pendingNote === 'string' ? payload.pendingNote : previous?.pendingNote) || '',
    linkedDocId: (typeof payload.linkedDocId === 'string' ? payload.linkedDocId : previous?.linkedDocId) || '',
  };
}

function findMarkdownSectionRange(
  content: string,
  sectionTitle: string,
): { startLine: number; endLine: number; headingLevel: 2 | 3; rawSlice: string } | null {
  const target = sectionTitle.trim().toLowerCase();
  if (!target) return null;
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{2,3})\s+(.+?)\s*$/);
    if (!m) continue;
    const level = m[1].length as 2 | 3;
    const headingText = m[2].trim().toLowerCase();
    if (headingText === target || headingText.includes(target)) {
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        const nextMatch = lines[j].match(/^(#{1,3})\s+/);
        if (nextMatch && nextMatch[1].length <= level) {
          end = j;
          break;
        }
      }
      return {
        startLine: i,
        endLine: end,
        headingLevel: level,
        rawSlice: lines.slice(i, end).join('\n'),
      };
    }
  }
  return null;
}

function saveRevisionBackup(vaultRoot: string, hash: string, content: string): void {
  const historyDir = path.join(vaultRoot, '.ark', 'revisions');
  fs.mkdirSync(historyDir, { recursive: true, mode: 0o700 });
  const backupPath = path.join(historyDir, `${hash}.md`);
  if (!fs.existsSync(backupPath)) {
    fs.writeFileSync(backupPath, content, { flag: 'wx', mode: 0o600 });
  }
  if (fs.readFileSync(backupPath, 'utf8') !== content) {
    throw new StorageError('REVISION_BACKUP_FAILED', '写入前原件快照校验失败，已终止写入。');
  }
}

function atomicWriteFile(absPath: string, content: string, mode = 0o644): void {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const tmpPath = path.join(path.dirname(absPath), `.oneark_rev_${crypto.randomUUID().slice(0, 8)}.tmp`);
  try {
    fs.writeFileSync(tmpPath, content, { flag: 'wx', mode });
    fs.renameSync(tmpPath, absPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

function syncUpdatedDocToDatabases(
  dataDb: DataDb,
  indexDb: IndexDb,
  relPath: string,
  content: string,
  absPath: string,
): void {
  const stat = fs.statSync(absPath);
  const normRel = relPath.replaceAll('\\', '/');
  const existing = dataDb.listDiskAssets().find((a) => a.relPath.replaceAll('\\', '/') === normRel);
  if (existing) {
    const updated = dataDb.updateDocBodyAndStats({
      assetId: existing.assetId,
      body: content,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
    });
    if (updated) {
      indexDb.upsertDocument({ ...updated, fileType: updated.fileTypeCode, category: updated.containerCode });
    }
  }
}

export function decideReviewProposal(params: {
  dataDb: DataDb;
  indexDb: IndexDb;
  vaultRoot: string;
  input: ReviewDecisionInput;
  onDiskChanged?: () => void;
}): ReviewDecisionResult {
  const { dataDb, indexDb, vaultRoot, input, onDiskChanged } = params;
  const row = dataDb.dream.getReviewRow(input.reviewId);
  if (!row) {
    throw new StorageError('REVIEW_NOT_FOUND', `未找到提案：${input.reviewId}`);
  }
  const now = new Date().toISOString();

  if (input.action === 'reject') {
    const updated = dataDb.transaction(() => {
      const next = dataDb.dream.updateReviewState(row.review_id, {
        status: 'rejected',
        decisionNote: input.decisionNote?.trim() ?? row.decision_note,
        decidedAt: now,
        now,
      });
      dataDb.dream.updateCaptureDigestByReviewId(row.review_id, 'dismissed', now);
      dataDb.appendActivity({
        actor: 'user',
        action: 'review_rejected',
        targetId: row.review_id,
        payload: { dedupeKey: row.dedupe_key || undefined, note: input.decisionNote?.trim() || undefined },
      });
      return next;
    });
    return { review: updated, rollbackAvailable: false };
  }

  if (input.action === 'defer') {
    const updated = dataDb.transaction(() => {
      const next = dataDb.dream.updateReviewState(row.review_id, {
        status: 'deferred',
        decisionNote: input.decisionNote?.trim() ?? row.decision_note,
        decidedAt: now,
        now,
      });
      dataDb.appendActivity({
        actor: 'user',
        action: 'review_deferred',
        targetId: row.review_id,
      });
      return next;
    });
    return { review: updated, rollbackAvailable: false };
  }

  if (input.action === 'reopen') {
    const updated = dataDb.transaction(() => {
      const next = dataDb.dream.updateReviewState(row.review_id, {
        status: 'pending',
        decisionNote: input.decisionNote?.trim() ?? row.decision_note,
        now,
      });
      dataDb.appendActivity({
        actor: 'user',
        action: 'review_reopened',
        targetId: row.review_id,
      });
      return next;
    });
    return { review: updated, rollbackAvailable: false };
  }

  // accept / edit_accept
  if (row.status === 'accepted') {
    return {
      review: dataDb.dream.getReviewById(row.review_id)!,
      rollbackAvailable: Boolean(row.rollback_json),
    };
  }

  const editedText =
    input.action === 'edit_accept' && typeof input.editedSuggestion === 'string' && input.editedSuggestion.trim()
      ? input.editedSuggestion.trim()
      : '';
  const effectiveText = editedText || row.suggestion;

  const payloadObj = reviewPayload(row);

  const operation = row.operation || 'general';
  let rollbackPayload: RollbackPayload | null = null;
  let appliedTaskId: string | undefined;
  let updatedRelPath: string | undefined;

  if (operation === 'create_task') {
    const taskTitle =
      editedText ||
      (typeof payloadObj.title === 'string' && payloadObj.title.trim()) ||
      row.title;
    const created = executeTask(
      dataDb,
      {
        workspaceId: dataDb.getWorkspaceId(),
        requestId: `review-apply:${row.review_id}`,
        actor: 'user',
      },
      'create-todo',
      {
        title: taskTitle,
        priority: (typeof payloadObj.priority === 'string' ? payloadObj.priority : 'P2') as TodoPriority,
        startDate: typeof payloadObj.startDate === 'string' ? payloadObj.startDate : undefined,
        dueDate: typeof payloadObj.dueDate === 'string' ? payloadObj.dueDate : undefined,
        projectName: typeof payloadObj.projectName === 'string' ? payloadObj.projectName : undefined,
        tags: Array.isArray(payloadObj.tags) ? payloadObj.tags.map(String) : undefined,
        description:
          (typeof payloadObj.description === 'string' && payloadObj.description) ||
          (row.evidence ? `${row.suggestion}\n\n来源依据：${row.evidence}` : row.suggestion),
      },
    );
    if ('taskId' in created) {
      appliedTaskId = created.taskId;
      rollbackPayload = { kind: 'task', taskId: created.taskId };
    }
  } else if (operation === 'update_memory' || operation === 'append_note') {
    if (dataDb.getMode() === 'real' && row.target_path) {
      const safeRel = assertSafeRelativeVaultPath(row.target_path, 'review.targetPath');
      if (!/\.(md|markdown|txt)$/i.test(safeRel)) {
        throw new StorageError('UNSUPPORTED_TARGET_FILE', `仅允许审批写入 Markdown/文本文件：${safeRel}`);
      }
      const absPath = resolveVaultFilePath(vaultRoot, safeRel);
      const existed = fs.existsSync(absPath);
      if (operation === 'update_memory' && !existed) {
        throw new StorageError('FILE_NOT_FOUND', `目标记忆文件不存在：${safeRel}`);
      }

      const original = existed ? fs.readFileSync(absPath, 'utf8') : '';
      const originalHash = sha256(original);
      const sectionRange = row.target_section ? findMarkdownSectionRange(original, row.target_section) : null;
      const sectionHash = sectionRange ? sha256(sectionRange.rawSlice) : '';

      // Optimistic concurrency guard: never clobber user edits made since proposal creation
      if (row.expected_version) {
        const matches =
          row.expected_version === originalHash ||
          (sectionHash && row.expected_version === sectionHash);
        if (!matches) {
          const conflictReason = `目标文件 ${safeRel}${row.target_section ? `（${row.target_section}）` : ''} 在审批期间已被修改，已保留建议内容供对照，未覆盖原件。`;
          const conflictReview = dataDb.transaction(() => {
            const next = dataDb.dream.updateReviewState(row.review_id, {
              status: 'conflict',
              editedSuggestion: editedText || row.edited_suggestion,
              decisionNote: conflictReason,
              now,
            });
            dataDb.appendActivity({
              actor: 'system',
              action: 'review_apply_conflict',
              targetId: row.review_id,
              payload: { targetPath: safeRel, expectedVersion: row.expected_version, actualHash: originalHash },
            });
            return next;
          });
          return {
            review: conflictReview,
            conflictReason,
            rollbackAvailable: false,
          };
        }
      }

      if (existed) {
        saveRevisionBackup(vaultRoot, originalHash, original);
      }

      let nextContent: string;
      const eol = original.includes('\r\n') ? '\r\n' : '\n';
      const beforeNeedle = (row.before_text ?? '').trim();
      const replaceWholeSection = Boolean(payloadObj.replaceWholeSection);

      if (operation === 'update_memory' && beforeNeedle && !replaceWholeSection) {
        // Precision local replacement: ONLY replace the exact matched snippet so sibling bullets
        // (e.g. financial boundaries, unrelated goals) in the same section are NEVER wiped!
        const scopeText = sectionRange ? sectionRange.rawSlice : original;
        const firstIdx = scopeText.indexOf(beforeNeedle);
        const lastIdx = firstIdx >= 0 ? scopeText.lastIndexOf(beforeNeedle) : -1;
        if (firstIdx < 0 || firstIdx !== lastIdx) {
          const conflictReason =
            firstIdx < 0
              ? `未能在 ${safeRel}${row.target_section ? `（${row.target_section}）` : ''} 中精确匹配待替换原文（可能已被手动修改），已保留建议内容供对照，未覆盖原件。`
              : `待替换原文在 ${safeRel} 中出现多处，为防止误替换已拦截，请对照手动调整。`;
          const conflictReview = dataDb.transaction(() => {
            const next = dataDb.dream.updateReviewState(row.review_id, {
              status: 'conflict',
              editedSuggestion: editedText || row.edited_suggestion,
              decisionNote: conflictReason,
              now,
            });
            dataDb.appendActivity({
              actor: 'system',
              action: 'review_apply_conflict',
              targetId: row.review_id,
              payload: { targetPath: safeRel, reason: firstIdx < 0 ? 'before_text_not_found' : 'before_text_ambiguous' },
            });
            return next;
          });
          return {
            review: conflictReview,
            conflictReason,
            rollbackAvailable: false,
          };
        }
        if (sectionRange) {
          const updatedSlice =
            scopeText.slice(0, firstIdx) + effectiveText + scopeText.slice(firstIdx + beforeNeedle.length);
          const lines = original.split(/\r?\n/);
          const beforeLines = lines.slice(0, sectionRange.startLine);
          const afterLines = lines.slice(sectionRange.endLine);
          nextContent = [...beforeLines, ...updatedSlice.split(/\r?\n/), ...afterLines].join(eol);
        } else {
          nextContent =
            original.slice(0, firstIdx) + effectiveText + original.slice(firstIdx + beforeNeedle.length);
        }
      } else if (operation === 'update_memory' && sectionRange && replaceWholeSection) {
        nextContent = replaceMarkdownBlockLines({
          sourceContent: original,
          startLine: sectionRange.startLine,
          endLine: sectionRange.endLine,
          headingLevel: sectionRange.headingLevel,
          newBody: effectiveText,
        });
      } else if (operation === 'update_memory' && sectionRange) {
        // Safe append to end of target section without clobbering existing bullets
        const lines = original.split(/\r?\n/);
        const sectionLines = lines.slice(sectionRange.startLine, sectionRange.endLine);
        while (sectionLines.length > 1 && sectionLines[sectionLines.length - 1].trim() === '') {
          sectionLines.pop();
        }
        const appended = [...sectionLines, '', ...effectiveText.split(/\r?\n/), ''];
        nextContent = [
          ...lines.slice(0, sectionRange.startLine),
          ...appended,
          ...lines.slice(sectionRange.endLine),
        ].join(eol);
      } else if (row.target_section) {
        const trimmed = original.replace(/\s+$/, '');
        const heading = `## ${row.target_section.trim()}`;
        nextContent = trimmed
          ? `${trimmed}${eol}${eol}${heading}${eol}${eol}${effectiveText}${eol}`
          : `${heading}${eol}${eol}${effectiveText}${eol}`;
      } else {
        const trimmed = original.replace(/\s+$/, '');
        nextContent = trimmed ? `${trimmed}${eol}${eol}${effectiveText}${eol}` : `${effectiveText}${eol}`;
      }

      const mode = existed ? fs.statSync(absPath).mode & 0o777 : 0o644;
      atomicWriteFile(absPath, nextContent, mode);
      const afterHash = sha256(nextContent);
      rollbackPayload = {
        kind: 'file',
        relPath: safeRel,
        existed,
        previousHash: originalHash,
        afterHash,
      };
      updatedRelPath = safeRel;
      syncUpdatedDocToDatabases(dataDb, indexDb, safeRel, nextContent, absPath);
      onDiskChanged?.();
    }
  } else if (operation === 'digest_capture') {
    rollbackPayload = { kind: 'capture_digest', reviewId: row.review_id };
  }

  const updated = dataDb.transaction(() => {
    if (operation === 'update_goal') {
      const previousGoal = dataDb.getSetting<WorkbenchGoal>('goal_summary');
      dataDb.setSetting('goal_summary', legacyGoalValue(row, previousGoal, editedText));
      rollbackPayload = { kind: 'goal', previousGoal };
    }
    const next = dataDb.dream.updateReviewState(row.review_id, {
      status: 'accepted',
      editedSuggestion: editedText,
      decisionNote: input.decisionNote?.trim() ?? '',
      decidedAt: now,
      appliedAt: now,
      rollbackJson: rollbackPayload ? JSON.stringify(rollbackPayload) : '',
      now,
    });
    if (operation === 'digest_capture') {
      dataDb.dream.updateCaptureDigestByReviewId(row.review_id, 'digested', now);
    }
    dataDb.appendActivity({
      actor: 'user',
      action: input.action === 'edit_accept' ? 'review_edit_accepted' : 'review_accepted',
      targetId: row.review_id,
      payload: {
        operation,
        appliedTaskId,
        updatedRelPath,
        rollbackAvailable: Boolean(rollbackPayload),
      },
    });
    return next;
  });

  return {
    review: updated,
    appliedTaskId,
    updatedRelPath,
    rollbackAvailable: Boolean(rollbackPayload),
  };
}

export function rollbackReviewProposal(params: {
  dataDb: DataDb;
  indexDb: IndexDb;
  vaultRoot: string;
  reviewId: string;
  onDiskChanged?: () => void;
}): WorkbenchReview {
  const { dataDb, indexDb, vaultRoot, reviewId, onDiskChanged } = params;
  const row = dataDb.dream.getReviewRow(reviewId);
  if (!row) {
    throw new StorageError('REVIEW_NOT_FOUND', `未找到提案：${reviewId}`);
  }
  if (row.status !== 'accepted' || !row.rollback_json) {
    throw new StorageError('ROLLBACK_UNAVAILABLE', '当前提案没有可撤销的变更快照。');
  }

  let rollback: RollbackPayload;
  try {
    rollback = JSON.parse(row.rollback_json) as RollbackPayload;
  } catch {
    throw new StorageError('ROLLBACK_CORRUPTED', '回滚快照格式异常，已停止操作以保护数据。');
  }

  const now = new Date().toISOString();

  if (rollback.kind === 'task') {
    const task = dataDb.getTodoById(rollback.taskId);
    if (task) {
      dataDb.deleteTodo(rollback.taskId, { keepSubtasks: false });
    }
  } else if (rollback.kind === 'file') {
    const absPath = resolveVaultFilePath(vaultRoot, rollback.relPath);
    if (!fs.existsSync(absPath)) {
      throw new StorageError('ROLLBACK_CONFLICT', `目标文件已不存在，无法自动回滚：${rollback.relPath}`);
    }
    const current = fs.readFileSync(absPath, 'utf8');
    if (sha256(current) !== rollback.afterHash) {
      throw new StorageError(
        'ROLLBACK_CONFLICT',
        `目标文件 ${rollback.relPath} 在批准后已被再次修改，为保护您的新内容已停止自动回滚。`,
      );
    }
    if (!rollback.existed) {
      fs.unlinkSync(absPath);
      onDiskChanged?.();
    } else {
      const backupPath = path.join(vaultRoot, '.ark', 'revisions', `${rollback.previousHash}.md`);
      if (!fs.existsSync(backupPath)) {
        throw new StorageError('ROLLBACK_SNAPSHOT_MISSING', '找不到写前快照文件，无法自动回滚。');
      }
      const prevContent = fs.readFileSync(backupPath, 'utf8');
      const mode = fs.statSync(absPath).mode & 0o777;
      atomicWriteFile(absPath, prevContent, mode);
      syncUpdatedDocToDatabases(dataDb, indexDb, rollback.relPath, prevContent, absPath);
      onDiskChanged?.();
    }
  } else if (rollback.kind === 'capture_digest') {
    dataDb.dream.updateCaptureDigestByReviewId(rollback.reviewId, 'pending_review', now);
  }

  return dataDb.transaction(() => {
    if (rollback.kind === 'goal') {
      const applied = legacyGoalValue(row, rollback.previousGoal, row.edited_suggestion);
      const current = dataDb.getSetting<WorkbenchGoal>('goal_summary');
      if (JSON.stringify(current) !== JSON.stringify(applied)) {
        throw new StorageError('ROLLBACK_CONFLICT', '目标摘要在批准后已有变化，请核对当前内容。');
      }
      if (rollback.previousGoal === null) dataDb.deleteSetting('goal_summary');
      else dataDb.setSetting('goal_summary', rollback.previousGoal);
    }
    const updated = dataDb.dream.updateReviewState(row.review_id, {
      status: 'rolled_back',
      rollbackJson: '',
      now,
    });
    dataDb.appendActivity({
      actor: 'user',
      action: 'review_rolled_back',
      targetId: row.review_id,
      payload: { kind: rollback.kind },
    });
    return updated;
  });
}
