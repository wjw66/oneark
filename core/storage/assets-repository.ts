import crypto from 'node:crypto';
import { StorageError } from './errors';
import { DatabaseSync } from 'node:sqlite';
import type {
  DirectoryContainer,
  RemovedDocument,
  FileTypeCode,
  QuickCaptureKind,
  ReadStatusCode,
  ScanSummary,
  SemanticRoleCode,
  WorkbenchDoc,
} from '../types';
import { DEMO_CONTAINERS } from './demo-seed';

import type { DataDb, AssetStateRecord, PersistedAssetRecord } from './data-db';

export class AssetRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly owner: DataDb,
  ) {}
  listDiskAssets(): PersistedAssetRecord[] {
    const excluded = new Set(this.documentTrash().map(row => row.assetId));
    const assets = this.listAssetsMeta(false);
    for (const asset of assets) if (excluded.has(asset.assetId)) asset.excluded = true;
    return assets;
  }

  listAllActiveAssets(): PersistedAssetRecord[] {
    return this.listAssetsMeta(true).filter((a) => !a.isMissing);
  }

  private listAssetsMeta(includeInbox: boolean): PersistedAssetRecord[] {
    this.owner.ensureOpen();
    const rows = this.db
      .prepare(
        `SELECT asset_id, rel_path, title, container_code, container_label, semantic_role,
                file_type_code, size_bytes, mtime_ms, fs_ino, fingerprint, '' AS body,
                CASE WHEN length(body) > 0 THEN 1 ELSE 0 END AS has_body,
                is_inbox, is_missing,
                first_seen_at, last_seen_at, display_time_hint
         FROM assets
         ${includeInbox ? '' : 'WHERE is_inbox = 0'}`,
      )
      .all() as Array<{
      asset_id: string;
      rel_path: string;
      title: string;
      container_code: string;
      container_label: string;
      semantic_role: SemanticRoleCode;
      file_type_code: FileTypeCode;
      size_bytes: number;
      mtime_ms: number;
      fs_ino: string;
      fingerprint: string;
      body: string;
      has_body: number;
      is_inbox: number;
      is_missing: number;
      first_seen_at: string;
      last_seen_at: string;
      display_time_hint: string | null;
    }>;

    return rows.map((r) => ({
      assetId: r.asset_id,
      relPath: r.rel_path,
      title: r.title,
      containerCode: r.container_code,
      containerLabel: r.container_label,
      semanticRole: r.semantic_role,
      fileTypeCode: r.file_type_code,
      sizeBytes: Number(r.size_bytes),
      mtimeMs: Number(r.mtime_ms),
      fsIno: r.fs_ino || '',
      fingerprint: r.fingerprint,
      body: r.body,
      hasBody: r.has_body === 1,
      isInbox: r.is_inbox === 1,
      isMissing: r.is_missing === 1,
      firstSeenAt: r.first_seen_at,
      lastSeenAt: r.last_seen_at,
      displayTimeHint: r.display_time_hint ?? undefined,
    }));
  }

  applyDiskSyncBatch(input: {
    upserts: Array<{
      assetId: string;
      relPath: string;
      title: string;
      containerCode: string;
      containerLabel: string;
      semanticRole: SemanticRoleCode;
      fileTypeCode: FileTypeCode;
      sizeBytes: number;
      mtimeMs: number;
      fsIno: string;
      fingerprint: string;
      body: string;
      firstSeenAt: string;
      lastSeenAt: string;
      initialReadStatus?: 'unknown' | 'unread';
    }>;
    markMissingIds: string[];
    establishBaselineAt: string | null;
    topLevelDirs?: string[];
  }): void {
    this.owner.ensureOpen();
    const now = new Date().toISOString();

    this.owner.transaction(() => {
      const markMissing = this.db.prepare(
        'UPDATE assets SET is_missing = 1, last_seen_at = ? WHERE asset_id = ?',
      );
      for (const id of input.markMissingIds) {
        markMissing.run(now, id);
      }

      // Free any colliding rel_path held by a different asset before updating paths (handles swaps & missing reuse).
      const clearRelPathConflict = this.db.prepare(
        'UPDATE assets SET rel_path = ? WHERE rel_path = ? AND asset_id != ?',
      );
      for (const item of input.upserts) {
        clearRelPathConflict.run(`__displaced__/${item.assetId}/${item.relPath}`, item.relPath, item.assetId);
      }

      const upsertAsset = this.db.prepare(
        `INSERT INTO assets(
           asset_id, rel_path, title, container_code, container_label, semantic_role,
           file_type_code, size_bytes, mtime_ms, fs_ino, fingerprint, body, is_inbox, is_missing,
           sort_order, first_seen_at, last_seen_at, display_time_hint
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, NULL)
         ON CONFLICT(asset_id) DO UPDATE SET
           rel_path = excluded.rel_path,
           title = excluded.title,
           container_code = excluded.container_code,
           container_label = excluded.container_label,
           semantic_role = excluded.semantic_role,
           file_type_code = excluded.file_type_code,
           size_bytes = excluded.size_bytes,
           mtime_ms = excluded.mtime_ms,
           fs_ino = excluded.fs_ino,
           fingerprint = excluded.fingerprint,
           body = CASE WHEN excluded.body = '' AND excluded.size_bytes > 0 AND assets.body != '' THEN assets.body ELSE excluded.body END,
           is_missing = 0,
           first_seen_at = excluded.first_seen_at,
           last_seen_at = excluded.last_seen_at`,
      );

      const insInitialState = this.db.prepare(
        `INSERT OR IGNORE INTO asset_state(asset_id, read_status, read_position, importance, temperature, updated_at)
         VALUES (?, ?, NULL, 'normal', 'normal', ?)`,
      );

      for (const item of input.upserts) {
        upsertAsset.run(
          item.assetId,
          item.relPath,
          item.title,
          item.containerCode,
          item.containerLabel,
          item.semanticRole,
          item.fileTypeCode,
          item.sizeBytes,
          item.mtimeMs,
          item.fsIno,
          item.fingerprint,
          item.body,
          item.firstSeenAt,
          item.lastSeenAt,
        );
        if (item.initialReadStatus) {
          insInitialState.run(item.assetId, item.initialReadStatus, now);
        }
      }

      if (input.establishBaselineAt) {
        this.owner.setMetaValue('baseline_established_at', input.establishBaselineAt, now);
      }

      if (input.topLevelDirs) this.owner.setSetting('top_level_dirs', input.topLevelDirs);
    });
  }

  saveScanSummary(summary: ScanSummary): void {
    this.owner.setSetting('last_scan_summary', summary);
  }

  getScanSummary(): ScanSummary | null {
    return this.owner.getSetting<ScanSummary>('last_scan_summary');
  }

  saveContainersCache(containers: DirectoryContainer[]): void {
    this.owner.setSetting('containers_cache', containers);
  }

  getContainersCache(): DirectoryContainer[] {
    const cached = this.owner.getSetting<DirectoryContainer[]>('containers_cache');
    if (Array.isArray(cached) && cached.length > 0) {
      return this.refreshContainerCounts(cached);
    }
    return this.owner.getMode() === 'demo' ? this.refreshContainerCounts(DEMO_CONTAINERS) : [];
  }

  private refreshContainerCounts(containers: DirectoryContainer[]): DirectoryContainer[] {
    const counts = this.getContainerCounts();
    return containers.map((c) => {
      const { total, unread } = counts.get(c.containerCode) ?? { total: 0, unread: 0 };
      return { ...c, fileCount: total, unreadCount: unread, isEmpty: total === 0 };
    });
  }

  getContainerCounts() {
    const rows = this.db
      .prepare(
        `SELECT a.container_code AS code, COUNT(*) AS total,
        SUM(CASE WHEN s.read_status='unread' THEN 1 ELSE 0 END) AS unread
        FROM assets a LEFT JOIN asset_state s ON a.asset_id=s.asset_id
        WHERE a.is_missing = 0 AND a.is_inbox = 0 GROUP BY a.container_code`,
      )
      .all() as { code: string; total: number; unread: number }[];
    return new Map(rows.map((r) => [r.code, r]));
  }

  countActiveAssets(): number {
    this.owner.ensureOpen();
    const row = this.db
      .prepare('SELECT COUNT(*) AS c FROM assets WHERE is_missing = 0')
      .get() as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  listDocs(includeBody = true, assetIds?: string[], personalOnly = false, htmlOnly = false): WorkbenchDoc[] {
    this.owner.ensureOpen();
    const rows = this.db
      .prepare(
        `SELECT a.asset_id, a.rel_path, a.title, a.container_code, a.container_label,
                a.semantic_role, a.file_type_code, a.size_bytes, a.mtime_ms, ${includeBody ? 'a.body' : "''"} AS body,
                a.is_inbox, a.capture_kind, a.capture_url, a.first_seen_at, a.display_time_hint,
                CASE WHEN a.is_inbox = 1 THEN substr(a.body, 1, 4096) ELSE '' END AS capture_preview,
                COALESCE(s.read_status, 'unknown') AS read_status
         FROM assets a
         LEFT JOIN asset_state s ON s.asset_id = a.asset_id
         WHERE a.is_missing = 0
         ${htmlOnly ? "AND a.file_type_code='html'" : ''}
         ${assetIds ? 'AND a.asset_id IN (SELECT value FROM json_each(?))' : ''}
         ${personalOnly ? "AND a.semantic_role='personal' AND a.is_inbox=0" : ''}
         ORDER BY a.sort_order ASC, a.first_seen_at DESC, a.mtime_ms DESC`,
      )
      .all(...(assetIds ? [JSON.stringify(assetIds)] : [])) as Array<{
      asset_id: string;
      rel_path: string;
      title: string;
      container_code: string;
      container_label: string;
      semantic_role: SemanticRoleCode;
      file_type_code: FileTypeCode;
      size_bytes: number;
      mtime_ms: number;
      body: string;
      is_inbox: number;
      capture_preview: string;
      capture_kind: string;
      capture_url: string;
      first_seen_at: string;
      display_time_hint: string | null;
      read_status: ReadStatusCode;
    }>;

    return rows.map((r) => ({
      assetId: r.asset_id,
      relPath: r.rel_path,
      title: r.title,
      containerCode: r.container_code,
      containerLabel: r.container_label,
      semanticRole: r.semantic_role,
      fileTypeCode: r.file_type_code,
      readStatus: r.read_status,
      mtimeMs: Number(r.mtime_ms),
      firstSeenAt: r.first_seen_at,
      sizeBytes: Number(r.size_bytes),
      body: r.body,
      isInbox: r.is_inbox === 1,
      capturePreview: r.capture_preview || undefined,
      captureKind: (r.capture_kind || '') as QuickCaptureKind | '',
      captureUrl: r.capture_url || '',
      displayTimeHint: r.display_time_hint ?? undefined,
    }));
  }

  getDocPreviewMeta(assetId: string): {
    assetId: string;
    relPath: string;
    title: string;
    semanticRole: SemanticRoleCode;
    fingerprint: string;
    fileTypeCode: FileTypeCode;
    isInbox: boolean;
  } | null {
    this.owner.ensureOpen();
    const row = this.db
      .prepare(
        `SELECT asset_id, rel_path, title, semantic_role, fingerprint, file_type_code, is_inbox
         FROM assets
         WHERE asset_id = ? AND is_missing = 0`,
      )
      .get(assetId) as
      | {
          asset_id: string;
          rel_path: string;
          title: string;
          semantic_role: SemanticRoleCode;
          fingerprint: string;
          file_type_code: FileTypeCode;
          is_inbox: number;
        }
      | undefined;
    if (!row) return null;
    return {
      assetId: row.asset_id,
      relPath: row.rel_path,
      title: row.title,
      semanticRole: row.semantic_role,
      fingerprint: row.fingerprint,
      fileTypeCode: row.file_type_code,
      isInbox: row.is_inbox === 1,
    };
  }

  getDocBodyById(assetId: string): string {
    this.owner.ensureOpen();
    const row = this.db
      .prepare('SELECT body FROM assets WHERE asset_id = ? AND is_missing = 0')
      .get(assetId) as { body?: string } | undefined;
    return row?.body ?? '';
  }

  findDocByCaptureRequestId(requestId: string): WorkbenchDoc | null {
    this.owner.ensureOpen();
    const clean = requestId.trim();
    if (!clean) return null;
    const row = this.db
      .prepare(
        `SELECT a.asset_id, a.rel_path, a.title, a.container_code, a.container_label,
                a.semantic_role, a.file_type_code, a.size_bytes, a.mtime_ms, a.body,
                a.is_inbox, a.capture_kind, a.capture_url, a.first_seen_at, a.display_time_hint,
                COALESCE(s.read_status, 'unread') AS read_status
         FROM assets a
         LEFT JOIN asset_state s ON s.asset_id = a.asset_id
         WHERE a.capture_request_id = ? AND a.is_missing = 0`,
      )
      .get(clean) as
      | {
          asset_id: string;
          rel_path: string;
          title: string;
          container_code: string;
          container_label: string;
          semantic_role: SemanticRoleCode;
          file_type_code: FileTypeCode;
          size_bytes: number;
          mtime_ms: number;
          body: string;
          is_inbox: number;
          capture_kind: string;
          capture_url: string;
          first_seen_at: string;
          display_time_hint: string | null;
          read_status: ReadStatusCode;
        }
      | undefined;
    if (!row) return null;
    return {
      assetId: row.asset_id,
      relPath: row.rel_path,
      title: row.title,
      containerCode: row.container_code,
      containerLabel: row.container_label,
      semanticRole: row.semantic_role,
      fileTypeCode: row.file_type_code,
      readStatus: row.read_status,
      mtimeMs: Number(row.mtime_ms),
      firstSeenAt: row.first_seen_at,
      sizeBytes: Number(row.size_bytes),
      body: row.body,
      isInbox: row.is_inbox === 1,
      capturePreview: row.is_inbox === 1 && row.body ? row.body.slice(0, 4096) : undefined,
      captureKind: (row.capture_kind || '') as QuickCaptureKind | '',
      captureUrl: row.capture_url || '',
      displayTimeHint: row.display_time_hint ?? undefined,
    };
  }

  createQuickCaptureRecord(input: {
    requestId: string;
    kind: QuickCaptureKind;
    title: string;
    relPath: string;
    fileTypeCode: FileTypeCode;
    sizeBytes: number;
    mtimeMs: number;
    body: string;
    captureUrl?: string;
    fingerprint?: string;
  }): { doc: WorkbenchDoc; deduplicated: boolean } {
    this.owner.ensureOpen();
    const cleanReqId = input.requestId.trim();
    if (cleanReqId) {
      const existing = this.findDocByCaptureRequestId(cleanReqId);
      if (existing) {
        return { doc: existing, deduplicated: true };
      }
    }

    const now = new Date().toISOString();
    const assetId = `cap_${crypto.randomUUID()}`;
    const title = input.title.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled';
    const captureUrl = (input.captureUrl ?? '').trim();
    const fingerprint =
      input.fingerprint ||
      crypto.createHash('sha256').update(`${input.relPath}:${input.sizeBytes}:${input.body}`).digest('hex');

    try {
      this.owner.transaction(() => {
        const minOrderRow = this.db.prepare('SELECT COALESCE(MIN(sort_order), 10) AS m FROM assets').get() as {
          m?: number;
        };
        const sortOrder = Number(minOrderRow?.m ?? 10) - 1;

        this.db
          .prepare(
            `INSERT INTO assets(
               asset_id, rel_path, title, container_code, container_label, semantic_role,
               file_type_code, size_bytes, mtime_ms, fingerprint, body, is_inbox, is_missing,
               capture_request_id, capture_kind, capture_url,
               sort_order, first_seen_at, last_seen_at, display_time_hint
             ) VALUES (?, ?, ?, 'inbox', '', 'inbox', ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, NULL)`,
          )
          .run(
            assetId,
            input.relPath,
            title,
            input.fileTypeCode,
            input.sizeBytes,
            input.mtimeMs,
            fingerprint,
            input.body,
            cleanReqId,
            input.kind,
            captureUrl,
            sortOrder,
            now,
            now,
          );

        this.upsertAssetState({ assetId, readStatus: 'unread' });
        this.owner.appendActivity({
          actor: 'user',
          action: 'create_quick_capture',
          targetId: assetId,
          payload: { title, kind: input.kind, requestId: cleanReqId, captureUrl },
        });
      });
    } catch (err) {
      if (cleanReqId) {
        const existing = this.findDocByCaptureRequestId(cleanReqId);
        if (existing) {
          return { doc: existing, deduplicated: true };
        }
      }
      throw err;
    }

    return {
      deduplicated: false,
      doc: {
        assetId,
        relPath: input.relPath,
        title,
        containerCode: 'inbox',
        containerLabel: '',
        semanticRole: 'inbox',
        fileTypeCode: input.fileTypeCode,
        readStatus: 'unread',
        mtimeMs: input.mtimeMs,
        firstSeenAt: now,
        sizeBytes: input.sizeBytes,
        body: input.body,
        isInbox: true,
        capturePreview: input.body ? input.body.slice(0, 4096) : undefined,
        captureKind: input.kind,
        captureUrl,
      },
    };
  }

  getBriefSourceDirs(): string[] {
    this.owner.ensureOpen();
    const saved = this.owner.getSetting<string[]>('brief_source_dirs');
    return Array.isArray(saved) ? saved.filter((v) => typeof v === 'string' && Boolean(v.trim())) : [];
  }

  setBriefSourceDirs(dirs: string[]): string[] {
    this.owner.ensureOpen();
    this.owner.setSetting('brief_source_dirs', dirs);
    return dirs;
  }

  setDocReadStatus(assetId: string, read: boolean): void {
    this.owner.ensureOpen();
    this.upsertAssetState({ ...this.getAssetState(assetId), assetId, readStatus: read ? 'read' : 'unread' });
    this.owner.appendActivity({
      actor: 'user',
      action: read ? 'mark_read' : 'mark_unread',
      targetId: assetId,
    });
  }

  setDocsReadBatch(entries: Array<{ assetId: string; status: ReadStatusCode }>): number {
    this.owner.ensureOpen();
    if (!entries.length) return 0;
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO asset_state(asset_id, read_status, read_position, importance, temperature, updated_at)
       VALUES (?, ?, NULL, 'normal', 'normal', ?)
       ON CONFLICT(asset_id) DO UPDATE SET
         read_status = excluded.read_status,
         updated_at = excluded.updated_at`,
    );
    let count = 0;
    for (const entry of entries) {
      if (!entry.assetId) continue;
      const status: ReadStatusCode =
        entry.status === 'read' || entry.status === 'unread' ? entry.status : 'unknown';
      stmt.run(entry.assetId, status, now);
      count += 1;
    }
    if (count > 0) {
      this.owner.appendActivity({
        actor: 'user',
        action: 'mark_read_batch',
        targetId: entries[0].assetId,
        payload: { count },
      });
    }
    return count;
  }

  updateDocBodyAndStats(params: {
    assetId: string;
    body: string;
    sizeBytes: number;
    mtimeMs: number;
  }): WorkbenchDoc | null {
    this.owner.ensureOpen();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE assets
         SET body = ?, size_bytes = ?, mtime_ms = ?, last_seen_at = ?
         WHERE asset_id = ?`,
      )
      .run(params.body, params.sizeBytes, params.mtimeMs, now, params.assetId);
    this.owner.appendActivity({
      actor: 'user',
      action: 'update_memory_block',
      targetId: params.assetId,
      payload: { sizeBytes: params.sizeBytes },
    });
    return this.listDocs(true, [params.assetId])[0] ?? null;
  }

  getActiveAssetById(assetId: string): PersistedAssetRecord | null {
    return this.getAssetById(assetId, false);
  }

  getAssetById(assetId: string, includeMissing = true): PersistedAssetRecord | null {
    this.owner.ensureOpen();
    const row = this.db
      .prepare(
        `SELECT asset_id, rel_path, title, container_code, container_label, semantic_role,
                file_type_code, size_bytes, mtime_ms, fs_ino, fingerprint, body,
                is_inbox, is_missing, first_seen_at, last_seen_at, display_time_hint
         FROM assets
         WHERE asset_id = ? AND (is_missing = 0 OR ? = 1)`,
      )
      .get(assetId, Number(includeMissing)) as
      | {
          asset_id: string;
          rel_path: string;
          title: string;
          container_code: string;
          container_label: string;
          semantic_role: SemanticRoleCode;
          file_type_code: FileTypeCode;
          size_bytes: number;
          mtime_ms: number;
          fs_ino: string;
          fingerprint: string;
          body: string;
          is_inbox: number;
          is_missing: number;
          first_seen_at: string;
          last_seen_at: string;
          display_time_hint: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      assetId: row.asset_id,
      relPath: row.rel_path,
      title: row.title,
      containerCode: row.container_code,
      containerLabel: row.container_label,
      semanticRole: row.semantic_role,
      fileTypeCode: row.file_type_code,
      sizeBytes: Number(row.size_bytes),
      mtimeMs: Number(row.mtime_ms),
      fsIno: row.fs_ino || '',
      fingerprint: row.fingerprint,
      body: row.body,
      hasBody: row.body.length > 0,
      isInbox: row.is_inbox === 1,
      isMissing: row.is_missing === 1,
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
      displayTimeHint: row.display_time_hint ?? undefined,
    };
  }

  insertCreatedAsset(input: {
    assetId: string;
    relPath: string;
    title: string;
    containerCode: string;
    containerLabel: string;
    semanticRole: SemanticRoleCode;
    fileTypeCode: FileTypeCode;
    sizeBytes: number;
    mtimeMs: number;
    fsIno: string;
    fingerprint: string;
    body: string;
    firstSeenAt?: string;
    readStatus?: ReadStatusCode;
  }): WorkbenchDoc {
    this.owner.ensureOpen();
    const now = new Date().toISOString();
    const firstSeenAt = input.firstSeenAt ?? now;
    this.owner.transaction(() => {
      this.db
        .prepare('UPDATE assets SET rel_path = ? WHERE rel_path = ? AND asset_id != ?')
        .run(`__displaced__/${input.assetId}/${input.relPath}`, input.relPath, input.assetId);

      this.db
        .prepare(
          `INSERT INTO assets(
             asset_id, rel_path, title, container_code, container_label, semantic_role,
             file_type_code, size_bytes, mtime_ms, fs_ino, fingerprint, body, is_inbox, is_missing,
             sort_order, first_seen_at, last_seen_at, display_time_hint
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, NULL)`,
        )
        .run(
          input.assetId,
          input.relPath,
          input.title,
          input.containerCode,
          input.containerLabel,
          input.semanticRole,
          input.fileTypeCode,
          input.sizeBytes,
          input.mtimeMs,
          input.fsIno,
          input.fingerprint,
          input.body,
          firstSeenAt,
          now,
        );

      this.upsertAssetState({
        assetId: input.assetId,
        readStatus: input.readStatus ?? 'read',
      });

      this.owner.appendActivity({
        actor: 'user',
        action: 'create_vault_doc',
        targetId: input.assetId,
        payload: { relPath: input.relPath, fileTypeCode: input.fileTypeCode },
      });
    });

    const created = this.listDocs(true, [input.assetId])[0];
    if (!created) {
      throw new Error(`Failed to load newly created asset ${input.assetId}`);
    }
    return created;
  }

  updateEditedAsset(input: {
    assetId: string;
    body: string;
    sizeBytes: number;
    mtimeMs: number;
    fsIno: string;
    fingerprint: string;
  }): WorkbenchDoc | null {
    this.owner.ensureOpen();
    const now = new Date().toISOString();
    this.owner.transaction(() => {
      this.db
        .prepare(
          `UPDATE assets
           SET body = ?, size_bytes = ?, mtime_ms = ?, fs_ino = ?, fingerprint = ?, last_seen_at = ?
           WHERE asset_id = ?`,
        )
        .run(
          input.body,
          input.sizeBytes,
          input.mtimeMs,
          input.fsIno,
          input.fingerprint,
          now,
          input.assetId,
        );
      this.owner.appendActivity({
        actor: 'user',
        action: 'save_vault_doc',
        targetId: input.assetId,
        payload: { sizeBytes: input.sizeBytes },
      });
    });
    return this.listDocs(true, [input.assetId])[0] ?? null;
  }

  renameAssetsBatch(
    entries: Array<{
      assetId: string;
      newRelPath: string;
      newTitle: string;
      containerCode: string;
      containerLabel: string;
      semanticRole: SemanticRoleCode;
      mtimeMs?: number;
      fsIno?: string;
    }>,
  ): void {
    if (!entries.length) return;
    this.owner.ensureOpen();
    const now = new Date().toISOString();
    this.owner.transaction(() => {
      const tempDisplace = this.db.prepare('UPDATE assets SET rel_path = ? WHERE asset_id = ?');
      const clearTargetCollision = this.db.prepare(
        'UPDATE assets SET rel_path = ? WHERE rel_path = ? AND asset_id != ?',
      );
      for (const item of entries) {
        tempDisplace.run(`__renaming__/${item.assetId}`, item.assetId);
      }
      for (const item of entries) {
        clearTargetCollision.run(
          `__displaced__/${item.assetId}/${item.newRelPath}`,
          item.newRelPath,
          item.assetId,
        );
      }
      const applyRename = this.db.prepare(
        `UPDATE assets
         SET rel_path = ?,
             title = ?,
             container_code = ?,
             container_label = ?,
             semantic_role = ?,
             mtime_ms = COALESCE(?, mtime_ms),
             fs_ino = COALESCE(?, fs_ino),
             last_seen_at = ?
         WHERE asset_id = ?`,
      );
      for (const item of entries) {
        applyRename.run(
          item.newRelPath,
          item.newTitle,
          item.containerCode,
          item.containerLabel,
          item.semanticRole,
          typeof item.mtimeMs === 'number' ? item.mtimeMs : null,
          typeof item.fsIno === 'string' ? item.fsIno : null,
          now,
          item.assetId,
        );
      }
      this.owner.appendActivity({
        actor: 'user',
        action: 'rename_vault_asset',
        targetId: entries[0].assetId,
        payload: { count: entries.length, newRelPath: entries[0].newRelPath },
      });
    });
  }

  documentTrash(): RemovedDocument[] {
    return this.owner.getSetting<RemovedDocument[]>('document_trash') ?? [];
  }

  clearDocumentTrash(ids: string[]): void {
    const selected = new Set(ids);
    this.owner.transaction(() => {
      const rows = this.documentTrash();
      for (const row of rows) {
        if (selected.has(row.assetId)) {
          row.cleared = true;
          row.removedAt = '';
          if (this.owner.getMode() === 'real' && !row.isInbox) {
            this.db.prepare("UPDATE assets SET body = '' WHERE asset_id = ? AND is_missing = 1").run(row.assetId);
          }
        }
      }
      this.owner.setSetting('document_trash', rows);
    });
  }

  restoreDocument(assetId: string, relPath: string, file?: Pick<PersistedAssetRecord, 'body' | 'mtimeMs' | 'sizeBytes' | 'fsIno' | 'fingerprint'>): WorkbenchDoc {
    return this.owner.transaction(() => {
      const rows = this.documentTrash();
      if (!rows.some(r => r.assetId === assetId)) throw new StorageError('NOT_REMOVED', '记录已变化，请刷新。');
      if (this.db.prepare('SELECT 1 FROM assets WHERE rel_path = ? AND asset_id != ?').get(relPath, assetId)) {
        throw new StorageError('FILE_CONFLICT', '此路径已关联另一份文档，不能覆盖。');
      }
      this.db.prepare('UPDATE assets SET is_missing = 0, rel_path = ? WHERE asset_id = ?').run(relPath, assetId);
      if (file) {
        this.db.prepare(`UPDATE assets SET body=?, mtime_ms=?, size_bytes=?, fs_ino=?, fingerprint=? WHERE asset_id=?`)
          .run(file.body, file.mtimeMs, file.sizeBytes, file.fsIno, file.fingerprint, assetId);
      }
      this.owner.setSetting('document_trash', rows.filter(r => r.assetId !== assetId));
      this.owner.appendActivity({ actor: 'user', action: 'restore_document', targetId: assetId });
      return this.listDocs(true, [assetId])[0];
    });
  }

  markAssetMissing(assetId: string, removal: RemovedDocument, identity?: { fsIno: string; fingerprint: string }): void {
    this.owner.ensureOpen();
    const now = new Date().toISOString();
    this.owner.transaction(() => {
      const rows = this.documentTrash();
      if (rows.some(row => row.assetId === assetId)) throw new StorageError('ALREADY_REMOVED', '文档已移除。');
      this.owner.setSetting('document_trash', [removal, ...rows]);
      if (identity) {
        this.db.prepare('UPDATE assets SET fs_ino = ?, fingerprint = ? WHERE asset_id = ?')
          .run(identity.fsIno, identity.fingerprint, assetId);
      }
      this.db
        .prepare('UPDATE assets SET is_missing = 1, last_seen_at = ? WHERE asset_id = ?')
        .run(now, assetId);
      this.owner.appendActivity({
        actor: 'user',
        action: 'trash_vault_doc',
        targetId: assetId,
      });
    });
  }

  upsertAssetState(input: {
    assetId: string;
    readStatus: AssetStateRecord['readStatus'];
    readPosition?: string | null;
    importance?: AssetStateRecord['importance'];
    temperature?: AssetStateRecord['temperature'];
  }): AssetStateRecord {
    this.owner.ensureOpen();
    const now = new Date().toISOString();
    const record: AssetStateRecord = {
      assetId: input.assetId,
      readStatus: input.readStatus,
      readPosition: input.readPosition ?? null,
      importance: input.importance ?? 'normal',
      temperature: input.temperature ?? 'normal',
      updatedAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO asset_state(asset_id, read_status, read_position, importance, temperature, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(asset_id) DO UPDATE SET
           read_status = excluded.read_status,
           read_position = excluded.read_position,
           importance = excluded.importance,
           temperature = excluded.temperature,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.assetId,
        record.readStatus,
        record.readPosition,
        record.importance,
        record.temperature,
        record.updatedAt,
      );

    return record;
  }

  getAssetState(assetId: string): AssetStateRecord | null {
    this.owner.ensureOpen();
    const row = this.db
      .prepare(
        `SELECT asset_id, read_status, read_position, importance, temperature, updated_at
         FROM asset_state WHERE asset_id = ?`,
      )
      .get(assetId) as
      | {
          asset_id: string;
          read_status: AssetStateRecord['readStatus'];
          read_position: string | null;
          importance: AssetStateRecord['importance'];
          temperature: AssetStateRecord['temperature'];
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      assetId: row.asset_id,
      readStatus: row.read_status,
      readPosition: row.read_position,
      importance: row.importance,
      temperature: row.temperature,
      updatedAt: row.updated_at,
    };
  }
}
