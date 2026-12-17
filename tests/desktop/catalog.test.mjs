import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WorkspaceStore } = require('../../dist/desktop/storage/workspace-store.js');
const { scanVaultDisk } = require('../../dist/desktop/vault/scanner.js');
const { inferSemanticRole } = require('../../dist/desktop/vault/codes.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
  return abs;
}

// Independent recursive counter (skips ignored tool dirs) to reconcile against scanner.
function independentCountVisibleFiles(rootDir) {
  const ignoredDirs = new Set([
    '.git', '.ark', '.idea', '.vscode', '.obsidian', '.trash',
    '.agent', '.agents', '.workbuddy', 'node_modules', '__pycache__', '.venv', 'dist',
  ]);
  const visited = new Set([fs.realpathSync(rootDir)]);
  let count = 0;

  function walk(dir) {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, d.name);
      if (d.isSymbolicLink()) {
        try {
          const real = fs.realpathSync(abs);
          const rel = path.relative(fs.realpathSync(rootDir), real);
          if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
            count += 1; // Out-of-vault symlink file/entry counted as skipped file
            continue;
          }
          const st = fs.statSync(real);
          if (st.isDirectory()) {
            if (!visited.has(real) && !d.name.startsWith('.') && !ignoredDirs.has(d.name)) {
              visited.add(real);
              walk(abs);
            }
          } else if (st.isFile()) {
            count += 1;
          }
        } catch {
          count += 1;
        }
        continue;
      }
      if (d.isDirectory()) {
        if (d.name.startsWith('.') || ignoredDirs.has(d.name)) continue;
        const real = fs.realpathSync(abs);
        if (visited.has(real)) continue;
        visited.add(real);
        walk(abs);
      } else if (d.isFile()) {
        count += 1;
      }
    }
  }
  walk(rootDir);
  return count;
}

test('semantic role inference supports Chinese, English, numbered prefixes, and custom names', () => {
  assert.equal(inferSemanticRole('01-personal'), 'personal');
  assert.equal(inferSemanticRole('Personal'), 'personal');
  assert.equal(inferSemanticRole('01_个人记忆'), 'personal');
  assert.equal(inferSemanticRole('02-areas'), 'areas');
  assert.equal(inferSemanticRole('Knowledge'), 'areas');
  assert.equal(inferSemanticRole('03-projects'), 'projects');
  assert.equal(inferSemanticRole('04-archive'), 'archive');
  assert.equal(inferSemanticRole('00_Inbox'), 'inbox');
  assert.equal(inferSemanticRole('Books'), 'custom');
  assert.equal(inferSemanticRole('随笔集'), 'custom');
});

test('AC02 & AC03: dynamic catalog reconciles 100% with independent walk across 65+ mixed-language, deep, custom, and empty dirs', () => {
  const tmp = makeTempDir('oneark-m103-reconcile-');
  const vault = path.join(tmp, 'vault');
  const outsideFile = path.join(tmp, 'outside-secret.md');
  fs.mkdirSync(vault, { recursive: true });
  fs.writeFileSync(outsideFile, '# secret outside vault', 'utf-8');

  // Top-level diverse directories (no profile.json!)
  fs.mkdirSync(path.join(vault, 'EmptyFolder'), { recursive: true });
  fs.mkdirSync(path.join(vault, '.git'), { recursive: true });
  writeFile(vault, '.git/HEAD', 'ref: refs/heads/main\n');
  writeFile(vault, '.DS_Store', 'junk');
  writeFile(vault, 'README.md', '# Root Guide');
  writeFile(vault, 'raw-binary.bin', 'binary-payload');

  // 7-level deep nested file + Chinese & English dirs + numbered prefixes + same-name files
  writeFile(vault, '01-personal/profile.md', '# Personal Profile');
  writeFile(vault, '01-personal/deep/a/b/c/d/e/level7.md', '# Level 7 Deep Note · 第7层中文正文');
  writeFile(vault, '02-areas/notes.md', '# Areas notes');
  writeFile(vault, '03-projects/notes.md', '# Projects duplicate filename notes');
  writeFile(vault, '04-archive/2025/legacy.html', '<h1>Legacy HTML</h1>');
  writeFile(vault, 'Books/Thinking-Fast-and-Slow.md', '# English Custom Directory Book Note');
  writeFile(vault, '随笔/冬日散记.md', '# 中文自定义目录');

  // Add 58 more files across directories to exceed 65 total supported files (>40 cap test)
  for (let i = 1; i <= 58; i++) {
    const pad = String(i).padStart(2, '0');
    writeFile(vault, `02-areas/batch/doc-${pad}.md`, `# Batch Doc ${pad}\nContent for doc ${pad}`);
  }

  // Symlink escape + cyclic directory symlink
  fs.symlinkSync(outsideFile, path.join(vault, 'Books/escaped-link.md'));
  fs.symlinkSync(path.join(vault, '02-areas'), path.join(vault, '02-areas/self-loop'));

  const store = new WorkspaceStore();
  try {
    const health = store.open(vault, { mode: 'real' });
    const summary = health.lastScan;
    assert.ok(summary);

    // Independent physical count must equal totalSupported + skippedTotal
    const physicalCount = independentCountVisibleFiles(vault);
    assert.equal(summary.totalSupported + summary.skippedTotal, physicalCount);
    assert.equal(summary.totalSupported, 66);
    assert.equal(summary.skippedByReason.hidden_file, 1);
    assert.equal(summary.skippedByReason.unsupported_type, 1);
    assert.equal(summary.skippedByReason.symlink_escape, 1);
    assert.equal(summary.skippedByReason.symlink_loop, 1);
    assert.equal(summary.skippedByReason.ignored_dir, 2); // .git and .ark

    const snap = store.getWorkbenchSnapshot();
    const byCode = new Map(snap.containers.map((c) => [c.containerCode, c]));

    // Every real directory (including EmptyFolder, Books, 随笔, and root) is dynamically discovered
    assert.equal(byCode.get('dir:01-personal')?.fileCount, 2);
    assert.equal(byCode.get('dir:01-personal')?.semanticRole, 'personal');
    assert.equal(byCode.get('dir:02-areas')?.fileCount, 59);
    assert.equal(byCode.get('dir:02-areas')?.semanticRole, 'areas');
    assert.equal(byCode.get('dir:03-projects')?.fileCount, 1);
    assert.equal(byCode.get('dir:03-projects')?.semanticRole, 'projects');
    assert.equal(byCode.get('dir:04-archive')?.fileCount, 1);
    assert.equal(byCode.get('dir:04-archive')?.semanticRole, 'archive');
    assert.equal(byCode.get('dir:Books')?.fileCount, 1);
    assert.equal(byCode.get('dir:Books')?.semanticRole, 'custom');
    assert.equal(byCode.get('dir:随笔')?.fileCount, 1);
    assert.equal(byCode.get('dir:随笔')?.semanticRole, 'custom');
    assert.equal(byCode.get('dir:EmptyFolder')?.fileCount, 0);
    assert.equal(byCode.get('dir:EmptyFolder')?.isEmpty, true);
    assert.equal(byCode.get('root')?.fileCount, 1);

    // Level 7 deep file & >40th doc are both accessible and searchable
    assert.ok(snap.docs.some((d) => d.relPath === '01-personal/deep/a/b/c/d/e/level7.md'));
    assert.equal(store.searchWorkbench('第7层中文正文').docs.length, 1);

    // Underlying data uses language-agnostic codes only
    for (const doc of snap.docs) {
      assert.ok(['unknown', 'unread', 'read'].includes(doc.readStatus));
      assert.ok(['md', 'txt', 'html', 'pdf', 'image', 'audio', 'video', 'office', 'note'].includes(doc.fileTypeCode));
    }
  } finally {
    store.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('AC05: baseline marks historical docs unknown; new drops & old-mtime copies become unread once without mutating files; rename preserves read state', () => {
  const vault = makeTempDir('oneark-m103-ac05-');
  const existingPath = writeFile(vault, 'Notes/history-1.md', '# Historical Doc\nOriginal immutable body.');
  const existingStatBefore = fs.statSync(existingPath);

  const store = new WorkspaceStore();
  try {
    // 1. Baseline scan -> existing files are 'unknown', not 'unread'
    const firstHealth = store.open(vault, { mode: 'real' });
    assert.equal(firstHealth.lastScan?.isBaselineScan, true);
    const snap1 = store.getWorkbenchSnapshot();
    assert.equal(snap1.docs.length, 1);
    assert.equal(snap1.docs[0].readStatus, 'unknown');

    // Mark historical doc as read so we can test rename identity retention
    const histId = snap1.docs[0].assetId;
    store.setDocReadStatus(histId, true);

    // 2. Drop a new file + copy a file with an old 2020 mtime
    const freshPath = writeFile(vault, 'Notes/brand-new.md', '# Fresh Drop\nJust arrived today.');
    const oldCopyPath = writeFile(vault, 'Research/old-mtime-copy.md', '# Old Mtime Copy\nModified in 2020.');
    const oldDate = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(oldCopyPath, oldDate, oldDate);

    const rescan1 = store.rescanVault();
    assert.equal(rescan1.summary.isBaselineScan, false);
    assert.equal(rescan1.summary.newlyDiscovered, 2);

    const freshDoc = rescan1.snapshot.docs.find((d) => d.relPath === 'Notes/brand-new.md');
    const oldCopyDoc = rescan1.snapshot.docs.find((d) => d.relPath === 'Research/old-mtime-copy.md');
    assert.equal(freshDoc?.readStatus, 'unread');
    assert.equal(oldCopyDoc?.readStatus, 'unread');

    // Original files untouched
    assert.equal(fs.statSync(existingPath).mtimeMs, existingStatBefore.mtimeMs);
    assert.equal(fs.statSync(oldCopyPath).mtimeMs, oldDate.getTime());
    assert.equal(fs.readFileSync(freshPath, 'utf-8'), '# Fresh Drop\nJust arrived today.');

    // Idempotent second rescan -> 0 new, no duplicates
    const rescan2 = store.rescanVault();
    assert.equal(rescan2.summary.newlyDiscovered, 0);
    assert.equal(rescan2.snapshot.docs.length, 3);

    // 3. Rename/move the read historical doc -> keeps same assetId and readStatus = 'read'
    fs.mkdirSync(path.join(vault, 'Archive'), { recursive: true });
    fs.renameSync(existingPath, path.join(vault, 'Archive/history-1-renamed.md'));
    const rescan3 = store.rescanVault();
    assert.equal(rescan3.summary.renamedCount, 1);
    const movedDoc = rescan3.snapshot.docs.find((d) => d.relPath === 'Archive/history-1-renamed.md');
    assert.equal(movedDoc?.assetId, histId);
    assert.equal(movedDoc?.readStatus, 'read');

    // 4. Delete index.db and reopen -> index rebuilds with all 3 docs and keeps read state
    const indexPath = firstHealth.indexDb.path;
    store.close();
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${indexPath}${suffix}`, { force: true });
    }
    const reopened = store.open(vault, { mode: 'real' });
    assert.equal(reopened.indexDb.docCount, 3);
    assert.equal(store.getDataDb().getAssetState(histId)?.readStatus, 'read');
    assert.equal(store.searchWorkbench('2020').docs.length, 1);
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('read-only scanVaultDisk works on empty directory without creating any files', () => {
  const emptyDir = makeTempDir('oneark-m103-empty-');
  try {
    const report = scanVaultDisk(emptyDir);
    assert.equal(report.files.length, 0);
    assert.equal(report.topLevelDirs.length, 0);
    assert.equal(fs.readdirSync(emptyDir).length, 0);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('getDocHtmlPreview serves only HTML assets inside the vault and rejects non-HTML or missing IDs', () => {
  const vault = makeTempDir('oneark-m103-html-preview-');
  const store = new WorkspaceStore();
  try {
    writeFile(vault, 'Reports/summary.html', '<!doctype html><html><body><h1>OK</h1></body></html>');
    writeFile(vault, 'Notes/plain.md', '# Not HTML');
    store.open(vault, { mode: 'real' });
    const snap = store.getWorkbenchSnapshot();
    const htmlDoc = snap.docs.find((d) => d.relPath === 'Reports/summary.html');
    const mdDoc = snap.docs.find((d) => d.relPath === 'Notes/plain.md');
    assert.ok(htmlDoc && mdDoc);
    assert.match(store.getDocHtmlPreview(htmlDoc.assetId) || '', /<h1>OK<\/h1>/);
    assert.equal(store.getDocHtmlPreview(mdDoc.assetId), null);
    assert.equal(store.getDocHtmlPreview('non-existent-id'), null);
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});
