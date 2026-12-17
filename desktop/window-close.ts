export interface CloseableWindowLike {
  isDestroyed(): boolean;
  isFullScreen(): boolean;
  isSimpleFullScreen(): boolean;
  setFullScreen(flag: boolean): void;
  setSimpleFullScreen(flag: boolean): void;
  hide(): void;
  once(event: 'leave-full-screen', listener: () => void): unknown;
}

export interface CloseToTrayController {
  handleClose(
    evt: { preventDefault(): void },
    win: CloseableWindowLike | null,
    opts: { isQuitting: boolean; closeToTray: boolean; platform?: NodeJS.Platform },
  ): void;
  cancelPendingHide(): void;
  isPendingHide(): boolean;
}

/**
 * macOS 上对原生全屏 NSWindow 直接调用 hide() 会隐藏窗口内容却不退出全屏 Space，
 * 导致用户停留在纯黑全屏桌面。本控制器统一处理「先退出全屏、再隐藏至托盘」与并发取消逻辑。
 */
export function createCloseToTrayController(isQuittingGetter: () => boolean): CloseToTrayController {
  let pendingHideAfterLeaveFullScreen = false;

  return {
    handleClose(evt, win, opts) {
      if (opts.isQuitting || !opts.closeToTray) return;
      evt.preventDefault();
      if (!win || win.isDestroyed()) return;

      const platform = opts.platform ?? process.platform;
      if (platform === 'darwin' && (pendingHideAfterLeaveFullScreen || win.isFullScreen())) {
        if (!pendingHideAfterLeaveFullScreen) {
          pendingHideAfterLeaveFullScreen = true;
          win.once('leave-full-screen', () => {
            const shouldHide = pendingHideAfterLeaveFullScreen;
            pendingHideAfterLeaveFullScreen = false;
            if (shouldHide && !isQuittingGetter() && !win.isDestroyed()) {
              win.hide();
            }
          });
          win.setFullScreen(false);
        }
        return;
      }

      if (platform === 'darwin' && win.isSimpleFullScreen()) {
        win.setSimpleFullScreen(false);
      }
      win.hide();
    },

    cancelPendingHide() {
      pendingHideAfterLeaveFullScreen = false;
    },

    isPendingHide() {
      return pendingHideAfterLeaveFullScreen;
    },
  };
}
