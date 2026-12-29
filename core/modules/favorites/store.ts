import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { favoriteUrl, type Favorite, type FavoriteCollection, type FavoriteFolder, type FavoriteSnapshot } from '../../../contracts/favorites';
import type { DataDb } from '../../storage/data-db';

const name = '.oneark-favorites.json';

export class FavoriteStoreError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

function invalid(): never {
  throw new FavoriteStoreError('FAVORITES_INVALID', '收藏文件格式有误，请检查 JSON 或先解决 Git 合并冲突');
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function string(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max) invalid();
  return value.trim();
}

function id(value: unknown): string {
  const key = string(value, 80);
  if (!/^[a-zA-Z0-9_-]+$/.test(key)) invalid();
  return key;
}

function date(value: unknown): string {
  const text = string(value, 30);
  if (!Number.isFinite(Date.parse(text))) invalid();
  return text;
}

function validate(value: unknown): FavoriteCollection {
  const input = record(value);
  if (!Array.isArray(input.folders) || !Array.isArray(input.items)) invalid();
  const folders: FavoriteFolder[] = input.folders.map((value) => {
    const folder = record(value);
    const title = string(folder.title, 80);
    if (!title) invalid();
    const purpose = folder.purpose === undefined ? '' : string(folder.purpose, 500);
    return { id: id(folder.id), title, parentId: folder.parentId === null ? null : id(folder.parentId), ...(purpose ? { purpose } : {}) };
  });
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  if (byId.size !== folders.length) invalid();
  for (const folder of folders) {
    const seen = new Set([folder.id]);
    let parentId = folder.parentId;
    while (parentId !== null) {
      const parent = byId.get(parentId);
      if (!parent || seen.has(parentId)) invalid();
      seen.add(parentId);
      parentId = parent.parentId;
    }
  }
  const itemIds = new Set<string>();
  const targets = new Set<string>();
  const items: Favorite[] = input.items.map((value) => {
    const item = record(value);
    const folderId = item.folderId === null ? null : id(item.folderId);
    const itemId = id(item.id);
    const title = string(item.title, 240);
    const createdAt = date(item.createdAt);
    if (!title || itemIds.has(itemId) || (folderId && !byId.has(folderId))
      || !Array.isArray(item.tags)) invalid();
    itemIds.add(itemId);
    const common = {
      id: itemId, folderId, title, createdAt, note: string(item.note, 2000),
      ...(item.archivedAt === undefined ? {} : { archivedAt: date(item.archivedAt) }),
      tags: [...new Set(item.tags.map(tag => string(tag, 40)).filter(Boolean))],
    };
    let result: Favorite;
    if (item.kind === 'url') {
      result = { ...common, kind: 'url', url: favoriteUrl(string(item.url, 4096)) };
      if (item.linkCheck !== undefined) {
        const { checkedAt, outcome, status } = record(item.linkCheck);
        if (outcome !== 'reachable' && outcome !== 'gone' && outcome !== 'unknown') invalid();
        if (status !== undefined && (typeof status !== 'number' || !Number.isInteger(status) || status < 100 || status > 599)) invalid();
        result.linkCheck = { checkedAt: date(checkedAt), outcome, status };
      }
    } else if (item.kind === 'document') {
      const relPath = string(item.relPath, 4096);
      if (/[:\\\x00]/.test(relPath) || relPath.split('/').some(part => !part || part === '.' || part === '..')) invalid();
      result = { ...common, kind: 'document', relPath, assetId: id(item.assetId) };
      if (item.reviewedVersion !== undefined) {
        const version = string(item.reviewedVersion, 64);
        if (!/^[0-9a-f]{64}$/.test(version)) invalid();
        result.reviewedVersion = version;
      }
    } else {
      invalid();
    }
    const key = result.kind === 'url' ? result.url : result.relPath;
    if (targets.has(key)) invalid();
    targets.add(key);
    return result;
  });
  return { folders, items };
}

export function readFavorites(vault: string): FavoriteSnapshot {
  const file = path.join(vault, name);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { revision: '', items: [], folders: [] };
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) invalid();
  const raw = fs.readFileSync(file, 'utf8');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { invalid(); }
  if (record(parsed).version !== 1) invalid();
  return { ...validate(parsed), revision: createHash('sha256').update(raw).digest('hex') };
}

function renameWithRetrySync(src: string, dest: string): void {
  const retryCodes = new Set(['EPERM', 'EACCES', 'EBUSY']);
  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code ?? '';
      if (!retryCodes.has(code) || attempt === 4) throw err;
      const waitUntil = Date.now() + 25 * (attempt + 1);
      while (Date.now() < waitUntil) {
        // brief synchronous backoff for Windows file indexers / AV scanners
      }
    }
  }
  throw lastErr;
}

export function writeFavorites(vault: string, input: FavoriteSnapshot, db?: DataDb): FavoriteSnapshot {
  const { folders, items } = validate(input);
  if (db) {
    const prior = new Set(readFavorites(vault).items.map(item => item.id));
    for (const item of items) {
      if (item.kind === 'document' && !prior.has(item.id) && !item.reviewedVersion) {
        const source = db.getDocPreviewMeta(item.assetId);
        if (source?.relPath === item.relPath && source.fingerprint) item.reviewedVersion = source.fingerprint;
      }
    }
  }
  const raw = JSON.stringify({ version: 1, folders, items }, null, 2) + '\n';
  if (Buffer.byteLength(raw) > 8 * 1024 * 1024) invalid();
  const temp = path.join(vault, `${name}.${randomUUID()}.tmp`);
  fs.writeFileSync(temp, raw, { flag: 'wx' });
  try {
    if (readFavorites(vault).revision !== input.revision) {
      throw new FavoriteStoreError('FAVORITES_CHANGED', '收藏已被修改，请刷新后重试');
    }
    renameWithRetrySync(temp, path.join(vault, name));
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return { folders, items, revision: createHash('sha256').update(raw).digest('hex') };
}

export function withFavoriteSources(snapshot: FavoriteSnapshot, db: DataDb): FavoriteSnapshot {
  const documents = snapshot.items.filter(item => item.kind === 'document');
  if (!documents.length) return snapshot;
  const active = db.listDiskAssets().filter(asset => !asset.isMissing);
  const byId = new Map(active.map(asset => [asset.assetId, asset]));
  const byPath = new Map(active.map(asset => [asset.relPath, asset]));
  return { ...snapshot, sources: Object.fromEntries(documents.map(item => {
    const source = byId.get(item.assetId) ?? byPath.get(item.relPath);
    return [item.id, source ? { relPath: source.relPath, assetId: source.assetId, version: source.fingerprint } : null];
  })) };
}
