<script setup lang="ts">
import { useTrash } from '../modules/trash/useTrash';
import { computed, ref, watch } from 'vue';
import type {
  CaptureDigestRecord,
  LocaleCode,
  QuickCaptureInput,
  WorkbenchDoc,
  WorkbenchReview,
} from '../../contracts';
import { formatDocTime } from '../i18n';
import { ICON_PATHS } from '../icons';
import { captureQueue } from '../modules/capture/captureQueue';

type InboxTab = 'pending' | 'digested' | 'all';
type ComposerMode = 'text' | 'link' | 'file' | 'image';

const props = defineProps<{
  inboxDocs: WorkbenchDoc[];
  digests: CaptureDigestRecord[];
  reviews: WorkbenchReview[];
  locale: LocaleCode;
  isDemo: boolean;
  readOnly: boolean;
  busy: boolean;
  initialTab?: InboxTab;
}>();

const emit = defineEmits<{
  'open-doc': [doc: WorkbenchDoc];
  'open-path': [relPath: string];
  'open-url': [url: string];
  'open-lightbox': [src: string, alt: string];
  'open-review': [reviewId: string];
  'convert-todo': [doc: WorkbenchDoc];
  'update-digest': [digestId: string, status: 'pending_review' | 'digested' | 'dismissed'];
  'captured': [docs: WorkbenchDoc[]];
  'refresh': [];
  notify: [text: string, tone?: 'info' | 'error'];
}>();

const en = computed(() => props.locale === 'en-US');
const activeTab = ref<InboxTab>(props.initialTab ?? 'pending');
watch(
  () => props.initialTab,
  (tab) => {
    if (tab) activeTab.value = tab;
  },
);
const searchText = ref('');

// Top zero-friction inline composer state (preserves draft on failure + requestId idempotency)
const mode = ref<ComposerMode>('text');
const textDraft = ref('');
const urlDraft = ref('');
const titleDraft = ref('');
const filePaths = ref<string[]>([]);
const pastedImageDataUrl = ref('');
const pastedImageMime = ref('');
const saving = ref(false);
const errorText = ref('');
const dropActive = ref(false);
let activeRequestId = '';

function ensureRequestId(): string {
  if (!activeRequestId) activeRequestId = crypto.randomUUID();
  return activeRequestId;
}

function clearComposer(): void {
  textDraft.value = '';
  urlDraft.value = '';
  titleDraft.value = '';
  filePaths.value = [];
  pastedImageDataUrl.value = '';
  pastedImageMime.value = '';
  errorText.value = '';
  activeRequestId = '';
  if (mode.value === 'image' || mode.value === 'file') mode.value = 'text';
}

function looksLikeSingleUrl(raw: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(raw.trim());
}

function onTextInput(): void {
  errorText.value = '';
  activeRequestId = '';
  if (mode.value === 'text' && looksLikeSingleUrl(textDraft.value)) {
    urlDraft.value = textDraft.value.trim();
    textDraft.value = '';
    mode.value = 'link';
  }
}

function onComposerPaste(evt: ClipboardEvent): void {
  const items = evt.clipboardData?.items;
  if (!items) return;
  for (const item of Array.from(items)) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (!file) continue;
      evt.preventDefault();
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          pastedImageDataUrl.value = reader.result;
          pastedImageMime.value = file.type || 'image/png';
          mode.value = 'image';
          errorText.value = '';
          activeRequestId = '';
        }
      };
      reader.readAsDataURL(file);
      return;
    }
  }
}

function onComposerDrop(evt: DragEvent): void {
  dropActive.value = false;
  const files = evt.dataTransfer?.files;
  if (!files?.length) return;
  const resolved: string[] = [];
  for (const f of Array.from(files)) {
    const p = window.oneark?.utils?.getPathForFile?.(f) || '';
    if (p) resolved.push(p);
  }
  if (resolved.length) {
    mode.value = 'file';
    filePaths.value = Array.from(new Set([...filePaths.value, ...resolved]));
    errorText.value = '';
    activeRequestId = '';
  }
}

async function pickFiles(): Promise<void> {
  if (!window.oneark?.workspace) return;
  const res = await window.oneark.workspace.pickCaptureFiles();
  if (res.isSuccess && res.data && !res.data.canceled && res.data.filePaths.length) {
    mode.value = 'file';
    filePaths.value = Array.from(new Set([...filePaths.value, ...res.data.filePaths]));
    errorText.value = '';
    activeRequestId = '';
  }
}

async function submitCapture(): Promise<void> {
  if (!window.oneark?.workbench || saving.value || props.readOnly) return;
  const payload: QuickCaptureInput = {
    requestId: ensureRequestId(),
    kind: mode.value,
    text: textDraft.value.trim(),
    url: urlDraft.value.trim(),
    title: titleDraft.value.trim(),
    sourceFilePaths: mode.value === 'file' ? [...filePaths.value] : undefined,
    imageDataUrl: mode.value === 'image' ? pastedImageDataUrl.value : undefined,
    imageMimeType: mode.value === 'image' ? pastedImageMime.value : undefined,
  };

  if (mode.value === 'text' && !payload.text) {
    errorText.value = en.value ? 'Please enter a thought or note first.' : '请先输入灵感或记录内容。';
    return;
  }
  if (mode.value === 'link' && !payload.url) {
    errorText.value = en.value ? 'Please enter a valid http/https URL.' : '请输入有效的网页链接。';
    return;
  }
  if (mode.value === 'file' && !filePaths.value.length) {
    errorText.value = en.value ? 'Please choose or drop at least one file.' : '请先选择或拖入文件。';
    return;
  }
  if (mode.value === 'image' && !pastedImageDataUrl.value) {
    errorText.value = en.value ? 'Paste a screenshot (⌘V) first.' : '请先按 ⌘V 粘贴截图。';
    return;
  }

  saving.value = true;
  errorText.value = '';
  try {
    const res = await window.oneark.workbench.createQuickCapture(payload);
    if (!res.isSuccess || !res.data) {
      errorText.value = res.errorMsg || (en.value ? 'Failed to save capture' : '保存失败，草稿已保留');
      return;
    }
    saving.value = false;
    clearComposer();
    emit('captured', res.data.docs);
    emit(
      'notify',
      en.value ? 'Saved to Quick Notes' : '已存入随手记',
    );
  } finally {
    saving.value = false;
  }
}

function mediaUrlForDoc(doc: WorkbenchDoc): string {
  if (doc.fileTypeCode !== 'image' || !window.oneark) return '';
  const leaf = doc.relPath.split('/').pop() || `${doc.title}.png`;
  return `oneark-preview://media/${encodeURIComponent(doc.assetId)}/${encodeURIComponent(leaf)}?m=${doc.mtimeMs}`;
}

function kindBadgeLabel(doc: WorkbenchDoc): string {
  if (doc.captureKind === 'link' || doc.captureUrl) return en.value ? 'Link' : '链接';
  if (doc.captureKind === 'image' || doc.fileTypeCode === 'image') return en.value ? 'Screenshot' : '截图';
  if (doc.captureKind === 'file' || (doc.fileTypeCode !== 'note' && doc.fileTypeCode !== 'md')) {
    return en.value ? 'File' : '文件';
  }
  return en.value ? 'Note' : '灵感';
}

function basenameOf(p: string): string {
  const norm = p.replaceAll('\\', '/');
  return norm.slice(norm.lastIndexOf('/') + 1) || p;
}

const docsById = computed(() => new Map(props.inboxDocs.map((d) => [d.assetId, d])));
const reviewsById = computed(() => new Map(props.reviews.map((r) => [r.reviewId, r])));

// Group digests by captureAssetId
const digestsByCaptureId = computed(() => {
  const map = new Map<string, CaptureDigestRecord[]>();
  for (const d of props.digests) {
    const arr = map.get(d.captureAssetId) ?? [];
    arr.push(d);
    map.set(d.captureAssetId, arr);
  }
  return map;
});

const pendingDocs = computed(() => captureQueue(props.inboxDocs, props.digests).pending);

const activeDigests = computed(() => props.digests.filter((d) => d.status !== 'dismissed'));

function captureText(doc?: WorkbenchDoc): string {
  return (doc?.body || doc?.capturePreview || '').replace(/^---[\s\S]*?---\s*/, '').trim();
}

function matchesFilter(text: string): boolean {
  const q = searchText.value.trim().toLowerCase();
  if (!q) return true;
  return text.toLowerCase().includes(q);
}

const visiblePendingDocs = computed(() =>
  pendingDocs.value.filter((d) => matchesFilter(`${d.title} ${captureText(d)} ${d.captureUrl ?? ''}`)),
);

const visibleDigests = computed(() =>
  activeDigests.value.filter((d) => {
    const src = docsById.value.get(d.captureAssetId);
    return matchesFilter(`${d.summary} ${d.diffSummary} ${d.targetDocPath} ${src?.title ?? ''} ${captureText(src)}`);
  }),
);

const visibleAllDocs = computed(() =>
  props.inboxDocs.filter((d) => matchesFilter(`${d.title} ${captureText(d)} ${d.captureUrl ?? ''}`)),
);

function digestStatusLabel(status: CaptureDigestRecord['status']): string {
  if (status === 'digested') return en.value ? 'Digested' : '已确认消化';
  if (status === 'dismissed') return en.value ? 'Returned' : '已退回';
  return en.value ? 'New Digest' : '待确认变化';
}

function previewSnippet(doc: WorkbenchDoc): string {
  const raw = captureText(doc);
  if (!raw || raw === doc.title) return '';
  return raw.slice(0, 180) + (raw.length > 180 ? '…' : '');
}
const trash = useTrash();
</script>

<template>
  <div class="inbox-hub">
    <header class="hub-header">
      <div class="hub-header-left">
        <slot name="leading" />
        <div>
          <h1>{{ en ? 'Quick Notes' : '随手记' }}</h1>
          <small class="hub-sub">
            {{
              en
                ? `Save notes, links, screenshots and files. Dream can organize them while keeping the originals.`
                : `记录灵感、链接、截图与文件。运行 Dream 后可查看归纳结果和原件。`
            }}
          </small>
        </div>
      </div>

      <div class="inbox-search-wrap">
        <button v-if="!isDemo" type="button" class="btn" :disabled="busy" @click="emit('refresh')">
          {{ en ? 'Refresh Proposals' : '刷新提案' }}
        </button>
        <input
          v-model="searchText"
          type="search"
          class="inbox-search-input"
          :placeholder="en ? 'Filter captures or digests…' : '筛选随手记或归纳变化…'"
        />
      </div>
    </header>

    <!-- 顶部零摩擦直写流（文字 / 链接 / ⌘V 粘贴截图 / 拖入文件） -->
    <section
      class="card inbox-composer"
      :class="{ 'is-drop-hover': dropActive }"
      @dragover.prevent="dropActive = true"
      @dragleave.prevent="dropActive = false"
      @drop.prevent="onComposerDrop"
      @paste="onComposerPaste"
    >
      <div class="inbox-composer-modes">
        <button
          type="button"
          class="inbox-mode-pill"
          :class="{ active: mode === 'text' }"
          @click="mode = 'text'"
        >
          {{ en ? 'Thought' : '记想法' }}
        </button>
        <button
          type="button"
          class="inbox-mode-pill"
          :class="{ active: mode === 'link' }"
          @click="mode = 'link'"
        >
          {{ en ? 'Link' : '存链接' }}
        </button>
        <button
          type="button"
          class="inbox-mode-pill"
          :class="{ active: mode === 'image' }"
          @click="mode = 'image'"
        >
          {{ en ? 'Screenshot (⌘V)' : '贴截图 (⌘V)' }}
        </button>
        <button
          type="button"
          class="inbox-mode-pill"
          :class="{ active: mode === 'file' }"
          @click="pickFiles"
        >
          {{ en ? 'Attach File' : '拖入/选文件' }}
        </button>
      </div>

      <template v-if="mode === 'text'">
        <textarea
          v-model="textDraft"
          class="inbox-textarea"
          rows="3"
          :disabled="readOnly"
          :placeholder="
            en
              ? 'Jot down a thought, paste a URL, or press ⌘V to paste a screenshot… (⌘+Enter to save)'
              : '随手记下一段灵感、粘贴网页链接，或直接 ⌘V 粘贴截图 / 拖入文件…（⌘+Enter 立即落盘）'
          "
          @input="onTextInput"
          @keydown.meta.enter.prevent="submitCapture"
          @keydown.ctrl.enter.prevent="submitCapture"
        ></textarea>
      </template>

      <template v-else-if="mode === 'link'">
        <div class="inbox-link-fields">
          <input
            v-model="urlDraft"
            type="url"
            class="rev-note-input"
            :placeholder="en ? 'https://…' : '粘贴网页链接 https://…'"
            @keydown.meta.enter.prevent="submitCapture"
          />
          <input
            v-model="titleDraft"
            type="text"
            class="rev-note-input"
            :placeholder="en ? 'Optional title' : '可选标题（留空自动取域名/路径）'"
          />
          <textarea
            v-model="textDraft"
            class="inbox-textarea"
            rows="2"
            :placeholder="en ? 'Why did you save this link? (optional)' : '为什么收藏这条链接 / 一句话摘记（可选）…'"
            @keydown.meta.enter.prevent="submitCapture"
          ></textarea>
        </div>
      </template>

      <template v-else-if="mode === 'image'">
        <div v-if="pastedImageDataUrl" class="inbox-pasted-preview">
          <img
            :src="pastedImageDataUrl"
            alt="Pasted preview"
            class="inbox-pasted-thumb"
            @click="emit('open-lightbox', pastedImageDataUrl, titleDraft || '截图预览')"
          />
          <div class="inbox-pasted-fields">
            <input
              v-model="titleDraft"
              type="text"
              class="rev-note-input"
              :placeholder="en ? 'Screenshot title (optional)' : '截图标题（可选）'"
            />
            <textarea
              v-model="textDraft"
              class="inbox-textarea"
              rows="2"
              :placeholder="en ? 'Add context or takeaway for Dream…' : '补充一句说明，方便 Dream 后续归纳…'"
              @keydown.meta.enter.prevent="submitCapture"
            ></textarea>
            <button type="button" class="link" @click="pastedImageDataUrl = ''; mode = 'text'">
              {{ en ? 'Remove screenshot' : '清除截图' }}
            </button>
          </div>
        </div>
        <div v-else class="inbox-paste-hint">
          {{ en ? 'Press ⌘V anywhere in this box to paste a clipboard image.' : '在此区域直接按 ⌘V 粘贴剪贴板截图，支持 PNG / JPEG / WebP。' }}
        </div>
      </template>

      <template v-else-if="mode === 'file'">
        <div class="inbox-files-stage">
          <div v-if="filePaths.length" class="inbox-file-chips">
            <span v-for="fp in filePaths" :key="fp" class="inbox-file-chip">
              {{ basenameOf(fp) }}
              <button type="button" @click="filePaths = filePaths.filter((x) => x !== fp)">×</button>
            </span>
          </div>
          <div class="flex" style="gap: 8px; flex-wrap: wrap">
            <button type="button" class="btn" @click="pickFiles">
              {{ en ? 'Choose Files' : '选择文件' }}
            </button>
            <input
              v-model="textDraft"
              type="text"
              class="rev-note-input"
              style="flex: 1; min-width: 200px"
              :placeholder="en ? 'Optional note for these files…' : '给这些文件补充一句备注（可选）…'"
              @keydown.meta.enter.prevent="submitCapture"
            />
          </div>
        </div>
      </template>

      <div class="inbox-composer-foot">
        <span v-if="errorText" class="inbox-err-text">{{ errorText }}</span>
        <span v-else class="inbox-foot-hint">
          {{ en ? 'Offline-safe · Originals stay in .ark/inbox/' : '离线安全落盘 · 原件留存于 .ark/inbox/' }}
        </span>
        <button
          type="button"
          class="btn primary"
          :disabled="saving || readOnly"
          @click="submitCapture"
        >
          {{ saving ? (en ? 'Saving…' : '保存中…') : en ? 'Save Capture' : '记入随手记' }}
        </button>
      </div>
    </section>

    <slot name="cycle" :select-tab="(t: InboxTab) => (activeTab = t)" />

    <!-- 三态切换：待归纳 | 已归纳变化 | 全部记录 -->
    <div class="reviews-filter-bar" role="tablist">
      <button
        type="button"
        role="tab"
        class="rev-tab"
        :class="{ active: activeTab === 'pending' }"
        :aria-selected="activeTab === 'pending'"
        @click="activeTab = 'pending'"
      >
        <span>{{ en ? 'Pending Triage' : '待归纳' }}</span>
        <em class="rev-tab-count">{{ pendingDocs.length }}</em>
      </button>
      <button
        type="button"
        role="tab"
        class="rev-tab"
        :class="{ active: activeTab === 'digested' }"
        :aria-selected="activeTab === 'digested'"
        @click="activeTab = 'digested'"
      >
        <span>{{ en ? 'Digested Changes' : '已归纳变化' }}</span>
        <em class="rev-tab-count">{{ activeDigests.length }}</em>
      </button>
      <button
        type="button"
        role="tab"
        class="rev-tab"
        :class="{ active: activeTab === 'all' }"
        :aria-selected="activeTab === 'all'"
        @click="activeTab = 'all'"
      >
        <span>{{ en ? 'All Captures' : '全部记录' }}</span>
        <em class="rev-tab-count">{{ inboxDocs.length }}</em>
      </button>
    </div>

    <!-- 视图 1：已归纳变化（溯源对照卡：源碎片 → 整合后文档 + 具体变化） -->
    <template v-if="activeTab === 'digested'">
      <div v-if="visibleDigests.length" class="digest-cards">
        <article v-for="dig in visibleDigests" :key="dig.digestId" class="card digest-card">
          <div class="digest-card-head">
            <span class="rev-status-chip" :class="dig.status === 'digested' ? 'st-accepted' : 'st-pending'">
              {{ digestStatusLabel(dig.status) }}
            </span>
            <span class="digest-arrow-label">
              {{ en ? 'Fragment → Consolidated Document' : '碎片溯源 → 整合变化' }}
            </span>
            <div class="flex" style="gap: 8px; margin-left: auto">
              <button
                v-if="dig.reviewId && reviewsById.get(dig.reviewId)"
                type="button"
                class="link"
                @click="emit('open-review', dig.reviewId)"
              >
                {{ en ? 'Open Review ›' : '查看关联审批 ›' }}
              </button>
              <button
                v-if="dig.status !== 'digested'"
                type="button"
                class="btn primary"
                :disabled="busy"
                @click="emit('update-digest', dig.digestId, 'digested')"
              >
                {{ en ? 'Confirm Digested' : '确认已消化' }}
              </button>
              <button
                type="button"
                class="btn"
                :disabled="busy"
                @click="emit('update-digest', dig.digestId, 'dismissed')"
              >
                {{ en ? 'Return to Pending' : '退回待归纳' }}
              </button>
            </div>
          </div>

          <div class="digest-compare-grid">
            <!-- 左侧：源碎片原文（永不删除） -->
            <div class="digest-pane is-source">
              <label>{{ en ? 'Original Capture (Preserved)' : '原始随手记（原件保留）' }}</label>
              <template v-if="docsById.get(dig.captureAssetId)">
                <b>{{ docsById.get(dig.captureAssetId)!.title }}</b>
                <p v-if="previewSnippet(docsById.get(dig.captureAssetId)!)">
                  {{ previewSnippet(docsById.get(dig.captureAssetId)!) }}
                </p>
                <button
                  type="button"
                  class="link"
                  @click="emit('open-doc', docsById.get(dig.captureAssetId)!)"
                >
                  {{ en ? 'Read original ›' : '查看原碎片 ›' }}
                </button>
              </template>
              <small v-else>{{ en ? 'Source removed or missing' : '来源已移除或缺失' }}</small>
            </div>

            <!-- 右侧：整合后目标文档与变化摘要 -->
            <div class="digest-pane is-target">
              <label>{{ en ? 'Integrated Into & Key Changes' : '整合去向与新增变化' }}</label>
              <div class="digest-target-link">
                <code>{{ dig.targetDocPath }}</code>
                <button type="button" class="link" @click="emit('open-path', dig.targetDocPath)">
                  {{ en ? 'Read Full Document ›' : '跳读整合全文 ›' }}
                </button>
              </div>
              <p class="digest-summary">{{ dig.summary }}</p>
              <pre v-if="dig.diffSummary" class="digest-diff">{{ dig.diffSummary }}</pre>
            </div>
          </div>
        </article>
      </div>
      <div v-else class="card hub-empty">
        <div class="hub-empty-title">
          {{ searchText.trim() ? (en ? 'No matching digests' : '没有匹配的归纳变化') : (en ? 'No digested changes yet' : '暂无 Dream 归纳变化记录') }}
        </div>
        <p class="hub-empty-desc">
          {{
            en
              ? 'When Dream writes a note with source capture links, the original and resulting changes appear here.'
              : 'Dream 写入带随手记来源的笔记后，这里会显示原碎片、整合文档和变化摘要。'
          }}
        </p>
      </div>
    </template>

    <!-- 视图 2 & 3：待归纳 / 全部记录 -->
    <template v-else>
      <div v-if="(activeTab === 'pending' ? visiblePendingDocs : visibleAllDocs).length" class="inbox-cards">
        <article
          v-for="doc in activeTab === 'pending' ? visiblePendingDocs : visibleAllDocs"
          :key="doc.assetId"
          class="card inbox-card"
          @contextmenu.prevent.stop="trash.menu($event, doc)"
        >
          <div class="inbox-card-top">
            <span class="inbox-kind-pill" :class="`k-${doc.captureKind || doc.fileTypeCode}`">
              {{ kindBadgeLabel(doc) }}
            </span>
            <span v-if="digestsByCaptureId.get(doc.assetId)?.some((d) => d.status !== 'dismissed')" class="rev-status-chip st-accepted">
              {{ en ? 'Digested' : '已有归纳变化' }}
            </span>
            <span v-else class="dream-pending-pill">
              {{ en ? 'Pending Dream' : '待 Dream 归类' }}
            </span>
            <time class="inbox-card-time">{{ formatDocTime(locale, doc) }}</time>
            <button class="tiny doc-more" :aria-label="en ? 'More' : '更多操作'" @click.stop="trash.menu($event, doc)">•••</button>
          </div>

          <div class="inbox-card-body">
            <img
              v-if="doc.fileTypeCode === 'image' && mediaUrlForDoc(doc)"
              :src="mediaUrlForDoc(doc)"
              :alt="doc.title"
              class="inbox-card-thumb"
              @click="emit('open-lightbox', mediaUrlForDoc(doc), doc.title)"
            />
            <div class="inbox-card-text">
              <button type="button" class="inbox-card-title" @click="emit('open-doc', doc)">
                {{ doc.title }}
              </button>
              <a
                v-if="doc.captureUrl"
                href="#"
                class="inbox-card-url"
                @click.prevent="emit('open-url', doc.captureUrl!)"
              >
                {{ doc.captureUrl }}
              </a>
              <p v-if="previewSnippet(doc)" class="inbox-card-snippet">
                {{ previewSnippet(doc) }}
              </p>
            </div>
          </div>

          <div class="inbox-card-actions">
            <button type="button" class="link" @click="emit('open-doc', doc)">
              {{ en ? 'Open' : '阅读原件' }}
            </button>
            <button
              v-if="doc.captureUrl"
              type="button"
              class="link"
              @click="emit('open-url', doc.captureUrl!)"
            >
              {{ en ? 'Open Link' : '打开外链' }}
            </button>
            <button
              type="button"
              class="link"
              @click="emit('convert-todo', doc)"
            >
              <i aria-hidden="true" style="width: 13px; height: 13px; display: inline-flex; vertical-align: -2px; margin-right: 3px">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path :d="ICON_PATHS.tasks" /></svg>
              </i>
              {{ en ? 'Convert to Task' : '转为待办' }}
            </button>
          </div>
        </article>
      </div>
      <div v-else class="card hub-empty">
        <div class="hub-empty-title">
          {{ searchText.trim() ? (en ? 'No matching quick notes' : '没有匹配的随手记') : (en ? 'No quick notes yet' : '还没有随手记') }}
        </div>
        <p class="hub-empty-desc">
          {{ en ? 'Type above, paste a link or screenshot, or drop any file to capture.' : '在上方直接打字、贴链接、按 ⌘V 粘贴截图或拖入文件即可记录。' }}
        </p>
      </div>
    </template>
  </div>
</template>
