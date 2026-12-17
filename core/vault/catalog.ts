import fs from 'node:fs';
import path from 'node:path';
import type { DirectoryContainer, SemanticRoleCode } from '../types';
import { inferSemanticRole, resolveContainerTone } from './codes';

export interface ProfileRoleHints {
  byTopDir: Map<string, SemanticRoleCode>;
}

function topSegment(relPath: unknown): string | null {
  if (typeof relPath !== 'string') return null;
  const cleaned = relPath.trim().replaceAll('\\', '/').replace(/^\/+/, '');
  if (!cleaned) return null;
  return cleaned.split('/')[0] || null;
}

export function readProfileRoleHints(vaultRoot: string): ProfileRoleHints {
  const byTopDir = new Map<string, SemanticRoleCode>();
  const profilePath = path.join(vaultRoot, '.ark', 'profile.json');
  if (!fs.existsSync(profilePath)) {
    return { byTopDir };
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(profilePath, 'utf-8')) as Record<string, unknown>;

    const personal = parsed.personal as Record<string, unknown> | undefined;
    const personalTop = topSegment(personal?.root) ?? topSegment(personal?.profile);
    if (personalTop) byTopDir.set(personalTop, 'personal');

    if (Array.isArray(parsed.areas)) {
      for (const area of parsed.areas) {
        if (!area || typeof area !== 'object') continue;
        const areaTop = topSegment((area as Record<string, unknown>).path);
        if (areaTop && !byTopDir.has(areaTop)) {
          byTopDir.set(areaTop, 'areas');
        }
      }
    }

    const util = parsed.utility_folders as Record<string, unknown> | undefined;
    const inboxTop = topSegment(util?.inbox);
    if (inboxTop) byTopDir.set(inboxTop, 'inbox');
    const archiveTop = topSegment(util?.archive);
    if (archiveTop) byTopDir.set(archiveTop, 'archive');

    if (Array.isArray(util?.custom)) {
      for (const item of util.custom) {
        if (!item || typeof item !== 'object') continue;
        const customTop = topSegment((item as Record<string, unknown>).path);
        if (customTop && !byTopDir.has(customTop)) {
          const inferred = inferSemanticRole(customTop);
          byTopDir.set(customTop, inferred === 'custom' ? 'custom' : inferred);
        }
      }
    }
  } catch {
    // Gracefully ignore malformed profile.json without breaking catalog discovery.
  }

  return { byTopDir };
}

export function toDirContainerCode(topDir: string): string {
  return topDir ? `dir:${topDir}` : 'root';
}

export function buildDynamicContainers(params: {
  vaultRoot: string;
  topLevelDirs: string[];
  roleOverrides?: Record<string, SemanticRoleCode>;
  countsByContainer: Map<string, { total: number; unread: number }>;
}): DirectoryContainer[] {
  const { vaultRoot, topLevelDirs, roleOverrides = {}, countsByContainer } = params;
  const profileHints = readProfileRoleHints(vaultRoot);
  const containers: DirectoryContainer[] = [];
  let customIdx = 0;

  const sortedDirs = [...topLevelDirs].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),
  );

  for (const dirName of sortedDirs) {
    const containerCode = toDirContainerCode(dirName);
    let semanticRole: SemanticRoleCode;
    let source: DirectoryContainer['source'];

    if (roleOverrides[containerCode]) {
      semanticRole = roleOverrides[containerCode];
      source = 'override';
    } else if (profileHints.byTopDir.has(dirName)) {
      semanticRole = profileHints.byTopDir.get(dirName)!;
      source = 'profile';
    } else {
      const inferred = inferSemanticRole(dirName);
      semanticRole = inferred;
      source = inferred === 'custom' ? 'discovered' : 'heuristic';
    }

    const toneCode = resolveContainerTone(semanticRole, customIdx);
    if (semanticRole === 'custom') customIdx += 1;

    const stats = countsByContainer.get(containerCode) ?? { total: 0, unread: 0 };
    containers.push({
      containerCode,
      relPath: dirName,
      label: dirName,
      semanticRole,
      toneCode,
      fileCount: stats.total,
      unreadCount: stats.unread,
      source,
      isEmpty: stats.total === 0,
    });
  }

  // Only include root container when root-level supported files exist.
  const rootStats = countsByContainer.get('root');
  if (rootStats && rootStats.total > 0) {
    containers.push({
      containerCode: 'root',
      relPath: '',
      label: '',
      semanticRole: 'root',
      toneCode: 'stone',
      fileCount: rootStats.total,
      unreadCount: rootStats.unread,
      source: 'system',
      isEmpty: false,
    });
  }

  return containers;
}
