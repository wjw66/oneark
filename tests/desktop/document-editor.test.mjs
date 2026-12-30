import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WorkspaceStore } = require('../../dist/desktop/storage/workspace-store.js');
const { readFavorites, writeFavorites } = require('../../dist/core/modules/favorites/store.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

// 1x1 transparent PNG
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('M4-04 TDD 1: createVaultFolder & createVaultDoc (.md/.txt), auto-rename collision, FTS5 instant index, path traversal & demo mode', () => {
  const tmpVault = makeTempDir('oneark-ed-create-');
  try {
    const store = new WorkspaceStore();
    store.open(tmpVault, { mode: 'real' });

    assert.equal(typeof store.createVaultFolder, 'function', 'store.createVaultFolder should exist');
    assert.equal(typeof store.createVaultDoc, 'function', 'store.createVaultDoc should exist');

    const folderRes = store.createVaultFolder({
      parentRelPath: '02-areas',
      folderName: '架构研究',
    });
    assert.equal(folderRes.relPath, '02-areas/架构研究');
    assert.ok(fs.statSync(path.join(tmpVault, '02-areas', '架构研究')).isDirectory());

    const createdMd = store.createVaultDoc({
      dirRelPath: '02-areas/架构研究',
      fileName: '混合编辑器设计',
      ext: 'md',
      initialBody: '# 混合编辑器设计\n\n支持 CodeMirror 6 实时预览与双链检索。\n',
    });
    assert.equal(createdMd.relPath, '02-areas/架构研究/混合编辑器设计.md');
    assert.equal(createdMd.fileTypeCode, 'md');
    assert.equal(createdMd.readStatus, 'read');
    assert.equal(createdMd.semanticRole, 'areas');

    // Duplicate with autoRename: true produces suffix " 2"
    const createdMd2 = store.createVaultDoc({
      dirRelPath: '02-areas/架构研究',
      fileName: '混合编辑器设计.md',
      ext: 'md',
      autoRename: true,
    });
    assert.equal(createdMd2.relPath, '02-areas/架构研究/混合编辑器设计 2.md');

    // Duplicate with autoRename: false throws FILE_ALREADY_EXISTS
    assert.throws(
      () =>
        store.createVaultDoc({
          dirRelPath: '02-areas/架构研究',
          fileName: '混合编辑器设计',
          ext: 'md',
          autoRename: false,
        }),
      (err) => err.code === 'FILE_ALREADY_EXISTS',
    );

    // Plain text creation at root
    const createdTxt = store.createVaultDoc({
      dirRelPath: '',
      fileName: '速记草稿',
      ext: 'txt',
      initialBody: '纯文本无损记录\n第二行',
    });
    assert.equal(createdTxt.relPath, '速记草稿.txt');
    assert.equal(createdTxt.fileTypeCode, 'txt');

    // Instant FTS5 search hit without rescanning
    const hits = store.searchWorkbench('实时预览与双链', { includeArchived: true });
    assert.equal(hits.docHits.length, 1);
    assert.equal(hits.docHits[0].doc.assetId, createdMd.assetId);

    // Security boundary checks: path traversal & .ark internal directory protection
    assert.throws(
      () => store.createVaultDoc({ dirRelPath: '../outside', fileName: 'hack', ext: 'md' }),
      (err) => err.code === 'PATH_OUT_OF_VAULT' || err.code === 'INVALID_PATH',
    );
    assert.throws(
      () => store.createVaultDoc({ dirRelPath: '.ark', fileName: 'internal', ext: 'md' }),
      (err) => err.code === 'FORBIDDEN_SYSTEM_PATH' || err.code === 'INVALID_PATH',
    );
    assert.throws(
      () => store.createVaultFolder({ parentRelPath: '', folderName: '../escape' }),
      (err) => err.code === 'INVALID_FILE_NAME' || err.code === 'PATH_OUT_OF_VAULT',
    );

    store.close();

    // Demo workspace creation & editing in DB without touching real disk files
    const demoDir = makeTempDir('oneark-ed-demo-');
    try {
      const demoStore = new WorkspaceStore();
      demoStore.open(demoDir, { mode: 'demo' });
      const demoDoc = demoStore.createVaultDoc({
        dirRelPath: '02-areas',
        fileName: '演示新建笔记',
        ext: 'md',
        initialBody: '# 演示新建笔记\n内容保存在演示库。',
      });
      assert.equal(demoDoc.title, '演示新建笔记');
      const saveDemo = demoStore.saveVaultDoc({
        assetId: demoDoc.assetId,
        content: '# 演示新建笔记\n已更新演示正文关键字。',
      });
      assert.equal(saveDemo.saved, true);
      assert.match(demoStore.getDocumentBody(demoDoc.assetId), /已更新演示正文关键字/);
      demoStore.close();
    } finally {
      fs.rmSync(demoDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpVault, { recursive: true, force: true });
  }
});

test('M4-04 TDD 2: saveVaultDoc preserves CRLF & YAML frontmatter, deduplicates session-level .ark/revisions backups, and restores baseline', () => {
  const tmpVault = makeTempDir('oneark-ed-save-');
  try {
    fs.mkdirSync(path.join(tmpVault, '03-projects'), { recursive: true });
    const initialContent = [
      '---',
      'title: Agent 架构决策',
      'created: 2026-12-20',
      'generatedBy: agent',
      '---',
      '',
      '# Agent 架构决策',
      '',
      '初始第一版结论。',
      '',
    ].join('\r\n');
    const filePath = path.join(tmpVault, '03-projects', 'Agent决策.md');
    fs.writeFileSync(filePath, initialContent, 'utf8');
    const baselineHash = sha256(initialContent);

    const store = new WorkspaceStore();
    store.open(tmpVault, { mode: 'real' });
    const doc = store.getWorkbenchSnapshot(false).docs.find((d) => d.relPath === '03-projects/Agent决策.md');
    assert.ok(doc);

    // Autosave #1 in session
    const v1 = initialContent.replace('初始第一版结论。', '第一次自动保存（保留 CRLF）。');
    const res1 = store.saveVaultDoc({
      assetId: doc.assetId,
      content: v1,
      expectedMtimeMs: doc.mtimeMs,
      expectedHash: baselineHash,
      sessionBaselineHash: baselineHash,
    });
    assert.equal(res1.saved, true);
    assert.equal(res1.sessionBaselineHash, baselineHash);
    assert.equal(res1.sha256, sha256(v1));

    // Autosave #2 and #3 in the SAME editing session
    const v2 = v1.replace('第一次自动保存（保留 CRLF）。', '第二次自动保存。');
    const res2 = store.saveVaultDoc({
      assetId: doc.assetId,
      content: v2,
      expectedMtimeMs: res1.doc.mtimeMs,
      expectedHash: res1.sha256,
      sessionBaselineHash: res1.sessionBaselineHash,
    });
    assert.equal(res2.saved, true);

    const v3 = v2.replace('第二次自动保存。', '第三次定稿保存（含检索词：量子拓扑索引）。');
    const res3 = store.saveVaultDoc({
      assetId: doc.assetId,
      content: v3,
      expectedMtimeMs: res2.doc.mtimeMs,
      expectedHash: res2.sha256,
      sessionBaselineHash: res2.sessionBaselineHash,
    });
    assert.equal(res3.saved, true);

    // Verify CRLF and frontmatter preserved byte-for-byte on disk
    const onDisk = fs.readFileSync(filePath, 'utf8');
    assert.equal(onDisk, v3);
    assert.ok(onDisk.includes('\r\n'));

    // Verify ONLY ONE revision file was written for the entire session (no autosave bloat!)
    const revDir = path.join(tmpVault, '.ark', 'revisions');
    const revFiles = fs.readdirSync(revDir).filter((f) => f.endsWith('.md'));
    assert.deepEqual(revFiles, [`${baselineHash}.md`]);
    assert.equal(fs.readFileSync(path.join(revDir, `${baselineHash}.md`), 'utf8'), initialContent);
    if (process.platform !== 'win32') {
      const mode = fs.statSync(path.join(revDir, `${baselineHash}.md`)).mode & 0o777;
      assert.equal(mode, 0o600);
    }

    // Verify FTS5 search immediately finds the newly saved text
    const searchHits = store.searchWorkbench('量子拓扑索引', { includeArchived: true });
    assert.equal(searchHits.docHits.length, 1);
    assert.equal(searchHits.docHits[0].doc.assetId, doc.assetId);

    // Restore session baseline revision (backs up v3 before restoring initialContent)
    const restored = store.restoreDocRevision({
      assetId: doc.assetId,
      revisionHash: baselineHash,
    });
    assert.equal(restored.sha256, baselineHash);
    assert.equal(fs.readFileSync(filePath, 'utf8'), initialContent);
    assert.ok(fs.existsSync(path.join(revDir, `${sha256(v3)}.md`)));

    store.close();
  } finally {
    fs.rmSync(tmpVault, { recursive: true, force: true });
  }
});

test('M4-04 TDD 3: Dual optimistic lock prevents overwriting external edits, forceOverwrite backs up external version, and watcher suppresses self-writes', () => {
  const tmpVault = makeTempDir('oneark-ed-conflict-');
  try {
    const filePath = path.join(tmpVault, '并发笔记.md');
    const orig = '# 并发笔记\n原始段落。\n';
    fs.writeFileSync(filePath, orig, 'utf8');

    const store = new WorkspaceStore();
    store.open(tmpVault, { mode: 'real' });
    const doc = store.getWorkbenchSnapshot(false).docs.find((d) => d.relPath === '并发笔记.md');
    assert.ok(doc);

    // 1. Self-write suppression: saving through store should NOT surface in syncFromWatcher updatedIds
    const selfEdit = '# 并发笔记\n用户本机保存第一版。\n';
    const selfSaved = store.saveVaultDoc({
      assetId: doc.assetId,
      content: selfEdit,
      expectedMtimeMs: doc.mtimeMs,
      expectedHash: sha256(orig),
    });
    assert.equal(selfSaved.saved, true);

    const watchAfterSelf = store.syncFromWatcher();
    const selfUpdatedIds = watchAfterSelf.event?.updatedIds ?? [];
    assert.equal(
      selfUpdatedIds.includes(doc.assetId),
      false,
      'Self-saved assetId must be suppressed from external change notification',
    );

    // 2. Simulate external Agent modifying disk file mid-edit
    const externalText = '# 并发笔记\n外部 Agent 刚刚写入的新分析结论。\n';
    fs.writeFileSync(filePath, externalText, 'utf8');
    const externalHash = sha256(externalText);

    // Attempting normal save with stale expectedHash returns conflict without touching disk
    const conflictRes = store.saveVaultDoc({
      assetId: doc.assetId,
      content: '# 并发笔记\n用户在旧基线上的草稿。\n',
      expectedMtimeMs: selfSaved.doc.mtimeMs,
      expectedHash: selfSaved.sha256,
    });
    assert.equal(conflictRes.saved, false);
    assert.ok(conflictRes.conflict);
    assert.equal(conflictRes.conflict.diskContent, externalText);
    assert.equal(conflictRes.conflict.diskHash, externalHash);
    assert.equal(fs.readFileSync(filePath, 'utf8'), externalText);

    // External modification MUST still be reported by syncFromWatcher when disk actually diverges
    const watchAfterExternal = store.syncFromWatcher();
    assert.ok(watchAfterExternal.event?.updatedIds.includes(doc.assetId));

    // 3. Explicit forceOverwrite backs up externalText to .ark/revisions/<externalHash>.md first
    const forcedText = '# 并发笔记\n用户确认合并后覆盖定稿。\n';
    const forcedRes = store.saveVaultDoc({
      assetId: doc.assetId,
      content: forcedText,
      forceOverwrite: true,
    });
    assert.equal(forcedRes.saved, true);
    assert.equal(fs.readFileSync(filePath, 'utf8'), forcedText);
    assert.equal(
      fs.readFileSync(path.join(tmpVault, '.ark', 'revisions', `${externalHash}.md`), 'utf8'),
      externalText,
    );

    store.close();
  } finally {
    fs.rmSync(tmpVault, { recursive: true, force: true });
  }
});

test('M4-04 TDD 4: toggleDocTask surgically toggles GFM checkboxes outside frontmatter and fenced code blocks', () => {
  const tmpVault = makeTempDir('oneark-ed-tasks-');
  try {
    const md = [
      '---',
      'title: 任务清单测试',
      '---',
      '',
      '```markdown',
      '- [ ] 代码块里的示例任务绝不能被误改',
      '```',
      '',
      '- [ ] 第一项真实待办',
      '  * [x] 第二项缩进已完成任务',
      '1. [ ] 第三项有序列表任务',
      '',
    ].join('\r\n');
    const filePath = path.join(tmpVault, '任务清单.md');
    fs.writeFileSync(filePath, md, 'utf8');

    const store = new WorkspaceStore();
    store.open(tmpVault, { mode: 'real' });
    const doc = store.getWorkbenchSnapshot(false).docs[0];

    const toggled1 = store.toggleDocTask({
      assetId: doc.assetId,
      taskIndex: 0,
      checked: true,
    });
    assert.equal(toggled1.saved, true);

    const toggled2 = store.toggleDocTask({
      assetId: doc.assetId,
      taskIndex: 1,
      checked: false,
    });
    assert.equal(toggled2.saved, true);

    const after = fs.readFileSync(filePath, 'utf8');
    assert.ok(after.includes('- [ ] 代码块里的示例任务绝不能被误改'), 'Code block task must remain untouched');
    assert.ok(after.includes('- [x] 第一项真实待办'), 'First real task should be checked');
    assert.ok(after.includes('  * [ ] 第二项缩进已完成任务'), 'Second real task should be unchecked');
    assert.ok(after.includes('1. [ ] 第三项有序列表任务'), 'Third real task should remain unchecked');
    assert.ok(after.includes('\r\n'), 'CRLF line endings should be preserved');

    store.close();
  } finally {
    fs.rmSync(tmpVault, { recursive: true, force: true });
  }
});

test('M4-04 TDD 5: Lossless renameVaultDoc (incl. case-only), renameVaultFolder, favorites & goal-link preservation, and safe trashVaultDoc + path reuse', async () => {
  const tmpVault = makeTempDir('oneark-ed-lifecycle-');
  try {
    fs.mkdirSync(path.join(tmpVault, '02-areas', 'AI笔记'), { recursive: true });
    const noteA = path.join(tmpVault, '02-areas', 'AI笔记', 'agent-note.md');
    const noteB = path.join(tmpVault, '02-areas', 'AI笔记', 'sub-note.md');
    fs.writeFileSync(noteA, '# Agent 核心笔记\n重要原件内容。\n', 'utf8');
    fs.writeFileSync(noteB, '# 配套笔记\n同目录第二篇。\n', 'utf8');

    let store = new WorkspaceStore();
    store.open(tmpVault, { mode: 'real' });

    const snap0 = store.getWorkbenchSnapshot(false);
    const docA = snap0.docs.find((d) => d.relPath === '02-areas/AI笔记/agent-note.md');
    const docB = snap0.docs.find((d) => d.relPath === '02-areas/AI笔记/sub-note.md');
    assert.ok(docA && docB);
    const origAssetIdA = docA.assetId;
    const origAssetIdB = docB.assetId;

    // Mark docA as read & favorite & linked to a goal
    store.setDocReadStatus(origAssetIdA, true);
    const fav0 = readFavorites(tmpVault);
    writeFavorites(
      tmpVault,
      {
        revision: fav0.revision,
        folders: [],
        items: [
          {
            id: 'fav_doc_a',
            kind: 'document',
            folderId: null,
            title: docA.title,
            relPath: docA.relPath,
            assetId: origAssetIdA,
            note: '核心收藏',
            tags: ['AI'],
            createdAt: new Date().toISOString(),
          },
        ],
      },
      store.getDataDb(),
    );
    const cmdCtx = { workspaceId: store.getDataDb().getWorkspaceId(), requestId: 'req_goal_1', actor: 'user' };
    const goal = store.getDataDb().goals.create(cmdCtx, {
      title: '构建本地知识工作台',
      horizon: 'medium',
    });
    store.getDataDb().goals.setLink(
      { ...cmdCtx, requestId: 'req_goal_link_1' },
      {
        goalId: goal.goalId,
        kind: 'document',
        targetId: origAssetIdA,
        linked: true,
      },
    );

    // 1. Case-only rename on macOS/Windows case-insensitive FS
    const caseRenamed = store.renameVaultDoc({
      assetId: origAssetIdA,
      newName: 'Agent-Note.md',
    });
    assert.equal(caseRenamed.assetId, origAssetIdA);
    assert.equal(caseRenamed.relPath, '02-areas/AI笔记/Agent-Note.md');

    // 2. Full title rename
    const renamedA = store.renameVaultDoc({
      assetId: origAssetIdA,
      newName: '智能体深度架构.md',
    });
    assert.equal(renamedA.assetId, origAssetIdA);
    assert.equal(renamedA.relPath, '02-areas/AI笔记/智能体深度架构.md');
    assert.equal(renamedA.title, '智能体深度架构');
    assert.equal(renamedA.readStatus, 'read');

    // 3. Rename parent folder 02-areas/AI笔记 -> 02-areas/Agent工程
    const folderRenamed = store.renameVaultFolder({
      folderRelPath: '02-areas/AI笔记',
      newFolderName: 'Agent工程',
    });
    assert.equal(folderRenamed.oldRelPath, '02-areas/AI笔记');
    assert.equal(folderRenamed.newRelPath, '02-areas/Agent工程');
    assert.equal(folderRenamed.movedCount, 2);

    // Verify assetIds, readStatus, favorites relPath, goal link, and FTS5 all survived intact!
    const docsAfterMove = store.getWorkbenchSnapshot(false).docs;
    const movedA = docsAfterMove.find((d) => d.assetId === origAssetIdA);
    const movedB = docsAfterMove.find((d) => d.assetId === origAssetIdB);
    assert.ok(movedA && movedB);
    assert.equal(movedA.relPath, '02-areas/Agent工程/智能体深度架构.md');
    assert.equal(movedA.readStatus, 'read');
    assert.equal(movedB.relPath, '02-areas/Agent工程/sub-note.md');

    const favAfter = readFavorites(tmpVault);
    assert.equal(favAfter.items[0].relPath, '02-areas/Agent工程/智能体深度架构.md');
    assert.equal(favAfter.items[0].assetId, origAssetIdA);

    const overview = store.getDataDb().goals.overview();
    assert.ok(overview.documents.some((d) => d.goalId === goal.goalId && d.assetId === origAssetIdA));

    const ftsMoved = store.searchWorkbench('智能体深度架构', { includeArchived: true });
    assert.equal(ftsMoved.docHits.length, 1);
    assert.equal(ftsMoved.docHits[0].doc.assetId, origAssetIdA);

    // 4. Safe trashVaultDoc: backs up to .ark/revisions/ + invokes injected trashHandler
    const trashedPaths = [];
    const expectedTrashHash = sha256('# 配套笔记\n同目录第二篇。\n');
    const trashRes = await store.trashVaultDoc(origAssetIdB, async (absPath) => {
      trashedPaths.push(absPath);
      fs.rmSync(absPath, { force: true });
    });
    assert.equal(trashRes.assetId, origAssetIdB);
    assert.equal(trashedPaths.length, 1);
    assert.ok(
      fs.existsSync(path.join(tmpVault, '.ark', 'revisions', `${expectedTrashHash}.md`)),
      'Trashed file must have a revision backup in .ark/revisions/',
    );
    assert.equal(
      store.getWorkbenchSnapshot(false).docs.some((d) => d.assetId === origAssetIdB),
      false,
    );
    assert.equal(
      store.searchWorkbench('同目录第二篇', { includeArchived: true }).docHits.length,
      0,
    );

    // Re-creating a brand-new file at the exact trashed path must succeed cleanly without UNIQUE index errors
    const recreated = store.createVaultDoc({
      dirRelPath: '02-areas/Agent工程',
      fileName: 'sub-note',
      ext: 'md',
      initialBody: '# 全新重建笔记\n同路径重新创建。\n',
    });
    assert.equal(recreated.relPath, '02-areas/Agent工程/sub-note.md');
    assert.notEqual(recreated.assetId, origAssetIdB);

    // Close and reopen WorkspaceStore to verify full persistence
    store.close();
    store = new WorkspaceStore();
    store.open(tmpVault, { mode: 'real' });
    const reopenedDocs = store.getWorkbenchSnapshot(false).docs;
    assert.ok(reopenedDocs.some((d) => d.assetId === origAssetIdA && d.relPath === '02-areas/Agent工程/智能体深度架构.md'));
    assert.ok(reopenedDocs.some((d) => d.assetId === recreated.assetId && d.relPath === '02-areas/Agent工程/sub-note.md'));
    store.close();
  } finally {
    fs.rmSync(tmpVault, { recursive: true, force: true });
  }
});

test('M4-04 TDD 6: savePastedImage writes to sibling assets/ folder and registers instant media preview asset', () => {
  const tmpVault = makeTempDir('oneark-ed-paste-');
  try {
    const store = new WorkspaceStore();
    store.open(tmpVault, { mode: 'real' });

    const doc = store.createVaultDoc({
      dirRelPath: '03-projects/OneArk',
      fileName: '视觉走查笔记',
      ext: 'md',
      initialBody: '# 视觉走查\n\n',
    });

    const pasted = store.savePastedImage({
      docAssetId: doc.assetId,
      dataUrl: `data:image/png;base64,${TINY_PNG_BASE64}`,
      mimeType: 'image/png',
    });

    assert.match(pasted.markdownRelPath, /^assets\/paste-\d{8}-\d{6}-[a-z0-9]{4}\.png$/);
    assert.match(pasted.vaultRelPath, /^03-projects\/OneArk\/assets\/paste-\d{8}-\d{6}-[a-z0-9]{4}\.png$/);
    assert.ok(fs.existsSync(path.join(tmpVault, pasted.vaultRelPath)));

    // Instant media preview lookup works at 0ms without needing a background rescan
    const media = store.getDocMediaFile(pasted.imageDoc.assetId);
    assert.ok(media);
    assert.equal(media.mimeType, 'image/png');
    assert.equal(media.fileTypeCode, 'image');

    // Rejects invalid/non-image dataUrl
    assert.throws(
      () =>
        store.savePastedImage({
          docAssetId: doc.assetId,
          dataUrl: 'data:text/html;base64,PGh0bWw+PC9odG1sPg==',
          mimeType: 'text/html',
        }),
      (err) => err.code === 'UNSUPPORTED_IMAGE_TYPE',
    );

    store.close();
  } finally {
    fs.rmSync(tmpVault, { recursive: true, force: true });
  }
});
