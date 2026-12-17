import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DreamHandoffIngestResult,
  DreamHandoffOutput,
  DreamHandoffPayload,
  DreamRunStatus,
  DreamScanInboxResult,
  ReviewCategoryCode,
  ReviewOperationCode,
  ToneCode,
} from '../../../contracts';
import type { DataDb } from '../../storage/data-db';
import { StorageError } from '../../storage/errors';
import { resolveCaptureAssetId } from './frontmatter-discovery';

const ALLOWED_OPERATIONS = new Set<ReviewOperationCode>([
  'create_task',
  'update_memory',
  'append_note',
  'digest_capture',
  'update_goal',
  'general',
]);

const ALLOWED_CATEGORIES = new Set<ReviewCategoryCode>([
  'memory',
  'knowledge',
  'goal',
  'task',
  'capture',
]);

const ALLOWED_TONES = new Set<ToneCode>(['sage', 'amber', 'slate', 'stone', 'violet']);

export function assertSafeRelativeVaultPath(rawPath: string, label: string): string {
  if (typeof rawPath !== 'string') {
    throw new StorageError('HANDOFF_INVALID_PATH', `${label} 必须是相对路径字符串`);
  }
  const normalized = rawPath.replaceAll('\\', '/').trim();
  if (!normalized || normalized.includes('\0')) {
    throw new StorageError('HANDOFF_INVALID_PATH', `${label} 路径不能为空或包含非法字符`);
  }
  if (path.isAbsolute(normalized) || normalized.startsWith('/')) {
    throw new StorageError('HANDOFF_INVALID_PATH', `${label} 不允许绝对路径：${normalized}`);
  }
  const parts = normalized.split('/');
  if (parts.some((p) => p === '..' || p === '.')) {
    throw new StorageError('HANDOFF_PATH_TRAVERSAL', `${label} 禁止路径穿越：${normalized}`);
  }
  if (parts[0] === '.ark' || parts[0] === '.git') {
    throw new StorageError('HANDOFF_FORBIDDEN_PATH', `${label} 禁止指向系统目录：${normalized}`);
  }
  return normalized;
}

function inferCategoryForOperation(op: ReviewOperationCode): ReviewCategoryCode {
  if (op === 'update_memory') return 'memory';
  if (op === 'create_task') return 'task';
  if (op === 'digest_capture') return 'capture';
  if (op === 'update_goal') return 'goal';
  return 'knowledge';
}

function computeDedupeKey(
  operation: ReviewOperationCode,
  targetPath: string,
  targetSection: string,
  title: string,
): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([operation, targetPath.trim(), targetSection.trim(), title.trim().toLowerCase()]))
    .digest('hex')
    .slice(0, 24);
}

function normalizeSingleLightweightProposal(
  raw: Record<string, unknown>,
  fallbackSeed: string,
  index: number,
): DreamHandoffOutput {
  const opRaw = typeof raw.operation === 'string' && raw.operation.trim() ? raw.operation.trim() : 'general';
  const operation = (ALLOWED_OPERATIONS.has(opRaw as ReviewOperationCode)
    ? opRaw
    : 'general') as ReviewOperationCode;
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const beforeText =
    typeof raw.oldText === 'string'
      ? raw.oldText
      : typeof raw.beforeText === 'string'
        ? raw.beforeText
        : '';
  const suggestion =
    typeof raw.newText === 'string'
      ? raw.newText
      : typeof raw.suggestion === 'string'
        ? raw.suggestion
        : '';
  const targetPath = typeof raw.targetPath === 'string' ? raw.targetPath.trim() : undefined;
  const targetSection = typeof raw.targetSection === 'string' ? raw.targetSection.trim() : undefined;
  const evidence = typeof raw.evidence === 'string' ? raw.evidence.trim() : undefined;
  const expectedVersion = typeof raw.expectedVersion === 'string' ? raw.expectedVersion.trim() : undefined;
  const impactScope = typeof raw.impactScope === 'string' ? raw.impactScope.trim() : undefined;
  const basePayload =
    raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
      ? { ...(raw.payload as Record<string, unknown>) }
      : {};
  if (typeof raw.memoryChangeType === 'string' && raw.memoryChangeType.trim() && !basePayload.memoryChangeType) {
    basePayload.memoryChangeType = raw.memoryChangeType.trim();
  }
  if (typeof raw.priority === 'string' && raw.priority.trim() && !basePayload.priority) {
    basePayload.priority = raw.priority.trim();
  }
  if (typeof raw.projectName === 'string' && raw.projectName.trim() && !basePayload.projectName) {
    basePayload.projectName = raw.projectName.trim();
  }
  if (typeof raw.dueDate === 'string' && raw.dueDate.trim() && !basePayload.dueDate) {
    basePayload.dueDate = raw.dueDate.trim();
  }
  if (Array.isArray(raw.tags) && !basePayload.tags) {
    basePayload.tags = raw.tags;
  }
  const deterministicActionId =
    typeof raw.actionId === 'string' && raw.actionId.trim()
      ? raw.actionId.trim()
      : `prop_${crypto
          .createHash('sha256')
          .update(JSON.stringify([fallbackSeed, index, operation, targetPath ?? '', targetSection ?? '', title]))
          .digest('hex')
          .slice(0, 14)}`;

  return {
    kind: 'proposal',
    actionId: deterministicActionId,
    operation,
    categoryCode:
      typeof raw.categoryCode === 'string' && ALLOWED_CATEGORIES.has(raw.categoryCode as ReviewCategoryCode)
        ? (raw.categoryCode as ReviewCategoryCode)
        : undefined,
    title,
    beforeText,
    suggestion,
    evidence,
    targetPath,
    targetSection,
    expectedVersion,
    impactScope,
    payload: Object.keys(basePayload).length > 0 ? basePayload : undefined,
  };
}

/**
 * Supports BOTH:
 * 1. Lightweight zero-DB-ID proposal files under `.ark/proposals/*.json`
 *    (single proposal object OR `{ proposals: [...] }`, no workspaceId/runId/actionId required)
 * 2. Full Dream Schema v1 payloads (100% backward-compatible)
 */
function normalizePayloadInput(
  raw: unknown,
  currentWorkspaceId: string,
  options: { allowImplicitWorkspace?: boolean; sourceLabel?: string } = {},
): DreamHandoffPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new StorageError('HANDOFF_INVALID_JSON', '提案/交接文件根节点必须是 JSON 对象');
  }
  const obj = raw as Record<string, unknown>;

  // Full Schema v1 path (explicit schemaVersion or outputs array)
  if ('schemaVersion' in obj || Array.isArray(obj.outputs)) {
    const schemaVersion = obj.schemaVersion ?? (options.allowImplicitWorkspace ? 1 : undefined);
    if (schemaVersion !== 1) {
      throw new StorageError(
        'HANDOFF_UNSUPPORTED_SCHEMA',
        `不支持的协议版本：${String(obj.schemaVersion)}（仅支持 schemaVersion: 1）`,
      );
    }
    const workspaceId =
      typeof obj.workspaceId === 'string' && obj.workspaceId.trim()
        ? obj.workspaceId.trim()
        : options.allowImplicitWorkspace
          ? currentWorkspaceId
          : '';
    if (!workspaceId) {
      throw new StorageError('HANDOFF_MISSING_WORKSPACE', '交接包缺少 workspaceId');
    }
    const runId =
      typeof obj.runId === 'string' && obj.runId.trim()
        ? obj.runId.trim()
        : options.allowImplicitWorkspace
          ? `run_${crypto
              .createHash('sha256')
              .update(options.sourceLabel || JSON.stringify(obj))
              .digest('hex')
              .slice(0, 12)}`
          : '';
    if (!runId) {
      throw new StorageError('HANDOFF_MISSING_RUN_ID', '交接包缺少 runId');
    }
    const attempt =
      obj.attempt === undefined && options.allowImplicitWorkspace ? 1 : (obj.attempt as number);
    if (!Number.isSafeInteger(attempt) || attempt < 1) {
      throw new StorageError('HANDOFF_INVALID_ATTEMPT', '交接包 attempt 必须是正整数');
    }
    if (!Array.isArray(obj.outputs)) {
      throw new StorageError('HANDOFF_INVALID_OUTPUTS', '交接包 outputs 必须是数组');
    }
    return {
      ...(obj as unknown as DreamHandoffPayload),
      schemaVersion: 1,
      workspaceId,
      runId,
      attempt,
    };
  }

  // Lightweight zero-DB-ID proposal path: `{ proposals: [...] }` or single `{ title, operation, ... }`
  const rawList = Array.isArray(obj.proposals)
    ? obj.proposals
    : Array.isArray(obj.items)
      ? obj.items
      : typeof obj.title === 'string'
        ? [obj]
        : null;

  if (!rawList || rawList.length === 0) {
    throw new StorageError('HANDOFF_INVALID_JSON', '轻量提案文件须包含 title 或非空 proposals 数组');
  }

  const workspaceId =
    typeof obj.workspaceId === 'string' && obj.workspaceId.trim()
      ? obj.workspaceId.trim()
      : currentWorkspaceId;
  const seed = options.sourceLabel || JSON.stringify(rawList);
  const runId =
    typeof obj.runId === 'string' && obj.runId.trim()
      ? obj.runId.trim()
      : `prop_run_${crypto.createHash('sha256').update(seed).digest('hex').slice(0, 12)}`;

  const outputs: DreamHandoffOutput[] = rawList.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new StorageError('HANDOFF_INVALID_PROPOSAL', `proposals[${idx}] 必须是对象`);
    }
    return normalizeSingleLightweightProposal(entry as Record<string, unknown>, seed, idx);
  });

  return {
    schemaVersion: 1,
    workspaceId,
    runId,
    attempt: 1,
    actor: typeof obj.actor === 'string' && obj.actor.trim() ? obj.actor.trim() : 'agent',
    skillName: typeof obj.skillName === 'string' && obj.skillName.trim() ? obj.skillName.trim() : 'oneark-dream',
    ruleVersion: 'v1',
    summary: typeof obj.summary === 'string' ? obj.summary.trim() : undefined,
    outputs,
  };
}

export function ingestHandoffPayload(
  dataDb: DataDb,
  rawPayload: unknown,
  options: { allowImplicitWorkspace?: boolean; sourceLabel?: string } = {},
): DreamHandoffIngestResult {
  const currentWorkspaceId = dataDb.getWorkspaceId();
  const payload = normalizePayloadInput(rawPayload, currentWorkspaceId, options);
  if (!currentWorkspaceId || payload.workspaceId.trim() !== currentWorkspaceId) {
    throw new StorageError(
      'HANDOFF_WORKSPACE_MISMATCH',
      `工作空间不匹配（期望 ${currentWorkspaceId}，收到 ${payload.workspaceId}），已拒绝导入。`,
    );
  }

  const runId = payload.runId.trim();
  const attempt = payload.attempt;
  const actor = (payload.actor ?? 'agent').trim() || 'agent';
  const skillName = (payload.skillName ?? 'dream-default').trim() || 'dream-default';
  const ruleVersion = (payload.ruleVersion ?? 'v1').trim() || 'v1';

  // Reject stale/late attempt from an already-superseded runner
  const priorRun = dataDb.dream.getDreamRun(runId);
  if (priorRun && attempt < priorRun.attempt) {
    throw new StorageError(
      'HANDOFF_STALE_ATTEMPT',
      `运行 ${runId} 已接受更新的尝试编号 (#${priorRun.attempt})，已拒收迟到结果 (#${attempt})。`,
    );
  }

  // Pre-validate every output before opening transaction so invalid packages leave zero partial state
  const validatedOutputs: DreamHandoffOutput[] = [];
  for (let i = 0; i < payload.outputs.length; i++) {
    const out = payload.outputs[i];
    if (!out || typeof out !== 'object' || typeof out.kind !== 'string') {
      throw new StorageError('HANDOFF_INVALID_OUTPUT', `outputs[${i}] 缺少有效 kind`);
    }
    if (out.kind === 'artifact') {
      assertSafeRelativeVaultPath(out.path, `outputs[${i}].path`);
      validatedOutputs.push(out);
    } else if (out.kind === 'proposal') {
      if (typeof out.actionId !== 'string' || !out.actionId.trim()) {
        throw new StorageError('HANDOFF_MISSING_ACTION_ID', `outputs[${i}] 提案缺少 actionId`);
      }
      if (!ALLOWED_OPERATIONS.has(out.operation)) {
        throw new StorageError('HANDOFF_INVALID_OPERATION', `不支持的提案操作：${String(out.operation)}`);
      }
      if (typeof out.title !== 'string' || !out.title.trim()) {
        throw new StorageError('HANDOFF_INVALID_PROPOSAL', `outputs[${i}] 提案缺少 title`);
      }
      if (out.targetPath) {
        assertSafeRelativeVaultPath(out.targetPath, `outputs[${i}].targetPath`);
      }
      validatedOutputs.push(out);
    } else if (out.kind === 'prompt_card') {
      if (typeof out.questionId !== 'string' || !out.questionId.trim() || typeof out.text !== 'string' || !out.text.trim()) {
        throw new StorageError('HANDOFF_INVALID_PROMPT_CARD', `outputs[${i}] 问题卡缺少 questionId 或 text`);
      }
      validatedOutputs.push(out);
    } else if (out.kind === 'capture_digest') {
      const captureRef =
        (typeof out.captureAssetId === 'string' && out.captureAssetId.trim()) ||
        (typeof (out as { capturePath?: unknown }).capturePath === 'string'
          ? String((out as { capturePath?: string }).capturePath).trim()
          : '');
      if (!captureRef) {
        throw new StorageError('HANDOFF_INVALID_DIGEST', `outputs[${i}] 随手记归纳缺少 captureAssetId 或 capturePath`);
      }
      assertSafeRelativeVaultPath(out.targetDocPath, `outputs[${i}].targetDocPath`);
      validatedOutputs.push({ ...out, captureAssetId: captureRef });
    } else if (out.kind === 'activity') {
      if (typeof out.result !== 'string' || !out.result.trim()) {
        throw new StorageError('HANDOFF_INVALID_ACTIVITY', `outputs[${i}] 活动记录缺少 result`);
      }
      validatedOutputs.push(out);
    } else {
      throw new StorageError('HANDOFF_UNKNOWN_OUTPUT_KIND', `未知输出类型：${String((out as { kind: unknown }).kind)}`);
    }
  }

  const now = new Date().toISOString();
  const warnings: string[] = [];
  let acceptedArtifacts = 0;
  let acceptedProposals = 0;
  let skippedDuplicates = 0;
  let skippedRejected = 0;
  let captureDigests = 0;
  let promptCards = 0;

  const allActiveAssets = dataDb.listAllActiveAssets();
  const docsByRelPath = new Map(
    allActiveAssets.map((d) => [d.relPath.replaceAll('\\', '/'), d.assetId]),
  );

  const actionToReviewId = new Map<string, string>();

  const runStatus: DreamRunStatus =
    payload.failedSources && payload.failedSources.length > 0
      ? 'partial'
      : payload.status && ['running', 'completed', 'partial', 'failed'].includes(payload.status)
        ? payload.status
        : 'completed';

  dataDb.transaction(() => {
    for (const out of validatedOutputs) {
      if (out.kind === 'artifact') {
        const safeRel = assertSafeRelativeVaultPath(out.path, 'artifact.path');
        const targetDocId = docsByRelPath.get(safeRel) ?? out.assetId ?? '';
        const artifactId =
          (out.assetId && out.assetId.trim()) ||
          `art_${crypto.createHash('sha256').update(`${runId}:${safeRel}`).digest('hex').slice(0, 12)}`;
        const sourceIds = Array.isArray(out.sourceIds)
          ? out.sourceIds
          : out.sourceId
            ? [out.sourceId]
            : [];
        const toneCode: ToneCode = out.toneCode && ALLOWED_TONES.has(out.toneCode) ? out.toneCode : 'sage';
        const title = out.title?.trim() || path.basename(safeRel, path.extname(safeRel));
        const subtitle = out.subtitle?.trim() || safeRel;
        const inserted = dataDb.dream.upsertArtifact({
          artifactId,
          title,
          subtitle,
          iconName: out.iconName?.trim() || 'star',
          toneCode,
          targetDocId,
          runId,
          relPath: safeRel,
          sourceIds,
          isAgentGenerated: true,
          now,
        });
        if (inserted) acceptedArtifacts++;
        else skippedDuplicates++;
      } else if (out.kind === 'proposal') {
        const actionId = out.actionId.trim();
        const existingByAction = dataDb.dream.getReviewByActionId(actionId);
        if (existingByAction) {
          actionToReviewId.set(actionId, existingByAction.reviewId);
          skippedDuplicates++;
          continue;
        }
        const safeTargetPath = out.targetPath ? assertSafeRelativeVaultPath(out.targetPath, 'proposal.targetPath') : '';
        const targetSection = out.targetSection?.trim() ?? '';
        const dedupeKey =
          out.dedupeKey?.trim() ||
          computeDedupeKey(out.operation, safeTargetPath, targetSection, out.title);
        if (dataDb.dream.hasRejectedDedupeKey(dedupeKey)) {
          skippedRejected++;
          warnings.push(`提案「${out.title.trim()}」曾被拒绝（dedupeKey=${dedupeKey}），已自动跳过。`);
          continue;
        }
        const categoryCode: ReviewCategoryCode =
          out.categoryCode && ALLOWED_CATEGORIES.has(out.categoryCode)
            ? out.categoryCode
            : inferCategoryForOperation(out.operation);
        const reviewId = `rev_${crypto.randomUUID().slice(0, 12)}`;
        const inserted = dataDb.dream.insertReview({
          reviewId,
          runId,
          actionId,
          operation: out.operation,
          categoryCode,
          title: out.title.trim(),
          suggestion: (out.suggestion ?? '').trim(),
          evidence: (out.evidence ?? (out.sourceId ? `来源：${out.sourceId}` : '')).trim(),
          beforeText: (out.beforeText ?? '').trim(),
          targetPath: safeTargetPath,
          targetSection,
          expectedVersion: (out.expectedVersion ?? '').trim(),
          impactScope: (out.impactScope ?? safeTargetPath).trim(),
          payloadJson: JSON.stringify(out.payload ?? {}),
          dedupeKey,
          now,
        });
        actionToReviewId.set(actionId, inserted.reviewId);
        acceptedProposals++;
      } else if (out.kind === 'prompt_card') {
        const inserted = dataDb.dream.upsertPromptCard({
          questionId: out.questionId.trim(),
          runId,
          text: out.text.trim(),
          contextHint: (out.contextHint ?? '').trim(),
          now,
        });
        if (inserted) promptCards++;
        else skippedDuplicates++;
      } else if (out.kind === 'capture_digest') {
        const safeTarget = assertSafeRelativeVaultPath(out.targetDocPath, 'capture_digest.targetDocPath');
        const resolvedCaptureId = resolveCaptureAssetId(allActiveAssets, out.captureAssetId) || out.captureAssetId.trim();
        const digestId =
          out.digestId?.trim() ||
          `dig_${crypto.createHash('sha256').update(`${resolvedCaptureId}:${safeTarget}`).digest('hex').slice(0, 12)}`;
        const reviewId = out.reviewActionId
          ? (actionToReviewId.get(out.reviewActionId) ??
            dataDb.dream.getReviewByActionId(out.reviewActionId)?.reviewId ??
            '')
          : '';
        const inserted = dataDb.dream.upsertCaptureDigest({
          digestId,
          captureAssetId: resolvedCaptureId,
          targetDocPath: safeTarget,
          summary: out.summary.trim(),
          diffSummary: (out.diffSummary ?? '').trim(),
          reviewId,
          now,
        });
        if (inserted) captureDigests++;
        else skippedDuplicates++;
      } else if (out.kind === 'activity') {
        dataDb.appendActivity({
          actor,
          action: `dream_${out.result.trim()}`,
          targetId: out.assetId?.trim() || runId,
          payload: out.detail ? { detail: out.detail, runId } : { runId },
        });
      }
    }

    // Persist incremental source ledger (failed sources stay retryable; succeeded sources advance)
    const failedMap = new Map<string, { sourceVersion: string; reason: string }>();
    for (const f of payload.failedSources ?? []) {
      if (f && typeof f.sourceId === 'string' && f.sourceId.trim()) {
        failedMap.set(f.sourceId.trim(), {
          sourceVersion: f.sourceVersion || '',
          reason: f.reason || 'step_failed',
        });
      }
    }

    const sourceVersions = payload.sourceVersions ?? {};
    let processedSourceCount = 0;
    for (const [sourceId, sourceVersion] of Object.entries(sourceVersions)) {
      if (!sourceId.trim()) continue;
      const failInfo = failedMap.get(sourceId);
      if (failInfo) {
        dataDb.dream.upsertProcessedSource({
          sourceId,
          skillName,
          ruleVersion,
          sourceVersion: failInfo.sourceVersion || String(sourceVersion),
          runId,
          status: 'failed',
          errorMessage: failInfo.reason,
          updatedAt: now,
        });
      } else {
        processedSourceCount++;
        dataDb.dream.upsertProcessedSource({
          sourceId,
          skillName,
          ruleVersion,
          sourceVersion: String(sourceVersion),
          runId,
          status: 'succeeded',
          errorMessage: '',
          updatedAt: now,
        });
      }
    }
    for (const [sourceId, failInfo] of failedMap.entries()) {
      if (!(sourceId in sourceVersions)) {
        dataDb.dream.upsertProcessedSource({
          sourceId,
          skillName,
          ruleVersion,
          sourceVersion: failInfo.sourceVersion || 'unknown',
          runId,
          status: 'failed',
          errorMessage: failInfo.reason,
          updatedAt: now,
        });
      }
    }

    dataDb.dream.upsertDreamRun({
      runId,
      attempt,
      actor,
      status: runStatus,
      summary:
        payload.summary?.trim() ||
        `产物 ${acceptedArtifacts} 份 · 提案 ${acceptedProposals} 条${failedMap.size ? ` · 待重试 ${failedMap.size} 项` : ''}`,
      errorMessage: payload.errorMessage?.trim() ?? '',
      sourceVersions,
      processedCount: processedSourceCount,
      skippedCount: skippedDuplicates + skippedRejected,
      failedCount: failedMap.size,
      artifactCount: (priorRun?.artifactCount ?? 0) + acceptedArtifacts,
      proposalCount: (priorRun?.proposalCount ?? 0) + acceptedProposals,
      startedAt: priorRun?.startedAt ?? now,
      finishedAt: now,
      createdAt: priorRun?.createdAt ?? now,
    });

    dataDb.appendActivity({
      actor,
      action: 'dream_handoff_ingested',
      targetId: runId,
      payload: {
        attempt,
        status: runStatus,
        acceptedArtifacts,
        acceptedProposals,
        skippedDuplicates,
        skippedRejected,
        failedCount: failedMap.size,
      },
    });
  });

  return {
    runId,
    attempt,
    status: runStatus,
    acceptedArtifacts,
    acceptedProposals,
    skippedDuplicates,
    skippedRejected,
    captureDigests,
    promptCards,
    warnings,
  };
}

export function getProposalDirs(vaultRoot: string): {
  root: string;
  inbox: string;
  processed: string;
  failed: string;
} {
  const root = path.join(vaultRoot, '.ark', 'proposals');
  return {
    root,
    inbox: root,
    processed: path.join(root, 'processed'),
    failed: path.join(root, 'failed'),
  };
}

export function getHandoffDirs(vaultRoot: string): {
  root: string;
  inbox: string;
  processed: string;
  failed: string;
} {
  const root = path.join(vaultRoot, '.ark', 'handoff');
  return {
    root,
    inbox: path.join(root, 'inbox'),
    processed: path.join(root, 'processed'),
    failed: path.join(root, 'failed'),
  };
}

function listPendingJsonInDir(dirPath: string): string[] {
  if (!dirPath || !fs.existsSync(dirPath)) return [];
  try {
    return fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((ent) => ent.isFile() && ent.name.toLowerCase().endsWith('.json') && !ent.name.startsWith('.'))
      .map((ent) => ent.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

export function countHandoffInbox(vaultRoot: string): number {
  if (!vaultRoot) return 0;
  return (
    listPendingJsonInDir(getProposalDirs(vaultRoot).inbox).length +
    listPendingJsonInDir(getHandoffDirs(vaultRoot).inbox).length
  );
}

function scanSingleQueueDir(
  dataDb: DataDb,
  dirs: { inbox: string; processed: string; failed: string },
  allowImplicitWorkspace: boolean,
  acc: {
    scannedFiles: number;
    processedFiles: number;
    failedFiles: number;
    results: DreamHandoffIngestResult[];
    errors: Array<{ fileName: string; code: string; message: string }>;
  },
): void {
  const entries = listPendingJsonInDir(dirs.inbox);
  if (entries.length === 0) return;
  fs.mkdirSync(dirs.processed, { recursive: true, mode: 0o700 });
  fs.mkdirSync(dirs.failed, { recursive: true, mode: 0o700 });
  acc.scannedFiles += entries.length;

  for (const fileName of entries) {
    const srcPath = path.join(dirs.inbox, fileName);
    const stamp = `${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
    try {
      const rawText = fs.readFileSync(srcPath, 'utf-8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch (err) {
        throw new StorageError(
          'HANDOFF_PARSE_ERROR',
          `JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const res = ingestHandoffPayload(dataDb, parsed, {
        allowImplicitWorkspace,
        sourceLabel: `${fileName}:${rawText}`,
      });
      acc.results.push(res);
      acc.processedFiles++;
      fs.renameSync(srcPath, path.join(dirs.processed, `${stamp}-${fileName}`));
    } catch (err) {
      acc.failedFiles++;
      const code = err instanceof StorageError ? err.code : 'HANDOFF_FAILED';
      const message = err instanceof Error ? err.message : String(err);
      acc.errors.push({ fileName, code, message });
      const failedTarget = path.join(dirs.failed, `${stamp}-${fileName}`);
      try {
        fs.renameSync(srcPath, failedTarget);
        fs.writeFileSync(
          `${failedTarget}.error.json`,
          JSON.stringify({ fileName, code, message, failedAt: new Date().toISOString() }, null, 2),
          { mode: 0o600 },
        );
      } catch {
        // Ignore archival error to keep scanning remaining files
      }
    }
  }
}

export function scanHandoffInbox(dataDb: DataDb, vaultRoot: string): DreamScanInboxResult {
  const propDirs = getProposalDirs(vaultRoot);
  fs.mkdirSync(propDirs.inbox, { recursive: true, mode: 0o700 });

  const acc: DreamScanInboxResult = {
    scannedFiles: 0,
    processedFiles: 0,
    failedFiles: 0,
    results: [],
    errors: [],
  };

  // Primary lightweight queue: .ark/proposals/*.json (zero DB IDs required)
  scanSingleQueueDir(dataDb, propDirs, true, acc);
  // Backward-compatible legacy queue: .ark/handoff/inbox/*.json
  const legacyDirs = getHandoffDirs(vaultRoot);
  if (fs.existsSync(legacyDirs.inbox)) {
    scanSingleQueueDir(dataDb, legacyDirs, false, acc);
  }

  return acc;
}

export function importHandoffFile(
  dataDb: DataDb,
  vaultRoot: string,
  filePath: string,
): DreamHandoffIngestResult {
  const rawText = fs.readFileSync(filePath, 'utf-8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new StorageError(
      'HANDOFF_PARSE_ERROR',
      `提案 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const result = ingestHandoffPayload(dataDb, parsed, {
    allowImplicitWorkspace: true,
    sourceLabel: `${path.basename(filePath)}:${rawText}`,
  });
  try {
    const dirs = getProposalDirs(vaultRoot);
    fs.mkdirSync(dirs.processed, { recursive: true, mode: 0o700 });
    const base = path.basename(filePath);
    fs.copyFileSync(filePath, path.join(dirs.processed, `${Date.now()}-imported-${base}`));
  } catch {
    // Non-fatal archival failure for manual import
  }
  return result;
}
