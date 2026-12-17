import { type Ref } from 'vue';
import type { WorkspaceHealth, LocaleCode, WorkbenchSnapshot } from '../../../contracts';

interface Options {
  locale: Readonly<Ref<LocaleCode>>;
  tr: (key: string, params?: Record<string, string | number>) => string;
  showNotice: (
    text: string,
    options?: { tone?: 'info' | 'error'; actionLabel?: string; onAction?: () => void },
  ) => void;
  loadAll: () => Promise<void>;
  briefSourceDirs: Readonly<Ref<string[]>>;
  workspace: Readonly<Ref<WorkspaceHealth | null>>;
  recommendedBriefDirs: Readonly<Ref<WorkbenchSnapshot['recommendedBriefDirs']>>;
}

export function useBriefs({
  locale,
  tr,
  showNotice,
  loadAll,
  briefSourceDirs,
  workspace,
  recommendedBriefDirs,
}: Options) {
  async function handleChooseBriefDir(): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workspace.chooseBriefDir();
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to add brief source directory', { tone: 'error' });
      return;
    }
    if (!res.data?.canceled) {
      await loadAll();
      showNotice(locale.value === 'en-US' ? 'Brief source folder added' : '已添加晨报来源目录');
    }
  }

  async function handleAddBriefDir(relPath: string): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workspace.addBriefDir(relPath);
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to add brief source directory', { tone: 'error' });
      return;
    }
    await loadAll();
    showNotice(locale.value === 'en-US' ? 'Brief source folder added' : '已设为晨报来源目录');
  }

  async function handleRemoveBriefDir(relDir: string): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workspace.removeBriefDir(relDir);
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to remove brief source directory', { tone: 'error' });
      return;
    }
    await loadAll();
  }

  async function handleOpenBriefExternal(briefId: string): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workbench.openBriefExternal(briefId);
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to open brief externally', { tone: 'error' });
    }
  }

  async function handleCopyBriefAgentGuide(): Promise<void> {
    const vaultRoot = workspace.value?.vaultPath || '<your-vault>';
    const preferredDirs =
      briefSourceDirs.value.length > 0
        ? briefSourceDirs.value
        : recommendedBriefDirs.value.slice(0, 2).map((d) => d.relPath);
    const targetLines = preferredDirs.length
      ? preferredDirs.map((d) => `- ${vaultRoot}/${d}/YYYY-MM-DD-晨报.html`).join('\n')
      : `- ${vaultRoot}/<对应领域目录>/每日资讯/YYYY-MM-DD-晨报.html`;
    const guide = [
      '# OneArk 每日晨报投递规范（按领域沉淀资产）',
      '',
      '请将生成的 HTML 晨报写入对应领域的资讯目录（不要另建孤立的顶层 00-briefs 目录）：',
      targetLines,
      '',
      '建议在 HTML `<head>` 中加入元信息（确保零误认且自动归属领域）：',
      '<meta name="oneark:type" content="morning-brief">',
      '<meta name="oneark:date" content="YYYY-MM-DD">',
      '<meta name="oneark:domain" content="领域名称">',
    ].join('\n');
    try {
      await navigator.clipboard.writeText(guide);
      showNotice(tr('brief.agentGuideCopied'));
    } catch {
      showNotice(locale.value === 'en-US' ? 'Copy failed' : '复制失败', { tone: 'error' });
    }
  }
  return {
    handleChooseBriefDir,
    handleAddBriefDir,
    handleRemoveBriefDir,
    handleOpenBriefExternal,
    handleCopyBriefAgentGuide,
  };
}
