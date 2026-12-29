import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { WorkspaceStore } from '../../dist/desktop/storage/workspace-store.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function localDateOffset(daysOffset) {
  const now = new Date();
  const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysOffset, 12, 0, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

test('AC07: multi-domain real HTML brief discovery, dynamic folder recommendations, profile-card exclusion & strict missing-today semantics', () => {
  const vault = makeTempDir('oneark-ac07-');
  const aiBriefDir = path.join(vault, '02-areas', 'AI技术', '每日资讯');
  const investDir = path.join(vault, '02-areas', '投资理财');
  const methodDir = path.join(vault, '02-areas', '通用方法论');
  const personalDir = path.join(vault, '01-personal');
  const customBriefDir = path.join(vault, '02-areas', '行业观察');
  fs.mkdirSync(aiBriefDir, { recursive: true });
  fs.mkdirSync(investDir, { recursive: true });
  fs.mkdirSync(methodDir, { recursive: true });
  fs.mkdirSync(personalDir, { recursive: true });
  fs.mkdirSync(customBriefDir, { recursive: true });

  const todayIso = localDateOffset(0);
  const yesterdayIso = localDateOffset(-1);
  const twoDaysAgoIso = localDateOffset(-2);

  // Two past real HTML briefs inside an area news subfolder (NO today brief yet)
  fs.writeFileSync(
    path.join(aiBriefDir, `${yesterdayIso}-AI晨报.html`),
    `<!doctype html><html><head><title>AI 昨日热点速览</title></head><body><h1>AI 昨日热点速览</h1><p>内容A</p></body></html>`,
    'utf-8',
  );
  fs.writeFileSync(
    path.join(aiBriefDir, `${twoDaysAgoIso}-AI晨报.html`),
    `<!doctype html><html><head><meta name="oneark:type" content="morning-brief"><meta name="oneark:date" content="${twoDaysAgoIso}"><title>AI 前日深度汇总</title></head><body><h1>前日</h1></body></html>`,
    'utf-8',
  );

  // Profile card HTML inside vault (MUST NEVER be identified as a morning brief)
  fs.writeFileSync(
    path.join(personalDir, `${todayIso}-个人画像卡.html`),
    `<!doctype html><html><head><meta name="oneark:type" content="profile-card"><meta name="oneark:date" content="${todayIso}"><title>个人画像卡</title></head><body><h1>画像</h1></body></html>`,
    'utf-8',
  );
  // Even a profile card dropped inside a brief folder MUST be excluded
  fs.writeFileSync(
    path.join(aiBriefDir, `${todayIso}-用户画像.html`),
    `<!doctype html><html><head><title>用户画像</title></head><body><h1>用户画像</h1></body></html>`,
    'utf-8',
  );

  // Ordinary HTML essay without brief signals (MUST NOT be identified as a brief)
  fs.writeFileSync(
    path.join(methodDir, '金字塔原理.html'),
    `<!doctype html><html><head><title>金字塔原理</title></head><body><h1>金字塔原理</h1></body></html>`,
    'utf-8',
  );

  const store = new WorkspaceStore();
  try {
    store.open(vault, { mode: 'real' });
    const snap1 = store.getWorkbenchSnapshot();

    // 1. Dynamic recommendations discover existing brief folder + area domain folders without hardcoded paths
    const existingRec = snap1.recommendedBriefDirs.find(
      (r) => r.relPath === '02-areas/AI技术/每日资讯',
    );
    assert.ok(existingRec, 'Should dynamically recommend existing domain news folder');
    assert.equal(existingRec.reasonCode, 'existing_brief_folder');
    assert.equal(existingRec.domainLabel, 'AI技术');
    assert.ok(
      snap1.recommendedBriefDirs.some(
        (r) => r.relPath === '02-areas/投资理财' && r.reasonCode === 'area_domain_folder',
      ),
      'Should also suggest other area folders for domain asset accumulation',
    );

    // 2. Only the 2 real past briefs are discovered; profile cards & ordinary HTML excluded
    assert.equal(snap1.briefs.length, 2);
    assert.equal(snap1.briefs[0].reportDate, yesterdayIso);
    assert.equal(snap1.briefs[0].title, 'AI 昨日热点速览');
    assert.equal(snap1.briefs[0].domainLabel, 'AI技术');
    assert.equal(snap1.briefs[0].isToday, false, 'Yesterday brief must NEVER impersonate today');
    assert.equal(snap1.briefs[0].bodyHtml, '', 'Real HTML body must not be duplicated into snapshot');
    assert.equal(snap1.briefs[1].reportDate, twoDaysAgoIso);

    // 3. Sandboxed preview streams real HTML directly from disk
    const previewHtml = store.getBriefHtmlPreview(snap1.briefs[0].briefId);
    assert.ok(previewHtml && previewHtml.includes('AI 昨日热点速览'));

    // 4. Configure an explicit custom brief folder & add today's brief in a custom area
    const dirsAfterAdd = store.addBriefSourceDir('02-areas/行业观察');
    assert.deepEqual(dirsAfterAdd, ['02-areas/行业观察']);

    fs.writeFileSync(
      path.join(customBriefDir, `${todayIso}-科技趋势观察.html`),
      `<!doctype html><html><head><title>今日行业趋势观察</title></head><body><h1>今日趋势</h1></body></html>`,
      'utf-8',
    );
    store.rescanVault();

    const snap2 = store.getWorkbenchSnapshot();
    assert.equal(snap2.briefs.length, 3);
    assert.equal(snap2.briefs[0].reportDate, todayIso);
    assert.equal(snap2.briefs[0].isToday, true);
    assert.equal(snap2.briefs[0].domainLabel, '行业观察');
    assert.equal(snap2.briefs[0].title, '今日行业趋势观察');

    // 5. Removing index.db & reopening preserves configured briefSourceDirs and rediscovers all briefs
    store.close();
    fs.rmSync(path.join(vault, '.ark', 'index.db'), { force: true });
    store.open(vault, { mode: 'real' });
    const snap3 = store.getWorkbenchSnapshot();
    assert.deepEqual(snap3.briefSourceDirs, ['02-areas/行业观察']);
    assert.equal(snap3.briefs.length, 3);
    assert.equal(snap3.briefs[0].isToday, true);
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('AC10 & AC12: offline quick capture (text, link, file), write-failure recovery without data loss, requestId idempotency & rebuild resilience', () => {
  const vault = makeTempDir('oneark-ac10-vault-');
  const extDir = makeTempDir('oneark-ac10-src-');
  const srcMd = path.join(extDir, '架构备忘.md');
  const srcPng = path.join(extDir, '草图.png');
  fs.writeFileSync(srcMd, '# 架构备忘\n离线收件箱同步关键词：星图检索验证。\n', 'utf-8');
  // Minimal valid 1x1 PNG bytes
  fs.writeFileSync(
    srcPng,
    Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex',
    ),
  );
  const srcMdMtimeBefore = fs.statSync(srcMd).mtimeMs;

  const store = new WorkspaceStore();
  try {
    store.open(vault, { mode: 'real' });

    // 1. Text capture
    const textRes = store.createQuickCapture({
      requestId: 'req-text-001',
      kind: 'text',
      text: '今天的关键洞察：领域沉淀优于单一收口目录。',
    });
    assert.equal(textRes.deduplicated, false);
    assert.equal(textRes.docs.length, 1);
    assert.equal(textRes.docs[0].isInbox, true);
    assert.equal(textRes.docs[0].captureKind, 'text');
    assert.ok(fs.existsSync(path.join(vault, textRes.docs[0].relPath)));

    // 2. Link capture (offline URL normalization)
    const linkRes = store.createQuickCapture({
      requestId: 'req-link-001',
      kind: 'link',
      url: 'example.com/oneark-notes',
      title: 'OneArk 架构参考链接',
      text: '离线保存链接与摘录',
    });
    assert.equal(linkRes.deduplicated, false);
    assert.equal(linkRes.docs[0].captureKind, 'link');
    assert.equal(linkRes.docs[0].captureUrl, 'https://example.com/oneark-notes');

    // 3. File capture (safe copy, original untouched, searchable & previewable)
    const fileRes = store.createQuickCapture({
      requestId: 'req-file-001',
      kind: 'file',
      sourceFilePaths: [srcMd, srcPng],
    });
    assert.equal(fileRes.deduplicated, false);
    assert.equal(fileRes.docs.length, 2);
    assert.equal(fs.statSync(srcMd).mtimeMs, srcMdMtimeBefore, 'Original source file must remain untouched');
    const capturedPng = fileRes.docs.find((d) => d.fileTypeCode === 'image');
    assert.ok(capturedPng);
    assert.ok(store.getDocMediaFile(capturedPng.assetId), 'Captured PNG must be previewable');

    // Search hits captured text, link, and file body
    const hitText = store.searchWorkbench('领域沉淀');
    assert.ok(hitText.docs.some((d) => d.assetId === textRes.docs[0].assetId));
    const hitLink = store.searchWorkbench('架构参考链接');
    assert.ok(hitLink.docs.some((d) => d.assetId === linkRes.docs[0].assetId));
    const hitFile = store.searchWorkbench('星图检索验证');
    assert.ok(hitFile.docs.some((d) => d.title === '架构备忘'));

    // Windows directory chmod does not block file creation. Use a real path collision there.
    const inboxDir = path.join(vault, '.ark', 'inbox');
    const blocked = process.platform === 'win32' || process.getuid?.() === 0;
    const saved = inboxDir + '.saved';
    if (blocked) {
      fs.renameSync(inboxDir, saved);
      fs.writeFileSync(inboxDir, 'blocked', { flag: 'wx' });
    } else {
      fs.chmodSync(inboxDir, 0o555);
    }
    let threw = false;
    try {
      store.createQuickCapture({
        requestId: 'req-retry-001',
        kind: 'text',
        text: '权限失败后重试保存的内容',
      });
    } catch (err) {
      threw = true;
      assert.equal(err.code, 'CAPTURE_WRITE_FAILED');
    } finally {
      if (blocked) {
        assert.equal(fs.readFileSync(inboxDir, 'utf8'), 'blocked');
        fs.unlinkSync(inboxDir);
        fs.renameSync(saved, inboxDir);
      } else {
        fs.chmodSync(inboxDir, 0o755);
      }
    }
    assert.equal(threw, true, 'Write to unavailable inbox must throw CAPTURE_WRITE_FAILED');
    assert.equal(
      store.getWorkbenchSnapshot().docs.filter((d) => d.body.includes('权限失败后重试保存的内容')).length,
      0,
    );

    // 5. Retry with the SAME requestId -> succeeds once; second submit deduplicates cleanly!
    const retry1 = store.createQuickCapture({
      requestId: 'req-retry-001',
      kind: 'text',
      text: '权限失败后重试保存的内容',
    });
    assert.equal(retry1.deduplicated, false);
    const retry2 = store.createQuickCapture({
      requestId: 'req-retry-001',
      kind: 'text',
      text: '权限失败后重试保存的内容',
    });
    assert.equal(retry2.deduplicated, true);
    assert.equal(retry2.docs[0].assetId, retry1.docs[0].assetId);
    assert.equal(
      store.getWorkbenchSnapshot().docs.filter((d) => d.body.includes('权限失败后重试保存的内容')).length,
      1,
    );

    // 6. AC12: Rebuild index.db -> all inbox captures + captureUrl preserved & searchable
    store.close();
    fs.rmSync(path.join(vault, '.ark', 'index.db'), { force: true });
    store.open(vault, { mode: 'real' });
    const afterSnap = store.getWorkbenchSnapshot();
    const linkAfter = afterSnap.docs.find((d) => d.assetId === linkRes.docs[0].assetId);
    assert.ok(linkAfter);
    assert.equal(linkAfter.captureUrl, 'https://example.com/oneark-notes');
    assert.ok(store.searchWorkbench('星图检索验证').docs.length >= 1);
  } finally {
    try {
      fs.chmodSync(path.join(vault, '.ark', 'inbox'), 0o755);
    } catch {}
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(extDir, { recursive: true, force: true });
  }
});

test('Async deferred-index Quick Capture & incremental warm open avoid main-thread FTS rebuild stalls', async () => {
  const vault = makeTempDir('oneark-fast-capture-');
  const store = new WorkspaceStore();
  try {
    fs.mkdirSync(path.join(vault, '02-areas/AI技术'), { recursive: true });
    fs.writeFileSync(
      path.join(vault, '02-areas/AI技术/笔记A.md'),
      '# 笔记 A\n\n存量知识库内容用于验证热重开不清空全文索引。\n',
      'utf-8',
    );
    store.open(vault, { mode: 'real' });

    const asyncRes = await store.createQuickCaptureAsync(
      {
        requestId: 'async-fast-001',
        kind: 'text',
        text: '异步落盘且延迟微任务更新全文索引的灵感记录',
      },
      { deferIndex: true },
    );
    assert.equal(asyncRes.deduplicated, false);
    assert.equal(asyncRes.indexPending, false);
    assert.equal(asyncRes.docs.length, 1);
    assert.equal(asyncRes.docs[0].isInbox, true);
    assert.ok(asyncRes.docs[0].capturePreview?.includes('异步落盘且延迟微任务'));

    // Wait one event-loop turn for deferred setImmediate index flush
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(store.getDataDb().getSetting('index_dirty'), false);
    assert.equal(store.searchWorkbench('异步落盘且延迟微任务').docs.length, 1);

    // Warm rescan when 0 files changed must NOT call replaceAllDocuments on IndexDb
    let replaceCalled = 0;
    const origReplace = store.getIndexDb().replaceAllDocuments.bind(store.getIndexDb());
    store.getIndexDb().replaceAllDocuments = (...args) => {
      replaceCalled += 1;
      return origReplace(...args);
    };
    store.rescanVault();
    assert.equal(replaceCalled, 0, 'Warm rescan with healthy indexDb must not rebuild FTS from scratch');
    assert.equal(store.searchWorkbench('异步落盘且延迟微任务').docs.length, 1);
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});
