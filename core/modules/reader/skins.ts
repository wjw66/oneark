import fs from 'node:fs';
import path from 'node:path';
import type { ReaderSkinPack } from '../../../contracts';
import { StorageError } from '../../storage/errors';

const MAX_SKIN_BYTES = 256 * 1024;
export const STARTER_SKIN_FILENAME = 'editorial-sepia.css';

export const STARTER_SKIN_CSS = `/*
 * @name: 暖笺书房 (Editorial Sepia)
 * @color-scheme: light
 *
 * OneArk Markdown 阅读器声明式皮肤模板（仅作用于阅读器，不影响主壳层）
 * 可复制此文件并修改下方标准语义 CSS 变量，保存后即在 Aa 面板热切换：
 */
:root {
  --bg: #f4efe6;
  --paper: #fdfaf3;
  --ink: #382f27;
  --md-heading: #231b14;
  --muted: #786a5c;
  --line: #e6dccd;
  --pine: #7c4d2b;
  --pale: #f2e6d6;
  --wash: #f7f2e8;
  --md-rose: #9b3d4a;
  --md-gold: #9a641b;
  --md-teal: #2b6b5e;
  --md-purple: #6b4c8a;
  --md-hit: #f3d89c;
  --md-note-bg: #efe9dc;
  --md-icon: #7c4d2b;
  --md-decision: #f4ece3;
  --md-quote: #8f5f3a;
}
`;

function sanitizeSkinId(rawBase: string): string {
  const cleaned = rawBase
    .toLowerCase()
    .replace(/\.css$/i, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'custom-skin';
}

function hasBalancedBraces(css: string): boolean {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inComment = false;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    const next = css[i + 1];
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i++;
      }
      continue;
    }
    if (!inSingle && !inDouble && ch === '/' && next === '*') {
      inComment = true;
      i++;
      continue;
    }
    if (ch === '\\') {
      i++;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0 && !inSingle && !inDouble && !inComment;
}

export function sanitizeReaderSkinCss(
  rawCss: string,
  skinId: string,
  fallbackName = skinId,
): Omit<ReaderSkinPack, 'fileName'> {
  const nameMatch = rawCss.match(/@name\s*:\s*([^\n*]+)/i);
  const schemeMatch = rawCss.match(/@color-scheme\s*:\s*(dark|light)/i);
  const name = (nameMatch?.[1] ?? fallbackName).trim().slice(0, 40) || fallbackName;
  const colorScheme: 'light' | 'dark' = schemeMatch?.[1]?.toLowerCase() === 'dark' ? 'dark' : 'light';

  const byteLen = Buffer.byteLength(rawCss, 'utf8');
  if (!rawCss.trim()) {
    return { id: skinId, name, colorScheme, cssText: '', valid: false, warning: 'CSS 内容为空' };
  }
  if (byteLen > MAX_SKIN_BYTES) {
    return {
      id: skinId,
      name,
      colorScheme,
      cssText: '',
      valid: false,
      warning: 'CSS 文件超过 256KB 上限，已跳过加载',
    };
  }
  if (!hasBalancedBraces(rawCss)) {
    return {
      id: skinId,
      name,
      colorScheme,
      cssText: '',
      valid: false,
      warning: 'CSS 语法花括号或注释未闭合，已跳过加载以保护界面',
    };
  }

  // Strip dangerous external imports, remote URLs, and legacy JS-in-CSS vectors
  let cleaned = rawCss
    .replace(/@import\b[^;]*;?/gi, '/* blocked external rule */')
    .replace(/@charset\b[^;]*;?/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, 'none')
    .replace(/url\s*\(\s*['"]?\s*(?:https?:|\/\/|javascript:|file:)[^)]*\)/gi, 'none')
    .replace(/javascript\s*:/gi, 'blocked:');

  // Rewrite global root/body selectors so rules stay strictly scoped inside [data-reading-tone="custom:<id>"]
  const scopeSelector = `[data-reading-tone="custom:${skinId}"]`;
  cleaned = cleaned.replace(/(^|[},]\s*)(?::root|html|body|\[data-reading-tone[^\]]*\])(?=\s*[,{])/gim, '$1&');

  const scopedCss = `${scopeSelector} {\n  color-scheme: ${colorScheme};\n${cleaned}\n}`;
  return {
    id: skinId,
    name,
    colorScheme,
    cssText: scopedCss,
    valid: true,
  };
}

export function ensureReaderSkinsDir(skinsDir: string): string {
  const existed = fs.existsSync(skinsDir);
  fs.mkdirSync(skinsDir, { recursive: true, mode: 0o700 });
  if (!existed) {
    const starterPath = path.join(skinsDir, STARTER_SKIN_FILENAME);
    if (!fs.existsSync(starterPath)) {
      fs.writeFileSync(starterPath, STARTER_SKIN_CSS, { encoding: 'utf8', mode: 0o644 });
    }
  }
  return skinsDir;
}

export function listReaderSkins(skinsDir: string): ReaderSkinPack[] {
  ensureReaderSkinsDir(skinsDir);
  const files = fs
    .readdirSync(skinsDir, { withFileTypes: true })
    .filter((ent) => ent.isFile() && ent.name.toLowerCase().endsWith('.css') && !ent.name.startsWith('.'))
    .map((ent) => ent.name)
    .sort((a, b) => a.localeCompare(b));

  const out: ReaderSkinPack[] = [];
  const usedIds = new Set<string>();
  for (const fileName of files) {
    const abs = path.join(skinsDir, fileName);
    const stem = fileName.replace(/\.css$/i, '');
    const id = sanitizeSkinId(stem);
    if (usedIds.has(id)) continue;
    usedIds.add(id);
    try {
      const raw = fs.readFileSync(abs, 'utf8');
      const parsed = sanitizeReaderSkinCss(raw, id, stem);
      out.push({ ...parsed, fileName });
    } catch (err) {
      out.push({
        id,
        name: stem,
        fileName,
        colorScheme: 'light',
        cssText: '',
        valid: false,
        warning: `读取失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
  return out;
}

export function importReaderSkin(
  skinsDir: string,
  sourceFilePath: string,
): { skin: ReaderSkinPack; skins: ReaderSkinPack[] } {
  ensureReaderSkinsDir(skinsDir);
  if (!sourceFilePath.toLowerCase().endsWith('.css')) {
    throw new StorageError('INVALID_SKIN_FILE', '仅支持导入 .css 声明式皮肤文件。');
  }
  const stat = fs.statSync(sourceFilePath);
  if (!stat.isFile()) {
    throw new StorageError('INVALID_SKIN_FILE', '所选路径不是有效文件。');
  }
  if (stat.size > MAX_SKIN_BYTES) {
    throw new StorageError('SKIN_TOO_LARGE', '皮肤 CSS 文件不能超过 256KB。');
  }
  const raw = fs.readFileSync(sourceFilePath, 'utf8');
  const stem = path.basename(sourceFilePath, path.extname(sourceFilePath));
  const id = sanitizeSkinId(stem);
  const parsed = sanitizeReaderSkinCss(raw, id, stem);
  if (!parsed.valid) {
    throw new StorageError('INVALID_SKIN_CSS', parsed.warning || '皮肤 CSS 校验未通过。');
  }
  const fileName = `${id}.css`;
  const dest = path.join(skinsDir, fileName);
  const tmp = path.join(skinsDir, `.tmp_${Date.now()}_${fileName}`);
  fs.writeFileSync(tmp, raw, { encoding: 'utf8', mode: 0o644 });
  fs.renameSync(tmp, dest);
  const skins = listReaderSkins(skinsDir);
  const skin = skins.find((s) => s.id === id) ?? { ...parsed, fileName };
  return { skin, skins };
}

export function deleteReaderSkin(skinsDir: string, skinId: string): ReaderSkinPack[] {
  ensureReaderSkinsDir(skinsDir);
  const safeId = sanitizeSkinId(skinId);
  const target = path.join(skinsDir, `${safeId}.css`);
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
  return listReaderSkins(skinsDir);
}
