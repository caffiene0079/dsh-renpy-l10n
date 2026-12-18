# 场景 / 触发关系图契约（所有引擎共用 · scene_graph/v1）

> **所有引擎都必须提供，不是 RPG Maker 专属。** Ren'Py 的 if/menu/jump/call 与 RPG Maker 的事件页/开关/变量/自开关/公共事件，只是同一条 `scene_graph` 的不同提取方式。文本含义取决于它“在什么条件下、从哪条路进入、前面发生了什么”，不能只按 `prev/next` 的线性顺序猜。

## 为什么必须要有

- 同一句对白可能出现在多个路线/分支；没有 `guard`/`entry_conditions` 就无法判断主语、语气、所指和时间。
- 某个场景可能是“去过某地之后才会触发”的，也可能是“选错就永远看不到”的；这些条件属于上下文，不是实现细节。
- “流程更线性”不等于没有条件：Ren'Py 的 `if`/`menu`/`jump`/`call`、持久变量同样形成分支。**不要把线性 fallback 当成真实显示关系。**
- UI 的可见性/所在屏幕/动作/状态由 `ui_context` 管（见 `ui-localization`），不混入 scene_graph；同一屏幕多个控件之间也不是剧情分支。

## 最小 JSON 结构

```json
{
  "schema": "scene_graph/v1",
  "engine": "renpy | rpgmaker-mv | rpgmaker-mz | other",
  "nodes": [
    {
      "scene_id": "scene_0123",
      "kind": "scene | ending | hub | subscene",
      "text_ids": ["1001", "1002", "1003"],
      "entry_conditions": ["always"],
      "source_refs": ["story/script.rpy:180 (label after_breakfast)"],
      "notes": ""
    }
  ],
  "edges": [
    {
      "from": "scene_0123",
      "to": "scene_0124",
      "kind": "sequence | branch | choice | jump | call | return | fallback",
      "condition": "if visited_beach and not told_mom",
      "choice_text_id": "1003",
      "source_refs": ["story/script.rpy:205"]
    }
  ],
  "variables": [
    {"name": "visited_beach", "type": "switch|variable|persistent|flag", "values": "bool"}
  ],
  "unresolved": [
    {"where": "story/script.rpy:205", "reason": "dynamic condition string; runtime state unknown"}
  ]
}
```

### 必填 / 规则

- `nodes[].scene_id` 必须能映射到 `story-text-prep` 的场景/上下文组；`text_ids` 用同 id（数字送翻 id）。不要把文本复制进图里当新 id。
- **每个节点必须有 `entry_conditions`**：确实无前提写 `["always"]`；不明说 `["unknown"]` 并在 `unresolved` 留记录；不能省略。
- **每条非纯顺序边必须带 `condition`**（可为空字符串表示无条件）；选择边带 `choice_text_id`，菜单问题与选项保持原子（选项属于父问题的 `choice_text_id`/同一组）。
- 每个节点/边必须有 `source_refs`（文件/行/label、事件 Map/Event/Page/命令索引等），便于核对。
- `variables` 记影响这些条件的开关/变量/持久状态；取值范围/语义可用注释。
- 动态条件、运行时拼装、不可达/未知分支、缺失 label/公共事件→放 `unresolved`，不得瞎猜成 `always`；交付时说明覆盖的未知项。
- 没有图的分支/场景不能作为“已确认完整”交给翻译；至少要从上游要求补齐，或用 `unknown` + `unresolved` 显式阻断。
- 图只记**关系/条件**，不要求把整段译文/全部文本复制进来；它要能跟 `text_catalog`/`line_map` 对齐（每个 scene 的 `text_ids`、每个 choice 的 `choice_text_id`）。

## 引擎提取映射（示例）

### Ren'Py（`renpy-reverse-localization`）

- `label` 或场景块的入口条件；`if` / `elif` / `else` 的 Python 条件 → 节点 `entry_conditions` / 边 `condition`；`menu` 的选项 → `choice` 边（`choice_text_id`）；`jump`/`call`/`return` → 对应边。
- `default`/`define`/`persistent`/存档变量 → `variables`；动态插值条件若无法静态求值，记 `unknown` + `unresolved`。
- 只在 `screen`/`screen` 里的 UI 文本不进这里，走 `ui_context`；`screen` 的显示条件也放在 UI 上下文里（不是 scene guard）。
- 不能只拿 `prev/next` 的线性序列代替图；AST 的 `If`/`Menu` 节点就是分支来源。

### RPG Maker MV/MZ（`rpgmaker-mv-event-graph` / `rpgmaker-mz-event-graph`）

- 地图事件的页面激活条件（switch/variable/self-switch/actor etc.）→ 节点 `entry_conditions`；`conditional branch` → `condition`；`Show Choices` → choice 边并挂 `choice_text_id`；`Jump to Label`/`Loop`/公共事件调用 → 相应边；switch/variable 修改 → `variables`。
- 多个事件页/公共事件被多个调用点调用时，合并成图时应保留调用边/调用来源，不能只留一个“入口”。

### 其他引擎

写 adapter 时按同一 schema；引擎没有显式语句可抽取时应说明覆盖在 `unresolved`，不可用“文本相邻”补条件。

## 在 `story-text-prep` 里的落点

- 由适配器提供，`story-text-prep` 校验/归一进 `scene_graph.json`；每个 `contexts/NNNN.json` 引用其 `scene_id`、`entry_conditions`、`guard`/`choice_path`。
- `coverage_manifest.tsv` 中必须有 `scene_graph` 覆盖记录；无图/无 guard 的剧情场景是缺口，不是无声通过。
- 翻译/审校看到的仍是 `[id] 说话人｜EN｜ZH` 行；条件/图放只读上下文，不写进 EN 列，也不得混入模型译文。
