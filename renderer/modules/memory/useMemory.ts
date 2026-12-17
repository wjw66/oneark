import { type Ref, ref } from 'vue';
import type { LocaleCode, PersonalMemorySnapshot, UpdateMemoryBlockInput } from '../../../contracts';

interface Options {
  loadAll: () => Promise<void>;
  showNotice: (
    text: string,
    options?: { tone?: 'info' | 'error'; actionLabel?: string; onAction?: () => void },
  ) => void;
  locale: Readonly<Ref<LocaleCode>>;
}

export function useMemory({ loadAll, showNotice, locale }: Options) {
  const personalMemory = ref<PersonalMemorySnapshot | null>(null);
  const memoryLoading = ref(false);

  async function loadPersonalMemory(): Promise<void> {
    if (!window.oneark) return;
    memoryLoading.value = true;
    try {
      const res = await window.oneark.workbench.getMemory();
      if (res.isSuccess && res.data) {
        personalMemory.value = res.data;
      }
    } finally {
      memoryLoading.value = false;
    }
  }

  async function handleSaveMemoryBlock(
    input: UpdateMemoryBlockInput,
    done: (ok: boolean, errMsg?: string) => void,
  ): Promise<void> {
    if (!window.oneark) {
      done(false, 'Desktop bridge unavailable');
      return;
    }
    const res = await window.oneark.workbench.updateMemoryBlock(input);
    if (!res.isSuccess || !res.data) {
      const msg = res.errorMsg || (locale.value === 'en-US' ? 'Save failed' : '保存失败');
      showNotice(msg, { tone: 'error' });
      done(false, msg);
      return;
    }
    personalMemory.value = res.data;
    await loadAll();
    showNotice(locale.value === 'en-US' ? 'Saved to Markdown file' : '已安全保存至原 Markdown 文件');
    done(true);
  }
  return {
    personalMemory,
    memoryLoading,
    loadPersonalMemory,
    handleSaveMemoryBlock,
  };
}
