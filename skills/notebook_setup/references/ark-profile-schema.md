# `.ark/profile.json` 极简生长契约

`setup` 建库完成后，必须在用户知识库根目录静默生成 `.ark/profile.json`。

它的唯一作用是：**配合根目录 `README.md`（自然语言宪法），向未来的任何能力（每日晨报、日常捕获、夜间整理、极薄本地小服务、零构建成长工作台、对话式提示词升级）提供结构化、机器可读的真实路径与偏好映射，无需写死任何固定目录名。**

---

## 字段结构（干净、无重叠、可扩展）

```json
{
  "schema_version": 2,
  "created_at": "2026-11-30",
  "owner": {
    "name": "用户的称呼",
    "identity": "行业、职业与核心身份简述",
    "goals_90d": [
      "未来 3 个月核心目标 1",
      "未来 3 个月核心目标 2"
    ],
    "ai_output_style": "简洁务实 / 详尽严谨等具体输出与协作偏好",
    "daily_interests": [
      "用户每日/每周想追踪的资讯方向 1",
      "用户每日/每周想追踪的资讯方向 2"
    ]
  },
  "style": {
    "dir_lang": "zh | en | mixed-audience | mixed-layer",
    "naming_rule": "一句话说明实际命名口径（如：人常看的目录用中文，AI 维护的机制目录与索引统一用英文首字母大写）",
    "theme": "editorial | paper | study-dark",
    "methodology": "custom | para | llm-wiki"
  },
  "personal": {
    "root": "Personal",
    "profile": "Personal/用户画像.md",
    "semantic": "Personal/语义记忆.md",
    "episodic": "Personal/情景记忆.md"
  },
  "areas": [
    {
      "name": "领域名称（如 职业深耕 / 投资理财 / 健康生活）",
      "path": "Areas/职业深耕",
      "purpose": "一句话说明这个领域承载什么",
      "subdirs": [
        "仅记录实际创建的贴身子目录；尚在起步的空白领域可为 []，待内容自然增多后再按需拆分，严禁跨领域机械克隆"
      ]
    }
  ],
  "utility_folders": {
    "inbox": "总收件箱目录相对路径（若按领域分放或无则填 null）",
    "briefs": "每日关注/晨报目录相对路径（若按领域分放或无则填 null）",
    "archive": "冷库归档目录相对路径（如 Archive 或 归档；若用户暂不启用则填 null）",
    "custom": [
      {
        "path": "其他独立顶层目录相对路径（如 Projects / Resources）",
        "purpose": "一句话说明唯一职责（确保不与 areas 职责重叠）"
      }
    ]
  },
  "memory_routing": "清晰写明情景记忆、Areas 与其他顶层目录之间的唯一写入归属规则，确保同一件事只写一份",
  "key_files": {
    "readme": "README.md",
    "profile_card": "个人画像卡.html",
    "starter_note": "首份示范整理笔记的相对路径"
  },
  "source_folders_scanned": [
    "建库时只读扫描过的外部已有资料路径（可选）"
  ],
  "installed_capabilities": [
    "setup"
  ]
}
```

---

## 填写约定

1. **路径语言与命名卫生完全一致**：除根目录统一保留 `README.md` 外，`personal`、`areas`、`utility_folders`、`key_files` 中的全部路径必须写**相对于知识库根目录的实际路径**，严格匹配 `style.dir_lang`（`zh` / `en` / `mixed-audience` / `mixed-layer`）与 `style.naming_rule`，同义目录全库只用同一名称、英文大小写风格统一，与真实磁盘路径逐字一致。
2. **`personal` 三层为必填项，且兼容未来拆目录**：`profile`、`semantic`、`episodic` 初期指向单个 `.md` 文件；未来某层变厚拆成子目录（例如 `Personal/semantic/`）时，对应字段可直接更新为目录路径。
3. **`areas` 遵守按需生长与一域一策**：已有存量或用户明确要求的领域，记录实际创建的贴身 `subdirs`；尚在起步暂无存量的空白领域允许 `subdirs` 为 `[]`，留待内容增多再由 AI 提议自然拆分；无多领域容器则 `areas` 填 `[]`。
4. **严格合法 JSON**：UTF-8 编码、无注释、无尾随逗号；无对应目录的可选字段填 `null`，空列表填 `[]`。`utility_folders.archive` 所指向的冷库目录默认不纳入 AI 日常检索，仅在显式回顾历史时读取。
5. **规范与现实永远同步**：后续任何 AI 发起目录演进或提示词升级后，必须同步更新本文件与根目录 `README.md`。
