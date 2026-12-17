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

## 验证本次编译

```powershell
node --test tests/desktop/favorites.test.mjs
pnpm.cmd run test:vue
```

GitHub 的 **Windows source build** 工作流也执行上述编译与收藏回归。查看结果请到仓库的 Actions 页面。
