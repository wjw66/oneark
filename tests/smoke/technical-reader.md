---
date: 2026-12-16
tags: [RAG, 系统设计]
---
# 一次检索，如何回到原文？

用户问「网关的 P99 延迟为什么升高？」如果一份报告同时记录了压测和线上指标，直接匹配 **P99** 容易混淆统计范围。下面沿着一次查询，看看证据如何从索引回到原文。

## 01　先判断证据够不够

```mermaid
flowchart TD
  Q["用户提问"] --> A["提取时间与业务线"]
  A --> B["关键词检索"]
  A --> C["语义检索"]
  B --> D["合并与重排"]
  C --> D
  D --> E{"证据充分？"}
  E -->|是| F["回答并标注出处"]
  E -->|否| G["请用户补充范围"]
```

> 衡量一次检索有没有用，可以看读者能否从结论直接回到原文，独立核对统计口径。

## 02　服务边界与数据流

原件存储和索引各有分工。检索服务用索引缩小范围，再按文档标识和页码读取证据。

```mermaid
architecture-beta
  group read(cloud)[Search]
  service gateway(internet)[Gateway]
  service query(server)[Query] in read
  service index(database)[Index] in read
  service docs(disk)[Documents] in read
  gateway:R --> L:query
  query:R --> L:index
  query:B --> T:docs
```

### 写入路径

下面把解析、切分和两路索引放在同一张横向图里。重建索引时仍然保留原件与页码。

```mermaid
flowchart LR
  A["原始报告"] --> B["版面与表格解析"]
  subgraph S["内容处理"]
    B --> C["保留标题和页码"]
    C --> D["按语义分段"]
  end
  subgraph I["建立索引"]
    D --> E["生成向量"]
    E --> F[("向量库")]
    D --> G[("全文索引")]
  end
  F --> H["候选片段"]
  G --> H
```

## 03　请求如何并行

```mermaid
sequenceDiagram
  autonumber
  actor R as 读者
  participant Q as 查询服务
  participant K as 全文索引
  participant V as 向量库
  participant D as 原件库
  R->>Q: 查询线上网关延迟
  activate Q
  par 按字段筛选
    Q->>K: 业务线与时间范围
    K-->>Q: 标题与正文命中
  and 按语义检索
    Q->>V: 检索问题向量
    V-->>Q: 相似片段
  end
  Note over Q,V: 按文档与段落标识去重
  alt 有可靠出处
    Q->>D: 校验原始页码
    D-->>Q: 段落和相邻上下文
    Q-->>R: 结论与引用
  else 证据不足
    Q-->>R: 请求补充信息
  end
  deactivate Q
```

## 04　保留可核对的引用

只展示能定位到原件的片段。如果同一段被两路索引同时召回，按 `docId` 和 `offset` 去重，保留分数更高的一条。

```ts title="evidence.ts" {5-6,9}
type Hit = { docId: string; page: number; offset: number; score: number };

function merge(hits: Hit[]) {
  const unique = new Map<string, Hit>();
  for (const hit of hits) {
    if (hit.page < 1) continue;
    const key = [hit.docId, hit.offset].join("/");
    const prev = unique.get(key);
    if (!prev || hit.score > prev.score) unique.set(key, hit);
  }
  return [...unique.values()].sort((a, b) => b.score - a.score);
}
```

### 长行与多行注释

```sql title="evidence.sql" {4}
 /* 保留原文页码
    同一统计周期只读取线上数据 */
 SELECT doc_id, page_no, section_title, paragraph_offset, excerpt
 FROM evidence WHERE service = 'gateway' AND environment = 'production' AND metric = 'p99_latency' AND report_date BETWEEN '2026-10-01' AND '2026-12-01'
 ORDER BY report_date DESC;
```

| 核对项 | 原文位置 | 用途 |
| --- | ---: | --- |
| 统计范围 | 18 | 排除压测流量 |
| 时间窗口 | 23 | 对齐变更时间 |
| 延迟分布 | 42 | 核对 P99 |

## 05　长代码与目录树

```python title="references.py"
from dataclasses import dataclass
from typing import Iterable


@dataclass(frozen=True)
class Evidence:
    document: str
    page: int
    excerpt: str
    score: float


def select_sources(
    candidates: Iterable[Evidence],
    limit: int = 5,
) -> list[Evidence]:
    """同一页的重复结果只保留最佳片段。"""
    by_page = {}
    for item in candidates:
        if not item.excerpt.strip():
            continue
        if item.page < 1:
            continue
        key = (item.document, item.page)
        best = by_page.get(key)
        if best is None or item.score > best.score:
            by_page[key] = item

    return sorted(
        by_page.values(),
        key=lambda item: item.score,
        reverse=True,
    )[:limit]
```

```text
report/
├── source/
│   └── gateway.pdf
└── derived/
    ├── paragraphs.json
    └── references.json
```

## 06　语法诊断示例

以下示例故意遗漏右方括号。对照下一张图，可以检查局部错误是否影响后续阅读。

```mermaid
flowchart LR
  A[检索] --> B[核对原文
```

```mermaid
flowchart LR
  A[检索] --> B[核对原文] --> C[引用]
```

> [!TIP]
> 原始文档、页码和引用片段同时保留，读者才有机会判断回答是否准确。

## 07　交付前核对

- [ ] **核对统计口径**，确认原文中的时间、业务线和环境与回答一致，避免将压测数据和线上数据放在同一组里比较。
- [x] **核对引用页码**，确保每一条引用都能回到原文。
- [ ] 补充待查内容
  - [x] 整理缺失字段
  - [ ] 对照原始报告
