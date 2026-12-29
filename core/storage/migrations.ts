import type { DatabaseSync } from 'node:sqlite';
import type { WorkspaceMode } from '../../contracts';
import { normalizePriority } from '../modules/tasks/rules';
import { StorageError } from './errors';
import crypto from 'node:crypto';

export const DATA_SCHEMA_VERSION = 14;

export function checkVersion(db: DatabaseSync) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workspace_meta'").get()) return;
  const row = db.prepare("SELECT value FROM workspace_meta WHERE key='schema_version'").get();
  const v = Number(row?.value ?? 0);
  if (!Number.isSafeInteger(v) || v < 0 || v > DATA_SCHEMA_VERSION) {
    throw new StorageError('DATA_DB_SCHEMA_TOO_NEW', '业务库版本不兼容，请升级后再打开。');
  }
  return v;
}

export function migrate(
  db: DatabaseSync,
  initialMode: WorkspaceMode,
  getMetaValue: (key: string) => string | null,
  setMetaValue: (key: string, value: string, now: string) => void,
) {
  checkVersion(db);
  db.exec(`
      CREATE TABLE IF NOT EXISTS workspace_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kv_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS asset_state (
        asset_id TEXT PRIMARY KEY,
        read_status TEXT NOT NULL DEFAULT 'unknown',
        read_position TEXT,
        importance TEXT NOT NULL DEFAULT 'normal',
        temperature TEXT NOT NULL DEFAULT 'normal',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS activity_log (
        event_id TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target_id TEXT,
        payload_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_log(created_at DESC);

      CREATE TABLE IF NOT EXISTS assets (
        asset_id TEXT PRIMARY KEY,
        rel_path TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        container_code TEXT NOT NULL,
        container_label TEXT NOT NULL DEFAULT '',
        semantic_role TEXT NOT NULL DEFAULT 'custom',
        file_type_code TEXT NOT NULL DEFAULT 'md',
        size_bytes INTEGER NOT NULL DEFAULT 0,
        mtime_ms INTEGER NOT NULL DEFAULT 0,
        fingerprint TEXT NOT NULL DEFAULT '',
        fs_ino TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        is_inbox INTEGER NOT NULL DEFAULT 0,
        is_missing INTEGER NOT NULL DEFAULT 0,
        capture_request_id TEXT NOT NULL DEFAULT '',
        capture_kind TEXT NOT NULL DEFAULT '',
        capture_url TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        display_time_hint TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_assets_container ON assets(container_code);
      CREATE INDEX IF NOT EXISTS idx_assets_missing ON assets(is_missing);
      CREATE INDEX IF NOT EXISTS idx_assets_capture_req ON assets(capture_request_id) WHERE capture_request_id <> '';
      CREATE INDEX IF NOT EXISTS idx_assets_sort_order ON assets(sort_order);
      CREATE INDEX IF NOT EXISTS idx_assets_active_order ON assets(is_missing, sort_order ASC, first_seen_at DESC, mtime_ms DESC);

      CREATE TABLE IF NOT EXISTS todos (
        task_id TEXT PRIMARY KEY,
        parent_id TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL DEFAULT '',
        done INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        priority TEXT NOT NULL DEFAULT 'P2',
        description TEXT NOT NULL DEFAULT '',
        start_date TEXT NOT NULL DEFAULT '',
        due_date TEXT NOT NULL DEFAULT '',
        project_name TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        reminder_at TEXT NOT NULL DEFAULT '',
        reminder_notified_for TEXT NOT NULL DEFAULT '',
        completed_at TEXT NOT NULL DEFAULT '',
        cancelled_at TEXT NOT NULL DEFAULT '',
        deleted_at TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS todo_subtasks (
        subtask_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES todos(task_id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_subtasks_task ON todo_subtasks(task_id);

      CREATE TABLE IF NOT EXISTS reviews (
        review_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category_code TEXT NOT NULL DEFAULT 'knowledge',
        suggestion TEXT NOT NULL,
        evidence TEXT NOT NULL,
        before_text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS briefs (
        brief_id TEXT PRIMARY KEY,
        date_label TEXT NOT NULL,
        short_date TEXT NOT NULL,
        title TEXT NOT NULL,
        sub_label TEXT NOT NULL,
        body_html TEXT NOT NULL,
        is_today INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS artifacts (
        artifact_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL,
        icon_name TEXT NOT NULL,
        tone_code TEXT NOT NULL DEFAULT 'sage',
        target_doc_id TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS reflections (
        question_id TEXT PRIMARY KEY,
        tag TEXT NOT NULL,
        question_text TEXT NOT NULL,
        answer_text TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
    `);

  // Backwards-compatible column migration for v2/v12 reviews/artifacts tables if upgrading in-place.
  const reviewCols = (db.prepare('PRAGMA table_info(reviews)').all() as Array<{ name: string }>).map(
    (c) => c.name,
  );
  if (!reviewCols.includes('category_code')) {
    db.exec("ALTER TABLE reviews ADD COLUMN category_code TEXT NOT NULL DEFAULT 'knowledge'");
  }
  const addReviewCol = (col: string, def: string) => {
    if (!reviewCols.includes(col)) db.exec(`ALTER TABLE reviews ADD COLUMN ${col} ${def}`);
  };
  addReviewCol('run_id', "TEXT NOT NULL DEFAULT ''");
  addReviewCol('action_id', "TEXT NOT NULL DEFAULT ''");
  addReviewCol('operation', "TEXT NOT NULL DEFAULT 'general'");
  addReviewCol('target_path', "TEXT NOT NULL DEFAULT ''");
  addReviewCol('target_section', "TEXT NOT NULL DEFAULT ''");
  addReviewCol('expected_version', "TEXT NOT NULL DEFAULT ''");
  addReviewCol('impact_scope', "TEXT NOT NULL DEFAULT ''");
  addReviewCol('payload_json', "TEXT NOT NULL DEFAULT '{}'");
  addReviewCol('edited_suggestion', "TEXT NOT NULL DEFAULT ''");
  addReviewCol('dedupe_key', "TEXT NOT NULL DEFAULT ''");
  addReviewCol('rollback_json', "TEXT NOT NULL DEFAULT ''");
  addReviewCol('decision_note', "TEXT NOT NULL DEFAULT ''");
  addReviewCol('decided_at', "TEXT NOT NULL DEFAULT ''");
  addReviewCol('applied_at', "TEXT NOT NULL DEFAULT ''");
  addReviewCol('created_at', "TEXT NOT NULL DEFAULT ''");
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_action_id ON reviews(action_id) WHERE action_id <> '';
    CREATE INDEX IF NOT EXISTS idx_reviews_status ON reviews(status);
    CREATE INDEX IF NOT EXISTS idx_reviews_dedupe_key ON reviews(dedupe_key) WHERE dedupe_key <> '';
  `);

  const artCols = (db.prepare('PRAGMA table_info(artifacts)').all() as Array<{ name: string }>).map(
    (c) => c.name,
  );
  if (!artCols.includes('tone_code')) {
    db.exec("ALTER TABLE artifacts ADD COLUMN tone_code TEXT NOT NULL DEFAULT 'sage'");
  }
  const addArtCol = (col: string, def: string) => {
    if (!artCols.includes(col)) db.exec(`ALTER TABLE artifacts ADD COLUMN ${col} ${def}`);
  };
  addArtCol('run_id', "TEXT NOT NULL DEFAULT ''");
  addArtCol('source_ids_json', "TEXT NOT NULL DEFAULT '[]'");
  addArtCol('rel_path', "TEXT NOT NULL DEFAULT ''");
  addArtCol('is_agent_generated', 'INTEGER NOT NULL DEFAULT 1');
  addArtCol('created_at', "TEXT NOT NULL DEFAULT ''");

  // Schema v12: Dream runs, incremental processing ledger, prompt cards & capture digests
  db.exec(`
    CREATE TABLE IF NOT EXISTS dream_runs (
      run_id TEXT PRIMARY KEY,
      attempt INTEGER NOT NULL DEFAULT 1,
      actor TEXT NOT NULL DEFAULT 'agent',
      status TEXT NOT NULL DEFAULT 'completed',
      summary TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      source_versions_json TEXT NOT NULL DEFAULT '{}',
      processed_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      artifact_count INTEGER NOT NULL DEFAULT 0,
      proposal_count INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dream_processed_sources (
      source_id TEXT NOT NULL,
      skill_name TEXT NOT NULL,
      rule_version TEXT NOT NULL,
      source_version TEXT NOT NULL,
      run_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'succeeded',
      error_message TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id, skill_name, rule_version)
    );
    CREATE INDEX IF NOT EXISTS idx_dream_processed_status ON dream_processed_sources(status);

    CREATE TABLE IF NOT EXISTS dream_prompt_cards (
      question_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      context_hint TEXT NOT NULL DEFAULT '',
      answer_text TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS capture_digests (
      digest_id TEXT PRIMARY KEY,
      capture_asset_id TEXT NOT NULL,
      target_doc_path TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      diff_summary TEXT NOT NULL DEFAULT '',
      review_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending_review',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_capture_digests_asset ON capture_digests(capture_asset_id);
  `);

  // Schema v13 keeps goal state and its version history in the business database.
  db.exec(`
    CREATE TABLE IF NOT EXISTS goals (
      goal_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      stage TEXT NOT NULL,
      horizon TEXT NOT NULL,
      due_date TEXT NOT NULL,
      reason_doc_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS goal_history (
      goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      before_json TEXT,
      after_json TEXT NOT NULL,
      reason_doc_id TEXT NOT NULL,
      actor TEXT NOT NULL,
      changed_at TEXT NOT NULL,
      PRIMARY KEY (goal_id, version)
    );

    CREATE TABLE IF NOT EXISTS milestones (
      milestone_id TEXT PRIMARY KEY,
      goal_id TEXT REFERENCES goals(goal_id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      due_date TEXT NOT NULL,
      version INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_milestones_goal ON milestones(goal_id);

    CREATE TABLE IF NOT EXISTS goal_documents (
      goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL,
      PRIMARY KEY (goal_id, asset_id)
    );

    CREATE TABLE IF NOT EXISTS goal_tasks (
      goal_id TEXT NOT NULL REFERENCES goals(goal_id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES todos(task_id) ON DELETE CASCADE,
      PRIMARY KEY (goal_id, task_id)
    );

    CREATE TABLE IF NOT EXISTS goal_focus (
      goal_id TEXT PRIMARY KEY REFERENCES goals(goal_id) ON DELETE CASCADE,
      added_at TEXT NOT NULL
    );
  `);

  const assetCols = (db.prepare('PRAGMA table_info(assets)').all() as Array<{ name: string }>).map(
    (c) => c.name,
  );
  if (!assetCols.includes('fs_ino')) {
    db.exec("ALTER TABLE assets ADD COLUMN fs_ino TEXT NOT NULL DEFAULT ''");
  }
  if (!assetCols.includes('capture_request_id')) {
    db.exec("ALTER TABLE assets ADD COLUMN capture_request_id TEXT NOT NULL DEFAULT ''");
  }
  if (!assetCols.includes('capture_kind')) {
    db.exec("ALTER TABLE assets ADD COLUMN capture_kind TEXT NOT NULL DEFAULT ''");
  }
  if (!assetCols.includes('capture_url')) {
    db.exec("ALTER TABLE assets ADD COLUMN capture_url TEXT NOT NULL DEFAULT ''");
  }
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_assets_capture_req ON assets(capture_request_id) WHERE capture_request_id <> ''",
  );

  const todoCols = (db.prepare('PRAGMA table_info(todos)').all() as Array<{ name: string }>).map(
    (c) => c.name,
  );
  if (!todoCols.includes('status')) {
    db.exec("ALTER TABLE todos ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
    db.exec("UPDATE todos SET status = 'done' WHERE done = 1");
  }
  if (!todoCols.includes('tags_json')) {
    db.exec("ALTER TABLE todos ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!todoCols.includes('reminder_at')) {
    db.exec("ALTER TABLE todos ADD COLUMN reminder_at TEXT NOT NULL DEFAULT ''");
  }
  if (!todoCols.includes('reminder_notified_for')) {
    db.exec("ALTER TABLE todos ADD COLUMN reminder_notified_for TEXT NOT NULL DEFAULT ''");
  }
  if (!todoCols.includes('completed_at')) {
    db.exec("ALTER TABLE todos ADD COLUMN completed_at TEXT NOT NULL DEFAULT ''");
  }
  if (!todoCols.includes('cancelled_at')) {
    db.exec("ALTER TABLE todos ADD COLUMN cancelled_at TEXT NOT NULL DEFAULT ''");
  }
  if (!todoCols.includes('start_date')) {
    db.exec("ALTER TABLE todos ADD COLUMN start_date TEXT NOT NULL DEFAULT ''");
  }
  if (!todoCols.includes('project_name')) {
    db.exec("ALTER TABLE todos ADD COLUMN project_name TEXT NOT NULL DEFAULT ''");
  }
  if (!todoCols.includes('priority')) {
    db.exec("ALTER TABLE todos ADD COLUMN priority TEXT NOT NULL DEFAULT 'P2'");
  }
  if (!todoCols.includes('deleted_at')) {
    db.exec("ALTER TABLE todos ADD COLUMN deleted_at TEXT NOT NULL DEFAULT ''");
  }
  if (!todoCols.includes('parent_id')) {
    db.exec("ALTER TABLE todos ADD COLUMN parent_id TEXT NOT NULL DEFAULT ''");
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_todos_deleted ON todos(deleted_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_todos_parent ON todos(parent_id)');

  if (!todoCols.includes('revision'))
    db.exec('ALTER TABLE todos ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
  if (!todoCols.includes('project_id'))
    db.exec("ALTER TABLE todos ADD COLUMN project_id TEXT NOT NULL DEFAULT ''");
  db.exec(`
      CREATE TRIGGER IF NOT EXISTS bump_task_revision AFTER UPDATE ON todos
      WHEN NEW.revision = OLD.revision
      BEGIN UPDATE todos SET revision=OLD.revision+1 WHERE task_id=NEW.task_id; END;
      CREATE TABLE IF NOT EXISTS command_receipts (
        request_id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL
      );
    `);

  // Schema v10 migration: unify legacy todo_subtasks rows into first-class todos(parent_id)
  const legacySubs = db
    .prepare(
      `SELECT s.subtask_id, s.task_id, s.title, s.done, s.sort_order, s.created_at, s.updated_at,
                p.priority AS parent_priority, p.project_name AS parent_project, p.deleted_at AS parent_deleted_at
         FROM todo_subtasks s
         JOIN todos p ON p.task_id = s.task_id`,
    )
    .all() as Array<{
    subtask_id: string;
    task_id: string;
    title: string;
    done: number;
    sort_order: number;
    created_at: string;
    updated_at: string;
    parent_priority: string;
    parent_project: string;
    parent_deleted_at: string;
  }>;
  if (legacySubs.length > 0) {
    const insMigrated = db.prepare(
      `INSERT INTO todos(
           task_id, parent_id, title, subtitle, done, status, priority, description, start_date, due_date, project_name,
           tags_json, reminder_at, reminder_notified_for, completed_at, cancelled_at, deleted_at,
           sort_order, created_at, updated_at
         ) VALUES (?, ?, ?, '', ?, ?, ?, '', '', '', ?, '[]', '', '', ?, '', ?, ?, ?, ?)`,
    );
    db.exec('SAVEPOINT legacy_tasks');
    try {
      for (const s of legacySubs) {
        const isDone = s.done === 1 ? 1 : 0;
        insMigrated.run(
          s.subtask_id,
          s.task_id,
          s.title,
          isDone,
          isDone ? 'done' : 'active',
          normalizePriority(s.parent_priority),
          s.parent_project || '',
          isDone ? s.updated_at : '',
          s.parent_deleted_at || '',
          Number(s.sort_order) || 10,
          s.created_at,
          s.updated_at,
        );
      }
      db.exec('DELETE FROM todo_subtasks');
      db.exec('RELEASE legacy_tasks');
    } catch (err) {
      try {
        db.exec('ROLLBACK TO legacy_tasks');
      } catch {
        // Ignore rollback error.
      }
      throw err;
    }
  }

  const now = new Date().toISOString();
  const existingId = getMetaValue('workspace_id');
  if (!existingId) {
    setMetaValue('workspace_id', `ws_${crypto.randomUUID()}`, now);
    setMetaValue('created_at', now, now);
    setMetaValue('workspace_mode', initialMode, now);
  }

  const existingVersion = Number(getMetaValue('schema_version') ?? '0');
  if (existingVersion > DATA_SCHEMA_VERSION) {
    throw new StorageError(
      'DATA_DB_SCHEMA_TOO_NEW',
      `业务库版本 (v${existingVersion}) 高于当前程序支持版本 (v${DATA_SCHEMA_VERSION})，请升级 OneArk 后再打开。`,
    );
  }
  if (existingVersion < DATA_SCHEMA_VERSION) {
    setMetaValue('schema_version', String(DATA_SCHEMA_VERSION), now);
  }
  if (!getMetaValue('workspace_mode')) {
    setMetaValue('workspace_mode', initialMode, now);
  }
  setMetaValue('last_opened_at', now, now);
}
