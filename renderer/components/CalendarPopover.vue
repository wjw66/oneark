<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { LocaleCode } from '../../contracts';

const props = defineProps<{
  modelValue: string; // YYYY-MM-DD or ''
  locale: LocaleCode;
  todayStr: string; // YYYY-MM-DD
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string];
  close: [];
}>();

function parseDateParts(iso: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (m) {
    return { year: Number(m[1]), month: Number(m[2]) - 1, day: Number(m[3]) };
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate() };
}

function formatYmd(year: number, month: number, day: number): string {
  const d = new Date(year, month, day);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function addDays(baseIso: string, delta: number): string {
  const p = parseDateParts(baseIso);
  return formatYmd(p.year, p.month, p.day + delta);
}

const initial = parseDateParts(props.modelValue || props.todayStr);
const viewYear = ref(initial.year);
const viewMonth = ref(initial.month);

watch(
  () => props.modelValue,
  (val) => {
    if (val) {
      const p = parseDateParts(val);
      viewYear.value = p.year;
      viewMonth.value = p.month;
    }
  },
);

const weekdays = computed(() =>
  props.locale === 'en-US'
    ? ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']
    : ['一', '二', '三', '四', '五', '六', '日'],
);

const monthLabel = computed(() => {
  if (props.locale === 'en-US') {
    return new Date(viewYear.value, viewMonth.value, 1).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
    });
  }
  return `${viewYear.value} 年 ${viewMonth.value + 1} 月`;
});

interface CalendarCell {
  iso: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  isSelected: boolean;
}

const cells = computed<CalendarCell[]>(() => {
  const firstOfMonth = new Date(viewYear.value, viewMonth.value, 1);
  // Monday = 0 ... Sunday = 6
  const startOffset = (firstOfMonth.getDay() + 6) % 7;
  const startDate = new Date(viewYear.value, viewMonth.value, 1 - startOffset);
  const out: CalendarCell[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i);
    const iso = formatYmd(d.getFullYear(), d.getMonth(), d.getDate());
    out.push({
      iso,
      day: d.getDate(),
      inMonth: d.getMonth() === viewMonth.value,
      isToday: iso === props.todayStr,
      isSelected: iso === props.modelValue,
    });
  }
  return out;
});

function prevMonth(): void {
  if (viewMonth.value === 0) {
    viewYear.value -= 1;
    viewMonth.value = 11;
  } else {
    viewMonth.value -= 1;
  }
}

function nextMonth(): void {
  if (viewMonth.value === 11) {
    viewYear.value += 1;
    viewMonth.value = 0;
  } else {
    viewMonth.value += 1;
  }
}

function pick(iso: string): void {
  emit('update:modelValue', iso);
  emit('close');
}
</script>

<template>
  <div class="cal-pop" role="dialog" @click.stop>
    <div class="cal-presets">
      <button type="button" class="cal-preset" @click="pick(todayStr)">
        {{ locale === 'en-US' ? 'Today' : '今天' }}
      </button>
      <button type="button" class="cal-preset" @click="pick(addDays(todayStr, 1))">
        {{ locale === 'en-US' ? 'Tomorrow' : '明天' }}
      </button>
      <button type="button" class="cal-preset" @click="pick(addDays(todayStr, 7))">
        {{ locale === 'en-US' ? 'Next Week' : '下周' }}
      </button>
      <button v-if="modelValue" type="button" class="cal-preset clear" @click="pick('')">
        {{ locale === 'en-US' ? 'Clear' : '清除' }}
      </button>
    </div>

    <div class="cal-nav">
      <button type="button" class="cal-arrow" aria-label="Previous month" @click="prevMonth">‹</button>
      <b>{{ monthLabel }}</b>
      <button type="button" class="cal-arrow" aria-label="Next month" @click="nextMonth">›</button>
    </div>

    <div class="cal-weekdays">
      <span v-for="wd in weekdays" :key="wd">{{ wd }}</span>
    </div>

    <div class="cal-grid">
      <button
        v-for="c in cells"
        :key="c.iso"
        type="button"
        class="cal-day"
        :class="{
          muted: !c.inMonth,
          today: c.isToday,
          selected: c.isSelected,
        }"
        @click="pick(c.iso)"
      >
        {{ c.day }}
      </button>
    </div>
  </div>
</template>
