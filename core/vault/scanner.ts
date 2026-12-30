import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FileTypeCode, ScanSkipSample, SkipReasonCode } from '../types';
import { IGNORED_DIR_NAMES, isTextReadableType, resolveFileTypeCode } from './codes';

const FULL_HASH_MAX_BYTES = 256 * 1024;
const SAMPLE_SLICE_BYTES = 64 * 1024;
const MAX_SKIP_SAMPLES = 120;

export interface ScannedFile {
  relPath: string; // POSIX forward-slash relative path
  topDir: string; // Top-level directory name or '' for root files
  title: string;
  fileTypeCode: FileTypeCode;
  sizeBytes: number;
  mtimeMs: number;
  createdAtMs?: number;
  fsIno: string;
  fingerprint: string;
  body: string;
}

const MIN_PLAUSIBLE_TS = Date.UTC(1995, 0, 1);

function parsePlausibleDateMs(raw: string, fallbackTimeOfDayMs?: number): number | null {
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, '').trim();
  if (!cleaned) return null;
  const dateOnly = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(cleaned);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (year < 1995 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    if (fallbackTimeOfDayMs && Number.isFinite(fallbackTimeOfDayMs)) {
      const fb = new Date(fallbackTimeOfDayMs);
      if (fb.getFullYear() === year && fb.getMonth() + 1 === month && fb.getDate() === day) {
        return fallbackTimeOfDayMs;
      }
    }
    const dt = new Date(year, month - 1, day, 8, 0, 0, 0);
    if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) return null;
    const ms = dt.getTime();
    return ms >= MIN_PLAUSIBLE_TS && ms <= Date.now() + 7 * 86_400_000 ? ms : null;
  }
  const parsed = Date.parse(cleaned);
  if (!Number.isFinite(parsed)) return null;
  if (parsed < MIN_PLAUSIBLE_TS || parsed > Date.now() + 7 * 86_400_000) return null;
  return parsed;
}

export function resolveFileCreatedTimeMs(params: {
  fileName: string;
  fileTypeCode: FileTypeCode;
  body: string;
  birthtimeMs: number;
  mtimeMs: number;
}): number {
  const { fileName, fileTypeCode, body, birthtimeMs, mtimeMs } = params;
  const validBirth =
    Number.isFinite(birthtimeMs) && birthtimeMs >= MIN_PLAUSIBLE_TS ? birthtimeMs : mtimeMs;
  const physicalEarliest = Math.min(validBirth, mtimeMs);

  // 1. Explicit frontmatter created/date (Markdown) or meta date (HTML)
  if (body) {
    if (fileTypeCode === 'md' || fileTypeCode === 'note') {
      const fm = /^---[ \t]*\r?\n([\s\S]{1,4000}?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(body);
      if (fm) {
        const keyMatch =
          /^[ \t]*(?:created|created_at|createdAt|date|创建时间|创建日期|日期)[ \t]*:[ \t]*(.+)$/im.exec(
            fm[1],
          );
        if (keyMatch) {
          const ms = parsePlausibleDateMs(keyMatch[1], physicalEarliest);
          if (ms !== null) return ms;
        }
      }
    } else if (fileTypeCode === 'html') {
      const metaMatch =
        /<meta\b[^>]*name=["'](?:oneark:date|date|dc\.date)["'][^>]*content=["']([^"']+)["']/i.exec(
          body.slice(0, 8192),
        ) ??
        /<meta\b[^>]*content=["']([^"']+)["'][^>]*name=["'](?:oneark:date|date|dc\.date)["']/i.exec(
          body.slice(0, 8192),
        );
      if (metaMatch) {
        const ms = parsePlausibleDateMs(metaMatch[1], physicalEarliest);
        if (ms !== null) return ms;
      }
    }
  }

  // 2. Explicit YYYY-MM-DD in filename (e.g. 2025-08-12-笔记.md or AI日报-2026-12-14.html)
  const nameDate = /(?:^|[^\d])((?:199\d|20\d{2})-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))(?:[^\d]|$)/.exec(
    fileName,
  );
  if (nameDate) {
    const ms = parsePlausibleDateMs(nameDate[1], physicalEarliest);
    if (ms !== null) return ms;
  }

  // 3. Earliest plausible filesystem timestamp (resists copy/export mtime bumps)
  return Math.round(physicalEarliest);
}

export function extractSearchableText(fileTypeCode: FileTypeCode, rawBody: string): string {
  if (!rawBody) return '';
  if (fileTypeCode === 'html') {
    return rawBody
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }
  return rawBody;
}

export interface ScanReport {
  vaultRoot: string;
  topLevelDirs: string[];
  files: ScannedFile[];
  totalPhysicalFiles: number;
  skippedTotal: number;
  skippedByReason: Record<SkipReasonCode, number>;
  skippedSamples: ScanSkipSample[];
}

function createEmptySkipCounts(): Record<SkipReasonCode, number> {
  return {
    ignored_dir: 0,
    hidden_file: 0,
    symlink_escape: 0,
    symlink_loop: 0,
    unreadable: 0,
    unsupported_type: 0,
  };
}

function isInsideRoot(realRoot: string, candidate: string): boolean {
  const rel = path.relative(realRoot, candidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function computeBufferFingerprint(buf: Buffer): string {
  const sizeBytes = buf.byteLength;
  const hash = crypto.createHash('sha256');
  if (sizeBytes <= FULL_HASH_MAX_BYTES) {
    hash.update(buf);
    return hash.digest('hex');
  }
  hash.update(`size:${sizeBytes}\0`);
  hash.update(buf.subarray(0, Math.min(SAMPLE_SLICE_BYTES, sizeBytes)));
  const tailOffset = Math.max(0, sizeBytes - SAMPLE_SLICE_BYTES);
  hash.update(buf.subarray(tailOffset));
  return hash.digest('hex');
}

export function computeFileFingerprint(absPath: string, sizeBytes: number): string {
  if (sizeBytes <= FULL_HASH_MAX_BYTES) {
    return computeBufferFingerprint(fs.readFileSync(absPath));
  }

  const hash = crypto.createHash('sha256');
  hash.update(`size:${sizeBytes}\0`);
  const fd = fs.openSync(absPath, 'r');
  try {
    const head = Buffer.alloc(Math.min(SAMPLE_SLICE_BYTES, sizeBytes));
    fs.readSync(fd, head, 0, head.length, 0);
    hash.update(head);

    const tailOffset = Math.max(0, sizeBytes - SAMPLE_SLICE_BYTES);
    const tailLen = sizeBytes - tailOffset;
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, tailOffset);
    hash.update(tail);
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function readTextBodySafely(absPath: string, fileTypeCode: FileTypeCode, sizeBytes: number): string {
  if (!isTextReadableType(fileTypeCode) || sizeBytes === 0) return '';
  return fs.readFileSync(absPath, 'utf-8');
}

export function normalizeFsIno(ino: number | bigint | undefined): string {
  if (typeof ino === 'bigint') return ino > 0n ? String(ino) : '';
  if (typeof ino === 'number') return Number.isFinite(ino) && ino > 0 ? String(ino) : '';
  return '';
}

export function deriveTitle(fileName: string, ext: string): string {
  if (!ext) return fileName;
  const stem = fileName.slice(0, fileName.length - ext.length).trim();
  return stem || fileName;
}

export type ScanCache = Map<
  string,
  Pick<ScannedFile, 'sizeBytes' | 'mtimeMs' | 'fsIno' | 'fingerprint'> & {
    lastSeenAt?: string;
    firstSeenAt?: string;
  }
>;
export interface KnownFiles {
  touched: string[];
  topDirs: string[];
  summary: import('../../contracts').ScanSummary;
  files: ScannedFile[];
}
interface ScanScope {
  directory: string;
  include: (relative: string, directory: boolean) => boolean;
  maxBytes: number;
  oversized: Set<string>;
}

export function scanVaultDisk(rawVaultRoot: string, previous?: ScanCache, known?: KnownFiles, scope?: ScanScope): ScanReport {
  const realVaultRoot = fs.realpathSync(rawVaultRoot);
  const topLevelDirs: string[] = [];
  const files: ScannedFile[] = [];
  const skippedByReason = createEmptySkipCounts();
  const skippedSamples: ScanSkipSample[] = [];
  const visitedRealDirs = new Set<string>([realVaultRoot]);
  let totalPhysicalFiles = 0;

  const recordSkip = (relPath: string, reasonCode: SkipReasonCode, countsAsFile: boolean): void => {
    skippedByReason[reasonCode] += 1;
    if (countsAsFile) {
      totalPhysicalFiles += 1;
    }
    if (skippedSamples.length < MAX_SKIP_SAMPLES) {
      skippedSamples.push({ relPath, reasonCode });
    }
  };

  const walkDir = (absDir: string, relDir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      if (!relDir) throw new Error('无法读取知识库根目录');
      recordSkip(relDir, 'unreadable', false);
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

    for (const dirent of entries) {
      const name = dirent.name;
      const absPath = path.join(absDir, name);
      const relPath = relDir ? `${relDir}/${name}` : name;

      if (scope && (dirent.isSymbolicLink() || !scope.include(relPath, dirent.isDirectory()))) continue;
      if (dirent.isSymbolicLink()) {
        let realTarget: string;
        try {
          realTarget = fs.realpathSync(absPath);
        } catch {
          recordSkip(relPath, 'unreadable', true);
          continue;
        }

        if (!isInsideRoot(realVaultRoot, realTarget)) {
          recordSkip(relPath, 'symlink_escape', true);
          continue;
        }

        let targetStat: fs.Stats;
        try {
          targetStat = fs.statSync(realTarget);
        } catch {
          recordSkip(relPath, 'unreadable', true);
          continue;
        }

        if (targetStat.isDirectory()) {
          if (visitedRealDirs.has(realTarget)) {
            recordSkip(relPath, 'symlink_loop', false);
            continue;
          }
          if (name.startsWith('.') || IGNORED_DIR_NAMES.has(name)) {
            recordSkip(relPath, 'ignored_dir', false);
            continue;
          }
          visitedRealDirs.add(realTarget);
          if (depth === 0) topLevelDirs.push(name);
          walkDir(absPath, relPath, depth + 1);
          continue;
        }

        if (targetStat.isFile()) {
          handleFile(absPath, realTarget, relPath, name, targetStat);
        }
        continue;
      }

      if (dirent.isDirectory()) {
        if (name.startsWith('.') || IGNORED_DIR_NAMES.has(name)) {
          recordSkip(relPath, 'ignored_dir', false);
          continue;
        }
        let realSubDir: string;
        try {
          realSubDir = fs.realpathSync(absPath);
        } catch {
          recordSkip(relPath, 'unreadable', false);
          continue;
        }
        if (scope && realSubDir !== absPath) throw new Error('项目目录发生变化，请重新领取');
        if (visitedRealDirs.has(realSubDir)) {
          recordSkip(relPath, 'symlink_loop', false);
          continue;
        }
        visitedRealDirs.add(realSubDir);
        if (depth === 0) topLevelDirs.push(name);
        walkDir(absPath, relPath, depth + 1);
        continue;
      }

      if (dirent.isFile()) {
        if (name.startsWith('.')) {
          recordSkip(relPath, 'hidden_file', true);
          continue;
        }
        let stat: fs.Stats;
        try {
          stat = fs.statSync(absPath);
        } catch {
          recordSkip(relPath, 'unreadable', true);
          continue;
        }
        if (scope && (!stat.isFile() || stat.size > scope.maxBytes)) {
          scope.oversized.add(relPath);
          continue;
        }
        handleFile(absPath, absPath, relPath, name, stat);
      }
    }
  };

  const handleFile = (
    absPath: string,
    realPath: string,
    relPath: string,
    fileName: string,
    stat: fs.Stats,
  ): void => {
    if (fileName.startsWith('.')) {
      recordSkip(relPath, 'hidden_file', true);
      return;
    }

    const ext = path.extname(fileName).toLowerCase();
    const fileTypeCode = resolveFileTypeCode(ext);
    if (!fileTypeCode) {
      recordSkip(relPath, 'unsupported_type', true);
      return;
    }

    try {
      const fsIno = normalizeFsIno(stat.ino);
      const prior = previous?.get(relPath);
      const cached =
        prior &&
        // Synchronizers sometimes preserve modification times during a rewrite.
        (!prior.lastSeenAt || Math.floor(stat.ctimeMs) <= Date.parse(prior.lastSeenAt)) &&
        prior.sizeBytes === stat.size &&
        prior.mtimeMs === stat.mtimeMs &&
        prior.fsIno === fsIno;
      const body = cached ? '' : readTextBodySafely(realPath, fileTypeCode, stat.size);
      const fingerprint = cached
        ? prior.fingerprint
        : body
          ? crypto.createHash('sha256').update(body).digest('hex')
          : computeFileFingerprint(realPath, stat.size);
      const slashIdx = relPath.indexOf('/');
      const topDir = slashIdx >= 0 ? relPath.slice(0, slashIdx) : '';
      let createdAtMs = resolveFileCreatedTimeMs({
        fileName,
        fileTypeCode,
        body,
        birthtimeMs: stat.birthtimeMs,
        mtimeMs: stat.mtimeMs,
      });
      if (cached && prior?.firstSeenAt) {
        const priorFirstMs = Date.parse(prior.firstSeenAt);
        if (Number.isFinite(priorFirstMs) && priorFirstMs >= MIN_PLAUSIBLE_TS) {
          createdAtMs = priorFirstMs;
        }
      }

      totalPhysicalFiles += 1;
      files.push({
        relPath,
        topDir,
        title: deriveTitle(fileName, ext),
        fileTypeCode,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
        createdAtMs,
        fsIno,
        fingerprint,
        body,
      });
    } catch {
      recordSkip(relPath, 'unreadable', true);
    }
  };

  // Fast path for in-place edits. An add, move, directory change or incomplete
  // event falls back to a metadata walk, preserving cross-directory rename matching.
  if (!scope && known && known.touched.length) {
    const touched = new Set(known.touched);
    const unchanged = known.files.filter((f) => !touched.has(f.relPath));
    if (unchanged.length + touched.size === known.files.length) {
      for (const relPath of touched) {
        const abs = path.resolve(realVaultRoot, relPath);
        try {
          const target = fs.realpathSync(abs);
          const stat = fs.statSync(target);
          if (!isInsideRoot(realVaultRoot, target) || !stat.isFile()) break;
          handleFile(abs, target, relPath, path.basename(relPath), stat);
        } catch {
          break;
        }
      }
      if (files.length === touched.size) {
        const { totalPhysicalFiles, skippedTotal, skippedByReason, skippedSamples } = known.summary;
        return {
          vaultRoot: realVaultRoot,
          files: unchanged.concat(files),
          topLevelDirs: known.topDirs,
          totalPhysicalFiles,
          skippedTotal,
          skippedByReason,
          skippedSamples,
        };
      }
      return scanVaultDisk(rawVaultRoot, previous);
    }
  }
  if (scope) {
    const start = path.resolve(realVaultRoot, scope.directory);
    if (!isInsideRoot(realVaultRoot, start) || fs.realpathSync(start) !== start) {
      throw new Error('项目目录不可用，请检查授权路径');
    }
    walkDir(start, scope.directory, scope.directory.split('/').length);
    if (skippedByReason.unreadable) throw new Error('项目扫描未完成，请检查文件权限后重试');
  } else {
    walkDir(realVaultRoot, '', 0);
  }

  const skippedTotal =
    skippedByReason.hidden_file +
    skippedByReason.symlink_escape +
    skippedByReason.unreadable +
    skippedByReason.unsupported_type;

  return {
    vaultRoot: realVaultRoot,
    topLevelDirs,
    files,
    totalPhysicalFiles,
    skippedTotal,
    skippedByReason,
    skippedSamples,
  };
}
