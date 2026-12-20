import fs from 'node:fs';
import path from 'node:path';
import { IGNORED_DIR_NAMES } from '../../../contracts/codes';
import { projectDocumentFolder } from '../../../contracts/project-verification';
import type { DataDb } from '../../storage/data-db';
import { StorageError } from '../../storage/errors';
import { IndexDb } from '../../storage/index-db';
import { toDirContainerCode } from '../../vault/catalog';
import { scanVaultDisk } from '../../vault/scanner';
import { planDiskChanges } from '../../vault/sync';
import { MAX_NOTE_BYTES } from './digest-schedule';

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
  const scan = scanVaultDisk(vault, cache, undefined, { directory: project, include, maxBytes: MAX_NOTE_BYTES, oversized });
  const { upserts, toMarkMissing } = planDiskChanges(
    stored.filter(row => !oversized.has(row.relPath)), scan.files, new Map([[container, 'projects']]),
    new Date().toISOString(), false, true,
  );
  db.transaction(() => {
    if (!authorized()) return;
    if (db.changeVersion() !== version) {
      throw new StorageError('DREAM_SCAN_CHANGED', '扫描期间工作区有更新，请重新领取。');
    }
    if (!upserts.length && !toMarkMissing.length) return;
    const dirty = db.getSetting<boolean>('index_dirty');
    db.applyDiskSyncBatch({ upserts, markMissingIds: toMarkMissing, establishBaselineAt: null });

    // Do not repair or replace a shared index from a partial scan. A restored
    // vault may have no search index yet; its next desktop scan rebuilds it.
    const file = path.join(vault, '.ark', 'index.db');
    if (dirty || !fs.lstatSync(file, { throwIfNoEntry: false })) {
      db.setSetting('index_dirty', true);
      return;
    }
    for (const suffix of ['', '-shm', '-wal', '-journal']) {
      const stat = fs.lstatSync(file + suffix, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new StorageError('INVALID_WORKSPACE_PATH', '搜索索引路径异常。');
    }
    const index = new IndexDb(file, db.getWorkspaceId(), { existingOnly: true });
    try {
      index.applyChanges(toMarkMissing, upserts.map(row => ({ ...row, fileType: row.fileTypeCode, category: row.containerCode })));
    } finally {
      index.close();
    }
  });
}
