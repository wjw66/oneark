<script setup lang="ts">
import CalendarPopover from '../../components/CalendarPopover.vue';
import { ICON_PATHS } from '../../icons';

import type { useWorkbench } from '../../app/useWorkbench';
const props = defineProps<{model:ReturnType<typeof useWorkbench>['workbenchDialogs']}>();
const {
    modalKind, taskTitleDraft, taskPriorityDraft, taskStartDraft, taskDueDraft,
    taskProjectDraft, taskTagsDraft, taskDescDraft, modalDatePickerOpen, questionDraft, locale,
    sampleDay, reflection, allModalProjectOptions, tr, selectedTask, selectedReview,
    todoSubLabel, closeModal, submitNewTodo, submitReflection, handleDecideReview, handleModalBackdropClick,
    onModalWheel, deleteBusy, deletedTodos, pendingDeleteTodo, confirmDeleteTodo, confirmPurgeTodo,
    confirmEmptyTrash, handleToggleTodo, quickKind, quickDraft, quickUrlDraft, quickTitleDraft,
    quickFilePaths, quickError, quickSaving, quickDropHover, setQuickKind, handlePickCaptureFiles,
    onQuickFileDrop, removeQuickFilePath, basenameOf, submitQuickNote,
    favorites, favoriteUrlDraft, favoriteTitleDraft, openFavoriteLink, submitFavoriteLink,
    closeChoiceAction, closeChoiceRemember, closeChoiceSubmitting, cancelCloseChoice, submitCloseChoice,
} = props.model;
</script>

<template>
    <!-- 居中无闪烁弹窗 -->
    <dialog
      id="modal"
      :ref="props.model.modalRef"
      :class="{ comparison: modalKind === 'reviewDetail', 'has-open-pop': Boolean(modalDatePickerOpen) }"
      @cancel.prevent="modalKind === 'closeConfirm' ? cancelCloseChoice() : closeModal()"
      @click="handleModalBackdropClick"
      @wheel="onModalWheel"
    >
      <template v-if="modalKind === 'quick'">
        <div class="head">
          <h2 id="modalTitle">{{ tr('modal.quickTitle') }}</h2>
          <div class="capture-kind-seg" role="tablist">
            <button
              type="button"
              role="tab"
              class="seg-btn"
              :class="{ active: quickKind === 'text' }"
              @click="setQuickKind('text')"
            >{{ tr('capture.tabText') }}</button>
            <button
              type="button"
              role="tab"
              class="seg-btn"
              :class="{ active: quickKind === 'link' }"
              @click="setQuickKind('link')"
            >{{ tr('capture.tabLink') }}</button>
            <button
              type="button"
              role="tab"
              class="seg-btn"
              :class="{ active: quickKind === 'file' }"
              @click="setQuickKind('file')"
            >{{ tr('capture.tabFile') }}</button>
          </div>
          <button type="button" class="btn" :disabled="!favorites.canWrite.value" @click="openFavoriteLink()">
            {{ locale === 'en-US' ? 'Save link' : '收藏网址' }}
          </button>
        </div>
        <form id="compose" @submit.prevent="submitQuickNote">
          <div v-if="quickError" class="capture-error-bar" role="alert">
            <span>{{ quickError }}</span>
            <button type="submit" class="btn" :disabled="quickSaving">{{ tr('capture.retry') }}</button>
          </div>

          <template v-if="quickKind === 'text'">
            <label for="draft">{{ tr('modal.quickLabel') }}</label>
            <textarea
              id="draft"
              v-model="quickDraft"
              maxlength="4000"
              @keydown.meta.enter.prevent="submitQuickNote"
              @keydown.ctrl.enter.prevent="submitQuickNote"
            ></textarea>
            <small class="hint">{{ tr('modal.quickHint') }}</small>
          </template>

          <template v-else-if="quickKind === 'link'">
            <label for="quickUrl">{{ tr('capture.urlLabel') }}</label>
            <input
              id="quickUrl"
              v-model="quickUrlDraft"
              type="text"
              maxlength="1000"
              :placeholder="tr('capture.urlPlaceholder')"
              @keydown.meta.enter.prevent="submitQuickNote"
              @keydown.ctrl.enter.prevent="submitQuickNote"
            />
            <label for="quickTitle">{{ tr('capture.titleOptional') }}</label>
            <input id="quickTitle" v-model="quickTitleDraft" type="text" maxlength="120" />
            <label for="draft">{{ tr('capture.noteOptional') }}</label>
            <textarea
              id="draft"
              v-model="quickDraft"
              maxlength="2000"
              @keydown.meta.enter.prevent="submitQuickNote"
              @keydown.ctrl.enter.prevent="submitQuickNote"
            ></textarea>
          </template>

          <template v-else>
            <div
              class="capture-dropzone"
              :class="{ hover: quickDropHover }"
              @dragover.prevent="quickDropHover = true"
              @dragleave="quickDropHover = false"
              @drop="onQuickFileDrop"
            >
              <button type="button" class="btn" @click="handlePickCaptureFiles">
                {{ tr('capture.pickFiles') }}
              </button>
              <small>{{ tr('capture.dropHint') }}</small>
            </div>
            <div v-if="quickFilePaths.length" class="capture-file-list">
              <div v-for="fp in quickFilePaths" :key="fp" class="capture-file-item">
                <span>{{ basenameOf(fp) }}</span>
                <button type="button" class="tiny" aria-label="Remove" @click="removeQuickFilePath(fp)">×</button>
              </div>
            </div>
            <label for="draft">{{ tr('capture.noteOptional') }}</label>
            <textarea
              id="draft"
              v-model="quickDraft"
              maxlength="1000"
              @keydown.meta.enter.prevent="submitQuickNote"
              @keydown.ctrl.enter.prevent="submitQuickNote"
            ></textarea>
            <small class="hint">{{ tr('capture.fileHint') }}</small>
          </template>

          <div class="foot">
            <button type="button" class="btn" @click="closeModal()">{{ tr('btn.close') }}</button>
            <button type="submit" class="btn primary" :disabled="quickSaving">
              {{ quickSaving ? tr('capture.saving') : tr('btn.saveInbox') }}
            </button>
          </div>
        </form>
      </template>

      <template v-else-if="modalKind === 'favoriteLink'">
        <div class="head"><h2 id="modalTitle">{{ locale === 'en-US' ? 'Save link' : '收藏网址' }}</h2></div>
        <form id="favorite-link-form" @submit.prevent="submitFavoriteLink">
          <label for="favorite-url">{{ locale === 'en-US' ? 'URL' : '网址' }}</label>
          <input id="favorite-url" v-model="favoriteUrlDraft" type="text" required maxlength="4096" placeholder="https://" />
          <label for="favorite-title">{{ tr('capture.titleOptional') }}</label>
          <input id="favorite-title" v-model="favoriteTitleDraft" type="text" maxlength="240" />
          <div class="foot">
            <button type="button" class="btn" @click="closeModal()">{{ tr('btn.close') }}</button>
            <button type="submit" class="btn primary" :disabled="!favorites.canWrite.value">{{ locale === 'en-US' ? 'Save' : '保存' }}</button>
          </div>
        </form>
      </template>

      <template v-else-if="modalKind === 'newTask'">
        <div class="head"><h2 id="modalTitle">{{ tr('modal.taskTitle') }}</h2></div>
        <form id="compose" @submit.prevent="submitNewTodo">
          <label for="draft">{{ tr('modal.taskName') }}</label>
          <input id="draft" v-model="taskTitleDraft" required maxlength="120" />
          <label>{{ tr('todos.priorityLabel') }}</label>
          <div class="modal-prio-seg" role="radiogroup">
            <button
              v-for="p in (['P0', 'P1', 'P2', 'P3', 'P4'] as const)"
              :key="p"
              type="button"
              class="modal-prio-btn"
              :class="[`prio-${p.toLowerCase()}`, { active: taskPriorityDraft === p }]"
              @click="taskPriorityDraft = p"
            >
              {{ p }}
            </button>
          </div>
          <label>{{ tr('todos.scheduleLabel') }} <small>{{ tr('modal.optional') }}</small></label>
          <div class="flex" style="margin: 8px 0 12px; flex-wrap: wrap">
            <div class="pop-anchor" @click.stop>
              <button
                id="taskStart"
                type="button"
                class="meta-trigger"
                :class="{ active: Boolean(taskStartDraft) }"
                @click="modalDatePickerOpen = modalDatePickerOpen === 'start' ? null : 'start'"
              >
                <i aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.calendar" /></svg>
                </i>
                <span>{{ taskStartDraft ? `${tr('todos.startLabel')} ${taskStartDraft}` : tr('todos.startLabel') }}</span>
              </button>
              <CalendarPopover
                v-if="modalDatePickerOpen === 'start'"
                v-model="taskStartDraft"
                :locale="locale"
                :today-str="sampleDay"
                @close="modalDatePickerOpen = null"
              />
            </div>

            <div class="pop-anchor" @click.stop>
              <button
                id="taskDue"
                type="button"
                class="meta-trigger"
                :class="{ active: Boolean(taskDueDraft) }"
                @click="modalDatePickerOpen = modalDatePickerOpen === 'due' ? null : 'due'"
              >
                <i aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.calendar" /></svg>
                </i>
                <span>{{ taskDueDraft ? `${tr('todos.dueLabel')} ${taskDueDraft}` : tr('todos.dueLabel') }}</span>
              </button>
              <CalendarPopover
                v-if="modalDatePickerOpen === 'due'"
                v-model="taskDueDraft"
                :locale="locale"
                :today-str="sampleDay"
                @close="modalDatePickerOpen = null"
              />
            </div>
          </div>

          <label for="taskProject">{{ tr('todos.projectLabel') }} <small>{{ tr('modal.optional') }}</small></label>
          <input
            id="taskProject"
            v-model="taskProjectDraft"
            type="text"
            list="oneark-project-suggestions"
            maxlength="48"
            :placeholder="tr('todos.projectPlaceholder')"
          />
          <datalist id="oneark-project-suggestions">
            <option v-for="proj in allModalProjectOptions" :key="proj" :value="proj"></option>
          </datalist>
          <label for="taskTags">{{ tr('todos.tagsLabel') }} <small>{{ tr('modal.optional') }}</small></label>
          <input
            id="taskTags"
            v-model="taskTagsDraft"
            type="text"
            maxlength="80"
            :placeholder="locale === 'en-US' ? 'e.g. review, architecture (space or comma separated)' : '如：复盘 架构（空格或逗号分隔）'"
          />
          <label for="taskDescription">{{ tr('modal.taskDesc') }} <small>{{ tr('modal.optional') }}</small></label>
          <textarea id="taskDescription" v-model="taskDescDraft" maxlength="500"></textarea>
          <div class="foot">
            <button type="button" class="btn" @click="closeModal()">{{ tr('btn.close') }}</button>
            <button type="submit" class="btn primary">{{ tr('btn.confirm') }}</button>
          </div>
        </form>
      </template>

      <template v-else-if="modalKind === 'question' && reflection">
        <div class="head"><h2 id="modalTitle">{{ tr('modal.questionTitle') }}</h2></div>
        <form id="compose" @submit.prevent="submitReflection">
          <label for="draft">{{ reflection.questionText }}</label>
          <textarea id="draft" v-model="questionDraft" required maxlength="500"></textarea>
          <div class="foot">
            <button type="button" class="btn" @click="closeModal()">{{ tr('btn.close') }}</button>
            <button type="submit" class="btn primary">{{ tr('btn.save') }}</button>
          </div>
        </form>
      </template>

      <template v-else-if="modalKind === 'taskDetail' && selectedTask">
        <div class="head">
          <h2 id="modalTitle">{{ selectedTask.title }}</h2>
          <button class="tiny" aria-label="Close" @click="closeModal()">
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.x" /></svg></i>
          </button>
        </div>
        <p class="muted">{{ todoSubLabel(selectedTask) }}</p>
        <p v-if="selectedTask.description">{{ selectedTask.description }}</p>
        <div class="foot">
          <button class="btn primary" @click="handleToggleTodo(selectedTask.taskId)">
            {{ selectedTask.done ? tr('todos.reopen') : tr('todos.markDone') }}
          </button>
        </div>
      </template>

      <template v-else-if="modalKind === 'deleteTodoConfirm' && pendingDeleteTodo">
        <div class="head">
          <h2 id="modalTitle">
            {{
              pendingDeleteTodo.subtasks.length > 0
                ? tr('todos.deleteWithSubsTitle', { n: pendingDeleteTodo.subtasks.length })
                : tr('todos.deleteSingleTitle')
            }}
          </h2>
          <button class="tiny" aria-label="Close" :disabled="deleteBusy" @click="closeModal()">
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.x" /></svg></i>
          </button>
        </div>

        <p class="delete-confirm-lead">
          {{
            pendingDeleteTodo.subtasks.length > 0
              ? tr('todos.deleteWithSubsLead', {
                  title: pendingDeleteTodo.title,
                  n: pendingDeleteTodo.subtasks.length,
                })
              : tr('todos.deleteSingleLead', { title: pendingDeleteTodo.title })
          }}
        </p>

        <div v-if="pendingDeleteTodo.subtasks.length > 0" class="delete-subs-warn">
          <div class="delete-subs-warn-head">
            {{ tr('todos.deleteSubsListLabel', { n: pendingDeleteTodo.subtasks.length }) }}
          </div>
          <ul>
            <li v-for="sub in pendingDeleteTodo.subtasks.slice(0, 5)" :key="sub.subtaskId">
              <span>{{ sub.done ? '✓' : '○' }}</span>
              <span>{{ sub.title }}</span>
            </li>
            <li v-if="pendingDeleteTodo.subtasks.length > 5" class="delete-subs-more">
              {{ tr('todos.trashSubMore', { n: pendingDeleteTodo.subtasks.length - 5 }) }}
            </li>
          </ul>
        </div>

        <div class="foot delete-confirm-foot">
          <button type="button" class="btn" :disabled="deleteBusy" @click="closeModal()">
            {{ tr('btn.close') }}
          </button>
          <button
            v-if="pendingDeleteTodo.subtasks.length > 0"
            type="button"
            class="btn"
            :disabled="deleteBusy"
            @click="confirmDeleteTodo(true)"
          >
            {{ tr('todos.deleteKeepSubsBtn') }}
          </button>
          <button
            type="button"
            class="btn danger-solid"
            :disabled="deleteBusy"
            @click="confirmDeleteTodo(false)"
          >
            {{
              pendingDeleteTodo.subtasks.length > 0
                ? tr('todos.deleteAllSubsBtn', { n: pendingDeleteTodo.subtasks.length + 1 })
                : tr('todos.deleteConfirmBtn')
            }}
          </button>
        </div>
      </template>

      <template v-else-if="modalKind === 'purgeTodoConfirm' && pendingDeleteTodo">
        <div class="head">
          <h2 id="modalTitle">{{ tr('todos.purgeConfirmTitle') }}</h2>
          <button class="tiny" aria-label="Close" :disabled="deleteBusy" @click="closeModal()">
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.x" /></svg></i>
          </button>
        </div>
        <p class="delete-confirm-lead">
          {{
            pendingDeleteTodo.subtasks.length > 0
              ? tr('todos.purgeWithSubsLead', {
                  title: pendingDeleteTodo.title,
                  n: pendingDeleteTodo.subtasks.length,
                })
              : tr('todos.purgeSingleLead', { title: pendingDeleteTodo.title })
          }}
        </p>
        <div class="foot">
          <button type="button" class="btn" :disabled="deleteBusy" @click="closeModal()">
            {{ tr('btn.close') }}
          </button>
          <button
            type="button"
            class="btn danger-solid"
            :disabled="deleteBusy"
            @click="confirmPurgeTodo"
          >
            {{ tr('todos.purgeBtn') }}
          </button>
        </div>
      </template>

      <template v-else-if="modalKind === 'emptyTrashConfirm'">
        <div class="head">
          <h2 id="modalTitle">{{ tr('todos.emptyTrashTitle') }}</h2>
          <button class="tiny" aria-label="Close" :disabled="deleteBusy" @click="closeModal()">
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.x" /></svg></i>
          </button>
        </div>
        <p class="delete-confirm-lead">
          {{ tr('todos.emptyTrashLead', { n: deletedTodos.length }) }}
        </p>
        <div class="foot">
          <button type="button" class="btn" :disabled="deleteBusy" @click="closeModal()">
            {{ tr('btn.close') }}
          </button>
          <button
            type="button"
            class="btn danger-solid"
            :disabled="deleteBusy"
            @click="confirmEmptyTrash"
          >
            {{ tr('todos.trashEmptyBtn') }}
          </button>
        </div>
      </template>

      <template v-else-if="modalKind === 'closeConfirm'">
        <div class="head">
          <h2 id="modalTitle">{{ tr('settings.closeModalTitle') }}</h2>
          <button class="tiny" aria-label="Close" :disabled="closeChoiceSubmitting" @click="cancelCloseChoice">
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.x" /></svg></i>
          </button>
        </div>
        <form id="closeConfirmForm" @submit.prevent="submitCloseChoice">
          <p class="delete-confirm-lead" style="margin-bottom: 10px">{{ tr('settings.closeModalLead') }}</p>
          <div class="close-choice-list" role="radiogroup" :aria-label="tr('settings.closeModalTitle')">
            <button
              type="button"
              role="radio"
              class="close-choice-card"
              :class="{ active: closeChoiceAction === 'tray' }"
              :aria-checked="closeChoiceAction === 'tray'"
              @click="closeChoiceAction = 'tray'"
            >
              <span class="close-choice-radio" aria-hidden="true"></span>
              <span class="close-choice-body">
                <b>{{ tr('settings.closeCardTrayTitle') }}</b>
                <small>{{ tr('settings.closeCardTrayDesc') }}</small>
              </span>
            </button>
            <button
              type="button"
              role="radio"
              class="close-choice-card"
              :class="{ active: closeChoiceAction === 'quit' }"
              :aria-checked="closeChoiceAction === 'quit'"
              @click="closeChoiceAction = 'quit'"
            >
              <span class="close-choice-radio" aria-hidden="true"></span>
              <span class="close-choice-body">
                <b>{{ tr('settings.closeCardQuitTitle') }}</b>
                <small>{{ tr('settings.closeCardQuitDesc') }}</small>
              </span>
            </button>
          </div>
          <label class="close-remember-row">
            <input v-model="closeChoiceRemember" type="checkbox" />
            <span>{{ tr('settings.closeRemember') }}</span>
          </label>
          <div class="foot">
            <button type="button" class="btn" :disabled="closeChoiceSubmitting" @click="cancelCloseChoice">
              {{ tr('btn.close') }}
            </button>
            <button type="submit" class="btn primary" :disabled="closeChoiceSubmitting">
              {{ tr('settings.closeConfirmBtn') }}
            </button>
          </div>
        </form>
      </template>

      <template v-else-if="modalKind === 'reviewDetail' && selectedReview">
        <div class="head">
          <h2 id="modalTitle">{{ selectedReview.title }}</h2>
          <button class="tiny" aria-label="Close" @click="closeModal()">
            <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.x" /></svg></i>
          </button>
        </div>
        <small>{{ tr(`reviewCat.${selectedReview.categoryCode}`) }} · {{ tr('reviews.pendingTag') }}</small>
        <div class="diff-grid">
          <section>
            <h3>{{ tr('reviews.before') }}</h3>
            <p>{{ selectedReview.beforeText }}</p>
          </section>
          <section>
            <h3>{{ tr('reviews.after') }}</h3>
            <p>{{ selectedReview.suggestion }}</p>
          </section>
        </div>
        <p>{{ selectedReview.evidence }}</p>
        <div class="foot">
          <button class="btn" @click="closeModal()">{{ tr('btn.defer') }}</button>
          <button class="btn" @click="handleDecideReview('rejected')">{{ tr('btn.reject') }}</button>
          <button class="btn primary" @click="handleDecideReview('accepted')">{{ tr('btn.accept') }}</button>
        </div>
      </template>
    </dialog>
</template>
