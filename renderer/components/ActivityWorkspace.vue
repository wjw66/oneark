<script setup lang="ts">
import { computed, reactive } from 'vue';
import type {
  DreamActivitySnapshot,
  DreamRunStatus,
  LocaleCode,
  ToneCode,
  WorkbenchArtifact,
} from '../../contracts';
import { ICON_PATHS } from '../icons';

const props = defineProps<{
  activity: DreamActivitySnapshot | null;
  artifactsFallback: WorkbenchArtifact[];
  loading: boolean;
  busy: boolean;
  locale: LocaleCode;
  isDemo: boolean;
}>();

const emit = defineEmits<{
  'scan-inbox': [];
  'import-handoff': [];
  'open-doc': [docId: string];
  'open-path': [relPath: string];
  'open-reviews': [];
  'answer-prompt': [questionId: string, answerText: string, dismiss?: boolean];
}>();

const en = computed(() => props.locale === 'en-US');
const answerDrafts = reactive<Record<string, string>>({});

const runs = computed(() => props.activity?.runs ?? []);
const artifacts = computed(() =>
  props.activity?.artifacts?.length ? props.activity.artifacts : props.artifactsFallback,
);
const promptCards = computed(() => props.activity?.promptCards ?? []);
const openPrompts = computed(() => promptCards.value.filter((c) => c.status === 'open'));
const inboxPendingCount = computed(() => props.activity?.inboxPendingCount ?? 0);

function toneClass(tone: ToneCode): string {
  if (tone === 'amber' || tone === 'stone') return 'clay';
  if (tone === 'slate') return 'blue';
  if (tone === 'violet') return 'violet';
  return '';
}

function runStatusLabel(status: DreamRunStatus): string {
  const map: Record<DreamRunStatus, [string, string]> = {
    completed: ['已完成', 'Completed'],
    partial: ['部分失败', 'Partial'],
    failed: ['失败', 'Failed'],
    running: ['运行中', 'Running'],
  };
  return en.value ? map[status][1] : map[status][0];
}

function formatIso(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function openArtifact(art: WorkbenchArtifact): void {
  if (art.targetDocId) {
    emit('open-doc', art.targetDocId);
  } else if (art.relPath) {
    emit('open-path', art.relPath);
  }
}
</script>

<template>
  <div class="activity-hub">
    <header class="hub-header">
      <div class="hub-header-left">
        <slot name="leading" />
        <div>
          <h1>{{ en ? 'AI Outputs & Activity' : 'AI 工作成果与活动中心' }}</h1>
          <small class="hub-sub">
            {{
              en
                ? `${runs.length} run(s) · ${artifacts.length} output(s)${inboxPendingCount ? ` · ${inboxPendingCount} pending proposal file(s)` : ''}`
                : `整理记录 ${runs.length} 次 · AI 产出 ${artifacts.length} 份${inboxPendingCount ? ` · 待吸收提案 ${inboxPendingCount} 份` : ''}`
            }}
          </small>
        </div>
      </div>

      <div v-if="!isDemo" class="hub-header-actions">
        <button type="button" class="btn" :disabled="busy" @click="emit('scan-inbox')">
          {{ en ? 'Refresh Proposals' : '刷新提案' }}
          <em v-if="inboxPendingCount" class="inline-pill">{{ inboxPendingCount }}</em>
        </button>
        <button type="button" class="btn primary" :disabled="busy" @click="emit('import-handoff')">
          {{ en ? 'Import Proposal' : '导入提案' }}
        </button>
      </div>
    </header>

    <slot name="knowledge-cycle" />

    <!-- 待回答的问题卡 -->
    <section v-if="openPrompts.length" class="card act-section">
      <div class="head">
        <h2>{{ en ? 'Questions from Dream' : '待校准问题' }} <em class="num">{{ openPrompts.length }}</em></h2>
      </div>
      <div class="prompt-cards-list">
        <div v-for="card in openPrompts" :key="card.questionId" class="prompt-card-item">
          <div class="prompt-card-q">
            <b>{{ card.text }}</b>
            <small v-if="card.contextHint">{{ card.contextHint }}</small>
          </div>
          <div class="prompt-card-form">
            <input
              v-model="answerDrafts[card.questionId]"
              type="text"
              class="rev-note-input"
              :placeholder="en ? 'Write your clarification…' : '写下你的真实判断或补充背景…'"
            />
            <button
              type="button"
              class="btn primary"
              :disabled="busy || !(answerDrafts[card.questionId] || '').trim()"
              @click="emit('answer-prompt', card.questionId, answerDrafts[card.questionId] || '', false)"
            >
              {{ en ? 'Save' : '保存回答' }}
            </button>
            <button
              type="button"
              class="btn"
              :disabled="busy"
              @click="emit('answer-prompt', card.questionId, '', true)"
            >
              {{ en ? 'Dismiss' : '忽略' }}
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- 产出文档 -->
    <section class="card act-section">
      <div class="head">
        <h2>{{ en ? 'Generated Artifacts' : '工作产物' }}</h2>
        <button type="button" class="link" @click="emit('open-reviews')">
          {{ en ? 'Go to Reviews ›' : '前往变更审查 ›' }}
        </button>
      </div>
      <div v-if="artifacts.length" class="artifacts">
        <button
          v-for="art in artifacts"
          :key="art.artifactId"
          type="button"
          class="arte"
          @click="openArtifact(art)"
        >
          <i aria-hidden="true" class="round" :class="toneClass(art.toneCode)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">
              <path :d="ICON_PATHS[art.iconName] || ICON_PATHS.star" />
            </svg>
          </i>
          <span>
            <b>{{ art.title }}</b>
            <small>{{ art.subtitle }}</small>
          </span>
        </button>
      </div>
      <p v-else class="empty">
        {{
          en
            ? 'Agent Markdown with generatedBy: agent appears here after the vault is scanned. Review proposals are read from .ark/proposals/.'
            : '知识库扫描到带 generatedBy: agent 的 Markdown 后会在这里展示。待审提案从 .ark/proposals/ 读取。'
        }}
      </p>
    </section>

    <!-- Dream 运行轨迹 -->
    <section class="card act-section">
      <div class="head">
        <h2>{{ en ? 'Run History' : '运行记录与失败追踪' }}</h2>
      </div>
      <div v-if="runs.length" class="runs-list">
        <div v-for="run in runs" :key="run.runId" class="run-row">
          <div class="run-row-main">
            <div class="run-row-head">
              <b>{{ run.runId }}</b>
              <span class="rev-run-tag">#{{ run.attempt }}</span>
              <span class="rev-status-chip" :class="`run-${run.status}`">
                {{ runStatusLabel(run.status) }}
              </span>
              <span class="run-actor">{{ run.actor }}</span>
            </div>
            <p class="run-summary">{{ run.summary }}</p>
            <p v-if="run.errorMessage" class="run-error">{{ run.errorMessage }}</p>
          </div>
          <div class="run-row-metrics">
            <span>{{ en ? `Processed ${run.processedCount}` : `处理 ${run.processedCount}` }}</span>
            <span v-if="run.skippedCount">{{ en ? `Skipped ${run.skippedCount}` : `跳过 ${run.skippedCount}` }}</span>
            <span v-if="run.failedCount" class="is-err">{{ en ? `Failed ${run.failedCount}` : `失败 ${run.failedCount}` }}</span>
            <time>{{ formatIso(run.finishedAt || run.createdAt) }}</time>
          </div>
        </div>
      </div>
      <p v-else-if="loading" class="empty">{{ en ? 'Loading activity…' : '正在加载活动记录…' }}</p>
      <p v-else class="empty">
        {{
          en
            ? 'No Dream or Agent handoff runs recorded yet.'
            : '暂无 Dream 或外部 Agent 交接运行记录。'
        }}
      </p>
    </section>
  </div>
</template>
