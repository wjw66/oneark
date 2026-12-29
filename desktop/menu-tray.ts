import {
  Menu,
  Tray,
  app,
  type MenuItemConstructorOptions,
} from 'electron';
import { createTrayNativeIcon } from './app-icon';

export interface ShellMenuCallbacks {
  getHotkeyLabel: () => string;
  onShowWindow: () => void;
  onFocusSearch: () => void;
  onReloadUi: () => void;
  onCreateUiSnapshot: () => void;
  onRollbackLatestUi: () => void;
  onResetFactory: () => void;
  onOpenUiDir: () => void;
  onChooseVault: () => void;
  onQuit: () => void;
}

export function buildApplicationMenu(cb: ShellMenuCallbacks): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin'
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const, label: '关于 OneArk' },
              { type: 'separator' as const },
              {
                label: '选择 / 切换知识库目录…',
                click: () => cb.onChooseVault(),
              },
              { type: 'separator' as const },
              { role: 'hide' as const, label: '隐藏 OneArk' },
              { role: 'hideOthers' as const, label: '隐藏其他' },
              { type: 'separator' as const },
              {
                label: '彻底退出 OneArk',
                accelerator: 'CommandOrControl+Q',
                click: () => cb.onQuit(),
              },
            ],
          },
        ]
      : []),
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        {
          label: '聚焦搜索入口',
          accelerator: 'CommandOrControl+K',
          click: () => cb.onFocusSearch(),
        },
        {
          label: '重新加载工作台界面',
          accelerator: 'CommandOrControl+R',
          click: () => cb.onReloadUi(),
        },
        { type: 'separator' },
        { role: 'toggleDevTools', label: '切换开发者工具' },
      ],
    },
    {
      label: '安全与恢复',
      submenu: [
        {
          label: '给当前活动界面打快照',
          click: () => cb.onCreateUiSnapshot(),
        },
        {
          label: '恢复上一版 UI 快照（防变砖）',
          click: () => cb.onRollbackLatestUi(),
        },
        {
          label: '恢复出厂默认界面',
          click: () => cb.onResetFactory(),
        },
        { type: 'separator' },
        {
          label: process.platform === 'darwin' ? '在访达中打开活动 UI 目录' : '在资源管理器中打开活动 UI 目录',
          click: () => cb.onOpenUiDir(),
        },
        {
          label: '选择 / 切换知识库目录…',
          click: () => cb.onChooseVault(),
        },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        ...(process.platform === 'darwin' ? [{ role: 'zoom' as const, label: '缩放' }] : []),
        { role: 'close', label: '关闭窗口' },
        ...(process.platform !== 'darwin'
          ? [
              { type: 'separator' as const },
              {
                label: '彻底退出 OneArk',
                accelerator: 'CommandOrControl+Q',
                click: () => cb.onQuit(),
              },
            ]
          : []),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

export function createTrayIcon(): Electron.NativeImage {
  return createTrayNativeIcon();
}

export function buildTrayMenu(tray: Tray, cb: ShellMenuCallbacks): void {
  const reloadAccel = process.platform === 'darwin' ? '⌘R' : 'Ctrl+R';
  const menu = Menu.buildFromTemplate([
    {
      label: `打开 OneArk（${cb.getHotkeyLabel()}）`,
      click: () => cb.onShowWindow(),
    },
    {
      label: '切换知识库目录…',
      click: () => cb.onChooseVault(),
    },
    {
      label: `重新加载工作台界面（${reloadAccel}）`,
      click: () => cb.onReloadUi(),
    },
    { type: 'separator' },
    {
      label: '安全逃生：恢复上一版 UI 快照',
      click: () => cb.onRollbackLatestUi(),
    },
    {
      label: '安全逃生：恢复出厂默认界面',
      click: () => cb.onResetFactory(),
    },
    {
      label: '打开活动 UI 目录',
      click: () => cb.onOpenUiDir(),
    },
    { type: 'separator' },
    {
      label: '彻底退出 OneArk',
      click: () => cb.onQuit(),
    },
  ]);

  tray.setToolTip('OneArk · 个人资产与成长工作台');
  tray.setContextMenu(menu);
}
