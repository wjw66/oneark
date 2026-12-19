import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkVersion, DATA_SCHEMA_VERSION } from '../../storage/migrations';
import { isPathInside } from '../../vault/path';
import { assertWorkspaceClosed } from './git-state';

const MANIFEST = 'oneark-backup.json';
const BUSINESS_DB = '.ark/data.db';
const WORKSPACE_DIR = 'vault';
const ARK_DATA = new Set(['inbox', 'revisions', 'proposals', 'handoff', 'data.db', 'profile.json']);
const EXCLUDED = new Set(['.git', '.oneark-state', '.DS_Store', 'Thumbs.db']);
interface Entry { path: string; bytes: number; sha256: string }
interface Manifest { version: 1; workspaceId: string; createdAt: string; files: Entry[]; folders: string[] }

function entryName(name: string) {
  if (!name || /[ .]$/.test(name) || /[<>:"|?*\\/\x00-\x1f]/.test(name) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) {
    throw Error(`此名称无法跨平台恢复：${name}`);
  }
}

function inventory(root: string) {
  const files: string[] = [];
  const folders: string[] = [];
  const walk = (relative: string) => {
    const folder = path.join(root, relative);
    if (!fs.lstatSync(folder).isDirectory()) throw Error(`不是普通目录：${relative || '.'}`);
    const names = new Set<string>();
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (EXCLUDED.has(entry.name) || (relative === '.ark' && !ARK_DATA.has(entry.name))) continue;
      entryName(entry.name);
      const key = entry.name.normalize('NFC').toLowerCase();
      if (names.has(key)) throw Error(`同目录存在大小写或规范化冲突：${relative || '.'}/${entry.name}`);
      names.add(key);
      const rel = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        folders.push(rel);
        walk(rel);
      }
      else if (entry.isFile()) files.push(rel);
      else throw Error(`备份范围内存在符号链接或特殊文件：${rel}`);
    }
  };
  walk('');
  return { files: files.sort(), folders: folders.sort() };
}

function checksum(root: string, rel: string): Entry {
  const file = path.join(root, rel);
  const info = fs.lstatSync(file);
  if (!info.isFile() || !isPathInside(root, fs.realpathSync(file))) throw Error(`文件已变化：${rel}`);
  const fd = fs.openSync(file, 'r');
  try {
    const data = Buffer.allocUnsafe(128 * 1024);
    const hash = createHash('sha256');
    let total = 0;
    let length: number;
    while ((length = fs.readSync(fd, data, 0, data.length, null)) > 0) {
      hash.update(data.subarray(0, length));
      total += length;
    }
    if (total !== info.size || fs.fstatSync(fd).mtimeMs !== info.mtimeMs) throw Error(`文件正在变化：${rel}`);
    return { path: rel, bytes: total, sha256: hash.digest('hex') };
  } finally { fs.closeSync(fd); }
}

function verifyDb(root: string): string {
  const db = new DatabaseSync(path.join(root, BUSINESS_DB), { readOnly: true });
  try {
    if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok' || checkVersion(db) !== DATA_SCHEMA_VERSION) {
      throw Error('业务库校验失败或版本不同，请用同版本 OneArk。');
    }
    const get = db.prepare('SELECT value FROM workspace_meta WHERE key=?');
    const id = get.get('workspace_id')?.value;
    if (typeof id !== 'string' || !id || get.get('workspace_mode')?.value !== 'real') throw Error('不是正式知识库。');
    return id;
  } finally { db.close(); }
}

function copy(origin: string, target: string, relative: string) {
  const dest = path.join(target, relative);
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  fs.copyFileSync(path.join(origin, relative), dest, fs.constants.COPYFILE_EXCL);
}

function verifyFiles(root: string, files: Entry[], folders: string[]) {
  const { files: list, folders: currentFolders } = inventory(root);
  if (folders.length !== currentFolders.length || currentFolders.some((rel, index) => rel !== folders[index])) {
    throw Error('目录清单已变化。');
  }
  if (list.length !== files.length || list.some((rel, index) => rel !== files[index]?.path)) throw Error('文件清单已变化。');
  if (!list.includes(BUSINESS_DB)) throw Error('缺少业务库。');
  for (const expected of files) {
    const current = checksum(root, expected.path);
    if (current.bytes !== expected.bytes || current.sha256 !== expected.sha256) throw Error(`文件校验失败：${expected.path}`);
  }
}

function staged<T>(source: string, destination: string, action: (stage: string) => T): T {
  const target = path.join(fs.realpathSync(path.dirname(path.resolve(destination))), path.basename(path.resolve(destination)));
  if (source === target || isPathInside(source, target)) throw Error('目标必须在源目录之外。');
  if (fs.lstatSync(target, { throwIfNoEntry: false })) throw Error('目标已存在，请使用新目录。');
  const stage = fs.mkdtempSync(path.join(path.dirname(target), '.oneark-copy-'));
  try {
    const result = action(stage);
    const children = fs.readdirSync(stage);
    fs.mkdirSync(target, { mode: 0o700 });
    const published: string[] = [];
    try {
      for (const child of children) {
        fs.renameSync(path.join(stage, child), path.join(target, child));
        published.push(child);
      }
    } catch (issue) {
      for (const child of published.reverse()) fs.renameSync(path.join(target, child), path.join(stage, child));
      fs.rmdirSync(target);
      throw issue;
    }
    return result;
  } finally { fs.rmSync(stage, { recursive: true, force: true, maxRetries: 4 }); }
}

export function backupWorkspace(vault: string, destination: string) {
  const source = fs.realpathSync(vault);
  assertWorkspaceClosed(path.join(source, '.ark'));
  const inventoryList = inventory(source);
  const folders = inventoryList.folders;
  const files = inventoryList.files.map(relative => checksum(source, relative));
  return staged(source, destination, stage => {
    const root = path.join(stage, WORKSPACE_DIR);
    for (const folder of folders) fs.mkdirSync(path.join(root, folder), { recursive: true, mode: 0o700 });
    for (const entry of files) copy(source, root, entry.path);
    verifyFiles(root, files, folders);
    const workspaceId = verifyDb(root);
    assertWorkspaceClosed(path.join(source, '.ark'));
    verifyFiles(source, files, folders);
    const manifest: Manifest = { version: 1, workspaceId, createdAt: new Date().toISOString(), files, folders };
    fs.writeFileSync(path.join(stage, MANIFEST), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
    return { directory: path.resolve(destination), files: files.length, workspaceId };
  });
}

function readManifest(backup: string): Manifest {
  const file = path.join(backup, MANIFEST);
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.size > 64 * 1024 * 1024) throw Error('备份清单不可读。');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest;
  if (manifest?.version !== 1 || typeof manifest.workspaceId !== 'string' ||
      !Array.isArray(manifest.files) || !Array.isArray(manifest.folders)) {
    throw Error('备份清单格式无效。');
  }
  return manifest;
}

export function restoreWorkspace(directory: string, destination: string) {
  const backup = fs.realpathSync(directory);
  const manifest = readManifest(backup);
  const source = path.join(backup, WORKSPACE_DIR);
  verifyFiles(source, manifest.files, manifest.folders);
  return staged(backup, destination, stage => {
    for (const folder of manifest.folders) fs.mkdirSync(path.join(stage, folder), { recursive: true, mode: 0o700 });
    for (const entry of manifest.files) copy(source, stage, entry.path);
    verifyFiles(stage, manifest.files, manifest.folders);
    const workspaceId = verifyDb(stage);
    if (workspaceId !== manifest.workspaceId) throw Error('备份清单与业务库不属于同一工作区。');
    return { directory: path.resolve(destination), files: manifest.files.length, workspaceId };
  });
}
