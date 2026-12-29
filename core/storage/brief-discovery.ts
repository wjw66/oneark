import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BriefDirSuggestion, DirectoryContainer, WorkbenchBrief, WorkbenchDoc } from '../types';
import { isPathInside } from '../vault/path';

const IGNORED_DIRS = new Set([
  '.ark',
  '.git',
  '.idea',
  '.obsidian',
  '.trash',
  '.vscode',
  '.agent',
  '.workbuddy',
  'node_modules',
  '__pycache__',
  'dist',
  'build',
]);

// Bilingual semantics for folders specifically dedicated to daily briefs / curated news
const BRIEF_FOLDER_RE =
  /(每日资讯|每日晨报|晨报|早报|资讯|简报|日报|briefs?|daily[-_\s]?brief|daily[-_\s]?news|morning[-_\s]?brief|newsletter|digest)/i;

// Explicit brief keywords required when a file is NOT inside a brief/configured directory
const BRIEF_FILENAME_RE = /(晨报|早报|每日资讯|morning[-_\s]?brief|daily[-_\s]?brief|\bbrief\b)/i;

// Profile-card / non-brief explicit exclusions (AC07: never misidentify profile cards!)
const PROFILE_CARD_NAME_RE = /(画像|profile|persona|人物卡|名片)/i;

function toPosixRel(rel: string): string {
  return rel
    .split(path.sep)
    .join('/')
    .replace(/^\/+|\/+$/g, '');
}

function isValidYmd(y: number, m: number, d: number): boolean {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function extractDateFromString(raw: string): string {
  const s = String(raw ?? '');
  // Match YYYY-MM-DD, YYYY_MM_DD, YYYY.MM.DD, YYYY/MM/DD
  const sepMatch = /(20\d{2})[-_./](0?[1-9]|1[0-2])[-_./](0?[1-9]|[12]\d|3[01])(?=\D|$)/.exec(s);
  if (sepMatch) {
    const y = Number(sepMatch[1]);
    const m = Number(sepMatch[2]);
    const d = Number(sepMatch[3]);
    if (isValidYmd(y, m, d)) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  // Match compact YYYYMMDD (not inside a longer digit run like timestamp)
  const compactMatch = /(?:^|\D)(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:\D|$)/.exec(s);
  if (compactMatch) {
    const y = Number(compactMatch[1]);
    const m = Number(compactMatch[2]);
    const d = Number(compactMatch[3]);
    if (isValidYmd(y, m, d)) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return '';
}

interface ParsedHtmlHead {
  onearkType: string;
  onearkDate: string;
  onearkDomain: string;
  title: string;
}

const HTML_HEAD_CACHE_MAX = 2000;
const htmlHeadCache = new Map<string, { mtimeMs: number; parsed: ParsedHtmlHead }>();

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseMetaContent(head: string, metaName: string): string {
  const escaped = metaName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reA = new RegExp(
    `<meta\\b[^>]*\\bname\\s*=\\s*["']${escaped}["'][^>]*\\bcontent\\s*=\\s*["']([^"']*)["'][^>]*>`,
    'i',
  );
  const mA = reA.exec(head);
  if (mA) return decodeHtmlEntities(mA[1]);

  const reB = new RegExp(
    `<meta\\b[^>]*\\bcontent\\s*=\\s*["']([^"']*)["'][^>]*\\bname\\s*=\\s*["']${escaped}["'][^>]*>`,
    'i',
  );
  const mB = reB.exec(head);
  return mB ? decodeHtmlEntities(mB[1]) : '';
}

function parseHtmlHeadFast(absPath: string, mtimeMs?: number): ParsedHtmlHead {
  if (typeof mtimeMs === 'number' && mtimeMs > 0) {
    const cached = htmlHeadCache.get(absPath);
    if (cached && cached.mtimeMs === mtimeMs) {
      return cached.parsed;
    }
  }
  let chunk = '';
  try {
    const fd = fs.openSync(absPath, 'r');
    try {
      const buf = Buffer.alloc(8192);
      const readBytes = fs.readSync(fd, buf, 0, buf.length, 0);
      chunk = buf.subarray(0, readBytes).toString('utf-8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { onearkType: '', onearkDate: '', onearkDomain: '', title: '' };
  }

  const onearkType = parseMetaContent(chunk, 'oneark:type').toLowerCase();
  const onearkDate = extractDateFromString(parseMetaContent(chunk, 'oneark:date'));
  const onearkDomain = parseMetaContent(chunk, 'oneark:domain');

  let title = '';
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(chunk);
  if (titleMatch) title = decodeHtmlEntities(titleMatch[1]);
  if (!title) {
    const h1Match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(chunk);
    if (h1Match) title = decodeHtmlEntities(h1Match[1].replace(/<[^>]+>/g, ''));
  }

  const parsed = { onearkType, onearkDate, onearkDomain, title };
  if (typeof mtimeMs === 'number' && mtimeMs > 0) {
    if (htmlHeadCache.size >= HTML_HEAD_CACHE_MAX) {
      const oldestKey = htmlHeadCache.keys().next().value;
      if (oldestKey) htmlHeadCache.delete(oldestKey);
    }
    htmlHeadCache.set(absPath, { mtimeMs, parsed });
  }
  return parsed;
}

function stripNumericPrefix(name: string): string {
  return name.replace(/^\d{1,3}[-_.\s]+/, '').trim() || name;
}

function deriveDomainLabel(relPath: string, containers: DirectoryContainer[]): string {
  const parts = toPosixRel(relPath).split('/').filter(Boolean);
  // Drop filename if relPath looks like a file
  const dirParts =
    parts.length > 0 && /\.[a-z0-9]{1,8}$/i.test(parts[parts.length - 1]) ? parts.slice(0, -1) : parts;
  if (!dirParts.length) return '';

  // If inside an `areas` container (e.g. 02-areas/AI技术/每日资讯 -> AI技术)
  const topDir = dirParts[0];
  const areaContainer = containers.find(
    (c) => c.semanticRole === 'areas' && toPosixRel(c.relPath) === topDir,
  );
  if (areaContainer && dirParts.length >= 2) {
    return stripNumericPrefix(dirParts[1]);
  }

  // Otherwise pick the most meaningful non-brief-keyword parent directory
  for (let i = dirParts.length - 1; i >= 0; i--) {
    const seg = stripNumericPrefix(dirParts[i]);
    if (!BRIEF_FOLDER_RE.test(seg)) return seg;
  }
  return stripNumericPrefix(dirParts[0]);
}

function formatDateLabels(reportDate: string): { dateLabel: string; shortDate: string } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(reportDate);
  if (!m) return { dateLabel: reportDate, shortDate: reportDate };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const wk = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  const dt = new Date(year, month - 1, day, 12, 0, 0, 0);
  return {
    dateLabel: `${month} 月 ${day} 日 · ${wk[dt.getDay()]}`,
    shortDate: `${month} 月 ${day} 日`,
  };
}

function isInsideRelDir(fileRel: string, dirRel: string): boolean {
  const f = toPosixRel(fileRel).toLowerCase();
  const d = toPosixRel(dirRel).toLowerCase();
  if (!d) return false;
  return f.startsWith(`${d}/`);
}

function hasBriefFolderSegment(relPath: string): boolean {
  const parts = toPosixRel(relPath).split('/').slice(0, -1);
  return parts.some((seg) => BRIEF_FOLDER_RE.test(seg));
}

function makeBriefId(relPath: string): string {
  const hash = crypto.createHash('sha1').update(toPosixRel(relPath)).digest('hex').slice(0, 12);
  return `brief_${hash}`;
}

export function normalizeBriefSourceDirs(vaultPath: string, rawDirs: string[]): string[] {
  if (!vaultPath || !Array.isArray(rawDirs)) return [];
  let realVault = '';
  try {
    realVault = fs.realpathSync(vaultPath);
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of rawDirs) {
    const clean = toPosixRel(String(raw ?? '').trim());
    if (!clean) continue;
    const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(realVault, clean);
    try {
      if (!fs.existsSync(candidate)) continue;
      const stat = fs.statSync(candidate);
      if (!stat.isDirectory()) continue;
      const realDir = fs.realpathSync(candidate);
      if (realDir !== realVault && !isPathInside(realVault, realDir)) continue;
      const rel = toPosixRel(path.relative(realVault, realDir));
      if (!rel) continue;
      const key = rel.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(rel);
    } catch {
      continue;
    }
  }
  return out;
}

/**
 * Dynamically inspects the user's real vault structure (without hardcoding any fixed folder name)
 * to recommend suitable folders for storing/receiving Morning Briefs by domain/area.
 */
export function discoverBriefDirSuggestions(
  vaultPath: string,
  containers: DirectoryContainer[],
  configuredDirs: string[],
): BriefDirSuggestion[] {
  if (!vaultPath) return [];
  let realVault = '';
  try {
    realVault = fs.realpathSync(vaultPath);
  } catch {
    return [];
  }
  const configuredSet = new Set(configuredDirs.map((d) => toPosixRel(d).toLowerCase()));
  const archiveRoots = new Set(
    containers
      .filter((c) => c.semanticRole === 'archive' && Boolean(c.relPath))
      .map((c) => toPosixRel(c.relPath).toLowerCase()),
  );
  const areaRoots = new Set(
    containers
      .filter((c) => c.semanticRole === 'areas' && Boolean(c.relPath))
      .map((c) => toPosixRel(c.relPath).toLowerCase()),
  );

  const tier1BriefDirs: BriefDirSuggestion[] = [];
  const tier2AreaDirs: BriefDirSuggestion[] = [];
  const visitedReal = new Set<string>([realVault]);

  function walk(absDir: string, depth: number): void {
    if (depth > 3) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const name = ent.name.trim();
      if (!name || name.startsWith('.') || IGNORED_DIRS.has(name)) continue;
      const nextAbs = path.join(absDir, name);
      let realNext = '';
      try {
        realNext = fs.realpathSync(nextAbs);
      } catch {
        continue;
      }
      if (!isPathInside(realVault, realNext) || visitedReal.has(realNext)) continue;
      visitedReal.add(realNext);

      const rel = toPosixRel(path.relative(realVault, realNext));
      const topLower = rel.split('/')[0]?.toLowerCase() ?? '';
      if (archiveRoots.has(topLower)) continue;

      const alreadyConfigured = configuredSet.has(rel.toLowerCase());
      if (BRIEF_FOLDER_RE.test(name)) {
        tier1BriefDirs.push({
          relPath: rel,
          domainLabel: deriveDomainLabel(rel, containers),
          reasonCode: 'existing_brief_folder',
          alreadyConfigured,
        });
      } else if (
        (depth === 2 && areaRoots.has(topLower)) ||
        (depth === 1 && areaRoots.size === 0 && !PROFILE_CARD_NAME_RE.test(name))
      ) {
        tier2AreaDirs.push({
          relPath: rel,
          domainLabel: stripNumericPrefix(name),
          reasonCode: 'area_domain_folder',
          alreadyConfigured,
        });
      }
      walk(realNext, depth + 1);
    }
  }

  walk(realVault, 1);

  tier1BriefDirs.sort((a, b) => a.relPath.localeCompare(b.relPath, 'zh-CN'));
  tier2AreaDirs.sort((a, b) => a.relPath.localeCompare(b.relPath, 'zh-CN'));

  // Avoid suggesting a parent domain folder when its dedicated brief subfolder is already in Tier 1
  const filteredTier2 = tier2AreaDirs.filter(
    (area) => !tier1BriefDirs.some((briefDir) => isInsideRelDir(briefDir.relPath, area.relPath)),
  );

  return [...tier1BriefDirs, ...filteredTier2].slice(0, 8);
}

/**
 * Discovers real HTML Morning Briefs across the user's vault without copying HTML bodies into SQLite.
 * Strictly excludes profile cards and ordinary HTML documents without valid brief date signals.
 */
export function discoverDiskBriefs(params: {
  vaultPath: string;
  todayIso: string;
  docs: WorkbenchDoc[];
  containers: DirectoryContainer[];
  configuredDirs: string[];
}): WorkbenchBrief[] {
  const { vaultPath, todayIso, docs, containers, configuredDirs } = params;
  if (!vaultPath) return [];

  let realVault = '';
  try {
    realVault = fs.realpathSync(vaultPath);
  } catch {
    return [];
  }

  // Collect candidate HTML files from indexed vault docs AND configured brief dirs
  const candidates = new Map<string, { relPath: string; absPath: string; mtimeMs: number }>();

  for (const doc of docs) {
    if (doc.fileTypeCode !== 'html' || !doc.relPath) continue;
    const rel = toPosixRel(doc.relPath);
    const abs = path.resolve(realVault, rel);
    try {
      if (!fs.existsSync(abs)) continue;
      const realFile = fs.realpathSync(abs);
      if (!isPathInside(realVault, realFile)) continue;
      const stat = fs.statSync(realFile);
      if (!stat.isFile()) continue;
      candidates.set(rel.toLowerCase(), { relPath: rel, absPath: realFile, mtimeMs: stat.mtimeMs });
    } catch {
      continue;
    }
  }

  for (const cfgDir of configuredDirs) {
    const absDir = path.resolve(realVault, cfgDir);
    const stack: Array<{ dir: string; depth: number }> = [{ dir: absDir, depth: 0 }];
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur.depth > 2) continue;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(cur.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (ent.name.startsWith('.') || IGNORED_DIRS.has(ent.name)) continue;
        const full = path.join(cur.dir, ent.name);
        if (ent.isDirectory()) {
          stack.push({ dir: full, depth: cur.depth + 1 });
        } else if (ent.isFile() && /\.html?$/i.test(ent.name)) {
          try {
            const realFile = fs.realpathSync(full);
            if (!isPathInside(realVault, realFile)) continue;
            const rel = toPosixRel(path.relative(realVault, realFile));
            const stat = fs.statSync(realFile);
            candidates.set(rel.toLowerCase(), { relPath: rel, absPath: realFile, mtimeMs: stat.mtimeMs });
          } catch {
            continue;
          }
        }
      }
    }
  }

  const briefs: WorkbenchBrief[] = [];

  for (const cand of candidates.values()) {
    const fileName = path.basename(cand.relPath);
    const stem = fileName.replace(/\.html?$/i, '');
    const parsed = parseHtmlHeadFast(cand.absPath, cand.mtimeMs);

    // 1. Strict exclusion: profile cards or non-brief explicit oneark:type
    const explicitMeta =
      parsed.onearkType === 'morning-brief' ||
      parsed.onearkType === 'brief' ||
      parsed.onearkType === 'daily-brief';
    if (parsed.onearkType && !explicitMeta) {
      continue;
    }
    if (!explicitMeta && PROFILE_CARD_NAME_RE.test(stem)) {
      continue;
    }

    // 2. Positive match check
    const inConfiguredDir = configuredDirs.some((dir) => isInsideRelDir(cand.relPath, dir));
    const inBriefSemanticDir = hasBriefFolderSegment(cand.relPath);
    const filenameSignalsBrief = BRIEF_FILENAME_RE.test(stem);

    if (!explicitMeta && !inConfiguredDir && !inBriefSemanticDir && !filenameSignalsBrief) {
      continue;
    }

    // 3. Valid report date is mandatory (never blindly guess "today" for dateless essays)
    const reportDate =
      parsed.onearkDate || extractDateFromString(stem) || extractDateFromString(cand.relPath);
    if (!reportDate) {
      continue;
    }

    const domainLabel = parsed.onearkDomain || deriveDomainLabel(cand.relPath, containers);
    const { dateLabel, shortDate } = formatDateLabels(reportDate);
    const title = parsed.title || stem;
    const subLabel = domainLabel ? `${domainLabel} · ${cand.relPath}` : cand.relPath;

    briefs.push({
      briefId: makeBriefId(cand.relPath),
      reportDate,
      dateLabel,
      shortDate,
      title,
      subLabel,
      domainLabel,
      relPath: cand.relPath,
      sourceKind: 'disk',
      bodyHtml: '', // Never duplicate real HTML body into SQLite/snapshot; stream via oneark-preview://brief/
      isToday: reportDate === todayIso,
      mtimeMs: cand.mtimeMs,
    });
  }

  briefs.sort((a, b) => {
    if (a.reportDate !== b.reportDate) return b.reportDate.localeCompare(a.reportDate);
    return (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0);
  });

  return briefs;
}

export function readDiskBriefHtml(vaultPath: string, relPath: string): string | null {
  if (!vaultPath || !relPath) return null;
  try {
    const realVault = fs.realpathSync(vaultPath);
    const resolved = path.resolve(realVault, toPosixRel(relPath));
    if (!fs.existsSync(resolved)) return null;
    const realFile = fs.realpathSync(resolved);
    if (!isPathInside(realVault, realFile)) return null;
    return fs.readFileSync(realFile, 'utf-8');
  } catch {
    return null;
  }
}
