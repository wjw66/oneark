import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, Tray, app, dialog, globalShortcut, shell } from 'electron';
import { isPathInside } from '../core/vault/path';
import { createAppWindowIcon } from './app-icon';
import { getDemoVaultDir, getOneArkHomeDir, loadConfig, parseVaultArg, updateConfig } from './config';
import { UiEscapeHatch } from './escape-hatch';
import { registerIpcHandlers } from './ipc';
import { buildApplicationMenu, buildTrayMenu, createTrayIcon, type ShellMenuCallbacks } from './menu-tray';
import { createCloseToTrayController } from './window-close';
import { registerPreviewProtocol, registerPreviewScheme } from './preview-protocol';
import { attachHostWebviewGuards, forwardUrlToHostTab } from './webview-security';
import { ReminderScheduler } from './reminders/scheduler';
import { StorageError } from './storage/data-db';
import { WorkspaceStore } from './storage/workspace-store';
import type {
  AppConfig,
  PreferencesPatch,
  ReminderFiredPayload,
  VaultChangeEvent,
  WorkspaceHealth,
} from './types';
import { VaultWatcher } from './vault/watcher';
import {
  createUiSnapshot,
  ensureActiveUiBootstrapped,
  getActiveUiDir,
  resetUiToFactory,
  resolveActiveUiEntry,
  rollbackUiSnapshot,
} from './ui-manager';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let uiIsReady = false;
let closeDialogPending = false;
let trayBalloonShown = false;
let initialVaultBootPromise: Promise<void> | null = null;
const closeToTrayController = createCloseToTrayController(() => isQuitting);
let escapeHatch: UiEscapeHatch | null = null;
let config: AppConfig = loadConfig();
let activeBuildId = 'unknown';
let workspaceError: { code: string; message: string } | null = null;
const store = new WorkspaceStore();
const vaultWatcher = new VaultWatcher({
  debounceMs: 450,
  onTrigger: async (paths) => {
    const { changed, event } = await store.syncInBackground(paths);
    if (changed && event) {
      broadcastWorkspaceChanged(event);
    }
  },
  onError: (err) => {
    console.warn('[OneArk] Vault watcher warning:', err);
    if (vaultWatcher.isPolling()) {
      workspaceError = { code: 'WATCH_POLLING', message: '系统文件监听不可用，已切换定时检查。' };
      const health = store.getHealth();
      if (health) broadcastWorkspaceUpdate(health);
    }
  },
});

const reminderScheduler = new ReminderScheduler({
  store,
  intervalMs: 5000,
  getLocale: () => config.locale,
  onFocusTodo: (taskId) => {
    showAndFocusWindow(false);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('ui:focus-todo', taskId);
    }
  },
  onFocusReading: (workspaceId) => {
    if (!store.isOpen() || store.getDataDb().getWorkspaceId() !== workspaceId) return;
    showAndFocusWindow(false);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ui:focus-reading', workspaceId);
  },
  onReminderFired: (payload: ReminderFiredPayload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('reminder:fired', payload);
    }
  },
});

registerPreviewScheme();

function getFactoryUiDir(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'default-ui');
  }
  // Compiled file lives in dist/desktop/main.js -> ../renderer
  return path.resolve(__dirname, '..', 'renderer');
}

function getHotkeyDisplay(hotkey: string): string {
  return hotkey
    .replace('CommandOrControl', process.platform === 'darwin' ? '⌘' : 'Ctrl')
    .replace('Shift', '⇧')
    .replace(/\+/g, '');
}

function broadcastWorkspaceUpdate(health: WorkspaceHealth | null): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('workspace:updated', health);
  }
}

function broadcastWorkspaceChanged(event: VaultChangeEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('workspace:changed', event);
  }
}

function syncVaultWatcherForCurrentStore(): void {
  const health = store.getHealth();
  if (health && health.mode === 'real' && health.vaultPath) {
    vaultWatcher.start(health.vaultPath);
  } else {
    vaultWatcher.stop();
  }
}

async function openWorkspaceAt(dirPath: string): Promise<WorkspaceHealth> {
  const demoDir = path.resolve(getDemoVaultDir());
  const mode = path.resolve(dirPath) === demoDir ? 'demo' : 'real';
  const health = await store.openInBackground(dirPath, {
    mode,
    beforeActivate: (next) => {
      config = updateConfig({ activeVaultPath: mode === 'demo' ? '' : next.vaultPath });
    },
  });
  workspaceError = null;
  syncVaultWatcherForCurrentStore();
  broadcastWorkspaceUpdate(health);
  return health;
}

function openDemoWorkspace(): Promise<WorkspaceHealth> {
  return openWorkspaceAt(getDemoVaultDir());
}

async function tryOpenConfiguredVault(): Promise<void> {
  vaultWatcher.stop();
  if (!config.activeVaultPath) {
    try {
      store.open(getDemoVaultDir(), { mode: 'demo' });
      workspaceError = null;
    } catch (err) {
      const code = err instanceof StorageError ? err.code : 'DEMO_OPEN_FAILED';
      const message = err instanceof Error ? err.message : String(err);
      workspaceError = { code, message };
    }
    return;
  }

  try {
    const health = await store.openInBackground(config.activeVaultPath, { mode: 'real' });
    workspaceError = null;
    if (health.vaultPath !== config.activeVaultPath) {
      config = updateConfig({ activeVaultPath: health.vaultPath });
    }
    syncVaultWatcherForCurrentStore();
  } catch (err) {
    const code = err instanceof StorageError ? err.code : 'WORKSPACE_OPEN_FAILED';
    const message = err instanceof Error ? err.message : String(err);
    workspaceError = { code, message };
    console.warn(`[OneArk] Failed to open configured vault (${code}): ${message}`);
  }
}

function showAndFocusWindow(focusSearch = false): void {
  closeToTrayController.cancelPendingHide();
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
  }
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
  if (focusSearch) {
    mainWindow.webContents.send('ui:focus-search');
  }
}

function refreshShellMenus(): void {
  const callbacks: ShellMenuCallbacks = {
    getHotkeyLabel: () => getHotkeyDisplay(config.globalHotkey),
    onShowWindow: () => showAndFocusWindow(false),
    onFocusSearch: () => showAndFocusWindow(true),
    onReloadUi: () => loadActiveUiIntoWindow(),
    onCreateUiSnapshot: () => {
      try {
        const snap = createUiSnapshot(config.uiDir, config.uiSnapshotsDir, 'menu-manual');
        void dialog.showMessageBox({
          type: 'info',
          title: 'OneArk UI 快照已保存',
          message: `已保存当前活动界面快照（${snap.snapshotId}）`,
          detail: `备份文件数：${snap.fileCount}，随时可从「安全与恢复」一键还原。`,
        });
      } catch (err) {
        void dialog.showErrorBox('UI 快照失败', String(err));
      }
    },
    onRollbackLatestUi: () => performRollbackAndReload(),
    onResetFactory: () => performFactoryResetAndReload(),
    onOpenUiDir: () => {
      void shell.openPath(getActiveUiDir(config.uiDir));
    },
    onChooseVault: () => {
      void chooseAndOpenWorkspace();
    },
    onQuit: () => {
      isQuitting = true;
      app.quit();
    },
  };

  buildApplicationMenu(callbacks);
  if (tray && !tray.isDestroyed()) {
    buildTrayMenu(tray, callbacks);
  }
}

function loadActiveUiIntoWindow(skipBootstrap = false): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  uiIsReady = false;
  const devUrl = process.env.ONEARK_DEV_SERVER_URL?.trim();
  if (devUrl && !app.isPackaged) {
    activeBuildId = 'vite-dev';
    escapeHatch?.armProbe();
    void mainWindow.loadURL(devUrl);
    return;
  }

  try {
    if (!skipBootstrap) {
      ensureActiveUiBootstrapped(getFactoryUiDir(), config.uiDir, {
        appVersion: app.getVersion(),
        snapshotsDir: config.uiSnapshotsDir,
      });
    }
    const resolved = resolveActiveUiEntry(config.uiDir);
    activeBuildId = resolved.buildId;
    escapeHatch?.armProbe();
    void mainWindow.loadFile(resolved.entryPath);
  } catch (err) {
    void escapeHatch?.triggerEscape(err instanceof Error ? err.message : String(err));
  }
}

function performRollbackAndReload(snapshotId?: string): void {
  try {
    rollbackUiSnapshot(config.uiDir, config.uiSnapshotsDir, snapshotId);
    loadActiveUiIntoWindow();
  } catch (err) {
    void dialog.showErrorBox('恢复 UI 快照失败', err instanceof Error ? err.message : String(err));
  }
}

function performFactoryResetAndReload(): void {
  try {
    resetUiToFactory(getFactoryUiDir(), config.uiDir, config.uiSnapshotsDir, app.getVersion());
    loadActiveUiIntoWindow();
  } catch (err) {
    void dialog.showErrorBox('恢复出厂界面失败', err instanceof Error ? err.message : String(err));
  }
}

async function chooseAndOpenWorkspace(): Promise<{
  cancelled: boolean;
  health?: WorkspaceHealth;
  error?: { code: string; message: string };
}> {
  const options = {
    title: '选择 OneArk 正式知识库文件夹',
    properties: ['openDirectory' as const, 'createDirectory' as const],
    defaultPath:
      config.activeVaultPath && fs.existsSync(config.activeVaultPath) ? config.activeVaultPath : undefined,
  };

  const res =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);

  if (res.canceled || res.filePaths.length === 0) {
    return { cancelled: true };
  }

  try {
    const health = await openWorkspaceAt(res.filePaths[0]);
    return { cancelled: false, health };
  } catch (err) {
    const code = err instanceof StorageError ? err.code : 'WORKSPACE_OPEN_FAILED';
    const message = err instanceof Error ? err.message : String(err);
    workspaceError = { code, message };
    return { cancelled: false, error: { code, message } };
  }
}

function registerGlobalHotkey(): void {
  globalShortcut.unregisterAll();
  const okReg = globalShortcut.register(config.globalHotkey, () => {
    showAndFocusWindow(true);
  });
  if (!okReg) {
    console.warn(`[OneArk] Failed to register global hotkey: ${config.globalHotkey}`);
  }
}

function hideMainWindowToTray(evt?: { preventDefault(): void }): void {
  closeToTrayController.handleClose(evt ?? { preventDefault() {} }, mainWindow, {
    isQuitting,
    closeToTray: true,
  });
  if (process.platform === 'win32' && !trayBalloonShown && tray && !tray.isDestroyed()) {
    trayBalloonShown = true;
    try {
      const hotkeyLabel = getHotkeyDisplay(config.globalHotkey);
      tray.displayBalloon({
        iconType: 'info',
        title: config.locale === 'en-US' ? 'OneArk minimized to system tray' : 'OneArk 已最小化到系统托盘',
        content:
          config.locale === 'en-US'
            ? `Click the tray icon or press ${hotkeyLabel} to reopen anytime.`
            : `点击右下角托盘图标或按 ${hotkeyLabel} 可随时重新打开窗口。`,
      });
    } catch {
      // Ignore balloon errors on restricted shells.
    }
  }
}

function resolveWindowClose(action: 'tray' | 'quit' | 'cancel', remember: boolean): AppConfig {
  closeDialogPending = false;
  if (action === 'cancel') return config;
  if (remember && (action === 'tray' || action === 'quit')) {
    config = updateConfig({
      closeBehavior: action,
      closeToTray: action === 'tray',
    });
    refreshShellMenus();
  }
  if (action === 'tray') {
    hideMainWindowToTray();
  } else if (action === 'quit') {
    isQuitting = true;
    app.quit();
  }
  return config;
}

async function promptNativeCloseFallback(): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed() || closeDialogPending) return;
  closeDialogPending = true;
  try {
    const en = config.locale === 'en-US';
    const res = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      buttons: en
        ? ['Minimize to Tray', 'Quit OneArk', 'Cancel']
        : ['最小化到系统托盘', '直接退出 OneArk', '取消'],
      defaultId: 0,
      cancelId: 2,
      title: en ? 'Close OneArk' : '关闭窗口',
      message: en ? 'What would you like to do when closing the window?' : '关闭主窗口时，您希望执行哪项操作？',
      checkboxLabel: en
        ? 'Remember my choice (changeable in Settings → General)'
        : '记住我的选择（后续可在「设置 → 通用」中修改）',
      checkboxChecked: false,
    });
    const action = res.response === 0 ? 'tray' : res.response === 1 ? 'quit' : 'cancel';
    resolveWindowClose(action, res.checkboxChecked);
  } finally {
    closeDialogPending = false;
  }
}

function createMainWindow(skipInitialBootstrap = false): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 390,
    minHeight: 600,
    title: 'OneArk',
    icon: process.platform === 'darwin' ? undefined : createAppWindowIcon(),
    autoHideMenuBar: process.platform !== 'darwin',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 18, y: 18 } : undefined,
    backgroundColor: '#f7f7f2',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webviewTag: true,
    },
  });

  attachHostWebviewGuards(mainWindow.webContents);

  const probeTimeoutMs = Number(process.env.ONEARK_ESCAPE_TIMEOUT_MS || '5000');
  escapeHatch = new UiEscapeHatch(
    () => mainWindow,
    {
      getUiDir: () => config.uiDir,
      getSnapshotsDir: () => config.uiSnapshotsDir,
      onRollbackLatest: () => performRollbackAndReload(),
      onResetFactory: () => performFactoryResetAndReload(),
      onReload: () => loadActiveUiIntoWindow(),
    },
    Number.isFinite(probeTimeoutMs) && probeTimeoutMs > 0 ? probeTimeoutMs : 5000,
  );

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!forwardUrlToHostTab(mainWindow?.webContents, url)) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
          void shell.openExternal(parsed.toString());
        }
      } catch {
        // Ignore malformed external URLs.
      }
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (evt, targetUrl) => {
    const devUrl = process.env.ONEARK_DEV_SERVER_URL;
    if (devUrl && targetUrl.startsWith(devUrl)) return;
    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol === 'file:') {
        const activeDir = path.resolve(getActiveUiDir(config.uiDir));
        const targetPath = path.resolve(fileURLToPath(parsed));
        if (targetPath === activeDir || isPathInside(activeDir, targetPath)) {
          return;
        }
      }
      evt.preventDefault();
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
        void shell.openExternal(parsed.toString());
      }
    } catch {
      evt.preventDefault();
    }
  });

  mainWindow.webContents.on('render-process-gone', (_evt, details) => {
    void escapeHatch?.triggerEscape(`渲染进程异常退出 (${details.reason})`);
  });

  mainWindow.webContents.on('did-fail-load', (_evt, errorCode, errorDescription) => {
    if (errorCode === -3) return;
    void escapeHatch?.triggerEscape(`页面加载失败 (${errorCode}: ${errorDescription})`);
  });

  mainWindow.on('close', (evt) => {
    if (isQuitting) return;
    const behavior = config.closeBehavior ?? (config.closeToTray ? 'tray' : 'quit');
    if (behavior === 'quit') {
      isQuitting = true;
      return;
    }
    if (behavior === 'tray') {
      hideMainWindowToTray(evt);
      return;
    }
    evt.preventDefault();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (uiIsReady) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send('ui:request-close-choice');
    } else {
      void promptNativeCloseFallback();
    }
  });

  mainWindow.on('closed', () => {
    closeToTrayController.cancelPendingHide();
    closeDialogPending = false;
    uiIsReady = false;
    escapeHatch?.dispose();
    escapeHatch = null;
    mainWindow = null;
  });

  loadActiveUiIntoWindow(skipInitialBootstrap);
}

if (process.env.ONEARK_HOME?.trim()) {
  const isolatedUserData = path.join(getOneArkHomeDir(), 'electron');
  fs.mkdirSync(isolatedUserData, { recursive: true });
  app.setPath('userData', isolatedUserData);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    const requestedVault = parseVaultArg(commandLine);
    if (requestedVault) {
      void openWorkspaceAt(requestedVault).catch((err) => {
        console.warn('[OneArk] Failed to switch vault from second-instance args:', err);
      });
    }
    showAndFocusWindow(false);
  });

  app.on('before-quit', () => {
    isQuitting = true;
    reminderScheduler.stop();
    vaultWatcher.stop();
    store.close();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    reminderScheduler.stop();
    vaultWatcher.stop();
    store.close();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      isQuitting = true;
      app.quit();
    }
  });

  app.on('activate', () => {
    showAndFocusWindow(false);
  });

  app.whenReady().then(async () => {
    const cliVault = parseVaultArg(process.argv);
    if (cliVault) {
      config = updateConfig({ activeVaultPath: cliVault });
    }

    let bootstrappedAtBoot = false;
    if (!process.env.ONEARK_DEV_SERVER_URL) {
      try {
        const boot = ensureActiveUiBootstrapped(getFactoryUiDir(), config.uiDir, {
          appVersion: app.getVersion(),
          snapshotsDir: config.uiSnapshotsDir,
        });
        activeBuildId = boot.buildId;
        bootstrappedAtBoot = true;
      } catch (err) {
        console.warn('[OneArk] Initial UI bootstrap deferred to escape hatch:', err);
      }
    }

    registerPreviewProtocol(store);

    registerIpcHandlers({
      getConfig: () => config,
      getAppVersion: () => app.getVersion(),
      getActiveBuildId: () => activeBuildId,
      getWorkspaceError: () => workspaceError,
      getFactoryUiDir,
      store,
      waitForWorkspaceBoot: () => initialVaultBootPromise ?? Promise.resolve(),
      resolveWindowClose,
      updatePreferences: (patch: PreferencesPatch) => {
        const prevHotkey = config.globalHotkey;
        config = updateConfig(patch);
        if (patch.displayName !== undefined && store.isOpen()) {
          const health = store.getHealth();
          if (health && health.mode === 'real' && !health.readOnly) {
            try {
              store.setUserDisplayName(config.displayName);
            } catch (err) {
              console.warn('[OneArk] Failed to sync displayName to vault data.db:', err);
            }
          }
        }
        if (config.globalHotkey !== prevHotkey) {
          registerGlobalHotkey();
          refreshShellMenus();
        }
        return config;
      },
      chooseAndOpenWorkspace,
      openWorkspaceAt,
      openDemoWorkspace,
      markUiReady: (payload) => {
        uiIsReady = true;
        escapeHatch?.markReady(payload);
      },
      reloadUi: () => loadActiveUiIntoWindow(),
      getNotificationStatus: () => reminderScheduler.getStatus(),
      sendTestNotification: () => reminderScheduler.sendTestNotification(),
    });

    try {
      tray = new Tray(createTrayIcon());
      tray.on('click', () => showAndFocusWindow(false));
      tray.on('double-click', () => showAndFocusWindow(false));
    } catch (err) {
      console.warn('[OneArk] System tray unavailable:', err);
    }

    refreshShellMenus();
    // Create and paint the window immediately while vault scanning runs in parallel in background Worker
    createMainWindow(bootstrappedAtBoot);
    registerGlobalHotkey();

    initialVaultBootPromise = tryOpenConfiguredVault().finally(() => {
      initialVaultBootPromise = null;
      if (!isQuitting) {
        reminderScheduler.start();
      }
    });
    await initialVaultBootPromise;
  });
}
