import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { WorkspaceStore } from '../../dist/core/workspace/store.js';
import assert from 'node:assert/strict';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-catalog-'));
const s = new WorkspaceStore();
const file = (i) => path.join(dir, 'notes', 'test' + i + '.md');
fs.mkdirSync(path.dirname(file(0)));
try {
  let count = 0;
  for (const n of [100, 500, 1000]) {
    while (count < n) {
      fs.writeFileSync(file(count), 'sample' + count + '\n' + '测试笔记内容。'.repeat(390));
      count++;
    }
    s.open(dir);
    const db = s.getIndexDb(),
      orig = db.upsertDocument.bind(db);
    let rows = 0;
    db.replaceAllDocuments = () => assert.fail('unexpected full rewrite');
    db.upsertDocument = (d) => {
      rows++;
      orig(d);
    };
    fs.writeFileSync(file(0), 'changed ' + n);
    const start = performance.now();
    const change = await s.syncInBackground(['notes/test0.md']);
    const ms = performance.now() - start;
    const snapshot = s.getWorkbenchSnapshot(false);
    const delta = s.getCatalogUpdate(change.event.updatedIds);
    assert.equal(rows, 1);
    assert.equal(delta.docs.length, 1);
    assert.ok(snapshot.docs.every((d) => !d.body));
    console.log({
      n,
      rows,
      ms: Math.round(ms),
      snapshotBytes: Buffer.byteLength(JSON.stringify(snapshot)),
      deltaBytes: Buffer.byteLength(JSON.stringify(delta)),
    });
    s.close();
  }
} finally {
  s.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
