<script setup lang="ts">
import TrashWorkspace from './modules/trash/TrashWorkspace.vue';
import RemovalDialog from './modules/trash/RemovalDialog.vue';
import { trashKey } from './modules/trash/useTrash';
import { provide, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import FavoritesWorkspace from './modules/favorites/FavoritesWorkspace.vue';
import GoalsWorkspace from './modules/goals/GoalsWorkspace.vue';
import ActivityWorkspace from './components/ActivityWorkspace.vue';
import FilesWorkspace from './components/FilesWorkspace.vue';
import ImageLightbox from './components/ImageLightbox.vue';
import InboxWorkspace from './components/InboxWorkspace.vue';
import KnowledgeCycle from './components/KnowledgeCycle.vue';
import ProjectWeeklyReview from './modules/goals/ProjectWeeklyReview.vue';
import ReadingReviewPanel from './modules/reader/ReadingReviewPanel.vue';
import { matchesFavoriteDoc } from './modules/favorites/useFavorites';
import type { Favorite } from '../contracts/favorites';
import type { ReadingReviewLink } from '../contracts/project-verification';
import type { ReadingReviewTarget } from '../contracts/reading-review';
import MemoryWorkspace from './components/MemoryWorkspace.vue';
import ReviewsWorkspace from './components/ReviewsWorkspace.vue';
import TasksWorkspace from './components/TasksWorkspace.vue';
import { ICON_PATHS } from './icons';

import TodayView from './modules/home/TodayView.vue';
import SearchOverlay from './modules/search/SearchOverlay.vue';
import FocusView from './modules/reader/FocusView.vue';
import WorkbenchDialogs from './modules/dialogs/WorkbenchDialogs.vue';
import NavigationRail from './modules/navigation/NavigationRail.vue';
import { useWorkbench } from './app/useWorkbench';
const {
    documentTrash, onDocumentRemoved, loading, busy, rescanning, menuOpen, activePrimaryView, filesInitialFolder, sidebarHidden,
    toggleSidebarVisibility, switchPrimaryView, notificationStatus, activeReminders, currentPage,
    selectedTaskId, notice, locale, isMac, workspace, workspaceError, isReadOnlyVault, isDemo,
    sampleDay, effectiveDisplayName, containers, docs, todos, projectSuggestions, goalOverview,
    selectedGoalId, refreshGoals, selectGoal, tr, readerLightboxSrc,
    readerLightboxAlt, readerLightboxSvg, closeReaderLightbox, showNotice,
    loadAll, applyQuickCaptureDocs, openDoc, openDocById, openDocExternally, revealDocInFinder, setDocReadState, markDocsReadBatch,
    handleRescan, handleTestNotification, handleOpenNotificationSettings, openModal, openExternalUrl, openSystemExternalUrl,
    readerTabs, syncFocusPageWithTab,
    handleChooseRealVault, handleSwitchToDemo, deletedTodos, handleCreateTodoDirect, handleUpdateTodo,
    handleDeferTodo, handleDeleteTodo, handleRestoreTodo, requestPurgeTodo, requestEmptyTrash,
    handleCreateParentTodo, handlePromoteSubtask, handleAddSubtask, handleToggleSubtask, handleDeleteSubtask, handleReorderSubtasks,
    handleAttachTodoAsSubtask, handleToggleTodo, inboxDocs, inboxInitialTab, personalMemory, memoryLoading,
    loadPersonalMemory, handleSaveMemoryBlock, allReviews, activitySnapshot, captureDigests, captureDigestsLoading, memoryReviews,
    reviewsLoading, activityLoading, reviewBusy, selectedReviewId, inboxPendingCount, pendingOrConflictCount, artifacts,
    openDocByRelPath, openReaderImageLightbox, handleScanHandoffInbox, handleImportHandoff,
    handleDecideReviewProposal, handleRollbackReviewProposal, handleAnswerPromptCard,
    handleUpdateCaptureDigestStatus, handleConvertCaptureToTodo, todayView, searchOverlay, focusView,
    workbenchDialogs, navigationRail, favorites, openFavorite, openFavoriteLink, queueingFavorite, queueFavoriteCapture,
} = useWorkbench();
const removal = ref<InstanceType<typeof RemovalDialog>>();
const trashTasksFirst = ref(false);
provide(trashKey, {
  rows: documentTrash,
  menu: (event, doc) => void removal.value?.menu(event, doc),
  restore: id => void removal.value?.restore(id),
});
watch(activePrimaryView, view => { if (view !== 'trash') trashTasksFirst.value = false; });
const reviewProjectKey = ref('');
const reviewDate = ref('');
const readingRequest = ref<{ id: string; attemptId?: string } | null>(null);
const verificationRequest = ref<{ projectPath: string; sourceId: string; claim: string; link: ReadingReviewLink }>();
let queueingReading = false;
let stopReadingFocus: (() => void) | undefined;
onMounted(() => {
  stopReadingFocus = window.oneark?.events.onFocusReading(id => {
    if (workspace.value?.workspaceId === id) {
      switchPrimaryView('favorites');
      void loadAll();
    }
  });
});
onBeforeUnmount(() => stopReadingFocus?.());
watch(() => workspace.value?.workspaceId, () => {
  reviewProjectKey.value = '';
  reviewDate.value = '';
  readingRequest.value = null;
  verificationRequest.value = undefined;
}, { flush: 'sync' });

async function queueReading(target: ReadingReviewTarget) {
  const workspaceId = workspace.value?.workspaceId;
  if (!workspaceId || isReadOnlyVault.value || queueingReading) return;
  queueingReading = true;
  try {
    const result = await window.oneark?.workbench.updateReadingReview({ action: 'enqueue', target });
    if (workspace.value?.workspaceId !== workspaceId) return;
    if (!result?.isSuccess || !result.data) throw Error(result?.errorMsg ||
      (locale.value === 'en-US' ? 'Could not add this source to reading review.' : '加入重点回顾失败。'));
    switchPrimaryView('favorites');
    readingRequest.value = { id: result.data };
    showNotice(locale.value === 'en-US' ? 'Source is in reading review.' : '已加入重点资料回顾。');
  } catch (issue) {
    if (workspace.value?.workspaceId === workspaceId) showNotice(issue instanceof Error ? issue.message : String(issue), { tone: 'error' });
  } finally {
    queueingReading = false;
  }
}

function queueFavoriteReading(item: Favorite) {
  if (item.kind === 'url') {
    void queueReading({ kind: 'url', url: item.url, title: item.title });
    return;
  }
  const doc = docs.value.find(row => row.assetId === item.assetId)
    ?? docs.value.find(row => matchesFavoriteDoc(item, row));
  if (doc) void queueReading({ kind: 'document', assetId: doc.assetId });
  else showNotice(locale.value === 'en-US' ? 'Source file is unavailable.' : '找不到收藏的原文。', { tone: 'error' });
}

function verifyReading(projectPath: string, sourceId: string, claim: string, link: ReadingReviewLink) {
  switchPrimaryView('goals');
  reviewProjectKey.value = projectPath;
  verificationRequest.value = { projectPath, sourceId, claim, link };
}

function openReadingReview(link: ReadingReviewLink) {
  switchPrimaryView('favorites');
  readingRequest.value = { id: link.reviewId, attemptId: link.attemptId };
}
</script>

<template>
  <div
    :class="{
      'is-mac': isMac,
      'menu-open': menuOpen,
      'has-workspace': Boolean(currentPage),
      'sidebar-hidden': sidebarHidden,
    }"
  >
    <div v-if="isMac" class="drag-bar" aria-hidden="true"></div>

    <NavigationRail :model="navigationRail" />
    <!-- 主工作区（与左侧栏同级切换「今日 / 待办事项 / 文件空间 / 随手记 / 个人记忆」） -->
    <main :class="{ 'is-files-view': activePrimaryView === 'files' }">
      <!-- 工作区故障 / 只读权限恢复提示条（AC13） -->
      <div v-if="workspaceError?.code === 'WATCH_POLLING'" class="status-alert-banner is-warn" role="status">
        {{ locale==='en-US' ? 'File notifications unavailable. Checking for changes periodically.' : workspaceError.message }}
      </div>
      <div v-else-if="workspaceError"  class="status-alert-banner is-error" role="alert">
        <div class="status-alert-body">
          <b>{{ tr('banner.workspaceErrorTitle') }}</b>
          <small>{{ workspaceError.message }} ({{ workspaceError.code }})</small>
        </div>
        <div class="flex">
          <button class="btn primary" :disabled="busy" @click="handleChooseRealVault">{{ tr('settings.chooseReal') }}</button>
          <button class="btn" :disabled="busy" @click="handleSwitchToDemo">{{ tr('settings.switchDemo') }}</button>
          <button class="btn" :disabled="busy" @click="loadAll">{{ tr('banner.retryOpen') }}</button>
        </div>
      </div>

      <div v-else-if="isReadOnlyVault" class="status-alert-banner is-warn" role="status">
        <div class="status-alert-body">
          <b>{{ tr('banner.readOnlyTitle') }}</b>
          <small>{{ tr('banner.readOnlyDesc') }}</small>
        </div>
        <div class="flex">
          <button class="btn" :disabled="busy" @click="handleChooseRealVault">{{ tr('settings.chooseReal') }}</button>
          <button class="btn" :disabled="busy" @click="loadAll">{{ tr('banner.retryOpen') }}</button>
        </div>
      </div>

      <TrashWorkspace v-if="activePrimaryView === 'trash'" :key="workspace?.workspaceId" :deleted-todos="deletedTodos"
        :locale="locale" :tasks-first="trashTasksFirst" :read-only="isReadOnlyVault" @refresh="loadAll"
        @restore="handleRestoreTodo" @purge="requestPurgeTodo" @empty-trash="requestEmptyTrash">
        <button id="hamb" class="tiny" aria-label="Navigation" @click="menuOpen = !menuOpen">☰</button>
        <button v-if="sidebarHidden" class="sidebar-reopen-btn" :aria-label="tr('sidebar.show')" @click="toggleSidebarVisibility">☰</button>
      </TrashWorkspace>
      <template v-else-if="activePrimaryView === 'tasks'">
        <div v-if="loading" class="card">Loading local SQLite dual-DB…</div>
        <TasksWorkspace
          v-else
          :todos="todos"
          :deleted-todos="deletedTodos"
          :project-suggestions="projectSuggestions"
          :selected-task-id="selectedTaskId"
          :sample-day="sampleDay"
          :locale="locale"
          :notification-status="notificationStatus"
          @select="(id) => (selectedTaskId = id)"
          @create="handleCreateTodoDirect"
          @update="handleUpdateTodo"
          @toggle="handleToggleTodo"
          @defer="handleDeferTodo"
          @delete="handleDeleteTodo"
          @open-trash="trashTasksFirst = true; switchPrimaryView('trash')"
          @add-subtask="handleAddSubtask"
          @attach-subtask="handleAttachTodoAsSubtask"
          @create-parent="handleCreateParentTodo"
          @promote-subtask="handlePromoteSubtask"
          @toggle-subtask="handleToggleSubtask"
          @delete-subtask="handleDeleteSubtask"
          @reorder-subtasks="handleReorderSubtasks"
          @open-new-task-modal="openModal('newTask')"
          @test-notification="handleTestNotification"
          @open-notification-settings="handleOpenNotificationSettings"
        >
          <template #leading>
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
          </template>
        </TasksWorkspace>
      </template>

      <template v-else-if="activePrimaryView === 'goals'">
        <div v-if="loading" class="card">Loading local SQLite dual-DB…</div>
        <GoalsWorkspace
          v-else
          :key="workspace?.workspaceId"
          :overview="goalOverview"
          :workspace-id="workspace?.workspaceId ?? ''"
          :read-only="isReadOnlyVault"
          :goal-id="selectedGoalId"
          :docs="docs"
          :todos="todos"
          :tr="tr"
          :refresh="refreshGoals"
          @select="selectGoal"
          @open-document="openDocById"
        >
          <template #leading>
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
          </template>
          <template #weekly-review>
            <ProjectWeeklyReview
              v-if="workspace?.mode === 'real'"
              :key="workspace.workspaceId"
              v-model:project-key="reviewProjectKey"
              v-model:date="reviewDate"
              :vault-path="workspace.vaultPath"
              :today="sampleDay"
              :docs="docs"
              :todos="todos"
              :goals="goalOverview"
              :locale="locale"
              :read-only="isReadOnlyVault"
              :verification-request="verificationRequest"
              @open-doc="openDocById"
              @open-task="(id) => switchPrimaryView('tasks', id)"
              @queue-reading="assetId => queueReading({ kind: 'document', assetId })"
              @open-reading-review="openReadingReview"
              @verification-request-used="verificationRequest = undefined"
              @notify="(text, tone) => showNotice(text, { tone })"
            />
          </template>
        </GoalsWorkspace>
      </template>

      <FavoritesWorkspace v-else-if="activePrimaryView === 'favorites'" :model="favorites" :locale="locale"
        :workspace-id="workspace?.workspaceId" :queue-busy="queueingFavorite" :docs="docs"
        @add-link="openFavoriteLink" @open="openFavorite" @queue-capture="queueFavoriteCapture" @queue-reading="queueFavoriteReading">
        <template #leading>
          <button id="hamb" class="tiny" aria-label="Navigation" @click="menuOpen = !menuOpen">
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path :d="ICON_PATHS.menu" /></svg></i>
          </button>
          <button v-if="sidebarHidden" class="sidebar-reopen-btn" :aria-label="tr('sidebar.show')" @click="toggleSidebarVisibility">
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path :d="ICON_PATHS.sidebar" /></svg></i>
          </button>
        </template>
        <template #reading-review>
          <ReadingReviewPanel
            v-if="workspace?.mode === 'real'"
            :key="workspace.workspaceId + ':reading'"
            :vault-path="workspace.vaultPath"
            :today="sampleDay"
            :docs="docs"
            :locale="locale"
            :read-only="isReadOnlyVault"
            :request="readingRequest"
            @open-doc="openDocById"
            @open-url="openExternalUrl"
            @verify="verifyReading"
            @request-used="readingRequest = null"
            @notify="(text, tone) => showNotice(text, { tone })"
          />
        </template>
      </FavoritesWorkspace>

      <template v-else-if="activePrimaryView === 'files'">
        <div v-if="loading" class="card">Loading local SQLite dual-DB…</div>
        <FilesWorkspace
          v-else
          :docs="docs"
          :briefs="todayView.briefs.value"
          :vault-path="workspace?.vaultPath"
          :containers="containers"
          :locale="locale"
          :is-demo="isDemo"
          :rescanning="rescanning"
          :initial-folder-path="filesInitialFolder"
          :favorites="favorites"
          :reader-tabs="readerTabs"
          :suspend-webviews="Boolean(currentPage)"
          @rescan="handleRescan"
          @open-fullscreen="(doc, terms, point) => openDoc(doc, { highlightTerms: terms, point })"
          @open-fullscreen-tab="(tab) => syncFocusPageWithTab(tab)"
          @mark-read-state="setDocReadState"
          @mark-batch-read="markDocsReadBatch"
          @open-external="(relPath) => openDocExternally(relPath)"
          @reveal-file="revealDocInFinder"
          @open-external-url="openExternalUrl"
          @open-system-url="openSystemExternalUrl"
          @notify="(text, tone) => showNotice(text, { tone })"
        >
          <template #sidebar-toggle>
            <button
              v-if="sidebarHidden"
              class="sidebar-reopen-btn"
              :title="tr('sidebar.show')"
              :aria-label="tr('sidebar.show')"
              @click="toggleSidebarVisibility"
            >
              <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.sidebar" /></svg></i>
            </button>
          </template>
        </FilesWorkspace>
      </template>

      <template v-else-if="activePrimaryView === 'inbox'">
        <InboxWorkspace
          :inbox-docs="inboxDocs"
          :initial-tab="inboxInitialTab"
          :digests="captureDigests"
          :reviews="allReviews"
          :locale="locale"
          :is-demo="isDemo"
          :read-only="isReadOnlyVault"
          :busy="reviewBusy"
          @open-doc="(doc) => openDoc(doc)"
          @open-path="openDocByRelPath"
          @open-url="openExternalUrl"
          @open-lightbox="openReaderImageLightbox"
          @open-review="(id) => switchPrimaryView('reviews', id)"
          @convert-todo="handleConvertCaptureToTodo"
          @update-digest="handleUpdateCaptureDigestStatus"
          @captured="applyQuickCaptureDocs"
          @refresh="handleScanHandoffInbox"
          @notify="(text, tone) => showNotice(text, { tone })"
        >
          <template #leading>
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
          </template>
          <template #cycle="{ selectTab }">
            <KnowledgeCycle
              v-if="workspace?.mode === 'real'"
              :key="workspace.workspaceId + ':digests'"
              :vault-path="workspace.vaultPath"
              :docs="inboxDocs"
              :digests="captureDigests"
              :proposal-count="pendingOrConflictCount"
              :busy="reviewBusy || captureDigestsLoading"
              :read-only="isReadOnlyVault"
              :locale="locale"
              @open-inbox="tab => { selectTab(tab); }"
              @open-doc="openDocById"
              @open-reviews="switchPrimaryView('reviews')"
              @notify="(text, tone) => showNotice(text, { tone })"
            />
          </template>
        </InboxWorkspace>
      </template>

      <template v-else-if="activePrimaryView === 'memory'">
        <MemoryWorkspace
          :memory="personalMemory"
          :memory-reviews="memoryReviews"
          :loading="memoryLoading"
          :locale="locale"
          :is-demo="isDemo"
          :read-only="isReadOnlyVault"
          :display-name="effectiveDisplayName"
          @refresh="loadPersonalMemory"
          @open-doc="openDocById"
          @open-path="openDocByRelPath"
          @open-external="(relPath) => openDocExternally(relPath)"
          @reveal-file="revealDocInFinder"
          @open-review="(id) => switchPrimaryView('reviews', id)"
          @rollback-review="handleRollbackReviewProposal"
          @save-block="handleSaveMemoryBlock"
        >
          <template #sidebar-toggle>
            <button
              v-if="sidebarHidden"
              class="sidebar-reopen-btn"
              :title="tr('sidebar.show')"
              :aria-label="tr('sidebar.show')"
              @click="toggleSidebarVisibility"
            >
              <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.sidebar" /></svg></i>
            </button>
          </template>
        </MemoryWorkspace>
      </template>

      <template v-else-if="activePrimaryView === 'reviews'">
        <ReviewsWorkspace
          :reviews="allReviews"
          :selected-review-id="selectedReviewId"
          :loading="reviewsLoading"
          :busy="reviewBusy"
          :locale="locale"
          :is-demo="isDemo"
          :inbox-pending-count="inboxPendingCount"
          @select="(id) => (selectedReviewId = id)"
          @decide="handleDecideReviewProposal"
          @rollback="handleRollbackReviewProposal"
          @scan-inbox="handleScanHandoffInbox"
          @import-handoff="handleImportHandoff"
          @open-path="openDocByRelPath"
          @reveal-path="revealDocInFinder"
          @notify="(text, tone) => showNotice(text, { tone })"
        >
          <template #leading>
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
          </template>
        </ReviewsWorkspace>
      </template>

      <template v-else-if="activePrimaryView === 'runs'">
        <ActivityWorkspace
          :activity="activitySnapshot"
          :artifacts-fallback="artifacts"
          :loading="activityLoading"
          :busy="reviewBusy"
          :locale="locale"
          :is-demo="isDemo"
          @scan-inbox="handleScanHandoffInbox"
          @import-handoff="handleImportHandoff"
          @open-doc="openDocById"
          @open-path="openDocByRelPath"
          @open-reviews="switchPrimaryView('reviews')"
          @answer-prompt="handleAnswerPromptCard"
        >
          <template #leading>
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
          </template>
        </ActivityWorkspace>
      </template>

      <template v-else>
      <TodayView :model="todayView" />
      </template>
      <div v-if="activePrimaryView !== 'files'" class="footnote">
        OneArk　/　{{ isDemo ? tr('footnote.demo') : tr('footnote.real', { path: workspace?.vaultPath ?? '' }) }}
      </div>
    </main>

    <RemovalDialog :key="workspace?.workspaceId" ref="removal" :en="locale === 'en-US'" :read-only="isReadOnlyVault"
      :refresh="loadAll" :notify="showNotice" @removed="onDocumentRemoved" />
    <SearchOverlay :model="searchOverlay" />
    <FocusView :model="focusView" />
    <WorkbenchDialogs :model="workbenchDialogs" />
    <!-- 应用内到期提醒横幅（含系统通知受限降级提示与快捷延后） -->
    <div v-if="activeReminders.length" class="reminder-banner-stack" role="alert" aria-live="assertive">
      <div
        v-for="rem in activeReminders"
        :key="`${rem.taskId}-${rem.reminderAt}`"
        class="reminder-banner"
      >
        <div class="reminder-banner-head">
          <span>🔔 {{ tr('todos.reminderFiredTitle') }}</span>
          <button
            class="tiny"
            :aria-label="tr('btn.dismiss')"
            @click="activeReminders = activeReminders.filter((x) => !(x.taskId === rem.taskId && x.reminderAt === rem.reminderAt))"
          >
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path :d="ICON_PATHS.x" /></svg></i>
          </button>
        </div>
        <b>{{ rem.title }}</b>
        <small v-if="rem.dueDate">{{ rem.dueDate }}</small>
        <div v-if="!rem.nativeDelivered" class="reminder-banner-fallback">
          {{ tr('todos.reminderFallbackNote') }}
        </div>
        <div class="reminder-banner-actions">
          <button
            class="chip-btn"
            @click="
              activeReminders = activeReminders.filter((x) => !(x.taskId === rem.taskId && x.reminderAt === rem.reminderAt));
              switchPrimaryView('tasks', rem.taskId);
            "
          >
            {{ tr('todos.viewDetail') }}
          </button>
          <button class="chip-btn" @click="handleDeferTodo(rem.taskId, '15m')">
            {{ tr('todos.defer15m') }}
          </button>
          <button class="chip-btn" @click="handleDeferTodo(rem.taskId, '1h')">
            {{ tr('todos.defer1h') }}
          </button>
          <button class="chip-btn" @click="handleUpdateTodo(rem.taskId, { status: 'done' })">
            {{ tr('todos.markDone') }}
          </button>
        </div>
      </div>
    </div>

    <!-- 提示条 -->
    <div v-if="notice" id="notice" :class="notice.tone" role="status">
      <span>{{ notice.text }}</span>
      <button v-if="notice.actionLabel && notice.onAction" class="link" @click="notice.onAction(); notice = null">
        {{ notice.actionLabel }}
      </button>
    </div>
    <ImageLightbox
      :src="readerLightboxSrc"
      :alt="readerLightboxAlt"
      :svg-html="readerLightboxSvg"
      :locale="locale"
      @close="closeReaderLightbox"
    />
  </div>
</template>
