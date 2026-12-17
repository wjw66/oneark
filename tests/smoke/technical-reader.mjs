// Build a self-contained reader with a synthetic document, no IPC or personal workspace.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const markdown = readFileSync(new URL('./technical-reader.md', import.meta.url), 'utf8');
const common = { configFile: false, logLevel: 'error', define: { 'process.env.NODE_ENV': '"production"' } };
async function loadModule(entry) {
  const bundle = await build({ ...common, build: {
    write: false, lib: { entry: resolve(entry), formats: ['cjs'] },
  } });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', bundle[0].output.find(c => c.isEntry).code)(mod, mod.exports, require);
  return mod.exports;
}
const [{ parseRichMarkdown, highlightSafeHtml, highlightPlainTextToHtml }, { resolveAsset, readerLink, imageSource, headingKey }] =
  await Promise.all([loadModule('renderer/markdown.ts'), loadModule('renderer/modules/reader/readerLinks.ts')]);
const basic = parseRichMarkdown(readFileSync(new URL('./reader-basics.md', import.meta.url), 'utf8'));
assert.equal(basic.frontmatter, null);
assert.equal(parseRichMarkdown('---\nhttps://example.org\n---').frontmatter, null);
assert.match(basic.html, /两条分隔线之间的文字必须保留/);
assert.match(basic.html, /<a href="#核对结果">跳到核对结果<\/a>/);
assert.match(basic.html, /data-internal-link="说明.md#使用方法"/);
assert.match(basic.html, /data-wikilink="说明#使用方法"/);
assert.match(basic.html, /data-section="重名标题-1"/);
assert.match(basic.html, /class="md-table-wrap" tabindex="0"/);
assert.match(basic.html, /多行说明<br \/>第二行/);
assert.match(basic.html, /正文中的 <img class="md-zoomable-img" /);
assert.match(basic.html, /图片不可用 · 缺失的插图/);
assert.equal(highlightSafeHtml(basic.html, ['唯一核验词']).count, 1);
assert.equal(parseRichMarkdown('---\r\ntitle: 标题\r\n---\r\n正文').promotedTitle, '标题');
assert.equal(parseRichMarkdown('    # 留在代码里').promotedTitle, null);
assert.match(parseRichMarkdown('    # 留在代码里').html, /# 留在代码里/);
assert.equal(parseRichMarkdown('# **标题** 与 [链接](a.md)').promotedTitle, '标题 与 链接');
assert.match(parseRichMarkdown('![示例](a.png)', 'zh-CN', { resolveImageSrc: () => 'oneark-preview://media/1/a.png' }).html, /md-zoomable-img md-figure/);
assert.match(parseRichMarkdown('![示例](https://example.org/a.png)').html, /外部图片 · 示例/);
assert.equal(headingKey('使用 方法（API）'), '使用-方法api');
const from = { title: '阅读检查', relPath: '甲/阅读检查.md', fileTypeCode: 'md' };
const other = { relPath: '乙/说明.md', fileTypeCode: 'md', title: '说明' };
const sibling = { ...other, relPath: '甲/说明.md' };
const picture = { assetId: 'photo', relPath: '甲/插图 A.png', fileTypeCode: 'image', mtimeMs: 7 };
const docs = [other, sibling, picture, from];
assert.equal(resolveAsset(docs, from, '说明.md#使用方法', 'md'), sibling);
assert.equal(resolveAsset(docs, from, '../乙/说明.md', 'md'), other);
assert.equal(resolveAsset(docs, from, '/乙/说明.md', 'md'), other);
assert.equal(resolveAsset(docs, from, '说明', 'wiki'), sibling);
assert.equal(resolveAsset(docs, { relPath: '丙/文档.md' }, '说明', 'wiki'), undefined);
assert.equal(resolveAsset(docs, from, '../../乙/说明.md', 'md'), undefined);
assert.equal(resolveAsset(docs, from, 'https://example.org/说明.md', 'md'), undefined);
assert.equal(imageSource(docs, from, '另一个目录/插图 A.png'), null);
assert.equal(imageSource(docs, from, '插图%20A.png'), 'oneark-preview://media/photo/' + encodeURIComponent('插图 A.png') + '?m=7');
const wikiTarget = wikilink => ({ closest: () => ({ dataset: { wikilink } }) });
assert.equal(readerLink(wikiTarget('#核对结果'), docs, from).doc, from);
assert.equal(readerLink(wikiTarget('说明#' + encodeURIComponent('使用方法')), docs, from).fragment, '使用方法');
const highlighted = highlightPlainTextToHtml('C++ & <node> "ok"', ['C++', '&', '<node>', '"ok"']);
assert.equal(highlighted.count, 4);
assert.doesNotMatch(highlighted.html, /<node>/);
console.log('PASS Markdown basics: content, navigation, duplicate paths, images, tables and search');
const checklist = parseRichMarkdown(readFileSync(new URL('./reader-checklist.md', import.meta.url), 'utf8'));
assert.match(checklist.html, /<li><input disabled="" type="checkbox"> <strong>/);
assert.match(checklist.html, /<li><p><input disabled="" type="checkbox"> <strong>/);
assert.equal(checklist.html.match(/type="checkbox"/g)?.length, 9);
assert.equal(checklist.html.match(/checked=""/g)?.length, 4);
const parsed = parseRichMarkdown(markdown);
assert.equal(parsed.hasMermaid, true);
assert.equal(parsed.html.match(/data-mermaid-src=/g)?.length, 6);
assert.equal(parsed.html.match(/class="md-code-block/g)?.length, 4);
assert.match(parsed.html, /md-code-line is-emphasis" data-line="9"/);
assert.match(parsed.html, /md-code-block numbered folded/);
assert.match(parsed.html, /md-diagram-block/);
assert.match(parsed.html, /md-callout-tip/);
assert.match(parsed.html, /data-line="2"><span class="hljs-comment">/);
assert.match(parsed.html, /data-line="6"[^>]*>.*hljs-keyword/);
assert.equal(highlightSafeHtml(parsed.html, ['复制']).count, 0);
assert.equal(highlightSafeHtml(parsed.html, ['by_page']).count, 4);
for (const language of ['MMD', 'mermaid', 'JSON', 'unknown']) {
  const block = parseRichMarkdown('~~~' + language + '\n<img src=x> & "Y"\n~~~', 'en-US');
  assert.doesNotMatch(block.html, /<img/);
  assert.match(block.html, /&lt;img/);
}
for (const [, info, raw] of markdown.matchAll(/^```(.+)\n([\s\S]*?)\n```$/gm)) {
  const html = parseRichMarkdown('~~~' + info + '\n' + raw + '\n~~~').html;
  const code = html.match(/<code class="hljs">([\s\S]*?)<\/code>/)[1];
  const text = code.replace(/<[^>]+>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'").replaceAll('&#39;', "'").replaceAll('&amp;', '&');
  assert.equal(text, raw);
}
console.log('PASS technical Markdown: 6 diagrams, code lines, callouts, escaping, search and source fidelity');

const toneCss = readFileSync(new URL('../../renderer/styles/reading-tones.css', import.meta.url), 'utf8');
const palette = (selector) => Object.fromEntries(
  [...toneCss.split(selector + ' {')[1].split('}')[0].matchAll(/--([\w-]+):\s*(#[a-f\d]{6});/gi)]
    .map(([, key, value]) => [key, value]),
);
const luminance = (hex) => {
  const rgb = hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255);
  return rgb.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
};
for (const tone of ['mist', 'pine', 'ink']) {
  const colors = { ...palette('[data-reading-tone]'), ...(tone === 'mist' ? {} : palette(`[data-reading-tone="${tone}"]`)) };
  for (const [surface, tokens] of [
    ['paper', ['ink', 'md-heading', 'pine', 'muted']],
    ['md-code-bg', ['ink', 'md-purple', 'md-teal', 'md-gold', 'pine', 'md-rose', 'muted']],
    ['md-diagram-surface', ['ink', 'muted']],
    ['md-decision', ['md-heading']],
    ['md-diagram-data', ['md-heading']],
    ['md-note-bg', ['ink']],
  ]) {
    for (const token of tokens) {
      const [dark, light] = [luminance(colors[surface]), luminance(colors[token])].sort((a, b) => a - b);
      assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, `${tone}: ${token} on ${surface}`);
    }
  }
}
console.log('PASS reader text and syntax contrast across all built-in tones');
if (!process.argv.includes('--preview')) process.exit(0);

const entry = resolve('technical-preview.js');
const source = `
import { createApp, h, ref, onMounted } from 'vue';
import { useReader } from './renderer/modules/reader/useReader';
import Focus from './renderer/modules/reader/FocusView.vue';
import Lightbox from './renderer/components/ImageLightbox.vue';
import { t } from './renderer/i18n';
import './renderer/styles/index.css';
const doc = ref({ assetId:'sample', title:'长文检索', fileTypeCode:'md', containerLabel:'技术笔记',
  relPath:'技术笔记 / 检索与生成 / 长文检索.md', readStatus:'unread', body:${JSON.stringify(markdown)} });
createApp({ setup() {
  const currentPage = ref(null), locale = ref('zh-CN');
  const tr = (key, params) => t(locale.value, key, params);
  const reader = useReader({ currentPage, locale, docs:ref([doc.value]), tr, showNotice:console.warn });
  const model = { ...reader, currentPage, locale, tr, isDemo:ref(true),
    popPage:reader.scrollReaderToTop, setDocReadState:(_,v)=>doc.value.readStatus=v?'read':'unread' };
  onMounted(() => { currentPage.value={kind:'document', docId:'sample'}; });
  return () => [h(Focus, { model }), h(Lightbox, { locale:locale.value, src:reader.readerLightboxSrc.value,
    svgHtml:reader.readerLightboxSvg.value, alt:reader.readerLightboxAlt.value, onClose:reader.closeReaderLightbox })];
}}).mount('#app');
`;
const bundle = await build({ ...common, plugins: [vue(), {
  name: 'reader-example',
  resolveId(id) { if (id === entry) return id; },
  load(id) {
    if (id === entry) return source;
  },
}], build: { write: false, lib: { entry, formats: ['iife'], name: 'Reader' } } });
const out = bundle[0].output;
const scripts = [out.find(x=>x.isEntry).code];
const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>OneArk · 技术文档阅读</title><style>' + out.find(x=>x.fileName.endsWith('.css')).source + '</style><div id="app"></div>' +
  scripts.map(s => '<script>' + s.replaceAll('</script', '<\\/script') + '\n</script>').join('') + '</html>';
mkdirSync('dist/reader-preview', { recursive: true });
writeFileSync('dist/reader-preview/OneArk-Markdown-Reader.html', html);
