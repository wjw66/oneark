import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WorkspaceStore } = require('../../dist/desktop/storage/workspace-store.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('M1-10 US2: pathPrefix-scoped FTS5 search filters cleanly between selected folder and entire vault', () => {
  const tmpVault = makeTempDir('oneark-m110-files-');
  try {
    fs.mkdirSync(path.join(tmpVault, '02-areas', 'AI技术', '笔记'), { recursive: true });
    fs.mkdirSync(path.join(tmpVault, '03-projects', '求职面试'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpVault, '02-areas', 'AI技术', '笔记', '上下文工程.md'),
      '# 上下文工程\n本地工作台的检索策略研究。\n',
      'utf-8',
    );
    fs.writeFileSync(
      path.join(tmpVault, '03-projects', '求职面试', '面试复盘.md'),
      '# 面试复盘\n讨论了本地工作台与检索策略。\n',
      'utf-8',
    );
    fs.writeFileSync(path.join(tmpVault, 'README.md'), '# 根目录\n检索策略总览。\n', 'utf-8');

    const store = new WorkspaceStore();
    store.open(tmpVault, { mode: 'real' });

    const allHits = store.searchWorkbench('检索策略', { includeArchived: true });
    assert.equal(allHits.docHits.length, 3);

    const aiHits = store.searchWorkbench('检索策略', {
      includeArchived: true,
      pathPrefix: '02-areas/AI技术',
    });
    assert.equal(aiHits.docHits.length, 1);
    assert.equal(aiHits.docHits[0].doc.relPath, '02-areas/AI技术/笔记/上下文工程.md');

    const rootHits = store.searchWorkbench('检索策略', {
      includeArchived: true,
      pathPrefix: '__root__',
    });
    assert.equal(rootHits.docHits.length, 1);
    assert.equal(rootHits.docHits[0].doc.relPath, 'README.md');

    store.close();
  } finally {
    fs.rmSync(tmpVault, { recursive: true, force: true });
  }
});

test('M1-10 US3 & AC11/AC12: 3-layer Personal Memory parsing, surgical block editing, conflict protection & index rebuild resilience', () => {
  const tmpVault = makeTempDir('oneark-m110-mem-');
  const personalDir = path.join(tmpVault, '01-personal');
  fs.mkdirSync(path.join(personalDir, '思考&灵感'), { recursive: true });

  const profileMd = [
    '# 用户画像 · 第一层',
    '',
    '## 身份与职业',
    '- **方向**：AI 工程架构师',
    '- **关注点**：个人资产沉淀与高杠杆工作流',
    '',
    '## 与 AI 协作与输出风格',
    '- **结论先行**：先给直接答案再展开细节',
    '- **事实纪律**：绝不编造数据',
    '',
    '## 演进约定',
    '- 仅在本人确认后更新核心画像。',
  ].join('\n');

  const semanticMd = [
    '# 语义记忆 · 第二层',
    '',
    '## 1. 工作背景',
    '- 负责智能体平台研发。',
    '',
    '## 5. 对某类事物的认知',
    '### AI 系统',
    '- 本地文档优先于黑盒记忆。',
    '',
    '### 投资理财',
    '- 待沉淀',
  ].join('\n');

  const episodicMd = [
    '# 情景记忆 · 第三层',
    '',
    '## 1. 进行中的任务',
    '- 完成 OneArk M1 验收。',
    '',
    '## 2. 用户做的决策',
    '### 2026-12-10 · 双库分离',
    '- **选了什么**：data.db 与 index.db 分离。',
    '- **为什么**：索引随时可重建，业务数据绝不丢。',
    '- **结果复盘**：已通过隔离测试。',
    '',
    '### 2026-12-14 · 随手记交由 Dream 分类',
    '- **选了什么**：白天统一暂存随手记。',
    '- **为什么**：减少人工整理阻力。',
    '',
    '## 3. 近期反馈',
    '- 喜欢暖纸精装视觉，拒绝空壳占位。',
  ].join('\n');

  const profilePath = path.join(personalDir, '用户画像.md');
  const semanticPath = path.join(personalDir, '语义记忆.md');
  const episodicPath = path.join(personalDir, '情景记忆.md');
  fs.writeFileSync(profilePath, profileMd, 'utf-8');
  fs.writeFileSync(semanticPath, semanticMd, 'utf-8');
  fs.writeFileSync(episodicPath, episodicMd, 'utf-8');
  fs.writeFileSync(path.join(personalDir, '思考&灵感', '随想.md'), '# 随想\n好工具应安静陪伴。\n', 'utf-8');

  let store = new WorkspaceStore();
  try {
    store.open(tmpVault, { mode: 'real' });
    const mem0 = store.getPersonalMemory();
    assert.equal(mem0.hasPersonalDir, true);
    assert.ok(mem0.profileDoc && mem0.semanticDoc && mem0.episodicDoc);
    assert.equal(mem0.extraDocs.length, 1);
    assert.ok(mem0.identityTags.length >= 1);
    assert.ok(mem0.aiStylePills.length >= 1);
    assert.equal(mem0.cognitionDomains.length, 2);
    assert.equal(mem0.cognitionDomains.find((d) => d.title === '投资理财')?.isPending, true);
    assert.equal(mem0.decisions.length, 2);
    assert.equal(mem0.decisions[0].decisionDate, '2026-12-14', 'Decisions must sort descending by date');
    assert.ok(mem0.decisions[1].decisionFields?.reason?.includes('索引随时可重建'));

    // Surgical block edit on one decision block
    const targetDec = mem0.decisions[0];
    const mem1 = store.updateMemoryBlock({
      docId: targetDec.docId,
      relPath: targetDec.relPath,
      expectedMtimeMs: targetDec.mtimeMs,
      startLine: targetDec.startLine,
      endLine: targetDec.endLine,
      headingLevel: targetDec.headingLevel,
      newTitle: '2026-12-14 · 随手记交由 Dream 自动分类',
      newBody: [
        '- **选了什么**：白天统一暂存随手记，不强制手动分类。',
        '- **为什么**：降低记录摩擦力。',
        '- **结果复盘**：体验非常顺手。',
      ].join('\n'),
    });

    const editedOnDisk = fs.readFileSync(episodicPath, 'utf-8');
    assert.ok(editedOnDisk.includes('体验非常顺手'), 'Updated block must be written to disk');
    assert.ok(editedOnDisk.includes('双库分离'), 'Sibling decision block must stay untouched');
    assert.ok(editedOnDisk.includes('喜欢暖纸精装视觉'), 'Following section must stay untouched');
    assert.equal(mem1.decisions[0].decisionFields?.outcome, '体验非常顺手。');

    // Optimistic concurrency conflict guard (simulate external Typora edit bumping mtime)
    const staleDec = mem1.decisions[0];
    const futureSec = (Date.now() + 5000) / 1000;
    fs.utimesSync(episodicPath, futureSec, futureSec);
    assert.throws(
      () =>
        store.updateMemoryBlock({
          docId: staleDec.docId,
          relPath: staleDec.relPath,
          expectedMtimeMs: staleDec.mtimeMs,
          startLine: staleDec.startLine,
          endLine: staleDec.endLine,
          newBody: 'should be blocked',
        }),
      /CONFLICT_MODIFIED|外部修改/,
    );

    // Search & index.db rebuild resilience
    store.close();
    const indexDbPath = path.join(tmpVault, '.ark', 'index.db');
    if (fs.existsSync(indexDbPath)) fs.unlinkSync(indexDbPath);

    store = new WorkspaceStore();
    store.open(tmpVault, { mode: 'real' });
    const hits = store.searchWorkbench('体验非常顺手');
    assert.ok(hits.docHits.length >= 1, 'Edited memory block must be indexed and survive index.db rebuild');
    store.close();
  } finally {
    store.close();
    fs.rmSync(tmpVault, { recursive: true, force: true });
  }
});
