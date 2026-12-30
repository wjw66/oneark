<script setup lang="ts">
import { useTrash } from '../trash/useTrash';
import FavoriteButton from '../favorites/FavoriteButton.vue';
import { computed, nextTick, ref, watch } from 'vue';
import ReadingOutline from './ReadingOutline.vue';
import ReadingTools from './ReadingTools.vue';
import ReaderTabBar from './ReaderTabBar.vue';
import WebTabPane from './WebTabPane.vue';
import { layout, readingStyle } from './readingLayout';
import MarkdownHeader from './MarkdownHeader.vue';
import { showMissingImage } from './readerLinks';
import { readingTone } from './readingTone';
import SettingsView from '../settings/SettingsView.vue';
import GoalsWorkspace from '../goals/GoalsWorkspace.vue';
import { formatDocTime, labelContainer, labelDocContainer, labelFileType } from '../../i18n';
import { ICON_PATHS } from '../../icons';

import type { useWorkbench } from '../../app/useWorkbench';
const props = defineProps<{model:ReturnType<typeof useWorkbench>['focusView']}>();
const {workspace, openSettings, currentPage, externalChangeNotice, readerTocOpen, readerScrollProgress, activeHeadingId, showBackToTop, locale, isDemo, containers, docs, reviews, briefs, artifacts, goalOverview, refreshGoals, selectGoal, isReadOnlyVault, todos, tr, briefPreviewUrl, currentDoc, isHtmlDoc, isPdfDoc, isImageDoc, isFullFrameReader, isImmersiveReading, focusChromeHidden, focusManualHidden, focusChromeScrolled, focusChromeHeight, collapseFocusChromeManually, revealFocusChrome, onFocusIframeLoad, htmlPreviewUrl, mediaPreviewUrl, isMarkdownDoc, openReaderImageLightbox, parsedMarkdownDoc, readerHeadings, showReaderToc, renderedPlainState, renderedMarkdown, readerHitCount, currentBrief, onWorkspaceScroll, scrollToHeading, scrollReaderToTop, onReaderProseClick, docToneClass, artifactToneClass, docMeta, reviewIcon, openPage, popPage, clearReaderHighlight, openDoc, openDocById, openDocExternally, revealDocInFinder, setDocReadState, reloadCurrentReaderDoc, openModal, openExternalUrl, openSystemExternalUrl, readerTabs, selectFocusTab, closeFocusTab, closeOtherFocusTabs, closeAllFocusTabs, stepFocusTabBack, stepFocusTabForward, TIME_RANGE_CODES, ALL_FILES_BATCH, activeContainerCode, activeTimeRange, activeFileType, pageFileLimit, availableFileTypes, hasActiveFileFilter, resetFileFilters, pageFileList, visiblePageFiles, handleOpenBriefExternal} = props.model;
const focusTabs = computed(() => readerTabs?.tabs.value ?? []);
const focusWebTabs = computed(() => readerTabs?.webTabs.value ?? []);
const isFocusReaderContext = computed(
  () =>
    currentPage.value?.kind === 'document' ||
    currentPage.value?.kind === 'brief' ||
    currentPage.value?.kind === 'web',
);
const focusActiveTabId = computed(() => readerTabs?.activeTabId.value ?? null);
const focusCanBack = computed(() => readerTabs?.canStepBack.value ?? false);
const focusCanForward = computed(() => readerTabs?.canStepForward.value ?? false);
const outlineExpanded = ref<string[]>([]);
watch(() => currentDoc.value?.assetId, () => {
  outlineExpanded.value = [];
});
const showHeaderButton = ref<HTMLButtonElement | null>(null);
const hideHeaderButton = ref<HTMLButtonElement | null>(null);

async function hideHeader() {
  collapseFocusChromeManually();
  await nextTick();
  showHeaderButton.value?.focus({ preventScroll: true });
}

async function showHeader() {
  const returnFocus = document.activeElement === showHeaderButton.value;
  revealFocusChrome();
  if (!returnFocus) return;
  await nextTick();
  hideHeaderButton.value?.focus({ preventScroll: true });
}
const trash = useTrash();
const briefDocument = computed(() => docs.value.find(doc => doc.relPath === currentBrief.value?.relPath));
</script>

<template>
    <!-- 整页与专注阅读视图 -->
    <section
      v-if="currentPage"
      :ref="props.model.workspaceElRef"
      class="workspace"
      :data-reading-tone="currentPage.kind === 'document' && isMarkdownDoc ? readingTone : undefined"
      :data-immersive="isImmersiveReading ? '1' : undefined"
      :class="{
        reader: currentPage.kind === 'document' && !isFullFrameReader,
        'html-reader': (currentPage.kind === 'document' && isFullFrameReader) || currentPage.kind === 'brief' || currentPage.kind === 'web',
        'focus-chrome-hidden': isImmersiveReading && focusChromeHidden,
        'focus-manual-hidden': isImmersiveReading && focusManualHidden,
      }"
      :style="isImmersiveReading ? { '--focus-chrome-h': `${focusChromeHeight}px` } : undefined"
      @scroll.passive="onWorkspaceScroll"
    >
      <!-- 顶部隐形唤出热区（沉浸阅读隐藏态鼠标移入或点击立即滑回完整头部） -->
      <button
        v-if="isImmersiveReading && focusChromeHidden"
        ref="showHeaderButton"
        type="button"
        class="focus-chrome-reveal-zone"
        :aria-label="locale === 'en-US' ? 'Show header' : '显示顶栏'"
        :title="locale === 'en-US' ? 'Hover or click to reveal header' : '移入或点击唤出顶栏'"
        @mouseenter="showHeader"
        @click="showHeader"
      >
        <span class="files-chrome-reveal-pill" aria-hidden="true"></span>
      </button>

      <div
        :ref="props.model.focusChromeRef"
        :inert="isImmersiveReading && focusChromeHidden"
        :class="
          isImmersiveReading
            ? ['focus-chrome', { 'is-hidden': focusChromeHidden, 'is-scrolled': focusChromeScrolled }]
            : 'workspace-chrome-static'
        "
      >
        <ReaderTabBar
          v-if="isImmersiveReading && focusTabs.length > 0"
          :tabs="focusTabs"
          :active-tab-id="focusActiveTabId"
          :can-step-back="focusCanBack"
          :can-step-forward="focusCanForward"
          :locale="locale"
          @select="selectFocusTab"
          @close="closeFocusTab"
          @close-others="closeOtherFocusTabs"
          @close-all="closeAllFocusTabs"
          @back="stepFocusTabBack"
          @forward="stepFocusTabForward"
        />
        <div class="workspace-bar">
        <button type="button" class="tiny" :aria-label="locale === 'en-US' ? 'Back' : '返回'" @click="popPage">
          <i aria-hidden="true" class="back-arrow">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.arrow" /></svg>
          </i>
        </button>

        <span v-if="currentPage.kind === 'document' && isMarkdownDoc && currentDoc"
          class="md-path" :title="currentDoc.relPath">{{ currentDoc.relPath }}</span>
        <span v-else-if="currentPage.kind === 'web'"
          class="md-path" :title="currentPage.webUrl">{{ currentPage.webTitle || currentPage.webUrl }}</span>
        <div class="flex workspace-actions">
          <span v-if="currentPage.kind === 'document' && readerHitCount > 0" class="reader-hit-pill">
            {{ tr('reader.hitCount', { n: readerHitCount }) }}
            <button @click="clearReaderHighlight">{{ tr('reader.clearHighlight') }}</button>
          </span>
          <ReadingTools v-if="currentPage.kind === 'document' && currentDoc && isMarkdownDoc"
            :key="currentDoc.assetId" :locale="locale" :headings="readerHeadings" :active="activeHeadingId"
            v-model:expanded="outlineExpanded" :pinned="readerTocOpen"
            @toggle="readerTocOpen = !readerTocOpen" @jump="scrollToHeading" />
          <small v-if="currentPage.kind === 'document' && isHtmlDoc && currentDoc">
            {{ currentDoc.title }} · {{ tr('reader.htmlIsolated') }}
          </small>
          <small v-else-if="currentPage.kind === 'document' && isPdfDoc && currentDoc">
            {{ currentDoc.title }} · {{ tr('reader.pdfPreview') }}
          </small>
          <button v-if="currentPage.kind === 'document' && currentDoc" class="btn doc-more"
            :aria-label="locale === 'en-US' ? 'More' : '更多操作'" @click="trash.menu($event, currentDoc)">•••</button>
          <FavoriteButton v-if="currentPage.kind === 'document' && currentDoc && props.model.favorites"
            :doc="currentDoc" :locale="locale" :model="props.model.favorites" />
          <button
            v-if="currentPage.kind === 'document' && currentDoc"
            class="btn"
            @click="setDocReadState(currentDoc.assetId, currentDoc.readStatus !== 'read')"
          >
            {{ currentDoc.readStatus === 'read' ? tr('btn.markUnread') : tr('btn.markRead') }}
          </button>
          <button
            v-if="currentPage.kind === 'document' && currentDoc && !isDemo"
            class="btn"
            @click="revealDocInFinder(currentDoc.relPath)"
          >
            {{ tr('btn.revealFinder') }}
          </button>
          <button
            v-if="currentPage.kind === 'document' && currentDoc && !isDemo"
            class="btn"
            @click="openDocExternally(currentDoc.relPath)"
          >
            {{ tr('btn.openExternal') }}
          </button>
          <button
            v-if="currentPage.kind === 'document' && currentDoc && currentDoc.captureUrl"
            class="btn primary"
            @click="openExternalUrl(currentDoc.captureUrl)"
          >
            {{ tr('capture.openLink') }}
          </button>
          <template v-if="currentPage.kind === 'brief' && currentBrief">
            <button v-if="briefDocument" class="btn doc-more" :aria-label="locale === 'en-US' ? 'More' : '更多操作'"
              @click="trash.menu($event, briefDocument)">•••</button>
            <span v-if="currentBrief.domainLabel" class="reader-meta-pill">
              {{ currentBrief.domainLabel }}
            </span>
            <select
              v-if="briefs.length > 1"
              class="filter-select"
              :value="currentBrief.briefId"
              aria-label="Switch brief date"
              @change="openPage({ kind: 'brief', briefId: ($event.target as HTMLSelectElement).value })"
            >
              <option v-for="b in briefs" :key="b.briefId" :value="b.briefId">
                {{ b.reportDate }}{{ b.domainLabel ? ` · ${b.domainLabel}` : '' }} — {{ b.title }}
              </option>
            </select>
            <button
              v-if="currentBrief.sourceKind === 'disk'"
              class="btn"
              @click="handleOpenBriefExternal(currentBrief.briefId)"
            >
              {{ tr('brief.openExternal') }}
            </button>
            <button class="btn" @click="openPage({ kind: 'history' })">
              {{ tr('brief.viewHistory') }}
            </button>
          </template>
          <button
            v-if="currentPage.kind === 'inbox'"
            class="btn primary"
            @click="openModal('quick')"
          >
            ＋ {{ tr('btn.quick') }}
          </button>
          <button
            v-if="isImmersiveReading"
            ref="hideHeaderButton"
            type="button"
            class="tiny-icon-btn chrome-hide-btn"
            :aria-label="locale === 'en-US' ? 'Hide header' : '收起顶栏'"
            :title="locale === 'en-US' ? 'Hide header to maximize reading area' : '收起整个头部，扩大阅读区'"
            @click="hideHeader"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M18 15l-6-6-6 6" />
            </svg>
          </button>
        </div>
      </div>

        <!-- 晨报标题摘要条（随整个沉浸阅读头部一起下滑隐藏 / 上滑唤出） -->
        <div v-if="currentPage.kind === 'brief' && currentBrief" class="brief-reader-strip">
          <b>{{ currentBrief.title }}</b>
          <small>{{ currentBrief.dateLabel }} · {{ currentBrief.subLabel }}</small>
        </div>

        <!-- 外部修改/重命名温和提醒条（A2：不强跳滚动、绝不覆盖外部写入） -->
        <div
          v-if="currentPage.kind === 'document' && externalChangeNotice"
          class="reader-external-bar"
          :class="{ deleted: externalChangeNotice.kind === 'deleted' }"
          role="status"
        >
          <span>
            {{
              externalChangeNotice.kind === 'deleted'
                ? tr('reader.externalDeleted')
                : externalChangeNotice.kind === 'renamed'
                  ? tr('reader.externalRenamed', { path: externalChangeNotice.newRelPath ?? '' })
                  : tr('reader.externalModified')
            }}
          </span>
          <div class="flex">
            <button
              v-if="externalChangeNotice.kind !== 'deleted'"
              class="btn primary"
              @click="reloadCurrentReaderDoc"
            >
              {{ tr('btn.refreshNow') }}
            </button>
            <button class="btn" @click="externalChangeNotice = null">
              {{ tr('btn.dismiss') }}
            </button>
          </div>
        </div>
      </div>

      <!-- 阅读进度条 -->
      <div
        v-if="currentPage.kind === 'document' && !isFullFrameReader && !isImageDoc"
        class="reader-progress-track"
        aria-hidden="true"
      >
        <div
          class="reader-progress-fill"
          :style="{ transform: `scaleX(${readerScrollProgress})` }"
        ></div>
      </div>

      <!-- HTML 沙箱隔离渲染视图（独立协议 + 独立 CSP，绝不暴露主应用 window.oneark 桥） -->
      <iframe
        v-if="currentPage.kind === 'document' && currentDoc && isHtmlDoc"
        :ref="props.model.htmlReaderFrameRef"
        class="html-reader-frame"
        sandbox="allow-scripts"
        :title="currentDoc.title"
        :src="htmlPreviewUrl || undefined"
        :srcdoc="htmlPreviewUrl ? undefined : currentDoc.body"
        @load="onFocusIframeLoad"
      ></iframe>

      <!-- PDF 安全内联预览视图（经 oneark-preview://media/ 流式加载） -->
      <iframe
        v-else-if="currentPage.kind === 'document' && currentDoc && isPdfDoc && mediaPreviewUrl"
        class="html-reader-frame is-pdf-frame"
        :title="currentDoc.title"
        :src="mediaPreviewUrl"
      ></iframe>

      <!-- 专注阅读文档（编辑级暖纸纸面 + Frontmatter 标签 + 浮动章节 TOC + 代码高亮/Mermaid） -->
      <div
        v-else-if="currentPage.kind === 'document' && currentDoc"
        class="reader-stage"
        :class="{
          comfort: layout.widthMode === 'comfort',
          wide: layout.widthMode === 'wide',
          full: layout.widthMode === 'full',
        }"
      >
        <div
          :ref="props.model.readerBodyRef"
          class="reader-paper"
          :style="isMarkdownDoc ? readingStyle : undefined"
        >
          <MarkdownHeader v-if="isMarkdownDoc" :doc="currentDoc" :parsed="parsedMarkdownDoc" :locale="locale" />
          <div v-else class="reader-header">
            <h1>{{ currentDoc.title }}</h1>
            <div class="reader-meta-row">
              <span class="reader-meta-pill">{{ labelDocContainer(locale, currentDoc) }}</span>
              <span>{{ labelFileType(locale, currentDoc.fileTypeCode) }}</span>
              <span>· {{ formatDocTime(locale, currentDoc) }}</span>
              <span class="reader-meta-path">· {{ currentDoc.relPath }}</span>
            </div>
          </div>

          <div v-if="isImageDoc && mediaPreviewUrl" class="reader-image-wrap">
            <img
              class="reader-image zoomable-standalone-img"
              :src="mediaPreviewUrl"
              :alt="currentDoc.title"
              :title="locale === 'en-US' ? 'Click to zoom' : '点击放大查看'"
              @click="openReaderImageLightbox(mediaPreviewUrl, currentDoc.title)"
            />
          </div>
          <div
            v-else-if="isMarkdownDoc && renderedMarkdown"
            class="md-prose"
            @click="onReaderProseClick"
            @error.capture="showMissingImage"
            v-html="renderedMarkdown"
          ></div>
          <p v-else-if="currentDoc.bodyPending" class="empty" role="status">
            {{ locale === 'en-US' ? 'Loading content…' : '正在加载文档内容…' }}
          </p>
          <p v-else-if="isMarkdownDoc" class="empty">
            {{ locale === 'en-US' ? 'No body text available' : '暂无可显示的正文' }}
          </p>
          <article
            v-else-if="renderedPlainState.html"
            class="reader-plain-body"
            @click="onReaderProseClick"
            v-html="renderedPlainState.html"
          ></article>
          <p v-else class="empty">
            {{ locale === 'en-US' ? 'Binary or large file preview not rendered inline. Use "Open Externally" above.' : '该文件为非纯文本或大体积原件，请点击右上角「外部应用打开」查看。' }}
          </p>
        </div>

        <nav v-if="showReaderToc" class="reader-toc" :aria-label="tr('reader.tocTitle')">
          <ReadingOutline v-model:expanded="outlineExpanded" :headings="readerHeadings"
            :locale="locale" :active="activeHeadingId" @jump="scrollToHeading" />
        </nav>

        <button
          v-if="showBackToTop"
          class="reader-top-btn"
          :title="tr('reader.backTop')"
          :aria-label="tr('reader.backTop')"
          @click="scrollReaderToTop"
        >↑</button>
      </div>

      <!-- 专注阅读晨报（经 oneark-preview://brief/ 沙箱 iframe 安全隔离渲染，绝不拷贝正文入库） -->
      <div v-else-if="currentPage.kind === 'brief' && currentBrief" class="brief-frame-wrap">
        <iframe
          :ref="props.model.briefFrameRef"
          class="html-reader-frame"
          :src="briefPreviewUrl"
          sandbox="allow-scripts"
          :title="currentBrief.title"
          @load="onFocusIframeLoad"
        ></iframe>
      </div>

      <!-- 内置网页标签占位分支（保持 v-if / v-else-if 链不断裂，实体 WebTabPane 在底部按阅读上下文单实例保活） -->
      <div
        v-else-if="currentPage.kind === 'web'"
        class="focus-web-placeholder"
        aria-hidden="true"
        style="display: none"
      ></div>

      <!-- 历史晨报 -->
      <div v-else-if="currentPage.kind === 'history'" class="workspace-body">
        <div class="head" style="margin-bottom: 14px">
          <h1>{{ tr('brief.history').replace('›', '').trim() }}</h1>
          <button v-if="!isDemo" class="btn" @click="openSettings('briefs')">
            {{ tr('brief.emptyAction').replace('›', '').trim() }}
          </button>
        </div>
        <div class="card">
          <button
            v-for="b in briefs"
            :key="b.briefId"
            class="entry"
            @click="openPage({ kind: 'brief', briefId: b.briefId })"
          >
            <i aria-hidden="true" class="round"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.file" /></svg></i>
            <span>
              <b>
                {{ b.title }}
                <em v-if="b.isToday" class="brief-today-chip">{{ locale === 'en-US' ? 'Today' : '今日' }}</em>
              </b>
              <small>{{ b.reportDate }} · {{ b.subLabel }}</small>
            </span>
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.arrow" /></svg></i>
          </button>
          <p v-if="!briefs.length" class="empty">{{ tr('brief.historyEmpty') }}</p>
        </div>
      </div>

      <!-- 全部文件 / 收件箱 / 个人记忆（支持目录/时间/格式筛选与滚动自动分批加载） -->
      <div
        v-else-if="currentPage.kind === 'files' || currentPage.kind === 'inbox' || currentPage.kind === 'memory'"
        class="workspace-body"
      >
        <h1 style="margin-bottom: 6px">
          {{ currentPage.kind === 'inbox' ? tr('nav.inbox') : currentPage.kind === 'memory' ? tr('nav.memory') : tr('files.all') }}
        </h1>
        <p v-if="currentPage.kind === 'inbox'" class="inbox-subtitle">
          {{ tr('capture.inboxSubtitle') }}
        </p>
        <div v-if="currentPage.kind === 'files'" class="all-files-filters">
          <select
            v-model="activeContainerCode"
            class="filter-select"
            :class="{ active: Boolean(activeContainerCode) }"
            aria-label="Folder filter"
          >
            <option value="">{{ tr('files.all') }}</option>
            <option v-for="c in containers" :key="c.containerCode" :value="c.containerCode">
              {{ labelContainer(locale, c) }} ({{ c.fileCount }})
            </option>
          </select>
          <select
            v-model="activeTimeRange"
            class="filter-select"
            :class="{ active: activeTimeRange !== 'all' }"
            aria-label="Time filter"
          >
            <option v-for="tCode in TIME_RANGE_CODES" :key="tCode" :value="tCode">
              {{ tr(`timeFilter.${tCode}`) }}
            </option>
          </select>
          <select
            v-model="activeFileType"
            class="filter-select"
            :class="{ active: activeFileType !== 'all' }"
            aria-label="File format filter"
          >
            <option value="all">{{ tr('typeFilter.all') }}</option>
            <option v-for="ft in availableFileTypes" :key="ft" :value="ft">
              {{ labelFileType(locale, ft) }}
            </option>
          </select>
          <button v-if="hasActiveFileFilter" class="link" @click="resetFileFilters">
            {{ tr('btn.reset') }}
          </button>
          <small style="margin-left: auto">
            {{ tr('files.pagedProgress', { shown: visiblePageFiles.length, total: pageFileList.length }) }}
          </small>
        </div>
        <div class="card">
          <template v-if="visiblePageFiles.length">
            <div v-for="doc in visiblePageFiles" :key="doc.assetId" @contextmenu.prevent.stop="trash.menu($event, doc)" class="file-row">
              <button class="file" :class="{ unread: doc.readStatus === 'unread' }" @click="openDoc(doc)">
                <i aria-hidden="true" class="round" :class="docToneClass(doc.fileTypeCode)">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.file" /></svg>
                </i>
                <span>
                  <b>
                    {{ doc.title }}
                    <em v-if="currentPage.kind === 'inbox'" class="dream-pending-pill">
                      {{ tr('capture.pendingDream') }}
                    </em>
                  </b>
                  <small>{{ docMeta(doc) }} · {{ doc.relPath }}</small>
                </span>
              </button>
              <button
                v-if="doc.captureUrl"
                class="link file-unread"
                @click.stop="openExternalUrl(doc.captureUrl)"
              >
                {{ tr('capture.openLink') }}
              </button>
              <button
                class="link file-unread"
                @click.stop="setDocReadState(doc.assetId, doc.readStatus !== 'read')"
              >
                {{ doc.readStatus === 'read' ? tr('btn.markUnread') : tr('btn.markRead') }}
              </button>
              <time>{{ formatDocTime(locale, doc) }}</time>
            </div>
            <div v-if="pageFileLimit < pageFileList.length" class="paged-foot">
              <button
                class="btn"
                @click="pageFileLimit = Math.min(pageFileList.length, pageFileLimit + ALL_FILES_BATCH)"
              >
                {{ tr('files.loadMoreBatch', { n: Math.min(ALL_FILES_BATCH, pageFileList.length - pageFileLimit) }) }}
                （{{ visiblePageFiles.length }} / {{ pageFileList.length }}）
              </button>
            </div>
            <div v-else-if="pageFileList.length > ALL_FILES_BATCH" class="paged-foot">
              <small>{{ tr('files.allLoaded', { n: pageFileList.length }) }}</small>
            </div>
          </template>
          <p v-else class="empty">{{ tr('files.emptyFiltered') }}</p>
        </div>
      </div>

      <!-- AI 活动记录 -->
      <div v-else-if="currentPage.kind === 'runs'" class="workspace-body">
        <h1>{{ tr('nav.runs') }}</h1>
        <div class="card">
          <button
            v-for="art in artifacts"
            :key="art.artifactId"
            class="entry"
            @click="openDocById(art.targetDocId)"
          >
            <i aria-hidden="true" class="round" :class="artifactToneClass(art.toneCode)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS[art.iconName] || ICON_PATHS.star" /></svg></i>
            <span><b>{{ art.title }}</b><small>{{ art.subtitle }}</small></span>
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.arrow" /></svg></i>
          </button>
          <p v-if="!artifacts.length" class="empty">{{ tr('section.artifactsEmpty') }}</p>
        </div>
      </div>

      <GoalsWorkspace
        v-else-if="currentPage.kind === 'goal'"
        :key="workspace?.workspaceId"
        :overview="goalOverview"
        :workspace-id="workspace?.workspaceId ?? ''"
        :read-only="isReadOnlyVault"
        :goal-id="currentPage.goalId"
        :docs="docs"
        :todos="todos"
        :tr="tr"
        :refresh="refreshGoals"
        @select="selectGoal"
        @open-document="openDocById"
      />

      <!-- 变更审查 -->
      <div v-else-if="currentPage.kind === 'reviewList'" class="workspace-body">
        <h1>{{ tr('nav.reviews') }}</h1>
        <div class="card">
          <button
            v-for="rev in reviews"
            :key="rev.reviewId"
            class="proposal"
            @click="openModal('reviewDetail', rev.reviewId)"
          >
            <i aria-hidden="true" class="round" :class="reviewIcon(rev.categoryCode).tone"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS[reviewIcon(rev.categoryCode).icon]" /></svg></i>
            <span><b>{{ rev.title }}</b><small>{{ tr(`reviewCat.${rev.categoryCode}`) }}</small></span>
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.arrow" /></svg></i>
          </button>
          <p v-if="!reviews.length" class="empty">{{ tr('reviews.empty') }}</p>
        </div>
      </div>

      <SettingsView v-else-if="currentPage.kind === 'settings'" :model="props.model"/>

      <!-- 内置多标签网页阅读视图（独立于 v-else-if 链，仅在全屏阅读上下文挂载，LRU 保活上限 4 个） -->
      <template v-if="isFocusReaderContext && focusWebTabs.length > 0">
        <WebTabPane
          v-for="wTab in focusWebTabs"
          :key="wTab.tabId"
          :tab="wTab"
          :active="currentPage.kind === 'web' && focusActiveTabId === wTab.tabId"
          :locale="locale"
          :favorites="props.model.favorites"
          @update-meta="(id, patch) => readerTabs?.updateWebTabMeta(id, patch)"
          @open-system-browser="(url) => (openSystemExternalUrl ?? openExternalUrl)(url)"
          @notify="(msg, tone) => props.model.showNotice?.(msg, { tone })"
        />
      </template>
    </section>
</template>
