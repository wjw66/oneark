import { dialog, shell, type BrowserWindow } from 'electron';
import { getActiveUiDir, listUiSnapshots } from './ui-manager';
import type { UiReadyPayload } from './types';

export interface EscapeHatchActions {
  getUiDir: () => string;
  getSnapshotsDir: () => string;
  onRollbackLatest: () => void;
  onResetFactory: () => void;
  onReload: () => void;
}

export class UiEscapeHatch {
  private readonly timeoutMs: number;
  private timer: NodeJS.Timeout | null = null;
  private ready = false;
  private handlingEscape = false;
  private lastReadyMeta: UiReadyPayload | null = null;

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly actions: EscapeHatchActions,
    timeoutMs = 5000,
  ) {
    this.timeoutMs = timeoutMs;
  }

  armProbe(): void {
    this.clearTimer();
    this.ready = false;
    this.timer = setTimeout(() => {
      if (!this.ready) {
        void this.triggerEscape(
          `工作台界面加载超过 ${this.timeoutMs / 1000} 秒未完成握手（可能存在脚本报错或白屏）`,
        );
      }
    }, this.timeoutMs);
  }

  markReady(payload: UiReadyPayload): void {
    this.ready = true;
    this.lastReadyMeta = payload;
    this.clearTimer();
  }

  getStatus(): { ready: boolean; lastReadyMeta: UiReadyPayload | null } {
    return { ready: this.ready, lastReadyMeta: this.lastReadyMeta };
  }

  dispose(): void {
    this.clearTimer();
  }

  async triggerEscape(reason: string): Promise<void> {
    if (this.handlingEscape) return;
    this.handlingEscape = true;
    this.clearTimer();

    try {
      const win = this.getWindow();
      const snapshots = listUiSnapshots(this.actions.getSnapshotsDir());
      const hasSnapshot = snapshots.length > 0;
      const buttons = hasSnapshot
        ? [
            '恢复上一版 UI 快照（推荐）',
            '恢复出厂默认界面',
            '在访达中打开活动 UI 目录',
            '重试加载',
          ]
        : ['恢复出厂默认界面', '在访达中打开活动 UI 目录', '重试加载'];

      const detailLines = [
        `触发原因：${reason}`,
        `活动槽位：${getActiveUiDir(this.actions.getUiDir())}`,
        '',
        '你的知识库文件与 .ark/data.db 均未受影响。你可以一键恢复上一版快照或出厂默认界面。',
      ];

      const options = {
        type: 'warning' as const,
        title: 'OneArk 界面异常逃生舱',
        message: '检测到工作台界面未能正常启动',
        detail: detailLines.join('\n'),
        buttons,
        defaultId: 0,
        cancelId: buttons.length - 1,
      };

      const result =
        win && !win.isDestroyed()
          ? await dialog.showMessageBox(win, options)
          : await dialog.showMessageBox(options);

      const chosen = buttons[result.response];
      if (chosen === '恢复上一版 UI 快照（推荐）') {
        this.actions.onRollbackLatest();
      } else if (chosen === '恢复出厂默认界面') {
        this.actions.onResetFactory();
      } else if (chosen === '在访达中打开活动 UI 目录') {
        await shell.openPath(getActiveUiDir(this.actions.getUiDir()));
      } else if (chosen === '重试加载') {
        this.actions.onReload();
      }
    } finally {
      this.handlingEscape = false;
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
