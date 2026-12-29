# OneArk · 方舟计划

**本地优先的个人知识沉淀、长期目标推进与外部 Agent 协作工作台。**
白天零摩擦留存事实与灵感，闲时交由你信任的外部 Agent（Claude Code、Codex、WorkBuddy、Cursor 等）增量归纳、提炼工作成果与起草周复盘，高影响变更由本人确认，换电脑、换模型、隔半年仍能随时追回当初的原始证据、关键取舍与验证结果。

- **[全景使用手册、即用 Agent 提示词库与架构指南](docs/USER-AND-AGENT-GUIDE.md)**（同时面向**人类用户**与**下一个接手/协作的 Agent**）
- **[WorkBuddy 三条本地定时自动化配置](docs/WorkBuddy-Dream.md)**
- **[Windows / macOS 编译、便携版、跨机 Git 状态接力与完整备份恢复](docs/Windows-Setup.md)**
- **内置协作 Skills**：[对话建库 `notebook_setup`](skills/notebook_setup/SKILL.md) · [闲时整理 `oneark-dream`](skills/oneark-dream/SKILL.md) · [成果沉淀 `oneark-work-capture`](skills/oneark-work-capture/SKILL.md) · [项目周月报 `write-project-report`](skills/write-project-report/SKILL.md) · [显式交接 `oneark-handoff`](skills/oneark-handoff/SKILL.md)

---

## 📦 安装包直接下载（macOS & Windows 开箱即用）

无需配置本地 Node.js 编译环境，直接前往 **[GitHub Releases 最新正式版](https://github.com/wjw66/oneark/releases/latest)** 下载对应系统的预编译包：

| 操作系统 | 推荐新手 / AI 自动开箱（含客户端 + 5 套协作 Skills + 说明书与提示词库） | 仅桌面客户端（适合覆盖升级） |
|---|---|---|
| **macOS（Apple Silicon M1–M4）** | [`OneArk-macOS-arm64-v0.4.2-AgentKit.zip`](https://github.com/wjw66/oneark/releases/download/v0.4.2/OneArk-macOS-arm64-v0.4.2-AgentKit.zip) | [`OneArk-macOS-arm64-v0.4.2.dmg`](https://github.com/wjw66/oneark/releases/download/v0.4.2/OneArk-macOS-arm64-v0.4.2.dmg) |
| **Windows 10 / 11（64 位 x64）** | [`OneArk-Windows-x64-v0.4.2-AgentKit.zip`](https://github.com/wjw66/oneark/releases/download/v0.4.2/OneArk-Windows-x64-v0.4.2-AgentKit.zip) | [`OneArk-Windows-x64-v0.4.2.zip`](https://github.com/wjw66/oneark/releases/download/v0.4.2/OneArk-Windows-x64-v0.4.2.zip) |

> **零门槛启动**：下载 `*-AgentKit.zip` 解压后，用任意本地 AI 工具（WorkBuddy / Claude Code / Codex / Cursor 等）打开解压目录，让它阅读 `00-从这里开始-交给Agent即可.md` 与 `AGENTS.md`，即可自动完成安装、对话式建库、桌面端挂载与定时整理配置。

---

## 它解决什么问题？

| 常见个人知识与 AI 协作痛点 | OneArk 的解法 |
|---|---|
| **收藏与随手记只进不出**，越攒越乱，半年后搜不到也看不完 | **随手记 + 收藏夹用途分类 + Dream 增量归纳**：原件保留不删，Agent 整合至正式笔记后展示「源碎片 → 目标文档 + 变化摘要」对照，还支持费曼式「重点资料回顾」（先写本人理解，再对照当时原文版本） |
| **关键技术选型与工作成果随时间蒸发**，写周报、转正、晋升答辩时凑不出证据 | **工作成果沉淀 + 目标规划 + 项目周复盘 + 验证跟踪**：把“完成的动作”与“实测验证过的结果”严格分开，每项判断可追溯背景、放弃的备选、本人贡献与实测证据，一键导出已验证证据 |
| **AI 每次新会话失忆，或擅自改坏重要笔记与个人记忆** | **本地文件权威 + 低风险直写 / 高风险提案审批**：整理稿直写 Markdown 自动发现；修改 `01-personal/` 个人记忆或新增正式待办必须走 `.ark/proposals/` 局部 Diff 审批，支持乐观锁防冲突与一键回滚 |
| **被单一 AI 客户端锁死**，应用内套壳模型体验差且费钱 | **不自建模型执行循环**：程序只管数据、状态、检索、提醒和审批；任何能读写本地目录或调用本地 CLI 的外部 Agent 都能按开放文件契约无缝协作 |

---

## 核心闭环总览

```mermaid
flowchart LR
  Capture["1. 白天轻量捕获<br/>随手记 / 收藏夹 / 待办排期 / 领域原件"] --> Vault["2. 本地知识库 + 双库底座<br/>磁盘原件 + .ark/data.db (v14) + index.db"]
  Vault --> Dream["3. 闲时外部 Agent 增量协作<br/>随手记归纳 / 工作成果沉淀 / 项目周复盘"]
  Dream --> LowRisk["低风险：直写 Markdown<br/>YAML frontmatter 自动登记成果与归纳对照"]
  Dream --> HighRisk["高风险：.ark/proposals/*.json<br/>记忆局部替换 / 新建待办提案"]
  LowRisk --> Confirm["4. 本人主权把关<br/>确认消化 / 局部 Diff 审批 / 阅读回顾 / 实测验证"]
  HighRisk --> Confirm
  Confirm --> Reuse["5. 长期复利与跨机接力<br/>目标里程碑 / 周报答辩取证 / Git 瘦身快照与完整备份"]
```

---

## 已实现功能速览

1. **今日首页**：时段问候与每日语录、**每日晨报**（动态发现领域资讯目录，严格只展示当日晨报，沉浸阅读下滑自动收起顶栏）、今日待办、聚焦目标、按需浮现的 AI 成果与待审提醒、每日回顾理解、`⌘K / Ctrl+K` 全局全文检索。
2. **待办事项**：**清单 | 时间轴（轻量甘特图）**双视图切换、`P0–P4` 优先级、跨项目分组折叠（自动联动 `03-projects/`）、条块拖拽改期与无日期「待排期池」拖入排期、子任务挂载/提升、到期系统提醒与顺延、软删除回收站与无损恢复。
3. **目标规划**：长期目标、阶段演进与独立里程碑管理，关联待办与成果文档；内聚**项目周复盘**（自动聚合自然周完成动作、未完成任务、候选证据与验证状态）及**项目验证跟踪**（登记结论与通过条件、记录实测结果、原件变更自动标“待复核”、一键复制已验证证据）。
4. **文件空间与可换肤阅读器**：语义目录树（个人/领域/项目/归档/自定义）、多维筛选与目录内检索；支持 Markdown（GFM、代码高亮、Mermaid 图表、KaTeX 公式、目录大纲、图片灯箱、**声明式 CSS 阅读器皮肤切换与自定义 `.css` 导入**）、沙箱 HTML、PDF、图片预览，外部编辑器打开及 `fs.watch` 热感知（重命名不丢已读状态）。
5. **收藏夹与重点资料回顾**：多级目录树与「分类用途」、单条公开网页存活检查（404/410 识别与 SSRF 防护）、归档恢复、一键带用途送入待归纳；内聚**重点资料回顾**（本人先写理解再对照原文、复习顺延与可选每日提醒、判断一键转入项目验证跟踪）。
6. **随手记与知识库循环**：文字 / 链接 / 本地文件 / 剪贴板粘贴截图零摩擦捕获、一键转待办、「待归纳 | 已归纳变化」溯源对照；内聚**知识库循环**（手动分批复制交接提示词 + 外部定时归纳开关）。
7. **个人记忆、AI 工作成果与变更审查**：`01-personal/` 三层记忆（画像 / 语义 / 情景决策时间轴）可视化与双重乐观锁按块编辑（自动保存 `.ark/revisions/` 历史版本）；Agent 产出卡片与活动流水；提案局部 Diff 采纳、编辑采纳、拒绝去重与已采纳一键回滚。
8. **跨设备同步与安全恢复 CLI**：瘦身版 Git 业务快照导出/导入（自动剥离磁盘普通文档全文缓存，快照体积缩减逾 95%，重开从磁盘无损恢复全文索引）、带 SHA-256 清单校验的完整备份与新目录恢复、UI 快照回滚与恢复出厂 UI 逃生舱。

---

## 快速编译、启动与验证

### 1. 环境要求
- **Node.js**：22.5+ 或 **24 LTS**（使用内置 `node:sqlite`，无需编译 C++ 原生数据库插件）
- **包管理器**：`pnpm`（锁文件基于 `pnpm@11.28.5`）
- **操作系统**：macOS（Apple Silicon / Intel）或 Windows 11 x64

### 2. 安装与日常运行

```sh
# 1. 安装依赖
pnpm install --frozen-lockfile

# 2. 开发模式启动（Vite 热更新 + Electron 桌面端）
pnpm dev

# 3. 生产构建并启动桌面端（默认先进入演示空间，可在左下角切换正式知识库）
pnpm run build
pnpm start

# 4. 直接挂载指定本地知识库目录启动
pnpm exec electron . --vault "/你的路径/my-knowledge-vault"
```

### 3. 全量类型检查、测试与打包

```sh
# 前后端 TypeScript / Vue 严格类型检查
pnpm run typecheck

# 构建 + 90 项核心单测 + 技术阅读器烟测 + Vue 全链路联测
pnpm test

# 原生桌面窗口烟测与跨进程重启恢复验证（在桌面图形环境执行）
pnpm run test:window
node tests/smoke/desktop-restart.cjs

# 构建 macOS Apple Silicon DMG + Agent 开箱即用包（macOS 主机执行）
pnpm run package:macos-kit

# 构建 Windows x64 便携包 + Agent 开箱即用包（macOS / Windows 均可执行）
pnpm run package:windows-kit

# 将本地编译好的 macOS + Windows 双端正式包直推并发布至 GitHub Releases
pnpm run release:push
```

完整功能用法、**全部可直接复制粘贴的 Agent 提示词**、CLI 命令契约以及面向下一个 Agent 的四层架构说明，请直接阅读 **[docs/USER-AND-AGENT-GUIDE.md](docs/USER-AND-AGENT-GUIDE.md)**。

---

## 许可

[MIT](./LICENSE)
