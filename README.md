# OneArk 桌面端

此分支用于 M4-03 跨平台验证，包含运行源码、脱敏测试与两份操作说明。使用 Node.js 24 和 pnpm 11.28.5。使用独立测试知识库，不要提交运行数据。

- [Windows 编译、便携版与备份恢复](docs/Windows-Setup.md)
- [WorkBuddy 三项定时任务](docs/WorkBuddy-Dream.md)

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
pnpm run test:window
node tests/smoke/desktop-restart.cjs
```

在桌面环境执行最后两项。运行 `pnpm start` 启动。运行 `pnpm run package:windows` 生成 Windows x64 便携包。解压后可用 `node tests/smoke/portable-cli.cjs "<解压后的 OneArk-win32-x64 目录>"` 校验三种任务、备份和恢复。该测试独立创建临时库。

[MIT](LICENSE)
