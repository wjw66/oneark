<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { WorkbenchDoc } from '../../../contracts';
import type { CmRenderVariant, HybridEditorHandle } from '../../modules/editor/cmRuntime';
import type { EditorFormatCommand } from '../../modules/editor/markdownCommands';

const props = defineProps<{
  modelValue: string;
  variant: CmRenderVariant;
  docs: WorkbenchDoc[];
  currentAssetId: string | null;
  readOnly?: boolean;
  placeholder?: string;
  resolveImageSrc?: (href: string) => string | null;
  onPasteImage?: (dataUrl: string, mimeType: string) => Promise<string | null>;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string];
  save: [];
  'navigate-link': [target: string, kind: 'wiki' | 'markdown' | 'external'];
}>();

const hostRef = ref<HTMLElement | null>(null);
const cmReady = ref(false);
const isRealDom = typeof HTMLElement !== 'undefined';

let editorHandle: HybridEditorHandle | null = null;
let unmounted = false;

onMounted(async () => {
  await nextTick();
  if (unmounted || !isRealDom || !(hostRef.value instanceof HTMLElement)) {
    return;
  }
  const { createHybridEditor } = await import('../../modules/editor/cmRuntime');
  if (unmounted || !(hostRef.value instanceof HTMLElement)) return;

  editorHandle = createHybridEditor({
    parent: hostRef.value,
    initialContent: props.modelValue,
    variant: props.variant,
    placeholder: props.placeholder,
    readOnly: Boolean(props.readOnly),
    getDocs: () => props.docs,
    getCurrentAssetId: () => props.currentAssetId,
    resolveImageSrc: props.resolveImageSrc,
    onChange: (next) => {
      emit('update:modelValue', next);
    },
    onSaveNow: () => {
      emit('save');
    },
    onNavigateLink: (target, kind) => {
      emit('navigate-link', target, kind);
    },
    onPasteImage: props.onPasteImage,
  });
  cmReady.value = true;
});

watch(
  () => props.modelValue,
  (next) => {
    if (editorHandle && editorHandle.getContent() !== next) {
      editorHandle.setContent(next, true);
    }
  },
);

watch(
  () => props.variant,
  (nextVariant) => {
    editorHandle?.setVariant(nextVariant);
  },
);

watch(
  () => Boolean(props.readOnly),
  (ro) => {
    editorHandle?.setReadOnly(ro);
  },
);

// When switching documents while staying in edit mode, reset scroll & cursor to top cleanly
watch(
  () => props.currentAssetId,
  () => {
    if (editorHandle) {
      editorHandle.setContent(props.modelValue, false);
    }
  },
);

onBeforeUnmount(() => {
  unmounted = true;
  editorHandle?.destroy();
  editorHandle = null;
});

function runFormat(cmd: EditorFormatCommand): void {
  editorHandle?.runFormat(cmd);
}

function insertAtCursor(text: string): void {
  editorHandle?.insertAtCursor(text);
}

function focus(): void {
  editorHandle?.focus();
}

const showFallbackTextarea = computed(() => !isRealDom);

defineExpose({
  runFormat,
  insertAtCursor,
  focus,
});
</script>

<template>
  <div
    class="oneark-cm-shell"
    :class="[`is-${variant}`, { 'is-loading': !cmReady && !showFallbackTextarea }]"
  >
    <div ref="hostRef" class="oneark-cm-host" data-testid="oneark-cm-host"></div>
    <textarea
      v-if="showFallbackTextarea"
      class="oneark-cm-fallback"
      :value="modelValue"
      :readonly="readOnly"
      :placeholder="placeholder"
      @input="emit('update:modelValue', ($event.target as HTMLTextAreaElement).value)"
    ></textarea>
  </div>
</template>
