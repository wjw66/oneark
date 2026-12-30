<script setup lang="ts">
import { useTrash } from '../trash/useTrash';
import type { CloseBehavior, ExternalEditor, LocaleCode, SemanticRoleCode } from '../../../contracts';
import { labelContainer, labelSemanticRole, labelSkipReason } from '../../i18n';

import type { useWorkbench } from '../../app/useWorkbench';
const props = defineProps<{model:ReturnType<typeof useWorkbench>['focusView']}>();
const {SKIP_REASON_CODES, ROLE_OPTIONS, appState, snapshots, busy, settingsAction, rescanning, notificationStatus, settingsTab, showAllBriefRecs, locale, isMac, workspace, isDemo, displayNameDraft, containers, briefs, scanSummary, tr, briefSourceDirs, recommendedBriefDirs, todayBriefs, formatBytes, handleRescan, handleSetContainerRole, handleTestNotification, handleOpenNotificationSettings, handleChooseRealVault, handleSwitchToDemo, handleChooseBriefDir, handleAddBriefDir, handleRemoveBriefDir, handleCopyBriefAgentGuide, handleResetDemo, handleBackupData, handleRebuildIndex, handleCreateUiSnapshot, handleRollbackSnapshot, handleResetFactory, handleUpdatePref, handleSaveDisplayName} = props.model;

function formatHotkeyLabel(raw: string, mac: boolean): string {
  return (raw || 'CommandOrControl+Shift+K')
    .replace('CommandOrControl', mac ? '⌘' : 'Ctrl')
    .replace('Shift', mac ? '⇧' : 'Shift');
}
const trash = useTrash();
</script>

<template>
      <!-- 极简分组设置页 -->
      <div class="workspace-body settings-shell">
        <div class="settings-head">
          <h1>{{ tr('settings.title') }}</h1>
          <div class="settings-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              :aria-selected="settingsTab === 'general'"
              :class="{ active: settingsTab === 'general' }"
              @click="settingsTab = 'general'"
            >
              {{ tr('settings.tabGeneral') }}
            </button>
            <button
              v-if="!isDemo"
              type="button"
              role="tab"
              :aria-selected="settingsTab === 'briefs'"
              :class="{ active: settingsTab === 'briefs' }"
              @click="settingsTab = 'briefs'"
            >
              {{ tr('settings.tabBriefs') }}
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="settingsTab === 'vault'"
              :class="{ active: settingsTab === 'vault' }"
              @click="settingsTab = 'vault'"
            >
              {{ tr('settings.tabVault') }}
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="settingsTab === 'data'"
              :class="{ active: settingsTab === 'data' }"
              @click="settingsTab = 'data'"
            >
              {{ tr('settings.tabData') }}
            </button>
          </div>
        </div>

        <!-- Tab 1: 通用 -->
        <template v-if="settingsTab === 'general'">
          <div class="card settings-card">
            <div class="head">
              <div>
                <h2>{{ isDemo ? tr('settings.wsTitleDemo') : tr('settings.wsTitleReal') }}</h2>
                <p v-if="workspace" class="settings-path"><code>{{ workspace.vaultPath }}</code></p>
              </div>
              <div class="flex">
                <button class="btn primary" :disabled="busy" @click="handleChooseRealVault">
                  {{ tr('settings.chooseReal') }}
                </button>
                <button v-if="!isDemo" class="btn" :disabled="busy" @click="handleSwitchToDemo">
                  {{ tr('settings.switchDemo') }}
                </button>
                <button v-else class="btn" :disabled="busy || Boolean(settingsAction)" @click="handleResetDemo">
                  {{ tr('settings.resetDemo') }}
                </button>
              </div>
            </div>
          </div>

          <div v-if="appState" class="card settings-card">
            <div class="head"><h2>{{ tr('settings.desktopTitle') }}</h2></div>

            <div class="sys-row">
              <span>
                <b>{{ tr('settings.displayName') }}</b>
                <small>{{ tr('settings.displayNameDesc') }}</small>
              </span>
              <input
                id="displayNameInput"
                v-model="displayNameDraft"
                type="text"
                maxlength="32"
                class="settings-name-input"
                :placeholder="tr('settings.displayNamePlaceholder')"
                @blur="handleSaveDisplayName"
                @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
              />
            </div>

            <label class="sys-row">
              <span>
                <b>{{ tr('settings.language') }}</b>
                <small>{{ tr('settings.languageDesc') }}</small>
              </span>
              <select
                id="localeSelect"
                :value="appState.config.locale"
                @change="handleUpdatePref({ locale: ($event.target as HTMLSelectElement).value as LocaleCode })"
              >
                <option value="zh-CN">简体中文</option>
                <option value="en-US">English</option>
              </select>
            </label>

            <label class="sys-row">
              <span>
                <b>{{ tr('settings.editor') }}</b>
                <small>{{ tr('settings.editorDesc') }}</small>
              </span>
              <select
                :value="appState.config.externalEditor"
                @change="handleUpdatePref({ externalEditor: ($event.target as HTMLSelectElement).value as ExternalEditor })"
              >
                <option value="typora">Typora</option>
                <option value="obsidian">Obsidian</option>
                <option value="default">{{ locale === 'en-US' ? 'System Default' : '系统默认' }}</option>
              </select>
            </label>

            <label class="sys-row">
              <span>
                <b>{{ tr('settings.tray') }}</b>
                <small>
                  {{
                    isMac
                      ? tr('settings.trayDesc')
                      : tr('settings.trayDescWin', { hotkey: formatHotkeyLabel(appState.config.globalHotkey, false) })
                  }}
                </small>
              </span>
              <select
                id="closeBehaviorSelect"
                :value="appState.config.closeBehavior ?? (appState.config.closeToTray ? 'tray' : 'quit')"
                @change="handleUpdatePref({ closeBehavior: ($event.target as HTMLSelectElement).value as CloseBehavior })"
              >
                <option value="ask">{{ tr('settings.closeOptAsk') }}</option>
                <option value="tray">{{ tr('settings.closeOptTray') }}</option>
                <option value="quit">{{ tr('settings.closeOptQuit') }}</option>
              </select>
            </label>

            <div class="sys-row">
              <span>
                <b>{{ tr('settings.notifications') }}</b>
                <small>
                  {{
                    notificationStatus?.permissionHint === 'unsupported'
                      ? tr('todos.notifUnsupported')
                      : notificationStatus?.permissionHint === 'denied'
                        ? tr('todos.notifDenied')
                        : tr('settings.notificationsDesc')
                  }}
                </small>
              </span>
              <div class="flex">
                <button class="btn" @click="handleTestNotification">{{ tr('todos.notifTest') }}</button>
                <button class="btn" @click="handleOpenNotificationSettings">{{ tr('todos.notifOpenSys') }}</button>
              </div>
            </div>
          </div>
        </template>

        <!-- Tab 2: 晨报来源 -->
        <template v-else-if="settingsTab === 'briefs' && !isDemo">
          <div class="card settings-card">
            <div class="head">
              <div class="settings-title-group">
                <h2>{{ tr('brief.sourcesTitle') }}</h2>
                <span class="settings-pill">
                  {{ tr('brief.discoveredSummary', { total: briefs.length, today: todayBriefs.length }) }}
                </span>
              </div>
              <div class="flex">
                <button class="btn" @click="handleCopyBriefAgentGuide">
                  {{ tr('brief.copyAgentGuide') }}
                </button>
                <button class="btn primary" @click="handleChooseBriefDir">
                  {{ tr('brief.addSource') }}
                </button>
              </div>
            </div>
            <p class="settings-hint">{{ tr('brief.sourcesDesc') }}</p>

            <div class="settings-subblock">
              <small class="settings-sublabel">{{ tr('brief.configuredLabel') }}</small>
              <div v-if="briefSourceDirs.length" class="brief-dir-chips">
                <span v-for="dir in briefSourceDirs" :key="dir" class="brief-dir-chip">
                  <code>{{ dir }}</code>
                  <button
                    type="button"
                    class="brief-dir-remove"
                    :aria-label="tr('brief.removeSource')"
                    @click="handleRemoveBriefDir(dir)"
                  >×</button>
                </span>
              </div>
              <p v-else class="settings-empty-inline">{{ tr('brief.noneConfigured') }}</p>
            </div>

            <div v-if="recommendedBriefDirs.length" class="settings-subblock">
              <small class="settings-sublabel">{{ tr('brief.recommendedTitle') }}</small>
              <div
                v-for="sug in (showAllBriefRecs ? recommendedBriefDirs : recommendedBriefDirs.slice(0, 4))"
                :key="sug.relPath"
                class="sys-row"
              >
                <span class="brief-rec-meta">
                  <b>{{ sug.domainLabel }}</b>
                  <code>{{ sug.relPath }}</code>
                  <em v-if="sug.reasonCode === 'existing_brief_folder'" class="brief-rec-tag">
                    {{ tr('brief.reasonExisting') }}
                  </em>
                </span>
                <button
                  class="btn"
                  :disabled="sug.alreadyConfigured"
                  @click="handleAddBriefDir(sug.relPath)"
                >
                  {{ sug.alreadyConfigured ? tr('brief.alreadySource') : tr('brief.setAsSource') }}
                </button>
              </div>
              <button
                v-if="recommendedBriefDirs.length > 4"
                type="button"
                class="link settings-more-link"
                @click="showAllBriefRecs = !showAllBriefRecs"
              >
                {{
                  showAllBriefRecs
                    ? tr('settings.showLessRecs')
                    : tr('settings.showMoreRecs', { n: recommendedBriefDirs.length - 4 })
                }}
              </button>
            </div>
          </div>
        </template>

        <!-- Tab 3: 目录与索引 -->
        <template v-else-if="settingsTab === 'vault'">
          <div class="card settings-card">
            <div class="head">
              <div>
                <h2>{{ tr('settings.scanTitle') }}</h2>
                <p v-if="scanSummary && !isDemo" class="settings-hint" style="margin: 4px 0 0">
                  {{ tr('files.scanSummary', { supported: scanSummary.totalSupported, skipped: scanSummary.skippedTotal }) }}
                  · {{ scanSummary.elapsedMs }} ms
                </p>
              </div>
              <button v-if="!isDemo" class="btn" :disabled="rescanning" @click="handleRescan">
                {{ rescanning ? tr('btn.rescanning') : tr('btn.rescan') }}
              </button>
            </div>

            <template v-if="scanSummary && !isDemo">
              <div v-if="containers.length" class="settings-subblock">
                <div v-for="c in containers" :key="c.containerCode" class="sys-row">
                  <span>
                    <b>{{ labelContainer(locale, c) }}</b>
                    <small>{{ c.fileCount }} {{ locale === 'en-US' ? 'files' : '份文件' }}</small>
                  </span>
                  <select
                    v-if="c.containerCode.startsWith('dir:')"
                    :value="c.semanticRole"
                    @change="handleSetContainerRole(c.containerCode, ($event.target as HTMLSelectElement).value as SemanticRoleCode)"
                  >
                    <option v-for="role in ROLE_OPTIONS" :key="role" :value="role">
                      {{ labelSemanticRole(locale, role) }}
                    </option>
                  </select>
                </div>
              </div>

              <details class="settings-diag-details">
                <summary>{{ tr('settings.scanDetails', { n: scanSummary.skippedTotal }) }}</summary>
                <div class="sys-grid" style="margin-top: 10px">
                  <div v-for="rc in SKIP_REASON_CODES" :key="rc" class="sys-box">
                    <small>{{ labelSkipReason(locale, rc) }}</small>
                    <b>{{ scanSummary.skippedByReason[rc] ?? 0 }}</b>
                  </div>
                </div>
              </details>
            </template>
            <p v-else class="empty">{{ tr('settings.scanEmpty') }}</p>
          </div>
        </template>

        <!-- Tab 4: 数据与恢复 -->
        <template v-else-if="settingsTab === 'data'">
          <div v-if="workspace" class="card settings-card">
            <div class="head"><h2>{{ tr('settings.storageTitle') }}</h2></div>
            <div class="sys-row">
              <span>
                <b>{{ tr('settings.dataDb') }}</b>
                <small>{{ formatBytes(workspace.dataDb.sizeBytes) }} · v{{ workspace.dataDb.schemaVersion }} · {{ workspace.dataDb.assetStateCount }} {{ locale === 'en-US' ? 'states' : '条状态' }}</small>
              </span>
              <button class="btn" :disabled="Boolean(settingsAction)" @click="handleBackupData">{{ tr('settings.backup') }}</button>
            </div>
            <div class="sys-row">
              <span>
                <b>{{ tr('settings.indexDb') }}</b>
                <small>{{ formatBytes(workspace.indexDb.sizeBytes) }} · {{ workspace.indexDb.docCount }} {{ locale === 'en-US' ? 'indexed' : '份已索引' }}</small>
              </span>
              <button class="btn" :disabled="Boolean(settingsAction)" @click="handleRebuildIndex">{{ tr('settings.rebuild') }}</button>
            </div>
          </div>

          <div v-if="trash.rows.value.some(row => row.cleared)" class="card settings-card">
            <div class="head"><h2>{{ locale === 'en-US' ? 'Excluded files' : '扫描排除列表' }}</h2></div>
            <div v-for="row in trash.rows.value.filter(item => item.cleared)" :key="row.assetId" class="sys-row">
              <span><b>{{ row.title }}</b><small>{{ row.relPath }}</small></span>
              <button class="btn" :disabled="props.model.isReadOnlyVault.value" @click="trash.restore(row.assetId)">
                {{ locale === 'en-US' ? 'Include again' : '重新收录' }}
              </button>
            </div>
          </div>
          <div v-if="appState" class="card settings-card">
            <div class="head"><h2>{{ tr('settings.uiRecoveryTitle') }}</h2></div>
            <div class="sys-row">
              <span>
                <b>{{ tr('settings.snapshots') }}</b>
                <small>{{ snapshots.length }} {{ locale === 'en-US' ? 'snapshots' : '份快照' }}</small>
              </span>
              <div class="flex">
                <button class="btn" :disabled="Boolean(settingsAction)" @click="handleCreateUiSnapshot">{{ tr('settings.takeSnap') }}</button>
                <button class="btn danger" :disabled="Boolean(settingsAction)" @click="handleResetFactory">{{ tr('settings.resetFactory') }}</button>
              </div>
            </div>

            <div v-for="snap in snapshots" :key="snap.snapshotId" class="sys-row">
              <span>
                <b>{{ snap.snapshotId }}</b>
                <small>{{ snap.reason }} · {{ snap.fileCount }} {{ locale === 'en-US' ? 'files' : '份文件' }}</small>
              </span>
              <button class="btn" :disabled="Boolean(settingsAction)" @click="handleRollbackSnapshot(snap.snapshotId)">{{ tr('settings.rollback') }}</button>
            </div>
          </div>
        </template>
      </div>
</template>
