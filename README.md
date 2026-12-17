# OneArk

OneArk 是基于 Electron、Vue 和 TypeScript 的本地个人工作台。支持挂载 Markdown 知识库、全文检索与阅读、待办、随手记和目标管理。业务数据保存在本地。

## 开发

[Windows 编译与运行](docs/Windows-Setup.md)包含 Windows 环境、编译和启动命令。

使用 Node.js 22 或更新版本以及 pnpm。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

```sh
pnpm run typecheck
pnpm test
pnpm run test:window
```

`pnpm test` 构建应用并在隔离的测试目录运行桌面逻辑、Markdown 和 Vue 回归。`test:window` 需要可运行 Electron 的桌面环境。

[MIT License](LICENSE)
