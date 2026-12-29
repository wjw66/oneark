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

interface KindBucket {
  candidates: WorkbenchDoc[];
  exactRel: Map<string, WorkbenchDoc>;
  lowerRel: Map<string, WorkbenchDoc[]>;
  exactWikiStem: Map<string, WorkbenchDoc>;
  lowerWikiStem: Map<string, WorkbenchDoc[]>;
  exactDocStem: Map<string, WorkbenchDoc>;
  lowerDocStem: Map<string, WorkbenchDoc[]>;
  byLowerBaseWithExt: Map<string, WorkbenchDoc[]>;
  byLowerBaseNoMd: Map<string, WorkbenchDoc[]>;
  byLowerTitleNoMd: Map<string, WorkbenchDoc[]>;
}

interface VaultDocIndex {
  any: KindBucket;
  md: KindBucket;
  image: KindBucket;
  folderCanonicalByLower: Map<string, string>;
}

function createKindBucket(): KindBucket {
  return {
    candidates: [],
    exactRel: new Map(),
    lowerRel: new Map(),
    exactWikiStem: new Map(),
    lowerWikiStem: new Map(),
    exactDocStem: new Map(),
    lowerDocStem: new Map(),
    byLowerBaseWithExt: new Map(),
    byLowerBaseNoMd: new Map(),
    byLowerTitleNoMd: new Map(),
  };
}

function pushMapItem<K, V>(map: Map<K, V[]>, key: K, item: V): void {
  const existing = map.get(key);
  if (existing) existing.push(item);
  else map.set(key, [item]);
}

function addDocToBucket(
  bucket: KindBucket,
  doc: WorkbenchDoc,
  rel: string,
  lowerRel: string,
  wikiStem: string,
  lowerWikiStem: string,
  docStem: string,
  lowerDocStem: string,
  lowerBaseWithExt: string,
  lowerBaseNoMd: string,
  lowerTitleNoMd: string,
): void {
  bucket.candidates.push(doc);
  if (!bucket.exactRel.has(rel)) bucket.exactRel.set(rel, doc);
  pushMapItem(bucket.lowerRel, lowerRel, doc);
  if (!bucket.exactWikiStem.has(wikiStem)) bucket.exactWikiStem.set(wikiStem, doc);
  pushMapItem(bucket.lowerWikiStem, lowerWikiStem, doc);
  if (!bucket.exactDocStem.has(docStem)) bucket.exactDocStem.set(docStem, doc);
  pushMapItem(bucket.lowerDocStem, lowerDocStem, doc);
  pushMapItem(bucket.byLowerBaseWithExt, lowerBaseWithExt, doc);
  pushMapItem(bucket.byLowerBaseNoMd, lowerBaseNoMd, doc);
  pushMapItem(bucket.byLowerTitleNoMd, lowerTitleNoMd, doc);
}

const vaultDocIndexCache = new WeakMap<readonly WorkbenchDoc[], VaultDocIndex>();

function getVaultDocIndex(docs: WorkbenchDoc[]): VaultDocIndex {
  const cached = vaultDocIndexCache.get(docs);
  if (cached) return cached;

  const anyBucket = createKindBucket();
  const mdBucket = createKindBucket();
  const imageBucket = createKindBucket();
  const folderCanonicalByLower = new Map<string, string>();

  for (const d of docs) {
    const rel = cleanPath(d.relPath);
    const lowerRel = rel.toLowerCase();
    const wikiStem = rel.replace(/\.md$/i, '');
    const lowerWikiStem = wikiStem.toLowerCase();
    const docStem = stripKnownDocExt(rel);
    const lowerDocStem = docStem.toLowerCase();
    const slashIdx = lowerRel.lastIndexOf('/');
    const lowerBaseWithExt = slashIdx >= 0 ? lowerRel.slice(slashIdx + 1) : lowerRel;
    const wikiSlashIdx = lowerWikiStem.lastIndexOf('/');
    const lowerBaseNoMd = wikiSlashIdx >= 0 ? lowerWikiStem.slice(wikiSlashIdx + 1) : lowerWikiStem;
    const lowerTitleNoMd = cleanPath(d.title).replace(/\.md$/i, '').toLowerCase();

    let pos = rel.indexOf('/');
    while (pos > 0) {
      const folder = rel.slice(0, pos);
      const lowerFolder = folder.toLowerCase();
      if (!folderCanonicalByLower.has(lowerFolder)) {
        folderCanonicalByLower.set(lowerFolder, folder);
      }
      pos = rel.indexOf('/', pos + 1);
    }

    addDocToBucket(
      anyBucket,
      d,
      rel,
      lowerRel,
      wikiStem,
      lowerWikiStem,
      docStem,
      lowerDocStem,
      lowerBaseWithExt,
      lowerBaseNoMd,
      lowerTitleNoMd,
    );
    if (d.fileTypeCode === 'md' || d.fileTypeCode === 'note') {
      addDocToBucket(
        mdBucket,
        d,
        rel,
        lowerRel,
        wikiStem,
        lowerWikiStem,
        docStem,
        lowerDocStem,
        lowerBaseWithExt,
        lowerBaseNoMd,
        lowerTitleNoMd,
      );
    } else if (d.fileTypeCode === 'image') {
      addDocToBucket(
        imageBucket,
        d,
        rel,
        lowerRel,
        wikiStem,
        lowerWikiStem,
        docStem,
        lowerDocStem,
        lowerBaseWithExt,
        lowerBaseNoMd,
        lowerTitleNoMd,
      );
    }
  }

  const built: VaultDocIndex = {
    any: anyBucket,
    md: mdBucket,
    image: imageBucket,
    folderCanonicalByLower,
  };
  vaultDocIndexCache.set(docs, built);
  return built;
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

  const idx = getVaultDocIndex(docs);
  const bucket = kind === 'image' ? idx.image : kind === 'md' ? idx.md : idx.any;
  const candidates = bucket.candidates;

  const resolvedRel = cleanPath(base.join('/'));
  const hasExplicitExt = /\.[a-z0-9]{1,8}$/i.test(resolvedRel);

  // 1. Exact relative path match (highest priority across all file types)
  const exactFull = bucket.exactRel.get(resolvedRel);
  if (exactFull) return exactFull;
  const localFull = bucket.lowerRel.get(resolvedRel.toLowerCase());
  if (localFull && localFull.length) return localFull.length === 1 ? localFull[0] : undefined;

  // 2. Extensionless match in resolved directory (for wikilinks & extensionless relative links)
  if (!hasExplicitExt || kind === 'wiki') {
    const isWikiStem = kind === 'wiki';
    const target = isWikiStem ? resolvedRel.replace(/\.md$/i, '') : stripKnownDocExt(resolvedRel);
    const exactStem = (isWikiStem ? bucket.exactWikiStem : bucket.exactDocStem).get(target);
    if (exactStem) return exactStem;
    const stemMatches = (isWikiStem ? bucket.lowerWikiStem : bucket.lowerDocStem).get(target.toLowerCase());
    if (stemMatches && stemMatches.length === 1) return stemMatches[0];
    if (stemMatches && stemMatches.length > 1) {
      for (const ext of AUTO_EXT_ORDER) {
        const preferred = stemMatches.find((d) => d.relPath.toLowerCase().endsWith(ext));
        if (preferred) return preferred;
      }
      return undefined;
    }
  }

  // 3. Global basename / title lookup (only for non-explicit-relative paths)
  if (path.includes('/') && (kind !== 'wiki' || path.startsWith('/') || path.startsWith('.'))) return undefined;
  const stripMd = kind === 'wiki' && !hasExplicitExt;
  const key = (value: string) => (stripMd ? cleanPath(value).replace(/\.md$/i, '') : cleanPath(value));
  const name = key(path).toLowerCase();
  if (!path.includes('/')) {
    const baseList = (stripMd ? bucket.byLowerBaseNoMd : bucket.byLowerBaseWithExt).get(name) ?? [];
    if (kind !== 'wiki') {
      return baseList.length === 1 ? baseList[0] : undefined;
    }
    const titleList = (
      stripMd
        ? bucket.byLowerTitleNoMd.get(name) ?? []
        : candidates.filter((d) => cleanPath(d.title).toLowerCase() === name)
    );
    if (!titleList.length) {
      return baseList.length === 1 ? baseList[0] : undefined;
    }
    const merged = new Set<WorkbenchDoc>([...baseList, ...titleList]);
    return merged.size === 1 ? [...merged][0] : undefined;
  }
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
  return getVaultDocIndex(docs).folderCanonicalByLower.get(targetFolder.toLowerCase());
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
