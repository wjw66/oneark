import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import type { EditorState, Range } from '@codemirror/state';

export interface LivePreviewOptions {
  resolveImageSrc?: (href: string) => string | null;
  onNavigateLink?: (target: string, kind: 'wiki' | 'markdown' | 'external') => void;
}

class CheckboxWidget extends WidgetType {
  constructor(
    private readonly checked: boolean,
    private readonly bracketFrom: number,
    private readonly bracketTo: number,
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return (
      this.checked === other.checked &&
      this.bracketFrom === other.bracketFrom &&
      this.bracketTo === other.bracketTo
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'cm-lp-checkbox';
    input.checked = this.checked;
    input.setAttribute('aria-label', this.checked ? '已完成任务项' : '待完成任务项');
    input.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const next = this.checked ? '[ ]' : '[x]';
      view.dispatch({
        changes: { from: this.bracketFrom, to: this.bracketTo, insert: next },
      });
    });
    return input;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class BulletWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-lp-bullet';
    span.setAttribute('aria-hidden', 'true');
    span.textContent = '•';
    return span;
  }
}

class HorizontalRuleWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-lp-hr';
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
}

class WikiLinkWidget extends WidgetType {
  constructor(
    private readonly target: string,
    private readonly alias: string,
    private readonly posFrom: number,
    private readonly onNavigate?: LivePreviewOptions['onNavigateLink'],
  ) {
    super();
  }

  eq(other: WikiLinkWidget): boolean {
    return this.target === other.target && this.alias === other.alias && this.posFrom === other.posFrom;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-lp-wikilink';
    span.title = `${this.target}（点击编辑 · ⌘/Ctrl+点击跳转）`;
    span.textContent = this.alias || this.target;
    span.addEventListener('mousedown', (e) => {
      if ((e.metaKey || e.ctrlKey) && this.onNavigate) {
        e.preventDefault();
        e.stopPropagation();
        this.onNavigate(this.target, 'wiki');
        return;
      }
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.posFrom + 2 } });
      view.focus();
    });
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class ImagePreviewWidget extends WidgetType {
  constructor(
    private readonly src: string,
    private readonly alt: string,
    private readonly posFrom: number,
  ) {
    super();
  }

  eq(other: ImagePreviewWidget): boolean {
    return this.src === other.src && this.alt === other.alt && this.posFrom === other.posFrom;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span');
    wrap.className = 'cm-lp-img-wrap';
    const img = document.createElement('img');
    img.className = 'cm-lp-img';
    img.src = this.src;
    img.alt = this.alt || '图片';
    img.loading = 'lazy';
    img.title = this.alt ? `${this.alt}（点击编辑图片语法）` : '点击编辑图片语法';
    img.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.posFrom + 2 } });
      view.focus();
    });
    wrap.appendChild(img);
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function getActiveLineNumbers(state: EditorState, hasFocus: boolean): Set<number> {
  const active = new Set<number>();
  if (!hasFocus) return active;
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from).number;
    const endLine = state.doc.lineAt(range.to).number;
    for (let n = startLine; n <= endLine; n++) {
      active.add(n);
    }
  }
  return active;
}

function detectFrontmatterEndLine(state: EditorState): number {
  if (state.doc.lines < 2) return 0;
  const firstLine = state.doc.line(1).text;
  if (!/^---[ \t]*$/.test(firstLine)) return 0;
  const maxScan = Math.min(state.doc.lines, 80);
  for (let n = 2; n <= maxScan; n++) {
    const text = state.doc.line(n).text;
    if (/^(?:---|\.\.\.)[ \t]*$/.test(text)) {
      return n;
    }
    if (/^[a-z][\w+.-]*:\/\//i.test(text.trim())) {
      return 0;
    }
  }
  return 0;
}

interface OccupiedSpan {
  from: number;
  to: number;
}

function overlapsOccupied(occupied: OccupiedSpan[], from: number, to: number): boolean {
  for (const span of occupied) {
    if (from < span.to && to > span.from) return true;
  }
  return false;
}

function decorateInactiveInline(
  lineFrom: number,
  text: string,
  scanOffset: number,
  out: Range<Decoration>[],
  options: LivePreviewOptions,
): void {
  const sub = text.slice(scanOffset);
  if (!sub) return;
  const base = lineFrom + scanOffset;
  const occupied: OccupiedSpan[] = [];

  // 1. Inline code: `code`
  const codeRe = /(`+)([^`\n]+?)\1/g;
  let m: RegExpExecArray | null;
  while ((m = codeRe.exec(sub)) !== null) {
    const tickLen = m[1].length;
    const fullFrom = base + m.index;
    const fullTo = fullFrom + m[0].length;
    occupied.push({ from: fullFrom, to: fullTo });
    out.push(Decoration.replace({}).range(fullFrom, fullFrom + tickLen));
    out.push(Decoration.mark({ class: 'cm-lp-inline-code' }).range(fullFrom + tickLen, fullTo - tickLen));
    out.push(Decoration.replace({}).range(fullTo - tickLen, fullTo));
  }

  // 2. Inline images: ![alt](href)
  const imgRe = /!\[([^\]\n]*)\]\(([^)\n]+)\)/g;
  while ((m = imgRe.exec(sub)) !== null) {
    const fullFrom = base + m.index;
    const fullTo = fullFrom + m[0].length;
    if (overlapsOccupied(occupied, fullFrom, fullTo)) continue;
    const alt = m[1].trim();
    const rawHref = m[2].trim().replace(/\s+["'][^"']*["']$/, '');
    let resolved = '';
    if (/^(?:oneark-preview:\/\/|data:image\/)/i.test(rawHref)) {
      resolved = rawHref;
    } else if (options.resolveImageSrc) {
      resolved = options.resolveImageSrc(rawHref) ?? '';
    }
    occupied.push({ from: fullFrom, to: fullTo });
    if (resolved) {
      out.push(
        Decoration.replace({
          widget: new ImagePreviewWidget(resolved, alt, fullFrom),
        }).range(fullFrom, fullTo),
      );
    } else {
      out.push(Decoration.mark({ class: 'cm-lp-img-syntax' }).range(fullFrom, fullTo));
    }
  }

  // 3. WikiLinks: [[Target|Alias]] or [[Target]]
  const wikiRe = /\[\[([^\]\n|]+?)(?:\|([^\]\n]+?))?\]\]/g;
  while ((m = wikiRe.exec(sub)) !== null) {
    const fullFrom = base + m.index;
    const fullTo = fullFrom + m[0].length;
    if (overlapsOccupied(occupied, fullFrom, fullTo)) continue;
    occupied.push({ from: fullFrom, to: fullTo });
    const target = m[1].trim();
    const alias = (m[2] ?? m[1]).trim();
    out.push(
      Decoration.replace({
        widget: new WikiLinkWidget(target, alias, fullFrom, options.onNavigateLink),
      }).range(fullFrom, fullTo),
    );
  }

  // 4. Standard Markdown links: [label](url)
  const linkRe = /(?<!!)\[([^\]\n]+)\]\(([^)\n]+)\)/g;
  while ((m = linkRe.exec(sub)) !== null) {
    const fullFrom = base + m.index;
    const fullTo = fullFrom + m[0].length;
    if (overlapsOccupied(occupied, fullFrom, fullTo)) continue;
    occupied.push({ from: fullFrom, to: fullTo });
    const labelLen = m[1].length;
    const url = m[2].trim();
    out.push(Decoration.replace({}).range(fullFrom, fullFrom + 1));
    out.push(
      Decoration.mark({
        class: 'cm-lp-link',
        attributes: {
          'data-lp-href': url,
          title: `${url}（⌘/Ctrl+点击打开链接）`,
        },
      }).range(fullFrom + 1, fullFrom + 1 + labelLen),
    );
    out.push(Decoration.replace({}).range(fullFrom + 1 + labelLen, fullTo));
  }

  // 5. Bold: **text** or __text__
  const boldRe = /(\*\*|__)(?!\s)([^\n]+?)(?<!\s)\1/g;
  while ((m = boldRe.exec(sub)) !== null) {
    const fullFrom = base + m.index;
    const fullTo = fullFrom + m[0].length;
    if (overlapsOccupied(occupied, fullFrom, fullTo)) continue;
    occupied.push({ from: fullFrom, to: fullTo });
    out.push(Decoration.replace({}).range(fullFrom, fullFrom + 2));
    out.push(Decoration.mark({ class: 'cm-lp-bold' }).range(fullFrom + 2, fullTo - 2));
    out.push(Decoration.replace({}).range(fullTo - 2, fullTo));
  }

  // 6. Strikethrough: ~~text~~
  const strikeRe = /~~(?!\s)([^~\n]+?)(?<!\s)~~/g;
  while ((m = strikeRe.exec(sub)) !== null) {
    const fullFrom = base + m.index;
    const fullTo = fullFrom + m[0].length;
    if (overlapsOccupied(occupied, fullFrom, fullTo)) continue;
    occupied.push({ from: fullFrom, to: fullTo });
    out.push(Decoration.replace({}).range(fullFrom, fullFrom + 2));
    out.push(Decoration.mark({ class: 'cm-lp-strike' }).range(fullFrom + 2, fullTo - 2));
    out.push(Decoration.replace({}).range(fullTo - 2, fullTo));
  }

  // 7. Highlight: ==text==
  const highlightRe = /==(?!\s)([^=\n]+?)(?<!\s)==/g;
  while ((m = highlightRe.exec(sub)) !== null) {
    const fullFrom = base + m.index;
    const fullTo = fullFrom + m[0].length;
    if (overlapsOccupied(occupied, fullFrom, fullTo)) continue;
    occupied.push({ from: fullFrom, to: fullTo });
    out.push(Decoration.replace({}).range(fullFrom, fullFrom + 2));
    out.push(Decoration.mark({ class: 'cm-lp-highlight' }).range(fullFrom + 2, fullTo - 2));
    out.push(Decoration.replace({}).range(fullTo - 2, fullTo));
  }

  // 8. Italic: *text*
  const italicRe = /(?<!\*)\*(?![*\s])([^*\n]+?)(?<![*\s])\*(?!\*)/g;
  while ((m = italicRe.exec(sub)) !== null) {
    const fullFrom = base + m.index;
    const fullTo = fullFrom + m[0].length;
    if (overlapsOccupied(occupied, fullFrom, fullTo)) continue;
    occupied.push({ from: fullFrom, to: fullTo });
    out.push(Decoration.replace({}).range(fullFrom, fullFrom + 1));
    out.push(Decoration.mark({ class: 'cm-lp-italic' }).range(fullFrom + 1, fullTo - 1));
    out.push(Decoration.replace({}).range(fullTo - 1, fullTo));
  }
}

function buildLivePreviewDecorations(view: EditorView, options: LivePreviewOptions): DecorationSet {
  const { state } = view;
  const activeLines = getActiveLineNumbers(state, view.hasFocus);
  const fmEndLine = detectFrontmatterEndLine(state);
  const out: Range<Decoration>[] = [];

  // Pre-scan code fence line ranges up to the last visible line so scrolling mid-file accurately knows fence state
  let maxVisibleLine = 1;
  for (const vr of view.visibleRanges) {
    maxVisibleLine = Math.max(maxVisibleLine, state.doc.lineAt(vr.to).number);
  }

  const fenceLineKind = new Map<number, 'fence' | 'code'>();
  let activeFence: { char: string; len: number } | null = null;
  for (let ln = Math.max(1, fmEndLine + 1); ln <= maxVisibleLine; ln++) {
    const lineText = state.doc.line(ln).text;
    const fm = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lineText);
    if (fm) {
      const marker = fm[1];
      const rest = fm[2];
      const char = marker[0];
      if (!activeFence) {
        if (char === '~' || !rest.includes('`')) {
          activeFence = { char, len: marker.length };
          fenceLineKind.set(ln, 'fence');
          continue;
        }
      } else if (activeFence.char === char && marker.length >= activeFence.len && /^[ \t]*$/.test(rest)) {
        activeFence = null;
        fenceLineKind.set(ln, 'fence');
        continue;
      }
    }
    if (activeFence) {
      fenceLineKind.set(ln, 'code');
    }
  }

  const processedLines = new Set<number>();

  for (const vr of view.visibleRanges) {
    const startLine = state.doc.lineAt(vr.from).number;
    const endLine = state.doc.lineAt(vr.to).number;

    for (let ln = startLine; ln <= endLine; ln++) {
      if (processedLines.has(ln)) continue;
      processedLines.add(ln);

      const line = state.doc.line(ln);
      const isActive = activeLines.has(ln);
      const text = line.text;

      // YAML Frontmatter
      if (fmEndLine > 0 && ln <= fmEndLine) {
        out.push(
          Decoration.line({
            class:
              ln === 1
                ? 'cm-lp-frontmatter cm-lp-frontmatter-start'
                : ln === fmEndLine
                  ? 'cm-lp-frontmatter cm-lp-frontmatter-end'
                  : 'cm-lp-frontmatter',
          }).range(line.from),
        );
        continue;
      }

      // Fenced Code Blocks
      const codeKind = fenceLineKind.get(ln);
      if (codeKind === 'fence') {
        out.push(
          Decoration.line({
            class: isActive ? 'cm-lp-code-fence is-active' : 'cm-lp-code-fence',
          }).range(line.from),
        );
        continue;
      }
      if (codeKind === 'code') {
        out.push(Decoration.line({ class: 'cm-lp-code-line' }).range(line.from));
        continue;
      }

      if (!text.trim()) continue;

      // Headings: # .. ######
      const headingMatch = /^( {0,3}#{1,6})([ \t]+)(.+)$/.exec(text);
      if (headingMatch) {
        const level = Math.min(6, headingMatch[1].trim().length);
        out.push(Decoration.line({ class: `cm-lp-heading cm-lp-h${level}` }).range(line.from));
        const prefixLen = headingMatch[1].length + headingMatch[2].length;
        if (!isActive) {
          out.push(Decoration.replace({}).range(line.from, line.from + prefixLen));
          decorateInactiveInline(line.from, text, prefixLen, out, options);
        }
        continue;
      }

      // Horizontal Rule: --- / *** / ___
      if (/^ {0,3}(?:-\s*-\s*-[- ]*|\*\s*\*\s*\*[* ]*|_\s*_\s*_[_ ]*)$/.test(text)) {
        if (!isActive) {
          out.push(Decoration.line({ class: 'cm-lp-hr-line' }).range(line.from));
          out.push(
            Decoration.replace({ widget: new HorizontalRuleWidget() }).range(line.from, line.to),
          );
        }
        continue;
      }

      // Blockquote: > ...
      const quoteMatch = /^(\s*>\s?)(.*)$/.exec(text);
      if (quoteMatch) {
        out.push(Decoration.line({ class: 'cm-lp-quote' }).range(line.from));
        if (!isActive) {
          const prefixLen = quoteMatch[1].length;
          out.push(Decoration.replace({}).range(line.from, line.from + prefixLen));
          decorateInactiveInline(line.from, text, prefixLen, out, options);
        }
        continue;
      }

      // Task List Item: - [ ] / - [x] / 1. [ ]
      const taskMatch = /^(\s*(?:[-+*]|\d+[.)])\s+)(\[([ xX])\])(\s+|$)/.exec(text);
      if (taskMatch) {
        const isChecked = taskMatch[3].toLowerCase() === 'x';
        out.push(
          Decoration.line({
            class: isChecked ? 'cm-lp-task-line is-checked' : 'cm-lp-task-line',
          }).range(line.from),
        );
        if (!isActive) {
          const bulletFrom = line.from;
          const bracketFrom = line.from + taskMatch[1].length;
          const bracketTo = bracketFrom + taskMatch[2].length;
          const contentOffset = taskMatch[0].length;
          // Hide raw list marker before checkbox while preserving leading indent
          const indentLen = (/^\s*/.exec(taskMatch[1])?.[0] ?? '').length;
          out.push(
            Decoration.replace({
              widget: new CheckboxWidget(isChecked, bracketFrom, bracketTo),
            }).range(bulletFrom + indentLen, bracketTo),
          );
          decorateInactiveInline(line.from, text, contentOffset, out, options);
        }
        continue;
      }

      // Unordered List Bullet: - / * / +
      const bulletMatch = /^(\s*)([-+*])(\s+)/.exec(text);
      if (bulletMatch) {
        const indentLen = bulletMatch[1].length;
        const markerFrom = line.from + indentLen;
        const markerTo = markerFrom + bulletMatch[2].length;
        const contentOffset = bulletMatch[0].length;
        if (!isActive) {
          out.push(
            Decoration.replace({ widget: new BulletWidget() }).range(markerFrom, markerTo),
          );
          decorateInactiveInline(line.from, text, contentOffset, out, options);
        }
        continue;
      }

      // Ordered List Item: 1. ...
      const orderedMatch = /^(\s*\d+[.)]\s+)/.exec(text);
      if (orderedMatch) {
        const prefixLen = orderedMatch[1].length;
        out.push(
          Decoration.mark({ class: 'cm-lp-list-num' }).range(line.from, line.from + prefixLen),
        );
        if (!isActive) {
          decorateInactiveInline(line.from, text, prefixLen, out, options);
        }
        continue;
      }

      // Normal paragraph line
      if (!isActive) {
        decorateInactiveInline(line.from, text, 0, out, options);
      }
    }
  }

  return Decoration.set(out, true);
}

export function createLivePreviewExtension(options: LivePreviewOptions = {}) {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildLivePreviewDecorations(view, options);
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.focusChanged
        ) {
          this.decorations = buildLivePreviewDecorations(update.view, options);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  );

  const clickLinkHandler = EditorView.domEventHandlers({
    mousedown(event) {
      if (!(event.metaKey || event.ctrlKey) || !options.onNavigateLink) return false;
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-lp-href]');
      if (!target) return false;
      const href = target.getAttribute('data-lp-href')?.trim();
      if (!href) return false;
      event.preventDefault();
      const kind = /^(?:https?:|mailto:)/i.test(href) ? 'external' : 'markdown';
      options.onNavigateLink(href, kind);
      return true;
    },
  });

  return [plugin, clickLinkHandler];
}
