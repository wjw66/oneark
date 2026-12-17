import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WorkspaceStore } from '../../dist/core/workspace/store.js';
import { DATA_SCHEMA_VERSION } from '../../dist/core/storage/migrations.js';

function mkTempVault() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-dream-m2-'));
  fs.mkdirSync(path.join(root, '01-personal'), { recursive: true });
  fs.mkdirSync(path.join(root, '02-areas/tech'), { recursive: true });
  fs.mkdirSync(path.join(root, '03-projects/alpha'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '01-personal/语义记忆.md'),
    '# 语义记忆\n\n## 核心判断\n\n原始判断：优先本地单体架构。\n\n## 协作偏好\n\n回复需结论先行。\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(root, '02-areas/tech/doc-a.md'),
    '# 文档 A\n\n内容未变化。\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(root, '02-areas/tech/doc-b.md'),
    '# 文档 B\n\n这是新增素材。\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(root, '03-projects/alpha/report-e.md'),
    '# Agent 汇总报告 E\n\n由外部 Agent 自动生成。\n',
    'utf8',
  );
  return root;
}

function sha256(s) {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}

test('Migration from Schema v11 creates a verified backup and preserves business rows', () => {
  const root = mkTempVault();
  try {
    const store = new WorkspaceStore();
    store.open(root, { mode: 'real' });
    const todo = store.createTodo({ title: 'keep-across-v12' });
    store.close();

    // Simulate an existing v11 database by downgrading schema_version marker to 11
    const dbPath = path.join(root, '.ark', 'data.db');
    const raw = new DatabaseSync(dbPath);
    raw.prepare("UPDATE workspace_meta SET value = '11' WHERE key = 'schema_version'").run();
    raw.close();

    const reopened = new WorkspaceStore();
    reopened.open(root, { mode: 'real' });
    assert.equal(reopened.getDataDb().getSchemaVersion(), DATA_SCHEMA_VERSION);
    assert.equal(reopened.getDataDb().getTodoById(todo.taskId)?.title, 'keep-across-v12');

    const backupsDir = path.join(root, '.ark', 'backups');
    const backups = fs.readdirSync(backupsDir);
    assert.ok(backups.some((file) => file.startsWith(`pre-v${DATA_SCHEMA_VERSION}-`) && file.endsWith('.db')));
    reopened.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('M2-01 US1: handoff validation guards (cross-workspace, traversal, stale attempt) and inbox archival', () => {
  const root = mkTempVault();
  const store = new WorkspaceStore();
  try {
    store.open(root, { mode: 'real' });
    const wsId = store.getHealth().workspaceId;
    const inboxDir = path.join(root, '.ark', 'handoff', 'inbox');
    fs.mkdirSync(inboxDir, { recursive: true });

    // 1. Cross-workspace package -> failed
    fs.writeFileSync(
      path.join(inboxDir, '01-wrong-ws.json'),
      JSON.stringify({ schemaVersion: 1, workspaceId: 'ws_other', runId: 'r-bad-1', attempt: 1, outputs: [] }),
    );
    // 2. Path traversal package -> failed
    fs.writeFileSync(
      path.join(inboxDir, '02-traversal.json'),
      JSON.stringify({
        schemaVersion: 1,
        workspaceId: wsId,
        runId: 'r-bad-2',
        attempt: 1,
        outputs: [{ kind: 'artifact', path: '../escape.md' }],
      }),
    );
    // 3. Valid package (attempt 2) -> succeeded
    fs.writeFileSync(
      path.join(inboxDir, '03-valid.json'),
      JSON.stringify({
        schemaVersion: 1,
        workspaceId: wsId,
        runId: 'run-01',
        attempt: 2,
        summary: '完成选型整理',
        outputs: [
          {
            kind: 'artifact',
            assetId: 'art-e',
            path: '03-projects/alpha/report-e.md',
            title: 'Agent 汇总报告 E',
          },
          {
            kind: 'proposal',
            actionId: 'act-task-1',
            operation: 'create_task',
            title: '验证外部 Agent 回传结果',
            suggestion: '在真库验证一次回传并复核',
            evidence: '来自 run-01',
            payload: { priority: 'P1', projectName: 'alpha' },
          },
          {
            kind: 'prompt_card',
            questionId: 'q-01',
            text: '放弃常驻服务的主要限制是什么？',
          },
        ],
      }),
    );

    const scanRes = store.scanDreamHandoffInbox();
    assert.equal(scanRes.scannedFiles, 3);
    assert.equal(scanRes.processedFiles, 1);
    assert.equal(scanRes.failedFiles, 2);
    assert.equal(scanRes.errors.length, 2);
    assert.equal(scanRes.results[0].acceptedArtifacts, 1);
    assert.equal(scanRes.results[0].acceptedProposals, 1);
    assert.equal(scanRes.results[0].promptCards, 1);

    // Failed files moved to failed/ with .error.json sidecars
    const failedFiles = fs.readdirSync(path.join(root, '.ark', 'handoff', 'failed'));
    assert.ok(failedFiles.some((f) => f.endsWith('.error.json')));
    assert.equal(fs.readdirSync(inboxDir).length, 0);

    // Late/stale attempt (attempt 1 < already accepted attempt 2) must be rejected
    assert.throws(
      () =>
        store.ingestDreamHandoff({
          schemaVersion: 1,
          workspaceId: wsId,
          runId: 'run-01',
          attempt: 1,
          outputs: [],
        }),
      (err) => err.code === 'HANDOFF_STALE_ATTEMPT',
    );

    // Replay same actionId -> 0 duplicates
    const replay = store.ingestDreamHandoff({
      schemaVersion: 1,
      workspaceId: wsId,
      runId: 'run-01',
      attempt: 2,
      outputs: [
        {
          kind: 'proposal',
          actionId: 'act-task-1',
          operation: 'create_task',
          title: '验证外部 Agent 回传结果',
          suggestion: '在真库验证一次回传并复核',
        },
      ],
    });
    assert.equal(replay.acceptedProposals, 0);
    assert.equal(replay.skippedDuplicates, 1);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('M2-01 US1: Dream A-E incremental manifest skips unchanged & Agent artifacts and retries only failed step', () => {
  const root = mkTempVault();
  const store = new WorkspaceStore();
  try {
    store.open(root, { mode: 'real' });
    const wsId = store.getHealth().workspaceId;
    const docs = store.getDataDb().listDiskAssets();
    const docA = docs.find((d) => d.relPath.endsWith('doc-a.md'));
    const docB = docs.find((d) => d.relPath.endsWith('doc-b.md'));
    const docE = docs.find((d) => d.relPath.endsWith('report-e.md'));
    assert.ok(docA && docB && docE);

    // Mark A succeeded, B failed, E as agent-generated artifact
    store.ingestDreamHandoff({
      schemaVersion: 1,
      workspaceId: wsId,
      runId: 'run-ae-1',
      attempt: 1,
      skillName: 'work-capture',
      ruleVersion: 'v1',
      sourceVersions: {
        [docA.assetId]: docA.fingerprint,
        [docB.assetId]: docB.fingerprint,
      },
      failedSources: [{ sourceId: docB.assetId, sourceVersion: docB.fingerprint, reason: 'timeout' }],
      outputs: [{ kind: 'artifact', path: '03-projects/alpha/report-e.md', title: '报告 E' }],
    });

    // Add doc C (new) and modify doc A? No, keep A unchanged, add doc C
    fs.writeFileSync(path.join(root, '02-areas/tech/doc-c.md'), '# 文档 C\n\n新增内容\n', 'utf8');
    store.rescanVault();

    const manifest = store.getDreamIncrementalManifest({ skillName: 'work-capture', ruleVersion: 'v1' });
    const byPath = new Map(manifest.items.map((it) => [it.relPath, it]));

    assert.equal(byPath.has('02-areas/tech/doc-a.md'), false, 'Unchanged A must be skipped');
    assert.equal(byPath.has('03-projects/alpha/report-e.md'), false, 'Agent artifact E must not loop-ingest');
    assert.equal(byPath.get('02-areas/tech/doc-b.md')?.reason, 'retry_failed', 'Failed B must be retried');
    assert.equal(byPath.get('02-areas/tech/doc-c.md')?.reason, 'new', 'New C must be included');
    assert.ok(manifest.skippedUnchangedCount >= 1);
    assert.ok(manifest.skippedAgentGeneratedCount >= 1);
    assert.equal(manifest.retryCount, 1);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('M2-01 US2 & US3: accept, edit_accept, conflict protection, reject dedupe, defer/reopen, rollback & index rebuild', () => {
  const root = mkTempVault();
  const store = new WorkspaceStore();
  try {
    store.open(root, { mode: 'real' });
    const wsId = store.getHealth().workspaceId;
    const memRel = '01-personal/语义记忆.md';
    const memAbs = path.join(root, memRel);
    const origMem = fs.readFileSync(memAbs, 'utf8');
    const origHash = sha256(origMem);

    store.ingestDreamHandoff({
      schemaVersion: 1,
      workspaceId: wsId,
      runId: 'run-approve-1',
      attempt: 1,
      outputs: [
        {
          kind: 'proposal',
          actionId: 'act-mem-1',
          operation: 'update_memory',
          title: '更新核心判断：补充 M2 交接原则',
          suggestion: '最新判断：本地单体架构 + 文件交接协议，CLI/MCP 待核心稳定后薄封装。',
          beforeText: '原始判断：优先本地单体架构。',
          evidence: '来自 2026-12-16 讨论',
          targetPath: memRel,
          targetSection: '核心判断',
          expectedVersion: origHash,
          impactScope: memRel,
        },
        {
          kind: 'proposal',
          actionId: 'act-task-2',
          operation: 'create_task',
          title: '核对审批工作台体验',
          suggestion: '在真实个人库测试审批与回滚',
          payload: { priority: 'P1', projectName: 'OneArk' },
        },
        {
          kind: 'proposal',
          actionId: 'act-rej-1',
          operation: 'general',
          title: '不应采纳的噪音建议',
          suggestion: '这是一条要拒绝的建议',
          dedupeKey: 'noise-key-01',
        },
      ],
    });

    const pending = store.listAllReviews('pending');
    assert.equal(pending.length, 3);
    const memRev = pending.find((r) => r.actionId === 'act-mem-1');
    const taskRev = pending.find((r) => r.actionId === 'act-task-2');
    const rejRev = pending.find((r) => r.actionId === 'act-rej-1');

    // 1. Defer then reopen task review, then accept -> creates real todo
    store.decideReviewProposal({ reviewId: taskRev.reviewId, action: 'defer' });
    assert.equal(store.listAllReviews('deferred').length, 1);
    store.decideReviewProposal({ reviewId: taskRev.reviewId, action: 'reopen' });
    const taskRes = store.decideReviewProposal({ reviewId: taskRev.reviewId, action: 'accept' });
    assert.equal(taskRes.review.status, 'accepted');
    assert.ok(taskRes.appliedTaskId);
    assert.equal(store.getDataDb().getTodoById(taskRes.appliedTaskId)?.title, '核对审批工作台体验');

    // Rollback task proposal -> soft-deletes task
    const rolledTask = store.rollbackReviewProposal(taskRev.reviewId);
    assert.equal(rolledTask.status, 'rolled_back');
    assert.equal(store.getDataDb().getTodoById(taskRes.appliedTaskId), null);

    // 2. Edit & accept memory proposal -> writes file, updates FTS5 search, rollback restores exact original
    const memRes = store.decideReviewProposal({
      reviewId: memRev.reviewId,
      action: 'edit_accept',
      editedSuggestion: '人工修订判断：先稳 Core 与审批体验，再做薄封装 CLI。',
    });
    assert.equal(memRes.review.status, 'accepted');
    assert.equal(memRes.rollbackAvailable, true);
    const afterMem = fs.readFileSync(memAbs, 'utf8');
    assert.match(afterMem, /人工修订判断：先稳 Core 与审批体验/);
    assert.match(afterMem, /回复需结论先行/); // unrelated section preserved
    assert.ok(store.searchWorkbench('薄封装').docHits.length >= 1, 'FTS5 search must immediately find approved memory');

    const rolledMem = store.rollbackReviewProposal(memRev.reviewId);
    assert.equal(rolledMem.status, 'rolled_back');
    assert.equal(fs.readFileSync(memAbs, 'utf8'), origMem, 'Rollback must restore exact byte-for-byte original');

    // 3. Reject + dedupe suppression: re-ingesting same dedupeKey must NOT recreate pending review
    store.decideReviewProposal({ reviewId: rejRev.reviewId, action: 'reject', decisionNote: '无关噪音' });
    const retryNoise = store.ingestDreamHandoff({
      schemaVersion: 1,
      workspaceId: wsId,
      runId: 'run-approve-2',
      attempt: 1,
      outputs: [
        {
          kind: 'proposal',
          actionId: 'act-rej-2',
          operation: 'general',
          title: '不应采纳的噪音建议',
          suggestion: '再次生成',
          dedupeKey: 'noise-key-01',
        },
      ],
    });
    assert.equal(retryNoise.acceptedProposals, 0);
    assert.equal(retryNoise.skippedRejected, 1);

    // 4. Concurrency conflict guard: modify memory on disk before accepting stale proposal
    store.ingestDreamHandoff({
      schemaVersion: 1,
      workspaceId: wsId,
      runId: 'run-conflict-1',
      attempt: 1,
      outputs: [
        {
          kind: 'proposal',
          actionId: 'act-mem-conflict',
          operation: 'update_memory',
          title: '并发冲突提案',
          suggestion: '试图覆写已变段落',
          targetPath: memRel,
          targetSection: '核心判断',
          expectedVersion: origHash,
        },
      ],
    });
    const manualText = origMem.replace('优先本地单体架构', '用户刚手动修改的新结论');
    fs.writeFileSync(memAbs, manualText, 'utf8');
    const conflictTarget = store.listAllReviews('pending').find((r) => r.actionId === 'act-mem-conflict');
    const conflictRes = store.decideReviewProposal({ reviewId: conflictTarget.reviewId, action: 'accept' });
    assert.equal(conflictRes.review.status, 'conflict');
    assert.ok(conflictRes.conflictReason);
    assert.equal(fs.readFileSync(memAbs, 'utf8'), manualText, 'Conflict must NEVER overwrite user manual edits');

    // 5. Delete index.db and rebuild -> all Dream runs, reviews, activity survive
    store.close();
    fs.rmSync(path.join(root, '.ark', 'index.db'), { force: true });
    const restarted = new WorkspaceStore();
    restarted.open(root, { mode: 'real' });
    const actSnap = restarted.getDreamActivitySnapshot();
    assert.ok(actSnap.runs.length >= 3);
    assert.ok(restarted.listAllReviews('all').length >= 4);
    restarted.close();
  } finally {
    try { store.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});
