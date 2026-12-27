import type { WorkbenchDoc } from '../../../contracts';

function decode(raw: string) {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export function headingKey(text: string) {
  return text.normalize('NFC').trim().toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s+/g, '-');
}

const cleanPath = (value = '') => String(value ?? '').replaceAll('\\', '/').normalize('NFC');

const AUTO_EXT_ORDER = ['.md', '.html', '.htm', '.pdf', '.txt'];

function stripKnownDocExt(value: string): string {
  return cleanPath(value).replace(/\.(?:md|html?|pdf|txt)$/i, '');
}

function normalizeRelativeSegments(fromRelPath: string, rawTargetPath: string): string[] | undefined {
  const base = rawTargetPath.startsWith('/') ? [] : cleanPath(fromRelPath).split('/').slice(0, -1);
  for (const segment of rawTargetPath.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!base.length) return undefined;
      base.pop();
    } else {
      base.push(segment);
    }
  }
  return base;
}

export interface ResolvedVaultLink {
  doc?: WorkbenchDoc;
  folderPath?: string;
  outsideVault?: boolean;
  fragment?: string;
  raw: string;
}

function extractFileUriRelPath(rawUri: string, vaultPath?: string): { relPath?: string; outsideVault?: boolean } | null {
  if (!/^file:\/\//i.test(rawUri.trim())) return null;
  try {
    const parsed = new URL(rawUri.trim());
    let pathname = decode(parsed.pathname).replaceAll('\\', '/').normalize('NFC');
    if (/^\/[a-zA-Z]:\//.test(pathname)) pathname = pathname.slice(1);
    if (vaultPath) {
      const normVault = cleanPath(vaultPath).replace(/\/+$/, '');
      if (pathname === normVault) return { relPath: '' };
      if (pathname.startsWith(normVault + '/')) {
        return { relPath: '/' + pathname.slice(normVault.length + 1) };
      }
      return { outsideVault: true };
    }
    return { outsideVault: true };
  } catch {
    return { outsideVault: true };
  }
}

// Explicit paths must never silently fall back to an unrelated same-named file.
export function resolveAsset(
  docs: WorkbenchDoc[],
  from: Pick<WorkbenchDoc, 'relPath'>,
  raw: string,
  kind: 'md' | 'wiki' | 'image' | 'any' = 'any',
  vaultPath?: string,
): WorkbenchDoc | undefined {
  let rawPathPart = raw.split(/[?#]/, 1)[0].trim();
  const fileUri = extractFileUriRelPath(rawPathPart, vaultPath);
  if (fileUri) {
    if (fileUri.outsideVault || !fileUri.relPath) return undefined;
    rawPathPart = fileUri.relPath;
  }
  const path = decode(rawPathPart).replaceAll('\\', '/').normalize('NFC').replace(/\/+$/, '');
  if (!path || path.startsWith('//') || /^[a-z][\w+.-]*:/i.test(path)) return undefined;

  const base = normalizeRelativeSegments(from.relPath, path);
  if (!base || !base.length) return undefined;

  const candidates = docs.filter((d) => {
    if (kind === 'image') return d.fileTypeCode === 'image';
    if (kind === 'md') return d.fileTypeCode === 'md' || d.fileTypeCode === 'note';
    return true;
  });

  const resolvedRel = cleanPath(base.join('/'));
  const hasExplicitExt = /\.[a-z0-9]{1,8}$/i.test(resolvedRel);

  // 1. Exact relative path match (highest priority across all file types)
  const exactFull = candidates.find((d) => cleanPath(d.relPath) === resolvedRel);
  if (exactFull) return exactFull;
  const localFull = candidates.filter((d) => cleanPath(d.relPath).toLowerCase() === resolvedRel.toLowerCase());
  if (localFull.length) return localFull.length === 1 ? localFull[0] : undefined;

  // 2. Extensionless match in resolved directory (for wikilinks & extensionless relative links)
  if (!hasExplicitExt || kind === 'wiki') {
    const key = (value: string) => (kind === 'wiki' ? cleanPath(value).replace(/\.md$/i, '') : stripKnownDocExt(value));
    const target = key(resolvedRel);
    const exactStem = candidates.find((d) => key(d.relPath) === target);
    if (exactStem) return exactStem;
    const stemMatches = candidates.filter((d) => key(d.relPath).toLowerCase() === target.toLowerCase());
    if (stemMatches.length === 1) return stemMatches[0];
    if (stemMatches.length > 1) {
      for (const ext of AUTO_EXT_ORDER) {
        const preferred = stemMatches.find((d) => d.relPath.toLowerCase().endsWith(ext));
        if (preferred) return preferred;
      }
      return undefined;
    }
  }

  // 3. Global basename / title lookup (only for non-explicit-relative paths)
  if (path.includes('/') && (kind !== 'wiki' || path.startsWith('/') || path.startsWith('.'))) return undefined;
  const key = (value: string) =>
    kind === 'wiki' && !hasExplicitExt ? cleanPath(value).replace(/\.md$/i, '') : cleanPath(value);
  const name = key(path).toLowerCase();
  const matches = candidates.filter((d) => {
    const rel = key(d.relPath).toLowerCase();
    return (
      rel === name ||
      rel.endsWith('/' + name) ||
      (kind === 'wiki' && key(d.title).toLowerCase() === name)
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function resolveVaultFolder(
  docs: WorkbenchDoc[],
  from: Pick<WorkbenchDoc, 'relPath'>,
  raw: string,
  vaultPath?: string,
): string | undefined {
  let rawPathPart = raw.split(/[?#]/, 1)[0].trim();
  const fileUri = extractFileUriRelPath(rawPathPart, vaultPath);
  if (fileUri) {
    if (fileUri.outsideVault) return undefined;
    if (fileUri.relPath === '') return '__root__';
    rawPathPart = fileUri.relPath ?? '';
  }
  const decoded = decode(rawPathPart).replaceAll('\\', '/').normalize('NFC').replace(/\/+$/, '');
  if (!decoded || decoded.startsWith('//') || /^[a-z][\w+.-]*:/i.test(decoded)) return undefined;
  const base = normalizeRelativeSegments(from.relPath, decoded);
  if (!base) return undefined;
  if (base.length === 0) return '__root__';
  const targetFolder = cleanPath(base.join('/'));
  const lowerPrefix = targetFolder.toLowerCase() + '/';
  for (const d of docs) {
    const rel = cleanPath(d.relPath);
    if (rel.toLowerCase().startsWith(lowerPrefix)) {
      return rel.slice(0, targetFolder.length);
    }
  }
  return undefined;
}

export function resolveVaultTarget(
  docs: WorkbenchDoc[],
  from: Pick<WorkbenchDoc, 'relPath'>,
  raw: string,
  kind: 'wiki' | 'any' = 'any',
  vaultPath?: string,
): ResolvedVaultLink {
  const trimmed = raw.trim();
  const hash = trimmed.indexOf('#');
  const fragment = hash < 0 ? undefined : decode(trimmed.slice(hash + 1));
  if (hash === 0) {
    const selfDoc = docs.find((d) => cleanPath(d.relPath) === cleanPath(from.relPath));
    return { doc: selfDoc, fragment, raw };
  }
  const fileUri = extractFileUriRelPath(trimmed.split(/[?#]/, 1)[0], vaultPath);
  if (fileUri?.outsideVault) {
    return { outsideVault: true, fragment, raw };
  }
  const pathOnly = trimmed.split(/[?#]/, 1)[0].trim();
  const looksLikeExplicitFolder = pathOnly.endsWith('/') && pathOnly.length > 1;
  if (!looksLikeExplicitFolder) {
    const doc = resolveAsset(docs, from, trimmed, kind, vaultPath);
    if (doc) return { doc, fragment, raw };
  }
  const folderPath = resolveVaultFolder(docs, from, trimmed, vaultPath);
  if (folderPath) return { folderPath, fragment, raw };
  return { fragment, raw };
}

export function imageSource(docs: WorkbenchDoc[], from: WorkbenchDoc | null, href: string) {
  const image = from && resolveAsset(docs, from, href, 'image');
  if (!image) return null;
  const leaf = image.relPath.replaceAll('\\', '/').split('/').pop() || image.title;
  return `oneark-preview://media/${encodeURIComponent(image.assetId)}/${encodeURIComponent(leaf)}?m=${image.mtimeMs}`;
}

export function readerLink(
  target: Element,
  docs: WorkbenchDoc[],
  from: WorkbenchDoc,
  vaultPath?: string,
): ResolvedVaultLink | undefined {
  const el = target.closest<HTMLElement>('[data-wikilink], [data-internal-link], a[href^="#"]');
  if (!el) return undefined;
  const raw = el.dataset.wikilink ?? el.dataset.internalLink ?? el.getAttribute('href') ?? '';
  const hash = raw.indexOf('#');
  if (hash === 0) {
    return { doc: from, fragment: decode(raw.slice(1)), raw };
  }
  return resolveVaultTarget(docs, from, raw, el.dataset.wikilink ? 'wiki' : 'any', vaultPath);
}

export function findSection(root: HTMLElement, fragment: string) {
  if (!fragment) return root;
  const heading = root.querySelector<HTMLElement>('.md-masthead h1');
  const key = headingKey(fragment);
  if (key && heading && key === headingKey(heading.textContent || '')) return root;
  const nodes = Array.from(root.querySelectorAll<HTMLElement>('.md-prose [data-section]'));
  return nodes.find(n => n.id === fragment) ?? nodes.find(n => n.dataset.section === key);
}

// An unavailable local image can still leave a useful caption in the document.
export function showMissingImage(event: Event) {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !img.classList.contains('md-zoomable-img')) return;
  const note = document.createElement('span');
  note.className = 'md-img-fallback';
  note.textContent = img.alt;
  img.replaceWith(note);
}
