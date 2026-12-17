<script setup lang="ts">
import { readingTone } from '../modules/reader/readingTone';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { LocaleCode } from '../../contracts';

const props = defineProps<{
  src: string | null;
  alt?: string;
  svgHtml?: string | null;
  locale: LocaleCode;
}>();

const emit = defineEmits<{
  close: [];
}>();

// Render the SVG in its own image document to isolate repeated node and arrow IDs.
const diagramUrl = computed(() => props.svgHtml
  ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(props.svgHtml) : '');
const stage = ref<HTMLElement | null>(null);
const scale = ref(1);
const offsetX = ref(0);
const offsetY = ref(0);
const dragging = ref(false);
let dragStartX = 0;
let dragStartY = 0;
let dragOriginX = 0;
let dragOriginY = 0;

const MIN_SCALE = 0.5;
const MAX_SCALE = 10;

function resetView(): void {
  scale.value = 1;
  offsetX.value = 0;
  offsetY.value = 0;
}

function zoomBy(delta: number, event?: MouseEvent): void {
  const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number((scale.value + delta).toFixed(2))));
  if (next === scale.value) return;
  const rect = stage.value?.getBoundingClientRect();
  const x = event && rect ? event.clientX - rect.left - rect.width / 2 : 0;
  const y = event && rect ? event.clientY - rect.top - rect.height / 2 : 0;
  offsetX.value = x + (offsetX.value - x) * next / scale.value;
  offsetY.value = y + (offsetY.value - y) * next / scale.value;
  scale.value = next;
  if (next <= 1) {
    offsetX.value = 0;
    offsetY.value = 0;
  }
}

function toggleDoubleZoom(event: MouseEvent): void {
  if (scale.value > 1.1) {
    resetView();
  } else {
    zoomBy(2 - scale.value, event);
  }
}

function onWheel(event: WheelEvent): void {
  event.preventDefault();
  if (!event.deltaY) return;
  const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
  const amount = Math.max(-0.24, Math.min(0.24, -pixels * (event.ctrlKey ? 0.012 : 0.002)));
  zoomBy(scale.value * Math.expm1(amount), event);
}

function onStagePointerDown(event: PointerEvent): void {
  if (event.button !== 0 || scale.value <= 1) return;
  event.preventDefault();
  dragging.value = true;
  dragStartX = event.clientX;
  dragStartY = event.clientY;
  dragOriginX = offsetX.value;
  dragOriginY = offsetY.value;
}

function onWindowPointerMove(event: PointerEvent): void {
  if (!dragging.value) return;
  offsetX.value = dragOriginX + (event.clientX - dragStartX);
  offsetY.value = dragOriginY + (event.clientY - dragStartY);
}

function onWindowPointerUp(): void {
  dragging.value = false;
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (!props.src && !props.svgHtml) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopImmediatePropagation();
    emit('close');
  } else if (event.key === '+' || event.key === '=') {
    event.preventDefault();
    zoomBy(0.25);
  } else if (event.key === '-') {
    event.preventDefault();
    zoomBy(-0.25);
  } else if (event.key === '0') {
    event.preventDefault();
    resetView();
  }
}

watch(
  () => [props.src, props.svgHtml],
  () => {
    resetView();
  },
);

onMounted(() => {
  window.addEventListener('pointermove', onWindowPointerMove);
  window.addEventListener('pointerup', onWindowPointerUp);
  window.addEventListener('keydown', onWindowKeydown, true);
});

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onWindowPointerMove);
  window.removeEventListener('pointerup', onWindowPointerUp);
  window.removeEventListener('keydown', onWindowKeydown, true);
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="src || svgHtml"
      class="img-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      :aria-label="alt || (locale === 'en-US' ? 'Image preview' : '图片放大查看')"
      @click.self="emit('close')"
      @wheel.prevent="onWheel"
    >
      <div class="img-lightbox-bar" @click.stop>
        <span class="img-lightbox-caption">{{ alt || (locale === 'en-US' ? 'Image Preview' : '图片查看') }}</span>
        <div class="img-lightbox-controls">
          <button
            type="button"
            class="lb-btn"
            :title="locale === 'en-US' ? 'Zoom out (-)' : '缩小 (-)'"
            @click="zoomBy(-0.25)"
          >−</button>
          <button
            type="button"
            class="lb-btn lb-pct"
            :title="locale === 'en-US' ? 'Reset zoom (0)' : '重置缩放 (0)'"
            @click="resetView"
          >{{ Math.round(scale * 100) }}%</button>
          <button
            type="button"
            class="lb-btn"
            :title="locale === 'en-US' ? 'Zoom in (+)' : '放大 (+)'"
            @click="zoomBy(0.25)"
          >+</button>
          <button
            type="button"
            class="lb-btn lb-close"
            :title="locale === 'en-US' ? 'Close (Esc)' : '关闭 (Esc)'"
            @click="emit('close')"
          >×</button>
        </div>
      </div>

      <div
        ref="stage"
        class="img-lightbox-stage"
        :class="{ 'is-zoomed': scale > 1, 'is-dragging': dragging }"
        @click.self="emit('close')"
        @dblclick.stop="toggleDoubleZoom"
        @pointerdown="onStagePointerDown"
      >
        <img
          v-if="src"
          :src="src"
          :alt="alt || ''"
          class="img-lightbox-media"
          draggable="false"
          :style="{
            transform: `translate3d(${offsetX}px, ${offsetY}px, 0) scale(${scale})`,
          }"
        />
        <div
          v-else-if="svgHtml"
          class="img-lightbox-svg"
          :style="{
            transform: `translate3d(${offsetX}px, ${offsetY}px, 0) scale(${scale})`,
          }"
          :data-reading-tone="readingTone"
        ><img :src="diagramUrl" :alt="alt || 'Mermaid'" draggable="false" /></div>
      </div>

      <div class="img-lightbox-hint" @click.stop>
        {{
          locale === 'en-US'
            ? 'Scroll to zoom · Double-click 2× · Drag when zoomed · Esc to close'
            : '滚轮缩放 · 双击放大 200% · 放大后可拖拽平移 · Esc 关闭'
        }}
      </div>
    </div>
  </Teleport>
</template>
