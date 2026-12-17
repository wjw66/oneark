import { computed, shallowRef, watch, type ComputedRef } from 'vue';
import type { WorkbenchDoc } from '../../../contracts';

// Keep only the open text, and discard a late result after navigation.
export function useDocument(source: ComputedRef<WorkbenchDoc | null>, onError: (s: string) => void) {
  const body = shallowRef('');
  const bodyPending = shallowRef(false);
  watch(
    () => {
      const doc = source.value;
      return doc ? JSON.stringify([doc.assetId, doc.mtimeMs, doc.relPath]) : '';
    },
    async (_, __, cancel) => {
      const doc = source.value;
      bodyPending.value = false;
      body.value = doc?.body ?? '';
      if (!doc || body.value || ['image', 'pdf', 'html'].includes(doc.fileTypeCode) || !window.oneark) return;
      let stale = false;
      cancel(() => {
        stale = true;
      });
      bodyPending.value = true;
      try {
        const res = await window.oneark.workbench.body(doc.assetId);
        if (stale) return;
        if (res.isSuccess) body.value = res.data ?? '';
        else onError(res.errorMsg || '读取文档失败');
      } catch {
        if (!stale) onError('读取文档失败');
      } finally {
        if (!stale) bodyPending.value = false;
      }
    },
    { immediate: true, flush: 'sync' },
  );
  return computed(() => (source.value ? { ...source.value, body: body.value, bodyPending: bodyPending.value } : null));
}
