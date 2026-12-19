import crypto from 'node:crypto';
import path from 'node:path';
import type { ToneCode } from '../../../contracts';
import { isExcludedProjectName } from '../../../contracts/project-verification';
import type { DataDb } from '../../storage/data-db';

export interface ParsedAgentFrontmatter {
  generatedByAgent: boolean;
  publishArtifact: boolean;
  title?: string;
  subtitle?: string;
  toneCode?: ToneCode;
  sources: string[];
  digestedFrom: string[];
  digestSummary?: string;
  diffSummary?: string;
}

const ALLOWED_TONES = new Set<ToneCode>(['sage', 'amber', 'slate', 'stone', 'violet']);

function stripQuotes(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function parseInlineList(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed
      .slice(1, -1)
      .split(',')
      .map((s) => stripQuotes(s))
      .filter(Boolean);
  }
  const one = stripQuotes(trimmed);
  return one ? [one] : [];
}

/**
 * Lightweight YAML frontmatter parser for Agent-generated Markdown files.
 * Enables zero-JSON file-first discovery of Agent outputs (`generatedBy: agent`)
 * and quick-capture digests (`digestedFrom: .ark/inbox/quick_*.md`).
 */
export function parseAgentFrontmatter(markdownBody: string): ParsedAgentFrontmatter | null {
  if (!markdownBody) return null;
  const match = markdownBody.match(/^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return null;

  const lines = match[1].split(/\r?\n/);
  const scalars = new Map<string, string>();
  const lists = new Map<string, string[]>();
  let activeListKey: string | null = null;

  for (const line of lines) {
    const listItem = line.match(/^\s+-\s+(.+?)\s*$/);
    if (listItem && activeListKey) {
      const val = stripQuotes(listItem[1]);
      if (val) {
        const arr = lists.get(activeListKey) ?? [];
        arr.push(val);
        lists.set(activeListKey, arr);
      }
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) {
      activeListKey = null;
      continue;
    }
    const key = kv[1].toLowerCase().replaceAll('_', '');
    const rawVal = kv[2].trim();
    if (!rawVal) {
      activeListKey = key;
      if (!lists.has(key)) lists.set(key, []);
    } else {
      activeListKey = null;
      scalars.set(key, stripQuotes(rawVal));
      if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        lists.set(key, parseInlineList(rawVal));
      }
    }
  }

  const genBy = (scalars.get('generatedby') ?? scalars.get('sourcetype') ?? '').toLowerCase();
  const agentFlag = (scalars.get('agentgenerated') ?? '').toLowerCase();
  const digestedFrom = lists.get('digestedfrom') ?? parseInlineList(scalars.get('digestedfrom') ?? '');
  const sources = lists.get('sources') ?? parseInlineList(scalars.get('sources') ?? scalars.get('source') ?? '');

  const generatedByAgent =
    genBy === 'agent' ||
    genBy === 'ai' ||
    genBy === 'dream' ||
    genBy === 'oneark-dream' ||
    genBy === 'oneark-work-capture' ||
    genBy === 'oneark-handoff' ||
    agentFlag === 'true' ||
    agentFlag === '1' ||
    digestedFrom.length > 0;

  if (!generatedByAgent) return null;

  const rawTone = (scalars.get('tone') ?? scalars.get('tonecode') ?? '').toLowerCase() as ToneCode;
  return {
    generatedByAgent: true,
    publishArtifact: scalars.get('artifact')?.toLowerCase() !== 'false',
    title: scalars.get('title') || undefined,
    subtitle: scalars.get('subtitle') || scalars.get('summary') || undefined,
    toneCode: ALLOWED_TONES.has(rawTone) ? rawTone : undefined,
    sources,
    digestedFrom,
    digestSummary: scalars.get('digestsummary') || scalars.get('summary') || undefined,
    diffSummary: scalars.get('diffsummary') || undefined,
  };
}

export function resolveCaptureAssetId(
  allActiveAssets: Array<{ assetId: string; relPath: string; isInbox: boolean }>,
  ref: string,
): string {
  const clean = ref.replaceAll('\\', '/').trim().replace(/^\/+/, '');
  if (!clean) return '';
  const directById = allActiveAssets.find((a) => a.assetId === clean);
  if (directById) return directById.assetId;
  const byRel = allActiveAssets.find((a) => a.relPath.replaceAll('\\', '/') === clean);
  if (byRel) return byRel.assetId;
  const base = path.basename(clean);
  const byInboxName = allActiveAssets.find(
    (a) => a.isInbox && path.basename(a.relPath.replaceAll('\\', '/')) === base,
  );
  return byInboxName?.assetId ?? '';
}

export function recordFileFirstCaptureDigest(
  dataDb: DataDb,
  captureAssetId: string,
  relPath: string,
  title: string,
  meta: ParsedAgentFrontmatter,
  now: string,
): boolean {
  const digestId = 'dig_fm_' + crypto.createHash('sha256').update(`${captureAssetId}:${relPath}`).digest('hex').slice(0, 12);
  return dataDb.dream.upsertCaptureDigest({
    digestId, captureAssetId, targetDocPath: relPath,
    summary: meta.digestSummary || `已整合至《${meta.title || title}》`,
    diffSummary: meta.diffSummary || '',
    reviewId: '', now, allowRevisedDigest: true,
  });
}

export function discoverAgentFrontmatterOutputs(
  dataDb: DataDb,
  docs: Array<{
    assetId: string;
    relPath: string;
    title: string;
    fileTypeCode: string;
    body: string;
  }>,
  now: string,
): { discoveredArtifacts: number; discoveredDigests: number } {
  let discoveredArtifacts = 0;
  let discoveredDigests = 0;
  let allActiveCache: Array<{ assetId: string; relPath: string; isInbox: boolean }> | null = null;

  for (const doc of docs) {
    if (doc.fileTypeCode !== 'md' || !doc.body) continue;
    const normRel = doc.relPath.replaceAll('\\', '/');
    if (normRel.split('/').some(part => part.startsWith('.') || isExcludedProjectName(part.trim()))) continue;

    const meta = parseAgentFrontmatter(doc.body);
    if (!meta) continue;

    if (meta.publishArtifact) {
      const artifactId = `art_fm_${crypto.createHash('sha256').update(normRel).digest('hex').slice(0, 12)}`;
      const insertedArt = dataDb.dream.upsertArtifact({
        artifactId,
        title: meta.title || doc.title || path.basename(normRel, path.extname(normRel)),
        subtitle: meta.subtitle || normRel,
        iconName: 'star',
        toneCode: meta.toneCode ?? 'sage',
        targetDocId: doc.assetId,
        runId: '',
        relPath: normRel,
        sourceIds: [...new Set([...meta.sources, ...meta.digestedFrom])],
        isAgentGenerated: true,
        now,
      });
      if (insertedArt) discoveredArtifacts++;
    }

    if (meta.digestedFrom.length > 0) {
      if (!allActiveCache) {
        allActiveCache = dataDb.listAllActiveAssets().filter(asset => asset.isInbox);
      }
      for (const captureRef of meta.digestedFrom) {
        const captureAssetId = resolveCaptureAssetId(allActiveCache, captureRef);
        if (!captureAssetId) continue;
        const insertedDig = recordFileFirstCaptureDigest(dataDb, captureAssetId, normRel, doc.title, meta, now);
        if (insertedDig) discoveredDigests++;
      }
    }
  }

  return { discoveredArtifacts, discoveredDigests };
}
