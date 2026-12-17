<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import type {
  LocaleCode,
  MemoryBlock,
  MemoryChangeType,
  MemoryDocSummary,
  PersonalMemorySnapshot,
  UpdateMemoryBlockInput,
  WorkbenchReview,
} from '../../contracts';
import { t } from '../i18n';
import { ICON_PATHS } from '../icons';

type MemoryTab = 'overview' | 'style' | 'cognition' | 'timeline' | 'evolution' | 'raw';

const props = defineProps<{
  memory: PersonalMemorySnapshot | null;
  memoryReviews?: WorkbenchReview[];
  loading: boolean;
  locale: LocaleCode;
  isDemo: boolean;
  readOnly: boolean;
  displayName?: string;
}>();

const emit = defineEmits<{
  refresh: [];
  'open-doc': [docId: string];
  'open-path': [relPath: string];
  'open-external': [relPath: string];
  'reveal-file': [relPath: string];
  'open-review': [reviewId: string];
  'rollback-review': [reviewId: string];
  'save-block': [input: UpdateMemoryBlockInput, done: (ok: boolean, errMsg?: string) => void];
}>();

const tr = (key: string, params?: Record<string, string | number>) => t(props.locale, key, params);

const activeTab = ref<MemoryTab>('overview');
const filterQuery = ref('');
const expandedBlocks = ref<Set<string>>(new Set());

// Unified inline block editor state (works from portrait CTA or any tab block!)
const editingBlock = ref<MemoryBlock | null>(null);
const editTitleDraft = ref('');
const editBodyDraft = ref('');
const editSaving = ref(false);
const editError = ref('');
const editTextareaRef = ref<HTMLTextAreaElement | null>(null);

const allEditableBlocks = computed<MemoryBlock[]>(() => {
  const m = props.memory;
  if (!m) return [];
  return [
    ...m.profileBlocks,
    ...m.semanticBlocks,
    ...m.cognitionDomains,
    ...m.episodicTaskBlocks,
    ...m.decisions,
    ...m.feedbackBlocks,
  ];
});

function findBlockById(blockId: string | undefined): MemoryBlock | null {
  if (!blockId) return null;
  return allEditableBlocks.value.find((b) => b.blockId === blockId) ?? null;
}

function startEditBlock(block: MemoryBlock | null): void {
  if (!block || props.readOnly) return;
  editingBlock.value = block;
  const rawHeadingText = block.headingLine.replace(/^#{2,3}\s+/, '').trim();
  editTitleDraft.value = rawHeadingText || block.title;
  editBodyDraft.value = block.rawBody;
  editError.value = '';
  void nextTick(() => {
    const el = editTextareaRef.value;
    if (el && typeof el.focus === 'function') {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  });
}

function startEditById(blockId: string | undefined): void {
  const found = findBlockById(blockId);
  if (found) startEditBlock(found);
}

function cancelEditBlock(): void {
  if (editSaving.value) return;
  editingBlock.value = null;
  editTitleDraft.value = '';
  editBodyDraft.value = '';
  editError.value = '';
}

function submitEditBlock(): void {
  const block = editingBlock.value;
  if (!block || editSaving.value) return;
  editSaving.value = true;
  editError.value = '';
  emit(
    'save-block',
    {
      docId: block.docId,
      relPath: block.relPath,
      expectedMtimeMs: block.mtimeMs,
      expectedHash: block.sourceHash,
      startLine: block.startLine,
      endLine: block.endLine,
      headingLevel: block.headingLevel,
      newTitle: editTitleDraft.value.trim(),
      newBody: editBodyDraft.value,
    },
    (ok, errMsg) => {
      editSaving.value = false;
      if (ok) {
        editingBlock.value = null;
        editTitleDraft.value = '';
        editBodyDraft.value = '';
        editError.value = '';
      } else {
        editError.value =
          errMsg || (props.locale === 'en-US' ? 'Failed to save block.' : '保存记忆块失败，请重试。');
      }
    },
  );
}

function toggleBlockExpand(blockId: string): void {
  const next = new Set(expandedBlocks.value);
  if (next.has(blockId)) next.delete(blockId);
  else next.add(blockId);
  expandedBlocks.value = next;
}

function isExpanded(blockId: string): boolean {
  return expandedBlocks.value.has(blockId);
}

function matchesQuery(block: MemoryBlock): boolean {
  const q = filterQuery.value.trim().toLowerCase();
  if (!q) return true;
  const hay = `${block.title}\n${block.rawBody}\n${block.decisionDate ?? ''}`.toLowerCase();
  return hay.includes(q);
}

const portrait = computed(() => props.memory?.portrait ?? null);
const en = computed(() => props.locale === 'en-US');
const allMemoryReviews = computed(() => props.memoryReviews ?? []);
const pendingMemoryReviews = computed(() =>
  allMemoryReviews.value.filter((r) => r.status === 'pending' || r.status === 'conflict'),
);

function memoryChangeLabel(code?: MemoryChangeType): string {
  if (!code) return en.value ? 'Memory Update' : '记忆更新';
  const map: Record<MemoryChangeType, [string, string]> = {
    fact_change: ['事实变动', 'Fact Change'],
    view_evolution: ['观点演进', 'View Evolution'],
    correction: ['记录纠错', 'Correction'],
    preference: ['场景偏好', 'Preference'],
  };
  return en.value ? map[code][1] : map[code][0];
}

function reviewStatusLabel(status: WorkbenchReview['status']): string {
  const map: Record<WorkbenchReview['status'], [string, string]> = {
    pending: ['待审核', 'Pending'],
    conflict: ['冲突', 'Conflict'],
    deferred: ['已暂缓', 'Deferred'],
    accepted: ['已通过', 'Approved'],
    rolled_back: ['已回滚', 'Rolled back'],
    rejected: ['已拒绝', 'Rejected'],
  };
  return en.value ? map[status][1] : map[status][0];
}
const portraitTitle = computed(
  () => (props.displayName ?? '').trim() || portrait.value?.profileName || tr('nav.memory'),
);
const portraitAvatarChar = computed(() => {
  const name = (props.displayName ?? '').trim() || portrait.value?.profileName || '';
  return name ? (Array.from(name)[0] ?? '') : '';
});

const styleBlocks = computed(() =>
  (props.memory?.profileBlocks ?? []).filter(
    (b) => !b.isMetaSection && (b.kind === 'ai_style' || b.kind === 'generic') && matchesQuery(b),
  ),
);

const semanticBlocks = computed(() =>
  (props.memory?.semanticBlocks ?? []).filter((b) => !b.isMetaSection && matchesQuery(b)),
);

const cognitionDomains = computed(() =>
  (props.memory?.cognitionDomains ?? []).filter((b) => !b.isMetaSection && matchesQuery(b)),
);

const episodicTasks = computed(() =>
  (props.memory?.episodicTaskBlocks ?? []).filter((b) => !b.isMetaSection && matchesQuery(b)),
);

const decisions = computed(() =>
  (props.memory?.decisions ?? []).filter((b) => !b.isMetaSection && matchesQuery(b)),
);

const feedbackBlocks = computed(() =>
  (props.memory?.feedbackBlocks ?? []).filter((b) => !b.isMetaSection && matchesQuery(b)),
);

const recentDecisionsPeek = computed(() => (props.memory?.decisions ?? []).slice(0, 2));
const recentExtrasPeek = computed(() => (props.memory?.extraDocs ?? []).slice(0, 2));

const latestDateLabel = computed(() => {
  const ms = props.memory?.latestUpdatedMs ?? 0;
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
});

function layerTagLabel(layer: MemoryDocSummary['layer']): string {
  if (layer === 'profile') return tr('memory.layerProfile');
  if (layer === 'semantic') return tr('memory.layerSemantic');
  if (layer === 'episodic') return tr('memory.layerEpisodic');
  return tr('memory.layerExtra');
}
</script>

<template>
  <div class="mem-shell">
    <!-- 顶部极简导航条 -->
    <div class="mem-topbar">
      <div class="flex" style="gap: 8px">
        <slot name="sidebar-toggle" />
        <span class="mem-crumb">{{ tr('nav.section.knowledge') }}</span>
        <span class="crumb-sep">/</span>
        <b class="mem-crumb-active">{{ tr('nav.memory') }}</b>
      </div>
      <div class="flex" style="gap: 8px">
        <div class="memory-search-wrap">
          <i aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.search" /></svg>
          </i>
          <input
            id="memoryFilterInput"
            v-model="filterQuery"
            type="text"
            :placeholder="tr('memory.filterPlaceholder')"
          />
          <button
            v-if="filterQuery"
            type="button"
            class="search-clear-btn"
            aria-label="Clear filter"
            @click="filterQuery = ''"
          >×</button>
        </div>
        <button type="button" class="btn" @click="emit('refresh')">{{ tr('btn.refreshNow') }}</button>
      </div>
    </div>

    <div v-if="pendingMemoryReviews.length" class="mem-pending-banner" role="status">
      <div>
        <b>
          {{
            en
              ? `${pendingMemoryReviews.length} memory change proposal(s) awaiting review`
              : `有 ${pendingMemoryReviews.length} 条个人记忆变更待你确认（批准后才写入原文档）`
          }}
        </b>
        <small>{{ pendingMemoryReviews[0].title }}</small>
      </div>
      <button
        type="button"
        class="btn primary"
        @click="emit('open-review', pendingMemoryReviews[0].reviewId)"
      >
        {{ en ? 'Review Now ›' : '前往变更审查 ›' }}
      </button>
    </div>

    <div v-if="loading && !memory" class="card">{{ tr('memory.loading') }}</div>

    <div v-else-if="!memory || memory.totalDocs === 0" class="card memory-empty-card">
      <h2>{{ tr('memory.emptyTitle') }}</h2>
      <p class="muted">{{ tr('memory.emptyDesc') }}</p>
    </div>

    <!-- 主双栏：左精装人物画像名片 + 右分页精炼卡片画布 -->
    <div v-else class="mem-layout">
      <!-- 左栏：精装人物画像名片 -->
      <aside class="mem-portrait-card">
        <div class="mem-portrait-cover" aria-hidden="true">
          <svg viewBox="0 0 320 96" preserveAspectRatio="none">
            <defs>
              <linearGradient id="memWaveBg" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#e7f0eb" />
                <stop offset="55%" stop-color="#eef3ec" />
                <stop offset="100%" stop-color="#f6efe2" />
              </linearGradient>
            </defs>
            <rect width="320" height="96" fill="url(#memWaveBg)" />
            <circle cx="268" cy="24" r="46" fill="#1b604f" fill-opacity="0.06" />
            <circle cx="220" cy="78" r="36" fill="#bb804f" fill-opacity="0.07" />
          </svg>
          <span class="mem-status-pill">
            <i class="status-dot"></i>
            {{ tr('memory.syncedTag') }}
          </span>
        </div>

        <div class="mem-portrait-body">
          <div class="mem-portrait-avatar" aria-hidden="true">
            <template v-if="portraitAvatarChar">{{ portraitAvatarChar }}</template>
            <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.user" /></svg>
          </div>

          <h1 class="mem-portrait-name">{{ portraitTitle }}</h1>
          <p v-if="portrait?.headline" class="mem-portrait-role">{{ portrait.headline }}</p>
          <p v-if="portrait?.metaLine" class="mem-portrait-meta">
            <span>{{ portrait.metaLine }}</span>
          </p>

          <p v-if="portrait?.bio" class="mem-portrait-bio">{{ portrait.bio }}</p>

          <div v-if="portrait?.tags.length" class="mem-portrait-tags">
            <span v-for="tag in portrait.tags" :key="tag" class="mem-domain-pill">{{ tag }}</span>
          </div>

          <div class="mem-portrait-stats">
            <div>
              <strong>{{ String(memory.totalBlocks).padStart(2, '0') }}</strong>
              <small>{{ tr('memory.kpiBlocks') }}</small>
            </div>
            <div>
              <strong>{{ String(memory.decisions.length).padStart(2, '0') }}</strong>
              <small>{{ tr('memory.kpiDecisions') }}</small>
            </div>
            <div>
              <strong>{{ String(memory.totalDocs).padStart(2, '0') }}</strong>
              <small>{{ tr('memory.kpiDocs') }}</small>
            </div>
          </div>

          <button
            v-if="!readOnly && portrait?.editProfileBlockId"
            type="button"
            class="btn primary mem-portrait-cta"
            @click="startEditById(portrait.editProfileBlockId)"
          >
            {{ tr('memory.editProfileCta') }} ↗
          </button>
          <button
            v-else-if="memory.profileDoc"
            type="button"
            class="btn mem-portrait-cta"
            @click="emit('open-doc', memory.profileDoc.docId)"
          >
            {{ tr('memory.openSource') }} ↗
          </button>
        </div>
      </aside>

      <!-- 右栏：分层精炼画布 + 底部动态卡片 -->
      <div class="mem-canvas-col">
        <!-- 极简按块编辑器（点击任意「编辑」浮现于画布顶部，改完即原子回写 .md） -->
        <section v-if="editingBlock" class="mem-editor-panel">
          <div class="mem-editor-head">
            <div>
              <span class="mem-layer-pill l1">{{ layerTagLabel(editingBlock.layer) }}</span>
              <small style="margin-left: 8px; color: var(--ink-soft)">{{ editingBlock.relPath }}</small>
            </div>
            <button type="button" class="link" :disabled="editSaving" @click="cancelEditBlock">
              {{ tr('btn.close') }}
            </button>
          </div>
          <input
            v-model="editTitleDraft"
            type="text"
            class="mem-edit-title"
            :aria-label="tr('memory.blockTitle')"
          />
          <textarea
            ref="editTextareaRef"
            v-model="editBodyDraft"
            rows="7"
            class="mem-edit-textarea"
            @keydown.meta.enter.prevent="submitEditBlock"
            @keydown.ctrl.enter.prevent="submitEditBlock"
            @keydown.esc.prevent="cancelEditBlock"
          ></textarea>
          <p v-if="editError" class="mem-edit-error">{{ editError }}</p>
          <div class="mem-edit-foot">
            <small>{{ tr('memory.editLineHint', { path: editingBlock.relPath, start: editingBlock.startLine + 1, end: editingBlock.endLine }) }}</small>
            <div class="flex">
              <button type="button" class="btn" :disabled="editSaving" @click="cancelEditBlock">{{ tr('btn.close') }}</button>
              <button type="button" class="btn primary" :disabled="editSaving" @click="submitEditBlock">
                {{ editSaving ? tr('capture.saving') : tr('btn.save') }}
              </button>
            </div>
          </div>
        </section>

        <!-- 主分页卡片 -->
        <section class="mem-canvas-card">
          <div class="mem-tabs-bar" role="tablist">
            <button
              type="button"
              role="tab"
              :aria-selected="activeTab === 'overview'"
              :class="{ active: activeTab === 'overview' }"
              @click="activeTab = 'overview'"
            >{{ tr('memory.tabOverview') }}</button>
            <button
              type="button"
              role="tab"
              :aria-selected="activeTab === 'style'"
              :class="{ active: activeTab === 'style' }"
              @click="activeTab = 'style'"
            >{{ tr('memory.tabStyle') }}</button>
            <button
              type="button"
              role="tab"
              :aria-selected="activeTab === 'cognition'"
              :class="{ active: activeTab === 'cognition' }"
              @click="activeTab = 'cognition'"
            >{{ tr('memory.tabCognition') }}</button>
            <button
              type="button"
              role="tab"
              :aria-selected="activeTab === 'timeline'"
              :class="{ active: activeTab === 'timeline' }"
              @click="activeTab = 'timeline'"
            >
              {{ tr('memory.tabTimeline') }}
              <em v-if="memory.decisions.length" class="tab-count">{{ memory.decisions.length }}</em>
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="activeTab === 'evolution'"
              :class="{ active: activeTab === 'evolution' }"
              @click="activeTab = 'evolution'"
            >
              {{ en ? 'Evolution' : '演进轨迹' }}
              <em v-if="allMemoryReviews.length" class="tab-count">{{ allMemoryReviews.length }}</em>
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="activeTab === 'raw'"
              :class="{ active: activeTab === 'raw' }"
              @click="activeTab = 'raw'"
            >{{ tr('memory.tabRaw') }}</button>
          </div>

          <!-- Tab 1: 画像概览（极简留白 + 2×2 核心维度，零长文轰炸） -->
          <div v-if="activeTab === 'overview'" class="mem-tab-body">
            <div v-if="portrait?.focusNow" class="mem-overview-section">
              <div class="mem-sec-head">
                <h2>{{ tr('memory.focusHeading') }}</h2>
                <button
                  v-if="!readOnly && portrait.focusBlockId"
                  type="button"
                  class="mem-inline-edit"
                  @click="startEditById(portrait.focusBlockId)"
                >{{ tr('memory.editBlock') }}</button>
              </div>
              <p class="mem-focus-quote">{{ portrait.focusNow }}</p>
            </div>

            <div v-if="portrait?.quadrants.length" class="mem-overview-section">
              <div class="mem-sec-head">
                <h2>{{ tr('memory.coreFacetsHeading') }}</h2>
                <button
                  v-if="!readOnly && portrait.editProfileBlockId"
                  type="button"
                  class="mem-inline-edit"
                  @click="startEditById(portrait.editProfileBlockId)"
                >{{ tr('memory.editBlock') }}</button>
              </div>
              <div class="mem-quad-grid">
                <div v-for="(q, idx) in portrait.quadrants" :key="idx" class="mem-quad-cell">
                  <small>{{ q.label }}</small>
                  <b>{{ q.value }}</b>
                </div>
              </div>
            </div>

            <div class="mem-overview-section mem-about-strip">
              <h2>{{ tr('memory.aboutHeading') }}</h2>
              <p>
                {{ tr('memory.aboutDesc', { date: latestDateLabel || '—' }) }}
                <button
                  v-if="memory.profileDoc"
                  type="button"
                  class="link"
                  style="margin-left: 8px"
                  @click="activeTab = 'raw'"
                >{{ tr('memory.viewRaw') }} ›</button>
              </p>
            </div>
          </div>

          <!-- Tab 2: 协作偏好（L1 AI 风格，精简 2 列卡片 + 长纪律默认折叠） -->
          <div v-else-if="activeTab === 'style'" class="mem-tab-body">
            <template v-if="styleBlocks.length">
              <article v-for="block in styleBlocks" :key="block.blockId" class="mem-sub-block">
                <div class="mem-sec-head">
                  <h2>{{ block.title }}</h2>
                  <button
                    v-if="!readOnly"
                    type="button"
                    class="mem-inline-edit"
                    @click="startEditBlock(block)"
                  >{{ tr('memory.editBlock') }}</button>
                </div>

                <div v-if="block.keyValues.length" class="mem-quad-grid">
                  <div v-for="(kv, idx) in block.keyValues" :key="idx" class="mem-quad-cell">
                    <small>{{ kv.label }}</small>
                    <p>{{ kv.value }}</p>
                  </div>
                </div>

                <div v-if="block.bullets.length" class="mem-collapsible-list">
                  <ul class="mem-bullet-list">
                    <li
                      v-for="(item, idx) in (isExpanded(block.blockId) ? block.bullets : block.bullets.slice(0, 3))"
                      :key="idx"
                    >{{ item }}</li>
                  </ul>
                  <button
                    v-if="block.bullets.length > 3"
                    type="button"
                    class="link mem-expand-btn"
                    @click="toggleBlockExpand(block.blockId)"
                  >
                    {{
                      isExpanded(block.blockId)
                        ? tr('btn.collapse')
                        : tr('memory.expandMoreItems', { n: block.bullets.length - 3 })
                    }}
                  </button>
                </div>
              </article>
            </template>
            <p v-else class="empty">{{ tr('search.empty') }}</p>
          </div>

          <!-- Tab 3: 认知与背景（L2 语义记忆，按块精简 + 长内容折叠） -->
          <div v-else-if="activeTab === 'cognition'" class="mem-tab-body">
            <div v-if="cognitionDomains.length" class="mem-overview-section">
              <div class="mem-sec-head">
                <h2>{{ tr('memory.cognitionGridTitle') }}</h2>
              </div>
              <div class="mem-quad-grid">
                <article
                  v-for="dom in cognitionDomains"
                  :key="dom.blockId"
                  class="mem-quad-cell editable"
                >
                  <div class="mem-cell-head">
                    <b>{{ dom.title }}</b>
                    <span v-if="dom.isPending" class="mem-pending-badge">{{ tr('memory.pendingTag') }}</span>
                    <button
                      v-if="!readOnly"
                      type="button"
                      class="mem-inline-edit"
                      @click="startEditBlock(dom)"
                    >{{ tr('memory.editBlock') }}</button>
                  </div>
                  <p v-if="dom.bullets[0] || dom.paragraphs[0]" class="mem-cell-text">
                    {{ dom.bullets[0] || dom.paragraphs[0] }}
                  </p>
                  <ul v-if="isExpanded(dom.blockId) && dom.bullets.length > 1" class="mem-bullet-list" style="margin-top: 6px">
                    <li v-for="(it, idx) in dom.bullets.slice(1)" :key="idx">{{ it }}</li>
                  </ul>
                  <button
                    v-if="dom.bullets.length > 1"
                    type="button"
                    class="link mem-expand-btn"
                    @click="toggleBlockExpand(dom.blockId)"
                  >
                    {{ isExpanded(dom.blockId) ? tr('btn.collapse') : tr('memory.expandMoreItems', { n: dom.bullets.length - 1 }) }}
                  </button>
                </article>
              </div>
            </div>

            <div v-if="semanticBlocks.length" class="mem-overview-section">
              <article v-for="block in semanticBlocks" :key="block.blockId" class="mem-sub-block">
                <div class="mem-sec-head">
                  <div class="flex" style="gap: 8px">
                    <h2>{{ block.title }}</h2>
                    <span v-if="block.isPending" class="mem-pending-badge">{{ tr('memory.pendingTag') }}</span>
                  </div>
                  <button
                    v-if="!readOnly"
                    type="button"
                    class="mem-inline-edit"
                    @click="startEditBlock(block)"
                  >{{ tr('memory.editBlock') }}</button>
                </div>

                <dl v-if="block.keyValues.length" class="mem-kv-list">
                  <div
                    v-for="(kv, idx) in (isExpanded(block.blockId) ? block.keyValues : block.keyValues.slice(0, 3))"
                    :key="idx"
                    class="mem-kv-row"
                  >
                    <dt>{{ kv.label }}</dt>
                    <dd>{{ kv.value }}</dd>
                  </div>
                </dl>
                <ul v-if="block.bullets.length" class="mem-bullet-list">
                  <li
                    v-for="(item, idx) in (isExpanded(block.blockId) ? block.bullets : block.bullets.slice(0, 3))"
                    :key="idx"
                  >{{ item }}</li>
                </ul>
                <p v-for="(p, idx) in (isExpanded(block.blockId) ? block.paragraphs : block.paragraphs.slice(0, 2))" :key="idx" class="mem-para">
                  {{ p }}
                </p>
                <button
                  v-if="block.keyValues.length > 3 || block.bullets.length > 3 || block.paragraphs.length > 2"
                  type="button"
                  class="link mem-expand-btn"
                  @click="toggleBlockExpand(block.blockId)"
                >
                  {{ isExpanded(block.blockId) ? tr('btn.collapse') : tr('memory.expandFull') }}
                </button>
              </article>
            </div>
            <p v-if="!cognitionDomains.length && !semanticBlocks.length" class="empty">{{ tr('search.empty') }}</p>
          </div>

          <!-- Tab 4: 决策与轨迹（L3 情景记忆） -->
          <div v-else-if="activeTab === 'timeline'" class="mem-tab-body">
            <div v-if="decisions.length" class="mem-overview-section">
              <div class="mem-sec-head">
                <h2>{{ tr('memory.decisionTimelineTitle') }}</h2>
              </div>
              <div class="decision-timeline">
                <article v-for="dec in decisions" :key="dec.blockId" class="decision-node">
                  <div class="decision-rail" aria-hidden="true">
                    <span class="decision-dot"></span>
                  </div>
                  <div class="mem-quad-cell decision-lite">
                    <div class="mem-cell-head">
                      <span v-if="dec.decisionDate" class="decision-date">{{ dec.decisionDate }}</span>
                      <b>{{ dec.title }}</b>
                      <button
                        v-if="!readOnly"
                        type="button"
                        class="mem-inline-edit"
                        @click="startEditBlock(dec)"
                      >{{ tr('memory.editBlock') }}</button>
                    </div>
                    <p v-if="dec.decisionFields?.choice" class="decision-lite-choice">
                      {{ dec.decisionFields.choice }}
                    </p>
                    <div v-if="isExpanded(dec.blockId)" class="decision-extra-fields">
                      <p v-if="dec.decisionFields?.reason"><b>{{ tr('memory.decReason') }}：</b>{{ dec.decisionFields.reason }}</p>
                      <p v-if="dec.decisionFields?.abandoned"><b>{{ tr('memory.decAbandoned') }}：</b>{{ dec.decisionFields.abandoned }}</p>
                      <p v-if="dec.decisionFields?.outcome"><b>{{ tr('memory.decOutcome') }}：</b>{{ dec.decisionFields.outcome }}</p>
                    </div>
                    <button
                      v-if="dec.decisionFields?.reason || dec.decisionFields?.outcome || dec.decisionFields?.abandoned"
                      type="button"
                      class="link mem-expand-btn"
                      @click="toggleBlockExpand(dec.blockId)"
                    >
                      {{ isExpanded(dec.blockId) ? tr('btn.collapse') : tr('memory.expandDecisionDetail') }}
                    </button>
                  </div>
                </article>
              </div>
            </div>

            <div v-if="episodicTasks.length || feedbackBlocks.length" class="mem-overview-section">
              <article
                v-for="block in [...episodicTasks, ...feedbackBlocks]"
                :key="block.blockId"
                class="mem-sub-block"
              >
                <div class="mem-sec-head">
                  <h2>{{ block.title }}</h2>
                  <button
                    v-if="!readOnly"
                    type="button"
                    class="mem-inline-edit"
                    @click="startEditBlock(block)"
                  >{{ tr('memory.editBlock') }}</button>
                </div>
                <dl v-if="block.keyValues.length" class="mem-kv-list">
                  <div
                    v-for="(kv, idx) in (isExpanded(block.blockId) ? block.keyValues : block.keyValues.slice(0, 3))"
                    :key="idx"
                    class="mem-kv-row"
                  >
                    <dt>{{ kv.label }}</dt>
                    <dd>{{ kv.value }}</dd>
                  </div>
                </dl>
                <ul v-if="block.bullets.length" class="mem-bullet-list">
                  <li
                    v-for="(item, idx) in (isExpanded(block.blockId) ? block.bullets : block.bullets.slice(0, 3))"
                    :key="idx"
                  >{{ item }}</li>
                </ul>
                <button
                  v-if="block.keyValues.length > 3 || block.bullets.length > 3"
                  type="button"
                  class="link mem-expand-btn"
                  @click="toggleBlockExpand(block.blockId)"
                >
                  {{ isExpanded(block.blockId) ? tr('btn.collapse') : tr('memory.expandFull') }}
                </button>
              </article>
            </div>
            <p v-if="!decisions.length && !episodicTasks.length && !feedbackBlocks.length" class="empty">{{ tr('search.empty') }}</p>
          </div>

          <!-- Tab 5: 记忆演进轨迹（区分事实变动 / 观点演进 / 记录纠错 / 场景偏好） -->
          <div v-else-if="activeTab === 'evolution'" class="mem-tab-body">
            <div v-if="allMemoryReviews.length" class="mem-evo-list">
              <article v-for="rev in allMemoryReviews" :key="rev.reviewId" class="card mem-evo-card">
                <div class="mem-evo-head">
                  <span
                    class="mem-change-chip"
                    :class="rev.memoryChangeType ? `mc-${rev.memoryChangeType}` : 'mc-preference'"
                  >
                    {{ memoryChangeLabel(rev.memoryChangeType) }}
                  </span>
                  <span class="rev-status-chip" :class="`st-${rev.status}`">
                    {{ reviewStatusLabel(rev.status) }}
                  </span>
                  <b>{{ rev.title }}</b>
                  <time v-if="rev.appliedAt || rev.decidedAt || rev.createdAt">
                    {{ (rev.appliedAt || rev.decidedAt || rev.createdAt || '').slice(0, 16).replace('T', ' ') }}
                  </time>
                </div>
                <p v-if="rev.beforeText" class="mem-evo-before">
                  {{ en ? 'Before: ' : '原内容：' }}{{ rev.beforeText }}
                </p>
                <p class="mem-evo-body">{{ rev.editedSuggestion || rev.suggestion }}</p>
                <div class="mem-evo-foot">
                  <span>{{ rev.evidence || rev.targetPath || '' }}</span>
                  <div class="flex" style="gap: 10px">
                    <button
                      v-if="rev.targetPath"
                      type="button"
                      class="link"
                      @click="emit('open-path', rev.targetPath!)"
                    >
                      {{ en ? 'Open source' : '打开原文档' }}
                    </button>
                    <button
                      type="button"
                      class="link"
                      @click="emit('open-review', rev.reviewId)"
                    >
                      {{ rev.status === 'pending' || rev.status === 'conflict' ? (en ? 'Review ›' : '去审批 ›') : (en ? 'Inspect' : '查看详情') }}
                    </button>
                    <button
                      v-if="rev.status === 'accepted' && rev.canRollback"
                      type="button"
                      class="link"
                      @click="emit('rollback-review', rev.reviewId)"
                    >
                      {{ en ? 'Rollback' : '撤销回滚' }}
                    </button>
                  </div>
                </div>
              </article>
            </div>
            <p v-else class="empty">
              {{
                en
                  ? 'No approved or pending memory evolution records yet. Agent memory proposals will appear here with full provenance.'
                  : '暂无记忆演进记录。外部 Agent 提交个人记忆提案并经你审批后，四类演进轨迹与依据将沉淀在此。'
              }}
            </p>
          </div>

          <!-- Tab 6: 原始文档与补充笔记 -->
          <div v-else class="mem-tab-body">
            <div v-for="doc in memory.allDocs" :key="doc.docId" class="file-row">
              <button type="button" class="file" @click="emit('open-doc', doc.docId)">
                <i aria-hidden="true" class="round">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.file" /></svg>
                </i>
                <span>
                  <b>
                    {{ doc.title }}
                    <em class="mem-layer-pill small" :class="`l-${doc.layer}`">{{ layerTagLabel(doc.layer) }}</em>
                  </b>
                  <small>{{ doc.relPath }} · {{ doc.updatedAtLabel }}</small>
                </span>
              </button>
              <button
                v-if="!isDemo"
                type="button"
                class="link file-unread"
                @click.stop="emit('open-external', doc.relPath)"
              >{{ tr('btn.openExternal') }}</button>
              <button
                v-if="!isDemo"
                type="button"
                class="link file-unread"
                @click.stop="emit('reveal-file', doc.relPath)"
              >{{ tr('btn.revealFinder') }}</button>
            </div>
          </div>
        </section>

        <!-- 底部伴随卡片（呼应参考图下卡：展示最近关键决策与个人补充记录入口） -->
        <section
          v-if="activeTab === 'overview' && (recentDecisionsPeek.length || recentExtrasPeek.length)"
          class="mem-companion-card"
        >
          <div class="mem-companion-head">
            <div>
              <h2>{{ tr('memory.companionTitle') }}</h2>
              <small>{{ tr('memory.companionSub') }}</small>
            </div>
            <button type="button" class="link" @click="activeTab = 'timeline'">
              {{ tr('memory.viewAllTimeline') }} ›
            </button>
          </div>

          <div class="mem-companion-list">
            <button
              v-for="dec in recentDecisionsPeek"
              :key="dec.blockId"
              type="button"
              class="mem-companion-row"
              @click="activeTab = 'timeline'"
            >
              <span class="mem-companion-badge is-dec">{{ dec.decisionDate ? dec.decisionDate.slice(5) : 'DEC' }}</span>
              <span class="mem-companion-text">
                <b>{{ dec.title }}</b>
                <small>{{ dec.decisionFields?.choice || tr('memory.layerEpisodic') }}</small>
              </span>
              <span class="mem-companion-arrow" aria-hidden="true">↗</span>
            </button>

            <button
              v-for="doc in recentExtrasPeek"
              :key="doc.docId"
              type="button"
              class="mem-companion-row"
              @click="emit('open-doc', doc.docId)"
            >
              <span class="mem-companion-badge is-note">MD</span>
              <span class="mem-companion-text">
                <b>{{ doc.title }}</b>
                <small>{{ doc.relPath }}</small>
              </span>
              <span class="mem-companion-arrow" aria-hidden="true">↗</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>
