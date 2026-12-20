import fs from 'node:fs';
import path from 'node:path';
import { IGNORED_DIR_NAMES } from '../../../contracts/codes';
import { isExcludedProjectName, projectDocumentFolder } from '../../../contracts/project-verification';
import type { DataDb } from '../../storage/data-db';
import { StorageError } from '../../storage/errors';
import { IndexDb } from '../../storage/index-db';
import type { SemanticRoleCode } from '../../types';
import { toDirContainerCode } from '../../vault/catalog';
import { scanVaultDisk } from '../../vault/scanner';
import { planDiskChanges } from '../../vault/sync';
import { MAX_NOTE_BYTES } from './digest-schedule';
import { discoverAgentFrontmatterOutputs } from './frontmatter-discovery';

function applyPartialIndexChanges(
  db: DataDb,
  vault: string,
  toMarkMissing: string[],
  upserts: ReturnType<typeof planDiskChanges>['upserts'],
): void {
  // Do not repair or replace a shared index from a partial scan. A restored
  // vault may have no search index yet; its next desktop scan rebuilds it.
  const dirty = db.getSetting<boolean>('index_dirty');
  const file = path.join(vault, '.ark', 'index.db');
  if (dirty || !fs.lstatSync(file, { throwIfNoEntry: false })) {
    db.setSetting('index_dirty', true);
    return;
  }
  for (const suffix of ['', '-shm', '-wal', '-journal']) {
    const stat = fs.lstatSync(file + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) {
      throw new StorageError('INVALID_WORKSPACE_PATH', '搜索索引路径异常。');
    }
  }
  const index = new IndexDb(file, db.getWorkspaceId(), { existingOnly: true });
  try {
    index.applyChanges(
      toMarkMissing,
      upserts.map((row) => ({ ...row, fileType: row.fileTypeCode, category: row.containerCode })),
    );
  } finally {
    index.close();
  }
}

/**
 * Synchronizes newly written/validated Markdown outputs directly into `assets`,
 * `artifacts` / `capture_digests` (via frontmatter discovery), and `index.db`
 * even when OneArk Desktop is closed.
 */
export function syncOfflineMarkdownOutputs(
  db: DataDb,
  vault: string,
  relPaths: Iterable<string>,
  now = new Date().toISOString(),
): void {
  const targets = new Set(
    [...relPaths]
      .map((p) => p.replaceAll('\\', '/').trim())
      .filter(
        (p) =>
          p.includes('/') &&
          /\.(md|txt)$/i.test(p) &&
          !p.split('/').some((seg) => !seg || seg.startsWith('.') || IGNORED_DIR_NAMES.has(seg) || isExcludedProjectName(seg)),
      ),
  );
  if (!targets.size) return;

  const byParentDir = new Map<string, Set<string>>();
  for (const rel of targets) {
    const parent = path.posix.dirname(rel);
    const group = byParentDir.get(parent) ?? new Set<string>();
    group.add(rel);
    byParentDir.set(parent, group);
  }

  const roleByContainer = new Map<string, SemanticRoleCode>(
    db.getContainersCache().map((c) => [c.containerCode, c.semanticRole]),
  );
  roleByContainer.set('root', 'root');

  const stored = db.listDiskAssets().filter((row) => targets.has(row.relPath));
  const oversized = new Set<string>();
  const scannedFiles = [];
  for (const [dir, dirTargets] of byParentDir) {
    const scan = scanVaultDisk(vault, undefined, undefined, {
      directory: dir,
      include: (relative, directory) => (directory ? false : dirTargets.has(relative)),
      maxBytes: MAX_NOTE_BYTES,
      oversized,
    });
    scannedFiles.push(...scan.files);
  }
  const { upserts } = planDiskChanges(
    stored.filter((row) => !oversized.has(row.relPath)),
    scannedFiles,
    roleByContainer,
    now,
    false,
    true,
  );
  if (!upserts.length) return;

  db.applyDiskSyncBatch({ upserts, markMissingIds: [], establishBaselineAt: null });
  discoverAgentFrontmatterOutputs(db, upserts, now);
  applyPartialIndexChanges(db, vault, [], upserts);
}

// A CLI claim may read one configured project, never activate the whole vault
// (which would also process unrelated handoffs and discover personal documents).
export function refreshDreamProject(db: DataDb, vault: string, project: string, authorized: () => boolean) {
  const container = toDirContainerCode(project.split('/')[0]);
  const version = db.changeVersion();
  if (db.getContainersCache().find(row => row.containerCode === container)?.semanticRole !== 'projects') {
    throw new StorageError('INVALID_DREAM_PROJECT', '该目录已不属于项目，请重新核对授权。');
  }
  const include = (relative: string, directory: boolean) =>
    (directory || /\.(md|txt)$/i.test(relative)) && !relative.includes('\\') &&
    !relative.split('/').some(part => part !== part.trim() || IGNORED_DIR_NAMES.has(part)) &&
    projectDocumentFolder({ relPath: directory ? relative + '/file.md' : relative, semanticRole: 'projects', isInbox: false }) === project;

  const stored = db.listDiskAssets().filter(row => include(row.relPath, false));
  const cache = new Map(stored.filter(row => !row.isMissing).map(row => [row.relPath, row]));
  const oversized = new Set<string>();
  const now = new Date().toISOString();
  const scan = scanVaultDisk(vault, cache, undefined, { directory: project, include, maxBytes: MAX_NOTE_BYTES, oversized });
  const { upserts, toMarkMissing } = planDiskChanges(
    stored.filter(row => !oversized.has(row.relPath)), scan.files, new Map([[container, 'projects']]),
    now, false, true,
  );
  db.transaction(() => {
    if (!authorized()) return;
    if (db.changeVersion() !== version) {
      throw new StorageError('DREAM_SCAN_CHANGED', '扫描期间工作区有更新，请重新领取。');
    }
    if (!upserts.length && !toMarkMissing.length) return;
    db.applyDiskSyncBatch({ upserts, markMissingIds: toMarkMissing, establishBaselineAt: null });
    if (upserts.length > 0) {
      discoverAgentFrontmatterOutputs(db, upserts, now);
    }
    applyPartialIndexChanges(db, vault, toMarkMissing, upserts);
  });
}
