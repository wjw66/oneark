import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceStore } from '../../dist/core/workspace/store.js';

function createTempVault() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-exp-replay-'));
  fs.mkdirSync(path.join(root, '01-personal'), { recursive: true });
  fs.mkdirSync(path.join(root, '02-areas/arch'), { recursive: true });
  fs.mkdirSync(path.join(root, '03-projects/oneark'), { recursive: true });
  return root;
}

test('EXP-002: duplicate claim, stale attempt takeover, cross-vault rejection & manual handoff recovery', () => {
  const rootA = createTempVault();
  const rootB = createTempVault();
  const storeA = new WorkspaceStore();
  const storeB = new WorkspaceStore();
  try {
    storeA.open(rootA, { mode: 'real' });
    storeB.open(rootB, { mode: 'real' });
    const wsA = storeA.getHealth().workspaceId;
    const wsB = storeB.getHealth().workspaceId;

    // Attempt 2 wins after worker 1 disconnected
    const winRes = storeA.ingestDreamHandoff({
      schemaVersion: 1,
      workspaceId: wsA,
      runId: 'exp002-claim-run',
      attempt: 2,
      actor: 'worker-2',
      outputs: [
        {
          kind: 'proposal',
          actionId: 'exp002-act-1',
          operation: 'create_task',
          title: '核对交接租约幂等',
          suggestion: '确认仅产生 1 份有效提案',
        },
      ],
    });
    assert.equal(winRes.acceptedProposals, 1);

    // Late arrival from worker 1 (attempt 1) is strictly rejected
    assert.throws(
      () =>
        storeA.ingestDreamHandoff({
          schemaVersion: 1,
          workspaceId: wsA,
          runId: 'exp002-claim-run',
          attempt: 1,
          actor: 'worker-1-late',
          outputs: [
            {
              kind: 'proposal',
              actionId: 'exp002-act-late',
              operation: 'create_task',
              title: '迟到重复提案',
              suggestion: '绝不应落库',
            },
          ],
        }),
      (err) => err.code === 'HANDOFF_STALE_ATTEMPT',
    );

    // Cross-workspace submission to vault B rejected with zero side effects
    assert.throws(
      () =>
        storeB.ingestDreamHandoff({
          schemaVersion: 1,
          workspaceId: wsA,
          runId: 'exp002-cross',
          attempt: 1,
          outputs: [{ kind: 'proposal', actionId: 'cross-1', operation: 'general', title: '越界', suggestion: 'x' }],
        }),
      (err) => err.code === 'HANDOFF_WORKSPACE_MISMATCH',
    );
    assert.equal(storeB.listAllReviews('all').length, 0);

    // Manual file handoff recovery works cleanly on vault B
    const manualFile = path.join(rootB, 'manual-handoff.json');
    fs.writeFileSync(
      manualFile,
      JSON.stringify({
        schemaVersion: 1,
        workspaceId: wsB,
        runId: 'exp002-manual',
        attempt: 1,
        outputs: [{ kind: 'proposal', actionId: 'manual-1', operation: 'general', title: '手动交接恢复', suggestion: 'ok' }],
      }),
    );
    const manualRes = storeB.importDreamHandoffFile(manualFile);
    assert.equal(manualRes.acceptedProposals, 1);
    assert.equal(storeA.listAllReviews('all').length, 1);
  } finally {
    try { storeA.close(); } catch {}
    try { storeB.close(); } catch {}
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
  }
});

test('EXP-003: work-capture SOP replay (single primary record, zero duplicate on formatted replay, private boundary guard)', () => {
  const root = createTempVault();
  fs.writeFileSync(
    path.join(root, '03-projects/oneark/选型复盘.md'),
    '# 选型复盘\n\n放弃跨模块实时广播，转为查询与 Dream 增量整理，保留失败风险与重评条件。\n',
    'utf8',
  );
  const store = new WorkspaceStore();
  try {
    store.open(root, { mode: 'real' });
    const wsId = store.getHealth().workspaceId;

    const payload = {
      schemaVersion: 1,
      workspaceId: wsId,
      runId: 'exp003-wc-1',
      attempt: 1,
      actor: 'work-capture-skill',
      skillName: 'oneark-work-capture',
      ruleVersion: 'v1',
      summary: '合并 5 次提交与 1 次讨论为 1 份主记录；未授权公司会议已跳过并明示边界',
      outputs: [
        {
          kind: 'artifact',
          assetId: 'art-wc-primary',
          path: '03-projects/oneark/选型复盘.md',
          title: '索引原型与架构取舍复盘',
          subtitle: '合并 5 次提交 + 1 次讨论（未测性能项留空）',
        },
        {
          kind: 'proposal',
          actionId: 'wc-mem-01',
          operation: 'update_memory',
          title: '保留放弃实时广播的原因与重评条件',
          suggestion: '放弃跨模块实时广播，改用即时查询与 Dream 增量整理；待高频协作场景出现时重评。',
          evidence: '03-projects/oneark/选型复盘.md',
          targetPath: '01-personal/语义记忆.md',
          payload: { memoryChangeType: 'view_evolution' },
        },
      ],
    };

    const first = store.ingestDreamHandoff(payload);
    assert.equal(first.acceptedArtifacts, 1);
    assert.equal(first.acceptedProposals, 1);

    // Replaying the same session after formatting produces 0 duplicate artifacts/proposals
    const replay = store.ingestDreamHandoff(payload);
    assert.equal(replay.acceptedArtifacts, 0);
    assert.equal(replay.acceptedProposals, 0);
    assert.equal(replay.skippedDuplicates, 2);

    // Unauthorized external/private path escape is rejected outright
    assert.throws(
      () =>
        store.ingestDreamHandoff({
          schemaVersion: 1,
          workspaceId: wsId,
          runId: 'exp003-unauth',
          attempt: 1,
          outputs: [{ kind: 'artifact', path: '../company-private/meeting.md', title: '越权会议' }],
        }),
      (err) => err.code === 'HANDOFF_PATH_TRAVERSAL',
    );
  } finally {
    try { store.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('EXP-004: Dream A-E double replay with partial failure recovers only D and yields 0 duplicates', () => {
  const root = createTempVault();
  fs.writeFileSync(path.join(root, '02-areas/arch/A-unchanged.md'), '# A\n未变内容\n', 'utf8');
  fs.writeFileSync(path.join(root, '02-areas/arch/B-new.md'), '# B\n新增内容\n', 'utf8');
  fs.writeFileSync(path.join(root, '02-areas/arch/C-modified.md'), '# C\n旧版本内容\n', 'utf8');
  fs.writeFileSync(path.join(root, '02-areas/arch/D-failed.md'), '# D\n上轮失败内容\n', 'utf8');
  fs.writeFileSync(path.join(root, '02-areas/arch/E-agent.md'), '# E\nAgent 生成报告\n', 'utf8');

  const store = new WorkspaceStore();
  try {
    store.open(root, { mode: 'real' });
    const wsId = store.getHealth().workspaceId;
    const byName = (name) => store.getDataDb().listDiskAssets().find((d) => d.relPath.endsWith(name));
    const docA = byName('A-unchanged.md');
    const docC = byName('C-modified.md');
    const docD = byName('D-failed.md');

    // Round 1: A & C succeeded, D failed, E marked agent artifact; B not yet processed
    const r1 = store.ingestDreamHandoff({
      schemaVersion: 1,
      workspaceId: wsId,
      runId: 'exp004-r1',
      attempt: 1,
      skillName: 'oneark-dream',
      ruleVersion: 'v1',
      sourceVersions: {
        [docA.assetId]: docA.fingerprint,
        [docC.assetId]: docC.fingerprint,
        [docD.assetId]: docD.fingerprint,
      },
      failedSources: [{ sourceId: docD.assetId, sourceVersion: docD.fingerprint, reason: 'parse_timeout' }],
      outputs: [{ kind: 'artifact', path: '02-areas/arch/E-agent.md', title: 'E 报告' }],
    });
    assert.equal(r1.status, 'partial');

    // Modify C on disk and rescan
    fs.writeFileSync(path.join(root, '02-areas/arch/C-modified.md'), '# C\n已修改的新版本内容\n', 'utf8');
    store.rescanVault();

    const m1 = store.getDreamIncrementalManifest({ skillName: 'oneark-dream', ruleVersion: 'v1' });
    const reasons = new Map(m1.items.map((it) => [path.basename(it.relPath), it.reason]));
    assert.equal(reasons.has('A-unchanged.md'), false);
    assert.equal(reasons.has('E-agent.md'), false);
    assert.equal(reasons.get('B-new.md'), 'new');
    assert.equal(reasons.get('C-modified.md'), 'modified');
    assert.equal(reasons.get('D-failed.md'), 'retry_failed');

    // Round 2: process B, C, retry D -> all succeed
    const docB = byName('B-new.md');
    const docCNew = byName('C-modified.md');
    const r2Payload = {
      schemaVersion: 1,
      workspaceId: wsId,
      runId: 'exp004-r2',
      attempt: 1,
      skillName: 'oneark-dream',
      ruleVersion: 'v1',
      sourceVersions: {
        [docB.assetId]: docB.fingerprint,
        [docCNew.assetId]: docCNew.fingerprint,
        [docD.assetId]: docD.fingerprint,
      },
      outputs: [
        {
          kind: 'proposal',
          actionId: 'exp004-prop-d',
          operation: 'general',
          title: 'D 重试恢复建议',
          suggestion: '仅重试失败项 D',
        },
      ],
    };
    const r2 = store.ingestDreamHandoff(r2Payload);
    assert.equal(r2.status, 'completed');
    assert.equal(r2.acceptedProposals, 1);

    // Double replay of Round 2 -> 0 duplicates, incremental manifest now empty!
    const r2Replay = store.ingestDreamHandoff(r2Payload);
    assert.equal(r2Replay.acceptedProposals, 0);
    assert.equal(r2Replay.skippedDuplicates, 1);

    const m2 = store.getDreamIncrementalManifest({ skillName: 'oneark-dream', ruleVersion: 'v1' });
    assert.equal(m2.items.length, 0, 'After full recovery, unchanged vault must yield 0 incremental items');
  } finally {
    try { store.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});
