<script setup lang="ts">
import { useTrash } from '../trash/useTrash';
import { formatDocTime } from '../../i18n';
import { ICON_PATHS } from '../../icons';

import type { useWorkbench } from '../../app/useWorkbench';
const props = defineProps<{model:ReturnType<typeof useWorkbench>['searchOverlay']}>();
const {
    switchPrimaryView, locale, tr, docToneClass, docMeta, todoSubLabel, highlightTermsParts,
    openDoc, searchOpen, searchQuery, searchIncludeArchived, searchResults, searchInputRef,
    lookupStyle, activeSearchHits, archivedSearchHits, handleSearchKeydown,
} = props.model;
const trash = useTrash();
</script>

<template>
    <!-- 就地搜索浮层 -->
    <section
      v-if="searchOpen"
      id="lookup"
      :ref="props.model.lookupRef"
      role="search"
      :style="lookupStyle"
      @keydown="handleSearchKeydown"
    >
      <div class="search-field">
        <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.search" /></svg></i>
        <input
          id="query"
          ref="searchInputRef"
          v-model="searchQuery"
          type="text"
          :placeholder="tr('search.placeholder')"
          autocomplete="off"
        />
        <button
          v-if="searchQuery"
          class="tiny"
          aria-label="Clear"
          @click="searchQuery = ''; searchInputRef?.focus()"
        >
          <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.x" /></svg></i>
        </button>
      </div>

      <div v-if="searchQuery.trim()" class="search-toolbar">
        <label class="search-check">
          <input v-model="searchIncludeArchived" type="checkbox" />
          <span>{{ tr('search.includeArchived') }}</span>
        </label>
      </div>

      <div id="hits" aria-live="polite">
        <template v-if="!searchQuery.trim()">
          <h3>{{ tr('search.recent') }}</h3>
          <div v-for="doc in searchResults.docs" :key="doc.assetId" @contextmenu.prevent.stop="trash.menu($event, doc)" class="file-row">
            <button class="file" :class="{ unread: doc.readStatus === 'unread' }" @click="openDoc(doc)">
              <i aria-hidden="true" class="round" :class="docToneClass(doc.fileTypeCode)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.file" /></svg>
              </i>
              <span>
                <b>{{ doc.title }}</b>
                <small>{{ docMeta(doc) }}</small>
              </span>
            </button>
            <time>{{ formatDocTime(locale, doc) }}</time>
          </div>
          <p v-if="!searchResults.docs.length" class="empty">{{ tr('search.noDocs') }}</p>
        </template>

        <template v-else-if="searchResults.docHits.length || searchResults.todos.length">
          <template v-if="activeSearchHits.length">
            <h3>
              {{
                archivedSearchHits.length
                  ? tr('search.activeGroup', { n: activeSearchHits.length })
                  : tr('search.filesGroup', { n: activeSearchHits.length })
              }}
            </h3>
            <div v-for="hit in activeSearchHits" :key="hit.doc.assetId" @contextmenu.prevent.stop="trash.menu($event, hit.doc)" class="file-row">
              <button
                class="file"
                :class="{ unread: hit.doc.readStatus === 'unread' }"
                @click="openDoc(hit.doc, { highlightTerms: searchResults.terms })"
              >
                <i aria-hidden="true" class="round" :class="docToneClass(hit.doc.fileTypeCode)">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.file" /></svg>
                </i>
                <span>
                  <b>
                    <template v-for="(part, i) in highlightTermsParts(hit.doc.title, searchResults.terms)" :key="i">
                      <mark v-if="part.hit">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </b>
                  <small>{{ docMeta(hit.doc) }} · {{ hit.doc.relPath }}</small>
                  <small v-if="hit.snippet">
                    <template v-for="(part, i) in highlightTermsParts(hit.snippet, searchResults.terms)" :key="i">
                      <mark v-if="part.hit">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </small>
                </span>
              </button>
              <time>{{ formatDocTime(locale, hit.doc) }}</time>
            </div>
          </template>

          <template v-if="archivedSearchHits.length">
            <h3 data-group="archived">{{ tr('search.archivedGroup', { n: archivedSearchHits.length }) }}</h3>
            <div v-for="hit in archivedSearchHits" :key="hit.doc.assetId" @contextmenu.prevent.stop="trash.menu($event, hit.doc)" class="file-row archived-hit">
              <button
                class="file"
                :class="{ unread: hit.doc.readStatus === 'unread' }"
                @click="openDoc(hit.doc, { highlightTerms: searchResults.terms })"
              >
                <i aria-hidden="true" class="round" :class="docToneClass(hit.doc.fileTypeCode)">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.file" /></svg>
                </i>
                <span>
                  <b>
                    <template v-for="(part, i) in highlightTermsParts(hit.doc.title, searchResults.terms)" :key="i">
                      <mark v-if="part.hit">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                    <span class="badge-archive">{{ tr('search.archivedBadge') }}</span>
                  </b>
                  <small>{{ docMeta(hit.doc) }} · {{ hit.doc.relPath }}</small>
                  <small v-if="hit.snippet">
                    <template v-for="(part, i) in highlightTermsParts(hit.snippet, searchResults.terms)" :key="i">
                      <mark v-if="part.hit">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </small>
                </span>
              </button>
              <time>{{ formatDocTime(locale, hit.doc) }}</time>
            </div>
          </template>

          <template v-if="searchResults.todos.length">
            <h3>{{ tr('search.todosGroup', { n: searchResults.todos.length }) }}</h3>
            <button
              v-for="todo in searchResults.todos"
              :key="todo.taskId"
              class="entry"
              @click="switchPrimaryView('tasks', todo.taskId)"
            >
              <i aria-hidden="true" class="round">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.tasks" /></svg>
              </i>
              <span>
                <b>
                  <template v-for="(part, i) in highlightTermsParts(todo.title, searchResults.terms)" :key="i">
                    <mark v-if="part.hit">{{ part.text }}</mark>
                    <template v-else>{{ part.text }}</template>
                  </template>
                </b>
                <small>{{ todoSubLabel(todo) }}</small>
                <small v-if="todo.description">
                  <template v-for="(part, i) in highlightTermsParts(todo.description, searchResults.terms)" :key="i">
                    <mark v-if="part.hit">{{ part.text }}</mark>
                    <template v-else>{{ part.text }}</template>
                  </template>
                </small>
              </span>
              <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.arrow" /></svg></i>
            </button>
          </template>
        </template>

        <p v-else class="empty">{{ tr('search.empty') }}</p>
      </div>
    </section>
</template>
