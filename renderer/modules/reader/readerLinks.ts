import type { WorkbenchDoc } from '../../../contracts';

function decode(raw: string) {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export function headingKey(text: string) {
  return text.normalize('NFC').trim().toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s+/g, '-');
}

// Explicit paths must never silently fall back to an unrelated same-named file.
export function resolveAsset(
  docs: WorkbenchDoc[], from: WorkbenchDoc, raw: string, kind: 'md' | 'wiki' | 'image',
): WorkbenchDoc | undefined {
  const path = decode(raw.split(/[?#]/, 1)[0].trim()).replaceAll('\\', '/').normalize('NFC');
  if (!path || path.startsWith('//') || /^[a-z][\w+.-]*:/i.test(path)) return;
  const clean = (value: string) => value.replaceAll('\\', '/').normalize('NFC');
  const base = path.startsWith('/') ? [] : clean(from.relPath).split('/').slice(0, -1);
  for (const segment of path.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!base.length) return;
      base.pop();
    } else base.push(segment);
  }
  const candidates = docs.filter(d => kind === 'image' ? d.fileTypeCode === 'image'
    : d.fileTypeCode === 'md' || d.fileTypeCode === 'note');
  const key = (value: string) => kind === 'wiki' ? clean(value).replace(/\.md$/i, '') : clean(value);
  const target = key(base.join('/'));
  const exact = candidates.find(d => key(d.relPath) === target);
  if (exact) return exact;
  const local = candidates.filter(d => key(d.relPath).toLowerCase() === target.toLowerCase());
  if (local.length) return local.length === 1 ? local[0] : undefined;
  const name = key(path).toLowerCase();
  if (path.includes('/') && (kind !== 'wiki' || path.startsWith('/') || path.startsWith('.'))) return;
  const matches = candidates.filter(d => {
    const rel = key(d.relPath).toLowerCase();
    return rel === name || rel.endsWith('/' + name) || (kind === 'wiki' && key(d.title).toLowerCase() === name);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function imageSource(docs: WorkbenchDoc[], from: WorkbenchDoc | null, href: string) {
  const image = from && resolveAsset(docs, from, href, 'image');
  if (!image) return null;
  const leaf = image.relPath.replaceAll('\\', '/').split('/').pop() || image.title;
  return `oneark-preview://media/${encodeURIComponent(image.assetId)}/${encodeURIComponent(leaf)}?m=${image.mtimeMs}`;
}

export function readerLink(target: Element, docs: WorkbenchDoc[], from: WorkbenchDoc) {
  const el = target.closest<HTMLElement>('[data-wikilink], [data-internal-link], a[href^="#"]');
  if (!el) return;
  const raw = el.dataset.wikilink ?? el.dataset.internalLink ?? el.getAttribute('href') ?? '';
  const hash = raw.indexOf('#');
  const fragment = hash < 0 ? undefined : decode(raw.slice(hash + 1));
  const doc = hash === 0 ? from : resolveAsset(docs, from, raw, el.dataset.wikilink ? 'wiki' : 'md');
  return { doc, fragment, raw };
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
