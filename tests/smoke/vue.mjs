// Render real Vue components with an in-memory host and connect the compiled
// preload/IPC adapters to an isolated SQLite workspace. No native desktop needed.
import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import { createRenderer, markRaw, nextTick } from 'vue';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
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
  await click(button('宽幅'));
  assert.deepEqual(savedLayout(), { size: 18, leading: 2.1, serif: true, wide: true });
  assert.match(find(n => n.props.class === 'reader-paper').props.style['--reader-face'], /Songti/);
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
  await click(nav()[2]);
  await openSample();
  assert.ok(reader().props.class.includes('files-main-pane'));
  assert.equal(reader().props['data-reading-tone'], 'ink');
  const inlineCard = find(n => n.props.class === 'files-prose-card wide');
  assert.equal(inlineCard.props.style['--reader-font-size'], '18px');
  assert.equal(inlineCard.props.style['--reader-leading'], '2.1');
  await click(button('重置排版'));
  assert.deepEqual(savedLayout(), { size: 17, leading: 1.85, serif: false, wide: false });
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
  await click(find(n => n.props['aria-label'] === '返回'));
  const homeGoals = find(n => n.props.class === 'home-goal-list');
  assert.ok([...walk(homeGoals)].some(n => n.text === newTitle));
  assert.ok([...walk(homeGoals)].some(n => n.text === '里程碑达成 1/1'));
  assert.ok([...walk(homeGoals)].some(n => n.text === '行动完成 0/1'));
  assert.ok([...walk(homeGoals)].some(n => n.text === '推进中'));

  store.close();
  store.open(root);
  assert.equal(store.searchWorkbench('capture-smoke').docs.length, 1);
  assert.equal(store.getDataDb().listTodos()[0].subtasks[0].title, 'task-smoke');
  assert.deepEqual((await goals.listGoals()).data.find(row => row.goalId === goalId), changedGoal.data);
  assert.deepEqual((await goals.createGoal(goalDraft, 'smoke-goal')).data, createdGoal.data);
  assert.deepEqual(errors, []);
  console.log('PASS Vue: dialogs, capture, tasks, navigation, reader, goals, milestones, references and restart');
} finally {
  instance?.unmount();
  store.close();
  rmSync(root, { recursive: true, force: true });
}
