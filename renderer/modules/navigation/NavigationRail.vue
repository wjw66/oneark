<script setup lang="ts">
import { ICON_PATHS } from '../../icons';

import type { useWorkbench } from '../../app/useWorkbench';
const props = defineProps<{model:ReturnType<typeof useWorkbench>['navigationRail']}>();
const {
    profileMenuOpen, activePrimaryView, setSidebarHidden, switchPrimaryView,
    openSettings, currentPage, locale, isDemo, profilePrimaryLabel, profileSecondaryLabel,
    profileAvatarChar, showAssistantNav, pendingOrConflictCount, inboxPendingCount, tr, activeTodoCount, openPage, handleRescan,
    handleChooseRealVault, handleSwitchToDemo, inboxDocs, handleUpdatePref,
} = props.model;
</script>

<template>
    <!-- 左侧导航栏（展开 204px / 隐藏 0px，支持 ⌘\ 切换） -->
    <aside id="navigation">
      <div class="sidebar-top">
        <div class="brand">
          <svg viewBox="0 0 40 40" fill="#1b604f" aria-hidden="true">
            <path d="M19 2 5 25h14zM22 7v18h13zM2 28h36l-6 7H9z" />
            <path d="M11 38h20" stroke="#bb804f" stroke-width="2" />
          </svg>
          <span class="brand-text">OneArk</span>
        </div>
        <button
          class="sidebar-ctrl-btn"
          :title="tr('sidebar.hide')"
          :aria-label="tr('sidebar.hide')"
          @click="setSidebarHidden(true)"
        >
          <i aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path :d="ICON_PATHS.sidebar" />
            </svg>
          </i>
        </button>
      </div>

      <nav id="nav" aria-label="Main navigation">
        <label>{{ tr('nav.section.day') }}</label>
        <button
          :class="{ active: activePrimaryView === 'today' && !currentPage }"
          :title="tr('nav.today')"
          @click="switchPrimaryView('today')"
        >
          <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path :d="ICON_PATHS.home" /></svg></i>
          <span class="nav-label">{{ tr('nav.today') }}</span>
        </button>
        <button
          :class="{ active: activePrimaryView === 'tasks' && !currentPage }"
          :title="tr('nav.tasks')"
          @click="switchPrimaryView('tasks')"
        >
          <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path :d="ICON_PATHS.tasks" /></svg></i>
          <span class="nav-label">{{ tr('nav.tasks') }}</span>
          <span v-if="activeTodoCount" class="nav-badge">{{ activeTodoCount }}</span>
        </button>
        <button
          :class="{ active: activePrimaryView === 'goals' && !currentPage }"
          :title="tr('nav.goal')"
          @click="switchPrimaryView('goals')"
        >
          <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path :d="ICON_PATHS.goal" /></svg></i>
          <span class="nav-label">{{ tr('nav.goal') }}</span>
        </button>

        <label>{{ tr('nav.section.knowledge') }}</label>
        <button
          :class="{ active: activePrimaryView === 'files' && !currentPage }"
          :title="tr('nav.files')"
          @click="switchPrimaryView('files')"
        >
          <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path :d="ICON_PATHS.folder" /></svg></i>
          <span class="nav-label">{{ tr('nav.files') }}</span>
        </button>
        <button
          :class="{ active: activePrimaryView === 'inbox' && !currentPage }"
          :title="tr('nav.inbox')"
          @click="switchPrimaryView('inbox')"
        >
          <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path :d="ICON_PATHS.box" /></svg></i>
          <span class="nav-label">{{ tr('nav.inbox') }}</span>
          <span v-if="inboxDocs.length" class="nav-badge">{{ inboxDocs.length }}</span>
        </button>
        <button
          :class="{ active: activePrimaryView === 'memory' && !currentPage }"
          :title="tr('nav.memory')"
          @click="switchPrimaryView('memory')"
        >
          <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path :d="ICON_PATHS.book" /></svg></i>
          <span class="nav-label">{{ tr('nav.memory') }}</span>
        </button>
        <button
          :class="{ active: activePrimaryView === 'favorites' && !currentPage }"
          :title="locale === 'en-US' ? 'Favorites' : '收藏夹'"
          @click="switchPrimaryView('favorites')"
        >
          <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path :d="ICON_PATHS.bookmark" /></svg></i>
          <span class="nav-label">{{ locale === 'en-US' ? 'Favorites' : '收藏夹' }}</span>
        </button>

        <template v-if="showAssistantNav">
          <label>{{ tr('nav.section.assistant') }}</label>
          <button
            :class="{ active: activePrimaryView === 'runs' && !currentPage }"
            :title="tr('nav.runs')"
            @click="switchPrimaryView('runs')"
          >
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path :d="ICON_PATHS.star" /></svg></i>
            <span class="nav-label">{{ tr('nav.runs') }}</span>
            <span v-if="inboxPendingCount" class="nav-badge">{{ inboxPendingCount }}</span>
          </button>
          <button
            :class="{ active: activePrimaryView === 'reviews' && !currentPage }"
            :title="tr('nav.reviews')"
            @click="switchPrimaryView('reviews')"
          >
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path :d="ICON_PATHS.box" /></svg></i>
            <span class="nav-label">{{ tr('nav.reviews') }}</span>
            <span v-if="pendingOrConflictCount" class="nav-badge">{{ pendingOrConflictCount }}</span>
          </button>
        </template>
      </nav>

      <footer>
        <button id="nav-trash" :aria-current="activePrimaryView === 'trash' ? 'page' : undefined" @click="switchPrimaryView('trash')">
          <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path :d="ICON_PATHS.trash" /></svg></i>
          {{ locale === 'en-US' ? 'Trash' : '回收站' }}
        </button>
        <button
          :ref="props.model.profileBtnRef"
          class="profile-btn"
          :aria-expanded="profileMenuOpen"
          aria-haspopup="menu"
          :title="profilePrimaryLabel"
          @click="profileMenuOpen = !profileMenuOpen"
        >
          <i class="avatar" aria-hidden="true">
            <template v-if="profileAvatarChar">{{ profileAvatarChar }}</template>
            <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.user" /></svg>
          </i>
          <span class="profile-meta">
            {{ profilePrimaryLabel }}
            <small style="display: block">{{ profileSecondaryLabel }}</small>
          </span>
        </button>
      </footer>
    </aside>

    <!-- 左下角头像二级弹出菜单（参考图 5） -->
    <div v-if="profileMenuOpen" :ref="props.model.profileMenuRef" class="profile-popover" role="menu">
      <div class="profile-pop-head">
        <i class="avatar" aria-hidden="true">
          <template v-if="profileAvatarChar">{{ profileAvatarChar }}</template>
          <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.user" /></svg>
        </i>
        <span>
          <b>{{ profilePrimaryLabel }}</b>
          <small>{{ profileSecondaryLabel }}</small>
        </span>
      </div>

      <button
        class="profile-pop-item"
        role="menuitem"
        @click="profileMenuOpen = false; handleChooseRealVault()"
      >
        <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.folder" /></svg></i>
        <span>{{ tr('menu.switchVault') }}</span>
      </button>

      <button
        v-if="!isDemo"
        class="profile-pop-item"
        role="menuitem"
        @click="profileMenuOpen = false; handleRescan()"
      >
        <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.star" /></svg></i>
        <span>{{ tr('menu.rescan') }}</span>
      </button>

      <button
        class="profile-pop-item"
        role="menuitem"
        @click="
          profileMenuOpen = false;
          handleUpdatePref({ locale: locale === 'zh-CN' ? 'en-US' : 'zh-CN' });
        "
      >
        <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.book" /></svg></i>
        <span>{{ tr('menu.language') }}</span>
      </button>

      <div class="profile-pop-sep"></div>

      <button
        class="profile-pop-item"
        role="menuitem"
        @click="profileMenuOpen = false; openSettings('general')"
      >
        <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.settings" /></svg></i>
        <span>{{ tr('menu.settings') }}</span>
        <kbd>⌘,</kbd>
      </button>

      <button
        v-if="!isDemo"
        class="profile-pop-item"
        role="menuitem"
        @click="profileMenuOpen = false; handleSwitchToDemo()"
      >
        <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.box" /></svg></i>
        <span>{{ tr('menu.switchDemo') }}</span>
      </button>
    </div>
</template>
