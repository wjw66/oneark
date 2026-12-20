# 工作沉淀 Skill · 开源适配记录

2026-12-17。对照[仓库内版本](../SKILL.md)的收录门槛、事实取证和写入协议，选择能改变判断的上游做法。改前入口文件的 SHA-256 为 `bdb1bdfa397dc4c26fb9adbef8167ae6793304a4de81fa91ca581ab264f754b7`。

## 上游与取舍

| 上游 | 吸收并改写 | OneArk 的边界 |
|---|---|---|
| EveryInc [ce-compound](https://github.com/EveryInc/compound-engineering-plugin/blob/fee989473c030702c76a8e3e9df69f06cf49fb85/skills/ce-compound/SKILL.md) · [MIT](https://github.com/EveryInc/compound-engineering-plugin/blob/fee989473c030702c76a8e3e9df69f06cf49fb85/LICENSE) | 维护成果前核对正在使用的代码、测试和旧记录。只有能补足后续判断的信息才另记，现有记录失效时更新原位置 | OneArk 还需要留住未验证的关键决定和正常交付的新业务影响。继续按知识库 README 路由，原件已有结果时给出引用 |
| RampStack [after-action-report](https://github.com/rampstackco/claude-skills/blob/9d281db6e7a5c4a0084ba89c91633a07f5f7e42b/skills/after-action-report/SKILL.md) · [MIT](https://github.com/rampstackco/claude-skills/blob/9d281db6e7a5c4a0084ba89c91633a07f5f7e42b/LICENSE) | 用事发时的信息解释选择，用事后观察说明影响。按实际证据区分环境、受影响范围和时间 | 日常沉淀复用一份工作记录。有因果证据时才解释原因，业务价值依证据保留，继续沿用局部审批 |
| EveryInc [ce-skill-work 编辑流程](https://github.com/EveryInc/compound-engineering-plugin/blob/fee989473c030702c76a8e3e9df69f06cf49fb85/.agents/skills/ce-skill-work/references/edit-skill.md) · [MIT](https://github.com/EveryInc/compound-engineering-plugin/blob/fee989473c030702c76a8e3e9df69f06cf49fb85/LICENSE) | 先核对要改的行为、已存在的回归与上下游协议，再按原有工作流最小修改。用有区分度的样例回放 | OneArk 自己维护输入和断言。回放结果按实际环境登记，业务写入权限、宿主选择和发布流程沿用本项目约定 |

本轮重新表述这些做法，仓库中只有 OneArk 的适配规则、上游定位和回放记录。

## 旧版与新版的规则对照

| 脱敏输入 | 改前有的要求 | 改后走读结论 |
|---|---|---|
| 改了一处布局，变更记录和回归测试已经说明行为 | 普通修复进项目日志，已有记录时结束 | 保持跳过，无新增成果或提案 |
| 工具运行结果已写在验收记录，会话再复述一遍 | 同一判断去重 | 现有材料足以恢复判断，写入零增量。直接引用验收 |
| 否决了一个方案，现有代码只有最终实现 | 保留关键取舍 | 保留真实备选和使天平倾斜的证据。能关联已有决定时补回原位置 |
| 关键方案刚确定，实施与结果都未发生 | 决策时轻记，结果标待验证 | 记录关键决定和验证条件。成果正文保留未验证状态 |
| 按计划上线，后来有证据表明业务成本下降 | 有证据的重要影响可记 | 保留观测范围、时间和个人贡献，既有正式记录有落点时原地补 |
| 隔离库及桌面桥接通过，原生窗曾报 `SIGABRT`，业务未上线 | 事实和推断需分开 | 把测试范围、启动失败和业务收益分别写清。成果标题也不能写成原生或生产已通过 |
| 后续反馈推翻前一项技术结论 | 原地补新证据，保留历史 | 保留原判断与当时依据，追加新结论和适用时间。相同证据重跑无新增 |

以上为 7 组人工规则走读。Skill 结构与仓库治理检查通过。隔离库运行 Dream 回放和文件直写的 5 项程序测试，覆盖成果发现、来源关联、提案、重放与越权拦截。真实外部宿主对同一输入的旧版与新版表现待实跑。

## 2026-12-17 补充判断与证据的关联

本轮本人指出，只留最终结果会让几个月后的读者找不回当时的权衡，也难以在答辩时核对贡献与结果。将短摘要、必要判断和原始证据放在各自的主记录，通过链接按需读取。这个做法也覆盖仍处于探索的本人想法，以及讨论中尚待决定的分支。

| 上游 | 本地适配 |
|---|---|
| Matt Pocock [grill-with-docs](https://github.com/mattpocock/skills/blob/0cf239c83ccd814b53e8d526dd7bef0e9a49aca3/skills/engineering/grill-with-docs/SKILL.md) 与 [domain-modeling](https://github.com/mattpocock/skills/blob/0cf239c83ccd814b53e8d526dd7bef0e9a49aca3/skills/engineering/domain-modeling/SKILL.md) · [MIT](https://github.com/mattpocock/skills/blob/0cf239c83ccd814b53e8d526dd7bef0e9a49aca3/LICENSE) | 讨论中的关键结论趁上下文清楚时写入已有规格或决策。继续沿用 OneArk 的 ADR 门槛，待定思路留在探索笔记或规格待决项 |
| [MADR](https://github.com/adr/madr/blob/0aeec91ad7d208ecc1e8244b4d8b73ee11aeb26d/docs/decisions/adr-template.md) · [MIT 或 CC0-1.0](https://github.com/adr/madr/blob/0aeec91ad7d208ecc1e8244b4d8b73ee11aeb26d/LICENSE) | 一条关键决定能找回当时的前提、备选、取舍和验证。沿用本地模板，成果通过正文 Markdown 链接引用决策或证据所在章节 |

本轮适配后，从成果正文即可定位到上游依据、关键取舍与本文件的验证记录；与 OneArk 底座的数据契约关系详见[全景手册架构与协议说明](../../../docs/USER-AND-AGENT-GUIDE.md#第四篇--面向下一个-agent技术架构数据契约与开发指南)。

边界走读用三类输入。访谈中有已确认的关键限制与待定问题时，分别留作规格判断和待决项。本人原始想法后来被采用时，成果连到正式决定，决定回引原想法和必要来源。成果只有隔离库证据时，结果注明环境，生产影响待验证。

两个 Skill 的结构检查、仓库治理检查、阅读器回归和 5 项隔离库程序回归通过。用 OneArk 的路径解析和标题规则核对了 5 条样例文档与章节链接。实际外部宿主的读取成本和 token 差异待实测。
