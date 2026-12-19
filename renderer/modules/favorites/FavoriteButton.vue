<script setup lang="ts">
import { computed } from 'vue';
import type { LocaleCode, WorkbenchDoc } from '../../../contracts';
import { ICON_PATHS } from '../../icons';
import { matchesFavoriteDoc, type useFavorites } from './useFavorites';

const props = defineProps<{ doc: WorkbenchDoc; model: ReturnType<typeof useFavorites>; locale: LocaleCode }>();
const saved = computed(() => props.model.state.value?.items.some(item => !item.archivedAt && matchesFavoriteDoc(item, props.doc)) ?? false);
const label = computed(() => props.locale === 'en-US' ? (saved.value ? 'Remove favorite' : 'Save favorite')
  : (saved.value ? '取消收藏' : '收藏'));
</script>

<template>
  <button type="button" class="btn favorite-toggle" :aria-label="label" :title="label"
    :aria-pressed="saved" :disabled="!model.canWrite.value" @click="model.toggleDocument(doc)">
    <svg aria-hidden="true" viewBox="0 0 24 24" :fill="saved ? 'currentColor' : 'none'" stroke="currentColor"
      stroke-width="1.7" stroke-linejoin="round"><path :d="ICON_PATHS.bookmark" /></svg>
  </button>
</template>
