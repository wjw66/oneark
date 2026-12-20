# OneArk Windows 编译与运行

[全景使用手册与 Agent 提示词库](USER-AND-AGENT-GUIDE.md) · [WorkBuddy 定时自动化](WorkBuddy-Dream.md)

## 环境

- Windows 11 x64。下列命令在 PowerShell 中执行。
- Git for Windows，用来拉取 OneArk 和知识库。
- Node.js 24 LTS，安装后让 `node.exe` 和 `npm.cmd` 可从 PATH 调用。依赖锁定到仓库内的 `pnpm-lock.yaml`。Electron 由 pnpm 随依赖安装。
- 首次安装需要访问 npm registry 和 Electron 官方下载地址。

## 便携版与源码版

Windows x64 便携版需完整解压，双击 `OneArk.exe` 启动。先在脱敏库验证。使用下文命令行功能时需安装 Node.js 24，在解压后的 OneArk 目录下将 `dist/cli/index.js` 替换为 `resources/app/dist/cli/index.js`。例如在桌面程序打开测试库并完全退出后运行以下只读命令。

```powershell
node .\resources\app\dist\cli\index.js "D:\知识库\example-vault" status
```

## 获取源码并编译

使用源码压缩包时，解压并进入含 `package.json` 的目录，从检查 Node 版本开始。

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

文档和 `.oneark-favorites.json` 按普通文件提交到知识库的私有 Git 仓库。待办、已读状态、目标等业务数据可用同一仓库的 `.oneark-state/workspace.snapshot` 交接。导出快照时会自动剥离磁盘普通文档（`is_inbox = 0`）的冗余全文缓存并压缩体积（保留随手记原文、指纹、阅读状态、待办、目标与 Dream 台账；另一端打开时自动从磁盘原文件恢复全文索引），快照仍包含业务记录，请先确认这些资料可以存入这个私库。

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
pnpm.cmd test
node tests/smoke/desktop-restart.cjs
pnpm.cmd run test:window
```

GitHub 的 **Desktop cross-platform verification** 工作流在 Windows 和 Mac 执行源码构建、业务回归及原生窗口测试。查看结果请到仓库的 Actions 页面。

## 完整备份与新目录恢复

先从托盘完全退出 OneArk，并停掉其他写入此库的工具。在已完成构建的 OneArk 仓库执行，以下两个目标目录需为新目录，父目录需存在。

```powershell
node dist/cli/index.js "D:\知识库\example-vault" backup-workspace "E:\备份\oneark-2026-12-19"
node dist/cli/index.js "E:\备份\oneark-2026-12-19" restore-workspace "D:\知识库\恢复验收"
pnpm.cmd exec electron . --vault "D:\知识库\恢复验收"
```

Mac 使用相同的 Node 命令和本机目录，启动命令用 `pnpm exec electron . --vault "/你的路径/恢复验收"`。备份内的 `vault` 目录可直接阅读，含原件、收藏、业务库、随手记及审批和撤回历史。恢复重建索引。完整备份包含知识库私密内容，放在本人控制的本地或私有存储。

Dream 已完成的产物及任务状态随完整备份恢复。未提交的回执暂存在原机。换到新目录后，若项目任务提示 `busy` 且原机任务已停，可释放已知旧批次或等它过期，再领取新批次；新批次会准备本机的回执目录。两台设备继续按顺序交接工作库。

## 外部定时归纳

WorkBuddy 的随手记归纳、工作成果沉淀和项目周复盘分别配置，见 [WorkBuddy-Dream.md](WorkBuddy-Dream.md)，日常可用 `dream-status inbox` 或 `dream-status work-capture "<PROJECT>"` 只读查看状态。以下旧命令继续作为兼容别名保留用于随手记独立调度。

先在「AI 工作成果 → 知识库循环 → 定时归纳交接」启用本库的外部领取，再由有本机工作区访问权限的调度器运行。以下命令对 Mac 和 Windows 相同，替换知识库路径。

```text
node dist/cli/index.js "<vault>" digest-status --apply
node dist/cli/index.js "<vault>" digest-claim --apply
node dist/cli/index.js "<vault>" digest-finish --apply "<batchId>"
node dist/cli/index.js "<vault>" digest-release --apply "<batchId>"
```

仅在 `claimed` 时处理返回的源文件。沿用手动归纳的文件交接格式，生成带 `digestedFrom` 的 Markdown，由桌面扫描吸收，再用本轮 `batchId` 确认。看到 `awaiting-evidence` 时检查桌面归纳记录和输入变化。中断可释放，30 分钟未完成可由下一次运行重新领取。回传状态不会直接批准记忆或新增正式待办。
