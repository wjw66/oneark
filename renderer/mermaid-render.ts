import type { MermaidConfig } from 'mermaid';

let queue = Promise.resolve();
let renderSeq = 0;
const pending = new WeakMap<HTMLElement, symbol>();

function diagramConfig(palette: CSSStyleDeclaration, darkMode: boolean): MermaidConfig {
  const color = (name: string) => palette.getPropertyValue('--' + name).trim();
  const paper = color('md-diagram-surface'), text = color('ink'), muted = color('muted');
  const heading = color('md-heading'), accent = color('pine'), tint = color('pale');
  const surface = color('wash'), secondary = color('md-teal');
  const font = '"PingFang SC", -apple-system, BlinkMacSystemFont, "Microsoft YaHei", sans-serif';
  return {
    startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true,
    theme: 'base', look: 'classic', htmlLabels: false, fontFamily: font,
    themeVariables: {
      darkMode, background: paper, fontSize: '15px', fontFamily: font,
      primaryColor: tint, primaryBorderColor: accent, primaryTextColor: heading,
      secondaryColor: surface, secondaryBorderColor: secondary, secondaryTextColor: text,
      tertiaryColor: paper, tertiaryBorderColor: muted, tertiaryTextColor: text,
      lineColor: muted, textColor: text, mainBkg: tint, nodeBorder: accent,
      clusterBkg: surface, clusterBorder: muted, edgeLabelBackground: paper,
      titleColor: heading, nodeTextColor: heading,
      actorBkg: tint, actorBorder: accent, actorTextColor: heading, actorLineColor: muted,
      signalColor: muted, signalTextColor: text, sequenceNumberColor: paper,
      labelBoxBkgColor: tint, labelBoxBorderColor: muted, labelTextColor: heading,
      loopTextColor: text, activationBkgColor: color('md-diagram-data'), activationBorderColor: secondary,
      noteBkgColor: color('md-note-bg'), noteTextColor: text, noteBorderColor: color('md-gold'),
      archEdgeColor: muted, archEdgeArrowColor: muted, archGroupBorderColor: muted,
      fillType0: tint, fillType1: color('md-diagram-data'), fillType2: color('md-decision'),
      fillType3: color('md-note-bg'),
    },
    flowchart: {
      theme: 'base', look: 'classic', curve: 'linear', nodeSpacing: 36, rankSpacing: 48,
      padding: 13, minNodeWidth: 88, wrappingWidth: 210, diagramPadding: 10, useMaxWidth: false,
    },
    sequence: {
      theme: 'base', look: 'classic', useMaxWidth: false, wrap: true, wrapPadding: 12,
      actorFontFamily: font, messageFontFamily: font, noteFontFamily: font,
      actorFontSize: 15, messageFontSize: 14, noteFontSize: 14,
      actorMargin: 26, width: 106, height: 64, boxMargin: 12, messageMargin: 46,
    },
    architecture: { padding: 22, iconSize: 54, fontSize: 15, nodeSeparation: 88 },
  };
}

// Put a narrow paper-colored halo under labels crossing edges. Keep it inside the SVG
// so that the enlarged image has exactly the same contrast as the inline diagram.
function styleDiagram(svg: SVGSVGElement, palette: CSSStyleDeclaration, source: string) {
  const color = (name: string) => palette.getPropertyValue('--' + name).trim();
  const paper = color('md-diagram-surface');
  const muted = color('muted');
  svg.style.backgroundColor = paper;
  const kind = svg.getAttribute('aria-roledescription');
  const authorStyles = /^\s*(?:classDef|class\s|style\s|linkStyle|theme|themeVariables|%%\{)/im.test(source);
  const halo = (node: SVGElement) => {
    node.style.setProperty('stroke', paper, 'important');
    node.style.setProperty('stroke-width', '5px', 'important');
    node.style.strokeLinejoin = 'round';
    node.style.paintOrder = 'stroke fill';
  };
  if (kind === 'architecture') {
    svg.querySelectorAll<SVGElement>('text.architecture-service-label, .architecture-service-label text, .architecture-groups text').forEach(halo);
    if (authorStyles) return;
    svg.querySelectorAll<SVGRectElement>('rect.node-bkg').forEach(group => {
      group.setAttribute('rx', '12');
      group.style.setProperty('fill', color('wash'), 'important');
    });
    const serviceIcons = new Map(Array.from(source.matchAll(/^\s*service\s+([\w-]+)\s*\(([\w-]+)\)/gmi),
      ([, id, icon]) => [id, icon.toLowerCase()]));
    // Only tint Mermaid's built-in blue icon tiles, never custom artwork.
    for (const [id, icon] of serviceIcons) {
      const tile = svg.querySelector<SVGRectElement>(`#${CSS.escape(svg.id + '-service-' + id)} rect[width="80"][height="80"]`);
      if (!tile || !['rgb(8, 126, 191)', '#087ebf'].includes(tile.style.fill)) continue;
      const token = ['database', 'disk'].includes(icon) ? 'md-diagram-data-icon'
        : ['internet', 'cloud'].includes(icon) ? 'md-diagram-edge-icon' : 'md-icon';
      tile.style.fill = color(token);
      tile.setAttribute('rx', '12');
    }
  } else if (kind === 'sequence') {
    svg.querySelectorAll<SVGElement>('.messageText, .loopText, .sectionTitle, text.actor-man').forEach(halo);
    svg.querySelectorAll<SVGElement>('.actor-line').forEach(node => {
      node.style.strokeDasharray = '4 4';
      node.style.opacity = '0.68';
    });
  } else if (kind?.startsWith('flowchart')) {
    // Respect diagrams with their own visual vocabulary.
    if (authorStyles) return;
    const incoming = new Set<string>();
    const outgoing = new Set<string>();
    for (const edge of svg.querySelectorAll('.flowchart-link[data-id]')) {
      // Ignore ambiguous or user-defined edge IDs.
      const pair = edge.getAttribute('data-id')?.match(/^L_([^_]+)_([^_]+)_\d+$/);
      if (pair) {
        outgoing.add(pair[1]);
        incoming.add(pair[2]);
      }
    }
    for (const node of svg.querySelectorAll<SVGGElement>('.node.default')) {
      const shape = node.firstElementChild as SVGElement | null;
      if (!shape?.matches('rect, polygon, circle, ellipse, path') || shape.style.fill || shape.style.stroke) continue;
      const key = node.id.match(/(?:^|-)flowchart-(.+)-\d+$/)?.[1];
      if (shape.tagName === 'polygon') {
        shape.style.fill = color('md-decision');
        shape.style.stroke = color('md-purple');
      } else if (key && incoming.has(key) && outgoing.has(key)) {
        shape.style.fill = color('paper');
        shape.style.stroke = muted;
      } else if (key && incoming.has(key)) {
        shape.style.fill = color('md-diagram-data');
        shape.style.stroke = color('md-teal');
      }
    }
    svg.querySelectorAll<SVGElement>('.node rect, .cluster rect').forEach(node => {
      if (!Number(node.getAttribute('rx'))) node.setAttribute('rx', '7');
    });
  }
}

const observedMermaidEls = new Set<HTMLElement>();

// One observer follows the actual content width, including split view and font adjustments.
const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
  // Fitting a diagram changes its height. Apply layout updates after the observer's delivery.
  requestAnimationFrame(() => {
    for (const { target, contentRect } of entries) {
      if (!target.isConnected) {
        sizes?.unobserve(target);
        observedMermaidEls.delete(target as HTMLElement);
        continue;
      }
      if (!contentRect.width) continue;
      const width = target.querySelector('svg')?.viewBox.baseVal.width;
      if (!width) continue;
      // Small overflows fit automatically. Preserve the original font size on extra-wide charts.
      const overflow = width * .84 > contentRect.width;
      target.classList.toggle('near-fit', !overflow);
      target.closest('.md-mermaid')?.classList.toggle('can-fit', overflow);
      const tabIndex = overflow ? '0' : '-1';
      if (target.getAttribute('tabindex') !== tabIndex) target.setAttribute('tabindex', tabIndex);
    }
  });
});

export function errorLine(error: unknown, source: string) {
  const issue = error as { hash?: { loc?: { first_line?: number } }; message?: string };
  const line = issue?.hash?.loc?.first_line ?? Number(issue?.message?.match(/\bline\s+(\d+)/i)?.[1]);
  return line > 0 ? Math.min(line, source.split('\n').length) : 0;
}

function fallback(el: HTMLElement, error: unknown, unavailable = false) {
  const block = el.closest<HTMLElement>('.md-mermaid')!;
  const note = block.querySelector<HTMLElement>('.md-diagram-note')!;
  const line = errorLine(error, el.dataset.mermaidSrc ?? '');
  const en = block.lang === 'en-US';
  el.hidden = true;
  note.hidden = false;
  block.classList.add('failed');
  block.querySelector('pre')!.hidden = false;
  const reason = unavailable ? (en ? 'Diagram engine unavailable' : '图表组件暂不可用')
    : line ? (en ? `Check Mermaid syntax near line ${line}` : `请检查 Mermaid 第 ${line} 行附近的语法`)
    : (en ? 'Unable to render this diagram' : '图表未能渲染，已保留源码');
  note.textContent = reason;
  if (line) block.querySelector(`[data-line="${line}"]`)?.classList.add('is-error');
  if (error instanceof Error && !unavailable) {
    const detail = document.createElement('details');
    const label = document.createElement('summary');
    label.textContent = en ? 'Details' : '错误详情';
    detail.append(label, document.createTextNode(error.message.slice(0, 650)));
    note.append(detail);
  }
}

export function renderMermaidInContainer(container: HTMLElement | null): Promise<void> {
  if (sizes && observedMermaidEls.size > 0) {
    for (const prev of observedMermaidEls) {
      if (!prev.isConnected) {
        sizes.unobserve(prev);
        observedMermaidEls.delete(prev);
      }
    }
  }
  const targets = container ? [...container.querySelectorAll<HTMLElement>('.md-mermaid-canvas[data-mermaid-src]')] : [];
  if (!targets.length) return Promise.resolve();
  const batch = Symbol();
  for (const el of targets) pending.set(el, batch);
  const live = (el: HTMLElement) => el.isConnected && pending.get(el) === batch;
  // Mermaid has a process-wide theme. Serialize initialization and rendering, skipping obsolete work.
  queue = queue.then(async () => {
    const { default: mermaid } = await import('mermaid');
    const first = targets.find(live);
    if (!first) return;
    const tone = first.closest<HTMLElement>('[data-reading-tone]')?.dataset.readingTone ?? 'pine';
    const computed = getComputedStyle(first);
    const isDark = tone === 'ink' || computed.colorScheme === 'dark';
    mermaid.initialize(diagramConfig(computed, isDark));
    for (const el of targets) {
      if (!live(el) || el.dataset.mermaidDone === tone) continue;
      const block = el.closest<HTMLElement>('.md-mermaid')!;
      const id = `oneark_mmd_${++renderSeq}`;
      try {
        const source = el.dataset.mermaidSrc ?? '';
        if (source.length > 50000) throw new Error(block.lang === 'en-US' ? 'Source exceeds 50,000 characters.' : '源码超过 50,000 字符。');
        const result = await mermaid.render(id, source);
        if (!live(el)) continue;
        el.innerHTML = result.svg;
        const svg = el.querySelector('svg');
        if (!svg) throw new Error('No SVG');
        const width = svg.viewBox.baseVal.width || parseFloat(svg.getAttribute('width') || '');
        if (width > 0) {
          svg.style.maxWidth = 'none';
          svg.style.width = Math.ceil(width) + 'px';
          svg.style.height = 'auto';
        }
        styleDiagram(svg, getComputedStyle(el), source);
        sizes?.observe(el);
        observedMermaidEls.add(el);
        el.dataset.mermaidDone = tone;
        el.classList.add('rendered');
        block.classList.remove('failed');
        block.querySelector<HTMLElement>('.md-diagram-note')!.hidden = true;
        block.querySelector('.is-error')?.classList.remove('is-error');
        block.querySelectorAll<HTMLButtonElement>('button:disabled').forEach(button => { button.disabled = false; });
        const sourceVisible = block.classList.contains('show-source') || (!block.hasAttribute('data-initialized') && !!block.querySelector('pre mark.reader-hit'));
        block.setAttribute('data-initialized', '');
        block.classList.toggle('show-source', sourceVisible);
        el.hidden = sourceVisible;
        block.querySelector('pre')!.hidden = !sourceVisible;
        const toggle = block.querySelector<HTMLButtonElement>('[data-md-action="source"]')!;
        toggle.setAttribute('aria-pressed', String(sourceVisible));
        if (sourceVisible) toggle.textContent = block.lang === 'en-US' ? 'Diagram' : '图形';
      } catch (error) {
        document.getElementById('d' + id)?.remove();
        if (live(el)) fallback(el, error);
      }
    }
  }).catch(error => {
    for (const el of targets.filter(live)) fallback(el, error, true);
  });
  return queue;
}
