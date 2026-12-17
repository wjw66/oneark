# OneArk Windows 编译与运行

## 环境

- Windows 11 x64。下列命令在 PowerShell 中执行。
- Git for Windows，用来拉取 OneArk 和知识库。
- Node.js 24 LTS，安装后让 `node.exe` 和 `npm.cmd` 可从 PATH 调用。依赖锁定到仓库内的 `pnpm-lock.yaml`。Electron 由 pnpm 随依赖安装。
- 首次安装需要访问 npm registry 和 Electron 官方下载地址。

## 获取源码并编译

```powershell
git clone https://github.com/wjw66/oneark.git
cd oneark
node --version
npm.cmd install -g pnpm@11.28.5
pnpm.cmd --version
pnpm.cmd install --frozen-lockfile
pnpm.cmd run typecheck
pnpm.cmd run build
```

编译成功后，主进程入口在 `dist/desktop/main.js`，界面入口在 `dist/renderer/index.html`。

## 运行

```powershell
pnpm.cmd exec electron .
```

首次打开，从侧栏底部的个人空间选择知识库目录。也可以从 PowerShell 直接打开已有知识库：

```powershell
pnpm.cmd exec electron . --vault "D:\知识库\example-vault"
```

应用配置保存在当前用户目录下的 `.oneark`。收藏夹内容保存在知识库根目录的 `.oneark-favorites.json`，随知识库的 Git 提交一起同步。另一台设备拉取后，在收藏夹点击「刷新」。

## 换电脑时同步状态

文档和 `.oneark-favorites.json` 按普通文件提交到知识库的私有 Git 仓库。待办、已读状态、目标等业务数据可用同一仓库的 `.oneark-state/workspace.snapshot` 交接。快照会包含完整业务库内容，请先确认这些资料可以存入这个私库。

**离开当前电脑时**，通过托盘菜单完全退出 OneArk 和其他写入工具。在 OneArk 源码目录执行：

```powershell
$vault = "D:\知识库\example-vault"
node dist/cli/index.js $vault export-state
git -C $vault add -- .oneark-state/workspace.snapshot
git -C $vault add -- .oneark-favorites.json
git -C $vault commit -m "同步 OneArk 工作状态"
git -C $vault push
```

收藏文件在首次收藏后生成，没有该文件时跳过对应的 `git add`。本机快照与 Git 相同时无需重新提交。知识库文档、随手记原文和附件按各自路径提交，方便在另一台电脑打开原文件。

**换到另一台电脑时**，先拉取，再导入，然后启动 OneArk。首次导入请使用新克隆的知识库目录，在 OneArk 首次打开它之前执行：

```powershell
$vault = "D:\知识库\example-vault"
git -C $vault pull --ff-only
node dist/cli/index.js $vault import-state --apply
pnpm.cmd exec electron . --vault $vault
```

Mac 使用相同的 Node 和 Git 命令，Shell 变量改为 `vault="/path/to/example-vault"`。两台电脑按先后顺序接力。应用打开后可能写入扫描状态，每次换电脑前都先退出并导出。如果本机还有未导出的数据库变动，导入会停下并保留数据。业务库更新前会留本机备份，搜索索引由 OneArk 重建。日常同步的对象是快照文件，运行中的 `.ark/data.db`、WAL 和本机索引留在本地。

## 验证本次编译

```powershell
node --test tests/desktop/favorites.test.mjs
node --test tests/desktop/git-state.test.mjs
pnpm.cmd run test:vue
node tests/smoke/desktop-restart.cjs
```

GitHub 的 **Windows source build** 工作流也执行上述编译与收藏回归。查看结果请到仓库的 Actions 页面。
