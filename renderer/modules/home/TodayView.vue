<script setup lang="ts">
import { useTrash } from '../trash/useTrash';
import { formatDocTime, labelContainer, labelFileType, labelFilter } from '../../i18n';
import { ICON_PATHS } from '../../icons';

import type { useWorkbench } from '../../app/useWorkbench';
const props = defineProps<{model:ReturnType<typeof useWorkbench>['todayView']}>();
const {
    FILTER_CODES, loading, rescanning, menuOpen, quoteOffset, sidebarHidden, toggleSidebarVisibility,
    switchPrimaryView, openSettings, locale, isDemo, greetingText, showHomeArtifactsCard,
    showHomeReviewsCard, containers, docs, reviews, briefs, artifacts, reflection,
    focusedGoals, scanSummary, tr, todayBriefs, todayBrief, latestPastBrief, shortTodayDate, dailyQuote,
    headerDateLabel, todayTodos, todayDoneCount, todayLeftCount, progressScale, docToneClass,
    artifactToneClass, docMeta, reviewIcon, isLate, todoSubLabel, openPage, openDoc, openDocById,
    markDocUnread, markHomeScopeAllRead, handleRescan, openModal, searchOpen, toggleSearch, handleToggleTodo,
    TIME_RANGE_CODES, HOME_INITIAL_LIMIT, HOME_STEP, HOME_MAX_LIMIT, activeContainerCode,
    activeFilter, activeTimeRange, activeFileType, homeFileLimit, inboxDocs, activeContainerObj,
    availableFileTypes, hasActiveFileFilter, filteredDocsAll, unreadCountInScope, visibleHomeDocs,
    resetFileFilters,
} = props.model;
const trash = useTrash();
</script>

<template>
        <header>
          <div class="flex header-lead">
            <button id="hamb" class="tiny" aria-label="Navigation" @click="menuOpen = !menuOpen">
              <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.menu" /></svg></i>
            </button>
            <button
              v-if="sidebarHidden"
              class="sidebar-reopen-btn"
              :title="tr('sidebar.show')"
              :aria-label="tr('sidebar.show')"
              @click="toggleSidebarVisibility"
            >
              <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.sidebar" /></svg></i>
            </button>
            <div class="header-title-wrap">
            <h1>{{ greetingText }}</h1>
            <small class="header-sub">
              <span>{{ headerDateLabel }}</span>
              <span class="header-dot" aria-hidden="true">·</span>
              <span
                class="header-motto"
                :title="`${dailyQuote.text} — ${dailyQuote.author}`"
              >{{ dailyQuote.text }}</span>
              <button
                class="header-motto-next"
                :title="`${tr('quote.next')}（${dailyQuote.author}）`"
                :aria-label="tr('quote.next')"
                @click="quoteOffset += 1"
              >↻</button>
            </small>
          </div>
        </div>

        <div class="flex">
          <button
            v-if="isDemo"
            class="pill"
            @click="openSettings('general')"
          >
            {{ tr('pill.demo') }}
          </button>

          <button
            id="searchBtn"
            :ref="props.model.searchBtnRef"
            class="search"
            aria-label="Global Search"
            aria-controls="lookup"
            :aria-expanded="searchOpen"
            @click="toggleSearch"
          >
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.search" /></svg></i>
            <span>{{ tr('btn.search') }}</span>
            <kbd>⌘ K</kbd>
          </button>

          <button id="quickBtn" class="btn primary" @click="openModal('quick')">
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.plus" /></svg></i>
            {{ tr('btn.quick') }}
          </button>
        </div>
      </header>

      <div v-if="loading" class="card">Loading local SQLite dual-DB…</div>

      <div v-else class="grid">
        <!-- 左主栏 -->
        <div class="stack">
          <!-- 晨报湖景帆船横幅 -->
          <section class="banner">
            <svg viewBox="0 0 650 112" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
              <defs>
                <linearGradient id="sky">
                  <stop stop-color="#ecefe0" />
                  <stop offset=".8" stop-color="#f3e9cf" />
                  <stop offset="1" stop-color="#f6e8ce" />
                </linearGradient>
                <linearGradient id="lake" x2="0" y2="1">
                  <stop stop-color="#becfc1" />
                  <stop offset="1" stop-color="#86b0a5" />
                </linearGradient>
                <linearGradient id="mist">
                  <stop stop-color="#edf0e2" />
                  <stop offset=".31" stop-color="#edf0e2" />
                  <stop offset=".64" stop-color="#edf0e2" stop-opacity="0" />
                </linearGradient>
              </defs>
              <path fill="url(#sky)" d="M0 0h650v112H0z" />
              <circle cx="488" cy="39" r="23" fill="#ebb57e" />
              <path fill="#d3d9c6" d="M218 79Q250 54 280 56T357 34Q390 19 454 57T547 43T643 25L656 90z" />
              <path fill="#a9bfb0" d="M140 82Q230 56 270 64T362 61T431 58T550 54T650 21V95H140z" />
              <path fill="#7c9f92" d="M365 82Q422 72 470 71T579 55T650 43V83Z" />
              <path fill="url(#lake)" d="M0 77H650V112H0z" />
              <path fill="#507d70" d="M510 78Q550 72 578 71T650 48V80zM200 47Q262 44 314 67Q340 76 425 81H200Z" />
              <g class="ripples" stroke="#f7ecd0" opacity=".9" stroke-linecap="round">
                <path d="M450 82h55m-44 4h40m-26 3h20m-40 4h44m-14 5h17m-62 5h46m-5 5h16M346 91h58m113 8h72m-38-10h42m-226 16h46" />
              </g>
              <g fill="#335e53">
                <path d="M593 84Q638 79 653 68V84zM623 78l8-32 8 32zM603 81l6-22 6 22zM616 79l4-18 5 18zM638 77l10-39 8 39z" />
              </g>
              <g class="sail">
                <path fill="#fff9e4" d="M541 48v39h-24z" />
                <path fill="#b86b44" d="M544 58v29h15z" />
                <path fill="#325749" d="M514 89h47l-7 6h-32z" />
                <path stroke="#6b6552" d="M542 46v43" />
              </g>
              <g fill="none" stroke="#486b5b" stroke-width="1.4" stroke-linecap="round">
                <path d="M394 24q6-1 9 4 3-6 8-6M419 16q4 0 6 3 2-4 6-4M375 36q4 0 6 3 2-4 6-4" />
              </g>
              <path fill="url(#mist)" d="M0 0h650v112H0z" />
            </svg>

            <template v-if="todayBrief">
              <small>
                {{ todayBrief.shortDate }}　/　{{ todayBrief.domainLabel || tr('brief.tag') }}
                <template v-if="todayBriefs.length > 1"> · {{ todayBriefs.length }}</template>
              </small>
              <button class="brief-trigger" @click="openPage({ kind: 'brief', briefId: todayBrief.briefId })">
                {{ todayBrief.title || tr('brief.openToday') }}<span class="outbound" aria-hidden="true">↗</span>
              </button>
              <button class="history" @click="openPage({ kind: 'history' })">{{ tr('brief.history') }}</button>
            </template>
            <template v-else>
              <small>{{ shortTodayDate }}　/　{{ tr('brief.tag') }}</small>
              <button
                class="brief-trigger"
                @click="latestPastBrief ? openPage({ kind: 'brief', briefId: latestPastBrief.briefId }) : openSettings('briefs')"
              >
                {{ tr('brief.emptyTitle') }}<span class="outbound" aria-hidden="true">↗</span>
              </button>
              <div class="flex" style="gap: 12px">
                <button
                  v-if="latestPastBrief"
                  class="history"
                  @click="openPage({ kind: 'brief', briefId: latestPastBrief.briefId })"
                >
                  {{ tr('brief.latestPast', { date: latestPastBrief.shortDate }) }}
                </button>
                <button v-if="briefs.length" class="history" @click="openPage({ kind: 'history' })">
                  {{ tr('brief.history') }}
                </button>
                <button v-else class="history" @click="openSettings('briefs')">
                  {{ tr('brief.emptyAction') }}
                </button>
              </div>
            </template>
          </section>

          <!-- AI 工作成果（正式库仅在存在真实产出时呈现，AC13 拒绝空壳占位） -->
          <section v-if="showHomeArtifactsCard" class="card output">
            <div class="head">
              <h2>{{ tr('section.artifacts') }}</h2>
              <button class="link" @click="switchPrimaryView('runs')">{{ tr('btn.runs') }}</button>
            </div>
            <div v-if="artifacts.length" class="artifacts">
              <button
                v-for="art in artifacts"
                :key="art.artifactId"
                class="arte"
                @click="openDocById(art.targetDocId)"
              >
                <i aria-hidden="true" class="round" :class="artifactToneClass(art.toneCode)">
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
            <p v-else class="empty">{{ tr('section.artifactsEmpty') }}</p>
          </section>

          <!-- 文件空间（动态目录容器，不绑定固定形态） -->
          <section class="card library">
            <div class="head">
              <h2>{{ tr('section.files') }}</h2>
              <div class="flex">
                <button
                  v-if="!isDemo"
                  class="link"
                  :disabled="rescanning"
                  @click="handleRescan"
                >
                  {{ rescanning ? tr('btn.rescanning') : tr('btn.rescan') }}
                </button>
                <button class="link" @click="switchPrimaryView('inbox')">
                  {{ tr('nav.inbox') }} {{ inboxDocs.length }}
                </button>
                <button class="link" @click="switchPrimaryView('files', activeContainerObj?.relPath || '')">{{ tr('btn.allFiles') }}</button>
              </div>
            </div>

            <div v-if="!isDemo && scanSummary" class="scan-strip">
              <span>
                {{ tr('files.scanSummary', { supported: scanSummary.totalSupported, skipped: scanSummary.skippedTotal }) }}
                <template v-if="scanSummary.isBaselineScan">
                  · {{ tr('files.baselineReady') }}
                </template>
                <template v-else-if="scanSummary.newlyDiscovered > 0">
                  · {{
                    scanSummary.newlyDiscovered > 5
                      ? tr('files.bulkImportedQuiet', { n: scanSummary.newlyDiscovered })
                      : tr('files.newFound', { n: scanSummary.newlyDiscovered })
                  }}
                </template>
              </span>
              <button class="link" @click="openSettings('vault')">
                {{ locale === 'en-US' ? 'Details' : '对账详情' }}
              </button>
            </div>

            <!-- 动态发现的真实目录卡片 -->
            <div v-if="containers.length" class="folders">
              <button
                v-for="c in containers"
                :key="c.containerCode"
                class="folder"
                :class="[`tone-${c.toneCode}`, { active: activeContainerCode === c.containerCode }]"
                :aria-pressed="activeContainerCode === c.containerCode"
                :title="c.relPath || labelContainer(locale, c)"
                @click="
                  activeContainerCode = activeContainerCode === c.containerCode ? '' : c.containerCode;
                "
              >
                <i aria-hidden="true">
                  <svg viewBox="0 0 26 24" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round">
                    <path d="M2 18V6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2Z" />
                    <path class="folder-front" d="M2 10h20v8q0 2-2 2H4q-2 0-2-2Z" />
                  </svg>
                </i>
                <em>{{ labelContainer(locale, c) }}</em>
                <small>{{ c.fileCount }}</small>
              </button>
            </div>

            <div class="filter-bar">
              <div class="flex" style="gap: 8px; flex-wrap: wrap">
                <div class="tabs">
                  <button
                    v-for="code in FILTER_CODES"
                    :key="code"
                    :class="{ active: activeFilter === code }"
                    :aria-pressed="activeFilter === code"
                    @click="activeFilter = code"
                  >
                    {{ labelFilter(locale, code) }}{{ code === 'unread_only' ? ` ${unreadCountInScope}` : '' }}
                  </button>
                </div>
                <button
                  v-if="unreadCountInScope > 0"
                  type="button"
                  class="mark-all-read-btn"
                  @click="markHomeScopeAllRead"
                >
                  ✓ {{ tr('files.markAllRead') }}
                </button>
              </div>
              <div class="filter-selects">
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
              </div>
            </div>

            <div v-if="hasActiveFileFilter" class="pair scope-bar" role="status">
              <span>
                {{ activeContainerObj ? labelContainer(locale, activeContainerObj) : tr('files.all') }} ·
                {{ labelFilter(locale, activeFilter) }}
                <template v-if="activeTimeRange !== 'all'"> · {{ tr(`timeFilter.${activeTimeRange}`) }}</template>
                <template v-if="activeFileType !== 'all'"> · {{ labelFileType(locale, activeFileType) }}</template>
                · {{ filteredDocsAll.length }}
              </span>
              <button class="link" @click="resetFileFilters">
                {{ tr('btn.reset') }}
              </button>
            </div>

            <div id="filelist">
              <template v-if="visibleHomeDocs.length">
                <div v-for="doc in visibleHomeDocs" :key="doc.assetId" @contextmenu.prevent.stop="trash.menu($event, doc)" class="file-row">
                  <button
                    class="file"
                    :class="{ unread: doc.readStatus === 'unread' }"
                    @click="openDoc(doc)"
                  >
                    <i aria-hidden="true" class="round" :class="docToneClass(doc.fileTypeCode)">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">
                        <path :d="ICON_PATHS.file" />
                      </svg>
                    </i>
                    <span>
                      <b>{{ doc.title }}</b>
                      <small>{{ docMeta(doc) }}</small>
                    </span>
                  </button>
                  <button
                    v-if="doc.readStatus !== 'unread'"
                    class="link file-unread"
                    @click.stop="markDocUnread(doc.assetId)"
                  >
                    {{ tr('btn.markUnread') }}
                  </button>
                  <time>{{ formatDocTime(locale, doc) }}</time>
                </div>
              </template>
              <p v-else class="empty">
                {{ docs.length ? tr('files.emptyFiltered') : tr('files.emptyVault') }}
              </p>
            </div>

            <div v-if="filteredDocsAll.length > HOME_INITIAL_LIMIT" class="home-file-foot">
              <small>
                {{ tr('files.pagedProgress', { shown: visibleHomeDocs.length, total: filteredDocsAll.length }) }}
                <template v-if="filteredDocsAll.length > HOME_MAX_LIMIT">
                  · {{ tr('files.searchOldHint') }}
                </template>
              </small>
              <div class="flex">
                <button
                  v-if="homeFileLimit < Math.min(HOME_MAX_LIMIT, filteredDocsAll.length)"
                  class="link"
                  @click="homeFileLimit = Math.min(HOME_MAX_LIMIT, filteredDocsAll.length, homeFileLimit + HOME_STEP)"
                >
                  {{ tr('files.loadMoreBatch', { n: Math.min(HOME_STEP, Math.min(HOME_MAX_LIMIT, filteredDocsAll.length) - homeFileLimit) }) }}
                </button>
                <button
                  v-if="homeFileLimit > HOME_INITIAL_LIMIT"
                  class="link"
                  @click="homeFileLimit = HOME_INITIAL_LIMIT"
                >
                  {{ tr('btn.collapse') }}
                </button>
                <button class="link" @click="switchPrimaryView('files', activeContainerObj?.relPath || '')">
                  {{ tr('files.browseAll', { n: filteredDocsAll.length }) }}
                </button>
              </div>
            </div>
          </section>

          <section class="card home-goals">
            <div class="head">
              <h2>{{ tr('section.goal') }}</h2>
              <button class="link" @click="switchPrimaryView('goals')">{{ tr('btn.goal') }}</button>
            </div>
            <ul v-if="focusedGoals.length" class="home-goal-list">
              <li v-for="goal in focusedGoals" :key="goal.goalId">
                <button type="button" @click="switchPrimaryView('goals', goal.goalId)">
                  <strong>{{ goal.title }}</strong>
                  <small>{{ tr('goals.stage.' + goal.stage) }}</small>
                </button>
                <div v-if="goal.milestonesTotal || goal.tasksTotal" class="goals-meta">
                  <span v-if="goal.milestonesTotal">{{ tr('goals.milestoneCount', { done: goal.milestonesDone, total: goal.milestonesTotal }) }}</span>
                  <span v-if="goal.tasksTotal">{{ tr('goals.taskCount', { done: goal.tasksDone, total: goal.tasksTotal }) }}</span>
                </div>
              </li>
            </ul>
            <p v-else class="empty">{{ tr('goals.noFocus') }}</p>
          </section>
        </div>

        <!-- 右侧行动与审查栏 -->
        <div class="stack">
          <!-- 今日待办 -->
          <section class="card actions">
            <div class="head">
              <h2>
                {{ tr('section.todos') }} <em class="num">{{ todayLeftCount }}</em>
              </h2>
              <button class="link" @click="openModal('newTask')">{{ tr('btn.addTodo') }}</button>
            </div>

            <div class="pair status" role="status">
              <span>{{ tr('todos.completedRatio', { done: todayDoneCount, total: todayTodos.length }) }}</span>
              <div class="bar">
                <div :style="{ transform: `scaleX(${progressScale})` }"></div>
              </div>
            </div>

            <div class="tasks" role="region" aria-label="Today tasks">
              <template v-if="todayTodos.length">
                <div v-for="todo in todayTodos" :key="todo.taskId" class="task" :class="{ done: todo.done }">
                  <button
                    role="checkbox"
                    :aria-checked="todo.done"
                    :aria-label="todo.title"
                    class="check"
                    @click="handleToggleTodo(todo.taskId)"
                  >
                    <i v-if="todo.done" aria-hidden="true">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path :d="ICON_PATHS.check" />
                      </svg>
                    </i>
                  </button>
                  <button @click="switchPrimaryView('tasks', todo.taskId)">
                    <span class="home-task-main">
                      <b>{{ todo.title }}</b>
                      <small :class="{ urgent: isLate(todo) }">{{ todoSubLabel(todo) }}</small>
                    </span>
                    <span
                      v-if="!todo.done"
                      class="prio-badge home-task-prio"
                      :class="`prio-${(todo.priority || 'P2').toLowerCase()}`"
                    >{{ todo.priority || 'P2' }}</span>
                  </button>
                </div>
              </template>
              <p v-else class="empty">{{ tr('todos.empty') }}</p>
            </div>

            <button class="more" @click="switchPrimaryView('tasks')">
              {{ tr('btn.allTodos') }}
            </button>
          </section>

          <!-- 待我确认（正式库仅在存在待审提案时呈现，AC13 拒绝空壳占位） -->
          <section v-if="showHomeReviewsCard" class="card compact confirm" tabindex="-1">
            <div class="head">
              <h2>
                {{ tr('section.reviews') }} <em class="num">{{ reviews.length }}</em>
              </h2>
            </div>
            <div v-if="reviews.length">
              <button
                v-for="rev in reviews"
                :key="rev.reviewId"
                class="proposal"
                @click="switchPrimaryView('reviews', rev.reviewId)"
              >
                <i aria-hidden="true" class="round" :class="reviewIcon(rev.categoryCode).tone">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                    <path :d="ICON_PATHS[reviewIcon(rev.categoryCode).icon]" />
                  </svg>
                </i>
                <span>
                  <b>{{ rev.title }}</b>
                  <small>{{ tr(`reviewCat.${rev.categoryCode}`) }}</small>
                </span>
                <i aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                    <path :d="ICON_PATHS.arrow" />
                  </svg>
                </i>
              </button>
            </div>
            <p v-else class="empty">{{ tr('reviews.empty') }}</p>
          </section>

          <!-- 回顾一下 -->
          <section v-if="reflection" class="card">
            <div class="head">
              <h2>{{ tr('section.reflection') }}</h2>
              <small>{{ reflection.tag }}</small>
            </div>
            <div class="quote">{{ reflection.questionText }}</div>
            <p v-if="reflection.answerText" class="answer-text">{{ reflection.answerText }}</p>
            <button class="link" @click="openModal('question')">
              {{ reflection.answerText ? tr('reflection.edit') : tr('reflection.write') }}
            </button>
          </section>
        </div>
      </div>
      
</template>
