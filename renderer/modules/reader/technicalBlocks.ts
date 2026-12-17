import type { LocaleCode } from '../../../contracts';

export function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const kinds: Record<string, [string, string]> = {
  graph: ['流程图', 'Flowchart'], flowchart: ['流程图', 'Flowchart'],
  sequencediagram: ['时序图', 'Sequence'], 'architecture-beta': ['架构图', 'Architecture'],
  classdiagram: ['类图', 'Classes'], erdiagram: ['实体关系图', 'ER diagram'],
  statediagram: ['状态图', 'State'], 'statediagram-v2': ['状态图', 'State'],
  gantt: ['甘特图', 'Gantt'], mindmap: ['思维导图', 'Mind map'], pie: ['饼图', 'Pie'],
  timeline: ['时间线', 'Timeline'], gitgraph: ['提交历史', 'Git graph'],
};

function mermaidName(code: string, en: boolean) {
  const kind = code.replace(/^---\s*\n[\s\S]*?\n---\s*\n/, '').replace(/^\s*%%.*$/gm, '').trim().split(/\s/)[0].toLowerCase();
  if (kind.startsWith('c4')) return en ? 'C4 architecture' : 'C4 架构图';
  return Object.hasOwn(kinds, kind) ? kinds[kind][en ? 1 : 0] : 'Mermaid';
}

function highlightMermaid(code: string) {
  return code.split(/(%%[^\n]*|"[^"\n]*"|(?:--?>>?|--?x|==>|-\.->)|\b(?:flowchart|graph|TD|TB|LR|RL|BT|sequenceDiagram|architecture-beta|group|service|junction|subgraph|direction|classDef|class|style|linkStyle|participant|actor|as|autonumber|Note|over|loop|alt|opt|else|par|and|end|activate|deactivate)\b)/gi).map((token, index) => {
      if (index % 2 === 0) return escapeHtml(token);
      const type = token.startsWith('%%') ? 'comment' : token.startsWith('"') ? 'string' :
        /^[=-]/.test(token) ? 'title' : 'keyword';
      return `<span class="hljs-${type}">${escapeHtml(token)}</span>`;
    }).join('');
}

// Input is escaped source or highlight.js output. Reopen multi-line comments and strings
// on each logical line so wrapping never changes numbering or the copied text.
export function codeLines(html: string, info: string) {
  const ranges = info.match(/\{([\d,\s-]+)\}/)?.[1].split(',').slice(0, 100)
    .map(range => range.trim().split('-').map(Number)) ?? [];
  const stack: string[] = [];
  return html.split('\n').map((line, i) => {
    const start = stack.join('');
    for (const [tag] of line.matchAll(/<span\b[^>]*>|<\/span>/g)) {
      if (tag === '</span>') stack.pop();
      else stack.push(tag);
    }
    const n = i + 1;
    const emphasis = ranges.some(([a, b = a]) => n >= a && n <= b);
    return `<span class="md-code-line${emphasis ? ' is-emphasis' : ''}" data-line="${n}">${start}${line}${'</span>'.repeat(stack.length)}</span>`;
  }).join('\n');
}

export function technicalBlock(
  code: string, info: string, locale: LocaleCode,
  highlighted?: { html: string; langLabel: string; isDiagram: boolean },
) {
  const en = locale === 'en-US';
  const diagram = !highlighted;
  const ascii = highlighted?.isDiagram;
  const count = code.split('\n').length;
  const lang = escapeHtml(ascii ? (en ? 'Plain diagram' : '字符图') : highlighted?.langLabel ?? mermaidName(code, en));
  const name = escapeHtml(info.match(/(?:title|filename)=["']([^"']+)["']/i)?.[1] ?? '');
  const button = (action: string, label: string, state = '') =>
    `<button type="button" data-md-action="${action}" ${state}>${label}</button>`;
  const numbers = !ascii && (diagram || count > 1);
  const folded = !diagram && !ascii && count > 30;
  const controls = diagram
    ? button('source', en ? 'Source' : '源码', 'aria-pressed="false" disabled') +
      button('fit', en ? 'Fit' : '适宽', 'aria-pressed="false" disabled') +
      button('zoom', en ? 'Enlarge' : '放大', 'disabled')
    : ascii ? '' :
      button('numbers', en ? 'Lines' : '行号', `aria-pressed="${numbers}"`) +
      button('wrap', en ? 'Wrap' : '换行', 'aria-pressed="false"');
  const copy = button('copy', en ? 'Copy' : '复制', 'data-copy-code="1"');
  const title = `<span class="md-code-lang">${lang}</span>` +
    (name ? `<span class="md-code-filename" title="${name}">${name}</span>` : '');
  const head = `<div class="md-code-head">${title}<div class="md-code-actions">${controls}${copy}</div></div>`;
  const canvas = diagram ? `<div class="md-diagram-note" role="status">${en ? 'Rendering diagram…' : '正在绘图…'}</div>` +
    `<div class="md-mermaid-canvas" data-mermaid-src="${escapeHtml(code)}" aria-label="${lang}"></div>` : '';
  const html = highlighted?.html ?? highlightMermaid(code);
  const body = ascii ? html : codeLines(html, info);
  const pre = `<pre tabindex="0"${diagram ? ' hidden' : ''}><code class="hljs">${body}</code></pre>`;
  const more = folded ? button('fold', en ? `Show all ${count} lines` : `展开全部 ${count} 行`, 'aria-expanded="false"') : '';
  const cls = diagram ? 'md-mermaid' : 'md-code-block' + (ascii ? ' md-diagram-block' : '');
  return `<div class="${cls}${numbers ? ' numbered' : ''}${folded ? ' folded' : ''}" data-lines="${count}" style="--number-width:${Math.max(3, String(count).length)}" lang="${en ? 'en-US' : 'zh-CN'}">${head}${canvas}${pre}${more}</div>\n`;
}

export async function handleTechnicalClick(
  event: MouseEvent, open: (svg: string, label: string) => void, copyFailed: (message: string) => void,
): Promise<boolean> {
  const target = event.target as Element | null;
  const block = target?.closest<HTMLElement>('.md-code-block, .md-mermaid');
  if (!block || !target) return false;
  const btn = target.closest<HTMLButtonElement>('button[data-md-action]');
  const canvas = block.querySelector<HTMLElement>('.md-mermaid-canvas');
  const en = block.lang === 'en-US';
  const action = btn?.dataset.mdAction;
  const inFigure = target.closest('.md-mermaid-canvas');
  if (!btn && !inFigure) return true;
  event.preventDefault();

  if ((action === 'zoom' || inFigure) && canvas) {
    const svg = canvas.querySelector('svg');
    if (svg) open(new XMLSerializer().serializeToString(svg), canvas.getAttribute('aria-label') || 'Mermaid');
  } else if (btn && action === 'copy') {
    const text = canvas?.dataset.mermaidSrc ?? block.querySelector('pre code')?.textContent ?? '';
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = en ? 'Copied' : '已复制';
      setTimeout(() => { btn.textContent = en ? 'Copy' : '复制'; }, 1400);
    } catch {
      copyFailed(en ? 'Copy failed' : '复制失败');
    }
  } else if (btn && action === 'fold') {
    const folded = block.classList.toggle('folded');
    btn.setAttribute('aria-expanded', String(!folded));
    btn.textContent = folded ? (en ? `Show all ${block.dataset.lines} lines` : `展开全部 ${block.dataset.lines} 行`) : (en ? 'Collapse' : '收起');
    if (folded && block.getBoundingClientRect().top < 0) block.scrollIntoView({ block: 'start' });
  } else if (btn && action === 'source' && canvas) {
    const source = block.classList.toggle('show-source');
    canvas.hidden = source;
    block.querySelector('pre')!.hidden = !source;
    btn.setAttribute('aria-pressed', String(source));
    btn.textContent = source ? (en ? 'Diagram' : '图形') : (en ? 'Source' : '源码');
  } else if (btn && action && ['wrap', 'numbers', 'fit'].includes(action)) {
    const on = block.classList.toggle(action === 'numbers' ? 'numbered' : action);
    btn.setAttribute('aria-pressed', String(on));
    if (action === 'fit') btn.textContent = on ? (en ? 'Actual size' : '原尺寸') : (en ? 'Fit' : '适宽');
  }
  return true;
}
