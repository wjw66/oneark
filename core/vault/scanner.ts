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
  fsIno: string;
  fingerprint: string;
  body: string;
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

function computeFileFingerprint(absPath: string, sizeBytes: number): string {
  const hash = crypto.createHash('sha256');
  if (sizeBytes <= FULL_HASH_MAX_BYTES) {
    hash.update(fs.readFileSync(absPath));
    return hash.digest('hex');
  }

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

function deriveTitle(fileName: string, ext: string): string {
  if (!ext) return fileName;
  const stem = fileName.slice(0, fileName.length - ext.length).trim();
  return stem || fileName;
}

export type ScanCache = Map<string, Pick<ScannedFile, 'sizeBytes' | 'mtimeMs' | 'fsIno' | 'fingerprint'> & { lastSeenAt?: string }>;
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
      const prior = previous?.get(relPath);
      const cached =
        prior &&
        // Synchronizers sometimes preserve modification times during a rewrite.
        (!scope || (prior.lastSeenAt && stat.ctimeMs < Date.parse(prior.lastSeenAt))) &&
        prior.sizeBytes === stat.size &&
        prior.mtimeMs === stat.mtimeMs &&
        prior.fsIno === String(stat.ino);
      const body = cached ? '' : readTextBodySafely(realPath, fileTypeCode, stat.size);
      const fingerprint = cached
        ? prior.fingerprint
        : body
          ? crypto.createHash('sha256').update(body).digest('hex')
          : computeFileFingerprint(realPath, stat.size);
      const slashIdx = relPath.indexOf('/');
      const topDir = slashIdx >= 0 ? relPath.slice(0, slashIdx) : '';

      totalPhysicalFiles += 1;
      files.push({
        relPath,
        topDir,
        title: deriveTitle(fileName, ext),
        fileTypeCode,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
        fsIno: typeof stat.ino === 'bigint' || typeof stat.ino === 'number' ? String(stat.ino) : '',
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
