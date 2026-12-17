import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WorkspaceStore } from '../../dist/desktop/storage/workspace-store.js';
import { extractSearchableText } from '../../dist/desktop/vault/scanner.js';
import { VaultWatcher, shouldIgnoreWatchPath } from '../../dist/desktop/vault/watcher.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root, relPath, content, mtime) {
  const abs = path.join(root, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, typeof content === 'string' ? 'utf-8' : undefined);
  if (mtime) {
    fs.utimesSync(abs, mtime, mtime);
  }
  return abs;
}

test('AC04 & AC12: deep beyond-40 multi-term Chinese/English search, HTML tag stripping, archive grouping & rebuild invariance', () => {
  const vault = makeTempDir('oneark-m104-search-');
  const store = new WorkspaceStore();
  try {
    // Seed 50 recent active filler files so target doc sits beyond top 40
    const nowMs = Date.now();
    for (let i = 1; i <= 50; i += 1) {
      const mtime = new Date(nowMs - i * 60_000);
      writeFile(vault, `02-areas/Filler/item-${String(i).padStart(2, '0')}.md`, `# Filler ${i}\n普通日常记录。`, mtime);
    }

    // Target #55 in a 6-level-deep folder with an older mtime (well beyond top 40)
    const oldMtime = new Date('2023-05-01T00:00:00Z');
    writeFile(
      vault,
      '03-projects/a/b/c/d/e/deep-target.md',
      '# 架构备忘\n本文在深层目录讨论端侧推理与长期复盘方法，关键词：鲲鹏架构、端云协同、EdgeRuntime。',
      oldMtime,
    );

    // HTML report with CSS/script tags that must NOT trigger false matches, while visible text MUST match
    writeFile(
      vault,
      '03-projects/report.html',
      '<!doctype html><html><head><style>.secretCssToken{color:red;}</style><script>const secretJsToken = 1;</script></head><body><h1>年度总结</h1><p>可见正文包含鲲鹏架构核心策略。</p></body></html>',
      oldMtime,
    );

    // Archived document with same keyword -> must rank AFTER active docs and flag isArchived = true
    writeFile(
      vault,
      '04-archive/2021-legacy.md',
      '# 历史归档\n早期关于鲲鹏架构的旧草案与复盘笔记。',
      new Date('2021-01-01T00:00:00Z'),
    );

    store.open(vault, { mode: 'real' });

    // 1. Short 2-char Chinese word + deep beyond-40 hit
    const shortRes = store.searchWorkbench('鲲鹏');
    assert.equal(shortRes.docHits.length, 3);
    assert.ok(shortRes.docHits.some((h) => h.doc.relPath.endsWith('deep-target.md')));
    assert.ok(shortRes.docHits.some((h) => h.doc.relPath === '03-projects/report.html'));
    // Active results must come before archived result
    assert.equal(shortRes.docHits[0].isArchived, false);
    assert.equal(shortRes.docHits[1].isArchived, false);
    assert.equal(shortRes.docHits[2].isArchived, true);
    assert.equal(shortRes.docHits[2].doc.relPath, '04-archive/2021-legacy.md');
    assert.ok(shortRes.docHits[0].snippet.includes('鲲鹏'));

    // 2. Archive filter switch (includeArchived: false)
    const activeOnly = store.searchWorkbench('鲲鹏', { includeArchived: false });
    assert.equal(activeOnly.docHits.length, 2);
    assert.equal(activeOnly.docHits.every((h) => !h.isArchived), true);

    // 3. Multi-term space-separated AND search (Chinese + English)
    const multiRes = store.searchWorkbench('复盘 EdgeRuntime');
    assert.equal(multiRes.docHits.length, 1);
    assert.equal(multiRes.docHits[0].doc.relPath, '03-projects/a/b/c/d/e/deep-target.md');
    assert.deepEqual(multiRes.terms, ['复盘', 'EdgeRuntime']);

    // 4. HTML tags / <style> / <script> do NOT pollute search
    assert.equal(store.searchWorkbench('secretCssToken').docHits.length, 0);
    assert.equal(store.searchWorkbench('secretJsToken').docHits.length, 0);
    assert.equal(
      extractSearchableText('html', '<style>.x{}</style><p>Hello &amp; 世界</p>'),
      'Hello & 世界',
    );

    // 5. Mark deep-target as read -> delete index.db -> reopen -> search & read_status remain consistent
    const deepId = multiRes.docHits[0].doc.assetId;
    store.setDocReadStatus(deepId, true);
    const indexPath = store.getHealth().indexDb.path;
    store.close();
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${indexPath}${suffix}`, { force: true });
    }
    store.open(vault, { mode: 'real' });
    const afterRebuild = store.searchWorkbench('鲲鹏');
    assert.deepEqual(
      afterRebuild.docHits.map((h) => h.doc.relPath),
      shortRes.docHits.map((h) => h.doc.relPath),
    );
    assert.equal(store.getDataDb().getAssetState(deepId)?.readStatus, 'read');
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('AC05 (live) & AC11: VaultWatcher auto-detects new drops, old-mtime copies, and external edit+rename via fs_ino without losing read state', async () => {
  const vault = makeTempDir('oneark-m104-watch-');
  const store = new WorkspaceStore();
  const events = [];
  const watcher = new VaultWatcher({
    debounceMs: 120,
    onTrigger: () => {
      const { changed, event } = store.syncFromWatcher();
      if (changed && event) events.push(event);
    },
  });

  const waitForEvents = async (expectedCount, timeoutMs = 4000) => {
    const start = Date.now();
    while (events.length < expectedCount) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for ${expectedCount} watcher events (got ${events.length})`);
      }
      await new Promise((r) => setTimeout(r, 60));
    }
  };

  try {
    // Ignore-path filter unit check
    assert.equal(shouldIgnoreWatchPath('.ark/data.db-wal'), true);
    assert.equal(shouldIgnoreWatchPath('.git/index'), true);
    assert.equal(shouldIgnoreWatchPath('notes/draft.md.swp'), true);
    assert.equal(shouldIgnoreWatchPath('03-projects/plan.md'), false);

    const origAbs = writeFile(vault, '03-projects/working-doc.md', '# 初始版本\n原始关键词：初版方案。');
    store.open(vault, { mode: 'real' });
    const origDoc = store.getWorkbenchSnapshot().docs.find((d) => d.relPath === '03-projects/working-doc.md');
    assert.ok(origDoc);
    store.setDocReadStatus(origDoc.assetId, true);

    assert.equal(watcher.start(vault), true);
    // Give macOS FSEvents a brief moment to attach before emitting mutations.
    await new Promise((r) => setTimeout(r, 150));

    // 1. External drop of a new file + an old-mtime (2020) copied file
    const oldDate = new Date('2020-03-15T08:00:00Z');
    const oldCopyPath = writeFile(vault, '02-areas/old-drop.md', '# 历史拷贝\n保留旧时间的新资料。', oldDate);
    writeFile(vault, '02-areas/fresh-drop.md', '# 今日拖入\n实时监听测试文档。');

    await waitForEvents(1);
    const snapAfterDrop = store.getWorkbenchSnapshot();
    const oldDropDoc = snapAfterDrop.docs.find((d) => d.relPath === '02-areas/old-drop.md');
    const freshDropDoc = snapAfterDrop.docs.find((d) => d.relPath === '02-areas/fresh-drop.md');
    assert.equal(oldDropDoc?.readStatus, 'unread');
    assert.equal(freshDropDoc?.readStatus, 'unread');
    // Original file mtime & bytes untouched
    assert.equal(fs.statSync(oldCopyPath).mtimeMs, oldDate.getTime());

    // 2. Simulate Typora external edit AND rename of the SAME file (content changed, fs_ino preserved)
    const editedBody = '# 修订版标题\n更新后关键词：外部修订重命名验证。';
    fs.writeFileSync(origAbs, editedBody, 'utf-8');
    const renamedAbs = path.join(vault, '03-projects/working-doc-renamed.md');
    fs.renameSync(origAbs, renamedAbs);

    await waitForEvents(2);
    const renameEvent = events.at(-1);
    assert.ok(
      renameEvent.renamed.some(
        (r) => r.assetId === origDoc.assetId && r.newRelPath === '03-projects/working-doc-renamed.md',
      ),
      `Expected rename event for ${origDoc.assetId}, got ${JSON.stringify(renameEvent)}`,
    );

    // Verify assetId & readStatus='read' survived edit+rename, new text searchable, old text gone, external content preserved
    const updatedDoc = store
      .getWorkbenchSnapshot()
      .docs.find((d) => d.relPath === '03-projects/working-doc-renamed.md');
    assert.equal(updatedDoc?.assetId, origDoc.assetId);
    assert.equal(updatedDoc?.readStatus, 'read');
    assert.equal(fs.readFileSync(renamedAbs, 'utf-8'), editedBody);
    assert.equal(store.searchWorkbench('外部修订重命名验证').docHits.length, 1);
    assert.equal(store.searchWorkbench('初版方案').docHits.length, 0);
  } finally {
    watcher.stop();
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('getDocMediaFile serves in-vault images and PDFs with safe MIME and blocks non-media or missing IDs', () => {
  const vault = makeTempDir('oneark-m104-media-');
  const store = new WorkspaceStore();
  try {
    writeFile(vault, 'Assets/diagram.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    writeFile(vault, 'Assets/icon.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>');
    writeFile(vault, 'Assets/manual.pdf', '%PDF-1.4\n%EOF\n');
    writeFile(vault, 'Notes/plain.md', '# Plain');

    store.open(vault, { mode: 'real' });
    const docs = store.getWorkbenchSnapshot().docs;
    const png = docs.find((d) => d.relPath === 'Assets/diagram.png');
    const svg = docs.find((d) => d.relPath === 'Assets/icon.svg');
    const pdf = docs.find((d) => d.relPath === 'Assets/manual.pdf');
    const md = docs.find((d) => d.relPath === 'Notes/plain.md');
    assert.ok(png && svg && pdf && md);

    const pngInfo = store.getDocMediaFile(png.assetId);
    assert.equal(pngInfo?.mimeType, 'image/png');
    assert.equal(pngInfo?.isSvg, false);

    const svgInfo = store.getDocMediaFile(svg.assetId);
    assert.equal(svgInfo?.mimeType, 'image/svg+xml');
    assert.equal(svgInfo?.isSvg, true);

    const pdfInfo = store.getDocMediaFile(pdf.assetId);
    assert.equal(pdfInfo?.mimeType, 'application/pdf');

    assert.equal(store.getDocMediaFile(md.assetId), null);
    assert.equal(store.getDocMediaFile('missing-id'), null);
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});
