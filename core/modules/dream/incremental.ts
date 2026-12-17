import type { DreamIncrementalItem, DreamIncrementalManifest } from '../../../contracts';
import type { DataDb } from '../../storage/data-db';

export interface IncrementalManifestOptions {
  skillName?: string;
  ruleVersion?: string;
  includeInbox?: boolean;
  includeArchive?: boolean;
  includeRawArchive?: boolean;
  sinceDays?: number;
  limit?: number;
  pathPrefix?: string;
}

function isColdArchivePath(normPath: string): boolean {
  return (
    normPath.startsWith('04-archive/') ||
    normPath.startsWith('archive/') ||
    normPath.startsWith('Archive/')
  );
}

function isReadOnlyRawPath(normPath: string): boolean {
  return normPath.includes('/原始资料/') || normPath.startsWith('原始资料/');
}

function isPrivateMemoryPath(normPath: string): boolean {
  return (
    normPath.includes('/私密/') ||
    normPath.includes('/private/') ||
    normPath.startsWith('01-personal/私密')
  );
}

export function computeIncrementalManifest(
  dataDb: DataDb,
  options: IncrementalManifestOptions = {},
): DreamIncrementalManifest {
  const skillName = options.skillName?.trim() || 'dream-default';
  const ruleVersion = options.ruleVersion?.trim() || 'v1';
  const includeInbox = options.includeInbox ?? true;
  const includeArchive = options.includeArchive ?? false;
  const includeRawArchive = options.includeRawArchive ?? false;
  const sinceCutoffMs =
    typeof options.sinceDays === 'number' && options.sinceDays > 0
      ? Date.now() - options.sinceDays * 86_400_000
      : 0;
  const pathPrefix = (options.pathPrefix ?? '').replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');

  const assets = dataDb.listAllActiveAssets();
  const agentArtifacts = dataDb.dream.listAgentGeneratedRelPaths();
  const processed = dataDb.dream.listProcessedSources(skillName, ruleVersion);

  const items: DreamIncrementalItem[] = [];
  let skippedUnchangedCount = 0;
  let skippedAgentGeneratedCount = 0;
  let retryCount = 0;

  for (const asset of assets) {
    const normPath = asset.relPath.replaceAll('\\', '/');
    // Allow .ark/inbox/ quick captures when includeInbox is enabled; skip all other .ark/ internals
    if (normPath.startsWith('.ark/') && !asset.isInbox) continue;
    if (!includeInbox && asset.isInbox) continue;
    if (!includeArchive && isColdArchivePath(normPath)) continue;
    if (!includeRawArchive && isReadOnlyRawPath(normPath)) continue;
    if (isPrivateMemoryPath(normPath)) continue;
    if (pathPrefix && normPath !== pathPrefix && !normPath.startsWith(`${pathPrefix}/`)) continue;

    // Exclude Agent-generated outputs so Dream never loops on its own reports
    if (agentArtifacts.has(normPath) || agentArtifacts.has(`id:${asset.assetId}`)) {
      skippedAgentGeneratedCount++;
      continue;
    }

    const currentVersion = asset.fingerprint || `mtime:${asset.mtimeMs}`;
    const prev = processed.get(asset.assetId) ?? processed.get(normPath);

    if (prev && prev.status === 'failed') {
      retryCount++;
      items.push({
        sourceId: asset.assetId,
        relPath: normPath,
        title: asset.title,
        sourceVersion: currentVersion,
        reason: 'retry_failed',
        previousError: prev.errorMessage || undefined,
        isInbox: asset.isInbox,
      });
      continue;
    }

    // Apply time window filter to non-inbox disk items (inbox quick notes always remain eligible)
    if (sinceCutoffMs > 0 && !asset.isInbox && asset.mtimeMs < sinceCutoffMs) {
      skippedUnchangedCount++;
      continue;
    }

    if (!prev) {
      items.push({
        sourceId: asset.assetId,
        relPath: normPath,
        title: asset.title,
        sourceVersion: currentVersion,
        reason: 'new',
        isInbox: asset.isInbox,
      });
      continue;
    }

    if (prev.sourceVersion !== currentVersion) {
      items.push({
        sourceId: asset.assetId,
        relPath: normPath,
        title: asset.title,
        sourceVersion: currentVersion,
        reason: 'modified',
        isInbox: asset.isInbox,
      });
      continue;
    }

    skippedUnchangedCount++;
  }

  // Prioritize inbox quick captures & failed retries first, then newest modified
  items.sort((a, b) => {
    const score = (i: DreamIncrementalItem) =>
      (i.reason === 'retry_failed' ? 0 : i.isInbox ? 1 : 2);
    return score(a) - score(b);
  });

  const limitedItems =
    typeof options.limit === 'number' && options.limit > 0 ? items.slice(0, options.limit) : items;

  return {
    workspaceId: dataDb.getWorkspaceId(),
    skillName,
    ruleVersion,
    generatedAt: new Date().toISOString(),
    items: limitedItems,
    skippedUnchangedCount,
    skippedAgentGeneratedCount,
    retryCount,
  };
}
