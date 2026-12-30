// Render real Vue components with an in-memory host and connect the compiled
// preload/IPC adapters to an isolated SQLite workspace. No native desktop needed.
import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import { createRenderer, markRaw, nextTick } from 'vue';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, renameSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { WorkspaceStore } = require('../../dist/core/workspace/store');
const { getDefaultConfig } = require('../../dist/desktop/config');
const store = new WorkspaceStore();
const root = mkdtempSync(resolve(tmpdir(), 'ark-vue-'));
const handlers = new Map();
const events = new Map();
const noop = () => {};
const electron = {
  ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
  ipcRenderer: {
    on: (channel, fn) => events.set(channel, fn),
    removeListener: noop,
    invoke: async (channel, ...args) => structuredClone(await handlers.get(channel)({}, ...structuredClone(args))),
  },
  contextBridge: {
    exposeInMainWorld: (name, api) => {
      window[name] = api;
    },
  },
};
function adapter(name) {
  const filename = resolve('dist/desktop/' + name + '.js'),
    local = createRequire(filename);
  const exports = {};
  new Function('exports', 'require', readFileSync(filename, 'utf8'))(exports, (key) =>
    key === 'electron' ? electron : local(key),
  );
  return exports;
}
// Simulated block geometry for the inline → focus position handoff.
let measureBlock;
let measureHeadings;
const focusChromeHeight = 120;
const node = (type, text = '') =>
  markRaw({
    type,
    text,
    children: [],
    options: [],
    props: {},
    listeners: {},
    tagName: type.toUpperCase(),
    classList: { add: noop, remove: noop, contains: () => false },
    style: { setProperty: noop },
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
    focus() {
      document.activeElement = this;
    },
    getRootNode() {
      return document;
    },
    contains(element) {
      return [...walk(this)].includes(element);
    },
    querySelector(selector) {
      return selector === '.md-prose' && measureBlock
        ? { children: [{ getBoundingClientRect: () => measureBlock(this) }] }
        : null;
    },
    querySelectorAll(selector) {
      return selector.startsWith('.md-prose :is(') ? measureHeadings?.(this) ?? [] : [];
    },
    getBoundingClientRect() {
      const height = this.props.class?.split(' ').includes('focus-chrome') ? focusChromeHeight : 30;
      return { top: 0, left: 0, width: 100, height };
    },
    addEventListener(k, fn) {
      this.listeners[k] = fn;
    },
    removeEventListener: noop,
    scrollTo: noop,
  });
function remove(n) {
  if (n.parent) {
    const list = n.parent.children;
    const i = list.indexOf(n);
    if (i >= 0) list.splice(i, 1);
  }
}
function insert(n, p, anchor) {
  remove(n);
  n.parent = p;
  const i = p.children.indexOf(anchor);
  p.children.splice(i < 0 ? p.children.length : i, 0, n);
}
const renderer = createRenderer({
  querySelector: () => document.body,
  createElement: (type) => node(type),
  createComment: (t) => node('#comment', t),
  createText: (t) => node('#text', t),
  setText: (n, t) => (n.text = t),
  setElementText: (n, t) => (n.text = t),
  patchProp: (n, k, prev, v) => (n.props[k] = v),
  insert,
  remove,
  parentNode: (n) => n.parent,
  nextSibling: (n) => n.parent?.children[n.parent.children.indexOf(n) + 1] ?? null,
  insertStaticContent(html, parent, anchor) {
    const n = node('#static', html);
    insert(n, parent, anchor);
    return [n, n];
  },
});
const tree = node('root');
function* walk(n) {
  yield n;
  for (const c of n.children) yield* walk(c);
}
const find = (fn) => [...walk(tree)].find(fn);
const id = (name) => find((n) => n.props.id === name);
const preferences = new Map([['oneark.reader.tone', 'unknown']]);
Object.defineProperty(globalThis, 'localStorage', {
  value: { getItem: key => preferences.get(key) ?? null, setItem: (key, value) => preferences.set(key, value) },
});
const keys = new Set();
let openPanel = null;
let clipboard = '';
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { clipboard: { writeText: async text => { clipboard = text; } } },
});
globalThis.window = {
  addEventListener(type, fn) { if (type === 'keydown') keys.add(fn); },
  removeEventListener(type, fn) { if (type === 'keydown') keys.delete(fn); },
  scrollTo: noop,
  location: { href: 'file:///test' },
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.Document = class Document {};
globalThis.document = Object.assign(new Document(), {
  documentElement: { clientWidth: 1440, clientHeight: 900 },
  body: node('body'),
  getElementById: id,
  querySelector: selector => selector === '.reading-panel:popover-open' ? openPanel : null,
});
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = clearTimeout;
globalThis.matchMedia = () => ({ matches: true });
globalThis.CSS = { escape: value => value };
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const settle = async () => {
  await nextTick();
  await new Promise((r) => setTimeout(r, 40));
  await nextTick();
};
let instance;
try {
  writeFileSync(resolve(root, 'sample.md'), [
    '# Sample', 'reader-check-482', '## 第一节', '长文阅读', '### 小节', '#### 深层标题',
    '###### 跳级标题', '核对锚点', '## 第二节', '核对章节',
  ].join('\n\n'));
  store.open(root);
  adapter('ipc').registerIpcHandlers({
    store,
    getConfig: () => getDefaultConfig(root),
    getAppVersion: () => 'test',
    getActiveBuildId: () => 'fixture',
    getWorkspaceError: () => null,
    markUiReady: noop,
  });
  adapter('preload');
  const built = await build({
    configFile: false,
    plugins: [vue()],
    logLevel: 'error',
    build: {
      write: false,
      minify: false,
      lib: { entry: resolve('renderer/App.vue'), formats: ['cjs'] },
      rolldownOptions: { external: ['vue', 'mermaid'] },
    },
  });
  const mod = { exports: {} };
  const code = built[0].output.find((c) => c.isEntry).code;
  new Function('module', 'exports', 'require', code)(mod, mod.exports, require);
  const App = mod.exports.default ?? mod.exports;
  instance = renderer.createApp(App);
  const errors = [];
  instance.config.errorHandler = (e) => {
    errors.push(e);
    console.error(e);
  };
  instance.mount(tree);
  await settle();
  const click = async (n) => {
    assert.ok(n?.props.onClick);
    n.props.onClick({ preventDefault: noop, stopPropagation: noop });
    await settle();
  };
  const submit = async (text) => {
    assert.equal(id('modal').open, true);
    const field = id('draft');
    field.value = text;
    field.listeners.input({ target: field });
    await nextTick();
    await id('compose').props.onSubmit({ preventDefault: noop });
    await settle();
    assert.equal(id('modal').open, false);
  };
  const originalId = store.getHealth().workspaceId;
  const scoped = await window.oneark.workbench.getSnapshot();
  assert.ok(scoped.data.docs.every((d) => d.body === ''));
  const goals = window.oneark.workbench;
  assert.deepEqual((await goals.listGoals()).data, []);
  const goalDraft = { title: 'Review the new workflow' };
  const createdGoal = await goals.createGoal(goalDraft, 'smoke-goal');
  assert.ok(createdGoal.isSuccess, createdGoal.errorMsg);
  const goalId = createdGoal.data.goalId;
  const goalChange = { goalId, expectedVersion: 1, patch: { stage: 'in_progress', dueDate: '2027-01-10' } };
  const changedGoal = await goals.updateGoal(goalChange, 'smoke-goal-change');
  assert.ok(changedGoal.isSuccess, changedGoal.errorMsg);
  assert.equal((await goals.updateGoal(goalChange)).errorCode, 'STALE_GOAL');
  const history = (await goals.goalHistory(goalId)).data;
  assert.equal(history[0].before.stage, 'exploring');
  assert.equal(history[0].after.stage, 'in_progress');
  writeFileSync(resolve(root, 'delta.md'), '---\ngeneratedBy: agent\ntitle: Watcher artifact\n---\nonly-in-delta');
  const queue = resolve(root, '.ark/proposals');
  mkdirSync(queue, { recursive: true });
  writeFileSync(resolve(queue, 'watcher.json'), JSON.stringify({
    title: 'Watcher proposal', operation: 'create_todo', description: 'Requires confirmation',
  }));
  const { event } = await store.syncInBackground(['delta.md']);
  events.get('workspace:changed')({}, event);
  await settle();
  assert.ok(find((n) => n.text === 'delta'));
  const fileFilter = (label) => find(n => n.type === 'button' && n.text === label && n.parent?.props.class === 'tabs');
  assert.equal(fileFilter('最近新增').props['aria-pressed'], true);
  assert.equal(id('filelist').children.find(n => n.props.class === 'file-row')
    ?.children.flatMap(n => [...walk(n)]).some(n => n.text === 'delta'), true);
  await click(fileFilter('未读优先'));
  assert.equal(fileFilter('未读优先').props['aria-pressed'], true);
  await click(find(n => n.type === 'button' && n.text === '重置' && n.parent?.props.class === 'pair scope-bar'));
  assert.equal(fileFilter('最近新增').props['aria-pressed'], true);
  assert.ok(find((n) => n.text === 'Watcher artifact'), 'Home displays an artifact received during the session');
  assert.ok(find((n) => n.text === 'Watcher proposal'), 'Home displays a proposal received during the session');
  await click(id('quickBtn'));
  await submit('capture-smoke');
  await click(
    find(
      (n) =>
        n.type === 'button' && n.props.class === 'link' && n.parent?.parent?.props.class === 'card actions',
    ),
  );
  await submit('task-smoke');
  assert.equal(store.getDataDb().listTodos()[0].title, 'task-smoke');
  const nav = () => id('nav').children.filter((n) => n.type === 'button');
  for (const i of [1, 2, 3, 4, 0]) await click(nav()[i]);
  await click(id('quickBtn'));
  await click(find(n => n.type === 'button' && n.text === '收藏网址'));
  const favoriteUrl = id('favorite-url');
  favoriteUrl.value = 'https://example.org/onboarding#tools';
  favoriteUrl.listeners.input({ target: favoriteUrl });
  await nextTick();
  await id('favorite-link-form').props.onSubmit({ preventDefault: noop });
  await settle();
  assert.equal(id('modal').open, false);
  const favoriteNav = () => nav().find(n => n.props.title === '收藏夹');
  await click(favoriteNav());
  assert.ok(find(n => n.text === 'https://example.org/onboarding#tools'));
  await click(nav()[0]);
  await click(id('searchBtn'));
  assert.ok(id('lookup'));
  await click(id('searchBtn'));
  const openSample = () => click(
    find(
      (n) =>
        n.type === 'button' &&
        n.props.class?.split(' ').includes('file') &&
        n.children.some((c) => c.children.some((d) => d.text === 'sample')),
    ),
  );
  const headingOffsets = [280, 460, 650, 850, 1050];
  measureHeadings = el => headingOffsets.map((top, index) => ({
    id: 'sec-' + (index + 1),
    getBoundingClientRect: () => ({ top: top - (el.scrollTop ?? 0) }),
  }));
  await openSample();
  assert.ok(find((n) => n.props.innerHTML?.includes('reader-check-482')));
  await click(find(n => n.props.class === 'btn favorite-toggle'));
  assert.equal(find(n => n.props.class === 'btn favorite-toggle').props['aria-pressed'], true);
  const savedFavorites = JSON.parse(readFileSync(resolve(root, '.oneark-favorites.json'), 'utf8'));
  assert.equal(savedFavorites.items.length, 2);
  assert.equal(savedFavorites.items.find(n => n.kind === 'document').relPath, 'sample.md');
  const swatch = tone => find(n => n.props['data-tone-choice'] === tone);
  const reader = () => find(n => n.props['data-reading-tone']);
  assert.equal(reader().props['data-reading-tone'], 'pine');
  assert.deepEqual([...walk(tree)].map(n => n.props['data-tone-choice']).filter(Boolean), ['pine', 'mist', 'ink']);
  await click(swatch('mist'));
  assert.equal(reader().props['data-reading-tone'], 'mist');
  const button = text => find(n => n.type === 'button' && n.text === text);
  const savedLayout = () => JSON.parse(preferences.get('oneark.reader.layout'));
  assert.ok(find(n => n.props['aria-label'] === '阅读设置' && n.props.popovertarget));
  const outlinePanel = find(n => n.props.class === 'reading-panel reading-outline');
  assert.ok(outlinePanel);
  const dock = () => find(n => n.props.class === 'reader-toc');
  const dockButton = text => [...walk(dock())].find(n => n.type === 'button' && n.text === text);
  const branch = (label) => [...walk(dock())].find(n => n.props['aria-label'] === label);
  const headingsIn = outline => [...walk(outline)]
    .filter(n => n.props.class?.split(' ').includes('reader-toc-item'))
    .map(n => n.text);
  const toggleDock = () => click(find(n => n.props.class?.split(' ').includes('reading-pin')));
  assert.deepEqual(headingsIn(dock()), ['第一节', '第二节']);
  assert.equal(branch('展开 第一节').props['aria-expanded'], false);
  await click(branch('展开 第一节'));
  assert.deepEqual(headingsIn(dock()), ['第一节', '小节', '第二节']);
  outlinePanel.props.onToggle({ newState: 'open' });
  await settle();
  assert.deepEqual(headingsIn(outlinePanel), headingsIn(dock()));
  outlinePanel.props.onToggle({ newState: 'closed' });
  await toggleDock();
  assert.equal(dock(), undefined);
  await toggleDock();
  assert.deepEqual(headingsIn(dock()), ['第一节', '小节', '第二节']);
  await click(branch('展开 小节'));
  assert.deepEqual(headingsIn(dock()), ['第一节', '小节', '深层标题', '第二节']);
  await click(branch('展开 深层标题'));
  const paper = find(n => n.props.class === 'reader-paper');
  const queryPaper = paper.querySelector;
  const focusReader = reader();
  focusReader.scrollHeight = 1500;
  focusReader.clientHeight = 500;
  const jumps = [];
  paper.querySelector = (selector) => measureHeadings(focusReader).find(h => '#' + h.id === selector)
    ?? queryPaper.call(paper, selector);
  focusReader.scrollTo = (options) => {
    jumps.push(options);
    focusReader.scrollTop = options.top;
    focusReader.listeners.scroll();
  };
  const skipped = dockButton('跳级标题');
  await click(skipped);
  assert.deepEqual(jumps, [{ top: headingOffsets[3] - focusChromeHeight - 24, behavior: 'smooth' }]);
  assert.equal(skipped.props['aria-current'], 'location');
  await click(branch('折叠 第一节'));
  assert.deepEqual(headingsIn(dock()), ['第一节', '第二节']);
  assert.equal(dockButton('第一节').props['aria-current'], 'location');
  await click(dockButton('展开全部'));
  assert.deepEqual(headingsIn(dock()), ['第一节', '小节', '深层标题', '跳级标题', '第二节']);
  await click(dockButton('仅显示顶层'));
  assert.deepEqual(headingsIn(dock()), ['第一节', '第二节']);
  paper.querySelector = queryPaper;
  openPanel = { hidePopover() { openPanel = null; } };
  for (const fn of keys) fn({ key: 'Escape', preventDefault: noop });
  await settle();
  assert.equal(openPanel, null);
  assert.ok(reader(), 'Escape closes the reading panel without leaving the document');
  await click(button('A+'));
  await click(button('宋体'));
  await click(button('宽松'));
  await click(button('铺满'));
  assert.deepEqual(savedLayout(), { size: 18, leading: 2.1, serif: true, wide: true, widthMode: 'full' });
  assert.match(find(n => n.props.class === 'reader-paper').props.style['--reader-face'], /Songti/);
  assert.ok(find(n => n.props.class === 'reader-stage full'));
  await click(button('适中'));
  assert.deepEqual(savedLayout(), { size: 18, leading: 2.1, serif: true, wide: false, widthMode: 'comfort' });
  assert.ok(find(n => n.props.class === 'reader-stage comfort'));
  await click(find(n => n.props.class?.includes('reading-width-btn')));
  assert.deepEqual(savedLayout(), { size: 18, leading: 2.1, serif: true, wide: true, widthMode: 'wide' });
  assert.ok(find(n => n.props.class === 'reader-stage wide'));
  await click(swatch('ink'));
  assert.equal(reader().props['data-reading-tone'], 'ink');
  assert.equal(preferences.get('oneark.reader.tone'), 'ink');
  const hideHeader = find(n => n.props['aria-label'] === '收起顶栏');
  await click(hideHeader);
  const revealHeader = find(n => n.props['aria-label'] === '显示顶栏');
  assert.equal(revealHeader.type, 'button');
  assert.equal(document.activeElement, revealHeader);
  assert.equal(find(n => n.props.class === 'focus-chrome is-hidden').props.inert, true);
  focusReader.scrollTop = 550;
  await focusReader.props.onScrollPassive({ target: focusReader });
  await settle();
  assert.ok(reader().props.class.includes('focus-manual-hidden'));
  await click(revealHeader);
  assert.equal(document.activeElement, hideHeader);
  assert.equal(find(n => n.props.class === 'focus-chrome is-scrolled').props.inert, false);
  await click(find(n => n.props['aria-label'] === '返回'));
  assert.equal(reader(), undefined);
  const filesNav = () => nav().find(n => n.props.title === '文件空间');
  const goalsNav = () => nav().find(n => n.props.title === '目标规划');
  const inboxNav = () => nav().find(n => n.props.title === '随手记');
  assert.ok(goalsNav(), 'Real vault must display Goals in primary left sidebar');
  await click(filesNav());
  await openSample();
  assert.ok(reader().props.class.includes('files-main-pane'));
  assert.equal(reader().props['data-reading-tone'], 'ink');
  const inlineCard = find(n => n.props.class === 'files-prose-card wide');
  assert.equal(inlineCard.props.style['--reader-font-size'], '18px');
  assert.equal(inlineCard.props.style['--reader-leading'], '2.1');
  await click(find(n => n.props.class?.split(' ').includes('reading-pin')));
  assert.ok(find(n => n.props.class === 'files-inline-toc'), 'Files inline reader supports docked right outline');
  await click(find(n => n.props.class?.split(' ').includes('reading-pin')));
  assert.equal(find(n => n.props.class === 'files-inline-toc'), undefined);
  await click(button('重置排版'));
  assert.deepEqual(savedLayout(), { size: 17, leading: 1.85, serif: false, wide: true, widthMode: 'wide' });
  assert.equal(reader().props['data-reading-tone'], 'ink');
  assert.equal(swatch('pine').props['aria-label'], '松绿');
  await click(swatch('pine'));
  assert.equal(preferences.get('oneark.reader.tone'), 'pine');
  assert.equal(reader().props['data-reading-tone'], 'pine');
  assert.ok(find(n => n.props.innerHTML?.includes('reader-check-482')));
  const scroller = find(n => n.props.class === 'files-prose-scroll');
  scroller.scrollHeight = 1800;
  scroller.clientHeight = 500;
  scroller.scrollTop = headingOffsets[4] - 108 - 24;
  scroller.listeners.scroll();
  const inlineOutline = [...walk(reader())].find(n => n.props.class === 'reading-panel reading-outline');
  inlineOutline.props.onToggle({ newState: 'open' });
  await settle();
  assert.equal([...walk(inlineOutline)].find(n => n.props['aria-current'] === 'location').text, '第二节');
  inlineOutline.props.onToggle({ newState: 'closed' });
  scroller.scrollTop = 540;
  measureBlock = el => el === scroller
    ? { top: 32, height: 200, bottom: 232 }
    : { top: 400, height: 300, bottom: 700 };
  await click(button('全屏专注阅读 ↗'));
  const focus = find(n => n.props.class === 'workspace reader');
  assert.deepEqual(headingsIn(dock()), ['第一节', '第二节']);
  // The paragraph midpoint moves to 550 px. The focus reading line follows the measured header.
  assert.equal(focus.scrollTop, 550 - focusChromeHeight - 24);
  measureBlock = undefined;
  measureHeadings = undefined;
  await click([...walk(focus)].find(n => n.props['aria-label'] === '返回'));
  assert.equal(scroller.scrollTop, 540);
  const current = store.getDataDb().listTodos()[0];
  assert.equal((await window.oneark.workbench.createParent(current.taskId, 'smoke parent')).isSuccess, true);
  assert.equal(store.getDataDb().getTodoById(current.taskId).parentTitle, 'smoke parent');
  const stale = await window.oneark.workbench.updateTodo(current.taskId, { title: 'stale write' });
  assert.equal(stale.errorCode, 'STALE_TASK');
  assert.equal(store.getHealth().workspaceId, originalId);

  const goalForm = flag => find((n) => n.type === 'form' && Object.hasOwn(n.props, flag));
  const firstControl = (form, type) => [...walk(form)].find(node => node.type === type);
  const fillInput = async (field, value) => {
    assert.ok(field?.listeners.input);
    field.value = value;
    field.listeners.input({ target: field });
    await settle();
  };
  const chooseOption = async (select, value) => {
    assert.ok(select?.listeners.change);
    select.options = select.children.filter(child => child.type === 'option');
    for (const option of select.options) {
      option._value = option.props.value ?? option.text;
      option.selected = option._value === value;
    }
    assert.ok(select.options.some(option => option.selected), `Missing option ${value}`);
    select.listeners.change();
    await settle();
  };
  const submitGoalForm = async flag => {
    const form = goalForm(flag);
    assert.ok(form?.props.onSubmit);
    await form.props.onSubmit({ preventDefault: noop });
    await settle();
  };
  const submitFavoriteForm = async name => {
    assert.ok(id(name)?.props.onSubmit);
    await id(name).props.onSubmit({ preventDefault: noop });
    await settle();
    assert.equal(id(name), undefined);
  };
  await click(favoriteNav());
  await click(button('新建文件夹'));
  await fillInput(id('favorite-folder-name'), '入职资料');
  await fillInput(id('favorite-folder-purpose'), '完成首次工作准备');
  await submitFavoriteForm('favorite-folder-form');
  await click(button('新建子文件夹'));
  await fillInput(id('favorite-folder-name'), '开发环境');
  await fillInput(id('favorite-folder-purpose'), '按顺序安装并验证工具');
  await submitFavoriteForm('favorite-folder-form');
  assert.ok(find(n => n.text === '按顺序安装并验证工具'));
  const folderData = (await window.oneark.favorites.list()).data;
  const parentFolder = folderData.folders.find(folder => folder.title === '入职资料');
  const toolFolder = folderData.folders.find(folder => folder.title === '开发环境');
  assert.equal(toolFolder.parentId, parentFolder.id);
  assert.equal(toolFolder.purpose, '按顺序安装并验证工具');
  await click(find(n => n.props['aria-label'] === '折叠 入职资料'));
  assert.equal(find(n => n.props.title === '入职资料 / 开发环境'), undefined);
  await click(find(n => n.props['aria-label'] === '展开 入职资料'));
  assert.ok(find(n => n.props.title === '入职资料 / 开发环境'));

  await click(find(n => n.props.class === 'favorites-folder' && n.children.some(c => c.text === '未分类')));
  for (const note of ['先核对工具列表', '再运行本地示例']) {
    await click(button('整理'));
    const editor = id('favorite-item-form');
    await chooseOption(firstControl(editor, 'select'), toolFolder.id);
    await fillInput(firstControl(editor, 'textarea'), note);
    await submitFavoriteForm('favorite-item-form');
  }
  await click(find(n => n.props.title === '入职资料 / 开发环境'));
  assert.ok(find(n => n.text === '先核对工具列表'));
  const beforeOrder = (await window.oneark.favorites.list()).data.items.map(item => item.id);
  await click(find(n => n.props['aria-label'] === '上移' && n.props.disabled === false));
  assert.deepEqual((await window.oneark.favorites.list()).data.items.map(item => item.id), beforeOrder.reverse());

  await click(button('整理'));
  await click(button('归档收藏'));
  const archive = () => find(n => n.type === 'form' && n.props.class?.includes('favorites-archive-preview'));
  assert.ok(archive());
  await click(button('取消归档'));
  assert.ok((await window.oneark.favorites.list()).data.items.every(item => !item.archivedAt));
  await click(button('整理'));
  await click(button('归档收藏'));
  await archive().props.onSubmit({ preventDefault: noop });
  await settle();
  const archived = (await window.oneark.favorites.list()).data.items.find(item => item.archivedAt);
  assert.equal(archived.folderId, toolFolder.id);
  assert.equal((await window.oneark.favorites.list()).data.items.filter(item => item.archivedAt).length, 1);
  await click(find(n => n.props.class === 'favorites-folder' && n.children.some(child => child.text === '已归档')));
  await click(button('恢复收藏'));
  assert.ok((await window.oneark.favorites.list()).data.items.every(item => !item.archivedAt));
  // Feed two known check results into the persisted collection to exercise partial approval.
  const beforeBatch = (await window.oneark.favorites.list()).data;
  const checkedAt = new Date().toISOString();
  const brokenLinks = ['keep', 'archive'].map(key => ({
    id: 'broken-' + key, kind: 'url', url: 'https://example.org/gone/' + key, title: '失效-' + key,
    folderId: toolFolder.id, tags: [], note: '测试归档预览', createdAt: checkedAt,
    linkCheck: { checkedAt, outcome: 'gone', status: 410 },
  }));
  assert.ok((await window.oneark.favorites.save({ ...beforeBatch, items: [...beforeBatch.items, ...brokenLinks] })).isSuccess);
  await click(button('刷新'));
  await click(find(n => n.props.class === 'favorites-folder' && n.children.some(child => child.text === '全部收藏')));
  await click(find(n => n.type === 'button' && [...walk(n)].some(child => child.text.startsWith('查看归档建议'))));
  const options = [...walk(archive())].filter(n => n.type === 'input' && n.props.type === 'checkbox');
  assert.equal(options.length, 2);
  const selected = options.find(n => n.props.value === 'broken-archive');
  assert.ok(selected?.listeners.change);
  selected._value = selected.props.value;
  selected.checked = true;
  selected.listeners.change();
  await settle();
  await archive().props.onSubmit({ preventDefault: noop });
  await settle();
  const afterBatch = (await window.oneark.favorites.list()).data;
  assert.equal(afterBatch.items.find(n => n.id === 'broken-keep').archivedAt, undefined);
  assert.ok(afterBatch.items.find(n => n.id === 'broken-archive').archivedAt);
  assert.ok((await window.oneark.favorites.save({
    ...afterBatch, items: afterBatch.items.filter(n => !brokenLinks.some(link => n.id === link.id)),
  })).isSuccess);
  await click(button('刷新'));
  await click(find(n => n.props.title === '入职资料 / 开发环境'));

  const favoriteToQueue = find(n => n.props.class?.split(' ').includes('favorites-list')).children.find(n =>
    [...walk(n)].some(child => child.text === 'https://example.org/onboarding#tools'));
  const queueButton = [...walk(favoriteToQueue)].find(n => n.type === 'button' && n.text === '加入待归纳');
  await click(queueButton);
  await click(queueButton);
  const fileToQueue = find(n => n.props.class?.split(' ').includes('favorites-list')).children.find(n =>
    [...walk(n)].some(child => child.text === 'sample.md'));
  await click([...walk(fileToQueue)].find(n => n.type === 'button' && n.text === '加入待归纳'));
  const captures = store.getWorkbenchSnapshot().docs.filter(doc => doc.isInbox);
  const linkCapture = captures.find(doc => doc.captureUrl === 'https://example.org/onboarding#tools');
  assert.ok(linkCapture);
  assert.equal(captures.filter(doc => doc.captureUrl === linkCapture.captureUrl).length, 1);
  assert.ok(readFileSync(resolve(root, linkCapture.relPath), 'utf8').includes('按顺序安装并验证工具'));
  const originalNote = captures.find(doc => doc.title === 'capture-smoke');
  assert.ok(originalNote);
  const fileCapture = captures.find(doc => doc.assetId !== originalNote.assetId && doc.captureKind === 'text');
  assert.ok(fileCapture);
  assert.ok(readFileSync(resolve(root, fileCapture.relPath), 'utf8').includes('来源文件：sample.md'));
  const runsNav = () => nav().find(n => n.props.title === 'AI 工作成果');
  const cycleAction = label => find(n => n.type === 'button' &&
    (n.text.trim() === label || n.children.some(child => child.text.trim() === label)));
  await click(inboxNav());
  assert.equal((await window.oneark.dream.digestSchedule()).data.enabled, false);
  await click(button('启用定时归纳'));
  assert.equal((await window.oneark.dream.digestSchedule()).data.enabled, true);
  await click(button('暂停定时归纳'));
  assert.equal((await window.oneark.dream.digestSchedule()).data.enabled, false);
  await click(button('复制本轮归纳任务'));
  const packet = JSON.parse(clipboard.slice(clipboard.indexOf('\n{') + 1));
  assert.deepEqual(packet.sources, [originalNote.relPath, linkCapture.relPath, fileCapture.relPath]);
  assert.ok(!clipboard.includes(linkCapture.captureUrl));

  const log = resolve(root, 'project-log.md');
  const saveDigest = (diff) => writeFileSync(log,
    `---\nartifact: false\ndigestedFrom: ${originalNote.relPath}\ndiffSummary: ${diff}\n---\n\n# 项目变更\n${diff}\n`);
  saveDigest('记录验证步骤');
  await click(cycleAction('刷新提案'));
  assert.equal(store.getDreamActivitySnapshot().artifacts.some(item => item.relPath === 'project-log.md'), false);
  await click(button('复制本轮归纳任务'));
  assert.deepEqual(JSON.parse(clipboard.slice(clipboard.indexOf('\n{') + 1)).sources, [linkCapture.relPath, fileCapture.relPath]);
  await click(cycleAction('归纳待确认'));
  assert.ok(find(n => n.props.role === 'tab' && n.props['aria-selected'] && n.children.some(c => c.text === '已归纳变化')));
  await click(button('退回待归纳'));
  await click(cycleAction('刷新提案'));
  assert.equal(store.listCaptureDigests()[0].status, 'dismissed');
  saveDigest('补上验证证据');
  await click(cycleAction('刷新提案'));
  assert.equal(store.listCaptureDigests().length, 1);
  assert.equal(store.listCaptureDigests()[0].status, 'pending_review');
  await click(cycleAction('归纳待确认'));
  await click(button('确认已消化'));
  assert.equal(store.listCaptureDigests()[0].status, 'digested');
  assert.ok(readFileSync(resolve(root, originalNote.relPath), 'utf8').includes('capture-smoke'));

  // Verify AI 工作成果 page stays clean & uncluttered while Goals is directly accessible from sidebar & Today
  await click(runsNav());
  assert.equal(find(n => n.props.id === 'project-review-name'), undefined);
  await click(goalsNav());
  assert.ok(find(n => n.props.class === 'goals-workspace'));
  await click(nav()[0]);
  await click(button('查看进展　›'));
  const newTitle = '目标页面验收';
  await fillInput(firstControl(goalForm('data-goal-create'), 'input'), newTitle);
  await submitGoalForm('data-goal-create');
  assert.equal(id('goal-detail-title').text, newTitle);
  const reviewGoal = store.getDataDb().goals.list().find(row => row.title === newTitle);
  assert.ok(reviewGoal);
  const sampleDoc = store.getWorkbenchSnapshot().docs.find(doc => doc.relPath === 'sample.md');
  await click(button('编辑'));
  const goalControls = [...walk(goalForm('data-goal-edit'))].filter(n => n.type === 'select');
  await chooseOption(goalControls[0], 'in_progress');
  await chooseOption(goalControls[2], sampleDoc.assetId);
  await window.oneark.workbench.updateGoal({
    goalId: reviewGoal.goalId, expectedVersion: 1, patch: { dueDate: '2027-01-31' },
  });
  await submitGoalForm('data-goal-edit');
  assert.ok(firstControl(goalForm('data-goal-edit'), 'input').value === newTitle);
  await click(button('保留改动并采用最新版本'));
  await submitGoalForm('data-goal-edit');
  const latestGoalChange = store.getDataDb().goals.history(reviewGoal.goalId)[0].after;
  assert.equal(latestGoalChange.stage, 'in_progress');
  assert.equal(latestGoalChange.dueDate, '2027-01-31');
  assert.equal(latestGoalChange.reasonDocId, sampleDoc.assetId);
  await click(button('变更历史'));
  assert.ok(find(n => n.props.class === 'goals-history'));

  await fillInput(firstControl(goalForm('data-milestone-edit'), 'input'), '首个里程碑');
  await submitGoalForm('data-milestone-edit');
  assert.equal(store.getDataDb().goals.overview().milestones[0].goalId, null);
  const milestoneList = find(n => n.props.class === 'goals-milestone-list');
  await click([...walk(milestoneList)].find(n => n.type === 'button'));
  const milestoneSelects = [...walk(goalForm('data-milestone-edit'))].filter(n => n.type === 'select');
  await chooseOption(milestoneSelects[0], reviewGoal.goalId);
  await chooseOption(milestoneSelects[1], 'achieved');
  await submitGoalForm('data-milestone-edit');
  assert.equal(store.getDataDb().goals.overview().milestones[0].goalId, reviewGoal.goalId);

  await chooseOption(firstControl(goalForm('data-goal-link-doc'), 'select'), sampleDoc.assetId);
  await submitGoalForm('data-goal-link-doc');
  await chooseOption(firstControl(goalForm('data-goal-link-task'), 'select'), current.taskId);
  await submitGoalForm('data-goal-link-task');
  assert.equal(store.getDataDb().goals.overview().documents[0].assetId, sampleDoc.assetId);
  assert.equal(store.getDataDb().goals.overview().tasks[0].taskId, current.taskId);
  await click(button('设为首页重点'));

  const docLinks = find(n => n.props.class === 'goals-links');
  await click([...walk(docLinks)].find(n => n.type === 'button' && n.text === 'sample'));
  assert.ok(find(n => n.props.innerHTML?.includes('reader-check-482')));
  await click(find(n => n.props['aria-label'] === '返回'));
  assert.equal(id('goal-detail-title').text, newTitle);
  await click(nav()[0]);
  const homeGoals = find(n => n.props.class === 'home-goal-list');
  assert.ok([...walk(homeGoals)].some(n => n.text === newTitle));
  assert.ok([...walk(homeGoals)].some(n => n.text === '里程碑达成 1/1'));
  assert.ok([...walk(homeGoals)].some(n => n.text === '行动完成 0/1'));
  assert.ok([...walk(homeGoals)].some(n => n.text === '推进中'));

  const projectPath = '03-projects/缆线联调';
  const evidencePath = projectPath + '/验证记录.md';
  const oldPath = projectPath + '/去年的笔记.md';
  const privatePath = projectPath + '/私密/内部原件.md';
  const outsidePath = '03-projects/其他项目/项目记录.md';
  for (const dir of [projectPath, projectPath + '/私密', '03-projects/其他项目']) {
    mkdirSync(resolve(root, dir), { recursive: true });
  }
  for (const path of [evidencePath, oldPath, privatePath, outsidePath]) {
    writeFileSync(resolve(root, path), '# 项目验证\n\n验收连接恢复。');
  }
  const older = new Date(Date.now() - 14 * 86400000);
  utimesSync(resolve(root, oldPath), older, older);
  const reviewedTask = store.createTodo({ title: '核对连接恢复', projectName: '缆线联调' });
  store.toggleTodo(reviewedTask.taskId);
  store.createTodo({ title: '调通回归告警', projectName: '缆线联调' });
  store.createTodo({ title: '无关项目行动', projectName: '其他项目' });
  assert.ok((await goals.setGoalLink({ goalId: reviewGoal.goalId, kind: 'task', targetId: reviewedTask.taskId, linked: true })).isSuccess);
  const syncReviewFiles = async paths => {
    const changes = await store.syncInBackground(paths);
    events.get('workspace:changed')({}, changes.event);
    await settle();
  };
  await syncReviewFiles([evidencePath, oldPath, privatePath, outsidePath]);
  await click(goalsNav());
  const reviewCopy = () => button('复制项目复盘任务');
  assert.equal(reviewCopy().props.disabled, true);
  await chooseOption(id('project-review-name'), projectPath);
  await click(reviewCopy());
  const parseClipboard = () => JSON.parse(clipboard.slice(clipboard.indexOf('\n{') + 1));
  const weekly = parseClipboard();
  assert.equal(weekly.projectPath, projectPath);
  assert.deepEqual(weekly.completed.map(task => task.title), ['核对连接恢复']);
  assert.deepEqual(weekly.currentOpen.map(task => task.title), ['调通回归告警']);
  assert.deepEqual(weekly.evidenceCandidates, [evidencePath]);
  assert.ok(weekly.linkedGoals.some(goal => goal.goalId === reviewGoal.goalId));
  const previousDate = [older.getFullYear(), older.getMonth() + 1, older.getDate()]
    .map(part => String(part).padStart(2, '0')).join('-');
  await fillInput(id('project-review-date'), previousDate);
  await click(reviewCopy());
  const oldWeekly = parseClipboard();
  assert.equal(oldWeekly.completedCount, 0);
  assert.equal(oldWeekly.currentOpenCount, 1);
  assert.deepEqual(oldWeekly.evidenceCandidates, [oldPath]);

  const reportPath = projectPath + '/' + weekly.reportName;
  writeFileSync(resolve(root, reportPath),
    `---\ngeneratedBy: agent\nsources: ${evidencePath}\n---\n\n# 项目复盘\n\n保留原件证据。`);
  await syncReviewFiles([reportPath]);
  await fillInput(id('project-review-date'), weekly.week.start);
  await click(reviewCopy());
  assert.deepEqual(parseClipboard().existingReports, [reportPath]);
  assert.deepEqual(parseClipboard().evidenceCandidates, [evidencePath]);
  await click(button('验证记录'));
  assert.ok(find(n => n.props.innerHTML?.includes('验收连接恢复')));
  await click(find(n => n.props['aria-label'] === '返回'));
  await click(button('核对连接恢复'));
  assert.equal(nav()[1].props.class, 'active');
  await click(goalsNav());
  await click(reviewCopy());
  assert.equal(parseClipboard().projectPath, projectPath);
  assert.equal(parseClipboard().week.start, weekly.week.start);

  const verificationSource = store.getWorkbenchSnapshot().docs.find(doc => doc.relPath === evidencePath);
  const foreignSource = store.getWorkbenchSnapshot().docs.find(doc => doc.relPath === outsidePath);
  const submitVerification = async label => {
    let form = button(label);
    while (form && form.type !== 'form') form = form.parent;
    assert.ok(form?.props.onSubmit);
    await form.props.onSubmit({ preventDefault: noop });
    await settle();
  };
  await click(button('跟进验证'));
  const claim = '多次断线后仍能恢复连接';
  const criterion = '连续 10 次断线重连，10 次均恢复';
  await fillInput(id('verification-claim'), claim);
  await fillInput(id('verification-criterion'), criterion);
  await submitVerification('保存待验证');
  const checks = async () => (await goals.listProjectVerifications(projectPath)).data;
  const pending = (await checks())[0];
  assert.equal(pending.source.assetId, verificationSource.assetId);
  assert.equal(pending.status, 'pending');
  const createCheck = { action: 'create', projectPath, sourceId: verificationSource.assetId, claim, criterion };
  assert.equal((await goals.updateProjectVerification(createCheck, 'duplicate-verification')).data, pending.id);
  assert.equal((await goals.updateProjectVerification({ ...createCheck, sourceId: foreignSource.assetId })).errorCode,
    'INVALID_VERIFICATION_SOURCE');
  assert.equal((await checks()).length, 1);
  const firstOutcome = { action: 'record', projectPath, id: pending.id, version: pending.version,
    outcome: 'failed', observation: '第 7 次连接未恢复', evidence: 'RUN-101' };
  assert.equal((await goals.updateProjectVerification({ ...firstOutcome, evidence: '' })).errorCode, 'INVALID_VERIFICATION');

  await click(button('录入实测结果'));
  await chooseOption(id('verification-outcome'), 'failed');
  await fillInput(id('verification-observation'), firstOutcome.observation);
  await fillInput(id('verification-evidence'), firstOutcome.evidence);
  await submitVerification('保存实测结果');
  assert.equal((await checks())[0].status, 'failed');
  assert.equal((await goals.updateProjectVerification(firstOutcome)).errorCode, 'STALE_VERIFICATION');
  await click(button('重新验证'));
  assert.equal((await checks())[0].status, 'pending');
  await click(reviewCopy());
  const retryPacket = parseClipboard().verification[0];
  assert.equal(retryPacket.status, 'pending');
  assert.equal(retryPacket.latestAttempt.outcome, 'failed');

  const receiptPath = projectPath + '/实测回执.md';
  writeFileSync(resolve(root, receiptPath), '# 实测回执\n\n第一轮通过记录。');
  await syncReviewFiles([receiptPath]);
  const receipt = store.getWorkbenchSnapshot().docs.find(doc => doc.relPath === receiptPath);
  await click(button('录入实测结果'));
  await chooseOption(id('verification-outcome'), 'passed');
  await fillInput(id('verification-observation'), '修正后 10 次均恢复');
  await chooseOption(id('verification-evidence-file'), receipt.assetId);
  await submitVerification('保存实测结果');
  await click(reviewCopy());
  const verifiedPacket = parseClipboard().verification[0];
  assert.equal(verifiedPacket.status, 'passed');
  assert.equal(verifiedPacket.latestAttempt.evidencePath, receiptPath);
  assert.equal(verifiedPacket.attemptCount, 2);
  await click(button('复制已验证证据'));
  assert.match(clipboard, /已验证证据/);
  assert.match(clipboard, /修正后 10 次均恢复/);
  assert.ok(!clipboard.includes('第 7 次连接未恢复'));
  assert.deepEqual((await goals.listProjectVerifications('03-projects/其他项目')).data, []);
  assert.equal(readFileSync(resolve(root, evidencePath), 'utf8'), '# 项目验证\n\n验收连接恢复。');

  writeFileSync(resolve(root, receiptPath), '# 实测回执\n\n记录已补充一轮压力数据，需要重新核实。');
  await syncReviewFiles([receiptPath]);
  await click(reviewCopy());
  assert.equal(parseClipboard().verification[0].status, 'needs_review');
  assert.deepEqual(parseClipboard().verification[0].reviewReasons, ['evidence_changed']);
  assert.ok(find(n => n.text === '待复核'));
  assert.equal(button('复制已验证证据').props.disabled, true);
  assert.equal((await checks())[0].attempts.length, 2);
  await click(button('重新验证'));
  await click(button('录入实测结果'));
  await chooseOption(id('verification-outcome'), 'passed');
  await fillInput(id('verification-observation'), '核实新回执，压力数据下同样通过');
  await chooseOption(id('verification-evidence-file'), receipt.assetId);
  await submitVerification('保存实测结果');
  await click(reviewCopy());
  assert.equal(parseClipboard().verification[0].status, 'passed');
  assert.deepEqual(parseClipboard().verification[0].reviewReasons, []);

  const movedReceiptPath = projectPath + '/已核对回执.md';
  renameSync(resolve(root, receiptPath), resolve(root, movedReceiptPath));
  await syncReviewFiles([receiptPath, movedReceiptPath]);
  await click(button('复制已验证证据'));
  assert.ok(clipboard.includes(movedReceiptPath));

  const evidenceRow = find(n => n.type === 'li' && n.children.some(child => child.text === '验证记录'));
  await click(evidenceRow.children.find(child => child.text === '加入重点回顾'));
  assert.equal((await goals.readingReminders()).data, false);
  await click(button('启用系统回顾提醒'));
  assert.equal((await goals.readingReminders()).data, true);
  await click(button('停用系统回顾提醒'));
  assert.equal((await goals.readingReminders()).data, false);
  const readingRows = async () => (await goals.listReadingReviews()).data;
  const [reading] = await readingRows();
  assert.equal(reading.source.assetId, verificationSource.assetId);
  assert.deepEqual(reading.attempts, []);
  const beforeReview = store.getWorkbenchSnapshot().docs.find(doc => doc.assetId === verificationSource.assetId).readStatus;
  await click(button('开始回顾'));
  const readingDialog = () => find(n => n.type === 'dialog' && n.props['aria-labelledby'] === 'reading-review-dialog-title');
  assert.equal(readingDialog().open, true);
  assert.equal(button('打开当前文件'), undefined);
  await fillInput(id('reading-review-answer'), '回归记录说明基本恢复路径，压力场景仍需要验证。');
  await fillInput(id('reading-review-claim'), '高并发时连接恢复仍然稳定');
  await submitVerification('保存理解并对照');
  const [answered] = await readingRows();
  const round = answered.attempts[0];
  assert.equal(answered.status, 'feedback');
  assert.ok(round.snapshotVersion);
  assert.ok(find(n => n.props.class === 'reading-review-source')?.text.includes('验收连接恢复'));
  assert.equal(store.getWorkbenchSnapshot().docs.find(doc => doc.assetId === verificationSource.assetId).readStatus, beforeReview);
  const original = '# 项目验证\n\n验收连接恢复。';
  writeFileSync(resolve(root, evidencePath), original + '\n\n后续更新：补压力结果。');
  await syncReviewFiles([evidencePath]);
  assert.equal((await readingRows())[0].sourceChanged, true);
  assert.equal((await goals.readingReviewSnapshot(reading.id, round.id)).data, original);
  await fillInput(id('reading-feedback-evidence'), '原文仅覆盖常规恢复路径');
  await fillInput(id('reading-feedback-suggestion'), '补一轮高并发验证后再读');
  await fillInput(id('reading-review-next-date'), '2099-01-10');
  await submitVerification('保存对照反馈');
  assert.equal((await readingRows())[0].attempts[0].nextDate, '2099-01-10');
  await click(button('转入项目验证'));
  assert.equal(Boolean(readingDialog()?.open), false);
  assert.equal(id('verification-claim').value, '高并发时连接恢复仍然稳定');
  await fillInput(id('verification-criterion'), '100 个并发连接均恢复');
  await submitVerification('保存待验证');
  const fromReading = (await checks()).find(row => row.claim === '高并发时连接恢复仍然稳定');
  assert.deepEqual(fromReading?.readingReviews, [{ reviewId: reading.id, attemptId: round.id }]);
  await click(button('查看本轮回顾'));
  assert.equal(readingDialog().open, true);
  assert.equal(find(n => n.props.class === 'reading-review-source').text, original);
  await click(button('关闭回顾'));
  await click(favoriteNav());
  await click(button('延后一天'));
  assert.equal((await readingRows())[0].deferredUntil, '2099-01-11');
  assert.equal((await readingRows())[0].attempts[0].nextDate, '2099-01-10');

  await click(button('开始回顾'));
  assert.equal(button('打开当前文件'), undefined);
  await fillInput(id('reading-review-answer'), '第二轮核对新增的压力测试。');
  await submitVerification('保存理解并对照');
  const [firstRound, secondRound] = (await readingRows()).find(row => row.id === reading.id).attempts;
  assert.equal(firstRound.id, round.id);
  assert.notEqual(secondRound.snapshotVersion, firstRound.snapshotVersion);
  assert.equal((await readingRows()).find(row => row.id === reading.id).sourceChanged, false);
  assert.equal(find(n => n.props.class === 'reading-review-source').text, original + '\n\n后续更新：补压力结果。');
  await fillInput(id('reading-feedback-evidence'), '已有压力结果，仍需核对通过条件。');
  await submitVerification('保存对照反馈');
  await click(button('关闭回顾'));
  await click(goalsNav());
  await click(button('查看本轮回顾'));
  assert.equal(find(n => n.props.class === 'reading-review-source').text, original);
  await click(button('关闭回顾'));

  await click(favoriteNav());
  const urlReviewRow = find(n => n.type === 'li' && [...walk(n)].some(child => child.text === linkCapture.captureUrl));
  await click([...walk(urlReviewRow)].find(n => n.type === 'button' && n.text === '加入重点回顾'));
  const webReading = (await readingRows()).find(row => row.source.kind === 'url');
  assert.equal(webReading.source.url, linkCapture.captureUrl);
  assert.equal((await goals.updateReadingReview({ action: 'enqueue',
    target: { kind: 'url', url: 'file:///tmp/external.md', title: '非网页' },
  })).errorCode, 'INVALID_READING_SOURCE');
  assert.equal((await goals.updateReadingReview({ action: 'enqueue',
    target: { kind: 'document', assetId: 'missing-asset' },
  })).errorCode, 'INVALID_READING_SOURCE');
  const replay = { action: 'enqueue', target: { kind: 'url', url: webReading.source.url, title: webReading.source.title } };
  assert.equal((await goals.updateReadingReview(replay, 'reading-url-replay')).data, webReading.id);
  assert.equal((await readingRows()).length, 2);
  assert.ok((await goals.updateReadingReview({ action: 'skip', id: webReading.id, version: webReading.version })).isSuccess);
  const skippedReading = (await readingRows()).find(row => row.id === webReading.id);
  assert.equal(skippedReading.status, 'skipped');
  assert.ok((await goals.updateReadingReview({ action: 'resume', id: skippedReading.id, version: skippedReading.version })).isSuccess);
  assert.equal((await goals.updateReadingReview({ action: 'skip', id: skippedReading.id, version: skippedReading.version })).errorCode, 'STALE_READING_REVIEW');
  const resumedReading = (await readingRows()).find(row => row.id === webReading.id);
  const linkAnswer = { action: 'answer', id: webReading.id, version: resumedReading.version, answer: '先核对外部文档的版本', claim: '' };
  assert.equal((await goals.updateReadingReview(linkAnswer, 'reading-link-answer')).data, webReading.id);
  assert.equal((await goals.updateReadingReview(linkAnswer, 'reading-link-answer')).data, webReading.id);
  const [linkAttempt] = (await readingRows()).find(row => row.id === webReading.id).attempts;
  assert.equal(linkAttempt.source.kind, 'url');
  assert.equal((await goals.readingReviewSnapshot(webReading.id, linkAttempt.id)).errorCode, 'READING_SNAPSHOT_MISSING');
  const foreignResponse = await handlers.get('workbench:reading-review-snapshot')({}, {
    id: reading.id, attemptId: round.id,
  }, { workspaceId: 'other-workspace', requestId: 'cross-vault' });
  assert.equal(foreignResponse.errorCode, 'WORKSPACE_CHANGED');

  store.close();
  store.open(root);
  const verifiedAfterRestart = (await checks()).find(row => row.id === pending.id);
  assert.equal(verifiedAfterRestart.status, 'passed');
  assert.deepEqual(verifiedAfterRestart.attempts.map(attempt => attempt.outcome), ['failed', 'passed', 'passed']);
  const readingAfterRestart = (await readingRows()).find(row => row.id === reading.id);
  assert.equal(readingAfterRestart.status, 'reviewed');
  assert.equal(readingAfterRestart.attempts[0].feedback.evidence, '原文仅覆盖常规恢复路径');
  assert.equal(readingAfterRestart.attempts[1].feedback.evidence, '已有压力结果，仍需核对通过条件。');
  assert.equal((await goals.readingReviewSnapshot(reading.id, round.id)).data, original);
  assert.equal(store.searchWorkbench('capture-smoke').docs.length, 1);
  assert.equal(store.listCaptureDigests().find(digest => digest.captureAssetId === originalNote.assetId)?.status, 'digested');
  assert.equal(store.getWorkbenchSnapshot().docs.filter(doc => doc.captureUrl === linkCapture.captureUrl).length, 1);
  assert.ok(store.getDataDb().listTodos().some(task => task.subtasks.some(sub => sub.title === 'task-smoke')));
  assert.deepEqual((await goals.listGoals()).data.find(row => row.goalId === goalId), changedGoal.data);
  assert.deepEqual((await goals.createGoal(goalDraft, 'smoke-goal')).data, createdGoal.data);
  assert.deepEqual(errors, []);
  console.log('PASS Vue: reading review, version history, project verification, weekly review, favorites and restart');
} finally {
  instance?.unmount();
  store.close();
  rmSync(root, { recursive: true, force: true });
}
