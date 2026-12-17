<script setup lang="ts">
import { computed, ref } from 'vue';
import type { WorkbenchDoc } from '../../../contracts';

const value = defineModel<string>({ required: true });
const props = defineProps<{
  docs: WorkbenchDoc[];
  label: string;
  tr: (key: string) => string;
  disabled?: boolean;
}>();
const query = ref('');
const options = computed(() => {
  const term = query.value.trim().toLowerCase();
  const matches = props.docs.filter((doc) => `${doc.title} ${doc.relPath}`.toLowerCase().includes(term)).slice(0, 40);
  const selected = props.docs.find((doc) => doc.assetId === value.value);
  return selected && !matches.includes(selected) ? [selected, ...matches] : matches;
});
</script>

<template>
  <div class="goal-document-picker">
    <input
      v-if="docs.length > 40"
      v-model="query"
      type="search"
      :aria-label="tr('goals.findDocument')"
      :placeholder="tr('goals.findDocument')"
      :disabled="disabled"
    />
    <label>
      <span>{{ label }}</span>
      <select v-model="value" :disabled="disabled">
        <option value="">{{ tr('goals.documentPlaceholder') }}</option>
        <option v-if="value && !options.some(doc => doc.assetId === value)" :value="value">
          {{ tr('goals.missingDocument') }}
        </option>
        <option v-for="doc in options" :key="doc.assetId" :value="doc.assetId">
          {{ doc.title }} · {{ doc.relPath }}
        </option>
      </select>
    </label>
  </div>
</template>
