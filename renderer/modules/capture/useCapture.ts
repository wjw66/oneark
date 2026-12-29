import { type Ref, ref } from 'vue';
import type { LocaleCode, QuickCaptureKind, WorkbenchDoc } from '../../../contracts';
import type { ModalKind } from '../../app/navigation';

interface Options {
  locale: Readonly<Ref<LocaleCode>>;
  modalKind: Readonly<Ref<ModalKind>>;
  tr: (key: string, params?: Record<string, string | number>) => string;
  showNotice: (
    text: string,
    options?: { tone?: 'info' | 'error'; actionLabel?: string; onAction?: () => void },
  ) => void;
  closeModal: (saved?: boolean) => void;
  applyQuickCaptureDocs: (docs: WorkbenchDoc[]) => void;
  openDocById: (id: string) => Promise<void>;
  switchPrimaryView: (view: 'inbox') => void;
}

export function useCapture({
  locale,
  modalKind,
  tr,
  showNotice,
  closeModal,
  applyQuickCaptureDocs,
  openDocById,
  switchPrimaryView,
}: Options) {
  function newCaptureRequestId(): string {
    return `capreq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }
  const quickKind = ref<QuickCaptureKind>('text');
  const quickRequestId = ref<string>(newCaptureRequestId());
  const quickDraft = ref('');
  const quickUrlDraft = ref('');
  const quickTitleDraft = ref('');
  const quickFilePaths = ref<string[]>([]);
  const quickError = ref('');
  const quickSaving = ref(false);
  const quickDropHover = ref(false);

  function setQuickKind(kind: QuickCaptureKind): void {
    if (quickKind.value === kind) return;
    quickKind.value = kind;
    quickError.value = '';
    quickRequestId.value = newCaptureRequestId();
  }

  async function handlePickCaptureFiles(): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workspace.pickCaptureFiles();
    if (!res.isSuccess || !res.data || res.data.canceled) return;
    const seen = new Set(quickFilePaths.value);
    for (const p of res.data.filePaths) {
      if (p && !seen.has(p)) {
        seen.add(p);
        quickFilePaths.value.push(p);
      }
    }
    quickError.value = '';
  }

  function onQuickFileDrop(event: DragEvent): void {
    event.preventDefault();
    quickDropHover.value = false;
    const files = event.dataTransfer?.files;
    if (!files || !files.length || !window.oneark) return;
    const seen = new Set(quickFilePaths.value);
    for (let i = 0; i < files.length; i++) {
      const fp = window.oneark.utils.getPathForFile(files[i]);
      if (fp && !seen.has(fp)) {
        seen.add(fp);
        quickFilePaths.value.push(fp);
      }
    }
    quickError.value = '';
  }

  function removeQuickFilePath(targetPath: string): void {
    quickFilePaths.value = quickFilePaths.value.filter((p) => p !== targetPath);
  }

  function basenameOf(fp: string): string {
    const parts = fp.split(/[/\\]/);
    return parts[parts.length - 1] || fp;
  }

  async function submitQuickNote(): Promise<void> {
    if (!window.oneark || quickSaving.value) return;
    quickError.value = '';

    const kind = quickKind.value;
    if (kind === 'text' && !quickDraft.value.trim()) {
      quickError.value = locale.value === 'en-US' ? 'Please enter content.' : '请输入内容，不能只填空格。';
      return;
    }
    if (kind === 'link' && !quickUrlDraft.value.trim()) {
      quickError.value = locale.value === 'en-US' ? 'Please enter a URL.' : '请输入链接地址。';
      return;
    }
    if (kind === 'file' && !quickFilePaths.value.length) {
      quickError.value =
        locale.value === 'en-US'
          ? 'Please select or drop at least one file.'
          : '请先选择或拖入至少一个文件。';
      return;
    }

    quickSaving.value = true;
    try {
      const res = await window.oneark.workbench.createQuickCapture({
        requestId: quickRequestId.value,
        kind,
        text: quickDraft.value.trim(),
        url: quickUrlDraft.value.trim(),
        title: quickTitleDraft.value.trim(),
        sourceFilePaths: [...quickFilePaths.value],
      });
      if (!res.isSuccess || !res.data || !res.data.docs.length) {
        // AC10 核心：保存失败绝不清空草稿与 requestId，方便直接重试不重复
        quickError.value =
          res.errorMsg ||
          (locale.value === 'en-US'
            ? 'Failed to save Quick Note.'
            : '保存随手记失败，已保留输入内容，请检查权限后重试。');
        return;
      }

      const { docs: createdDocs, deduplicated } = res.data;
      const primary = createdDocs[0];
      quickSaving.value = false;
      quickDraft.value = '';
      quickUrlDraft.value = '';
      quickTitleDraft.value = '';
      quickFilePaths.value = [];
      quickError.value = '';
      quickRequestId.value = newCaptureRequestId();
      applyQuickCaptureDocs(createdDocs);
      if (modalKind.value === 'quick') {
        closeModal(true);
      }

      if (res.data.indexPending) {
        showNotice(
          locale.value === 'en-US' ? 'Saved. Search index pending.' : '原件已保存，待刷新搜索索引。',
        );
      } else if (deduplicated) {
        showNotice(tr('capture.dedupNotice'), {
          actionLabel: locale.value === 'en-US' ? 'Open' : '查看记录',
          onAction: () => void openDocById(primary.assetId),
        });
      } else if (kind === 'file' && createdDocs.length > 1) {
        showNotice(tr('capture.savedFiles', { n: createdDocs.length }), {
          actionLabel: locale.value === 'en-US' ? 'Open Quick Notes' : '查看随手记',
          onAction: () => switchPrimaryView('inbox'),
        });
      } else {
        showNotice(locale.value === 'en-US' ? 'Saved to Quick Notes' : '已保存到随手记', {
          actionLabel: locale.value === 'en-US' ? 'Open' : '查看记录',
          onAction: () => void openDocById(primary.assetId),
        });
      }
    } finally {
      quickSaving.value = false;
    }
  }
  return {
    newCaptureRequestId,
    quickKind,
    quickDraft,
    quickUrlDraft,
    quickTitleDraft,
    quickFilePaths,
    quickError,
    quickSaving,
    quickDropHover,
    setQuickKind,
    handlePickCaptureFiles,
    onQuickFileDrop,
    removeQuickFilePath,
    basenameOf,
    submitQuickNote,
  };
}
