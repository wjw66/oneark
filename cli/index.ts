// Local operator tool. Never expose the --apply capability to a model host.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DataDb } from '../core/storage/data-db';
import { checkVersion, DATA_SCHEMA_VERSION } from '../core/storage/migrations';
import { executeTask } from '../core/modules/tasks/service';
import { exportGitState, importGitState } from '../core/modules/sync/git-state';

function main() {
  const [dir, op, consent] = process.argv.slice(2);
  if (dir && op === 'export-state') return exportGitState(dir);
  if (dir && op === 'import-state') {
    if (consent !== '--apply') throw Error('导入会更新本机业务库，请核对快照后显式传入 --apply');
    return importGitState(dir);
  }
  if (!dir || !['status', 'create-todo', 'update-todo'].includes(op))
    throw Error('Expected vault and status/create-todo/update-todo/export-state/import-state');
  const root = fs.realpathSync(dir);
  const file = path.join(root, '.ark', 'data.db');
  if (fs.realpathSync(file) !== file) throw Error('Workspace path mismatch');
  const read = new DatabaseSync(file, { readOnly: true });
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
  if (consent !== '--apply') throw Error('Explicit local --apply required');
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
