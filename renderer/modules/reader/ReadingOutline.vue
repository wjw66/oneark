<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { LocaleCode } from '../../../contracts';
import type { MarkdownHeading } from '../../markdown';
import { t } from '../../i18n';

const props = defineProps<{ locale: LocaleCode; headings: MarkdownHeading[]; active?: string }>();
const expanded = defineModel<string[]>('expanded', { required: true });
const emit = defineEmits<{ jump: [id: string] }>();

type OutlineEntry = MarkdownHeading & { parent?: OutlineEntry; level: number; hasChildren: boolean };

const entries = computed(() => {
  const parents: OutlineEntry[] = [];
  return props.headings.map((heading): OutlineEntry => {
    while (parents.length && parents[parents.length - 1].depth >= heading.depth) parents.pop();
    const parent = parents[parents.length - 1];
    const entry = { ...heading, parent, level: parents.length, hasChildren: false };
    if (parent) parent.hasChildren = true;
    parents.push(entry);
    return entry;
  });
});

const openIds = computed(() => new Set(expanded.value));
const branchIds = computed(() => entries.value.filter(entry => entry.hasChildren).map(entry => entry.id));
const visible = computed(() => {
  const rows = new Map<string, OutlineEntry>();
  for (const entry of entries.value) {
    if (!entry.parent || (rows.has(entry.parent.id) && openIds.value.has(entry.parent.id))) {
      rows.set(entry.id, entry);
    }
  }
  return rows;
});
const anyOpen = computed(() => branchIds.value.some(id => visible.value.has(id) && openIds.value.has(id)));

const current = computed(() => {
  let entry = entries.value.find(entry => entry.id === props.active);
  while (entry && !visible.value.has(entry.id)) entry = entry.parent;
  return entry?.id;
});

function toggleBranch(id: string): void {
  expanded.value = openIds.value.has(id)
    ? expanded.value.filter(openId => openId !== id)
    : [...expanded.value, id];
}

const list = ref<HTMLUListElement | null>(null);
watch([current, list], () => {
  const el = list.value;
  const item = el?.querySelector('[aria-current="location"]');
  if (!el?.clientHeight || !item) return;
  const viewport = el.getBoundingClientRect();
  const row = item.getBoundingClientRect();
  if (row.top < viewport.top) el.scrollTop += row.top - viewport.top;
  else if (row.bottom > viewport.bottom) el.scrollTop += row.bottom - viewport.bottom;
}, { flush: 'post' });
</script>

<template>
  <div class="reader-toc-heading">
    <span class="reader-toc-title">{{ t(locale, 'reader.tocTitle') }}</span>
    <button v-if="branchIds.length" type="button" class="reader-toc-all"
      @click="expanded = anyOpen ? [] : branchIds">
      {{ t(locale, anyOpen ? 'reader.tocCollapseAll' : 'reader.tocExpandAll') }}
    </button>
  </div>
  <ul ref="list" class="reader-toc-list" role="list">
    <li v-for="entry in visible.values()" :key="entry.id" class="reader-toc-row"
      :style="{ paddingInlineStart: (entry.level * 10) + 'px' }">
      <button v-if="entry.hasChildren" type="button" class="reader-toc-branch"
        :aria-expanded="openIds.has(entry.id)"
        :aria-label="t(locale, openIds.has(entry.id) ? 'reader.tocCollapse' : 'reader.tocExpand', { title: entry.text })"
        @click="toggleBranch(entry.id)" />
      <span v-else class="reader-toc-branch-space" aria-hidden="true"></span>
      <button type="button" class="reader-toc-item" :class="{ active: entry.id === current }"
        :aria-current="entry.id === current ? 'location' : undefined" @click="emit('jump', entry.id)">
        {{ entry.text }}
      </button>
    </li>
  </ul>
</template>
