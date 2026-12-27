import { computed, ref, watch } from 'vue';
import type { DirectoryContainer, WorkbenchDoc, LocaleCode } from '../../../contracts';
import { labelContainer, t } from '../../i18n';
export interface TreeNode {
  path: string; // '' for root virtual, or posix rel folder path like '02-areas/AI技术'
  name: string;
  depth: number;
  toneCode: string;
  isArchive: boolean;
  totalFiles: number;
  unreadFiles: number;
  children: TreeNode[];
  directFiles: WorkbenchDoc[];
}

interface FlatTreeRow {
  kind: 'folder' | 'file';
  key: string;
  depth: number;
  folder?: TreeNode;
  doc?: WorkbenchDoc;
}

export function useTree(props: {
  docs: WorkbenchDoc[];
  containers: DirectoryContainer[];
  locale: LocaleCode;
  initialFolderPath?: string;
}) {
  const tr = (key: string) => t(props.locale, key);
  const selectedFolderPath = ref<string>(props.initialFolderPath ?? '');
  const selectedDocId = ref<string | null>(null);
  const expandedFolders = ref<Set<string>>(new Set());
  const showArchived = ref(false);
  const treeCollapsed = ref(false);
  const treeSortMode = ref<'name' | 'count'>('name');

  const enCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  const zhCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

  function folderSortBucket(name: string): number {
    if (/^\d/.test(name)) return 0;
    if (/^[A-Za-z]/.test(name)) return 1;
    return 2;
  }

  function compareNameNatural(nameA: string, nameB: string): number {
    const ba = folderSortBucket(nameA);
    const bb = folderSortBucket(nameB);
    if (ba !== bb) return ba - bb;
    if (ba === 1) {
      return enCollator.compare(nameA, nameB);
    }
    return zhCollator.compare(nameA, nameB);
  }

  function compareFolderNatural(a: TreeNode, b: TreeNode): number {
    return compareNameNatural(a.name, b.name);
  }

  function compareFolders(a: TreeNode, b: TreeNode, isTopLevel: boolean): number {
    // Always keep numbered top-level skeletons (01-, 02-, 03-, 04-) in their canonical numbered order.
    if (isTopLevel && (folderSortBucket(a.name) === 0 || folderSortBucket(b.name) === 0)) {
      return compareFolderNatural(a, b);
    }
    if (treeSortMode.value === 'count') {
      if (b.totalFiles !== a.totalFiles) return b.totalFiles - a.totalFiles;
    }
    return compareFolderNatural(a, b);
  }

  watch(
    () => props.initialFolderPath,
    (next) => {
      if (next !== undefined && next !== '') {
        selectedFolderPath.value = next;
        selectedDocId.value = null;
        expandAncestors(next);
      }
    },
  );

  // Non-inbox vault files
  const vaultDocs = computed(() => props.docs.filter((d) => !d.isInbox));

  const containerByTopDir = computed(() => {
    const map = new Map<string, DirectoryContainer>();
    for (const c of props.containers) {
      if (c.relPath) map.set(c.relPath, c);
    }
    return map;
  });

  function expandAncestors(folderPath: string): void {
    if (!folderPath || folderPath === '__root__') return;
    const parts = folderPath.split('/');
    const next = new Set(expandedFolders.value);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      next.add(acc);
    }
    expandedFolders.value = next;
  }

  // Build full multi-level directory tree dynamically from containers + docs
  const rootTreeNodes = computed<TreeNode[]>(() => {
    const nodeMap = new Map<string, TreeNode>();

    const ensureFolder = (folderPath: string, toneCode = 'sage', isArchive = false): TreeNode => {
      const existing = nodeMap.get(folderPath);
      if (existing) return existing;
      const parts = folderPath.split('/');
      const depth = parts.length - 1;
      const name = parts[parts.length - 1];
      const topDir = parts[0];
      const container = containerByTopDir.value.get(topDir);
      const resolvedTone = container?.toneCode ?? toneCode;
      const resolvedArchive = container ? container.semanticRole === 'archive' : isArchive;

      const node: TreeNode = {
        path: folderPath,
        name,
        depth,
        toneCode: resolvedTone,
        isArchive: resolvedArchive,
        totalFiles: 0,
        unreadFiles: 0,
        children: [],
        directFiles: [],
      };
      nodeMap.set(folderPath, node);

      if (depth > 0) {
        const parentPath = parts.slice(0, -1).join('/');
        const parent = ensureFolder(parentPath, resolvedTone, resolvedArchive);
        parent.children.push(node);
      }
      return node;
    };

    // Seed all discovered top-level containers (even empty ones!)
    for (const c of props.containers) {
      if (c.containerCode.startsWith('dir:') && c.relPath) {
        ensureFolder(c.relPath, c.toneCode, c.semanticRole === 'archive');
      }
    }

    const rootDirectFiles: WorkbenchDoc[] = [];

    for (const doc of vaultDocs.value) {
      const norm = doc.relPath.replaceAll('\\', '/').replace(/^\/+/, '');
      const slashIdx = norm.lastIndexOf('/');
      if (slashIdx < 0) {
        rootDirectFiles.push(doc);
        continue;
      }
      const dirPath = norm.slice(0, slashIdx);
      const leafFolder = ensureFolder(dirPath, 'sage', doc.semanticRole === 'archive');
      leafFolder.directFiles.push(doc);
    }

    const compareTreeFiles = (a: WorkbenchDoc, b: WorkbenchDoc): number =>
      compareNameNatural(a.title, b.title) || compareNameNatural(a.relPath, b.relPath);

    // Sort children & files recursively and aggregate counts
    const finalize = (node: TreeNode): void => {
      node.directFiles.sort(compareTreeFiles);
      let total = node.directFiles.length;
      let unread = node.directFiles.filter((d) => d.readStatus === 'unread').length;
      for (const child of node.children) {
        finalize(child);
        total += child.totalFiles;
        unread += child.unreadFiles;
      }
      node.totalFiles = total;
      node.unreadFiles = unread;
      node.children.sort((a, b) => compareFolders(a, b, false));
    };

    const roots = [...nodeMap.values()].filter((n) => n.depth === 0);
    for (const r of roots) finalize(r);
    roots.sort((a, b) => compareFolders(a, b, true));

    if (rootDirectFiles.length > 0) {
      rootDirectFiles.sort(compareTreeFiles);
      roots.push({
        path: '__root__',
        name: tr('role.root'),
        depth: 0,
        toneCode: 'stone',
        isArchive: false,
        totalFiles: rootDirectFiles.length,
        unreadFiles: rootDirectFiles.filter((d) => d.readStatus === 'unread').length,
        children: [],
        directFiles: rootDirectFiles,
      });
    }

    return roots;
  });

  const visibleRootNodes = computed(() =>
    showArchived.value ? rootTreeNodes.value : rootTreeNodes.value.filter((n) => !n.isArchive),
  );

  const allFolderPaths = computed<string[]>(() => {
    const out: string[] = [];
    const walk = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        out.push(n.path);
        walk(n.children);
      }
    };
    walk(visibleRootNodes.value);
    return out;
  });

  const flatTreeRows = computed<FlatTreeRow[]>(() => {
    const rows: FlatTreeRow[] = [];
    const walk = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        rows.push({ kind: 'folder', key: `dir:${node.path}`, depth: node.depth, folder: node });
        if (expandedFolders.value.has(node.path)) {
          walk(node.children);
          for (const doc of node.directFiles) {
            rows.push({
              kind: 'file',
              key: `file:${doc.assetId}`,
              depth: node.depth + 1,
              doc,
            });
          }
        }
      }
    };
    walk(visibleRootNodes.value);
    return rows;
  });

  const totalVisibleFilesCount = computed(() =>
    visibleRootNodes.value.reduce((acc, n) => acc + n.totalFiles, 0),
  );

  function findTreeNode(folderPath: string): TreeNode | null {
    if (!folderPath) return null;
    const walk = (nodes: TreeNode[]): TreeNode | null => {
      for (const n of nodes) {
        if (n.path === folderPath) return n;
        const found = walk(n.children);
        if (found) return found;
      }
      return null;
    };
    return walk(rootTreeNodes.value);
  }

  const activeFolderNode = computed(() => findTreeNode(selectedFolderPath.value));

  const breadcrumbs = computed<Array<{ label: string; path: string }>>(() => {
    const list: Array<{ label: string; path: string }> = [{ label: tr('files.all'), path: '' }];
    if (!selectedFolderPath.value) return list;
    if (selectedFolderPath.value === '__root__') {
      list.push({ label: tr('role.root'), path: '__root__' });
      return list;
    }
    const parts = selectedFolderPath.value.split('/');
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      const container = acc === part ? containerByTopDir.value.get(part) : undefined;
      const label = container ? labelContainer(props.locale, container) : part;
      list.push({ label, path: acc });
    }
    return list;
  });

  return {
    selectedFolderPath,
    selectedDocId,
    expandedFolders,
    showArchived,
    treeCollapsed,
    treeSortMode,
    vaultDocs,
    expandAncestors,
    visibleRootNodes,
    allFolderPaths,
    flatTreeRows,
    totalVisibleFilesCount,
    activeFolderNode,
    breadcrumbs,
  };
}
