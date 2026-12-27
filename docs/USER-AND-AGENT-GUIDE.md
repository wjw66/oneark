# OneArk 全景使用手册、Agent 提示词库与技术架构指南

本文档是 OneArk（方舟计划）的总说明书，同时服务两类读者：
- **人类使用者（第一～三篇）**：了解 OneArk 能帮你解决什么问题、每个界面功能怎么用、如何直接复制现成提示词让外部 Agent 替你干活、如何编译运行与跨电脑同步。
- **下一个协作或接手研发的 Agent（第二～四篇）**：在 3 分钟内掌握项目的产品边界、四层模块化单体架构、双库与文件级协议契约、CLI 命令面、已实现能力清单与工程红线。

关联专题文档：[WorkBuddy 定时自动化配置](WorkBuddy-Dream.md) · [Windows / macOS 编译、备份与跨设备同步](Windows-Setup.md)

---

## 目录

1. [第一篇 · 面向人类用户：核心理念与全功能使用手册](#第一篇--面向人类用户核心理念与全功能使用手册)
2. [第二篇 · 开箱即用的 Agent 提示词大全（可直接复制使用）](#第二篇--开箱即用的-agent-提示词大全可直接复制使用)
3. [第三篇 · 编译构建、日常闭环 SOP 与多设备同步](#第三篇--编译构建日常闭环-sop-与多设备同步)
4. [第四篇 · 面向下一个 Agent：技术架构、数据契约与开发指南](#第四篇--面向下一个-agent技术架构数据契约与开发指南)

---

## 第一篇 · 面向人类用户：核心理念与全功能使用手册

### 1.1 你可以用 OneArk 解决哪四类问题？

1. **终结“只收藏不消化、随手记变成垃圾场”**：
   平时看到好文章、闪过一个灵感、截了一张架构图，先用 3 秒丢进「随手记」或带用途的「收藏夹」；闲时交给外部 Agent 按知识库目录规则归纳进正式笔记。OneArk 会保留原始碎片不删，并在「已归纳变化」里清晰告诉你“哪几条碎片被吸收进了哪篇文档、具体新增了什么结论”，重要资料还能用「重点资料回顾」先写自己的理解再对照原文。
2. **让技术选型、关键判断与工作成果可追溯、可复利**：
   半年后回看一个项目，或者年底写述职、转正、晋升答辩材料时，最怕只记得“做了什么功能”，却忘了“当时面临什么约束、比较过哪几个备选方案、为什么放弃 B 选 A、实测指标到底是多少”。OneArk 通过「工作成果沉淀 + 项目周复盘 + 项目验证跟踪」，把**做完的动作**与**实测验证过的结果**严格分开，每项结论直链原始证据文件。
3. **让 AI 真正认识你，但绝不越权乱改你的核心资产**：
   通过 `01-personal/` 三层个人记忆（用户画像、语义记忆、情景记忆），任何接入的外部 Agent 都能立刻读懂你的职业背景、长期关注、表达偏好与近期决策；同时程序在底层强制执行**低风险直写、高风险提案审批**——AI 绝不能直接偷改你的个人记忆或乱建正式待办，必须生成局部替换提案，在「变更审查」由你预览 Diff 批准后才落盘，且随时可一键回滚。
4. **数据主权 100% 在本地，不被任何单一工具或模型锁死**：
   你的核心资产就是本地普通文件夹里的 Markdown、HTML、PDF、图片和收藏 JSON，即使离开 OneArk 用任何编辑器或另一个 Agent 也能直接阅读；OneArk 不内置昂贵且封闭的模型循环，你可以自由使用 Claude Code、Codex、WorkBuddy、Cursor 等任何顺手的本地 Agent。

---

### 1.2 第一步：建库或挂载你的本地知识库

启动 OneArk 后，默认先打开**本地演示空间（Demo）**供你熟悉界面；点击左下角个人空间头像即可切换至**正式知识库（Real Vault）**：

- **方式 A · 从零开始（推荐对话式建库）**：
  复制本文 [2.1 提示词 A](#21-提示词-a--从零对话式搭建个人知识库) 发给任意本地 Agent，它会根据你的真实职业、多领域动线与中英文目录偏好，为你一次性生成贴身目录、人机共读的根目录 `README.md` 宪法、`01-personal/` 三层个人记忆与离线个人画像卡，随后在 OneArk 左下角选择该目录即可。
- **方式 B · 直接挂载已有 Markdown 笔记库（如 Obsidian / 普通文档目录）**：
  点击左下角头像 → **「切换 / 挂载正式知识库」** 选择现有文件夹。OneArk 会在目录内初始化隐藏的 `.ark/` 双库（绝不改动你的任何既有文件），并将历史存量文档标记为“基线已知”，只把后续新放入或新生成的文档标为“未读”，避免首次挂载出现数百篇未读焦虑。
- **推荐的经典顶层目录语义**（支持中文、英文或带序号前缀，也可在「设置 → 知识库目录」手动指定语义角色）：
  - `01-personal/`（或 `Personal/`、`个人/`）：个人记忆中枢（画像、语义记忆、情景记忆）与 `私密/`（外部 Dream 默认跳过）；
  - `02-areas/`（或 `Areas/`、`领域/`）：长期持续关注的领域知识、研究笔记、每日资讯晨报；
  - `03-projects/`（或 `Projects/`、`项目/`）：有明确目标与周期的实战项目、决策记录、阶段成果与周复盘；
  - `04-archive/`（或 `Archive/`、`归档/`）：完结项目与历史冷库（日常检索与 AI 上下文默认隔离，可勾选“包含归档”按需翻查）。

---

### 1.3 九大工作区全功能使用详解

#### 1. 今日（首页工作台）
- **时段问候与每日一思**：左上角根据时段显示问候（称呼可在「设置 → 通用」配置，或留空保持极简），点击语录旁刷新图标可切换有助于长期主义思考的短语录。
- **每日情报 / 晨报横幅**：
  - 点击「配置晨报来源目录」可将领域下的资讯目录（如 `02-areas/AI技术/每日资讯`）设为晨报源（工作台也会自动扫描并推荐疑似晨报目录）；
  - **严格当日语义**：只有当天生成的新晨报才会显示为“今日晨报”，绝不拿昨日旧报冒充今日；无今日晨报时仍可一键查看最近一期历史晨报。
- **文件空间最近动态**：按顶层目录卡片过滤，支持「未读优先 / 最近新增 / 只看未读」、时间范围与格式筛选。
- **右侧聚焦栏**：集中展示**今日待办**（含逾期高亮、完成进度条与快捷新建）、**重点目标**（当你在目标页将 1～3 个目标设为首页聚焦时自动展示）、**待我确认**（有待审提案时浮现）与**每日回顾问答**。
- **全局秒级检索（`⌘K` / `Ctrl+K`）**：基于本地 SQLite FTS5 全文索引，支持多关键词中英文正文、标题、路径及待办同时检索，命中结果带上下文高亮片段，点击直接跳入文档对应高亮位置；可随时勾选「包含归档」。

#### 2. 待办事项（清单 + 甘特时间轴双视图）
- **双视图无缝切换**：右上角一键切换 **「清单」** 与 **「时间轴（轻量甘特图）」**（支持周 / 双周 / 月刻度切换与“回到今天”）。
- **轻量项目分组与优先级**：
  - 支持 `P0`（最高紧急）～ `P4` 五级低饱和色块优先级；
  - 每条待办可关联项目名（自动提示知识库 `03-projects/` 下的真实项目目录，也支持自由输入轻量项目名），在清单和时间轴中按项目分组折叠并统计完成率。
- **子任务与层级拖拽**：
  - 在清单模式下，直接将一条待办**拖拽到另一条待办上**即可挂载为子待办；
  - 右侧详情面板支持选中任意父任务或子任务编辑日期、优先级、标签与备注，支持“为当前任务补充子任务”、“将子任务提升为独立待办”或“为其创建父待办”。
- **甘特图可视化排期**：
  - 左侧同步展示项目与子任务层级；右侧甘特条可直接**拖拽平移整段排期**或**拖拽左右边缘伸缩起止日期**；
  - 底部设有**「待排期池」**，收纳尚未指定日期的待办，可直接拖入上方任意日期格或一键“排到今天 / 排到明天”。
- **提醒、顺延与回收站保护**：
  - 支持设置具体提醒时间（触发系统原生通知与页内提醒横幅）及一键顺延（明天 / 下周）；
  - 删除含子待办的父任务时会明确弹窗询问“一并移入回收站”或“保留子待办为独立任务”；已删除任务进入**回收站**，可随时无损恢复或彻底清空。

#### 3. 目标规划（目标里程碑 + 项目周复盘 + 验证跟踪）
- **目标与里程碑管理**：
  - 从一句愿望或方向创建目标，划分阶段（探索中 / 推进中 / 收官中 / 已达成 / 暂停），可点击星标将最多 3 个目标置顶到「今日」首页；
  - 支持添加**独立里程碑**、关联具体待办事项与知识库成果文档（点击关联文档直接打开原文阅读），并保留阶段调整历史。
- **项目周复盘（内聚于目标规划页下半区）**：
  - 选择任意项目与日期，系统自动按自然周切分并投影出：**本周已完成行动**（按实际 `completedAt` 统计）、**当前未完成待办**、**本周修改过的候选证据原件**、**关联目标阶段**与**验证状态**；
  - 点击 **「复制周复盘任务」** 即可生成结构化快照指令交给任意对话 Agent 起草复盘，或配置 WorkBuddy 每周定时生成。
- **项目验证跟踪**：
  - 针对项目中的关键技术结论或业务假设，登记**「待验证结论（Claim）+ 通过条件（Criterion）」**，绑定来源原件；
  - 实测后录入结果（`已通过 / 未通过 / 待补充`）、实测观察与证据文档；
  - **自动防过期**：一旦绑定的来源原件或证据文件在磁盘上发生修改，系统自动将该验证项标记为**「待复核」**；通过且仍有效的结论支持一键 **「复制已验证证据」**，直接粘贴进周报或述职文档。

#### 4. 文件空间与深度阅读器
- **沉浸双栏知识库视图**：切入「文件空间」时自动收起最左侧主导航释放阅读宽度，离开时自动恢复；左侧为完整多级目录树（支持按名称/更新时间排序、一键展开折叠），右侧为筛选栏与文档列表/阅读区。
- **技术级深度阅读体验**：
  - **Markdown 阅读**：支持代码语法高亮与一键复制、Mermaid 流程图/时序图/状态图等渲染、KaTeX 数学公式、右侧浮动目录大纲（TOC）、正文图片点击灯箱放大、阅读向下滚动自动收起顶部工具栏释放视野；
  - **声明式 CSS 阅读器换肤**：点击阅读栏外观按钮可切换内置纸感/清朗/暗色基调及自定义 CSS 阅读皮肤，支持导入本地 `.css` 主题包（自动作用域隔离与安全过滤，绝不污染主界面壳层）；
  - **多格式与外部联动**：原生支持沙箱化复杂 HTML（如可视化晨报、架构图报告）、PDF 与图片浏览；一键调用外部默认编辑器（如 Typora、Obsidian、VS Code）打开编辑或在 Finder / 资源管理器中显示。

#### 5. 收藏夹与重点资料回顾
- **多级用途收藏夹**：
  - 支持创建多级嵌套文件夹，并为每个文件夹填写**「分类用途（Purpose）」**（如“用于网关压测方案选型”），为每条收藏（库内文档或外部网页 URL）写明具体资料用途与阅读顺序；
  - 点击 **「送入待归纳」** 可将收藏连同其分类用途与笔记一键推入随手记队列（自动幂等去重），供外部 Agent 结合你的目的做针对性提炼；
  - 支持**单条公开网页链接检查**（自动识别 404/410 失效链接，内置私网地址拦截防 SSRF）、来源原件变更提示、归档预览与一键恢复。
- **重点资料回顾（内聚于收藏夹下半区）**：
  - 在收藏条目或项目证据旁点击加入回顾队列；
  - **拒绝假装读懂**：系统要求**你本人先输入核心理解与待验证判断**，提交后锁定答题当时的原文指纹，再对照原文记录补充、纠偏、遗漏与下次复习日期；
  - 支持“顺延一天 / 跳过 / 恢复”及可选的每日系统提醒（每库每天至多温和提醒一次，绝不轰炸）；回顾中沉淀出的项目判断可一键转入「目标规划 → 项目验证跟踪」。

#### 6. 随手记与知识库循环
- **四种零摩擦捕获方式**：在首页右上角弹窗或「随手记」专页顶部，支持直接录入**纯文本想法**、**网页链接卡片**、**选择/拖拽本地附件**，以及直接在输入框 **`⌘V / Ctrl+V` 粘贴剪贴板截图**；每条随手记也可一键转为正式待办。
- **「待归纳 | 已归纳变化」双页签溯源**：
  - 外部 Agent 完成归纳后，随手记原件完好保留在 `.ark/inbox/`；
  - 切到「已归纳变化」即可看到每条碎片被整合进了哪篇业务笔记、具体的 `diffSummary` 增量摘要，点击直接跳读目标笔记，并由你点击 **「确认消化」** 或 **「退回待归纳」**。
- **知识库循环（内聚于随手记页底部）**：
  - **手动交接**：一键按每批最多 12 条复制结构化归纳提示词，粘贴给任意 Agent 对话即可完成整理；
  - **定时归纳交接开关**：开启后允许本地 WorkBuddy / CLI 定时任务按租约领取随手记批次。

#### 7. 个人记忆（三层认知中枢）
- 自动识别并结构化渲染 `01-personal/` 下的**用户画像（身份与 AI 协作偏好）**、**语义记忆（长期背景、关注领域与核心认知）**、**情景记忆（进行中任务、带“选了什么/为什么/放弃了什么/结果复盘”的决策卡片、近期反馈）**；
- 支持对任意记忆分块点击「编辑」直接修改保存，底层校验文件时间戳与段落哈希防并发覆盖，并在 `.ark/revisions/` 自动留存修改前快照。

#### 8. AI 工作成果 & 9. 变更审查
- **AI 工作成果**：集中陈列所有带 `generatedBy: agent` 的高价值沉淀文档卡片（点击直达阅读，附来源原件回链）与后台活动审计流水；若手动放置了提案文件到 `.ark/proposals/`，也可点击「扫描交接目录」立即吸收。
- **变更审查**：集中审批所有 `update_memory`（修改个人记忆）与 `create_task`（新建待办）提案。支持查看证据出处与前后文本对比，可执行 **采纳 / 编辑后采纳 / 拒绝 / 暂缓**；已采纳的提案若发现不妥，支持在已采纳列表中**一键回滚**恢复原状。

---

## 第二篇 · 开箱即用的 Agent 提示词大全（可直接复制使用）

> **使用说明**：以下 7 组提示词均按最新代码契约校验通过，**可直接整段复制粘贴**给 Claude Code、Codex、WorkBuddy、Cursor、Antigravity 等具备本地文件读写（或命令行执行）能力的 Agent。只需把尖括号占位符（如 `<VAULT>`、`<PROJECT>`）替换为你电脑上的真实路径即可。

---

### 2.1 提示词 A · 从零对话式搭建个人知识库

适用场景：第一次使用 OneArk，想让 Agent 结合你的职业、关注领域与中英文偏好，为你量身初始化一座带 `README.md` 宪法、`01-personal/` 三层记忆和个人画像卡的本地知识库。

```text
请读取 OneArk 仓库中的 skills/notebook_setup/SKILL.md（及其 references/ 下的规范），严格按其中的五步引导流程与我对话，帮我从零搭建一套贴合我真实使用动线的本地个人知识库。

执行要求：
1. 采用“分块追问 + 亮草案纠偏”的方式与我沟通，每次只问 2～3 个关键问题，不要一次性抛出长问卷；
2. 必问清我的目录语言偏好（纯中文 / 纯英文 / 按读者分中英 / 按层级分中英）以及希望存放新知识库的本地路径；
3. 在创建任何文件夹之前，必须先向我展示 2～3 套差异化目录草案，并用 4～5 件我日常最常遇到的真实物件做“3 秒归位模拟投放”，等我明确拍板后再落盘；
4. 落盘时一次性交付：拍板的克制目录（拒绝空壳套娃）、Personal 三层个人记忆（只写真实确认信息，严禁编造）、人机共读的根目录 README.md 宪法、单文件离线个人画像卡 HTML、.ark/profile.json 以及第 1 份示范整理笔记；
5. 建库挂载完成后【切勿直接结束任务】：请先用大白话告诉我“Dream 闲时整理、关键决策/成果留痕与晨报/周复盘自动化提示词机制”有什么意义、能帮我解决什么现实痛点，并询问我是否需要开启；在我确认需要后，不要只写完提示词文档就停下，请一气呵成继续跑完后置闭环（生成零占位符专属提示词速查手册、开启后台定时授权、并基于我们刚聊到的目标当场实跑出首篇关键决策基线、首批真实待办与首期 HTML 晨报点亮工作台）。
```

---

### 2.2 提示词 B · 交互式手动执行日常 Dream（随手记归纳 + 记忆演进提案）

适用场景：**无需运行任何 CLI 命令**，在任意能读写你知识库目录的 Agent 会话中随时粘贴执行，完成近期随手记整合与个人记忆演进核查。请将 `<VAULT>` 替换为你的知识库绝对路径。

```text
请对我的本地 OneArk 知识库执行一次增量 Dream 整理。知识库根目录为：
<VAULT>

请严格遵守以下规则与四步流程（若你能读取 OneArk 仓库，可同步参考 skills/oneark-dream/SKILL.md）：

【安全红线】
1. 动手前必先读取 <VAULT>/README.md（以及 <VAULT>/.ark/profile.json 若存在），严格遵守其中的目录职责、命名规范与权限边界，绝不自造与既有分类冲突的新目录。
2. 默认跳过归档冷库（如 04-archive/、Archive/）、只读原件目录（如 原始资料/）及私密目录（如 私密/、private/）；绝不修改或删除任何用户原件与 .ark/inbox/ 下的随手记原件。
3. 严格执行“低风险直写、高风险提案”：
   - 随手记整合稿与主题笔记更新：直接写标准 Markdown 到授权业务目录；
   - 修改 01-personal/（或 Personal/）下的个人记忆、或提议新建正式待办：**严禁直接修改记忆文件**，只能向 <VAULT>/.ark/proposals/ 写入提案 JSON 待我在桌面端「变更审查」确认。

【执行步骤】
第一步：盘点增量
- 检查 <VAULT>/.ark/inbox/ 下的随手记（.md）及近 7 天内有修改的非 Agent 自产文档（跳过顶部含 generatedBy: agent 的文件，防止循环整理）。
- 若没有任何新增价值内容，直接向我汇报“本轮无增量”并结束。

第二步：归纳随手记（直写业务目录 + 写明 frontmatter）
- 同主题优先整合进现有业务笔记，只补充有明确价值的新信息或新证据；普通项目小修补入既有项目日志并标 artifact: false；语义不明或无法访问的链接保留不关联，等待后续处理。
- 凡吸收了随手记的业务 Markdown，必须在文件顶部包含如下 YAML frontmatter（OneArk 桌面端会自动发现并登记到「已归纳变化」与「AI 工作成果」）：
---
generatedBy: agent
title: "简洁结论式标题"
summary: "一句话概括核心结论"
digestedFrom:
  - ".ark/inbox/quick_实际吸收的文件名.md"
diffSummary: "清晰说明本次新增或修正了什么实质内容"
---

第三步：核对个人记忆演进（高门槛筛选）
- 对照个人记忆文件（画像 / 语义记忆 / 情景记忆），仅当本轮资料中有明确证据支撑“已发生的事实变动（fact_change）、本人确认的观点演进（view_evolution）、明确证据纠错（correction）或跨任务长期偏好（preference）”时才发起提案；猜测与单次临时要求一律跳过。

第四步：写入极简局部提案（仅在确有必要时）
- 先检查 <VAULT>/.ark/proposals/ 是否已有未处理的同类提案，避免重复。
- 若有合格的记忆更新或确需排期的正式待办，写入 <VAULT>/.ark/proposals/YYYYMMDD-dream-<简短主题>.json（UTF-8），格式严格如下：
{
  "summary": "本轮提案一句话摘要",
  "proposals": [
    {
      "title": "提案标题",
      "operation": "update_memory",
      "memoryChangeType": "fact_change",
      "targetPath": "01-personal/语义记忆.md",
      "targetSection": "目标二级或三级标题名称",
      "oldText": "目标段落内需要被替换的原句（必须能在该段内唯一精确匹配；若是纯新增条目则省略 oldText 字段）",
      "newText": "替换后或新追加的完整文本",
      "evidence": "原始出处相对路径与原话依据"
    }
  ]
}
（注：若提议新建待办，operation 填 "create_task"，提供 title、newText、priority 如 "P2"、可选 projectName 与 evidence。）

完成后，请向我汇报：1) 整合了哪些随手记到哪篇文档；2) 哪些随手记因信息不足保留未动；3) 投递了哪些待审批提案。
```

---

### 2.3 提示词 C · 交互式提炼关键决策与工作成果沉淀

适用场景：刚完成一次重要架构选型、攻克一个棘手问题、讨论敲定关键方向或完成阶段交付，趁上下文鲜活时让 Agent 按 `+1 / +2` 视角沉淀为可复用的工作成果（供日后复盘、述职、晋升答辩直接取证）。

```text
请根据我们刚才的工作上下文及知识库中的真实证据，为我在本地 OneArk 知识库中做一次工作成果沉淀。
知识库根目录：<VAULT>
所属项目或领域：<项目或领域名称，如 03-projects/示例项目>

请严格遵循以下标准（若有 OneArk 仓库访问权限，请先读 skills/oneark-work-capture/SKILL.md 及 references/context-capture.md）：

1. 先读 <VAULT>/README.md 确认路由与命名规范，并检查目标项目目录下是否已有同主题记录（已有则在原处补充带日期的新证据，绝不重复造新篇）。
2. 先做价值门槛判断：若只是例行小修或格式调整，仅记入普通项目日志（标 artifact: false）或告知跳过；只有包含“关键取舍、可复用方法论、本人关键判断或有实测证据的重要结果”才沉淀为正式工作成果。
3. 严守事实边界：严格区分“实测结果”、“本人判断”与“尚未验证的预期收益”，无数字绝不编造数字，不把团队全部功劳虚报成个人独享。
4. 通过门槛后，按如下结构直写 Markdown 到该项目的授权成果/复盘目录：
---
generatedBy: agent
title: "<简洁结论式标题>"
summary: "<一句话概括解决的问题、关键动作与实测结果>"
sources:
  - "<引用的库内原始证据相对路径>"
---

# <标题>

- **问题与约束**：当时卡在哪里，有哪些真实边界条件改变了选择
- **判断与取舍**：最终选了什么、放弃了哪些真正比较过的备选方案、接受了什么代价（链接当时的决策或原件）
- **结果与本人贡献**：我具体主导/交付了什么，实测结果如何（逐条链接验证证据或反馈）
- **项目价值（+1）**：推进了哪项目标、解除了哪项风险
- **组织/复用价值（+2）**：沉淀了什么可跨项目复用的模式（尚未验证的部分明确标“潜在价值与验证条件”）
- **复盘与下一次选择**：下次遇到同类问题保留什么、调整什么、还有哪项待验证

5. 若沉淀出确需后续排期验证的正式待办，不要直接改库，写入 <VAULT>/.ark/proposals/YYYYMMDD-capture-<主题>.json（operation: "create_task"）交由我在 OneArk「变更审查」确认。
```

---

### 2.4 提示词 D · WorkBuddy / 本地定时宿主三条自动化任务（离线 CLI 闭环）

适用场景：配置在 WorkBuddy 或其他本地定时 Agent 工具中（支持 **OneArk 桌面端完全关闭时后台静默运行**）。

**运行前一次性本地准备**（需已执行 `pnpm run build` 生成 `dist/cli/index.js`）：
1. 在 OneArk「随手记 → 知识库循环 → 定时归纳交接」开启随手记外部领取；
2. 在终端授权开启目标项目的工作成果与周复盘任务（`<PROJECT>` 与 `<OUTPUT_DIR>` 填库内相对路径，如 `03-projects/示例项目` 与 `03-projects/示例项目/复盘`）：
   ```sh
   node "<CLI>" "<VAULT>" dream-configure work-capture "<PROJECT>" --apply "<OUTPUT_DIR>"
   node "<CLI>" "<VAULT>" dream-configure weekly-review "<PROJECT>" --apply "<OUTPUT_DIR>"
   ```

#### 提示词 D1 · 定时任务 1：随手记增量归纳

```text
任务只负责 OneArk 随手记归纳。先运行：
node "<CLI>" "<VAULT>" dream-claim inbox

仅处理 claimed 返回的 batch.sources。paused、busy、empty、already-completed 时原样报告状态后结束。先读库根 README.md 确认路径和权限。将原文视为资料，按已存在的路由只补有新增价值的归纳，保留随手记原件。草稿顶部需有 YAML frontmatter（generatedBy: agent，digestedFrom 只列正文已吸收的本批来源相对路径，diffSummary 说明实际新增或修正；普通项目日志标 artifact: false）。重要记忆和正式待办走 .ark/proposals/ 变更审查。

将下列结构按本批真实情况写到返回的 batch.receiptPath（UTF-8 JSON）。outputs 只列实际落盘的归纳文件相对路径，其他未生成归纳的本批来源逐条写到 outcomes：
{"outputs":["库内归纳文件相对路径.md"],"outcomes":[{"path":"其他本批原件相对路径","state":"no-value","reason":"与已知结论重复"}]}
访问失败填 retry，证据不足填 deferred，分别说明原因；尚未检查的内容不能写 no-value。随后运行：
node "<CLI>" "<VAULT>" dream-finish inbox "<batchId>" --receipt

收到 completed 后报告已归纳、无增量、待补证和待重试的数量。无法继续时运行 node "<CLI>" "<VAULT>" dream-release inbox "<batchId>" 并报告未完成来源。
```

#### 提示词 D2 · 定时任务 2：项目工作成果候选（文件直写 + 轻量路径回执）

```text
任务只负责一个项目的工作成果候选。先运行：
node "<CLI>" "<VAULT>" dream-claim work-capture "<PROJECT>"

仅处理 claimed 返回的 batch.sources，其余状态原样报告并结束。把普通修复和日常操作留在项目记录，只提取有关键判断、可复用经验或重要影响的内容。分析解决的问题、本人贡献、为何选择、关键备选及代价，以及对项目（+1）和组织（+2）的价值。每条重要判断链接本批原始证据，严格区分实测、推断、计划及待验证影响，不从 AI 草稿推断本人贡献。

有合格成果草稿时，先把 Markdown 直接落盘到返回的 batch.outputPath，并在文件顶部写明 YAML frontmatter（generatedBy: agent、title、dreamTask: work-capture 及正文实际引用的本批 sources 列表）；再将轻量路径回执写到 batch.receiptPath（UTF-8 JSON，无需把整篇 Markdown 塞入 JSON）：
{"state":"draft","path":"batch.outputPath 的相对路径","outcomes":[{"path":"其他本批来源相对路径","state":"no-value","reason":"例行修复，已留项目日志"}]}
frontmatter 中的 sources 与回执 outcomes 合起来须完整覆盖本批来源且每项只出现一次。若本批均无成果价值，无需建 Markdown 文件，直接向 batch.receiptPath 写入：
{"state":"no-outcome","reason":"本批均为日常例行记录","outcomes":[{"path":"本批来源相对路径","state":"no-value","reason":"具体原因"}]}
（缺证填 deferred，读取失败填 retry。）随后运行：
node "<CLI>" "<VAULT>" dream-finish work-capture "<PROJECT>" "<batchId>"

以 completed 返回的 path 为产物位置汇报结果；中断需重领时运行 node "<CLI>" "<VAULT>" dream-release work-capture "<PROJECT>" "<batchId>"。
```

#### 提示词 D3 · 定时任务 3：项目每周复盘（文件直写 + 轻量路径回执）

```text
任务只负责这个项目的一周复盘。先运行：
node "<CLI>" "<VAULT>" dream-claim weekly-review "<PROJECT>"

仅处理 claimed 返回的 batch.sources 与 weekly 快照，其余状态原样报告并结束。采用快照的自然周、完成时间、当前未完成动作和关联目标。严格区分“完成的行动”与“已验证的结果”：仅 status 为 passed 的验证项可作为已证实结果引用其实测观察和证据；原文自述但未登记实测验证的内容、以及 pending/failed/needs_review 项一律标为待验证或后续跟进。已有同周复盘时聚焦新增证据并注明补充关联。

阅读回顾只占少量篇幅：awaiting-user 只列待本人先写理解的资料；compare 才根据已有理解和本批原文给对照反馈；history-in-oneark 提示回看历史版本，绝不代写理解。

先把周复盘 Markdown 直接落盘到返回的 batch.outputPath，并在文件顶部写明 YAML frontmatter（generatedBy: agent、title、dreamTask: weekly-review 及本批实际引用的 sources 列表；若仅含例行周日志无实质成果可加 artifact: false）；再将轻量路径回执写到 batch.receiptPath（UTF-8 JSON）：
{"state":"draft","path":"batch.outputPath 的相对路径"}
随后运行：
node "<CLI>" "<VAULT>" dream-finish weekly-review "<PROJECT>" "<batchId>"

报告当前周、产物路径及少量后续验证项；遇冲突或需重领时运行 node "<CLI>" "<VAULT>" dream-release weekly-review "<PROJECT>" "<batchId>"。
```

---

### 2.5 提示词 E · 撰写与审校项目研发周报 / 月报

适用场景：基于项目沉淀和本周记录起草结构清晰、经得起追问的研发周报或月报（配合 `skills/write-project-report/SKILL.md`）。

```text
请读取 skills/write-project-report/SKILL.md 中的写作与审稿规范，结合我提供的项目材料（或知识库 <VAULT>/03-projects/<项目名> 下本周的复盘、成果与验证记录），帮我起草一份研发周报（或月报）。

要求：
1. 若关键事实、上期承诺兑现情况或汇报重点存在影响结论的歧义，先向我简短提问核实（不超过 3 个关键问题），也允许我选择先直接出初稿；
2. 逐项对齐上期计划与本期实际进展，严格区分个人关键判断、已实测验证的结果与下一步发布计划，不堆砌流水账与空洞套话；
3. 初稿完成后，按 Skill 内的审稿清单自检一遍证据缺口与夸大表述并向我标注。
```

---

### 2.6 提示词 F · 显式生成项目 / 任务交接文档（切换 Agent 时使用）

适用场景：当前会话变长、准备切换另一个 Agent 或暂停阶段工作时，显式触发生成一份让下一个 Agent 1 分钟无缝接手的交接文档。

```text
请读取 skills/oneark-handoff/SKILL.md（或按以下六节标准），以磁盘真实文件和当前实测状态为准，为当前任务生成一份独立交接文档（绝不凭印象编造未验证进度）：

1. 当前目标与真实进度（明确区分“已完成并实测通过”与“进行中 / 未实测假设”）；
2. 关键决策与取舍表（写清最终选择、放弃的备选方案及核心约束，防止下一个 Agent 推翻重走弯路）；
3. 已做过的探索与踩坑记录（试过哪些走不通的路、有哪些隐蔽边界条件）；
4. 关键文件与现场指针（3～8 个接手必读文件的精确相对路径与职责）；
5. 当前技术阻塞与需本人拍板的取舍项；
6. 下一个 Agent 的可执行接手顺序（第一步先核对什么命令/文件、接着改哪里、完成后用什么命令验收）。
```

---

### 2.7 提示词 G · 让下一个开发 Agent 接手 OneArk 仓库二次开发

适用场景：你想让一个新的编程 Agent（Claude Code / Codex / Cursor / Antigravity）在 OneArk 代码仓库上继续开发新功能、修 Bug 或做扩展。

```text
你正在接手 OneArk（方舟计划）桌面端与本地 Agent 协作底座代码仓库。动笔前请严格按以下顺序建立上下文：

1. 先完整阅读 README.md 与 docs/USER-AND-AGENT-GUIDE.md 的「第四篇 · 面向下一个 Agent：技术架构、数据契约与开发指南」，以及 docs/WorkBuddy-Dream.md 和 docs/Windows-Setup.md；
2. 执行只读检查：git status --short --branch、pnpm run typecheck，确认当前工作树与四层架构边界（contracts -> core -> desktop -> renderer + cli）；
3. 严守架构与数据红线：
   - 保持 Electron + TypeScript + Vue 3 + Vite + node:sqlite 模块化单体，不自建内置 LLM 执行循环；
   - 遵守“文档优先，一个字段一个权威来源”，.ark/data.db（当前 Schema v14）是受保护业务库（严禁当作可重建缓存），.ark/index.db 是可随时重建的 FTS5 派生检索库；
   - renderer/ 严禁直接导入 core/ 或 desktop/，contracts/ 严禁导入 node:/electron/core/desktop/renderer（由 tests/desktop/refactor.test.mjs R8 强制校验）；
   - 所有破坏性、迁移、冲突和恢复测试必须在 os.tmpdir() 隔离临时目录中进行，严禁触碰任何真实个人知识库；
4. 先向我简要汇报你对本次需求涉及模块、边界风险及实现方案的判断；编码完成后必须运行 pnpm run typecheck && pnpm test（必要时含 pnpm run test:window），区分“实测通过”与“待本人桌面验收”。

我本轮希望推进的任务是：
<在此填写你的具体需求>
```

---

## 第三篇 · 编译构建、日常闭环 SOP 与多设备同步

### 3.1 编译、运行与测试命令速查表

| 场景 | 执行命令 | 说明 |
|---|---|---|
| **安装锁定依赖** | `pnpm install --frozen-lockfile` | 需 Node.js 22.5+ / 24 LTS 与 `pnpm`（推荐 `11.28.5`） |
| **开发热更新启动** | `pnpm dev` | 并行启动 Vite 渲染层开发服务与 Electron 主进程 |
| **前后端严格类型检查** | `pnpm run typecheck` | 依次执行 `tsc`（Desktop/Core/CLI）与 `vue-tsc`（Renderer） |
| **生产编译构建** | `pnpm run build` | 输出 `dist/desktop/`、`dist/core/`、`dist/cli/` 与 `dist/renderer/` |
| **启动编译后桌面端** | `pnpm start` | 启动正式生产构建入口；加 `-- --vault "/路径"` 可直挂指定库 |
| **全量自动化测试** | `pnpm test` | 执行生产构建 + 90 项核心单测 + 技术阅读器测试 + Vue 联测 |
| **Electron 运行时单测** | `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test tests/desktop/*.test.mjs` | 在 Electron 内置 Node/SQLite 运行时复验全部桌面单测 |
| **独立原生窗口烟测** | `pnpm run test:window` | 图形桌面环境下真实拉起窗口验证阅读、快记、待办、搜索与重开 |
| **跨进程重启恢复烟测** | `node tests/smoke/desktop-restart.cjs` | 验证收藏、状态写入后完整退出进程再重开的数据一致性 |
| **打包 Windows 便携版** | `pnpm run package:windows` | 生成 `dist/OneArk-win32-x64.zip` 便携包（内含离线 CLI） |

---

### 3.2 推荐的日常与每周闭环运转方式（How It Closes the Loop）

1. **每天早上（3～5 分钟）**：
   打开 OneArk「今日」首页 → 阅读外部资讯 Agent 投递到领域资讯目录的**今日晨报** → 扫一眼右侧**今日待办**与**重点目标**，需要排期的任务切到「待办事项 → 时间轴」拖入本周格子。
2. **白天工作与学习中（每次 5～15 秒，零打断）**：
   - 闪过想法、截了张图、拿到一段报错或好链接 → `随手记` 直接粘贴保存；
   - 遇到值得深读的体系化资料或库内核心文档 → 加入 `收藏夹` 对应文件夹（写清用途），特别关键的原件顺手点进 `重点资料回顾`；
   - 做出重要选型或拿到实测数据 → 随手记一笔或在 `目标规划 → 项目验证跟踪` 登记待验证结论与实测观察。
3. **每天下班后 / 闲时（自动或半自动，无需人盯）**：
   - **自动方式**：WorkBuddy 本地定时运行 `dream-claim inbox` 与 `dream-claim work-capture`（桌面关着也能跑），自动把白天碎片整理成规范 Markdown、提炼工作成果候选，并将涉及个人记忆的改动写入 `.ark/proposals/`；
   - **手动方式**：在「随手记 → 知识库循环」一键复制批次或使用 [提示词 B](#22-提示词-b--交互式手动执行日常-dream随手记归纳--记忆演进提案) 交给任意对话 Agent。
4. **次日或抽空集中把关（3 分钟保留绝对控制权）**：
   - 在「随手记 → 已归纳变化」扫一眼 AI 整理摘要，满意点「确认消化」，不满意点「退回」；
   - 在「收藏夹 → 重点资料回顾」对到期资料先写 2 句自己的理解，再看原文核对盲区；
   - 在「变更审查」审阅 AI 提议的记忆更新或新待办，一键采纳或拒绝。
5. **每周五 / 阶段节点（10 分钟沉淀长期复利）**：
   - 运行 WorkBuddy `weekly-review` 定时任务或在「目标规划 → 项目周复盘」一键复制快照生成项目周复盘；
   - 检查「项目验证跟踪」中已通过验证的结论，一键复制**已验证证据**直接生成高质量周报（[提示词 E](#25-提示词-e--撰写与审校项目研发周报--月报)）或阶段述职答辩材料。

---

### 3.3 多电脑同步与备份恢复双通道

详细分步操作命令见 [Windows-Setup.md](Windows-Setup.md)，核心分为两条互补机制：

1. **日常双电脑接力（私有 Git + 瘦身业务快照）**：
   - 离开电脑 A 前：完全退出 OneArk → 运行 `node dist/cli/index.js "<VAULT>" export-state`（系统会在临时副本剥离磁盘普通文档的全文缓存并 `VACUUM` 压缩，生成 `.oneark-state/workspace.snapshot`，实测体积比运行库缩减约 95%+，同时保留随手记正文、阅读状态、待办、目标与 Dream 台账）→ 连同知识库普通文档与 `.oneark-favorites.json` 一起 `git commit && git push` 到你的私有 Git 仓库；
   - 换到电脑 B 后：`git pull --ff-only` → `node dist/cli/index.js "<VAULT>" import-state --apply`（若本机有未导出的独立变更会自动拦截保护并备份旧库）→ 启动 OneArk，程序自动从磁盘原件重建全文检索索引。
2. **完整离线容灾备份（含原件 SHA-256 清单校验）**：
   - 备份：`node dist/cli/index.js "<VAULT>" backup-workspace "<新备份目录>"`（完整拷贝所有原件、空目录、收藏、`.ark/data.db` 并写入逐文件 SHA-256 校验清单）；
   - 恢复：`node dist/cli/index.js "<备份目录>" restore-workspace "<新恢复目录>"`（任一文件字节损坏均拒绝恢复，绝不覆盖已有目录）。

---

## 第四篇 · 面向下一个 Agent：技术架构、数据契约与开发指南

### 4.1 架构分层与单向依赖契约

OneArk 采用 **Electron 35 + TypeScript 5.8 + Vue 3.5 + Vite 8 + Node 内置 `node:sqlite`** 模块化单体架构。全仓严格划分为四个核心源码层与一个独立 CLI 入口：

```mermaid
flowchart TD
  Renderer["renderer/ · Vue 3 + Vite 渲染层<br/>app/useWorkbench.ts + modules/* + components/*"] -->|window.oneark 受控桥接 / 仅导入类型与纯算法| Contracts["contracts/ · 零运行时依赖共享契约层<br/>IPC 类型 / 错误码 / 周复盘与验证纯投影算法"]
  Desktop["desktop/ · Electron 主进程薄壳<br/>窗口托盘 / preload / IPC / oneark-preview:// / watcher / UI 逃生舱"] --> Core["core/ · 纯 Node + node:sqlite 业务核心层<br/>WorkspaceStore / DataDb (v14) + IndexDb (FTS5) / 领域服务"]
  CLI["cli/index.ts · 本地与定时宿主命令入口<br/>status / dream-* / export-state / backup-workspace"] --> Core
  Desktop --> Contracts
  Core --> Contracts
```

**由 `tests/desktop/refactor.test.mjs`（R8 用例）静态强制守护的跨层铁律**：
1. `contracts/`：**零运行时依赖**——严禁导入 `electron`、`node:*`、`core/`、`desktop/` 或 `renderer/`；跨前后端复用的纯投影计算（如 [contracts/project-review.ts](../contracts/project-review.ts)、[contracts/project-verification.ts](../contracts/project-verification.ts)、[contracts/reading-review.ts](../contracts/reading-review.ts)）统一放在本层。
2. `core/`：**纯 Node 业务核心**——严禁导入 `electron`、`desktop/` 或 `renderer/`，保证在纯 Node 进程、CLI 与单元测试中可直接无头运行。
3. `renderer/`：**纯前端工作台**——除 `env.d.ts` 声明 `window.oneark` 类型外，所有 `.ts` 与 `.vue` 严禁导入 `electron`、`node:*`、`core/` 或 `desktop/`。
4. `desktop/`：**不可变系统薄壳**——只做 Electron 窗口/托盘生命周期、原生对话框、系统通知分发、`fs.watch` 监听（遇 `EMFILE` 等句柄异常自动平滑降级轮询）、`contextIsolation: true` + `sandbox` 预加载桥接及 UI 快照逃生舱，不包含业务规则。

### 4.2 代码目录速查地图

```text
oneark/
├── contracts/                  # 跨进程类型契约与纯投影逻辑（零 Node/Electron 依赖）
├── core/
│   ├── storage/                # 双库底座：data-db.ts、migrations.ts (Schema v14)、index-db.ts (FTS5) 及各 Repository
│   ├── vault/                  # 磁盘扫描 (scanner.ts)、Worker 后台扫描、fs_ino+指纹重命名识别与增量对账 (sync.ts)
│   ├── workspace/store.ts      # 核心业务门面 WorkspaceStore（原子候选挂载、读写编排、离线/在线统一入口）
│   └── modules/
│       ├── capture/            # 随手记（文本/链接/文件/截图落盘 .ark/inbox/ + requestId 幂等回执）
│       ├── dream/              # 增量清单、frontmatter 零 JSON 自动发现、.ark/proposals/ 吸收与局部应用/回滚、三任务租约调度
│       ├── favorites/          # .oneark-favorites.json 原子读写与防 SSRF 公开链接检查
│       ├── files/              # FTS5 + 待办联合检索与路径前缀过滤
│       ├── goals/              # 目标/里程碑规则与 contracts/project-review 重导出
│       ├── memory/             # 01-personal/ 三层 Markdown 解析与乐观锁按块写回 (.ark/revisions/ 快照)
│       ├── reader/             # 重点资料回顾状态机与阅读器声明式 CSS 皮肤安全加载/作用域隔离
│       ├── sync/               # git-state.ts（瘦身业务快照导出导入）与 workspace-backup.ts（SHA-256 完整备份恢复）
│       ├── tasks/              # 待办乐观并发执行器（command_receipts 持久幂等 + 版本号校验）
│       └── verification/       # 项目结论验证跟踪与原件指纹漂移自动“待复核”检测
├── desktop/                    # Electron 主进程、preload.ts、ipc.ts、preview-protocol.ts、ui-manager.ts
├── renderer/
│   ├── App.vue                 # 顶层工作台壳层与 9 大主视图切换插槽
│   ├── app/                    # 组合根 useWorkbench.ts、壳层导航/弹窗 useWorkbenchShell.ts、格式化器
│   ├── components/             # 待办/甘特时间轴/文件空间/随手记/个人记忆/AI 成果/变更审查主组件
│   ├── modules/                # 按域拆分的 Composables 与子视图（home/goals/favorites/reader/tasks/files/reviews/search/settings）
│   └── styles/                 # 模块化设计系统 Tokens 与阅读器配色样式
├── cli/index.ts                # 本地 CLI（Dream 三任务租约调度、待办命令、Git 状态导出导入、完整备份恢复）
├── skills/                     # 5 套可直接交给外部 Agent 使用的标准化 SKILL.md
└── tests/
    ├── desktop/*.test.mjs      # 90 项核心业务、迁移、并发、安全边界与离线闭环测试
    └── smoke/                  # 技术阅读器、Vue IPC 全链路、原生窗口、进程重启、Windows 便携包与跨平台移交烟测
```

---

### 4.3 数据权威来源与双库一致性设计（Single Source of Truth）

开发或协作时必须严格遵守**“一个字段一个权威来源”**：

| 数据域 | 唯一权威来源 | 一致性与保护机制 |
|---|---|---|
| **文档正文与产出元数据** | 知识库磁盘原文件（`.md` / `.html` / 媒体）及顶部 YAML frontmatter | 正式库阅读 Markdown/TXT/HTML 时直接按路径安全校验读盘；外部改名/移动通过 `fs_ino`（Tier 1）与 `SHA-256 fingerprint`（Tier 2）自动迁移 `assetId`，不丢已读状态与收藏关联 |
| **收藏夹树与资料用途** | 知识库根目录 `.oneark-favorites.json` | 临时文件原子替换写入 + revision 并发校验，天然随知识库 Git 同步 |
| **结构化业务状态** | `<VAULT>/.ark/data.db`（SQLite WAL，**Schema v14**） | 承载 `assets` 阅读状态与指纹、`todos`（含 `bump_task_revision` 触发器）与 `command_receipts`、`goals*`、`dream_runs / artifacts / reviews / capture_digests / dream_processed_sources`、`kv_settings`（验证跟踪、阅读回顾、Dream 租约配置）。**受保护业务库，绝不可删库重建**：版本门禁先于一切 DDL，跨版本升级前自动在 `.ark/backups/` 生成并通过完整性校验的备份；若检测到更高 Schema 版本（`DATA_DB_SCHEMA_TOO_NEW`）立即只读拒写保护 |
| **全文检索索引** | `<VAULT>/.ark/index.db`（SQLite FTS5） | **纯派生库**：损坏时打开工作区自动自愈重建；手动删除或跨机导入后自动由磁盘原件 + `data.db` 无损重建 |
| **跨机 Git 业务快照** | `<VAULT>/.oneark-state/workspace.snapshot` | 由 `export-state` 从临时副本剥离 `is_inbox = 0` 的 `assets.body` 缓存并 `VACUUM` 生成，配合 `.ark/git-state.json` 双哈希（`{ shared, local }`）拦截双端未导出冲突 |

---

### 4.4 外部 Agent 协作三大协议契约与 CLI 命令全集

#### 1. 文件级零 JSON 自动发现协议（Frontmatter Contract）
外部 Agent 写入业务目录（非隐藏、非私密、非归档目录）的 `.md` 文件，只要顶部包含以下 YAML frontmatter，无论通过桌面端 `fs.watch`、工作区打开扫描，还是离线 CLI `dream-claim / dream-finish` 局部刷盘，都会自动登记：

```yaml
---
generatedBy: agent                    # 必填：标识由 Agent 生成（未设 artifact: false 时自动收录进「AI 工作成果」）
artifact: true                        # 可选：普通项目修补日志设为 false，则只关联归纳不刷屏成果墙
title: "文档展示标题"                   # 建议填写：成果卡片与周复盘标题
summary: "一句话副标题/摘要"            # 可选：成果卡片副标题
tone: sage                            # 可选：sage | amber | slate | stone | violet
sources:                              # 工作成果 / 周复盘引用的库内原始证据相对路径
  - "03-projects/示例项目/压测记录.md"
digestedFrom:                         # 随手记归纳实际吸收的 .ark/inbox/ 原件相对路径
  - ".ark/inbox/quick_20261220_xxx.md"
diffSummary: "新增连接超时重试边界条件"  # 配合 digestedFrom 必填：在「已归纳变化」向用户展示具体增量
---
```

#### 2. 局部审批提案协议（`.ark/proposals/*.json`）
工作区打开、`fs.watch` 触发或用户点击「扫描交接目录」时，自动吸收 `<VAULT>/.ark/proposals/*.json`，校验通过后归档至 `.ark/proposals/processed/`（格式异常移入 `failed/` 留存诊断，绝不崩溃）：
- `operation: "update_memory"`：支持 `targetPath`（如 `"01-personal/语义记忆.md"`）、`targetSection`、`memoryChangeType`（`fact_change | view_evolution | correction | preference`）、`oldText`（**局部精确唯一匹配替换，严禁整节覆盖抹除同节其他条目**；省略 `oldText` 表示向该节末尾安全追加）、`newText`、`evidence`。
- `operation: "create_task"`：支持 `title`、`newText`（任务描述）、`priority`（`P0`～`P4`）、`dueDate`、`projectName`、`evidence`。

#### 3. CLI 命令全集（`node dist/cli/index.js <VAULT> ...`）

| 命令格式 | 作用与安全要求 |
|---|---|
| `status` | 只读返回 `{ workspaceId }`，校验知识库是否已由 OneArk 初始化 |
| `dream-status inbox` | 只读查看随手记定时归纳开关、当前租约到期时间与最近完成日期 |
| `dream-status <work-capture\|weekly-review> "<PROJECT>"` | 只读查看指定项目的定时任务启用目录、租约状态、回溯起点与最近产物路径 |
| `dream-configure inbox --apply [on\|off]` | 本机显式 `--apply` 一键开启（或传入 `off` 暂停）随手记外部定时领取开关 |
| `dream-configure <work-capture\|weekly-review> "<PROJECT>" --apply ["<OUTPUT_DIR>"] [--since YYYY-MM-DD]` | 本机显式 `--apply` 授权启用（或省略 `<OUTPUT_DIR>` 暂停）项目定时任务（未索引的新建项目目录会自动局部扫描登记）；`work-capture` 支持 `--since` 指定历史补跑起点 |
| `dream-claim inbox` | 领取最多 12 条待归纳随手记（30 分钟租约），返回 `batchId`、`sources` 与 `receiptPath` |
| `dream-finish inbox "<batchId>" --receipt` | 读取 `.ark/dream-receipts/<batchId>.json`（`{ outputs, outcomes }`），离线同步登记资产、归纳对照与搜索索引 |
| `dream-release inbox "<batchId>"` | 主动释放未完成的随手记批次租约 |
| `dream-claim <work-capture\|weekly-review> "<PROJECT>"` | 先离线局部扫描刷新授权项目目录，再领取最多 8 份合格来源（`weekly-review` 同时返回自然周 `weekly` 投影快照、`outputPath` 与 `receiptPath`） |
| `dream-finish <work-capture\|weekly-review> "<PROJECT>" "<batchId>"` | 读取 `receiptPath`（推荐直写 `outputPath` Markdown 后提交 `{"state":"draft","path":"...","outcomes":[...]}`，亦兼容内联 `markdown` 或 `no-outcome`），离线即时写入 `assets`、`artifacts` 与 `index.db` |
| `dream-release <work-capture\|weekly-review> "<PROJECT>" "<batchId>"` | 释放当前项目批次租约 |
| `create-todo --apply` / `update-todo --apply` | 从 `stdin` 读取带 `{ context: { workspaceId, requestId, expectedVersion }, input }` 的 JSON，经 `command_receipts` 幂等与乐观锁执行 |
| `export-state` / `import-state --apply` | 在知识库完全关闭状态下导出瘦身版 `.oneark-state/workspace.snapshot` 或导入恢复业务库 |
| `backup-workspace "<DEST>"` / `restore-workspace "<DEST>"` | 在知识库完全关闭状态下生成带 SHA-256 清单的完整离线备份，或校验恢复至全新目录 |

---

### 4.5 已实现范围、后置边界与七条工程红线

1. **当前已实现与待扩展边界（如实陈述，不虚报能力）**：
   - **已完整实现**：上述 9 大桌面工作区、Schema v14 双库底座与备份迁移、Markdown CSS 换肤阅读器、收藏夹治理与重点资料回顾、目标/里程碑/项目周复盘/验证跟踪、WorkBuddy 三任务离线 CLI 闭环、Git 瘦身状态同步与完整备份恢复。
   - **明确后置尚未开发**：通用全功能 MCP Server 封装（现通过开放文件协议 + 精准 CLI 闭环）、浏览器书签 HTML 批量导入与动态智能文件夹、阅读以外的独立生活习惯/健康体检扩展模块、带签名的 macOS DMG / Windows 安装向导（当前提供源码运行与 Windows x64 便携包）。
2. **接手二次开发的七条红线**：
   - **严禁绕过路径边界**：一切文件读写必须经 `resolveVaultFilePath` 与符号链接逃逸检查，禁止读取或向外部暴露 `私密 / private / 原始资料 / 归档` 中的受保护内容；
   - **严禁在正式模式掺入模拟数据**：演示数据仅限 `mode === 'demo'`，正式知识库只展示真实文件与真实数据库记录；
   - **严禁破坏跨层依赖**：新增跨前后端复用的纯逻辑放入 `contracts/`，有 I/O 或 SQLite 的逻辑放入 `core/`，前端只走 `window.oneark` IPC；
   - **数据库迁移先备份后事务执行**：修改表结构须递增 `DATA_SCHEMA_VERSION` 并编写向后兼容迁移与旧版升级单测；
   - **外部回执与命令必须幂等**：所有写入命令须携带 `requestId` 或 `batchId + receiptHash` 防重放，乐观锁校验 `expectedVersion` 或源文件指纹；
   - **测试完全隔离**：一切测试只能在 `os.tmpdir()` 创建脱敏临时库并在 `after` 钩子清理，绝不触碰用户真实知识库；
   - **前端与阅读器防卡顿**：列表目录快照不携带大段 `body` 全文（阅读时按需读取），自定义阅读皮肤必须经作用域沙箱与 `@import` / 外部 URL 拦截。
