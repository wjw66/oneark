import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkVersion, DATA_SCHEMA_VERSION } from '../../storage/migrations';

const snapshotName = 'workspace.snapshot';
const snapshotRelPath = '.oneark-state/' + snapshotName;
const limit = 100 * 1024 * 1024;
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
type Marker = { shared: string; local: string };

function fileStat(file: string) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (info && !info.isFile()) throw Error('预期普通文件：' + path.basename(file));
  return info;
}

function dir(dirPath: string) {
  const info = fs.lstatSync(dirPath, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw Error('预期普通目录：' + path.basename(dirPath));
  return info;
}

function read(file: string): Buffer | undefined {
  const info = fileStat(file);
  if (!info) return;
  if (info.size >= limit) throw Error('业务库已达到 GitHub 单文件限制，请使用独立备份');
  return fs.readFileSync(file);
}

function unchanged(file: string, expected: string | undefined): boolean {
  const latest = read(file);
  return (latest ? digest(latest) : undefined) === expected;
}

function writeAtomic(file: string, data: Buffer | string): void {
  const temp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
  try {
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function assertWorkspaceClosed(ark: string): void {
  for (const name of ['data.db', 'index.db']) {
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (fs.lstatSync(path.join(ark, name + suffix), { throwIfNoEntry: false })) {
        throw Error('工作区仍有数据库日志。请完全退出 OneArk 和写入工具，再重试');
      }
    }
  }
}

function assertGitClean(root: string): void {
  if (!fs.lstatSync(path.join(root, '.git'), { throwIfNoEntry: false })) return;
  const conflicts = execFileSync('git', ['-C', root, 'ls-files', '-u', '--', snapshotRelPath], { encoding: 'utf8' });
  if (conflicts.trim()) throw Error('Git 业务快照有未解决的冲突，请先保留并核对两端版本');
}

function validateDb(db: DatabaseSync): string {
  if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok' || checkVersion(db) !== DATA_SCHEMA_VERSION) {
    throw Error('业务快照校验失败或版本不同，请用同版本 OneArk');
  }
  const meta = db.prepare('SELECT value FROM workspace_meta WHERE key=?');
  const id = meta.get('workspace_id')?.value;
  if (typeof id !== 'string' || !id || meta.get('workspace_mode')?.value !== 'real') {
    throw Error('只支持 OneArk 正式知识库的业务快照');
  }
  return id;
}

function validate(data: Buffer): string {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-state-check-'));
  try {
    const file = path.join(temporary, 'check.db');
    fs.writeFileSync(file, data, { mode: 0o600 });
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return validateDb(db);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 4 });
  }
}

/**
 * Produces a compacted Git business snapshot from `.ark/data.db` without mutating the live database:
 * strips redundant `assets.body` full-text cache for disk-backed files (`is_inbox = 0`, whose
 * authoritative files already live in the Git repository and repopulate `data.db` + `index.db` on open),
 * while keeping `is_inbox = 1` quick captures, read states, fingerprints, tasks, goals, reviews and Dream ledgers intact.
 */
function buildCompactedSnapshot(local: Buffer): Buffer {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-state-compact-'));
  try {
    const file = path.join(temporary, 'compact.db');
    fs.writeFileSync(file, local, { mode: 0o600 });
    const db = new DatabaseSync(file);
    try {
      validateDb(db);
      db.exec('PRAGMA journal_mode = DELETE');
      db.exec("UPDATE assets SET body = '' WHERE is_inbox = 0 AND body <> ''");
      db.exec('VACUUM');
      validateDb(db);
    } finally {
      db.close();
    }
    const compacted = fs.readFileSync(file);
    if (compacted.byteLength >= limit) {
      throw Error('业务库已达到 GitHub 单文件限制，请使用独立备份');
    }
    return compacted;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 4 });
  }
}

function readMarker(file: string): Marker | undefined {
  if (!fileStat(file)) return;
  const marker = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!/^[a-f0-9]{64}$/.test(marker?.shared) || !/^[a-f0-9]{64}$/.test(marker?.local)) {
    throw Error('本机同步记录无效，请保留业务库和 Git 快照后再核对');
  }
  return marker;
}

function context(vault: string) {
  const root = fs.realpathSync(vault);
  if (!dir(root)) throw Error('知识库目录不存在');
  const ark = path.join(root, '.ark');
  const sharedDir = path.join(root, '.oneark-state');
  dir(ark);
  dir(sharedDir);
  assertWorkspaceClosed(ark);
  assertGitClean(root);
  const markerFile = path.join(ark, 'git-state.json');
  const localFile = path.join(ark, 'data.db');
  const sharedFile = path.join(sharedDir, snapshotName);
  return { root, ark, sharedDir, markerFile, localFile, sharedFile,
    marker: readMarker(markerFile), local: read(localFile), shared: read(sharedFile) };
}

export function exportGitState(vault: string) {
  const { root, ark, sharedDir, markerFile, localFile, sharedFile, marker, local, shared } = context(vault);
  if (!local) throw Error('请先在 OneArk 打开知识库，然后完全退出应用');
  const localSha = digest(local);
  const sharedSha = shared ? digest(shared) : undefined;
  if (sharedSha && sharedSha !== marker?.shared && sharedSha !== localSha) {
    throw Error('Git 已有另一份业务快照，请先核对并导入，当前版本未被覆盖');
  }
  if (marker && marker.local === localSha && sharedSha && marker.shared === sharedSha) {
    validate(local);
    assertWorkspaceClosed(ark);
    assertGitClean(root);
    if (!unchanged(localFile, localSha) || !unchanged(sharedFile, sharedSha)) {
      throw Error('业务库或 Git 快照刚刚变化，请重新核对');
    }
    return { snapshot: snapshotRelPath, sha256: sharedSha, changed: false };
  }
  const compacted = buildCompactedSnapshot(local);
  const nextSharedSha = digest(compacted);
  assertWorkspaceClosed(ark);
  assertGitClean(root);
  if (!unchanged(localFile, localSha) || !unchanged(sharedFile, sharedSha)) throw Error('业务库或 Git 快照刚刚变化，请重新核对');
  const changed = sharedSha !== nextSharedSha;
  if (changed) {
    fs.mkdirSync(sharedDir, { recursive: true, mode: 0o700 });
    writeAtomic(sharedFile, compacted);
  }
  writeAtomic(markerFile, JSON.stringify({ shared: nextSharedSha, local: localSha }) + '\n');
  return { snapshot: snapshotRelPath, sha256: nextSharedSha, changed };
}

export function importGitState(vault: string) {
  const { root, ark, markerFile, localFile, sharedFile, marker, local, shared } = context(vault);
  if (!shared) throw Error('找不到 Git 业务快照，请先拉取知识库');
  const sharedSha = digest(shared);
  const localSha = local ? digest(local) : undefined;
  const workspaceId = validate(shared);
  let backupPath: string | undefined;
  if (local && localSha !== sharedSha) {
    if (marker?.local !== localSha) {
      throw Error('本机有独立或未导出的业务状态，已保留两端数据。请在新克隆中导入，或先核对本机变更');
    }
    if (validate(local) !== workspaceId) throw Error('工作空间不一致，已保留两端数据');
  }

  assertWorkspaceClosed(ark);
  assertGitClean(root);
  if (!unchanged(localFile, localSha) || !unchanged(sharedFile, sharedSha)) throw Error('业务库或 Git 快照刚刚变化，请重新核对');
  fs.mkdirSync(ark, { recursive: true, mode: 0o700 });
  if (localSha !== sharedSha) {
    const backups = path.join(ark, 'backups');
    const index = path.join(ark, 'index.db');
    const id = randomUUID();
    if (local || fileStat(index)) {
      dir(backups);
      fs.mkdirSync(backups, { mode: 0o700, recursive: true });
    }
    if (local) {
      backupPath = path.join(backups, `before-git-import-${id}.db`);
      writeAtomic(backupPath, local);
    }
    // Keep the old index for diagnosis. OneArk rebuilds it for the restored state.
    if (fileStat(index)) fs.renameSync(index, path.join(backups, `index-before-git-import-${id}.db`));
    writeAtomic(localFile, shared);
  }
  writeAtomic(markerFile, JSON.stringify({ shared: sharedSha, local: sharedSha }) + '\n');
  return { snapshot: snapshotRelPath, sha256: sharedSha, changed: localSha !== sharedSha, backupPath };
}
