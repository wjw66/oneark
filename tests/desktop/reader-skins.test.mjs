import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  deleteReaderSkin,
  importReaderSkin,
  listReaderSkins,
  sanitizeReaderSkinCss,
  STARTER_SKIN_FILENAME,
} from '../../dist/core/modules/reader/skins.js';

test('M2-04 BL-008: sanitizer scopes custom CSS strictly to reader attribute and blocks @import / remote URLs / broken CSS', () => {
  const safe = sanitizeReaderSkinCss(
    `/* @name: 深夜墨玉\n * @color-scheme: dark */\n@import url("https://evil.example/x.css");\n:root { --paper: #12161b; --ink: #e2e8f0; background: url(https://evil.example/bg.png); }\nbody { color: red; }`,
    'jade-night',
  );
  assert.equal(safe.valid, true);
  assert.equal(safe.name, '深夜墨玉');
  assert.equal(safe.colorScheme, 'dark');
  assert.ok(safe.cssText.startsWith('[data-reading-tone="custom:jade-night"] {'));
  assert.equal(safe.cssText.includes('@import'), false);
  assert.equal(safe.cssText.includes('evil.example'), false);

  // Broken unbalanced CSS must be rejected cleanly so it never breaks the main app shell
  const broken = sanitizeReaderSkinCss(':root { --paper: #fff; /* unclosed', 'broken-skin');
  assert.equal(broken.valid, false);
  assert.equal(broken.cssText, '');
  assert.ok(broken.warning);
});

test('M2-04 BL-008: reader skin manager seeds starter template, imports valid .css, rejects broken .css, and deletes safely', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-skins-'));
  const skinsDir = path.join(dir, 'reader-themes');
  try {
    const initial = listReaderSkins(skinsDir);
    assert.equal(initial.length, 1);
    assert.equal(initial[0].fileName, STARTER_SKIN_FILENAME);
    assert.equal(initial[0].valid, true);

    const customSrc = path.join(dir, 'nord-paper.css');
    fs.writeFileSync(
      customSrc,
      '/* @name: 北境纸韵\n * @color-scheme: light */\n:root { --paper: #f6f8fb; --pine: #3b5998; }\n',
      'utf8',
    );
    const imported = importReaderSkin(skinsDir, customSrc);
    assert.equal(imported.skin.id, 'nord-paper');
    assert.equal(imported.skin.name, '北境纸韵');
    assert.equal(imported.skins.length, 2);

    // Importing broken CSS throws typed error without polluting skinsDir
    const brokenSrc = path.join(dir, 'bad.css');
    fs.writeFileSync(brokenSrc, ':root { --paper: #000', 'utf8');
    assert.throws(
      () => importReaderSkin(skinsDir, brokenSrc),
      (err) => err.code === 'INVALID_SKIN_CSS',
    );
    assert.equal(listReaderSkins(skinsDir).length, 2);

    // Delete custom skin
    const afterDel = deleteReaderSkin(skinsDir, 'nord-paper');
    assert.equal(afterDel.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
