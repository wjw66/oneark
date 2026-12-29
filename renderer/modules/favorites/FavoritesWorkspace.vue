<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { LocaleCode, WorkbenchDoc } from '../../../contracts';
import { favoriteUrl, type Favorite, type FavoriteFolder } from '../../../contracts/favorites';
import { ICON_PATHS } from '../../icons';
import type { useFavorites } from './useFavorites';

const props = defineProps<{ model: ReturnType<typeof useFavorites>; locale: LocaleCode; workspaceId?: string;
  queueBusy: boolean; docs: WorkbenchDoc[] }>();
const emit = defineEmits<{
  addLink: [folderId: string | null];
  open: [item: Favorite];
  'queue-capture': [item: Favorite, purpose: string];
  'queue-reading': [item: Favorite];
}>();
const { state, canWrite, error, refresh, save, saving, isCheckingLink, checkLink } = props.model;
const label = (zh: string, english: string) => props.locale === 'en-US' ? english : zh;
const scope = ref('all');
const query = ref('');
const tag = ref('');
const expanded = ref(new Set<string>());
const editingFolder = ref<FavoriteFolder | null>(null);
const editingItem = ref<Favorite | null>(null);
const tagsDraft = ref('');
const editError = ref('');
const archivePreview = ref<Array<{ id: string; title: string; location: string; reason: string }> | null>(null);
const archiveSelected = ref<string[]>([]);
const archiveRevision = ref('');
const archiveTitle = ref<HTMLElement>();

watch(() => props.workspaceId, () => {
  scope.value = 'all';
  query.value = '';
  tag.value = '';
  expanded.value.clear();
  editingFolder.value = null;
  editingItem.value = null;
  archivePreview.value = null;
});
watch(() => props.docs, refresh);

const folders = computed(() => {
  const groups = new Map<string | null, FavoriteFolder[]>();
  for (const folder of state.value?.folders ?? []) {
    const siblings = groups.get(folder.parentId) ?? [];
    siblings.push(folder);
    groups.set(folder.parentId, siblings);
  }
  return groups;
});

const folderRows = computed(() => {
  const rows: Array<{ folder: FavoriteFolder; ancestors: FavoriteFolder[]; path: string }> = [];
  function visit(parent: string | null, ancestors: FavoriteFolder[]): void {
    for (const folder of folders.value.get(parent) ?? []) {
      rows.push({ folder, ancestors, path: [...ancestors, folder].map(item => item.title).join(' / ') });
      visit(folder.id, [...ancestors, folder]);
    }
  }
  visit(null, []);
  return rows;
});

const current = computed(() => folderRows.value.find(row => row.folder.id === scope.value));
const treeRows = computed(() => folderRows.value.filter(row => row.ancestors.every(item => expanded.value.has(item.id))));
const folderOptions = computed(() => folderRows.value.filter(row =>
  row.folder.id !== editingFolder.value?.id && !row.ancestors.some(item => item.id === editingFolder.value?.id),
));
const children = computed(() => ['uncategorized', 'archived'].includes(scope.value) ? [] :
  folders.value.get(current.value?.folder.id ?? null) ?? []);
const heading = computed(() => current.value?.folder.title ?? ({
  uncategorized: label('未分类', 'Uncategorized'),
  archived: label('已归档', 'Archived'),
}[scope.value] ?? label('全部收藏', 'All favorites')));
const activeItems = computed(() => (state.value?.items ?? []).filter(item => !item.archivedAt));
const archivedCount = computed(() => (state.value?.items.length ?? 0) - activeItems.value.length);
const tags = computed(() => [...new Set((state.value?.items ?? []).flatMap(item => item.tags))].sort());
const counts = computed(() => {
  const result = new Map<string | null, number>();
  for (const item of state.value?.items ?? []) result.set(item.folderId, (result.get(item.folderId) ?? 0) + 1);
  return result;
});
const activeCounts = computed(() => {
  const result = new Map<string | null, number>();
  for (const item of activeItems.value) result.set(item.folderId, (result.get(item.folderId) ?? 0) + 1);
  return result;
});
const location = (item: Favorite) => item.kind === 'url' ? item.url : item.relPath;
const documentSource = (item: Favorite) => state.value?.sources?.[item.id];
function archiveReason(item: Favorite): string {
  if (item.kind === 'document' && documentSource(item) === null) return label('索引找不到原件', 'Source is missing');
  if (item.kind === 'url' && item.linkCheck?.outcome === 'gone') return label('网址已失效', 'Link is gone');
  return '';
}
function sourceStatus(item: Favorite): string {
  if (item.kind === 'url') return item.linkCheck ? {
    reachable: label('网址可访问', 'Reachable'),
    gone: label('网址已失效', 'Link is gone'),
    unknown: label('可用性未确认', 'Reachability unconfirmed'),
  }[item.linkCheck.outcome] + (item.linkCheck.status ? ' · HTTP ' + item.linkCheck.status : '') : '';
  const source = documentSource(item);
  if (!source) return archiveReason(item);
  const changed = item.reviewedVersion && item.reviewedVersion !== source.version;
  const moved = item.relPath !== source.relPath;
  if (changed && moved) return label('原件已移动且已更新，待复核', 'Source moved and changed');
  if (changed) return label('原件已更新，待复核', 'Source changed');
  return moved ? label('原件已移动', 'Source moved') : '';
}
const archiveCandidates = computed(() => activeItems.value.filter(item => archiveReason(item)));
const filtered = computed(() => Boolean(query.value.trim() || tag.value));
const items = computed(() => {
  const search = query.value.trim().toLocaleLowerCase();
  const matches = (state.value?.items ?? []).filter(item =>
    (scope.value === 'archived' ? Boolean(item.archivedAt) :
      !item.archivedAt && (scope.value === 'all' || item.folderId === (current.value?.folder.id ?? null)))
    && (!tag.value || item.tags.includes(tag.value))
    && (!search || [item.title, location(item), item.note, ...item.tags].some(text => text.toLocaleLowerCase().includes(search))),
  );
  return current.value ? matches : matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
});
const canDeleteFolder = computed(() => Boolean(current.value && !children.value.length && !counts.value.get(current.value.folder.id)));

watch(folderRows, rows => {
  if (!['all', 'uncategorized', 'archived'].includes(scope.value) && !rows.some(row => row.folder.id === scope.value)) select('all');
});

function select(id: string): void {
  scope.value = id;
  query.value = '';
  tag.value = '';
  editingFolder.value = null;
  editingItem.value = null;
  for (const parent of folderRows.value.find(row => row.folder.id === id)?.ancestors ?? []) {
    expanded.value.add(parent.id);
  }
}

function toggleBranch(id: string): void {
  if (expanded.value.has(id)) expanded.value.delete(id);
  else expanded.value.add(id);
}

function newFolder(parentId: string | null): void {
  editingItem.value = null;
  editingFolder.value = { id: crypto.randomUUID(), title: '', parentId, purpose: '' };
}

function editFolder(folder: FavoriteFolder): void {
  editingItem.value = null;
  editingFolder.value = { ...folder, purpose: folder.purpose ?? '' };
}

async function saveFolder(): Promise<void> {
  const folder = editingFolder.value;
  if (!folder?.title.trim()) return;
  if (await save(draft => {
    const index = draft.folders.findIndex(item => item.id === folder.id);
    if (index === -1) draft.folders.push(folder);
    else draft.folders[index] = folder;
  })) select(folder.id);
}

async function removeFolder(): Promise<void> {
  const folder = current.value?.folder;
  if (!folder || !canDeleteFolder.value) return;
  if (await save(draft => { draft.folders = draft.folders.filter(item => item.id !== folder.id); })) {
    select(folder.parentId ?? 'all');
  }
}

function editItem(item: Favorite): void {
  editingFolder.value = null;
  editingItem.value = { ...item };
  tagsDraft.value = item.tags.join(', ');
  editError.value = '';
}

function queueCapture(item: Favorite): void {
  const row = folderRows.value.find(entry => entry.folder.id === item.folderId);
  const purpose = [row?.folder, ...(row?.ancestors ?? []).slice().reverse()].find(folder => folder?.purpose)?.purpose;
  emit('queue-capture', item, purpose ?? '');
}

async function saveItem(): Promise<void> {
  const item = editingItem.value;
  if (!item?.title.trim()) return;
  const tags = tagsDraft.value.split(/[,，]/).map(value => value.trim()).filter(Boolean);
  let url: string | undefined;
  if (item.kind === 'url') {
    try { url = favoriteUrl(item.url); } catch {
      editError.value = label('请输入有效的 HTTP 或 HTTPS 网址。', 'Enter a valid HTTP or HTTPS address.');
      return;
    }
  }
  if (await save(draft => {
    const index = draft.items.findIndex(entry => entry.id === item.id);
    if (index < 0) return;
    const edited = { ...item, tags };
    if (edited.kind === 'url' && url) {
      edited.url = url;
      const original = draft.items[index];
      if (original.kind === 'url' && original.url !== url) delete edited.linkCheck;
    }
    if (draft.items[index].folderId === item.folderId) draft.items[index] = edited;
    else {
      draft.items.splice(index, 1);
      draft.items.push(edited);
    }
  })) editingItem.value = null;
}

async function acknowledgeSource(item: Favorite) {
  const source = documentSource(item);
  if (!source) return;
  return save(draft => {
    const target = draft.items.find(row => row.id === item.id);
    if (target?.kind === 'document') Object.assign(target, {
      relPath: source.relPath, assetId: source.assetId, reviewedVersion: source.version,
    });
  });
}

function previewArchive(targets: Favorite[], selected: string[] = []) {
  archiveRevision.value = state.value?.revision ?? '';
  archivePreview.value = targets.map(item => ({
    id: item.id, title: item.title, location: location(item),
    reason: archiveReason(item) || label('手动选择', 'Selected manually'),
  }));
  archiveSelected.value = selected;
  void nextTick(() => archiveTitle.value?.focus());
}

const archiveStale = computed(() => archiveRevision.value !== state.value?.revision ||
  Boolean(archivePreview.value?.some(candidate => {
    const item = activeItems.value.find(row => row.id === candidate.id);
    return !item || (candidate.reason !== label('手动选择', 'Selected manually') && archiveReason(item) !== candidate.reason);
  })));
async function applyArchive() {
  if (archiveStale.value || !archiveSelected.value.length) return;
  const checked = new Set(archiveSelected.value);
  const archivedAt = new Date().toISOString();
  if (await save(draft => {
    for (const item of draft.items) if (checked.has(item.id) && !item.archivedAt) item.archivedAt = archivedAt;
  })) {
    archivePreview.value = null;
    editingItem.value = null;
  }
}

async function restoreItem(id: string) {
  await save(draft => { delete draft.items.find(item => item.id === id)?.archivedAt; });
}

async function reorder(item: Favorite, neighbor: Favorite): Promise<void> {
  await save(draft => {
    const a = draft.items.findIndex(entry => entry.id === item.id);
    const b = draft.items.findIndex(entry => entry.id === neighbor.id);
    if (a >= 0 && b >= 0) [draft.items[a], draft.items[b]] = [draft.items[b], draft.items[a]];
  });
}

async function removeItem(id: string): Promise<void> {
  if (await save(draft => { draft.items = draft.items.filter(item => item.id !== id); })) editingItem.value = null;
}
</script>

<template>
  <section class="favorites-workspace">
    <header class="favorites-header">
      <div class="flex"><slot name="leading" /><h1>{{ label('收藏夹', 'Favorites') }}</h1></div>
      <div class="flex">
        <button type="button" class="btn" :disabled="!workspaceId || saving" @click="refresh">{{ label('刷新', 'Refresh') }}</button>
        <button type="button" class="btn primary" :disabled="!canWrite" @click="emit('addLink', current?.folder.id ?? null)">
          ＋ {{ label('收藏网址', 'Save link') }}
        </button>
      </div>
    </header>

    <slot name="reading-review" />

    <p v-if="error" class="favorites-error" role="alert">{{ error }}</p>
    <div class="favorites-layout">
      <nav class="favorites-folders" :aria-label="label('收藏分类', 'Favorite folders')">
        <div class="favorites-folder-head">
          <b>{{ label('文件夹', 'Folders') }}</b>
          <button type="button" class="btn" :disabled="!canWrite" @click="newFolder(null)">{{ label('新建文件夹', 'New folder') }}</button>
        </div>
        <button type="button" class="favorites-folder" :aria-pressed="scope === 'all'" @click="select('all')">
          <span>{{ label('全部收藏', 'All favorites') }}</span><small>{{ activeItems.length }}</small>
        </button>
        <button type="button" class="favorites-folder" :aria-pressed="scope === 'uncategorized'" @click="select('uncategorized')">
          <span>{{ label('未分类', 'Uncategorized') }}</span><small>{{ activeCounts.get(null) ?? 0 }}</small>
        </button>
        <button type="button" class="favorites-folder" :aria-pressed="scope === 'archived'" @click="select('archived')">
          <span>{{ label('已归档', 'Archived') }}</span><small>{{ archivedCount }}</small>
        </button>

        <div v-for="{ folder, ancestors, path } in treeRows" :key="folder.id" class="favorites-tree-row"
          :style="{ '--folder-depth': Math.min(ancestors.length, 6) }">
          <button v-if="folders.has(folder.id)" type="button" class="favorites-disclosure"
            :aria-label="(expanded.has(folder.id) ? label('折叠 ', 'Collapse ') : label('展开 ', 'Expand ')) + folder.title"
            :aria-expanded="expanded.has(folder.id)" @click="toggleBranch(folder.id)">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path :d="ICON_PATHS.arrow" /></svg>
          </button>
          <span v-else class="favorites-disclosure-spacer"></span>
          <button type="button" class="favorites-folder" :aria-pressed="scope === folder.id" :title="path" @click="select(folder.id)">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path :d="ICON_PATHS.folder" /></svg>
            <span>{{ folder.title }}</span><small>{{ activeCounts.get(folder.id) ?? 0 }}</small>
          </button>
        </div>
      </nav>

      <div class="favorites-content">
        <nav v-if="current" class="favorites-breadcrumbs" :aria-label="label('分类路径', 'Folder path')">
          <button type="button" @click="select('all')">{{ label('全部收藏', 'All favorites') }}</button>
          <template v-for="parent in current.ancestors" :key="parent.id">
            <span aria-hidden="true">/</span><button type="button" @click="select(parent.id)">{{ parent.title }}</button>
          </template>
        </nav>

        <div class="favorites-list-head">
          <h2>{{ heading }}</h2>
          <div v-if="current" class="flex favorites-folder-actions">
            <button type="button" class="btn" :disabled="!canWrite" @click="newFolder(current.folder.id)">{{ label('新建子文件夹', 'New subfolder') }}</button>
            <button type="button" class="btn" :disabled="!canWrite" @click="editFolder(current.folder)">{{ label('编辑分类', 'Edit folder') }}</button>
          </div>
          <button v-else-if="scope === 'all' && archiveCandidates.length" type="button" class="btn"
            :disabled="!canWrite" @click="previewArchive(archiveCandidates)">
            {{ label('查看归档建议', 'Review archive suggestions') }} · {{ archiveCandidates.length }}
          </button>
        </div>

        <form v-if="archivePreview" class="favorites-editor favorites-archive-preview" @submit.prevent="applyArchive">
          <h3 ref="archiveTitle" tabindex="-1">{{ label('归档预览', 'Archive preview') }}</h3>
          <p>{{ label('所选内容会移到「已归档」。原件、分类和引用均保留，可随时恢复。',
            'Selected items move to Archived. Source files, folders, and references are kept and can be restored.') }}</p>
          <label v-for="candidate in archivePreview" :key="candidate.id" class="favorites-archive-option">
            <input v-model="archiveSelected" type="checkbox" :value="candidate.id" :disabled="archiveStale || !canWrite" />
            <span><b>{{ candidate.title }}</b><small>{{ candidate.reason }} · {{ candidate.location }}</small></span>
          </label>
          <p v-if="archiveStale" role="alert">{{ label('收藏已变化，请重新预览。', 'Favorites changed. Open a new preview.') }}</p>
          <div class="flex">
            <button type="button" class="btn" @click="archivePreview = null">{{ label('取消归档', 'Cancel archive') }}</button>
            <button type="submit" class="btn primary" :disabled="!canWrite || archiveStale || !archiveSelected.length">
              {{ label('归档所选', 'Archive selected') }} · {{ archiveSelected.length }}
            </button>
          </div>
        </form>

        <form v-if="editingFolder" id="favorite-folder-form" class="favorites-editor" @submit.prevent="saveFolder">
          <label>{{ label('文件夹名称', 'Folder name') }}<input id="favorite-folder-name" v-model="editingFolder.title" required maxlength="80" /></label>
          <label>{{ label('上级文件夹', 'Parent folder') }}
            <select v-model="editingFolder.parentId">
              <option :value="null">{{ label('顶层', 'Top level') }}</option>
              <option v-for="row in folderOptions" :key="row.folder.id" :value="row.folder.id">{{ row.path }}</option>
            </select>
          </label>
          <label>{{ label('这组资料解决什么问题？', 'What does this collection help you do?') }}
            <textarea id="favorite-folder-purpose" v-model="editingFolder.purpose" rows="2" maxlength="500"></textarea>
          </label>
          <div class="flex">
            <button v-if="canDeleteFolder && editingFolder.id === current?.folder.id" type="button" class="btn"
              :disabled="!canWrite" @click="removeFolder">{{ label('删除空文件夹', 'Delete empty folder') }}</button>
            <button type="button" class="btn" @click="editingFolder = null">{{ label('取消', 'Cancel') }}</button>
            <button type="submit" class="btn primary" :disabled="!canWrite">{{ label('保存分类', 'Save folder') }}</button>
          </div>
        </form>

        <p v-if="current?.folder.purpose" class="favorites-purpose">{{ current.folder.purpose }}</p>

        <section v-if="children.length && !filtered" class="favorites-subfolders">
          <h3>{{ label('子文件夹', 'Subfolders') }}</h3>
          <div class="favorites-subfolder-grid">
            <button v-for="folder in children" :key="folder.id" type="button" class="favorites-subfolder-card" @click="select(folder.id)">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path :d="ICON_PATHS.folder" /></svg>
              <span><b>{{ folder.title }}</b><small v-if="folder.purpose">{{ folder.purpose }}</small></span>
            </button>
          </div>
        </section>

        <div v-if="items.length || filtered" class="favorites-filters">
          <label class="favorites-search">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path :d="ICON_PATHS.search" /></svg>
            <input v-model="query" type="search" :aria-label="label('搜索收藏', 'Search favorites')"
              :placeholder="label('搜索收藏', 'Search favorites')" />
          </label>
          <select v-model="tag" :aria-label="label('按标签筛选', 'Filter by tag')">
            <option value="">{{ label('全部标签', 'All tags') }}</option>
            <option v-for="itemTag in tags" :key="itemTag">{{ itemTag }}</option>
          </select>
        </div>

        <h3 v-if="current && items.length" class="favorites-chain-heading">{{ label('资料顺序', 'Resource sequence') }}</h3>
        <ol v-if="items.length" class="favorites-list" :class="{ 'favorites-chain': current && !filtered }">
          <li v-for="(item, index) in items" :key="item.id">
            <span v-if="current && !filtered" class="favorites-step" aria-hidden="true">{{ index + 1 }}</span>
            <div class="favorites-row">
              <button type="button" class="favorites-open" @click="emit('open', item)">
                <span class="favorites-kind" :class="item.kind">
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
                    <path :d="item.kind === 'url' ? ICON_PATHS.link : ICON_PATHS.file" />
                  </svg>
                </span>
                <span><b>{{ item.title }}</b><small>{{ location(item) }}</small></span>
              </button>
              <div class="favorites-item-actions">
                <button v-if="item.archivedAt" type="button" class="btn" :disabled="!canWrite" @click="restoreItem(item.id)">
                  {{ label('恢复收藏', 'Restore favorite') }}
                </button>
                <template v-if="current && !filtered && items.length > 1">
                  <button type="button" class="favorites-order" :aria-label="label('上移', 'Move up')" :title="label('上移', 'Move up')"
                    :disabled="!canWrite || index === 0" @click="reorder(item, items[index - 1])">↑</button>
                  <button type="button" class="favorites-order" :aria-label="label('下移', 'Move down')" :title="label('下移', 'Move down')"
                    :disabled="!canWrite || index === items.length - 1" @click="reorder(item, items[index + 1])">↓</button>
                </template>
                <button v-if="!item.archivedAt" type="button" class="btn" :disabled="!canWrite || queueBusy" @click="queueCapture(item)">
                  {{ label('加入待归纳', 'Queue for review') }}
                </button>
                <button v-if="!item.archivedAt" type="button" class="btn" :disabled="!canWrite" @click="emit('queue-reading', item)">
                  {{ label('加入重点回顾', 'Add to reading review') }}
                </button>
                <button type="button" class="btn" :disabled="!canWrite" @click="editItem(item)">{{ label('整理', 'Organize') }}</button>
              </div>
            </div>
            <div v-if="sourceStatus(item)" class="favorites-context">
              <small>{{ sourceStatus(item) }}</small>
              <time v-if="item.kind === 'url' && item.linkCheck" :datetime="item.linkCheck.checkedAt">
                {{ new Date(item.linkCheck.checkedAt).toLocaleString(locale) }}
              </time>
            </div>
            <div v-if="item.note || item.tags.length" class="favorites-context">
              <p v-if="item.note">{{ item.note }}</p>
              <button v-for="itemTag in item.tags" :key="itemTag" type="button" class="favorites-tag" @click="tag = itemTag">{{ itemTag }}</button>
            </div>
            <form v-if="editingItem?.id === item.id" id="favorite-item-form" class="favorites-editor" @submit.prevent="saveItem">
              <p v-if="editError" role="alert" class="favorites-error">{{ editError }}</p>
              <label>{{ label('标题', 'Title') }}<input v-model="editingItem.title" required maxlength="240" /></label>
              <label v-if="editingItem.kind === 'url'">{{ label('网址', 'Address') }}
                <input v-model="editingItem.url" required maxlength="4096" type="url" />
              </label>
              <p v-if="item.kind === 'document' && documentSource(item)?.relPath !== item.relPath && documentSource(item)">
                {{ label('当前位置', 'Current location') }} · {{ documentSource(item)?.relPath }}
              </p>
              <label>{{ label('移动到文件夹', 'Move to folder') }}
                <select v-model="editingItem.folderId">
                  <option :value="null">{{ label('未分类', 'Uncategorized') }}</option>
                  <option v-for="row in folderRows" :key="row.folder.id" :value="row.folder.id">{{ row.path }}</option>
                </select>
              </label>
              <label>{{ label('标签（逗号分隔）', 'Tags (comma separated)') }}<input v-model="tagsDraft" maxlength="480" /></label>
              <label>{{ label('这份资料怎么用？', 'How should this resource be used?') }}
                <textarea v-model="editingItem.note" rows="2" maxlength="2000"></textarea>
              </label>
              <div class="flex">
                <button v-if="item.kind === 'url' && editingItem.kind === 'url'" type="button" class="btn"
                  :disabled="!canWrite || isCheckingLink(item.id) || item.url !== editingItem.url" @click="checkLink(item.id).then(ok => { if (ok) editingItem = null })">
                  {{ isCheckingLink(item.id) ? label('检查中…', 'Checking…') : label('检查网址', 'Check link') }}
                </button>
                <button v-else-if="documentSource(item)" type="button" class="btn" :disabled="!canWrite"
                  @click="acknowledgeSource(item).then(ok => { if (ok) editingItem = null })">
                  {{ label('确认当前来源', 'Confirm current source') }}
                </button>
                <button v-if="!item.archivedAt" type="button" class="btn" :disabled="!canWrite"
                  @click="previewArchive([item], [item.id]); editingItem = null">
                  {{ label('归档收藏', 'Archive favorite') }}
                </button>
                <button type="button" class="btn" :disabled="!canWrite" @click="removeItem(item.id)">{{ label('移除收藏', 'Remove') }}</button>
                <button type="button" class="btn" @click="editingItem = null">{{ label('取消', 'Cancel') }}</button>
                <button type="submit" class="btn primary" :disabled="!canWrite || saving">{{ label('保存', 'Save') }}</button>
              </div>
            </form>
          </li>
        </ol>
        <div v-else-if="!children.length || filtered" class="favorites-empty">
          <b v-if="state">{{ filtered ? label('未找到匹配的收藏', 'No matches') : label('暂无收藏', 'No favorites') }}</b>
          <b v-else-if="!error">{{ workspaceId ? label('正在读取收藏', 'Loading favorites') : label('请先打开知识库', 'Open a vault first') }}</b>
          <small v-if="state && !filtered">{{ label('保存一个网址，或在文件阅读页收藏文档。', 'Save a link, or bookmark a document while reading.') }}</small>
        </div>
      </div>
    </div>
  </section>
</template>
