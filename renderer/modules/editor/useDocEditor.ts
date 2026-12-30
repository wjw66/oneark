import { dirtyDocuments } from '../trash/useTrash';
import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue';
import type {
  DocConflictPayload,
  DocEditorMode,
  FileTypeCode,
  LocaleCode,
  WorkbenchDoc,
} from '../../../contracts';

export type DocSaveStatus = 'saved' | 'unsaved' | 'saving' | 'conflict' | 'error';

export function isEditableFileType(code: FileTypeCode | undefined): boolean {
  return code === 'md' || code === 'txt' || code === 'note';
}

async function computeSha256Hex(text: string): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const bytes = new TextEncoder().encode(text);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return '';
}

interface PendingSessionSnapshot {
  assetId: string;
  content: string;
  expectedMtimeMs?: number;
  expectedHash?: string;
  sessionBaselineHash?: string;
}

export interface UseDocEditorOptions {
  activeDoc: Readonly<Ref<(WorkbenchDoc & { bodyPending?: boolean }) | null>>;
  isReadOnly: Readonly<Ref<boolean>>;
  locale: Readonly<Ref<LocaleCode>>;
  onDocUpdated: (updated: WorkbenchDoc, pastedExtraDoc?: WorkbenchDoc) => void;
  onDocCreated?: (created: WorkbenchDoc) => void;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
  autosaveDelayMs?: number;
}

export function useDocEditor(options: UseDocEditorOptions) {
  const autosaveDelay = options.autosaveDelayMs ?? 1500;

  const mode = ref<DocEditorMode>('read');
  const draftBody = ref('');
  const lastSavedBody = ref('');
  const saveStatus = ref<DocSaveStatus>('saved');
  const saveErrorMsg = ref('');
  const conflict = shallowRef<DocConflictPayload | null>(null);

  const sessionAssetId = ref<string | null>(null);
  const expectedMtimeMs = ref<number | undefined>(undefined);
  const expectedHash = ref<string>('');
  const sessionBaselineHash = ref<string>('');
  const hasRestorableBaseline = computed(
    () =>
      Boolean(
        sessionBaselineHash.value &&
          expectedHash.value &&
          sessionBaselineHash.value !== expectedHash.value,
      ),
  );

  const isEditable = computed(() => {
    const doc = options.activeDoc.value;
    if (!doc || options.isReadOnly.value) return false;
    return isEditableFileType(doc.fileTypeCode);
  });

  const isMarkdownEditable = computed(() => {
    const code = options.activeDoc.value?.fileTypeCode;
    return code === 'md' || code === 'note';
  });

  const isPlainTextEditable = computed(() => options.activeDoc.value?.fileTypeCode === 'txt');
  const isEditing = computed(() => mode.value !== 'read' && isEditable.value);
  const isDirty = computed(() => draftBody.value !== lastSavedBody.value);
  watch([sessionAssetId, isDirty, saveStatus], ([id, dirty, status], _, onCleanup) => {
    if (!id || (!dirty && status === 'saved')) return;
    dirtyDocuments.add(id);
    onCleanup(() => dirtyDocuments.delete(id));
  }, { flush: 'sync' });

  let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightSave: Promise<boolean> | null = null;
  let queuedFollowUpSave = false;
  let hydrationToken = 0;

  function clearAutosaveTimer(): void {
    if (autosaveTimer) {
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }
  }

  function buildCurrentSnapshot(): PendingSessionSnapshot | null {
    if (!sessionAssetId.value || draftBody.value === lastSavedBody.value || conflict.value) {
      return null;
    }
    return {
      assetId: sessionAssetId.value,
      content: draftBody.value,
      expectedMtimeMs: expectedMtimeMs.value,
      expectedHash: expectedHash.value || undefined,
      sessionBaselineHash: sessionBaselineHash.value || undefined,
    };
  }

  async function persistSnapshot(
    snap: PendingSessionSnapshot,
    forceOverwrite = false,
  ): Promise<boolean> {
    if (!window.oneark?.docs) return false;
    const isStillCurrent = sessionAssetId.value === snap.assetId;
    if (isStillCurrent) {
      saveStatus.value = 'saving';
      saveErrorMsg.value = '';
    }

    try {
      const res = await window.oneark.docs.save({
        assetId: snap.assetId,
        content: snap.content,
        expectedMtimeMs: forceOverwrite ? undefined : snap.expectedMtimeMs,
        expectedHash: forceOverwrite ? undefined : snap.expectedHash,
        sessionBaselineHash: snap.sessionBaselineHash,
        forceOverwrite,
      });

      if (!res.isSuccess || !res.data) {
        if (isStillCurrent) {
          saveStatus.value = 'error';
          saveErrorMsg.value = res.errorMsg || '保存失败';
          options.onNotify(saveErrorMsg.value, 'error');
        }
        return false;
      }

      const data = res.data;
      if (!data.saved && data.conflict) {
        if (sessionAssetId.value === snap.assetId) {
          conflict.value = data.conflict;
          saveStatus.value = 'conflict';
        }
        return false;
      }

      options.onDocUpdated({ ...data.doc, body: snap.content });

      if (sessionAssetId.value === snap.assetId) {
        lastSavedBody.value = snap.content;
        expectedMtimeMs.value = data.doc.mtimeMs;
        expectedHash.value = data.sha256;
        if (!sessionBaselineHash.value) {
          sessionBaselineHash.value = data.sessionBaselineHash;
        }
        conflict.value = null;
        // User may have typed additional characters while IPC save was in flight
        if (draftBody.value === snap.content) {
          saveStatus.value = 'saved';
        } else {
          saveStatus.value = 'unsaved';
          queuedFollowUpSave = true;
        }
      }
      return true;
    } catch (err) {
      if (sessionAssetId.value === snap.assetId) {
        saveStatus.value = 'error';
        saveErrorMsg.value = err instanceof Error ? err.message : '保存异常';
        options.onNotify(saveErrorMsg.value, 'error');
      }
      return false;
    }
  }

  async function saveNow(forceOverwrite = false): Promise<boolean> {
    clearAutosaveTimer();
    if (inFlightSave) {
      queuedFollowUpSave = true;
      await inFlightSave;
    }
    const snap = forceOverwrite
      ? sessionAssetId.value
        ? {
            assetId: sessionAssetId.value,
            content: draftBody.value,
            sessionBaselineHash: sessionBaselineHash.value || undefined,
          }
        : null
      : buildCurrentSnapshot();
    if (!snap) {
      if (!conflict.value && draftBody.value === lastSavedBody.value) {
        saveStatus.value = 'saved';
      }
      return true;
    }

    const run = async (): Promise<boolean> => {
      queuedFollowUpSave = false;
      const ok = await persistSnapshot(snap, forceOverwrite);
      if (ok && queuedFollowUpSave && !conflict.value) {
        const nextSnap = buildCurrentSnapshot();
        if (nextSnap) {
          return persistSnapshot(nextSnap, false);
        }
      }
      return ok;
    };

    const p = run();
    inFlightSave = p;
    try {
      return await p;
    } finally {
      if (inFlightSave === p) {
        inFlightSave = null;
      }
    }
  }

  async function flushSave(): Promise<void> {
    clearAutosaveTimer();
    if (inFlightSave) {
      await inFlightSave;
    }
    const snap = buildCurrentSnapshot();
    if (snap) {
      await persistSnapshot(snap, false);
    }
  }

  function scheduleAutosave(): void {
    clearAutosaveTimer();
    if (!isEditing.value || conflict.value || !isDirty.value) return;
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      void saveNow(false);
    }, autosaveDelay);
  }

  function updateDraft(nextContent: string): void {
    if (nextContent === draftBody.value) return;
    draftBody.value = nextContent;
    if (conflict.value) return;
    if (nextContent === lastSavedBody.value) {
      clearAutosaveTimer();
      saveStatus.value = 'saved';
      return;
    }
    saveStatus.value = 'unsaved';
    scheduleAutosave();
  }

  async function setMode(nextMode: DocEditorMode): Promise<void> {
    if (nextMode !== 'read' && !isEditable.value) return;
    const normalized: DocEditorMode =
      nextMode !== 'read' && isPlainTextEditable.value ? 'source' : nextMode;
    if (normalized === mode.value) return;
    if (normalized === 'read' && isDirty.value && !conflict.value) {
      await flushSave();
    }
    mode.value = normalized;
  }

  async function hydrateFromDoc(
    doc: (WorkbenchDoc & { bodyPending?: boolean }) | null,
    isNewAsset: boolean,
  ): Promise<void> {
    const token = ++hydrationToken;
    if (!doc) {
      sessionAssetId.value = null;
      draftBody.value = '';
      lastSavedBody.value = '';
      expectedMtimeMs.value = undefined;
      expectedHash.value = '';
      sessionBaselineHash.value = '';
      conflict.value = null;
      saveStatus.value = 'saved';
      mode.value = 'read';
      return;
    }

    if (isNewAsset) {
      conflict.value = null;
      saveErrorMsg.value = '';
      saveStatus.value = 'saved';
      if (!isEditableFileType(doc.fileTypeCode) || options.isReadOnly.value) {
        mode.value = 'read';
      } else if (doc.fileTypeCode === 'txt' && (mode.value === 'live' || mode.value === 'split')) {
        mode.value = 'source';
      }
    }

    const incomingBody = doc.body ?? '';
    sessionAssetId.value = doc.assetId;
    draftBody.value = incomingBody;
    lastSavedBody.value = incomingBody;
    expectedMtimeMs.value = doc.mtimeMs;

    if (doc.bodyPending) {
      expectedHash.value = '';
      sessionBaselineHash.value = '';
      return;
    }

    const hash = await computeSha256Hex(incomingBody);
    if (token !== hydrationToken || sessionAssetId.value !== doc.assetId) return;
    expectedHash.value = hash;
    if (isNewAsset || !sessionBaselineHash.value) {
      sessionBaselineHash.value = hash;
    }
  }

  // Watch active document identity and async body hydration
  watch(
    () => {
      const d = options.activeDoc.value;
      return d ? `${d.assetId}|${d.bodyPending ? '1' : '0'}|${d.mtimeMs}` : '';
    },
    async () => {
      const doc = options.activeDoc.value;
      const prevAssetId = sessionAssetId.value;
      const isNewAsset = (doc?.assetId ?? null) !== prevAssetId;

      if (isNewAsset && prevAssetId) {
        const prevSnap = buildCurrentSnapshot();
        clearAutosaveTimer();
        if (prevSnap) {
          void persistSnapshot(prevSnap, false);
        }
      }

      if (!doc) {
        await hydrateFromDoc(null, true);
        return;
      }

      // If same asset finishes bodyPending or reloads clean state while not dirty, hydrate silently
      if (isNewAsset || (!isDirty.value && !conflict.value && !inFlightSave)) {
        await hydrateFromDoc(doc, isNewAsset);
      }
    },
    { immediate: true },
  );

  // Conflict Resolution Action 1: Adopt external disk content
  async function acceptExternalConflictVersion(): Promise<void> {
    const c = conflict.value;
    const doc = options.activeDoc.value;
    if (!c || !doc) return;
    clearAutosaveTimer();
    draftBody.value = c.diskContent;
    lastSavedBody.value = c.diskContent;
    expectedMtimeMs.value = c.diskMtimeMs;
    expectedHash.value = c.diskHash;
    sessionBaselineHash.value = c.diskHash;
    conflict.value = null;
    saveStatus.value = 'saved';
    options.onDocUpdated({
      ...doc,
      body: c.diskContent,
      mtimeMs: c.diskMtimeMs,
      sizeBytes: new TextEncoder().encode(c.diskContent).byteLength,
    });
    options.onNotify(
      options.locale.value === 'en-US' ? 'Loaded latest external content' : '已加载外部最新内容',
    );
  }

  // Conflict Resolution Action 2: Save current draft as a sibling copy so zero work is lost
  async function saveConflictDraftAsCopy(): Promise<WorkbenchDoc | null> {
    const doc = options.activeDoc.value;
    if (!doc || !window.oneark?.docs) return null;
    const norm = doc.relPath.replaceAll('\\', '/');
    const dirRelPath = norm.includes('/') ? norm.slice(0, norm.lastIndexOf('/')) : '';
    const ext: 'md' | 'txt' = doc.fileTypeCode === 'txt' ? 'txt' : 'md';
    const copyName = `${doc.title} (本地副本)`;
    const res = await window.oneark.docs.create({
      dirRelPath,
      fileName: copyName,
      ext,
      initialBody: draftBody.value,
      autoRename: true,
    });
    if (!res.isSuccess || !res.data) {
      options.onNotify(res.errorMsg || '另存副本失败', 'error');
      return null;
    }
    const created = { ...res.data, body: draftBody.value };
    conflict.value = null;
    saveStatus.value = 'saved';
    options.onDocCreated?.(created);
    options.onNotify(
      options.locale.value === 'en-US'
        ? `Saved copy: ${created.relPath}`
        : `已另存为新副本：${created.relPath}`,
    );
    return created;
  }

  // Conflict Resolution Action 3: Back up external version to .ark/revisions/ and overwrite with draft
  async function forceOverwriteConflict(): Promise<void> {
    const ok = await saveNow(true);
    if (ok) {
      options.onNotify(
        options.locale.value === 'en-US'
          ? 'External version backed up and overwritten'
          : '已将外部版本备份至历史快照，并保存当前修改',
      );
    }
  }

  // Restore session pre-edit baseline from .ark/revisions/<sessionBaselineHash>.md
  async function restoreSessionBaseline(): Promise<void> {
    const assetId = sessionAssetId.value;
    const baseline = sessionBaselineHash.value;
    if (!assetId || !baseline || !window.oneark?.docs) return;
    clearAutosaveTimer();
    const res = await window.oneark.docs.restoreRevision({
      assetId,
      revisionHash: baseline,
    });
    if (!res.isSuccess || !res.data) {
      options.onNotify(res.errorMsg || '恢复编辑前版本失败', 'error');
      return;
    }
    const restoredDoc = res.data.doc;
    const restoredText = restoredDoc.body ?? '';
    draftBody.value = restoredText;
    lastSavedBody.value = restoredText;
    expectedMtimeMs.value = restoredDoc.mtimeMs;
    expectedHash.value = res.data.sha256;
    conflict.value = null;
    saveStatus.value = 'saved';
    options.onDocUpdated(restoredDoc);
    options.onNotify(
      options.locale.value === 'en-US'
        ? 'Restored pre-edit baseline'
        : '已恢复至本次编辑前的原始版本',
    );
  }

  // Read-mode surgical GFM checkbox toggle
  async function toggleReadModeTask(taskIndex: number, checked: boolean): Promise<boolean> {
    const doc = options.activeDoc.value;
    if (!doc || !window.oneark?.docs || options.isReadOnly.value) return false;
    const res = await window.oneark.docs.toggleTask({
      assetId: doc.assetId,
      taskIndex,
      checked,
      expectedHash: expectedHash.value || undefined,
    });
    if (!res.isSuccess || !res.data) {
      options.onNotify(res.errorMsg || '更新任务复选框失败', 'error');
      return false;
    }
    if (!res.data.saved && res.data.conflict) {
      conflict.value = res.data.conflict;
      saveStatus.value = 'conflict';
      options.onNotify('文档已被外部修改，请先加载最新内容后再勾选', 'error');
      return false;
    }
    const nextDoc = res.data.doc;
    const nextText = nextDoc.body ?? '';
    draftBody.value = nextText;
    lastSavedBody.value = nextText;
    expectedMtimeMs.value = nextDoc.mtimeMs;
    expectedHash.value = res.data.sha256;
    options.onDocUpdated(nextDoc);
    return true;
  }

  // Clipboard pasted image handler -> writes to sibling assets/ and returns relative Markdown path
  async function handlePasteImage(dataUrl: string, mimeType: string): Promise<string | null> {
    const doc = options.activeDoc.value;
    if (!doc || !window.oneark?.docs) return null;
    const res = await window.oneark.docs.pasteImage({
      docAssetId: doc.assetId,
      dataUrl,
      mimeType,
    });
    if (!res.isSuccess || !res.data) {
      options.onNotify(res.errorMsg || '粘贴图片保存失败', 'error');
      return null;
    }
    options.onDocUpdated(doc, res.data.imageDoc);
    options.onNotify(
      options.locale.value === 'en-US'
        ? `Saved image: ${res.data.markdownRelPath}`
        : `图片已存入同级目录：${res.data.markdownRelPath}`,
    );
    return res.data.markdownRelPath;
  }

  function onBeforeUnload(): void {
    const snap = buildCurrentSnapshot();
    if (snap) {
      void persistSnapshot(snap, false);
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', onBeforeUnload);
  }

  onBeforeUnmount(() => {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('beforeunload', onBeforeUnload);
    }
    const snap = buildCurrentSnapshot();
    clearAutosaveTimer();
    if (snap) {
      void persistSnapshot(snap, false);
    }
  });

  return {
    mode,
    draftBody,
    saveStatus,
    saveErrorMsg,
    conflict,
    isEditable,
    isMarkdownEditable,
    isPlainTextEditable,
    isEditing,
    isDirty,
    hasRestorableBaseline,
    setMode,
    updateDraft,
    saveNow,
    flushSave,
    acceptExternalConflictVersion,
    saveConflictDraftAsCopy,
    forceOverwriteConflict,
    restoreSessionBaseline,
    toggleReadModeTask,
    handlePasteImage,
  };
}
