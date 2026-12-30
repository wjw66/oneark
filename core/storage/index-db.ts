import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FileTypeCode, IndexDbHealth, SearchMatchField } from '../types';
import { extractSearchableText } from '../vault/scanner';
import { StorageError } from './data-db';

export const INDEX_SCHEMA_VERSION = 1;
export const INDEX_TOKENIZER_STRATEGY = 'fts5-trigram+short-like';

export interface IndexedDocumentInput {
  assetId: string;
  relPath: string;
  title: string;
  fileType: string;
  category?: string;
  sizeBytes?: number;
  mtimeMs?: number;
  contentHash?: string | null;
  body?: string;
}

export interface SearchHit {
  assetId: string;
  relPath: string;
  title: string;
  fileType: string;
  category: string;
  matchedField: SearchMatchField;
  snippet: string;
}

export function splitSearchTerms(rawQuery: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const part of rawQuery.trim().split(/\s+/)) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(clean);
    if (terms.length >= 6) break;
  }
  return terms;
}

function buildSnippet(body: string, terms: string[]): string {
  if (!body) return '';
  const compact = body.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  const lower = compact.toLowerCase();
  let bestIdx = -1;
  let bestLen = 0;
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx >= 0 && (bestIdx < 0 || idx < bestIdx)) {
      bestIdx = idx;
      bestLen = term.length;
    }
  }
  if (bestIdx < 0) return '';
  const start = Math.max(0, bestIdx - 28);
  const end = Math.min(compact.length, bestIdx + bestLen + 56);
  return `${start > 0 ? '…' : ''}${compact.slice(start, end)}${end < compact.length ? '…' : ''}`;
}

function detectMatchedField(title: string, relPath: string, terms: string[]): SearchMatchField {
  const lowerTitle = title.toLowerCase();
  if (terms.some((t) => lowerTitle.includes(t.toLowerCase()))) return 'title';
  const lowerPath = relPath.toLowerCase();
  if (terms.some((t) => lowerPath.includes(t.toLowerCase()))) return 'path';
  return 'body';
}

function removeDbFiles(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

function escapeFtsPhrase(query: string): string {
  return `"${query.replaceAll('"', '""')}"`;
}

function escapeLikePattern(query: string): string {
  return `%${query.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
}

export class IndexDb {
  readonly dbPath: string;
  readonly workspaceId: string;
  private db!: DatabaseSync;
  private closed = false;
  rebuiltOnOpen = false;
  rebuildReason: string | null = null;

  constructor(dbPath: string, workspaceId: string, private readonly options: { existingOnly?: boolean } = {}) {
    this.dbPath = dbPath;
    this.workspaceId = workspaceId;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.openOrRebuild();
  }

  private openOrRebuild(): void {
    const existed = fs.existsSync(this.dbPath);
    if (!existed) {
      this.createFresh('missing');
      return;
    }

    let candidate: DatabaseSync | null = null;
    try {
      candidate = new DatabaseSync(this.dbPath);
      const checkRow = candidate.prepare('PRAGMA quick_check(1)').get() as
        | { quick_check?: string }
        | undefined;
      if (checkRow?.quick_check !== 'ok') {
        candidate.close();
        this.createFresh('corrupted');
        return;
      }

      const hasMeta = candidate
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'index_meta'")
        .get();
      if (!hasMeta) {
        candidate.close();
        this.createFresh('missing-schema');
        return;
      }

      const metaRows = candidate.prepare('SELECT key, value FROM index_meta').all() as Array<{
        key: string;
        value: string;
      }>;
      const meta = new Map(metaRows.map((r) => [r.key, r.value]));
      if (
        Number(meta.get('index_schema_version') ?? '0') !== INDEX_SCHEMA_VERSION ||
        meta.get('workspace_id') !== this.workspaceId
      ) {
        candidate.close();
        this.createFresh('schema-or-workspace-mismatch');
        return;
      }

      candidate.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 5000;
      `);
      this.db = candidate;
      this.rebuiltOnOpen = false;
      this.rebuildReason = null;
    } catch {
      try {
        candidate?.close();
      } catch {
        // Ignore close failure on corrupted handle.
      }
      this.createFresh('open-error');
    }
  }

  private createFresh(reason: string): void {
    if (this.options.existingOnly) throw new StorageError('INDEX_NOT_READY', '搜索索引不可用，请在桌面端恢复后重试。');
    removeDbFiles(this.dbPath);
    const now = new Date().toISOString();
    try {
      const fresh = new DatabaseSync(this.dbPath);
      fresh.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 5000;

        CREATE TABLE index_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE docs_index (
          asset_id TEXT PRIMARY KEY,
          rel_path TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          file_type TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'unknown',
          size_bytes INTEGER NOT NULL DEFAULT 0,
          mtime_ms INTEGER NOT NULL DEFAULT 0,
          content_hash TEXT,
          body TEXT NOT NULL DEFAULT '',
          indexed_at TEXT NOT NULL
        );

        CREATE VIRTUAL TABLE fts_trigram USING fts5(
          asset_id UNINDEXED,
          rel_path,
          title,
          body,
          tokenize='trigram'
        );
      `);

      const ins = fresh.prepare('INSERT INTO index_meta(key, value) VALUES (?, ?)');
      ins.run('index_schema_version', String(INDEX_SCHEMA_VERSION));
      ins.run('workspace_id', this.workspaceId);
      ins.run('last_rebuilt_at', now);
      ins.run('tokenizer_strategy', INDEX_TOKENIZER_STRATEGY);

      this.db = fresh;
      this.closed = false;
      this.rebuiltOnOpen = true;
      this.rebuildReason = reason;
    } catch (err) {
      throw new StorageError(
        'INDEX_DB_INIT_FAILED',
        `初始化检索库失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new StorageError('INDEX_DB_CLOSED', '检索库连接已关闭');
    }
  }

  isClosed(): boolean {
    return this.closed;
  }

  rebuild(reason = 'manual'): void {
    if (!this.closed) {
      try {
        this.db.close();
      } catch {
        // Ignore close error before rebuild.
      }
      this.closed = true;
    }
    this.createFresh(reason);
  }

  replaceAllDocuments(docs: IndexedDocumentInput[]): void {
    this.ensureOpen();
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM docs_index; DELETE FROM fts_trigram;');
      const insDoc = this.db.prepare(
        `INSERT INTO docs_index(
           asset_id, rel_path, title, file_type, category, size_bytes, mtime_ms, content_hash, body, indexed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insFts = this.db.prepare(
        'INSERT INTO fts_trigram(asset_id, rel_path, title, body) VALUES (?, ?, ?, ?)',
      );
      for (const doc of docs) {
        const body = extractSearchableText(doc.fileType as FileTypeCode, doc.body ?? '');
        insDoc.run(
          doc.assetId,
          doc.relPath,
          doc.title,
          doc.fileType,
          doc.category ?? 'unknown',
          doc.sizeBytes ?? 0,
          doc.mtimeMs ?? 0,
          doc.contentHash ?? null,
          body,
          now,
        );
        insFts.run(doc.assetId, doc.relPath, doc.title, body);
      }
      this.db.exec('COMMIT');
      try {
        this.db.exec('PRAGMA wal_checkpoint(PASSIVE)');
      } catch {
        // Non-fatal background checkpoint hint after bulk index rebuild.
      }
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  applyChanges(removeIds: string[], changed: IndexedDocumentInput[]) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const id of removeIds) this.removeDocument(id);
      for (const item of changed) this.upsertDocument(item);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  deleteDocument(id: string): void {
    this.applyChanges([id], []);
  }

  private removeDocument(id: string): void {
    this.ensureOpen();
    this.db.prepare('DELETE FROM fts_trigram WHERE asset_id = ?').run(id);
    this.db.prepare('DELETE FROM docs_index WHERE asset_id = ?').run(id);
  }

  upsertDocument(doc: IndexedDocumentInput): void {
    this.ensureOpen();
    const now = new Date().toISOString();
    const body = extractSearchableText(doc.fileType as FileTypeCode, doc.body ?? '');
    const category = doc.category ?? 'unknown';

    this.db.exec('SAVEPOINT document_write');
    try {
      const stale = this.db
        .prepare('SELECT asset_id FROM docs_index WHERE rel_path = ? AND asset_id != ?')
        .all(doc.relPath, doc.assetId) as Array<{ asset_id: string }>;
      for (const row of stale) {
        this.removeDocument(row.asset_id);
      }
      const existed = Boolean(
        this.db.prepare('SELECT 1 FROM docs_index WHERE asset_id = ?').get(doc.assetId),
      );
      this.db
        .prepare(
          `INSERT INTO docs_index(
             asset_id, rel_path, title, file_type, category, size_bytes, mtime_ms, content_hash, body, indexed_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(asset_id) DO UPDATE SET
             rel_path = excluded.rel_path,
             title = excluded.title,
             file_type = excluded.file_type,
             category = excluded.category,
             size_bytes = excluded.size_bytes,
             mtime_ms = excluded.mtime_ms,
             content_hash = excluded.content_hash,
             body = excluded.body,
             indexed_at = excluded.indexed_at`,
        )
        .run(
          doc.assetId,
          doc.relPath,
          doc.title,
          doc.fileType,
          category,
          doc.sizeBytes ?? 0,
          doc.mtimeMs ?? 0,
          doc.contentHash ?? null,
          body,
          now,
        );

      if (existed) {
        this.db.prepare('DELETE FROM fts_trigram WHERE asset_id = ?').run(doc.assetId);
      }
      this.db
        .prepare('INSERT INTO fts_trigram(asset_id, rel_path, title, body) VALUES (?, ?, ?, ?)')
        .run(doc.assetId, doc.relPath, doc.title, body);

      this.db.exec('RELEASE document_write');
    } catch (err) {
      this.db.exec('ROLLBACK TO document_write; RELEASE document_write');
      throw err;
    }
  }

  private findIdsForTerm(term: string): Set<string> {
    if ([...term].length >= 3) {
      const rows = this.db
        .prepare(
          `SELECT DISTINCT d.asset_id
           FROM fts_trigram f
           JOIN docs_index d ON d.asset_id = f.asset_id
           WHERE fts_trigram MATCH ?`,
        )
        .all(escapeFtsPhrase(term)) as Array<{ asset_id: string }>;
      return new Set(rows.map((r) => r.asset_id));
    }

    const pattern = escapeLikePattern(term);
    const rows = this.db
      .prepare(
        `SELECT asset_id
         FROM docs_index
         WHERE title LIKE ? ESCAPE '\\'
            OR rel_path LIKE ? ESCAPE '\\'
            OR body LIKE ? ESCAPE '\\'`,
      )
      .all(pattern, pattern, pattern) as Array<{ asset_id: string }>;
    return new Set(rows.map((r) => r.asset_id));
  }

  search(rawQuery: string, limit = 200, accept?: (id: string, path: string) => boolean): SearchHit[] {
    this.ensureOpen();
    const terms = splitSearchTerms(rawQuery);
    if (terms.length === 0) return [];

    let matchedIds: Set<string> | null = null;
    for (const term of terms) {
      const termIds = this.findIdsForTerm(term);
      if (matchedIds === null) {
        matchedIds = termIds;
      } else {
        for (const id of matchedIds) {
          if (!termIds.has(id)) matchedIds.delete(id);
        }
      }
      if (matchedIds.size === 0) return [];
    }

    if (!matchedIds || matchedIds.size === 0) return [];
    const idList = [...matchedIds];
    const rows: Array<{
      asset_id: string;
      rel_path: string;
      title: string;
      file_type: string;
      category: string;
      mtime_ms: number;
    }> = [];
    const CHUNK_SIZE = 400;
    for (let i = 0; i < idList.length; i += CHUNK_SIZE) {
      const slice = idList.slice(i, i + CHUNK_SIZE);
      const placeholders = slice.map(() => '?').join(',');
      const chunkRows = this.db
        .prepare(
          `SELECT asset_id, rel_path, title, file_type, category, mtime_ms
           FROM docs_index
           WHERE asset_id IN (${placeholders})`,
        )
        .all(...slice) as typeof rows;
      rows.push(...chunkRows);
    }

    const fieldRank: Record<SearchMatchField, number> = { title: 0, path: 1, body: 2 };
    const hits = rows
      .filter((r) => !accept || accept(r.asset_id, r.rel_path))
      .map((r) => {
        const matchedField = detectMatchedField(r.title, r.rel_path, terms);
        return {
          assetId: r.asset_id,
          relPath: r.rel_path,
          title: r.title,
          fileType: r.file_type,
          category: r.category,
          matchedField,
          mtimeMs: Number(r.mtime_ms || 0),
        };
      });

    hits.sort((a, b) => {
      const fDiff = fieldRank[a.matchedField] - fieldRank[b.matchedField];
      if (fDiff !== 0) return fDiff;
      return b.mtimeMs - a.mtimeMs;
    });

    const selected = hits.slice(0, limit);
    const bodyFocusedIds = selected.filter((h) => h.matchedField === 'body' || terms.length > 0).map((h) => h.assetId);
    const primaryTerm = terms[0] ?? '';
    const bodies = bodyFocusedIds.length
      ? (this.db
          .prepare(
            `SELECT asset_id,
                    CASE
                      WHEN length(body) <= 4096 THEN body
                      WHEN instr(lower(body), lower(?)) > 0 THEN
                        (CASE WHEN instr(lower(body), lower(?)) > 120 THEN '… ' ELSE '' END) ||
                        substr(body, max(1, instr(lower(body), lower(?)) - 120), 360) ||
                        (CASE WHEN instr(lower(body), lower(?)) + 240 < length(body) THEN ' …' ELSE '' END)
                      ELSE substr(body, 1, 4096)
                    END AS body_slice
             FROM docs_index
             WHERE asset_id IN (SELECT value FROM json_each(?))`,
          )
          .all(primaryTerm, primaryTerm, primaryTerm, primaryTerm, JSON.stringify(bodyFocusedIds)) as Array<{
          asset_id: string;
          body_slice: string;
        }>)
      : [];
    const snippets = new Map(bodies.map((row) => [row.asset_id, buildSnippet(row.body_slice, terms)]));
    return selected.map(({ mtimeMs: _m, ...hit }) => ({ ...hit, snippet: snippets.get(hit.assetId) ?? '' }));
  }

  getHealth(): IndexDbHealth {
    this.ensureOpen();
    const docRow = this.db.prepare('SELECT COUNT(*) AS c FROM docs_index').get() as {
      c?: number;
    };
    const metaRows = this.db.prepare('SELECT key, value FROM index_meta').all() as Array<{
      key: string;
      value: string;
    }>;
    const meta = new Map(metaRows.map((r) => [r.key, r.value]));
    const sizeBytes = fs.existsSync(this.dbPath) ? fs.statSync(this.dbPath).size : 0;

    return {
      path: this.dbPath,
      schemaVersion: Number(meta.get('index_schema_version') ?? INDEX_SCHEMA_VERSION),
      sizeBytes,
      docCount: Number(docRow?.c ?? 0),
      rebuiltOnOpen: this.rebuiltOnOpen,
      rebuildReason: this.rebuildReason,
      lastRebuiltAt: meta.get('last_rebuilt_at') ?? '',
      tokenizerStrategy: meta.get('tokenizer_strategy') ?? INDEX_TOKENIZER_STRATEGY,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {
      // Ignore already-closed handle.
    }
  }
}
