import { computed, ref, watch, type Ref } from 'vue';
import { favoriteUrl, type Favorite, type FavoriteSnapshot } from '../../../contracts/favorites';
import type { ApiResponse, LocaleCode, WorkbenchDoc, WorkspaceHealth } from '../../../contracts';

export function matchesFavoriteDoc(item: Favorite, doc: WorkbenchDoc): boolean {
  return item.kind === 'document' && (item.assetId === doc.assetId || item.relPath === doc.relPath);
}

export function useFavorites(
  workspace: Readonly<Ref<WorkspaceHealth | null>>,
  locale: Readonly<Ref<LocaleCode>>,
  notify: (message: string, opts?: { tone?: 'error' | 'info' }) => void,
  removedIds: Readonly<Ref<Set<string>>>,
) {
  const state = ref<FavoriteSnapshot | null>(null);
  const visible = computed(() => state.value && ({
    ...state.value,
    items: state.value.items.filter(item => item.kind !== 'document' || !removedIds.value.has(item.assetId)),
  }));
  const saving = ref(false);
  const checkingIds = ref<string[]>([]);
  const error = ref('');
  const canWrite = computed(() => Boolean(state.value && workspace.value && !workspace.value.readOnly));
  const isCheckingLink = (id: string) => checkingIds.value.includes(id);
  const en = () => locale.value === 'en-US';
  const workspaceId = () => workspace.value?.workspaceId;
  let request = 0;

  async function refresh(): Promise<void> {
    const bridge = window.oneark?.favorites;
    if (!bridge || !workspaceId() || saving.value) return;
    const generation = ++request;
    try {
      const result = await bridge.list();
      if (generation !== request) return;
      state.value = result.isSuccess ? result.data : null;
      error.value = result.isSuccess ? '' : result.errorMsg;
    } catch {
      if (generation !== request) return;
      state.value = null;
      error.value = en() ? 'Could not load favorites.' : '无法读取收藏夹';
    }
  }

  watch(workspaceId, () => {
    request++;
    state.value = null;
    error.value = '';
    saving.value = false;
    checkingIds.value = [];
    void refresh();
  }, { immediate: true });

  async function modify(action: (snapshot: FavoriteSnapshot, bridge: NonNullable<Window['oneark']>['favorites']) =>
    Promise<ApiResponse<FavoriteSnapshot>>): Promise<boolean> {
    const bridge = window.oneark?.favorites;
    if (!bridge || !canWrite.value || saving.value || !state.value) return false;
    const generation = ++request;
    const draft: FavoriteSnapshot = JSON.parse(JSON.stringify(state.value));
    saving.value = true;
    try {
      const result = await action(draft, bridge);
      if (generation !== request) return false;
      if (!result.isSuccess || !result.data) throw new Error(result.errorMsg);
      state.value = result.data;
      error.value = '';
      return true;
    } catch (cause) {
      if (generation !== request) return false;
      error.value = cause instanceof Error ? cause.message : en() ? 'Could not save favorites.' : '无法保存收藏';
      notify(error.value, { tone: 'error' });
      return false;
    } finally {
      if (generation === request) saving.value = false;
    }
  }

  function save(change: (draft: FavoriteSnapshot) => void): Promise<boolean> {
    return modify((draft, bridge) => {
      change(draft);
      // Form edits can insert Vue proxies after the draft was copied.
      const { items, folders, revision } = draft;
      return bridge.save(JSON.parse(JSON.stringify({ items, folders, revision })) as FavoriteSnapshot);
    });
  }

  async function checkLink(id: string): Promise<boolean> {
    const bridge = window.oneark?.favorites;
    const wsId = workspaceId();
    if (!bridge || !wsId || !canWrite.value || !state.value || isCheckingLink(id)) return false;
    checkingIds.value = [...checkingIds.value, id];
    const rev = state.value.revision;
    try {
      const result = await bridge.checkLink(id, rev);
      if (wsId !== workspaceId()) return false;
      if (!result.isSuccess || !result.data) throw new Error(result.errorMsg);
      state.value = result.data;
      error.value = '';
      return true;
    } catch (cause) {
      if (wsId !== workspaceId()) return false;
      const msg = cause instanceof Error ? cause.message : en() ? 'Could not check link.' : '无法检查网址';
      error.value = msg;
      notify(msg, { tone: 'error' });
      return false;
    } finally {
      checkingIds.value = checkingIds.value.filter((item) => item !== id);
    }
  }

  async function saveLink(raw: string, title: string, folderId: string | null): Promise<boolean> {
    let url: string;
    try { url = favoriteUrl(raw); } catch {
      notify(en() ? 'Enter a valid HTTP or HTTPS URL.' : '请输入有效的 HTTP 或 HTTPS 网址', { tone: 'error' });
      return false;
    }
    if (state.value?.items.some(item => item.kind === 'url' && item.url === url)) {
      notify(en() ? 'Already in favorites.' : '这个网址已收藏');
      return true;
    }
    return save(draft => draft.items.push({
      id: crypto.randomUUID(), kind: 'url', url, folderId, title: title.trim() || new URL(url).hostname,
      tags: [], note: '', createdAt: new Date().toISOString(),
    }));
  }

  async function toggleDocument(doc: WorkbenchDoc): Promise<void> {
    const existing = visible.value?.items.find(item => matchesFavoriteDoc(item, doc));
    if (await save(draft => {
      if (existing) {
        if (existing.archivedAt) delete draft.items.find(item => item.id === existing.id)?.archivedAt;
        else draft.items = draft.items.filter(item => item.id !== existing.id);
        return;
      }
      draft.items.unshift({
        id: crypto.randomUUID(), kind: 'document', relPath: doc.relPath, assetId: doc.assetId,
        title: doc.title.slice(0, 240), folderId: null, tags: [], note: '', createdAt: new Date().toISOString(),
      });
    })) {
      notify(existing?.archivedAt ? (en() ? 'Restored to favorites.' : '已恢复收藏') : existing ? (en() ? 'Removed from favorites.' : '已取消收藏')
        : (en() ? 'Saved to Uncategorized.' : '已收藏到「未分类」'));
    }
  }

  return { state: visible, canWrite, saving, isCheckingLink, error, refresh, save, saveLink, toggleDocument, checkLink };
}
