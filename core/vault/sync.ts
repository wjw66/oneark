import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { DataDb, PersistedAssetRecord } from '../storage/data-db';
import type { IndexDb } from '../storage/index-db';
import type {
  DirectoryContainer,
  ScanSummary,
  SemanticRoleCode,
  VaultChangeEvent,
  VaultRenamedAsset,
} from '../types';
import { buildDynamicContainers, toDirContainerCode } from './catalog';
import { scanVaultDisk, type ScannedFile } from './scanner';
import { discoverAgentFrontmatterOutputs } from '../modules/dream/frontmatter-discovery';

export interface SyncVaultOutput {
  summary: ScanSummary;
  containers: DirectoryContainer[];
  changes: VaultChangeEvent;
}

export const BATCH_IMPORT_QUIET_THRESHOLD = 5;

function resolveCalibratedFirstSeenIso(
  file: ScannedFile,
  prevFirstSeenAt?: string,
  incremental?: boolean,
): string {
  const rawCreated = file.createdAtMs ?? file.mtimeMs;
  const safeMs = Number.isFinite(rawCreated) && rawCreated > 0 ? Math.round(rawCreated) : Date.now();
  const calibratedIso = new Date(safeMs).toISOString();
  if (!prevFirstSeenAt) return calibratedIso;
  if (!incremental) return calibratedIso;
  const prevMs = Date.parse(prevFirstSeenAt);
  if (!Number.isFinite(prevMs) || safeMs < prevMs - 1000) {
    return calibratedIso;
  }
  return prevFirstSeenAt;
}

function isFreshTodayAgentOutput(
  body: string,
  fileTypeCode: ScannedFile['fileTypeCode'],
  createdIso: string,
  nowIso: string,
): boolean {
  if (!body) return false;
  const nowMs = Date.parse(nowIso) || Date.now();
  const docMs = Date.parse(createdIso) || 0;
  if (nowMs - docMs > 36 * 3_600_000) return false;
  if (fileTypeCode === 'md' || fileTypeCode === 'note') {
    const head = body.slice(0, 2048);
    return /^---[\s\S]*?\bgeneratedBy[ \t]*:[ \t]*agent\b[\s\S]*?---/im.test(head);
  }
  if (fileTypeCode === 'html') {
    const head = body.slice(0, 4096);
    return (
      /name=["']oneark:type["'][^>]*content=["'](?:morning-brief|brief|daily-brief)["']/i.test(head) ||
      /content=["'](?:morning-brief|brief|daily-brief)["'][^>]*name=["']oneark:type["']/i.test(head)
    );
  }
  return false;
}

// The caller must supply matching scopes for stored and scanned files. Only
// absent paths within that scope participate in rename/missing detection.
export function planDiskChanges(
  existingAssets: PersistedAssetRecord[], files: ScannedFile[], roleByContainer: Map<string, SemanticRoleCode>,
  now: string, isBaselineScan: boolean, incremental: boolean,
) {
  // 主动移除不同于暂时缺失。跨端靠内容识别，同一文件原地编辑仍按文件号排除。
  const excluded = new Map(existingAssets.filter(a => a.excluded).map(a => [a.relPath, a]));
  if (excluded.size) {
    existingAssets = existingAssets.filter(a => !a.excluded);
    files = files.filter(file => {
      const prior = excluded.get(file.relPath);
      return !prior || (prior.fingerprint !== file.fingerprint && (!prior.fsIno || prior.fsIno !== file.fsIno));
    });
  }
  const existingByPath = new Map<string, PersistedAssetRecord>(existingAssets.map((a) => [a.relPath, a]));
  const scannedPathSet = new Set(files.map((f) => f.relPath));

  // Frequency maps of inodes & fingerprints in current scan to guard against blind merging of duplicates.
  const fpFreq = new Map<string, number>();
  const inoFreq = new Map<string, number>();
  for (const f of files) {
    fpFreq.set(f.fingerprint, (fpFreq.get(f.fingerprint) ?? 0) + 1);
    if (f.fsIno) {
      inoFreq.set(f.fsIno, (inoFreq.get(f.fsIno) ?? 0) + 1);
    }
  }

  // Disappeared active assets eligible for unique-inode (edit+rename) or unique-fingerprint rename migration.
  const missingCandidates = existingAssets.filter((a) => !a.isMissing && !scannedPathSet.has(a.relPath));
  const missingByFp = new Map<string, PersistedAssetRecord[]>();
  const missingByIno = new Map<string, PersistedAssetRecord[]>();
  for (const cand of missingCandidates) {
    const arr = missingByFp.get(cand.fingerprint) ?? [];
    arr.push(cand);
    missingByFp.set(cand.fingerprint, arr);
    if (cand.fsIno) {
      const inoArr = missingByIno.get(cand.fsIno) ?? [];
      inoArr.push(cand);
      missingByIno.set(cand.fsIno, inoArr);
    }
  }

  const migratedIds = new Set<string>();
  const addedIds: string[] = [];
  const updatedIds: string[] = [];
  const renamed: VaultRenamedAsset[] = [];
  let newlyDiscovered = 0;
  let renamedCount = 0;

  const upserts: Array<{
    assetId: string;
    relPath: string;
    title: string;
    containerCode: string;
    containerLabel: string;
    semanticRole: SemanticRoleCode;
    fileTypeCode: (typeof files)[number]['fileTypeCode'];
    sizeBytes: number;
    mtimeMs: number;
    fsIno: string;
    fingerprint: string;
    body: string;
    firstSeenAt: string;
    lastSeenAt: string;
    initialReadStatus?: 'unknown' | 'unread';
  }> = [];

  const indexUpserts: typeof upserts = [];

  for (const file of files) {
    const containerCode = toDirContainerCode(file.topDir);
    const semanticRole = roleByContainer.get(containerCode) ?? 'custom';
    const existing = existingByPath.get(file.relPath);

    if (existing) {
      const contentChanged =
        existing.isMissing ||
        existing.fingerprint !== file.fingerprint ||
        existing.sizeBytes !== file.sizeBytes ||
        existing.fsIno !== file.fsIno ||
        existing.mtimeMs !== file.mtimeMs;
      const metaChanged =
        existing.title !== file.title ||
        existing.containerCode !== containerCode ||
        existing.semanticRole !== semanticRole ||
        existing.fileTypeCode !== file.fileTypeCode;
      const needsBodyHydration =
        existing.hasBody === false && file.sizeBytes > 0 && Boolean(file.body);
      const resolvedFirstSeen = resolveCalibratedFirstSeenIso(file, existing.firstSeenAt, incremental);
      const firstSeenChanged = resolvedFirstSeen !== existing.firstSeenAt;
      if (contentChanged) updatedIds.push(existing.assetId);
      if (incremental && !contentChanged) continue;
      if (!contentChanged && !metaChanged && !needsBodyHydration && !firstSeenChanged) continue;
      const entry = {
        assetId: existing.assetId,
        relPath: file.relPath,
        title: file.title,
        containerCode,
        containerLabel: file.topDir,
        semanticRole,
        fileTypeCode: file.fileTypeCode,
        sizeBytes: file.sizeBytes,
        mtimeMs: file.mtimeMs,
        fsIno: file.fsIno,
        fingerprint: file.fingerprint,
        body: file.body,
        firstSeenAt: resolvedFirstSeen,
        lastSeenAt: now,
      };
      upserts.push(entry);
      if (contentChanged || metaChanged || needsBodyHydration) {
        indexUpserts.push(entry);
      }
      continue;
    }

    // Tier 1: Unique fs_ino migration (handles edit + rename simultaneously).
    const inoCandidates = file.fsIno ? missingByIno.get(file.fsIno) : undefined;
    if (
      inoCandidates &&
      inoCandidates.length === 1 &&
      inoFreq.get(file.fsIno) === 1 &&
      !migratedIds.has(inoCandidates[0].assetId)
    ) {
      const prev = inoCandidates[0];
      migratedIds.add(prev.assetId);
      renamedCount += 1;
      renamed.push({ assetId: prev.assetId, oldRelPath: prev.relPath, newRelPath: file.relPath });
      if (prev.fingerprint !== file.fingerprint) {
        updatedIds.push(prev.assetId);
      }
      const migratedEntry = {
        assetId: prev.assetId,
        relPath: file.relPath,
        title: file.title,
        containerCode,
        containerLabel: file.topDir,
        semanticRole,
        fileTypeCode: file.fileTypeCode,
        sizeBytes: file.sizeBytes,
        mtimeMs: file.mtimeMs,
        fsIno: file.fsIno,
        fingerprint: file.fingerprint,
        body: file.body,
        firstSeenAt: resolveCalibratedFirstSeenIso(file, prev.firstSeenAt, incremental),
        lastSeenAt: now,
      };
      upserts.push(migratedEntry);
      indexUpserts.push(migratedEntry);
      continue;
    }

    // Tier 2: Unique content fingerprint migration (handles atomic save-and-replace renames).
    const candidates = missingByFp.get(file.fingerprint);
    if (
      candidates &&
      candidates.length === 1 &&
      fpFreq.get(file.fingerprint) === 1 &&
      !migratedIds.has(candidates[0].assetId)
    ) {
      const prev = candidates[0];
      migratedIds.add(prev.assetId);
      renamedCount += 1;
      renamed.push({ assetId: prev.assetId, oldRelPath: prev.relPath, newRelPath: file.relPath });
      const migratedEntry = {
        assetId: prev.assetId,
        relPath: file.relPath,
        title: file.title,
        containerCode,
        containerLabel: file.topDir,
        semanticRole,
        fileTypeCode: file.fileTypeCode,
        sizeBytes: file.sizeBytes,
        mtimeMs: file.mtimeMs,
        fsIno: file.fsIno,
        fingerprint: file.fingerprint,
        body: file.body,
        firstSeenAt: resolveCalibratedFirstSeenIso(file, prev.firstSeenAt, incremental),
        lastSeenAt: now,
      };
      upserts.push(migratedEntry);
      indexUpserts.push(migratedEntry);
      continue;
    }

    // Brand-new asset discovered on disk.
    newlyDiscovered += 1;
    const newAssetId = `ast_${crypto.randomUUID()}`;
    addedIds.push(newAssetId);
    const newEntry = {
      assetId: newAssetId,
      relPath: file.relPath,
      title: file.title,
      containerCode,
      containerLabel: file.topDir,
      semanticRole,
      fileTypeCode: file.fileTypeCode,
      sizeBytes: file.sizeBytes,
      mtimeMs: file.mtimeMs,
      fsIno: file.fsIno,
      fingerprint: file.fingerprint,
      body: file.body,
      firstSeenAt: resolveCalibratedFirstSeenIso(file),
      lastSeenAt: now,
      initialReadStatus: (isBaselineScan ? 'unknown' : 'unread') as 'unknown' | 'unread',
    };
    upserts.push(newEntry);
    indexUpserts.push(newEntry);
  }

  // Batch import auto-quiet: importing > 5 files at once defaults historical/imported docs to 'unknown' (no unread flood).
  if (!isBaselineScan && newlyDiscovered > BATCH_IMPORT_QUIET_THRESHOLD) {
    for (const item of upserts) {
      if (
        item.initialReadStatus === 'unread' &&
        !isFreshTodayAgentOutput(item.body, item.fileTypeCode, item.firstSeenAt, now)
      ) {
        item.initialReadStatus = 'unknown';
      }
    }
  }

  const toMarkMissing = missingCandidates.filter((c) => !migratedIds.has(c.assetId)).map((c) => c.assetId);
  return {
    upserts,
    indexUpserts,
    toMarkMissing,
    addedIds,
    updatedIds,
    renamed,
    newlyDiscovered,
    renamedCount,
  };
}

export function syncRealVault(params: {
  vaultRoot: string;
  dataDb: DataDb;
  indexDb: IndexDb;
  incremental?: boolean;
  report?: import('./scanner').ScanReport;
}): SyncVaultOutput {
  const { vaultRoot, dataDb, indexDb } = params;
  const start = performance.now();
  const now = new Date().toISOString();

  const existingAssets = dataDb.listDiskAssets();
  const scan =
    params.report ??
    scanVaultDisk(
      vaultRoot,
      params.incremental
        ? new Map(existingAssets.filter((a) => !a.isMissing).map((a) => [a.relPath, a]))
        : undefined,
    );
  const isBaselineScan = !dataDb.getBaselineEstablishedAt();
  const roleOverrides = dataDb.getSetting<Record<string, SemanticRoleCode>>('container_roles') ?? {};

  // Pre-build container metadata map to resolve semanticRole per scanned file.
  const preCounts = new Map<string, { total: number; unread: number }>();
  const preliminaryContainers = buildDynamicContainers({
    vaultRoot,
    topLevelDirs: scan.topLevelDirs,
    roleOverrides,
    countsByContainer: preCounts,
  });
  const roleByContainer = new Map<string, SemanticRoleCode>(
    preliminaryContainers.map((c) => [c.containerCode, c.semanticRole]),
  );
  roleByContainer.set('root', 'root');

  const {
    upserts,
    indexUpserts,
    toMarkMissing,
    addedIds,
    updatedIds,
    renamed,
    newlyDiscovered,
    renamedCount,
  } = planDiskChanges(existingAssets, scan.files, roleByContainer, now, isBaselineScan, !!params.incremental);
  const missingCount = toMarkMissing.length;
  const hadIndexFailure = dataDb.getSetting<boolean>('index_dirty');
  const foldersChanged =
    JSON.stringify(scan.topLevelDirs) !== JSON.stringify(dataDb.getSetting('top_level_dirs'));
  const dirty = upserts.length + toMarkMissing.length > 0;
  if (params.incremental && !dirty && !hadIndexFailure) {
    const summary = dataDb.getScanSummary();
    if (summary && !foldersChanged) {
      return {
        summary,
        containers: dataDb.getContainersCache(),
        changes: { addedIds, updatedIds, renamed, missingIds: [], summary },
      };
    }
  }
  if (dirty || isBaselineScan || foldersChanged) {
    dataDb.setSetting('index_dirty', true);
    // Apply all updates atomically to data.db.
    dataDb.applyDiskSyncBatch({
      upserts,
      markMissingIds: toMarkMissing,
      establishBaselineAt: isBaselineScan ? now : null,
      topLevelDirs: scan.topLevelDirs,
    });
  }

  // Zero-JSON file-first discovery: automatically register Agent-generated Markdown outputs
  // (`generatedBy: agent`) and quick-capture digests (`digestedFrom:`) directly from frontmatter.
  if (upserts.length > 0) {
    discoverAgentFrontmatterOutputs(dataDb, upserts, now);
  }

  const countsByContainer = dataDb.getContainerCounts();
  const containers = buildDynamicContainers({
    vaultRoot,
    topLevelDirs: scan.topLevelDirs,
    roleOverrides,
    countsByContainer,
  });

  // Sync active docs into index.db incrementally whenever index.db is already populated and clean.
  if (params.incremental && !hadIndexFailure) {
    indexDb.applyChanges(
      toMarkMissing,
      upserts.map((d) => ({ ...d, fileType: d.fileTypeCode, category: d.containerCode })),
    );
  } else if (!isBaselineScan && !hadIndexFailure && indexDb.getHealth().docCount > 0) {
    if (toMarkMissing.length > 0 || indexUpserts.length > 0) {
      indexDb.applyChanges(
        toMarkMissing,
        indexUpserts.map((d) => ({ ...d, fileType: d.fileTypeCode, category: d.containerCode })),
      );
    }
    const expectedActiveDocs = dataDb.countActiveAssets();
    if (indexDb.getHealth().docCount !== expectedActiveDocs) {
      indexDb.replaceAllDocuments(
        dataDb.listDocs().map((d) => ({
          assetId: d.assetId,
          relPath: d.relPath,
          title: d.title,
          fileType: d.fileTypeCode,
          category: d.containerCode,
          sizeBytes: d.sizeBytes,
          mtimeMs: d.mtimeMs,
          body: d.body,
        })),
      );
    }
  } else {
    indexDb.replaceAllDocuments(
      dataDb.listDocs().map((d) => ({
        assetId: d.assetId,
        relPath: d.relPath,
        title: d.title,
        fileType: d.fileTypeCode,
        category: d.containerCode,
        sizeBytes: d.sizeBytes,
        mtimeMs: d.mtimeMs,
        body: d.body,
      })),
    );
  }

  if (hadIndexFailure || dirty || isBaselineScan || foldersChanged) {
    dataDb.setSetting('index_dirty', false);
  }
  const summary: ScanSummary = {
    scannedAt: now,
    elapsedMs: +(performance.now() - start).toFixed(2),
    isBaselineScan,
    totalPhysicalFiles: scan.totalPhysicalFiles,
    totalSupported: scan.files.length,
    newlyDiscovered,
    renamedCount,
    missingCount,
    skippedTotal: scan.skippedTotal,
    skippedByReason: scan.skippedByReason,
    skippedSamples: scan.skippedSamples,
    containerCount: containers.length,
  };

  dataDb.saveScanSummary(summary);
  dataDb.saveContainersCache(containers);

  const changes: VaultChangeEvent = {
    foldersChanged,
    addedIds,
    updatedIds,
    renamed,
    missingIds: toMarkMissing,
    summary,
  };

  return { summary, containers, changes };
}
