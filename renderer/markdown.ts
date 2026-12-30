import { escapeHtml, technicalBlock } from './modules/reader/technicalBlocks';
import hljs from 'highlight.js/lib/common';
import { Marked, type Token } from 'marked';
import { headingKey } from './modules/reader/readerLinks';

export interface MarkdownFrontmatter {
  tags: string[];
  date?: string;
  category?: string;
  status?: string;
  author?: string;
  title?: string;
  extra: Array<{ key: string; value: string }>;
}

export interface MarkdownHeading {
  id: string;
  depth: number;
  text: string;
}

export interface MarkdownDocumentView {
  html: string;
  promotedTitle: string | null;
  frontmatter: MarkdownFrontmatter | null;
  headings: MarkdownHeading[];
  wordCount: number;
  readingMinutes: number;
  hasMermaid: boolean;
}

function isSafeExternalHref(href: string | null | undefined): boolean {
  if (!href) return false;
  const trimmed = href.trim().toLowerCase();
  if (trimmed.startsWith('#')) return true;
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('mailto:')
  );
}

function isInternalVaultHref(href: string | null | undefined): boolean {
  if (!href) return false;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return false;
  if (/^file:\/\//i.test(trimmed)) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(trimmed)) return false;
  return true;
}

const BARE_HTTP_RE = /^https?:\/\/[^\s<>'"`\u3000-\u303f\uff00-\uffef\u4e00-\u9fff“”‘’—…]+/i;

export function trimBareUrlCandidate(candidate: string): string {
  let url = candidate;
  while (url.length > 8) {
    const last = url[url.length - 1];
    if (/[.,;:!?]/.test(last)) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const opens = (url.match(/\(/g) ?? []).length;
      const closes = (url.match(/\)/g) ?? []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    if (last === ']') {
      const opens = (url.match(/\[/g) ?? []).length;
      const closes = (url.match(/\]/g) ?? []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return url;
}

function stripQuotes(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function parseFrontmatter(md: string): { frontmatter: MarkdownFrontmatter | null; body: string } {
  const match = md.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return { frontmatter: null, body: md };

  const yamlText = match[1];
  const body = md.slice(match[0].length);
  const fm: MarkdownFrontmatter = { tags: [], extra: [] };

  const lines = yamlText.split(/\r?\n/);
  let currentListKey: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    if (currentListKey && /^-\s+/.test(line)) {
      const val = stripQuotes(line.replace(/^-\s+/, ''));
      if (val && currentListKey === 'tags') fm.tags.push(val);
      continue;
    }
    currentListKey = null;

    const kv = line.match(/^([A-Za-z0-9_\-\u4e00-\u9fff]+)\s*:\s*(.*)$/);
    // Two horizontal rules around prose do not make a metadata header.
    if (/^[a-z][\w+.-]*:\/\//i.test(line)) return { frontmatter: null, body: md };
    if (!kv) {
      if (/^\s+/.test(rawLine)) continue;
      return { frontmatter: null, body: md };
    }
    const key = kv[1].toLowerCase();
    const rawVal = kv[2].trim();

    if (key === 'tags' || key === 'tag' || key === '标签') {
      if (!rawVal) {
        currentListKey = 'tags';
      } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        const inner = rawVal.slice(1, -1);
        for (const item of inner.split(/[,，]/)) {
          const clean = stripQuotes(item);
          if (clean) fm.tags.push(clean);
        }
      } else {
        for (const item of rawVal.split(/[,，]/)) {
          const clean = stripQuotes(item);
          if (clean) fm.tags.push(clean);
        }
      }
      continue;
    }

    const val = stripQuotes(rawVal);
    if (!val) continue;

    if (key === 'title' || key === '标题') fm.title = val;
    else if (key === 'date' || key === 'updated' || key === 'created' || key === '日期') {
      if (!fm.date) fm.date = val.slice(0, 16);
    } else if (key === 'category' || key === 'type' || key === '分类') fm.category = val;
    else if (key === 'status' || key === '状态') fm.status = val;
    else if (key === 'author' || key === '作者') fm.author = val;
    else if (fm.extra.length < 3 && val.length <= 40) {
      fm.extra.push({ key: kv[1], value: val });
    }
  }

  const hasContent =
    Boolean(fm.title) ||
    fm.tags.length > 0 ||
    Boolean(fm.date) ||
    Boolean(fm.category) ||
    Boolean(fm.status) ||
    Boolean(fm.author) ||
    fm.extra.length > 0;

  return hasContent ? { frontmatter: fm, body } : { frontmatter: null, body: md };
}

function headingText(tokens: Token[]): string {
  return tokens.map(token => {
    if (token.type === 'wikiLink') return token.alias;
    if ('tokens' in token && token.tokens) return headingText(token.tokens);
    if (token.type === 'br') return ' ';
    return 'text' in token ? token.text : token.raw;
  }).join('').trim();
}

function estimateReadingStats(text: string): { wordCount: number; readingMinutes: number } {
  const clean = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*`[\]()|_~-]/g, ' ');
  const cjk = (clean.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (clean.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9_]+/g) ?? []).length;
  const wordCount = cjk + latin;
  const readingMinutes = Math.max(1, Math.round(wordCount / 360));
  return { wordCount, readingMinutes };
}

function looksLikeAsciiDiagram(code: string): boolean {
  if (/[┌┐└┘├┤┬┴┼│─═║╔╗╚╝▶▼◀▲→←↓↑]/.test(code)) return true;
  const lines = code.split('\n');
  let treeLines = 0;
  for (const line of lines) {
    if (/^\s*(\|--|\+--|\||`--)/.test(line)) treeLines += 1;
  }
  return treeLines >= 2;
}

const LANG_ALIASES: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  py: 'python',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  md: 'markdown',
  console: 'bash',
  toml: 'ini',
  shellscript: 'bash',
  kt: 'kotlin',
  rs: 'rust',
  ps1: 'powershell',
};

function highlightCodeBlock(code: string, rawLang: string | undefined): {
  html: string;
  langLabel: string;
  isDiagram: boolean;
} {
  const raw = (rawLang || '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const mapped = LANG_ALIASES[raw] ?? raw;

  if (!raw || raw === 'plain' || raw === 'text' || raw === 'txt') {
    if (looksLikeAsciiDiagram(code)) {
      return { html: escapeHtml(code), langLabel: 'DIAGRAM', isDiagram: true };
    }
    return { html: escapeHtml(code), langLabel: 'TEXT', isDiagram: false };
  }

  if (code.length < 120000 && hljs.getLanguage(mapped)) {
    try {
      const res = hljs.highlight(code, { language: mapped, ignoreIllegals: true });
      return { html: res.value, langLabel: raw.toUpperCase(), isDiagram: false };
    } catch {
      // Fall through to safe escaped output.
    }
  }

  return { html: escapeHtml(code), langLabel: raw.toUpperCase(), isDiagram: false };
}

const CALLOUT_LABELS: Record<string, { kind: string; zh: string; en: string }> = {
  note: { kind: 'note', zh: 'NOTE · 笔记', en: 'NOTE' },
  info: { kind: 'note', zh: 'INFO · 说明', en: 'INFO' },
  summary: { kind: 'note', zh: 'SUMMARY · 摘要', en: 'SUMMARY' },
  tip: { kind: 'tip', zh: 'TIP · 建议', en: 'TIP' },
  important: { kind: 'important', zh: 'IMPORTANT · 关键', en: 'IMPORTANT' },
  warning: { kind: 'warning', zh: 'WARNING · 注意', en: 'WARNING' },
  caution: { kind: 'caution', zh: 'CAUTION · 警示', en: 'CAUTION' },
};

export interface ParseMarkdownOptions {
  resolveImageSrc?: (href: string) => string | null;
  resolveLinkStatus?: (href: string, kind: 'internal' | 'wiki') => 'resolved' | 'folder' | 'missing';
  interactiveTasks?: boolean;
}

export function parseRichMarkdown(
  rawMarkdown: string,
  locale: 'zh-CN' | 'en-US' = 'zh-CN',
  options?: ParseMarkdownOptions,
): MarkdownDocumentView {
  if (!rawMarkdown) {
    return {
      html: '',
      promotedTitle: null,
      frontmatter: null,
      headings: [],
      wordCount: 0,
      readingMinutes: 1,
      hasMermaid: false,
    };
  }

  const { frontmatter, body: bodyWithoutFm } = parseFrontmatter(rawMarkdown);
  const usedSections = new Set<string>();
  const headings: MarkdownHeading[] = [];
  let headingSeq = 0;
  let taskItemSeq = 0;
  let hasMermaid = false;
  let insideLink = false;

  const instance = new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      checkbox({ checked }) {
        const idx = taskItemSeq++;
        const interactive = Boolean(options?.interactiveTasks);
        return `<input type="checkbox" class="md-task-checkbox" data-task-index="${idx}"${checked ? ' checked' : ''}${interactive ? '' : ' disabled'} /> `;
      },
      html(token) {
        // Allow harmless inline <br> line breaks (commonly used inside Markdown tables); escape everything else.
        if (/^<br\s*\/?>$/i.test(token.text.trim())) {
          return '<br />';
        }
        return escapeHtml(token.text);
      },
      paragraph(token) {
        const html = this.parser.parseInline(token.tokens);
        const figure = token.tokens.length === 1 && token.tokens[0].type === 'image';
        return '<p>' + (figure ? html.replace('<img class="md-zoomable-img"', '<img class="md-zoomable-img md-figure"') : html) + '</p>\n';
      },
      heading(token) {
        const innerHtml = this.parser.parseInline(token.tokens);
        const plainText = headingText(token.tokens);
        const base = headingKey(plainText) || 'section';
        let section = base;
        let suffix = 1;
        while (usedSections.has(section)) section = base + '-' + suffix++;
        usedSections.add(section);
        headingSeq += 1;
        const id = `sec-${headingSeq}`;
        if (plainText) {
          headings.push({ id, depth: token.depth, text: plainText });
        }
        return `<h${token.depth} id="${id}" data-section="${escapeHtml(section)}">${innerHtml}</h${token.depth}>\n`;
      },
      blockquote(token) {
        const innerHtml = this.parser.parse(token.tokens);
        const calloutMatch = innerHtml.match(
          /^<p>\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|SUMMARY)\](?:<br\s*\/?>|\s+)?([\s\S]*)/i,
        );
        if (calloutMatch) {
          const key = calloutMatch[1].toLowerCase();
          const meta = CALLOUT_LABELS[key] ?? CALLOUT_LABELS.note;
          const label = locale === 'en-US' ? meta.en : meta.zh;
          const rest = calloutMatch[2].startsWith('</p>')
            ? calloutMatch[2].slice(4)
            : `<p>${calloutMatch[2]}`;
          return `<div class="md-callout md-callout-${meta.kind}"><div class="md-callout-title">${label}</div><div class="md-callout-body">${rest}</div></div>\n`;
        }
        return `<blockquote>${innerHtml}</blockquote>\n`;
      },
      code(token) {
        const info = token.lang?.trim() ?? '';
        const diagram = /^(?:mermaid|mmd)(?:\s|$)/i.test(info);
        if (diagram) hasMermaid = true;
        return technicalBlock(token.text, info, locale, diagram ? undefined : highlightCodeBlock(token.text, info));
      },
      table(token) {
        let header = '';
        for (const cell of token.header) {
          const align = cell.align ? ` style="text-align:${cell.align}"` : '';
          header += `<th${align}>${this.parser.parseInline(cell.tokens)}</th>`;
        }
        let body = '';
        for (const row of token.rows) {
          let cells = '';
          for (const cell of row) {
            const align = cell.align ? ` style="text-align:${cell.align}"` : '';
            cells += `<td${align}>${this.parser.parseInline(cell.tokens)}</td>`;
          }
          body += `<tr>${cells}</tr>`;
        }
        return `<div class="md-table-wrap" tabindex="0"><table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></div>\n`;
      },
      link(token) {
        insideLink = true;
        const label = this.parser.parseInline(token.tokens);
        insideLink = false;
        if (isInternalVaultHref(token.href)) {
          const status = options?.resolveLinkStatus?.(token.href, 'internal');
          const cls = status === 'missing' ? 'md-internal-link is-missing' : 'md-internal-link';
          const titleText =
            token.title ||
            (status === 'missing'
              ? locale === 'en-US'
                ? `Missing in vault: ${token.href}`
                : `库内未找到：${token.href}`
              : '');
          const titleAttr = titleText ? ` title="${escapeHtml(titleText)}"` : '';
          return `<button type="button" class="${cls}" data-internal-link="${escapeHtml(token.href)}"${titleAttr}>${label}</button>`;
        }
        if (!isSafeExternalHref(token.href)) {
          return label;
        }
        if (token.href.startsWith('#')) return '<a href="' + escapeHtml(token.href) + '">' + label + '</a>';
        const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        return `<a href="${escapeHtml(token.href)}"${titleAttr} target="_blank" rel="noopener noreferrer">${label}</a>`;
      },
      image(token) {
        const alt = escapeHtml(token.text || (locale === 'en-US' ? 'Image' : '图片'));
        const rawHref = (token.href || '').trim();
        // The desktop CSP allows local and embedded images only.
        if (/^https?:\/\//i.test(rawHref)) {
          if (insideLink) return alt;
          const caption = locale === 'en-US' ? 'External image' : '外部图片';
          return '<a class="md-img-fallback" href="' + escapeHtml(rawHref) +
            '" target="_blank" rel="noopener noreferrer">' + caption + ' · ' + alt + '</a>';
        }
        let resolvedSrc = '';
        if (/^(?:oneark-preview:\/\/|data:image\/)/i.test(rawHref)) {
          resolvedSrc = rawHref;
        } else if (options?.resolveImageSrc) {
          const mapped = options.resolveImageSrc(rawHref);
          if (mapped && /^(https?:\/\/|oneark-preview:\/\/|data:image\/)/i.test(mapped)) {
            resolvedSrc = mapped;
          }
        }
        if (!resolvedSrc) {
          const label = locale === 'en-US' ? 'Image unavailable' : '图片不可用';
          return '<span class="md-img-fallback">' + label + ' · ' + alt + '</span>';
        }
        return `<img class="md-zoomable-img" src="${escapeHtml(resolvedSrc)}" alt="${alt}" loading="lazy" />`;
      },
    },
    extensions: [
      {
        name: 'wikiLink',
        level: 'inline',
        start(src: string) {
          return src.indexOf('[[');
        },
        tokenizer(src: string) {
          const match = /^\[\[([^\]\n|]+?)(?:\|([^\]\n]+?))?\]\]/.exec(src);
          if (!match) return undefined;
          const target = match[1].trim();
          const alias = (match[2] ?? match[1]).trim();
          if (!target) return undefined;
          return {
            type: 'wikiLink',
            raw: match[0],
            target,
            alias,
          };
        },
        renderer(token) {
          const rawTarget = String(token.target ?? '');
          const t = escapeHtml(rawTarget);
          const a = escapeHtml(String(token.alias ?? token.target ?? ''));
          const status = options?.resolveLinkStatus?.(rawTarget, 'wiki');
          const cls = status === 'missing' ? 'md-wikilink is-missing' : 'md-wikilink';
          const titleAttr =
            status === 'missing'
              ? ` title="${escapeHtml(locale === 'en-US' ? `Missing in vault: ${rawTarget}` : `库内未找到：${rawTarget}`)}"`
              : '';
          return `<button type="button" class="${cls}" data-wikilink="${t}"${titleAttr}>${a}</button>`;
        },
      },
      {
        // Intercept bare http/https URLs (including CJK-adjacent URLs like "详见https://...。")
        // before Marked's GFM autolink swallows trailing Chinese text/punctuation.
        name: 'cjkBareUrl',
        level: 'inline',
        start(src: string) {
          const idx = src.search(/https?:\/\//i);
          return idx >= 0 ? idx : undefined;
        },
        tokenizer(src: string) {
          const match = BARE_HTTP_RE.exec(src);
          if (!match) return undefined;
          const clean = trimBareUrlCandidate(match[0]);
          if (!/^https?:\/\/[a-z0-9]/i.test(clean)) return undefined;
          return {
            type: 'cjkBareUrl',
            raw: clean,
            href: clean,
          };
        },
        renderer(token) {
          const href = escapeHtml(String(token.href ?? ''));
          return `<a href="${href}" target="_blank" rel="noopener noreferrer">${href}</a>`;
        },
      },
      {
        // CommonMark flanking rules fail on CJK punctuation adjacent to ** (e.g. 用**“词”**。 or **文本。 **).
        name: 'cjkStrong',
        level: 'inline',
        start(src: string) {
          return src.indexOf('**');
        },
        tokenizer(src: string) {
          const match = /^\*\*(?!\*)([^\n]+?)\*\*(?!\*)/.exec(src);
          if (!match) return undefined;
          const inner = match[1].trim();
          if (!inner) return undefined;
          return {
            type: 'cjkStrong',
            raw: match[0],
            tokens: this.lexer.inlineTokens(inner),
          };
        },
        renderer(token) {
          const children = Array.isArray(token.tokens) ? token.tokens : [];
          return `<strong>${this.parser.parseInline(children)}</strong>`;
        },
      },
    ],
  });

  const tokens = instance.lexer(bodyWithoutFm);
  const first = tokens.find(t => t.type !== 'space');
  let promotedTitle: string | null = null;
  if (first?.type === 'heading' && first.depth === 1 && first.tokens && !first.tokens.some(t => t.type === 'image')) {
    promotedTitle = headingText(first.tokens);
    if (promotedTitle) {
      usedSections.add(headingKey(promotedTitle));
      tokens.splice(tokens.indexOf(first), 1);
    }
  }
  const { wordCount, readingMinutes } = estimateReadingStats(tokens.filter(t => t.type !== 'code').map(t => t.raw).join('\n'));
  const rendered = instance.parser(tokens);
  return {
    html: typeof rendered === 'string' ? rendered : '',
    promotedTitle: promotedTitle || frontmatter?.title || null,
    frontmatter,
    headings,
    wordCount,
    readingMinutes,
    hasMermaid,
  };
}

export function renderSafeMarkdown(rawMarkdown: string): string {
  return parseRichMarkdown(rawMarkdown).html;
}

function buildTermsRegex(terms: string[]): RegExp | null {
  const cleaned = terms
    .map((t) => t.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!cleaned.length) return null;
  return new RegExp(`(${cleaned.join('|')})`, 'gi');
}

const textEntities: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'",
};

export function highlightSafeHtml(
  safeHtml: string,
  terms: string[],
): { html: string; count: number } {
  const regex = buildTermsRegex(terms);
  if (!regex || !safeHtml) return { html: safeHtml, count: 0 };
  let count = 0;
  // Split into HTML tags vs text segments so tags and attributes are never touched.
  const parts = safeHtml.split(/(<div class="md-code-head">[\s\S]*?<\/div><\/div>|<div class="md-diagram-note"[^>]*>[\s\S]*?<\/div>|<button [^>]*data-md-action=[^>]*>[\s\S]*?<\/button>|<[^>]+>|&(?!(?:amp|lt|gt|quot|#39|#x27);)(?:#\d+|#x[\da-fA-F]+|[a-zA-Z]\w*);)/g);
  const out = parts
    .map((seg, index) => {
      if (!seg || index % 2) return seg;
      // Match the rendered text, then escape it again before adding markup.
      const text = seg.replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, entity => textEntities[entity]);
      const chunks = text.split(regex);
      if (chunks.length === 1) return seg;
      count += (chunks.length - 1) / 2;
      return chunks.map((part, i) => i % 2
        ? `<mark class="reader-hit">${escapeHtml(part)}</mark>`
        : escapeHtml(part)).join('');
    })
    .join('');
  return { html: out, count };
}

export function highlightPlainTextToHtml(
  rawText: string,
  terms: string[],
): { html: string; count: number } {
  if (!rawText) return { html: '', count: 0 };
  const tokenRe = /(https?:\/\/[^\s<>'"`\u3000-\u303f\uff00-\uffef\u4e00-\u9fff“”‘’—…]+|mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/gi;
  let cursor = 0;
  let safeWithLinks = '';
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(rawText)) !== null) {
    const start = m.index;
    const rawCandidate = m[0];
    const cleanUrl = /^mailto:/i.test(rawCandidate) ? rawCandidate : trimBareUrlCandidate(rawCandidate);
    if (start > cursor) {
      safeWithLinks += escapeHtml(rawText.slice(cursor, start));
    }
    const escapedUrl = escapeHtml(cleanUrl);
    safeWithLinks += `<a class="plain-auto-link" href="${escapedUrl}" target="_blank" rel="noopener noreferrer">${escapedUrl}</a>`;
    cursor = start + cleanUrl.length;
    tokenRe.lastIndex = cursor;
  }
  if (cursor < rawText.length) {
    safeWithLinks += escapeHtml(rawText.slice(cursor));
  }
  return highlightSafeHtml(safeWithLinks, terms);
}
