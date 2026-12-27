import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceStore } from '../../dist/core/workspace/store.js';
import { DataDb } from '../../dist/core/storage/data-db.js';
import { claimDigestBatch, finishDigestBatch, setDigestSchedule } from '../../dist/core/modules/dream/digest-schedule.js';
import { claimProjectDream, configureProjectDream, finishProjectDream } from '../../dist/core/modules/dream/project-schedule.js';
import { shouldIgnoreWatchPath } from '../../dist/desktop/vault/watcher.js';

function makeVault() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-file-first-')));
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

test('Offline Dream CLI: refreshDreamProject, finishDigestBatch, and finishProjectDream immediately register clickable artifacts and search index while Desktop is closed', () => {
  const vault = makeVault();
  fs.mkdirSync(path.join(vault, '03-projects/联调项目/复盘'), { recursive: true });
  fs.writeFileSync(path.join(vault, '03-projects/联调项目/初始设计.md'), '# 初始设计\n\n采用幂等队列。\n', 'utf8');

  const store = new WorkspaceStore();
  let inboxRel = '';
  try {
    store.open(vault, { mode: 'real' });
    const created = store.createQuickCapture({
      requestId: 'offline-cap-1',
      kind: 'text',
      text: '离线归纳：补充超时重试回执策略',
    });
    inboxRel = created.docs[0].relPath;
    store.close();

    // Desktop is now CLOSED — operate purely through DataDb / Dream services like the CLI
    const db = new DataDb(path.join(vault, '.ark', 'data.db'));
    try {
      setDigestSchedule(db, true);
      configureProjectDream(db, vault, 'work-capture', '03-projects/联调项目', '03-projects/联调项目/复盘');
      configureProjectDream(db, vault, 'weekly-review', '03-projects/联调项目', '03-projects/联调项目/复盘');

      // 1. Offline inbox digest writes into project dir -> immediately registers artifact + asset + index
      const inboxClaim = claimDigestBatch(db, vault);
      assert.equal(inboxClaim.state, 'claimed');
      const digestOutRel = '03-projects/联调项目/2026-12-20-超时重试归纳.md';
      fs.writeFileSync(
        path.join(vault, digestOutRel),
        `---\ngeneratedBy: agent\ntitle: 超时重试归纳\ndigestedFrom:\n  - ${inboxRel}\ndiffSummary: "+ 新增超时重试规则"\n---\n\n# 超时重试归纳\n\n离线归纳正文。\n`,
        'utf8',
      );
      const inboxDone = finishDigestBatch(db, vault, inboxClaim.batch.batchId, false, new Date(), [], {
        outputs: [digestOutRel],
      });
      assert.equal(inboxDone.state, 'completed');
      assert.ok(
        db.dream.listArtifacts().find((a) => a.relPath === digestOutRel && a.targetDocId),
        'Offline inbox digest output must immediately register as clickable artifact',
      );

      // 2. Also drop an external Agent markdown while Desktop is closed -> refreshDreamProject must register its artifact!
      const externalAgentRel = '03-projects/联调项目/2026-12-20-外部协作沉淀.md';
      fs.writeFileSync(
        path.join(vault, externalAgentRel),
        `---\ngeneratedBy: agent\ntitle: 外部协作沉淀\nsummary: 离线直写沉淀\n---\n\n# 外部协作沉淀\n\n离线外部直写正文。\n`,
        'utf8',
      );

      // 3. Offline work-capture claim + finish -> draft immediately indexed & registered in artifacts
      const wcClaim = claimProjectDream(db, vault, 'work-capture', '03-projects/联调项目');
      assert.equal(wcClaim.state, 'claimed');
      assert.ok(
        db.dream.listArtifacts().find((a) => a.relPath === externalAgentRel && a.targetDocId),
        'refreshDreamProject must not orphan offline generatedBy: agent files from artifacts',
      );
      const wcSource = wcClaim.batch.sources[0].path;
      const wcDone = finishProjectDream(db, vault, 'work-capture', '03-projects/联调项目', wcClaim.batch.batchId, {
        state: 'draft',
        title: '幂等队列阶段成果候选',
        markdown: '# 幂等队列阶段成果候选\n\n离线生成成果正文。',
        sources: [wcSource],
        outcomes: wcClaim.batch.sources.slice(1).map((s) => ({ path: s.path, state: 'no-value', reason: '已合并' })),
      });
      assert.equal(wcDone.state, 'completed');
      assert.ok(wcDone.path);
      assert.ok(
        db.dream.listArtifacts().find((a) => a.relPath === wcDone.path && a.targetDocId),
        'finishProjectDream output must immediately register in artifacts',
      );

      // 4. Subsequent weekly-review claim immediately sees ALL newly created offline files!
      const wrClaim = claimProjectDream(db, vault, 'weekly-review', '03-projects/联调项目');
      assert.equal(wrClaim.state, 'claimed');
      const wrPaths = wrClaim.batch.sources.map((s) => s.path);
      assert.ok(wrPaths.includes(digestOutRel), 'weekly-review must see offline inbox digest immediately');
      assert.ok(wrPaths.includes(wcDone.path), 'weekly-review must see offline work-capture draft immediately');
    } finally {
      db.close();
    }

    // 5. Reopen Desktop WorkspaceStore -> all 3 offline artifacts remain intact, clickable, and searchable!
    store.open(vault, { mode: 'real' });
    const snap = store.getDreamActivitySnapshot();
    assert.equal(snap.artifacts.length, 3);
    assert.ok(snap.artifacts.every((a) => Boolean(a.targetDocId)));
    assert.ok(store.searchWorkbench('离线生成成果正文').docs.length >= 1);
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('Project Dream CLI supports file-first direct Markdown writes with lightweight path receipts and unified dream-status', () => {
  const vault = makeVault();
  const project = '03-projects/直写回执项目';
  const outDir = project + '/复盘';
  fs.mkdirSync(path.join(vault, outDir), { recursive: true });
  const srcA = project + '/压测记录.md';
  const srcB = project + '/日常巡检.md';
  fs.writeFileSync(path.join(vault, srcA), '# 压测记录\n\nP99 从 420ms 降至 95ms。\n', 'utf8');
  fs.writeFileSync(path.join(vault, srcB), '# 日常巡检\n\n常规健康检查无异常。\n', 'utf8');

  const runCli = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, ['dist/cli/index.js', vault, ...args], {
        encoding: 'utf8',
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      }),
    );

  const store = new WorkspaceStore();
  try {
    store.open(vault, { mode: 'real' });
    store.close();

    assert.equal(runCli('dream-status', 'inbox').enabled, false);
    assert.equal(runCli('dream-configure', 'inbox', '--apply').enabled, true);
    assert.equal(runCli('dream-status', 'inbox').enabled, true);
    assert.equal(runCli('dream-configure', 'inbox', '--apply', 'off').enabled, false);
    assert.equal(runCli('digest-status', '--apply').enabled, false);
    assert.equal(runCli('dream-status', 'work-capture', project).enabled, false);

    // Also verify dream-configure auto-indexes a brand-new project created while Desktop is closed
    const brandNewProject = '03-projects/刚建好的新项目';
    fs.mkdirSync(path.join(vault, brandNewProject, '复盘'), { recursive: true });
    fs.writeFileSync(path.join(vault, brandNewProject, '启动基线.md'), '# 启动基线\n\n无需重开桌面即可直接授权。\n', 'utf8');
    assert.equal(
      runCli('dream-configure', 'work-capture', brandNewProject, '--apply', brandNewProject + '/复盘').enabled,
      true,
    );

    assert.equal(runCli('dream-configure', 'work-capture', project, '--apply', outDir).enabled, true);
    assert.equal(runCli('dream-configure', 'weekly-review', project, '--apply', outDir).enabled, true);
    assert.equal(runCli('dream-status', 'work-capture', project).directory, outDir);

    // 1. work-capture via file-first direct Markdown write + tiny path-only JSON receipt
    const wcClaim = runCli('dream-claim', 'work-capture', project);
    assert.equal(wcClaim.state, 'claimed');
    assert.ok(runCli('dream-status', 'work-capture', project).activeUntil);

    fs.writeFileSync(
      path.join(vault, wcClaim.batch.outputPath),
      [
        '---',
        'generatedBy: agent',
        'title: "网关延迟压测与架构取舍"',
        'dreamTask: work-capture',
        'sources:',
        `  - "${srcA}"`,
        '---',
        '',
        '# 网关延迟压测与架构取舍',
        '',
        '包含代码块与双引号无需 JSON 转义：',
        '```ts',
        'const latency = { p99: "95ms", status: "verified" };',
        '```',
        '',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(vault, wcClaim.batch.receiptPath),
      JSON.stringify({
        state: 'draft',
        path: wcClaim.batch.outputPath,
        outcomes: [{ path: srcB, state: 'no-value', reason: '例行巡检无架构增量' }],
      }),
      'utf8',
    );
    const wcDone = runCli('dream-finish', 'work-capture', project, wcClaim.batch.batchId);
    assert.equal(wcDone.state, 'completed');
    assert.equal(wcDone.path, wcClaim.batch.outputPath);
    assert.equal(runCli('dream-status', 'work-capture', project).lastCompletedPath, wcClaim.batch.outputPath);

    // 2. weekly-review via file-first direct Markdown write + tiny path-only JSON receipt
    const wrClaim = runCli('dream-claim', 'weekly-review', project);
    assert.equal(wrClaim.state, 'claimed');
    fs.writeFileSync(
      path.join(vault, wrClaim.batch.outputPath),
      [
        '---',
        'generatedBy: agent',
        'title: "直写回执项目周复盘"',
        'dreamTask: weekly-review',
        'sources:',
        `  - "${srcA}"`,
        `  - "${wcClaim.batch.outputPath}"`,
        '---',
        '',
        '# 本周关键进展',
        '',
        '- 实测网关 P99 降至 95ms。',
        '',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(vault, wrClaim.batch.receiptPath),
      JSON.stringify({ state: 'draft', path: wrClaim.batch.outputPath }),
      'utf8',
    );
    const wrDone = runCli('dream-finish', 'weekly-review', project, wrClaim.batch.batchId);
    assert.equal(wrDone.state, 'completed');
    assert.equal(wrDone.path, wrClaim.batch.outputPath);

    // Reopen Desktop and confirm both file-first outputs are indexed, searchable, and registered in artifacts
    store.open(vault, { mode: 'real' });
    const artifacts = store.getDreamActivitySnapshot().artifacts;
    assert.ok(artifacts.find((a) => a.relPath === wcClaim.batch.outputPath && a.sourceIds.includes(srcA)));
    assert.ok(artifacts.find((a) => a.relPath === wrClaim.batch.outputPath && a.targetDocId));
    assert.equal(store.searchWorkbench('95ms').docs.length >= 2, true);
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});
