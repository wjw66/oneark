import crypto from 'node:crypto';
import path from 'node:path';
import type {
  MemoryBlock,
  MemoryBlockKind,
  MemoryDecisionFields,
  MemoryDocSummary,
  MemoryKeyValue,
  MemoryLayerCode,
  MemoryPortraitFacet,
  MemoryPortraitSummary,
  PersonalMemorySnapshot,
  WorkbenchDoc,
  WorkspaceMode,
} from '../types';
export { updateMemoryBlockOnDisk, replaceMarkdownBlockLines } from '../modules/memory/writer';

export interface MemorySourceDoc {
  doc: WorkbenchDoc;
  content: string;
  sourceHash?: string;
  mtimeMs: number;
}

const PROFILE_FILE_RE = /(用户画像|个人画像|profile)/i;
const SEMANTIC_FILE_RE = /(语义记忆|semantic)/i;
const EPISODIC_FILE_RE = /(情景记忆|episodic)/i;

const META_HEADING_RE = /^(依据|演进约定|更新约定|维护约定|来源|evidence|evolution|conventions?|changelog)/i;
const IDENTITY_HEADING_RE = /(身份|职业|基本|概况|关于我|identity|role|background|about)/i;
const AI_STYLE_HEADING_RE = /(协作|输出风格|互动|偏好|原则|纪律|雷区|style|collaboration|preferences?|ai)/i;
const COGNITION_HEADING_RE =
  /(对.*认知|核心认知|方法论|判断|观点|cognition|beliefs?|mental\s*models?|views?)/i;
const TASKS_HEADING_RE = /(进行中|当前任务|近期任务|active\s*tasks?|in\s*progress)/i;
const DECISION_HEADING_RE = /(决策|取舍|decisions?|choices?)/i;
const FEEDBACK_HEADING_RE = /(反馈|复盘|纠偏|feedback|retrospective)/i;
const PENDING_RE = /(待沉淀|待补充|待复盘|待观察|暂无|留空|tbd|pending|todo)/i;

function extractFrontmatterLayer(content: string): MemoryLayerCode | null {
  const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return null;
  const layerMatch = fm[1].match(/^\s*(?:memoryLayer|memory_layer|layer)\s*:\s*["']?([a-zA-Z_-]+)["']?/im);
  if (!layerMatch) return null;
  const val = layerMatch[1].toLowerCase();
  if (val === 'profile' || val === 'l1') return 'profile';
  if (val === 'semantic' || val === 'l2') return 'semantic';
  if (val === 'episodic' || val === 'l3') return 'episodic';
  return null;
}

export function classifyMemoryLayer(doc: WorkbenchDoc, content: string): MemoryLayerCode {
  if (doc.fileTypeCode !== 'md' && doc.fileTypeCode !== 'note') {
    return 'extra';
  }
  const fmLayer = extractFrontmatterLayer(content);
  if (fmLayer) return fmLayer;

  const leaf = path.basename(doc.relPath, path.extname(doc.relPath));
  const head = `${leaf} ${doc.title} ${content.slice(0, 180)}`;
  if (PROFILE_FILE_RE.test(head)) return 'profile';
  if (SEMANTIC_FILE_RE.test(head)) return 'semantic';
  if (EPISODIC_FILE_RE.test(head)) return 'episodic';
  return 'extra';
}

function cleanHeadingTitle(rawHeading: string): string {
  return rawHeading
    .replace(/^#{1,6}\s+/, '')
    .replace(/\s+#+\s*$/, '')
    .replace(/\*\*/g, '')
    .trim();
}

function stripMdInline(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (_m, target, alias) => alias || target)
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .trim();
}

function parseBodyStructure(rawBody: string): {
  keyValues: MemoryKeyValue[];
  bullets: string[];
  paragraphs: string[];
} {
  const keyValues: MemoryKeyValue[] = [];
  const bullets: string[] = [];
  const paragraphs: string[] = [];

  const lines = rawBody.split(/\r?\n/);
  let inCode = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCode = !inCode;
      continue;
    }
    if (inCode || !trimmed || trimmed === '---' || trimmed === '***') continue;

    // Bullet item: `- **Key**：Value` or `- Key：Value` or plain `- text`
    const bulletMatch = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(trimmed);
    if (bulletMatch) {
      const item = bulletMatch[1].trim();
      const boldKv = /^\*\*([^*]{1,28})\*\*\s*[：:]\s*(.+)$/.exec(item);
      if (boldKv) {
        keyValues.push({
          label: boldKv[1].trim(),
          value: stripMdInline(boldKv[2]),
        });
        continue;
      }
      const plainKv = /^([^\s：:]{2,16})\s*[：:]\s*(.+)$/.exec(item);
      if (plainKv && !/^https?$/i.test(plainKv[1])) {
        keyValues.push({
          label: stripMdInline(plainKv[1]),
          value: stripMdInline(plainKv[2]),
        });
        continue;
      }
      const cleanBullet = stripMdInline(item);
      if (cleanBullet) bullets.push(cleanBullet);
      continue;
    }

    // Standalone bold KV line (not bulleted)
    const lineKv = /^\*\*([^*]{1,28})\*\*\s*[：:]\s*(.+)$/.exec(trimmed);
    if (lineKv) {
      keyValues.push({
        label: lineKv[1].trim(),
        value: stripMdInline(lineKv[2]),
      });
      continue;
    }

    // Quote or paragraph
    const cleanPara = stripMdInline(trimmed.replace(/^>\s*/, ''));
    if (cleanPara && !cleanPara.startsWith('|')) {
      paragraphs.push(cleanPara);
    }
  }

  return { keyValues, bullets, paragraphs };
}

function parseDecisionFields(
  keyValues: MemoryKeyValue[],
  bullets: string[],
  paragraphs: string[],
): MemoryDecisionFields {
  const fields: MemoryDecisionFields = {};
  for (const kv of keyValues) {
    const k = kv.label.toLowerCase();
    if (!fields.choice && /(选了什么|决定|选择|结论|方案|choice|decision|selected)/i.test(k)) {
      fields.choice = kv.value;
    } else if (!fields.reason && /(为什么|理由|原因|依据|背景|why|reason|rationale|context)/i.test(k)) {
      fields.reason = kv.value;
    } else if (!fields.abandoned && /(放弃|排除|备选|abandoned|rejected|alternatives?)/i.test(k)) {
      fields.abandoned = kv.value;
    } else if (!fields.outcome && /(结果|复盘|后续|验证|效果|outcome|result|review|retro)/i.test(k)) {
      fields.outcome = kv.value;
    } else if (!fields.status && /(状态|status)/i.test(k)) {
      fields.status = kv.value;
    }
  }
  if (!fields.choice && bullets.length) {
    fields.choice = bullets[0];
  } else if (!fields.choice && paragraphs.length) {
    fields.choice = paragraphs[0];
  }
  return fields;
}

function extractDecisionDate(title: string): { date: string; cleanTitle: string } {
  const match = /^(20\d{2}[-./]\d{1,2}[-./]\d{1,2})\s*[·•—–\-|：:]\s*(.+)$/.exec(title.trim());
  if (match) {
    const normalized = match[1].replace(/[./]/g, '-');
    const parts = normalized.split('-');
    const iso = `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
    return { date: iso, cleanTitle: match[2].trim() };
  }
  const inlineDate = /(20\d{2}-\d{2}-\d{2})/.exec(title);
  return { date: inlineDate ? inlineDate[1] : '', cleanTitle: title.trim() };
}

interface RawSection {
  level: 2 | 3;
  headingLine: string;
  title: string;
  startLine: number;
  endLine: number;
  rawBody: string;
  parentH2Title: string;
}

function splitMarkdownSections(content: string): {
  h2Sections: RawSection[];
  h3ByParentStart: Map<number, RawSection[]>;
} {
  const lines = content.split(/\r?\n/);
  let inCode = false;
  let inFrontmatter = false;
  const headings: Array<{ level: 2 | 3; lineIdx: number; lineText: string; title: string }> = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trim() === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line.trim() === '---') inFrontmatter = false;
      continue;
    }
    if (line.trim().startsWith('```')) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;

    const m = /^(#{2,3})\s+(.+)$/.exec(line);
    if (m) {
      headings.push({
        level: m[1].length as 2 | 3,
        lineIdx: i,
        lineText: line,
        title: cleanHeadingTitle(line),
      });
    }
  }

  const h2Sections: RawSection[] = [];
  const h3ByParentStart = new Map<number, RawSection[]>();

  const h2Headings = headings.filter((h) => h.level === 2);
  for (let idx = 0; idx < h2Headings.length; idx++) {
    const h2 = h2Headings[idx];
    const nextH2Line = idx + 1 < h2Headings.length ? h2Headings[idx + 1].lineIdx : lines.length;
    let endLine = nextH2Line;
    while (endLine > h2.lineIdx + 1 && lines[endLine - 1].trim() === '') {
      endLine -= 1;
    }

    h2Sections.push({
      level: 2,
      headingLine: h2.lineText,
      title: h2.title,
      startLine: h2.lineIdx,
      endLine,
      rawBody: lines
        .slice(h2.lineIdx + 1, endLine)
        .join('\n')
        .trim(),
      parentH2Title: '',
    });

    const childH3s = headings.filter(
      (h) => h.level === 3 && h.lineIdx > h2.lineIdx && h.lineIdx < nextH2Line,
    );
    if (childH3s.length) {
      const list: RawSection[] = [];
      for (let cIdx = 0; cIdx < childH3s.length; cIdx++) {
        const h3 = childH3s[cIdx];
        const nextLine = cIdx + 1 < childH3s.length ? childH3s[cIdx + 1].lineIdx : nextH2Line;
        let cEnd = nextLine;
        while (cEnd > h3.lineIdx + 1 && lines[cEnd - 1].trim() === '') {
          cEnd -= 1;
        }
        list.push({
          level: 3,
          headingLine: h3.lineText,
          title: h3.title,
          startLine: h3.lineIdx,
          endLine: cEnd,
          rawBody: lines
            .slice(h3.lineIdx + 1, cEnd)
            .join('\n')
            .trim(),
          parentH2Title: h2.title,
        });
      }
      h3ByParentStart.set(h2.lineIdx, list);
    }
  }

  return { h2Sections, h3ByParentStart };
}

function makeBlockId(docId: string, startLine: number, title: string): string {
  const hash = crypto.createHash('sha1').update(`${docId}:${startLine}:${title}`).digest('hex').slice(0, 10);
  return `mem_${hash}`;
}

function formatUpdatedLabel(mtimeMs: number): string {
  if (!mtimeMs) return '';
  const d = new Date(mtimeMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toMemoryBlock(params: {
  src: MemorySourceDoc;
  layer: MemoryLayerCode;
  kind: MemoryBlockKind;
  section: RawSection;
  overrideTitle?: string;
  decisionDate?: string;
}): MemoryBlock {
  const { src, layer, kind, section } = params;
  const { keyValues, bullets, paragraphs } = parseBodyStructure(section.rawBody);
  const isMetaSection = META_HEADING_RE.test(section.title);
  const hasRealText =
    section.rawBody.replace(/[-*#>\s`]/g, '').length > 0 &&
    !(
      section.rawBody.length < 48 &&
      PENDING_RE.test(section.rawBody) &&
      keyValues.length === 0 &&
      bullets.length <= 1
    );
  const isPending = !hasRealText || (PENDING_RE.test(section.rawBody) && section.rawBody.length < 36);
  const decisionFields =
    kind === 'decision' ? parseDecisionFields(keyValues, bullets, paragraphs) : undefined;

  return {
    sourceHash: (src.sourceHash ??= crypto.createHash('sha256').update(src.content).digest('hex')),
    blockId: makeBlockId(src.doc.assetId, section.startLine, section.title),
    docId: src.doc.assetId,
    relPath: src.doc.relPath,
    docTitle: src.doc.title,
    layer,
    kind,
    headingLevel: section.level,
    headingLine: section.headingLine,
    title: params.overrideTitle ?? section.title,
    rawBody: section.rawBody,
    startLine: section.startLine,
    endLine: section.endLine,
    mtimeMs: src.mtimeMs,
    keyValues,
    bullets,
    paragraphs,
    decisionDate: params.decisionDate,
    decisionFields,
    isPending,
    isMetaSection,
  };
}

function extractHeroPills(profileBlocks: MemoryBlock[]): {
  identityTags: string[];
  aiStylePills: string[];
} {
  const identityTags: string[] = [];
  const aiStylePills: string[] = [];

  for (const b of profileBlocks) {
    if (b.isMetaSection) continue;
    if (b.kind === 'identity') {
      for (const kv of b.keyValues) {
        const text = kv.value.length <= 28 ? kv.value : `${kv.label}：${kv.value.slice(0, 22)}…`;
        if (text && !identityTags.includes(text)) identityTags.push(text);
        if (identityTags.length >= 4) break;
      }
      if (!identityTags.length) {
        for (const item of b.bullets) {
          const short = item.length <= 26 ? item : `${item.slice(0, 24)}…`;
          if (short && !identityTags.includes(short)) identityTags.push(short);
          if (identityTags.length >= 4) break;
        }
      }
    } else if (b.kind === 'ai_style') {
      for (const kv of b.keyValues) {
        const firstClause = kv.value.split(/[。；;\n]/)[0]?.trim() ?? '';
        const text =
          firstClause && firstClause.length <= 24
            ? firstClause
            : firstClause
              ? `${firstClause.slice(0, 20)}…`
              : kv.label.slice(0, 18);
        if (text && !aiStylePills.includes(text)) aiStylePills.push(text);
        if (aiStylePills.length >= 4) break;
      }
      if (aiStylePills.length < 3) {
        for (const item of b.bullets) {
          const short = item.split(/[，。；,;]/)[0]?.trim() ?? '';
          if (short && short.length <= 22 && !aiStylePills.includes(short)) {
            aiStylePills.push(short);
          }
          if (aiStylePills.length >= 4) break;
        }
      }
    }
  }

  return { identityTags, aiStylePills };
}

function stripEndPunct(raw: string): string {
  return raw.replace(/[。；;，,、!！?？\s]+$/g, '').trim();
}

function trimSentence(raw: string, maxLen: number): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  const firstSent = clean.split(/[。！？；;\n]/)[0]?.trim() ?? '';
  if (firstSent && firstSent.length <= maxLen && firstSent.length >= 10) {
    return firstSent;
  }
  return `${clean.slice(0, maxLen - 1)}…`;
}

function splitTagItems(raw: string): string[] {
  return raw
    .split(/[、/／,，|｜]+/)
    .map((s) => stripEndPunct(s.replace(/[（(][^）)]*[）)]/g, '')))
    .filter((s) => s.length >= 2 && s.length <= 16);
}

function looksOverlapping(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[\s，,。；;：:/\-+]+/g, '');
  const na = norm(a);
  const nb = norm(b);
  if (!na || !nb) return false;
  if (na.includes(nb) || nb.includes(na)) return true;
  // Share significant 6-char core token (e.g. "java/python" or "后端与ai")
  const tokens = na.match(/[a-z0-9]{4,}|[\u4e00-\u9fff]{4,}/g) ?? [];
  const hits = tokens.filter((t) => nb.includes(t));
  return hits.length >= 2;
}

function buildPortraitSummary(params: {
  profileBlocks: MemoryBlock[];
  semanticBlocks: MemoryBlock[];
  episodicTaskBlocks: MemoryBlock[];
}): MemoryPortraitSummary {
  const { profileBlocks, semanticBlocks, episodicTaskBlocks } = params;
  const identityBlock =
    profileBlocks.find((b) => !b.isMetaSection && b.kind === 'identity') ??
    profileBlocks.find((b) => !b.isMetaSection) ??
    null;
  const styleBlock = profileBlocks.find((b) => !b.isMetaSection && b.kind === 'ai_style') ?? null;

  const kvs = identityBlock?.keyValues ?? [];
  const findKv = (re: RegExp) => kvs.find((kv) => re.test(kv.label));

  const nameKv = findKv(/(^称呼$|^姓名$|^名字$|name)/i);
  const coreIdentityKv = findKv(/(核心身份|核心角色|positioning)/i);
  const industryKv = findKv(/(行业与职业|职业|岗位|role)/i);
  const roleKv = coreIdentityKv ?? industryKv ?? findKv(/(身份|角色|方向|identity)/i);
  const metaKv = findKv(/(所在城市|城市|现居|称呼|学历|location|city)/i);
  const skillKv = findKv(/(能力标签|擅长|专长|技能|skills?|strengths?)/i);
  const domainKv = findKv(/(长期复利|长期领域|关注领域|领域|domains?|areas?)/i);
  const goalKv = findKv(/(长期目标|愿景|目标|goal)/i);

  // Extract optional display name strictly from user's own profile doc (never hardcoded)
  let profileName = '';
  if (nameKv) {
    const firstPart = stripEndPunct(nameKv.value.split(/[；;，,/]/)[0] ?? '');
    if (firstPart && firstPart.length <= 20 && !/\d{4}/.test(firstPart)) {
      profileName = firstPart;
    }
  }

  const headline = roleKv
    ? stripEndPunct(trimSentence(roleKv.value.split(/[；;。]/)[0] ?? roleKv.value, 36))
    : identityBlock?.bullets[0]
      ? stripEndPunct(trimSentence(identityBlock.bullets[0], 36))
      : '';

  // Extract concise location/meta (strip personal name prefix like "XXX；" if present)
  let metaLine = '';
  if (metaKv) {
    const parts = metaKv.value
      .split(/[；;，,]/)
      .map((s) => stripEndPunct(s))
      .filter(Boolean);
    const cityPart = parts.find((p) =>
      /(定居|杭州|上海|北京|深圳|广州|成都|苏州|南京|武汉|西安|city|based)/i.test(p),
    );
    metaLine = stripEndPunct(trimSentence(cityPart ?? parts[parts.length - 1] ?? metaKv.value, 28));
  }

  // Extract concise 1-2 line bio that does NOT repeat headline
  const bgBlock = semanticBlocks.find((b) => !b.isMetaSection && /(工作背景|背景|background)/i.test(b.title));
  const bioCandidates = [
    goalKv?.value,
    roleKv !== industryKv ? industryKv?.value : undefined,
    bgBlock?.bullets[0],
    bgBlock?.paragraphs[0],
    roleKv !== coreIdentityKv ? coreIdentityKv?.value : undefined,
  ].filter((c): c is string => Boolean(c && c.trim()));
  const distinctBio = bioCandidates.find((c) => !looksOverlapping(c, headline)) ?? bioCandidates[0] ?? '';
  const bio = trimSentence(distinctBio, 68);

  // Extract 3-5 clean short tags (domain + skill tags, deduplicated, no trailing punctuation)
  const tagPool: string[] = [];
  for (const src of [domainKv?.value, skillKv?.value]) {
    if (!src) continue;
    for (const item of splitTagItems(src)) {
      if (!tagPool.includes(item)) tagPool.push(item);
      if (tagPool.length >= 5) break;
    }
    if (tagPool.length >= 5) break;
  }

  // Extract concise "我正在关注" (from L2 当前关注 or L3 进行中任务)
  const focusBlock =
    semanticBlocks.find((b) => !b.isMetaSection && /(当前关注|近期关注|focus)/i.test(b.title)) ??
    episodicTaskBlocks[0] ??
    null;
  let focusNow = '';
  if (focusBlock) {
    const firstKv = focusBlock.keyValues[0];
    const firstText =
      (firstKv ? `${firstKv.label}：${firstKv.value}` : '') ||
      focusBlock.bullets[0] ||
      focusBlock.paragraphs[0] ||
      '';
    focusNow = trimSentence(firstText, 88);
  }

  // Build 4 crisp, non-redundant 2x2 quadrants (complementary to left card headline)
  const quadrants: MemoryPortraitFacet[] = [];
  const usedLabels = new Set<string>();
  const pushQuad = (label: string, rawVal: string | undefined, blockId?: string) => {
    if (!rawVal || quadrants.length >= 4) return;
    const val = stripEndPunct(trimSentence(rawVal, 48));
    if (!val || usedLabels.has(label)) return;
    usedLabels.add(label);
    quadrants.push({ label, value: val, blockId });
  };

  const secondaryRoleKv = roleKv === coreIdentityKv ? industryKv : coreIdentityKv;
  if (secondaryRoleKv) {
    pushQuad(secondaryRoleKv.label, secondaryRoleKv.value, identityBlock?.blockId);
  }
  pushQuad(
    skillKv?.label.replace(/[（(][^）)]*[）)]/g, '').trim() || '擅长能力',
    skillKv?.value,
    identityBlock?.blockId,
  );
  pushQuad(domainKv?.label || '长期领域', domainKv?.value, identityBlock?.blockId);

  // 4th quadrant: prefer AI collaboration output preference for balanced 360° snapshot
  const styleKv = styleBlock?.keyValues[0];
  if (styleKv) {
    pushQuad(styleKv.label, styleKv.value, styleBlock?.blockId);
  }

  // Fill remaining quadrants from remaining non-meta L1/L2 KVs cleanly
  for (const kv of kvs) {
    if (quadrants.length >= 4) break;
    if (kv === roleKv || /(称呼|家庭|配偶)/i.test(kv.label)) continue;
    pushQuad(kv.label, kv.value, identityBlock?.blockId);
  }
  for (const sb of semanticBlocks) {
    if (quadrants.length >= 4) break;
    if (sb.isMetaSection || sb.isPending) continue;
    const preview = sb.keyValues[0]?.value || sb.bullets[0] || sb.paragraphs[0];
    pushQuad(sb.title.replace(/^\d+\.\s*/, ''), preview, sb.blockId);
  }

  return {
    profileName,
    headline,
    metaLine,
    bio,
    focusNow,
    focusBlockId: focusBlock?.blockId ?? '',
    tags: tagPool,
    quadrants,
    editProfileBlockId: identityBlock?.blockId ?? '',
  };
}

export function parsePersonalMemory(params: {
  mode: WorkspaceMode;
  hasPersonalDir: boolean;
  sources: MemorySourceDoc[];
}): PersonalMemorySnapshot {
  const { mode, hasPersonalDir, sources } = params;

  let profileSource: MemorySourceDoc | null = null;
  let semanticSource: MemorySourceDoc | null = null;
  let episodicSource: MemorySourceDoc | null = null;
  const extraSources: MemorySourceDoc[] = [];

  for (const src of sources) {
    const layer = classifyMemoryLayer(src.doc, src.content);
    if (layer === 'profile' && !profileSource) profileSource = src;
    else if (layer === 'semantic' && !semanticSource) semanticSource = src;
    else if (layer === 'episodic' && !episodicSource) episodicSource = src;
    else extraSources.push(src);
  }

  const profileBlocks: MemoryBlock[] = [];
  const semanticBlocks: MemoryBlock[] = [];
  const cognitionDomains: MemoryBlock[] = [];
  const episodicTaskBlocks: MemoryBlock[] = [];
  const decisions: MemoryBlock[] = [];
  const feedbackBlocks: MemoryBlock[] = [];

  // Layer 1: Profile
  if (profileSource) {
    const { h2Sections } = splitMarkdownSections(profileSource.content);
    for (const sec of h2Sections) {
      let kind: MemoryBlockKind = 'generic';
      if (IDENTITY_HEADING_RE.test(sec.title)) kind = 'identity';
      else if (AI_STYLE_HEADING_RE.test(sec.title)) kind = 'ai_style';
      profileBlocks.push(toMemoryBlock({ src: profileSource, layer: 'profile', kind, section: sec }));
    }
  }

  // Layer 2: Semantic Memory
  if (semanticSource) {
    const { h2Sections, h3ByParentStart } = splitMarkdownSections(semanticSource.content);
    for (const sec of h2Sections) {
      const isCognition = COGNITION_HEADING_RE.test(sec.title);
      const children = h3ByParentStart.get(sec.startLine) ?? [];
      if (isCognition && children.length > 0) {
        for (const child of children) {
          cognitionDomains.push(
            toMemoryBlock({
              src: semanticSource,
              layer: 'semantic',
              kind: 'cognition_domain',
              section: child,
            }),
          );
        }
      } else {
        semanticBlocks.push(
          toMemoryBlock({
            src: semanticSource,
            layer: 'semantic',
            kind: isCognition ? 'cognition_domain' : 'semantic_section',
            section: sec,
          }),
        );
      }
    }
  }

  // Layer 3: Episodic Memory
  if (episodicSource) {
    const { h2Sections, h3ByParentStart } = splitMarkdownSections(episodicSource.content);
    for (const sec of h2Sections) {
      const children = h3ByParentStart.get(sec.startLine) ?? [];
      if (DECISION_HEADING_RE.test(sec.title) && children.length > 0) {
        for (const child of children) {
          const { date, cleanTitle } = extractDecisionDate(child.title);
          decisions.push(
            toMemoryBlock({
              src: episodicSource,
              layer: 'episodic',
              kind: 'decision',
              section: child,
              overrideTitle: cleanTitle,
              decisionDate: date,
            }),
          );
        }
      } else if (TASKS_HEADING_RE.test(sec.title)) {
        episodicTaskBlocks.push(
          toMemoryBlock({ src: episodicSource, layer: 'episodic', kind: 'active_tasks', section: sec }),
        );
      } else if (FEEDBACK_HEADING_RE.test(sec.title)) {
        feedbackBlocks.push(
          toMemoryBlock({ src: episodicSource, layer: 'episodic', kind: 'feedback', section: sec }),
        );
      } else if (!META_HEADING_RE.test(sec.title)) {
        feedbackBlocks.push(
          toMemoryBlock({ src: episodicSource, layer: 'episodic', kind: 'generic', section: sec }),
        );
      }
    }
    decisions.sort((a, b) => (b.decisionDate || '').localeCompare(a.decisionDate || ''));
  }

  const toSummary = (src: MemorySourceDoc, layer: MemoryLayerCode, blockCount: number): MemoryDocSummary => ({
    docId: src.doc.assetId,
    relPath: src.doc.relPath,
    title: src.doc.title,
    layer,
    fileTypeCode: src.doc.fileTypeCode,
    mtimeMs: src.mtimeMs,
    updatedAtLabel: formatUpdatedLabel(src.mtimeMs),
    blockCount,
  });

  const profileDoc = profileSource ? toSummary(profileSource, 'profile', profileBlocks.length) : null;
  const semanticDoc = semanticSource
    ? toSummary(semanticSource, 'semantic', semanticBlocks.length + cognitionDomains.length)
    : null;
  const episodicDoc = episodicSource
    ? toSummary(
        episodicSource,
        'episodic',
        episodicTaskBlocks.length + decisions.length + feedbackBlocks.length,
      )
    : null;
  const extraDocs = extraSources.map((s) => toSummary(s, 'extra', 0));
  const allDocs = [profileDoc, semanticDoc, episodicDoc, ...extraDocs].filter((d): d is MemoryDocSummary =>
    Boolean(d),
  );

  const latestUpdatedMs = allDocs.reduce((max, d) => Math.max(max, d.mtimeMs), 0);
  const { identityTags, aiStylePills } = extractHeroPills(profileBlocks);
  const portrait = buildPortraitSummary({
    profileBlocks,
    semanticBlocks,
    episodicTaskBlocks,
  });
  const totalBlocks =
    profileBlocks.filter((b) => !b.isMetaSection).length +
    semanticBlocks.filter((b) => !b.isMetaSection).length +
    cognitionDomains.length +
    episodicTaskBlocks.length +
    decisions.length +
    feedbackBlocks.length;

  return {
    mode,
    hasPersonalDir,
    totalDocs: allDocs.length,
    totalBlocks,
    latestUpdatedMs,
    identityTags,
    aiStylePills,
    portrait,
    profileDoc,
    semanticDoc,
    episodicDoc,
    profileBlocks,
    semanticBlocks,
    cognitionDomains,
    episodicTaskBlocks,
    decisions,
    feedbackBlocks,
    extraDocs,
    allDocs,
  };
}
