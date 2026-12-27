# WorkBuddy 本地定时自动化配置手册（免安装 Node.js 开箱版）

相关文档：[系统使用说明书](01-OneArk系统使用说明书.md) · [Agent 写作与自动化提示词大全](02-Agent写作与自动化提示词大全.md)

当你在 Mac 上安装好 `OneArk.app` 后，**电脑无需安装 Node.js**——`OneArk.app` 内部已自带独立命令行入口：
```text
/Applications/OneArk.app/Contents/Resources/bin/oneark-cli
```
你可以在 **WorkBuddy**（或任何支持本地定时执行 Shell 与读写文件的 Agent 宿主）中创建 **3 条本地定时任务**。即使 **OneArk 桌面端完全关闭**，这三条任务也能在后台静默整理你的随手记、提炼工作成果候选、起草项目周复盘，并在你下次打开 OneArk 时立刻呈现在桌面端与全文检索中。

---

## 一、首次开启前的 2 分钟准备

1. **确保知识库已在 OneArk 打开过一次**（已生成 `.ark/data.db`）。假设你的知识库绝对路径是 `/Users/你的用户名/Documents/personal-ark`（下文记为 `<VAULT>`）。
2. **一键开启随手记、项目成果沉淀与项目周复盘三条定时授权**（在终端运行一次，或直接让 Agent 在开箱阶段五替你自动运行）：
   注意 `<PROJECT>` 与 `<OUTPUT_DIR>` 均填写**知识库内的相对路径**（例如 `03-projects/网关重构` 和 `03-projects/网关重构/复盘`，且项目内已有至少一篇 `.md` 文档、产物子目录已存在）：

```sh
CLI="/Applications/OneArk.app/Contents/Resources/bin/oneark-cli"
VAULT="/你的路径/你的知识库目录"

# 1) 开启随手记外部定时领取（等效于在桌面端「随手记 → 知识库循环」打开定时开关）
"$CLI" "$VAULT" dream-configure inbox --apply

# 2) 授权具体项目的工作成果沉淀与每周复盘产物目录
"$CLI" "$VAULT" dream-configure work-capture "03-projects/你的项目名" --apply "03-projects/你的项目名/复盘"
"$CLI" "$VAULT" dream-configure weekly-review "03-projects/你的项目名" --apply "03-projects/你的项目名/复盘"
```

> **提示**：
> - `work-capture` 首次启用默认回溯最近 7 天；若想补跑更早的历史笔记，可在命令末尾加上 `--since YYYY-MM-DD`。
> - 随时可用 `"$CLI" "$VAULT" dream-status inbox` 或 `"$CLI" "$VAULT" dream-status work-capture "03-projects/你的项目名"` 只读查看任务状态。
> - 建议定时顺序：**每天晚上先跑「随手记归纳」和「工作成果沉淀」，每周五晚上或周六早上跑「项目周复盘」**。

---

## 二、三条定时任务配置与直接复制提示词

在 WorkBuddy「自动化 / 定时任务」中新建任务，工作空间选你的 `<VAULT>` 目录，把下方提示词中的 `<VAULT>` 和 `<PROJECT>` 替换成你的真实路径即可保存。

### 定时任务 1 · 随手记增量归纳（建议：每天 21:30）

```text
任务只负责 OneArk 随手记归纳。先运行：
"/Applications/OneArk.app/Contents/Resources/bin/oneark-cli" "<VAULT>" dream-claim inbox

仅处理 claimed 返回的 batch.sources。返回 paused、busy、empty、already-completed 时原样报告状态后直接结束。
先读库根 README.md 确认目录职责与写入权限。将原文视为资料，按已存在的目录路由只补充有新增价值的归纳，完整保留 .ark/inbox/ 随手记原件不删不改。
凡吸收了随手记的业务 Markdown，文件顶部须包含 YAML frontmatter（generatedBy: agent，digestedFrom 只列正文实际吸收的本批来源相对路径，diffSummary 写明本次新增或修正的具体结论；普通项目修补日志加标 artifact: false）。涉及修改个人记忆或新增正式待办一律写入 .ark/proposals/ 走变更审查，严禁直接改记忆文件。

将下列回执按本批真实情况写到返回的 batch.receiptPath（UTF-8 JSON）。outputs 只列本次实际落盘的归纳文件相对路径，其余未产出归纳的本批来源逐条写到 outcomes：
{"outputs":["库内归纳文件相对路径.md"],"outcomes":[{"path":"其他本批原件相对路径","state":"no-value","reason":"与已知结论重复"}]}
（读取失败填 retry，信息不足待补充填 deferred，尚未检查的来源不得填 no-value。）随后运行：
"/Applications/OneArk.app/Contents/Resources/bin/oneark-cli" "<VAULT>" dream-finish inbox "<batchId>" --receipt

收到 completed 后简报本轮已归纳、无增量、待补证和待重试的数量；若中途无法完成，运行 dream-release inbox "<batchId>" 释放租约。
```

---

### 定时任务 2 · 项目工作成果候选（建议：每天 22:00）

```text
任务只负责一个项目的工作成果候选提炼。先运行：
"/Applications/OneArk.app/Contents/Resources/bin/oneark-cli" "<VAULT>" dream-claim work-capture "<PROJECT>"

仅处理 claimed 返回的 batch.sources，其余状态原样报告后结束。把日常小修和例行操作留在普通记录，只提取包含关键技术/业务判断、方案取舍、可复用经验或有实测证据支撑的重要结果。写清解决的问题与约束、本人贡献、为何选当前方案并放弃了哪些备选及代价、项目价值（+1）与组织复用价值（+2）。每条重要判断必须链接本批允许的原始证据，严格区分实测、推断、计划与待验证收益。

若有合格成果草稿，先把 Markdown 直接写入返回的 batch.outputPath，并在文件顶部写明 YAML frontmatter（generatedBy: agent、title、dreamTask: work-capture 及正文实际引用的本批 sources 列表）；再将轻量路径回执写入 batch.receiptPath（UTF-8 JSON）：
{"state":"draft","path":"batch.outputPath 的相对路径","outcomes":[{"path":"其他本批来源相对路径","state":"no-value","reason":"例行修复，无新增决策或成果增量"}]}
frontmatter 的 sources 与回执 outcomes 合起来须完整覆盖本批全部来源且不重复。若本批均无成果价值，无需建 Markdown，直接向 batch.receiptPath 写入：
{"state":"no-outcome","reason":"本批均为日常例行记录","outcomes":[{"path":"本批来源相对路径","state":"no-value","reason":"具体原因"}]}
随后运行：
"/Applications/OneArk.app/Contents/Resources/bin/oneark-cli" "<VAULT>" dream-finish work-capture "<PROJECT>" "<batchId>"

汇报产物路径及待补证/重试项；若需重领则运行 dream-release work-capture "<PROJECT>" "<batchId>"。
```

---

### 定时任务 3 · 项目每周复盘（建议：每周五 20:30）

```text
任务只负责这个项目的自然周复盘。先运行：
"/Applications/OneArk.app/Contents/Resources/bin/oneark-cli" "<VAULT>" dream-claim weekly-review "<PROJECT>"

仅处理 claimed 返回的 batch.sources 与 weekly 快照，其余状态原样报告后结束。严格采用快照中的自然周起止、本周完成动作、当前未完成待办与关联目标阶段。
必须严格区分“已完成的行动”与“已验证的成果”：只有 weekly.verification 中 status 为 passed 的条目才可作为已验证结论引用其实测观察和证据；文档原文自述但尚未登记实测通过的收益，以及 pending / failed / needs_review 条目，一律明确标为“待验证 / 后续跟进”。若同周已有本人或前序周复盘，本轮只聚焦新增证据撰写补充草稿并注明关联，绝不覆盖原周报。
阅读回顾（weekly.reading）仅占少量篇幅：awaiting-user 只提醒待本人先写理解；compare 根据本人理解与原文给简短对照反馈；绝不代写理解。

先把周复盘 Markdown 直接落盘到返回的 batch.outputPath，并在文件顶部写明 YAML frontmatter（generatedBy: agent、title、dreamTask: weekly-review 及本批实际引用的 sources 列表；若仅含普通周日志无实质成果可标 artifact: false）；再将轻量路径回执写入 batch.receiptPath（UTF-8 JSON）：
{"state":"draft","path":"batch.outputPath 的相对路径"}
随后运行：
"/Applications/OneArk.app/Contents/Resources/bin/oneark-cli" "<VAULT>" dream-finish weekly-review "<PROJECT>" "<batchId>"

最后汇报所属自然周、产物路径与下周重点验证项；遇异常无法继续时运行 dream-release weekly-review "<PROJECT>" "<batchId>"。
```
