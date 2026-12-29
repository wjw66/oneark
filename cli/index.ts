// Local operator tool. Never expose the --apply capability to a model host.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DataDb } from '../core/storage/data-db';
import { checkVersion, DATA_SCHEMA_VERSION } from '../core/storage/migrations';
import { executeTask } from '../core/modules/tasks/service';
import { exportGitState, importGitState } from '../core/modules/sync/git-state';
import { claimDigestBatch, digestScheduleStatus, finishDigestBatch, setDigestSchedule, type InboxReceipt } from '../core/modules/dream/digest-schedule';
import { backupWorkspace, restoreWorkspace } from '../core/modules/sync/workspace-backup';
import {
  claimProjectDream,
  configureProjectDream,
  finishProjectDream,
  PROJECT_DREAM_TASKS,
  projectDreamStatus,
  type ProjectDreamTask,
  type ProjectReceipt,
} from '../core/modules/dream/project-schedule';
import { resolveVaultFilePath } from '../core/vault/path';

const DREAM_ACTIONS = ['dream-status', 'dream-configure', 'dream-claim', 'dream-finish', 'dream-release'] as const;
const LEGACY_DIGEST_ACTIONS: Record<string, (typeof DREAM_ACTIONS)[number]> = {
  'digest-status': 'dream-status',
  'digest-claim': 'dream-claim',
  'digest-finish': 'dream-finish',
  'digest-release': 'dream-release',
};

function readDreamReceipt(root: string, batch: string): unknown {
  if (!/^[a-f0-9-]{36}$/.test(batch)) throw Error('A batchId from dream-claim is required');
  const relative = '.ark/dream-receipts/' + batch + '.json';
  const file = resolveVaultFilePath(root, relative);
  const stat = fs.lstatSync(path.join(root, relative));
  if (!stat.isFile() || stat.size > 128 * 1024 || file !== path.join(root, relative)) throw Error('Invalid Dream receipt file');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function runDream(db: DataDb, root: string, op: string, args: string[]) {
  const [kind, project, batch, destination] = args;
  if (kind === 'inbox') {
    if (op === 'dream-configure') {
      if (project !== '--apply') throw Error('Inbox Dream configuration requires local --apply');
      if (batch !== undefined && batch !== 'on' && batch !== 'off') throw Error('Expected optional on/off');
      return setDigestSchedule(db, batch !== 'off');
    }
    if (op === 'dream-status') return digestScheduleStatus(db);
    if (op === 'dream-claim') return claimDigestBatch(db, root);
    if (!project) throw Error('A batchId from dream-claim is required');
    if (op === 'dream-finish' && args.length === 3 && batch === '--receipt') {
      return finishDigestBatch(db, root, project, false, new Date(), [], readDreamReceipt(root, project) as InboxReceipt);
    }
    return finishDigestBatch(db, root, project, op === 'dream-release', new Date(), args.slice(2));
  }
  if (!PROJECT_DREAM_TASKS.includes(kind as ProjectDreamTask) || !project) {
    throw Error('An explicit task kind and project directory are required');
  }
  const task = kind as ProjectDreamTask;
  if (op === 'dream-status') return projectDreamStatus(db, task, project);
  if (op === 'dream-configure') {
    if (batch !== '--apply') throw Error('Project Dream configuration requires local --apply');
    if (args.length > 4 && (args.length !== 6 || args[4] !== '--since')) throw Error('Expected --since YYYY-MM-DD');
    return configureProjectDream(db, root, task, project, destination, args[5]);
  }
  if (op === 'dream-claim') return claimProjectDream(db, root, task, project);
  if (!batch || !/^[a-f0-9-]{36}$/.test(batch)) throw Error('A batchId from dream-claim is required');
  if (op === 'dream-release') return finishProjectDream(db, root, task, project, batch);
  return finishProjectDream(db, root, task, project, batch, readDreamReceipt(root, batch) as ProjectReceipt);
}

function main() {
  const [dir, op, consent] = process.argv.slice(2);
  if (dir && op === 'export-state') return exportGitState(dir);
  if (dir && op === 'import-state') {
    if (consent !== '--apply') throw Error('导入会更新本机业务库，请核对快照后显式传入 --apply');
    return importGitState(dir);
  }
  if (dir && op === 'backup-workspace' && consent) return backupWorkspace(dir, consent);
  if (dir && op === 'restore-workspace' && consent) return restoreWorkspace(dir, consent);
  const allowed = ['status', 'create-todo', 'update-todo', ...DREAM_ACTIONS, ...Object.keys(LEGACY_DIGEST_ACTIONS)];
  if (!dir || !allowed.includes(op)) {
    throw Error('Expected vault and ' + allowed.join('/'));
  }
  const root = fs.realpathSync(dir);
  const file = path.join(root, '.ark', 'data.db');
  if (fs.realpathSync(file) !== file) throw Error('Workspace path mismatch');
  const read = new DatabaseSync(file, { readOnly: true });
  read.exec('PRAGMA busy_timeout = 5000');
  let workspaceId;
  try {
    const version = checkVersion(read);
    if (op !== 'status' && version !== DATA_SCHEMA_VERSION) throw Error('Upgrade in the desktop first');
    workspaceId = read.prepare("SELECT value FROM workspace_meta WHERE key='workspace_id'").get()?.value;
    if (!workspaceId) throw Error('Open this vault in OneArk first');
    if (op === 'status') return { workspaceId };
  } finally {
    read.close();
  }
  if ((DREAM_ACTIONS as readonly string[]).includes(op)) {
    const db = new DataDb(file);
    try { return runDream(db, root, op, process.argv.slice(4)); } finally { db.close(); }
  }
  if (consent !== '--apply') throw Error('Explicit local --apply required');
  if (op in LEGACY_DIGEST_ACTIONS) {
    const mapped = LEGACY_DIGEST_ACTIONS[op];
    const batchArgs = process.argv.slice(5);
    if ((op === 'digest-finish' || op === 'digest-release') && !batchArgs[0]) {
      throw Error('A batchId from digest-claim is required');
    }
    const db = new DataDb(file);
    try { return runDream(db, root, mapped, ['inbox', ...batchArgs]); } finally { db.close(); }
  }
  const { context, input } = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (context?.workspaceId !== workspaceId || !context.requestId)
    throw Error('Workspace or request ID mismatch');
  if (op === 'update-todo' && (!input.taskId || !Number.isSafeInteger(context.expectedVersion)))
    throw Error('Task ID and version required');
  const db = new DataDb(file);
  try {
    const result = executeTask(db, { ...context, actor: 'cli' }, op as 'create-todo' | 'update-todo', input);
    if ('taskId' in result) return { taskId: result.taskId, version: result.version };
    throw Error('Unexpected command result');
  } finally {
    db.close();
  }
}
try {
  console.log(JSON.stringify(main()));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Command failed');
  process.exitCode = 1;
}
