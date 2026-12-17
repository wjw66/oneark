<script setup lang="ts">
import { computed } from 'vue';
import type { LocaleCode, WorkbenchDoc } from '../../../contracts';
import type { MarkdownDocumentView } from '../../markdown';
import { formatDocTime, labelDocContainer, labelFileType, t } from '../../i18n';
import { readingTone, setReadingTone, tones } from './readingTone';

const props = defineProps<{ doc: WorkbenchDoc; parsed: MarkdownDocumentView | null; locale: LocaleCode }>();
const meta = computed(() => props.parsed?.frontmatter);
const names = computed(() => props.locale === 'en-US'
  ? { mist: 'Mist', pine: 'Pine', ink: 'Night' }
  : { mist: '雾白', pine: '松绿', ink: '夜读' });
</script>

<template>
  <div class="md-masthead">
    <div class="md-byline">
      <span class="md-source" :title="doc.relPath">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14"/></svg>
        {{ labelDocContainer(locale, doc) }}<span>/</span>{{ doc.fileTypeCode === 'md' ? 'Markdown' : labelFileType(locale, doc.fileTypeCode) }}
      </span>
      <div class="md-tones" role="group" :aria-label="locale === 'en-US' ? 'Reading theme' : '阅读配色'">
        <button v-for="tone in tones" :key="tone" type="button" :data-tone-choice="tone"
          :aria-label="names[tone]" :title="names[tone]" :aria-pressed="tone === readingTone"
          @click="setReadingTone(tone)"></button>
      </div>
    </div>
    <h1>{{ parsed?.promotedTitle || doc.title }}</h1>
    <div class="md-byline md-details">
      <span :title="formatDocTime(locale, doc)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18"/></svg>
        {{ meta?.date || formatDocTime(locale, doc) }}
      </span>
      <span v-if="parsed">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
        {{ t(locale, 'reader.readingStats', { min: parsed.readingMinutes, words: parsed.wordCount.toLocaleString() }) }}
      </span>
      <span v-if="meta?.author">{{ meta.author }}</span>
      <span v-if="meta?.category">{{ meta.category }}</span>
      <span v-if="meta?.status">{{ meta.status }}</span>
      <span v-for="tag in meta?.tags" :key="tag" class="md-tag">#{{ tag }}</span>
    </div>
  </div>
</template>
