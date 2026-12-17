import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceStore } from '../../dist/core/workspace/store.js';

// Minimal valid 1x1 PNG
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('M2-02 US1: clipboard image capture writes atomically, enforces MIME guard, deduplicates & survives index rebuild', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-m2-02-img-'));
  const store = new WorkspaceStore();
  try {
    store.open(root, { mode: 'real' });

    // Unsupported MIME rejected cleanly
    assert.throws(
      () =>
        store.createQuickCapture({
          requestId: 'req-bad-mime',
          kind: 'image',
          imageDataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        }),
      (err) => err.code === 'UNSUPPORTED_IMAGE_MIME',
    );

    const first = store.createQuickCapture({
      requestId: 'req-img-01',
      kind: 'image',
      title: '架构草图截图',
      text: '白板草图：随手记与 Dream 归纳流',
      imageDataUrl: TINY_PNG_DATA_URL,
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.docs.length, 1);
    const imgDoc = first.docs[0];
    assert.equal(imgDoc.fileTypeCode, 'image');
    assert.equal(imgDoc.captureKind, 'image');
    assert.equal(imgDoc.isInbox, true);
    assert.ok(fs.existsSync(path.join(root, imgDoc.relPath)));

    // Media protocol can stream the pasted image
    const media = store.getDocMediaFile(imgDoc.assetId);
    assert.ok(media && media.mimeType === 'image/png');

    // Replay same requestId -> deduplicated, zero extra file
    const replay = store.createQuickCapture({
      requestId: 'req-img-01',
      kind: 'image',
      title: '架构草图截图',
      text: '白板草图：随手记与 Dream 归纳流',
      imageDataUrl: TINY_PNG_DATA_URL,
    });
    assert.equal(replay.deduplicated, true);
    assert.equal(replay.docs[0].assetId, imgDoc.assetId);

    // Delete index.db and rebuild -> pasted image & search caption survive
    store.close();
    fs.rmSync(path.join(root, '.ark', 'index.db'), { force: true });
    const reopened = new WorkspaceStore();
    reopened.open(root, { mode: 'real' });
    assert.ok(reopened.searchWorkbench('白板草图').docHits.some((h) => h.doc.assetId === imgDoc.assetId));
    reopened.close();
  } finally {
    try { store.close(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('M2-02 US2 & US3: capture_digest traceability keeps originals intact & maps 4-class memoryChangeType', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-m2-02-evo-'));
  fs.mkdirSync(path.join(root, '01-personal'), { recursive: true });
  fs.mkdirSync(path.join(root, '02-areas/tech'), { recursive: true });
  fs.writeFileSync(path.join(root, '01-personal/语义记忆.md'), '# 语义记忆\n\n## 核心判断\n\n旧判断。\n', 'utf8');
  fs.writeFileSync(path.join(root, '02-areas/tech/Agent架构笔记.md'), '# Agent 架构笔记\n\n汇总内容。\n', 'utf8');

  const store = new WorkspaceStore();
  try {
    store.open(root, { mode: 'real' });
    const wsId = store.getHealth().workspaceId;

    const cap = store.createQuickCapture({
      requestId: 'req-frag-01',
      kind: 'text',
      text: '交接复盘\n\n下一次从待验任务继续。',
    });
    const fragDoc = cap.docs[0];
    const snapshotDoc = store.getWorkbenchSnapshot(false).docs.find(d => d.assetId === fragDoc.assetId);
    assert.equal(snapshotDoc.body, '');
    assert.match(snapshotDoc.capturePreview, /下一次从待验任务继续/);
    const deltaDoc = store.getCatalogUpdate([fragDoc.assetId]).docs[0];
    assert.equal(deltaDoc.capturePreview, snapshotDoc.capturePreview);
    assert.equal(store.getWorkbenchSnapshot(false).docs.find(d => !d.isInbox).capturePreview, undefined);
    const fragAbs = path.join(root, fragDoc.relPath);
    const origFragBytes = fs.readFileSync(fragAbs, 'utf8');

    const ingest = store.ingestDreamHandoff({
      schemaVersion: 1,
      workspaceId: wsId,
      runId: 'run-m2-02',
      attempt: 1,
      outputs: [
        {
          kind: 'proposal',
          actionId: 'act-evo-view',
          operation: 'update_memory',
          title: '观点演进：接口壳层后置',
          suggestion: '核心模型稳定后再统一薄封装 CLI 与 MCP。',
          beforeText: '旧判断。',
          targetPath: '01-personal/语义记忆.md',
          targetSection: '核心判断',
          payload: { memoryChangeType: 'view_evolution' },
        },
        {
          kind: 'proposal',
          actionId: 'act-evo-fact',
          operation: 'update_memory',
          title: '事实变动：知识库更名为 example-vault',
          suggestion: '样例知识库路径已更新为 example-vault。',
          targetPath: '01-personal/语义记忆.md',
          payload: { changeType: 'fact_change' },
        },
        {
          kind: 'capture_digest',
          digestId: 'dig-frag-01',
          captureAssetId: fragDoc.assetId,
          targetDocPath: '02-areas/tech/Agent架构笔记.md',
          summary: '已将该灵感整合进《Agent 架构笔记》第 2 节',
          diffSummary: '+ 补充「先 Core + 文件交接，后薄封装 CLI/MCP」取舍理由',
          reviewActionId: 'act-evo-view',
        },
      ],
    });
    assert.equal(ingest.captureDigests, 1);
    assert.equal(ingest.acceptedProposals, 2);

    const reviews = store.listAllReviews('all');
    assert.equal(reviews.find((r) => r.actionId === 'act-evo-view')?.memoryChangeType, 'view_evolution');
    assert.equal(reviews.find((r) => r.actionId === 'act-evo-fact')?.memoryChangeType, 'fact_change');

    // Confirm digested & return to pending -> original capture file MUST remain untouched
    const digested = store.updateCaptureDigestStatus('dig-frag-01', 'digested');
    assert.equal(digested?.status, 'digested');
    const returned = store.updateCaptureDigestStatus('dig-frag-01', 'dismissed');
    assert.equal(returned?.status, 'dismissed');
    assert.equal(fs.readFileSync(fragAbs, 'utf8'), origFragBytes, 'Original capture fragment must remain intact');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
