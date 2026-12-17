import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceStore } from '../../dist/core/workspace/store.js';
import { shouldIgnoreWatchPath } from '../../dist/desktop/vault/watcher.js';

function makeVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-file-first-'));
  fs.mkdirSync(path.join(dir, '01-personal/私密'), { recursive: true });
  fs.mkdirSync(path.join(dir, '02-areas/AI技术/笔记'), { recursive: true });
  fs.mkdirSync(path.join(dir, '02-areas/AI技术/原始资料'), { recursive: true });
  fs.mkdirSync(path.join(dir, '04-archive'), { recursive: true });

  fs.writeFileSync(
    path.join(dir, '01-personal/语义记忆.md'),
    `# 语义记忆\n\n## 3. 当前关注\n\n- 未来 3 个月：启动样例项目。\n- 短期目标：补齐文档目录。\n- 交付约束：每周核对一次。\n\n## 4. 近期动态\n\n- 2026-12-01 建库。\n`,
    'utf8',
  );
  fs.writeFileSync(path.join(dir, '01-personal/私密/体检.md'), '# 私密体检\n\n敏感数据\n', 'utf8');
  fs.writeFileSync(path.join(dir, '02-areas/AI技术/原始资料/论文原件.md'), '# 原件\n\n只读论文\n', 'utf8');
  fs.writeFileSync(path.join(dir, '04-archive/旧方案.md'), '# 归档\n\n历史归档\n', 'utf8');
  return dir;
}

test('File-first discovery: generatedBy: agent & digestedFrom frontmatter auto-register clickable artifacts and capture digests with ZERO JSON', () => {
  const vault = makeVault();
  const store = new WorkspaceStore();
  try {
    store.open(vault, { mode: 'real' });
    const created = store.createQuickCapture({
      requestId: 'ff-cap-1',
      kind: 'text',
      text: '聚焦 IoT 场景与 AI 音视频算法落地',
    });
    const inboxDoc = created.docs[0];
    assert.ok(inboxDoc.relPath.startsWith('.ark/inbox/'));

    // Incremental manifest MUST include .ark/inbox/ quick capture and skip 04-archive/, 原始资料/, 私密/
    const manifest = store.getDreamIncrementalManifest({ skillName: 'oneark-dream', ruleVersion: 'v1' });
    const relPaths = manifest.items.map((i) => i.relPath);
    assert.ok(relPaths.includes(inboxDoc.relPath), 'inbox capture must be in manifest');
    assert.equal(relPaths.some((p) => p.startsWith('04-archive/')), false, 'cold archive must be skipped');
    assert.equal(relPaths.some((p) => p.includes('/原始资料/')), false, 'raw archive must be skipped');
    assert.equal(relPaths.some((p) => p.includes('/私密/')), false, 'private dir must be skipped');

    // Agent writes plain Markdown with frontmatter — NO handoff JSON at all!
    const noteRel = '02-areas/AI技术/笔记/2026-12-16-IoT聚焦方向.md';
    fs.writeFileSync(
      path.join(vault, noteRel),
      `---\ngeneratedBy: agent\ntitle: IoT 与音视频聚焦方向\nsummary: 整合自随手记\ndigestedFrom:\n  - ${inboxDoc.relPath}\ndiffSummary: "+ 新增 IoT 与音视频关注点"\n---\n\n# IoT 与音视频聚焦方向\n\n正文内容。\n`,
      'utf8',
    );

    store.syncFromWatcher();

    const activity = store.getDreamActivitySnapshot();
    const art = activity.artifacts.find((a) => a.relPath === noteRel);
    assert.ok(art, 'Agent markdown should auto-register as artifact');
    assert.ok(art.targetDocId, 'Artifact must have immediate clickable targetDocId');
    assert.equal(art.isAgentGenerated, true);

    const digests = store.listCaptureDigests();
    const dig = digests.find((d) => d.targetDocPath === noteRel);
    assert.ok(dig, 'digestedFrom frontmatter should auto-link capture digest');
    assert.equal(dig.captureAssetId, inboxDoc.assetId);

    // Subsequent manifest must skip Agent-generated doc so Dream never loops on it
    const nextManifest = store.getDreamIncrementalManifest({ skillName: 'oneark-dream', ruleVersion: 'v1' });
    assert.equal(nextManifest.items.some((i) => i.relPath === noteRel), false);
    assert.ok(nextManifest.skippedAgentGeneratedCount >= 1);
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('Lightweight .ark/proposals/*.json (zero DB IDs) auto-absorbs and applies surgical oldText replacement without wiping sibling memory bullets', () => {
  const vault = makeVault();
  const store = new WorkspaceStore();
  try {
    // Drop a minimal proposal JSON (NO workspaceId, NO runId, NO actionId, NO SHA-256!)
    const proposalsDir = path.join(vault, '.ark', 'proposals');
    fs.mkdirSync(proposalsDir, { recursive: true });
    assert.equal(shouldIgnoreWatchPath('.ark/proposals/20261216-dream.json'), false);
    assert.equal(shouldIgnoreWatchPath('.ark/data.db'), true);

    fs.writeFileSync(
      path.join(proposalsDir, '20261216-dream.json'),
      JSON.stringify({
        proposals: [
          {
            title: '事实变动：样例项目进入试运行',
            operation: 'update_memory',
            memoryChangeType: 'fact_change',
            targetPath: '01-personal/语义记忆.md',
            targetSection: '当前关注',
            oldText: '- 未来 3 个月：启动样例项目。',
            newText: '- 当前阶段：样例项目试运行，收集使用反馈。',
            evidence: '样例项目验收记录',
          },
        ],
      }),
      'utf8',
    );

    // Opening workspace auto-absorbs .ark/proposals/*.json
    store.open(vault, { mode: 'real' });
    const reviews = store.listAllReviews('pending');
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0].memoryChangeType, 'fact_change');

    // Approving the proposal changes only the matching bullet.
    const res = store.decideReviewProposal({ reviewId: reviews[0].reviewId, action: 'accept' });
    assert.equal(res.review.status, 'accepted');
    assert.equal(res.rollbackAvailable, true);

    const after = fs.readFileSync(path.join(vault, '01-personal/语义记忆.md'), 'utf8');
    assert.ok(after.includes('样例项目试运行，收集使用反馈'));
    assert.equal(after.includes('启动样例项目'), false);
    assert.ok(after.includes('短期目标：补齐文档目录。'), 'sibling bullet 1 must be preserved');
    assert.ok(after.includes('交付约束：每周核对一次。'), 'sibling bullet 2 must be preserved');

    // Rollback restores exact original text
    store.rollbackReviewProposal(reviews[0].reviewId);
    const rolled = fs.readFileSync(path.join(vault, '01-personal/语义记忆.md'), 'utf8');
    assert.ok(rolled.includes('未来 3 个月：启动样例项目。'));

    // If user manually edits target bullet before approving a proposal, oldText mismatch triggers clean conflict (no overwrite!)
    fs.writeFileSync(
      path.join(proposalsDir, '20261216-stale.json'),
      JSON.stringify({
        title: '过期替换测试',
        operation: 'update_memory',
        targetPath: '01-personal/语义记忆.md',
        targetSection: '当前关注',
        oldText: '- 不存在的旧句子',
        newText: '- 新句子',
      }),
      'utf8',
    );
    store.syncFromWatcher();
    const staleRev = store.listAllReviews('pending').find((r) => r.title === '过期替换测试');
    assert.ok(staleRev);
    const conflictRes = store.decideReviewProposal({ reviewId: staleRev.reviewId, action: 'accept' });
    assert.equal(conflictRes.review.status, 'conflict');
    assert.ok(conflictRes.conflictReason);
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});
