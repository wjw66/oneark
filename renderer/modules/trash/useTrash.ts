import { inject, type InjectionKey, type ComputedRef } from 'vue';
import type { RemovedDocument, WorkbenchDoc } from '../../../contracts';

export const trashKey: InjectionKey<{
  rows: ComputedRef<RemovedDocument[]>;
  menu: (event: MouseEvent, doc: WorkbenchDoc) => void;
  restore: (id: string) => void;
}> = Symbol('documentTrash');

export function useTrash() {
  return inject(trashKey)!;
}

// 编辑器尚未接入的阅读页不持有草稿。
export const dirtyDocuments = new Set<string>();
