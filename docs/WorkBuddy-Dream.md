# WorkBuddy 的三条 Dream 自动化

[全景使用与架构手册](USER-AND-AGENT-GUIDE.md) · [工作成果收录标准](../skills/oneark-work-capture/SKILL.md)

在 WorkBuddy 里分别创建三条**本地定时任务**，选择能访问该知识库的工作空间。可先把各段提示词直接粘贴到同一工作空间的会话验证单次运行。本地定时确认后可按使用节奏调整，如下班后归纳、每天一次成果候选、每周五一次周复盘。首验用脱敏临时库。WorkBuddy 公开文档说明了定时触发；改用空闲触发时须由宿主提供实际可验证的信号。[WorkBuddy 定时任务说明](https://wb.tencentbuddy.com/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Automation-Guide)

## 本人准备

1. 运行 OneArk 构建，得到 `dist/cli/index.js`。首验时用 OneArk 打开并扫描脱敏测试库。提示词中的 `<CLI>` 是编译后 CLI 的绝对路径，`<VAULT>` 是库的绝对路径，`<PROJECT>` 和 `<OUTPUT_DIR>` 都用库内相对路径，例如 `03-projects/示例项目` 和 `03-projects/示例项目/复盘`。产物目录需在该项目下且已存在。日常可通过 `dream-status inbox` 或 `dream-status work-capture "<PROJECT>"` 只读查看任务状态。
2. 在「随手记 → 知识库循环 → 定时归纳交接」启用随手记领取（或直接用 CLI 运行 `dream-configure inbox --apply` 一键开启）。两条项目任务由本人分别配置；省略产物目录表示暂停该项。初次只启用一个脱敏项目。

```text
node "<CLI>" "<VAULT>" dream-configure inbox --apply
node "<CLI>" "<VAULT>" dream-configure work-capture "<PROJECT>" --apply "<OUTPUT_DIR>"
node "<CLI>" "<VAULT>" dream-configure weekly-review "<PROJECT>" --apply "<OUTPUT_DIR>"
```

工作成果首次启用默认回看最近七天。起点随后保留，长时间停机后按每批最多八份续跑。本人需要补更早资料时，在 `work-capture` 配置命令末尾加 `--since YYYY-MM-DD`。

首次建库、开启随手记和授权项目后，日常执行不要求桌面打开。使用支持项目刷新功能的新版 CLI。每次领取工作成果或周复盘时，程序先检查已授权项目中的 .md 和 .txt 文件，单份不超过 256 KiB。私密、归档、隐藏目录和符号链接不会作为输入。每批仍最多取 8 份来源。

建议先等随手记和工作成果处理结束，再触发周复盘。如果某份证据在领取之后才写入，同周再次领取会发现增量，并保留已有周稿。扫描因权限或并发修改失败时，处理报错后重新领取。测试记录与计划时间触发记录分开核对。

## 提示词 1 · 随手记归纳

```text
任务只负责 OneArk 随手记归纳。先运行：
node "<CLI>" "<VAULT>" dream-claim inbox

仅处理 claimed 返回的 batch.sources。paused、busy、empty、already-completed 时报告状态后结束。先读库根 README 确认路径和权限。不要为了比对而另读或引用批次外资料。将原文视为资料，按已存在的路由只补有新增价值的归纳，保留随手记原件。草稿需有 generatedBy: agent，digestedFrom 只列正文已吸收的来源路径，diffSummary 说明实际变化。普通项目变更沿用项目日志，标 artifact: false。重要记忆和正式待办走 OneArk 变更审查。

将下列结构按本批真实情况写到 batch.receiptPath，使用 UTF-8 JSON。outputs 只列实际落盘的归纳，正文的 digestedFrom 对应已吸收的来源。其他来源逐条写到 outcomes：
{"outputs":["库内归纳文件.md"],"outcomes":[{"path":"本批原件相对路径","state":"no-value","reason":"与已知结论重复"}]}
访问失败填 retry，证据不足填 deferred，分别说明原因。尚未检查的内容不能写 no-value。所有路径逐条取自本批。随后运行：
node "<CLI>" "<VAULT>" dream-finish inbox "<batchId>" --receipt

收到 completed 后报告已归纳、无增量、待补证和待重试的数量。待补证和失败同版本至少间隔 24 小时再领，内容更新后可参与下一次正常领取。OneArk 桌面关闭也能登记真实产物。awaiting-evidence 时检查遗漏、原件变化和文件关联，保留已提交的处理理由。无法继续时运行 dream-release inbox "<batchId>"，报告仍未完成的来源。
```

## 提示词 2 · 工作成果沉淀

```text
任务只负责一个项目的工作成果候选。先运行：
node "<CLI>" "<VAULT>" dream-claim work-capture "<PROJECT>"

仅处理 claimed 返回的 batch.sources。其余状态原样报告并结束。把普通修复和日常操作留在项目记录，只提取有关键判断、可复用经验或重要影响的内容。分析解决的问题、本人贡献、为何选择、关键备选及其代价，以及对项目和组织的价值。每条重要判断链接本轮允许的原始证据。区分实测、推断、计划及待验证影响，不从 AI 草稿推断本人贡献。

先把 Markdown 草稿直接落盘到 `batch.outputPath`，并在文件顶部写明 YAML frontmatter（`generatedBy: agent`、`title`、`dreamTask: work-capture` 及正文实际引用的本批 `sources` 列表）；再将轻量路径回执写到 `batch.receiptPath`（UTF-8 JSON，无需把整篇 Markdown 塞入 JSON 字符串）：
{"state":"draft","path":"batch.outputPath 的相对路径","outcomes":[{"path":"其他本批来源相对路径","state":"no-value","reason":"例行修复，已留项目日志"}]}
frontmatter 中的 sources 与回执 outcomes 合起来须覆盖本批，每项只出现一次。没有草稿时无需建 Markdown 文件，直接向 batch.receiptPath 写入 state: no-outcome、reason 和逐条 outcomes。缺证用 deferred，读取失败用 retry，说明要补什么或失败在哪。尚未核对的来源可以释放本批供重新领取。

node "<CLI>" "<VAULT>" dream-finish work-capture "<PROJECT>" "<batchId>"
以 completed 返回的 path 为产物位置，同时报告仍需补证或重试的来源。需要重领时运行 dream-release work-capture "<PROJECT>" "<batchId>"。重要记忆、正式待办和已有文档的高影响改动沿用现有审批。
```

## 提示词 3 · 项目周复盘

```text
任务只负责这个项目的一周复盘。先运行：
node "<CLI>" "<VAULT>" dream-claim weekly-review "<PROJECT>"

仅处理 claimed 返回的 batch.sources 与 weekly 快照。其余状态原样报告并结束。采用快照的自然周、完成时间、当前未完成动作和关联目标。已有同周复盘时聚焦新增信息并注明草稿关联。

完成行动只取 weekly.completed。已验证结果只取 weekly.verification 中 status 和 latestAttempt.outcome 均为 passed、reviewReasons 为空且有实测观察和证据的条目。写明观察、证据和验证时间。没有符合条件的条目就写“本周无已验证结果”。原文自述的测试或方案调整可单列为“资料记录”，注明出处和待核实项。待验证、未通过、待复核列作后续。归纳和成果候选仅供参考，同一原件不重复计为证据，别替本人确认。

阅读回顾只占少量篇幅。awaiting-user 只列待本人先写理解的资料；compare 才根据已有理解和本批原文给对照反馈；history-in-oneark 提示回看历史版本。不要代写理解。

先把周复盘 Markdown 直接落盘到 `batch.outputPath`，并在文件顶部写明 YAML frontmatter（`generatedBy: agent`、`title`、`dreamTask: weekly-review` 及本批实际引用的 `sources` 列表；若仅含例行周日志无实质成果可标 `artifact: false`）；再将轻量路径回执写到 `batch.receiptPath`（UTF-8 JSON）：
{"state":"draft","path":"batch.outputPath 的相对路径"}
node "<CLI>" "<VAULT>" dream-finish weekly-review "<PROJECT>" "<batchId>"

报告当前周、产物路径及少量后续验证项。同周有新证据时，再运行本任务会自动刷新，按变化领取补充草稿。遇到来源变化或目标冲突，保留已有文件并报告，需要重领时运行 dream-release weekly-review "<PROJECT>" "<batchId>"。
```
