import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { UiSnapshotInfo } from './types';

const ACTIVE_SLOT_DIR = 'active';
const BUILD_STAMP_FILE = '.build-stamp.json';
export const FACTORY_STAMP_FILE = '.factory-stamp.json';
const SNAPSHOT_META_FILE = 'snapshot.json';
const SNAPSHOT_PAYLOAD_DIR = 'payload';
const DEFAULT_MAX_SNAPSHOTS = 30;
const IGNORED_UI_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', FACTORY_STAMP_FILE]);

import { UiSecurityError, isPathInside } from '../core/vault/path';
export { UiSecurityError, resolveVaultFilePath } from '../core/vault/path';
interface BuildStamp {
  factoryBuildId: string;
  appVersion?: string;
  slotStatKey?: string;
  syncedAt: string;
}

const statFingerprintCache = new Map<string, { statKey: string; buildId: string }>();

export function computeDirectoryStatKey(dirPath: string): string {
  if (!fs.existsSync(dirPath)) return 'missing';
  const hash = crypto.createHash('sha256');
  let count = 0;

  function walk(currentDir: string, relBase: string): void {
    const entries = fs
      .readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of entries) {
      if (IGNORED_UI_FILES.has(dirent.name) || dirent.name === BUILD_STAMP_FILE) continue;
      const abs = path.join(currentDir, dirent.name);
      const rel = relBase ? `${relBase}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        walk(abs, rel);
      } else if (dirent.isFile()) {
        const st = fs.statSync(abs);
        count++;
        hash.update(`${rel}:${st.size}:${st.mtimeMs}:${st.ctimeMs}\0`);
      }
    }
  }

  walk(dirPath, '');
  return count === 0 ? 'empty' : hash.digest('hex').slice(0, 16);
}

function getFastFactoryBuildId(factoryUiDir: string): string {
  const stampFile = path.join(factoryUiDir, FACTORY_STAMP_FILE);
  if (fs.existsSync(stampFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(stampFile, 'utf-8')) as { factoryBuildId?: string; statKey?: string };
      if (typeof parsed.factoryBuildId === 'string' && parsed.factoryBuildId.trim()) {
        if (!parsed.statKey || parsed.statKey === computeDirectoryStatKey(factoryUiDir)) {
          return parsed.factoryBuildId.trim();
        }
      }
    } catch {
      // Fall back to full content hash below.
    }
  }
  const statKey = computeDirectoryStatKey(factoryUiDir);
  const cached = statFingerprintCache.get(factoryUiDir);
  if (cached && cached.statKey === statKey) return cached.buildId;
  const buildId = computeDirectoryFingerprint(factoryUiDir);
  statFingerprintCache.set(factoryUiDir, { statKey, buildId });
  return buildId;
}

function getFastActiveBuildId(activeDir: string, stamp: BuildStamp | null): string {
  const statKey = computeDirectoryStatKey(activeDir);
  if (stamp?.slotStatKey && stamp.slotStatKey === statKey) {
    statFingerprintCache.set(activeDir, { statKey, buildId: stamp.factoryBuildId });
    return stamp.factoryBuildId;
  }
  const cached = statFingerprintCache.get(activeDir);
  if (cached && cached.statKey === statKey) return cached.buildId;
  const buildId = computeDirectoryFingerprint(activeDir);
  statFingerprintCache.set(activeDir, { statKey, buildId });
  return buildId;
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

export function getActiveUiDir(uiDir: string): string {
  return path.join(uiDir, ACTIVE_SLOT_DIR);
}

export function computeDirectoryFingerprint(dirPath: string): string {
  const hash = crypto.createHash('sha256');
  const files: string[] = [];

  function walk(currentDir: string, relBase: string): void {
    const entries = fs
      .readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of entries) {
      if (IGNORED_UI_FILES.has(dirent.name) || dirent.name === BUILD_STAMP_FILE) continue;
      const abs = path.join(currentDir, dirent.name);
      const rel = relBase ? `${relBase}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        walk(abs, rel);
      } else if (dirent.isFile()) {
        files.push(rel);
        hash.update(rel);
        hash.update('\0');
        hash.update(fs.readFileSync(abs));
        hash.update('\0');
      }
    }
  }

  if (fs.existsSync(dirPath)) {
    walk(dirPath, '');
  }
  return files.length === 0 ? 'empty' : hash.digest('hex').slice(0, 12);
}

function readBuildStamp(activeDir: string): BuildStamp | null {
  const stampPath = path.join(activeDir, BUILD_STAMP_FILE);
  if (!fs.existsSync(stampPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(stampPath, 'utf-8')) as Partial<BuildStamp>;
    if (typeof parsed.factoryBuildId === 'string' && parsed.factoryBuildId.trim()) {
      return {
        factoryBuildId: parsed.factoryBuildId.trim(),
        appVersion: typeof parsed.appVersion === 'string' && parsed.appVersion.trim() ? parsed.appVersion.trim() : undefined,
        slotStatKey: typeof parsed.slotStatKey === 'string' && parsed.slotStatKey.trim() ? parsed.slotStatKey.trim() : undefined,
        syncedAt: typeof parsed.syncedAt === 'string' ? parsed.syncedAt : '',
      };
    }
  } catch {
    // Ignore malformed stamp and treat slot as user-modified.
  }
  return null;
}

function writeBuildStamp(activeDir: string, factoryBuildId: string, appVersion?: string): void {
  const slotStatKey = computeDirectoryStatKey(activeDir);
  statFingerprintCache.set(activeDir, { statKey: slotStatKey, buildId: factoryBuildId });
  const stamp: BuildStamp = {
    factoryBuildId,
    ...(appVersion ? { appVersion } : {}),
    slotStatKey,
    syncedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(activeDir, BUILD_STAMP_FILE), `${JSON.stringify(stamp, null, 2)}\n`, 'utf-8');
}

export function ensureActiveUiBootstrapped(
  factoryUiDir: string,
  uiDir: string,
  options?: { appVersion?: string; snapshotsDir?: string },
): {
  bootstrapped: boolean;
  synced: boolean;
  backupSnapshotId?: string | null;
  activeDir: string;
  buildId: string;
} {
  if (!fs.existsSync(path.join(factoryUiDir, 'index.html'))) {
    throw new UiSecurityError(
      'FACTORY_UI_MISSING',
      `出厂界面构建产物不存在: ${factoryUiDir}（请先运行 pnpm run build:renderer）`,
    );
  }

  const appVersion = options?.appVersion?.trim() || undefined;
  const activeDir = getActiveUiDir(uiDir);
  const factoryBuildId = getFastFactoryBuildId(factoryUiDir);
  const activeEntry = path.join(activeDir, 'index.html');

  if (!fs.existsSync(activeEntry)) {
    replaceDirectorySafely(factoryUiDir, activeDir);
    writeBuildStamp(activeDir, factoryBuildId, appVersion);
    return { bootstrapped: true, synced: false, activeDir, buildId: factoryBuildId };
  }

  const stamp = readBuildStamp(activeDir);
  const currentBuildId = getFastActiveBuildId(activeDir, stamp);

  // Auto-sync when the active slot has not been modified outside factory builds.
  if (stamp && currentBuildId === stamp.factoryBuildId) {
    if (factoryBuildId !== stamp.factoryBuildId) {
      replaceDirectorySafely(factoryUiDir, activeDir);
      writeBuildStamp(activeDir, factoryBuildId, appVersion);
      return { bootstrapped: false, synced: true, activeDir, buildId: factoryBuildId };
    }
    if (appVersion && stamp.appVersion !== appVersion) {
      writeBuildStamp(activeDir, factoryBuildId, appVersion);
    }
    return { bootstrapped: false, synced: false, activeDir, buildId: currentBuildId };
  }

  // When the packaged app version upgrades and the active slot differs from the new factory UI,
  // snapshot the user's customized UI first and then sync the new version's UI so features/IPC stay compatible.
  if (appVersion && factoryBuildId !== currentBuildId && (!stamp || stamp.appVersion !== appVersion)) {
    let backupSnapshotId: string | null = null;
    if (options?.snapshotsDir) {
      try {
        const snap = createUiSnapshot(uiDir, options.snapshotsDir, `auto-before-upgrade-${appVersion}`);
        backupSnapshotId = snap.snapshotId;
      } catch {
        backupSnapshotId = null;
      }
    }
    replaceDirectorySafely(factoryUiDir, activeDir);
    writeBuildStamp(activeDir, factoryBuildId, appVersion);
    return {
      bootstrapped: false,
      synced: true,
      backupSnapshotId,
      activeDir,
      buildId: factoryBuildId,
    };
  }

  return { bootstrapped: false, synced: false, activeDir, buildId: currentBuildId };
}

export function resolveActiveUiEntry(
  uiDir: string,
  entryRel = 'index.html',
): {
  entryPath: string;
  activeDir: string;
  buildId: string;
} {
  const activeDir = getActiveUiDir(uiDir);
  if (!fs.existsSync(activeDir)) {
    throw new UiSecurityError('ACTIVE_UI_MISSING', `活动界面目录不存在: ${activeDir}`);
  }

  const realActiveRoot = fs.realpathSync(activeDir);
  const lexicalCandidate = path.resolve(activeDir, entryRel);
  if (!isPathInside(path.resolve(activeDir), lexicalCandidate)) {
    throw new UiSecurityError('PATH_OUT_OF_UI_DIR', `界面入口路径越界: ${entryRel}`);
  }
  if (!fs.existsSync(lexicalCandidate)) {
    throw new UiSecurityError('UI_ENTRY_NOT_FOUND', `活动界面入口文件不存在: ${entryRel}`);
  }

  const realCandidate = fs.realpathSync(lexicalCandidate);
  if (!isPathInside(realActiveRoot, realCandidate)) {
    throw new UiSecurityError('PATH_OUT_OF_UI_DIR', `界面入口通过符号链接越界: ${entryRel}`);
  }

  const stamp = readBuildStamp(realActiveRoot);
  return {
    entryPath: realCandidate,
    activeDir: realActiveRoot,
    buildId: getFastActiveBuildId(realActiveRoot, stamp),
  };
}

export function createUiSnapshot(
  uiDir: string,
  snapshotsDir: string,
  reason: string,
  maxKeep = DEFAULT_MAX_SNAPSHOTS,
): UiSnapshotInfo {
  const activeDir = getActiveUiDir(uiDir);
  if (!fs.existsSync(activeDir)) {
    throw new UiSecurityError('ACTIVE_UI_MISSING', `活动界面目录不存在: ${activeDir}`);
  }

  fs.mkdirSync(snapshotsDir, { recursive: true });
  const now = new Date();
  const stamp = formatTimestamp(now);
  const rand = crypto.randomBytes(2).toString('hex');
  const snapshotId = `ui_${stamp}_${rand}`;
  const snapshotDir = path.join(snapshotsDir, snapshotId);
  const payloadDir = path.join(snapshotDir, SNAPSHOT_PAYLOAD_DIR);

  fs.mkdirSync(payloadDir, { recursive: true });
  const fileCount = copyDirectorySync(activeDir, payloadDir);
  const buildId = computeDirectoryFingerprint(payloadDir);

  const info: UiSnapshotInfo = {
    snapshotId,
    reason: reason.trim() || 'manual',
    createdAt: now.toISOString(),
    fileCount,
    buildId,
  };

  fs.writeFileSync(path.join(snapshotDir, SNAPSHOT_META_FILE), `${JSON.stringify(info, null, 2)}\n`, 'utf-8');

  pruneOldSnapshots(snapshotsDir, maxKeep);
  return info;
}

export function listUiSnapshots(snapshotsDir: string): UiSnapshotInfo[] {
  if (!fs.existsSync(snapshotsDir)) {
    return [];
  }

  const dirs = fs.readdirSync(snapshotsDir, { withFileTypes: true });
  const list: UiSnapshotInfo[] = [];

  for (const dirent of dirs) {
    if (!dirent.isDirectory() || !dirent.name.startsWith('ui_')) continue;
    const metaPath = path.join(snapshotsDir, dirent.name, SNAPSHOT_META_FILE);
    if (!fs.existsSync(metaPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Partial<UiSnapshotInfo>;
      if (parsed.snapshotId && parsed.createdAt) {
        list.push({
          snapshotId: parsed.snapshotId,
          reason: typeof parsed.reason === 'string' ? parsed.reason : 'manual',
          createdAt: parsed.createdAt,
          fileCount: typeof parsed.fileCount === 'number' ? parsed.fileCount : 0,
          buildId: typeof parsed.buildId === 'string' ? parsed.buildId : 'unknown',
        });
      }
    } catch {
      continue;
    }
  }

  return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function isSafeSnapshotId(snapshotId: string): boolean {
  return /^ui_[0-9]{8}_[0-9]{6}_[a-f0-9]{4}$/.test(snapshotId);
}

export function rollbackUiSnapshot(uiDir: string, snapshotsDir: string, snapshotId?: string): UiSnapshotInfo {
  if (snapshotId !== undefined && !isSafeSnapshotId(snapshotId)) {
    throw new UiSecurityError('INVALID_SNAPSHOT_ID', `无效的快照编号: ${snapshotId}`);
  }

  const snapshots = listUiSnapshots(snapshotsDir);
  if (snapshots.length === 0) {
    throw new UiSecurityError('NO_UI_SNAPSHOT', '当前还没有可恢复的 UI 快照');
  }

  const target = snapshotId ? snapshots.find((s) => s.snapshotId === snapshotId) : snapshots[0];

  if (!target) {
    throw new UiSecurityError('SNAPSHOT_NOT_FOUND', `未找到指定 UI 快照: ${snapshotId}`);
  }

  const payloadDir = path.join(snapshotsDir, target.snapshotId, SNAPSHOT_PAYLOAD_DIR);
  if (!fs.existsSync(payloadDir)) {
    throw new UiSecurityError('SNAPSHOT_CORRUPTED', `快照数据不完整: ${target.snapshotId}`);
  }

  const activeDir = getActiveUiDir(uiDir);
  replaceDirectorySafely(payloadDir, activeDir);
  return target;
}

export function resetUiToFactory(
  factoryUiDir: string,
  uiDir: string,
  snapshotsDir: string,
  appVersion?: string,
): { backupSnapshotId: string | null; buildId: string } {
  if (!fs.existsSync(path.join(factoryUiDir, 'index.html'))) {
    throw new UiSecurityError('FACTORY_UI_MISSING', `出厂界面构建产物不存在: ${factoryUiDir}`);
  }

  const activeDir = getActiveUiDir(uiDir);
  let backupSnapshotId: string | null = null;
  if (fs.existsSync(activeDir)) {
    try {
      const snap = createUiSnapshot(uiDir, snapshotsDir, 'auto-before-factory-reset');
      backupSnapshotId = snap.snapshotId;
    } catch {
      backupSnapshotId = null;
    }
  }

  const factoryBuildId = computeDirectoryFingerprint(factoryUiDir);
  replaceDirectorySafely(factoryUiDir, activeDir);
  writeBuildStamp(activeDir, factoryBuildId, appVersion?.trim() || undefined);

  return { backupSnapshotId, buildId: factoryBuildId };
}

function copyDirectorySync(srcDir: string, destDir: string): number {
  fs.mkdirSync(destDir, { recursive: true });
  let count = 0;
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const dirent of entries) {
    if (IGNORED_UI_FILES.has(dirent.name)) continue;
    const srcPath = path.join(srcDir, dirent.name);
    const destPath = path.join(destDir, dirent.name);
    if (dirent.isDirectory()) {
      count += copyDirectorySync(srcPath, destPath);
    } else if (dirent.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      count += 1;
    }
  }
  return count;
}

function replaceDirectorySafely(srcDir: string, targetDir: string): void {
  const parent = path.dirname(targetDir);
  fs.mkdirSync(parent, { recursive: true });
  const stageDir = path.join(parent, `.stage_${path.basename(targetDir)}_${process.pid}_${Date.now()}`);
  const oldDir = path.join(parent, `.old_${path.basename(targetDir)}_${process.pid}_${Date.now()}`);

  copyDirectorySync(srcDir, stageDir);

  try {
    if (fs.existsSync(targetDir)) {
      renameWithRetrySync(targetDir, oldDir);
    }
    renameWithRetrySync(stageDir, targetDir);
  } catch (err) {
    if (!fs.existsSync(targetDir) && fs.existsSync(oldDir)) {
      renameWithRetrySync(oldDir, targetDir);
    }
    if (fs.existsSync(stageDir)) {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
    throw err;
  }

  if (fs.existsSync(oldDir)) {
    fs.rmSync(oldDir, { recursive: true, force: true });
  }
}

function pruneOldSnapshots(snapshotsDir: string, maxKeep: number): void {
  const all = listUiSnapshots(snapshotsDir);
  if (all.length <= maxKeep) return;
  for (const stale of all.slice(maxKeep)) {
    const dir = path.join(snapshotsDir, stale.snapshotId);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function formatTimestamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    d.getFullYear(),
    pad(d.getMonth() + 1),
    pad(d.getDate()),
    '_',
    pad(d.getHours()),
    pad(d.getMinutes()),
    pad(d.getSeconds()),
  ].join('');
}
