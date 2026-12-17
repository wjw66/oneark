import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { readFavorites, writeFavorites } = require('../../dist/core/modules/favorites/store.js');
const fixture = {
  folders: [
    { id: 'onboarding', title: '入职', parentId: null },
    { id: 'tools', title: '开发环境', parentId: 'onboarding' },
  ],
  items: [{
    id: 'guide', kind: 'document', relPath: '入职/环境配置.md', assetId: 'id-on-mac',
    title: '环境配置', folderId: 'tools', tags: ['Windows'], note: '首次配置时查阅',
    createdAt: '2026-01-01T10:00:00.000Z',
  }, {
    id: 'url', kind: 'url', url: 'https://EXAMPLE.org:443/setup?group=a#tools',
    title: '工具目录', folderId: null, tags: [], note: '', createdAt: '2026-01-01T10:00:00.000Z',
  }],
};
const name = '.oneark-favorites.json';

test('favorites survive reopen and copy between vaults without SQLite', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-favorites-'));
  try {
    assert.deepEqual(readFavorites(root), { revision: '', items: [], folders: [] });
    const written = writeFavorites(root, { ...fixture, revision: '' });
    assert.equal(written.items[1].url, 'https://example.org/setup?group=a#tools');
    assert.deepEqual(readFavorites(root), written);
    assert.throws(() => writeFavorites(root, { ...fixture, revision: '' }), { code: 'FAVORITES_CHANGED' });
    const other = path.join(root, '另一台电脑');
    fs.mkdirSync(other);
    fs.copyFileSync(path.join(root, name), path.join(other, name));
    assert.deepEqual(readFavorites(other), written);
    assert.deepEqual(fs.readdirSync(root).sort(), [name, '另一台电脑'].sort());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('favorites reject corrupt edits and keep the current Git file intact', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-favorites-'));
  try {
    const invalid = structuredClone(fixture);
    invalid.folders[0].parentId = 'tools';
    assert.throws(() => writeFavorites(root, { ...invalid, revision: '' }), { code: 'FAVORITES_INVALID' });
    invalid.folders[0].parentId = null;
    invalid.items[0].relPath = '../outside.md';
    assert.throws(() => writeFavorites(root, { ...invalid, revision: '' }), { code: 'FAVORITES_INVALID' });
    const conflict = '<<<<<<< HEAD\n=======\n>>>>>>> branch\n';
    fs.writeFileSync(path.join(root, name), conflict);
    assert.throws(() => readFavorites(root), { code: 'FAVORITES_INVALID' });
    assert.throws(() => writeFavorites(root, { ...fixture, revision: '' }), { code: 'FAVORITES_INVALID' });
    assert.equal(fs.readFileSync(path.join(root, name), 'utf8'), conflict);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
