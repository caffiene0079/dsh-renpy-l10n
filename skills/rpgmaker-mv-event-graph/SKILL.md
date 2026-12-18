---
name: rpgmaker-mv-event-graph
description: "RPG Maker MV 发行版的还原与事件图解析：把部署包还原为标准工程、解密 .rpgmvp/.rpgmvo，按 Game_Interpreter 语义解析事件页条件、条件分歧、选项分支、循环、标签跳转、公共事件调用和开关/变量/自开关修改，并把控制流上下文映射到文本块/文本行/选项。用户提到 RPG Maker MV、Game.rpgproject、mv_project、.rpgmvp 解密、ShowText/Show Choices、事件图、事件页条件、选项分支条件、标签跳转、公共事件调用时使用。"
---

# RPG Maker MV 还原与事件图解析

面向**已发行的 RPG Maker MV 1.6.x 部署包**（`Game.exe` + NW.js + `www/`，通常没有 `Game.rpgproject`）。覆盖两段：

1. 把部署包还原成可编辑的标准 MV 工程（`mv_project/`）。
2. 按官方 `Game_Interpreter` 语义解析事件控制流，并把条件、选项、跳转、调用等上下文映射到已有文本 ID。

本 skill 不负责翻译和回填；MZ 等其它版本的加密格式、触发器和数据布局需另读该游戏自己的引擎源码后再决定能否沿用。

整部游戏的总流程（初译、审校、可选附加润色、回填、验收）统一从 [`localization-director`](../localization-director/SKILL.md) 进入；本 skill 只是 RPG Maker 的还原/事件图适配器，负责给统一 scene graph / `story-text-prep` 提供触发条件上下文，不另立流程。

本 skill 输出的事件页激活条件、条件分歧、选择、循环、标签、公共事件调用等接入 `story-text-prep/references/scene-graph-contract.md` 的 `scene_graph/v1`；字段语义以该契约和 `rpgmaker-localization` 的文件合同为准。

**本页是还原/事件图的契约与验收判据，不提供现成的解析/抽取脚本。** 工程还原、解密、事件图与文本源审计的代码要按本游戏的引擎/目录实现；不要因为目录里没有 `scripts/` 就以为流程缺步骤。

## 原则

- **原版只读，副本工作。** 新工程和所有解密产物写到独立目录（如 `<project>/mv_project/`）；不改 `src/`、原 `www/`。
- **以游戏自带引擎为准。** 事件执行语义、加密常量、页面选择规则都从该游戏的 `js/rpg_objects.js` / `js/rpg_core.js` 读；不要凭其它项目的 MV 记忆猜。
- **事件不是文本匹配。** 事件是“事件页条件 + 触发器 + 指令列表”。条件、分支、选择基于 `111/102/112/118/119/121/122/123...` 的真实语义；文本提取只是最后一步映射。
- **ID 先于图。** 先用已有文本提取的 `B`（文本块）、`D`（文本行）、`C`（选项）ID 建映射，按键 `(unit_id, cmd_index)` 对齐；不要在建立事件图后重新编号。
- **区分意图与实际。** 编辑器缩进是“词法嵌套”；标签跳转、变量赋值、插件脚本会改变实际到达条件。不能把词法守卫宣称为完整路径条件。
- **数据错误要留痕。** 发现非标准缩进、重复标签、空事件等，不要静默修正/丢弃；写入诊断、异常标记和报告。
- **验收要可复算。** “图片能解”“文本数量对上”不够；要独立校验节点/边/ID/目标，并写明哪些事没有验证（尤其没有 MV 编辑器时）。

## 快速路径

| 步 | 做什么 | 验收 |
|---|---|---|
| 1 | 侦察：版本、目录形态、加密开关、事件量和文本 ID 基线 | 能说出走部署包还原，还是已有工程 |
| 2 | 还原标准工程：搬迁 `www` 内容、解密资源、补 `Game.rpgproject`、关闭加密标志 | 资源魔数/数量/标志/数据一致性全部通过 |
| 3 | 固定文本 ID 契约：B 按 101/105、D 按 401/405、C 按 102 | 已有文本 ID 能按 `unit_id + cmd_index` 对齐 |
| 4 | 解析事件图：单元 → 条件块 → 选项/循环/标签/调用 → 节点和边 | 节点代码计数与原始指令对上，解析诊断清零或全部留痕 |
| 5 | 映射文本与选项：`guards`、`choice_path`、`activation`、选项去向 | 每个 B/D/选项都有完整字段，引用全部解析 |
| 6 | 独立校验并写报告：计数、引用、标签、调用、选项、异常、限制 | 校验脚本全通过；报告明确未验证项 |

## 资料地图

| 你现在要干的事 | 读这份 |
|---|---|
| 还原 `mv_project/`、解密 `.rpgmvp/.rpgmvo`、处理标准工程布局和验证 | [references/mv-project-recovery.md](references/mv-project-recovery.md) |
| 事件页/公共事件/敌群页激活、条件分支/选项/循环/跳转/调用语义，节点/边与文本映射 schema | [references/event-graph-semantics.md](references/event-graph-semantics.md) |
| 常见错误、容易误判的地方、写报告前自查 | [references/pitfalls.md](references/pitfalls.md) |

### 已记录的特解（脱敏案例）

- [case/webp-inside-rpgmvp.md](case/webp-inside-rpgmvp.md) — 解密后图片实际是 WebP，MV 编辑器不能只改扩展名
- [case/flattened-branch-indent.md](case/flattened-branch-indent.md) — 嵌套条件的分支缩进被压平，解释器实际不会按意图跳过
- [case/presentation-only-common-events.md](case/presentation-only-common-events.md) — 只有演出指令的公共事件：调用存在，但事件图没有语义入口
- [case/jump-heavy-guard-contexts.md](case/jump-heavy-guard-contexts.md) — 标签/跳转密集时，来源守卫与目标词法守卫大量不一致
- [case/nwjs-workspace-integrity.md](case/nwjs-workspace-integrity.md) — NW.js 部署包从工作区启动只有进程无窗口（环境问题）

案例只记录可迁移的现象、定位和处理方法；游戏名、角色名、地图/事件标识和具体剧情字符串已移除，数量为近似值。

## 输出约定

建议项目结构：

```text
<project>/
  src/                # 原始部署包解出，只读
  mv_project/         # 标准 MV 工程（Game.rpgproject + 根目录 data/img/audio/js...）
  extracted/
    showtext_blocks.jsonl
    showtext_lines.jsonl
    choices.jsonl
    event_graph/
      units.jsonl nodes.jsonl edges.jsonl labels.jsonl calls.jsonl
      text_blocks.jsonl text_lines.jsonl choices.jsonl README.md
  scripts/
  reports/
```

节点 ID 使用 `G######`（控制/效果/标签等）和已有 `B######`/`C######`；边用 `E#######`。文本行 `D######` 通过 `block_id`/`graph_node_id` 指向 B。

完整字段和文件职责见 [references/event-graph-semantics.md](references/event-graph-semantics.md)。数据用于查询前，先看 `reports/event_graph_validation.json` 与 `reports/event_graph_stats.json`，不要只看 README 里的概述。

## 常见误判

- **没有 `Game.rpgproject`、`www/` 当根、资源是 `.rpgmvp/.rpgmvo`** 是部署包，不是坏工程；还原步骤见项目还原参考。
- **显示文本的双语/多语言分支**通常只是普通 `111` 开关分支，不是特殊本地化机制；按普通守卫记录，同时保留说话人/语言字段。
- **选项不存在独立取消分支**。取消类型可能直接等价于“选中某个选项”；见 [事件图语义](references/event-graph-semantics.md) 第 4 节。
- **标签跳转是 goto**：目标标签可以有多条入口，不能只看它所在的缩进层级。标签的 `incoming_jump_contexts` 必须保留。
- **跨跳转的精确条件**需要额外路径/变量分析；不要为了“看起来完整”把词法守卫写进结论。
- **编辑器能打开**不等于验证过。没有 MV 编辑器时，最多只能验证文件结构、资源魔数和数据一致性，报告要明说。

## 测试环境注意

NW.js / RPG Maker 部署包在 DSH 工作区会带 Low Mandatory Level；从工作区直接启动可能只有进程没有窗口，复制到工作区外再测。做法与验证见 [case/nwjs-workspace-integrity.md](case/nwjs-workspace-integrity.md)。该操作改 DACL/完整性标签，只对测试副本做。
