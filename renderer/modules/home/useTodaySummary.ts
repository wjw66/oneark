import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import type {
  AppStatePayload,
  LocaleCode,
  WorkbenchBrief,
  WorkbenchSnapshot,
  WorkbenchTodo,
} from '../../../contracts';
import type { PageEntry } from '../../app/navigation';
import { formatTimeGreeting } from '../../i18n';
import { getDailyQuote } from '../../quotes';

export function useTodaySummary(options: {
  locale: ComputedRef<LocaleCode>;
  isDemo: ComputedRef<boolean>;
  sampleDay: ComputedRef<string>;
  appState: Ref<AppStatePayload | null>;
  snapshot: Ref<WorkbenchSnapshot | null>;
  todos: ComputedRef<WorkbenchTodo[]>;
  currentPage: ComputedRef<PageEntry | null>;
  previewReloadTick: Ref<number>;
  tr: (key: string, params?: Record<string, string | number>) => string;
}) {
  const { locale, isDemo, sampleDay, appState, snapshot, todos, currentPage, previewReloadTick, tr } =
    options;

  const quoteOffset = ref(0);
  const greetingClock = ref(new Date());
  let greetingTimer: ReturnType<typeof setInterval> | null = null;

  function startGreetingTimer(): void {
    greetingTimer = setInterval(() => {
      greetingClock.value = new Date();
    }, 60_000);
  }

  function stopGreetingTimer(): void {
    if (greetingTimer) clearInterval(greetingTimer);
  }

  const effectiveDisplayName = computed(() => {
    const vaultName = !isDemo.value ? (snapshot.value?.displayName ?? '').trim() : '';
    if (vaultName) return vaultName;
    return (appState.value?.config.displayName ?? '').trim();
  });

  const displayNameDraft = ref('');
  watch(
    effectiveDisplayName,
    (val) => {
      displayNameDraft.value = val;
    },
    { immediate: true },
  );

  const greetingText = computed(() =>
    formatTimeGreeting(locale.value, effectiveDisplayName.value, greetingClock.value),
  );
  const profilePrimaryLabel = computed(
    () => effectiveDisplayName.value || (isDemo.value ? tr('profile.demo') : tr('profile.real')),
  );
  const profileSecondaryLabel = computed(() =>
    effectiveDisplayName.value
      ? isDemo.value
        ? tr('profile.demo')
        : tr('profile.real')
      : tr('profile.unnamedHint'),
  );
  const profileAvatarChar = computed(() => {
    const name = effectiveDisplayName.value;
    if (!name) return '';
    return Array.from(name)[0] ?? '';
  });

  const briefs = computed(() => snapshot.value?.briefs ?? []);
  const briefSourceDirs = computed(() => snapshot.value?.briefSourceDirs ?? []);
  const recommendedBriefDirs = computed(() => snapshot.value?.recommendedBriefDirs ?? []);

  const todayBriefs = computed<WorkbenchBrief[]>(() => briefs.value.filter((b) => b.isToday));
  const todayBrief = computed<WorkbenchBrief | null>(() => todayBriefs.value[0] ?? null);
  const latestPastBrief = computed<WorkbenchBrief | null>(() => briefs.value.find((b) => !b.isToday) ?? null);
  const currentBrief = computed<WorkbenchBrief | null>(() => {
    if (currentPage.value?.kind !== 'brief') return null;
    return briefs.value.find((b) => b.briefId === currentPage.value?.briefId) ?? todayBrief.value;
  });
  const briefPreviewUrl = computed(() => {
    if (!currentBrief.value) return '';
    return `oneark-preview://brief/${encodeURIComponent(currentBrief.value.briefId)}?m=${currentBrief.value.mtimeMs ?? 0}&r=${previewReloadTick.value}&inset=100`;
  });

  const shortTodayDate = computed(() => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(now.getMonth() + 1)}.${pad(now.getDate())}`;
  });

  const dailyQuote = computed(() => getDailyQuote(locale.value, quoteOffset.value));

  const headerDateLabel = computed(() => {
    if (isDemo.value) {
      return locale.value === 'en-US' ? 'Dec 13 · Sunday' : '12 月 13 日　星期日';
    }
    const now = new Date();
    if (locale.value === 'en-US') {
      return now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', weekday: 'long' });
    }
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    return `${now.getMonth() + 1} 月 ${now.getDate()} 日　${weekdays[now.getDay()]}`;
  });

  const activeTodoCount = computed(() => todos.value.filter((todo) => todo.status === 'active').length);

  const todayTodos = computed(() => {
    const list = todos.value.filter(
      (todo) =>
        todo.status === 'active' ||
        (todo.status === 'done' && (!todo.dueDate || todo.dueDate <= sampleDay.value)),
    );
    return [...list].sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      const dueRank = (todo: WorkbenchTodo) => {
        if (todo.dueDate && todo.dueDate < sampleDay.value) return 0;
        if (todo.dueDate && todo.dueDate === sampleDay.value) return 1;
        if (!todo.dueDate) return 2;
        return 3;
      };
      const rDiff = dueRank(a) - dueRank(b);
      if (rDiff !== 0) return rDiff;
      if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) {
        return a.dueDate.localeCompare(b.dueDate);
      }
      return 0;
    });
  });

  const todayDoneCount = computed(() => todayTodos.value.filter((todo) => todo.done).length);
  const todayLeftCount = computed(() => todayTodos.value.length - todayDoneCount.value);
  const progressScale = computed(() =>
    todayTodos.value.length ? todayDoneCount.value / todayTodos.value.length : 0,
  );

  return {
    quoteOffset,
    startGreetingTimer,
    stopGreetingTimer,
    effectiveDisplayName,
    displayNameDraft,
    greetingText,
    profilePrimaryLabel,
    profileSecondaryLabel,
    profileAvatarChar,
    briefs,
    briefSourceDirs,
    recommendedBriefDirs,
    todayBriefs,
    todayBrief,
    latestPastBrief,
    currentBrief,
    briefPreviewUrl,
    shortTodayDate,
    dailyQuote,
    headerDateLabel,
    activeTodoCount,
    todayTodos,
    todayDoneCount,
    todayLeftCount,
    progressScale,
  };
}
