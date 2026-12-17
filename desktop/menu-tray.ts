import {
  Menu,
  Tray,
  app,
  nativeImage,
  type MenuItemConstructorOptions,
} from 'electron';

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
          label: '在访达中打开活动 UI 目录',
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
        { role: 'zoom', label: '缩放' },
        { role: 'close', label: '隐藏到系统托盘' },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

export function createTrayIcon(): Electron.NativeImage {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18">',
    '<path fill="none" stroke="#000000" stroke-width="1.6" stroke-linejoin="round" d="M9 2.2L15.2 9 9 15.8 2.8 9z"/>',
    '<circle cx="9" cy="9" r="2.1" fill="#000000"/>',
    '</svg>',
  ].join('');
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  const img = nativeImage.createFromDataURL(dataUrl);
  if (process.platform === 'darwin') {
    img.setTemplateImage(true);
  }
  return img;
}

export function buildTrayMenu(tray: Tray, cb: ShellMenuCallbacks): void {
  const menu = Menu.buildFromTemplate([
    {
      label: `打开 OneArk（${cb.getHotkeyLabel()}）`,
      click: () => cb.onShowWindow(),
    },
    {
      label: '重新加载工作台界面（⌘R）',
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
