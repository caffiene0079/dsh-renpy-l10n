---
name: rpgmaker-mz-event-graph
description: "RPG Maker MZ 1.8.x 发行包还原、事件图/消息状态与文本源审计：还原标准 MZ 工程（Game.rmmzproject、.png_/.ogg_/.m4a_ 解密），按 rmmz_objects.js 的事件解释器解析事件页、条件分歧、选项/循环、标签跳转、公共事件调用，处理 101 speakerName、104 Select Item、109 Skip、355+655、357/657、409，并把控制流与基于变量的 MESSAGE 选项上下文映射到既有文本 ID；在进入 story-text-prep 前补源文本用途/程序引用、覆盖清单、UI 约束与已有语言设施审计。用户提到 RPG Maker MZ、Game.rmmzproject、MZ 加密资源、MZ 事件图、109 Skip、Select Item、var21/MESSAGE、选项上下文、文本源审计、文本用途、覆盖清单时使用。"
---

# RPG Maker MZ 发行包还原、事件图/消息状态与文本源审计

面向已发行的 **RPG Maker MZ 1.8.x** 游戏（实测版本 1.8.0）。覆盖三段：

1. 把发行包还原成独立的标准 MZ 工程（`mz_project/`）。
2. 用本作引擎源码重建事件图，并处理 MZ 特化的 Skip、Select Item、脚本/插件延续命令和基于变量的消息显示链。
3. 若任务包含翻译准备：在事件图和消息状态之上做文本源审计（用途/程序读取、覆盖范围、已有语言设施、UI 约束），产出 `extracted/text_context/`。

MV 1.6.x 请优先使用 `rpgmaker-mv-event-graph`。两者共享大部分 `Game_Interpreter` 语义，但 MZ 的工程标记、资源寻址、事件指令和插件行为有差异，不能直接套用 MV 的常量或数据结构。

整部游戏的总流程（初译、审校、可选附加润色、回填、验收）统一从 [`localization-director`](../localization-director/SKILL.md) 进入；本 skill 只是 RPG Maker 的还原/事件图/文本源审计适配器，负责给统一 scene graph / `story-text-prep` 提供触发条件上下文，不另立流程。

本 skill 输出的事件页激活条件、条件分歧、选择、循环、标签、公共事件调用、消息状态等接入 `story-text-prep/references/scene-graph-contract.md` 的 `scene_graph/v1`；字段语义以该契约和 `rpgmaker-localization` 的文件合同为准。

**本页是还原/事件图/源审计的契约与验收判据，不提供现成的解析/抽取脚本。** 解密、事件图、消息链和文本源审计的代码要按本游戏引擎与插件实现；不要因为目录里没有 `scripts/` 就以为流程缺步骤。

事件图和消息状态是上下文底座；先做文本源审计，再把审计结果与它们一起交给 [`story-text-prep`](../story-text-prep/SKILL.md)（下游翻译接 `story-translation-pipeline`）。第三段做法见 [references/text-source-audit.md](references/text-source-audit.md)。

## 原则

- **原版只读，独立输出。** 原始目录不改；工程写到 `mz_project/`，图写到 `extracted/event_graph/`，派生消息层另放 `extracted/message_state/`，文本源审计写到 `extracted/text_context/`。
- **以游戏自带引擎为准。** 版本、资源解密、事件语义从本作 `js/rmmz_core.js`、`rmmz_managers.js`、`rmmz_objects.js`、`rmmz_windows.js` 和插件读取。
- **ID 先于图。** 先固定已有文本/选项 ID；建立事件图后不要重编号。
- **区分意图与实际。** 编辑器缩进、`109 Skip`、标签跳转、变量赋值、脚本/插件都会改变实际到达。`guards` / `choice_path` 是词法上下文，不是完整路径条件。
- **MZ 差异显式建模。** `104`、`109`、`355+655`、`357/657`、`409` 等不要按 MV 记忆处理。
- **消息状态不等于问题。** 一个 102 菜单没有直接 101 问题，不等于它的问句一定来自消息变量；可能只是 UI 列表、状态文本、无本地消息或不可达代码。
- **不透明逻辑要留痕。** `355` 脚本、`357` 插件命令、`12` 脚本条件都标记为不透明，不能假设不会改状态。
- **用途看真实读取，不看同值字面量。** 同一字符串在代码里另处出现，可能来自独立的脸图变量、插件注释或资源名；必须查源字段/变量是否被程序比较、查找或索引。控制 token 比较不等同于自然语言对白是程序键；读取索引要覆盖页面条件、357 参数、205 移动路线脚本和项目 JS。
- **覆盖范围与语言设施要显式记录。** 事件图不代表游戏全部可见文本；数据库/插件 UI 未审计时用途标 `unknown`；语言切换插件要核对启用状态和配置文件是否真实存在，语言名称列表不是译文。
- **独立校验。** 节点数量要按原始指令码对账；ID、边、标签、调用、选项、文本覆盖、源哈希、用途与覆盖计数要独立重算；报告未验证项。

## 快速路径

| 步 | 做什么 | 验收 |
|---|---|---|
| 1 | 侦察版本、目录形态、加密开关、工程标记、插件覆写 | 说得出本作是 MZ 几点几、资源怎么加密、项目根在哪 |
| 2 | 生成 `mz_project/`：移除 NW.js 运行时、解密资源、补 `Game.rmmzproject`、关闭加密标志 | 目录/资源魔数/JSON/System 差异/源未改动全部通过 |
| 3 | 固定文本与选项 ID 基线 | 已有 D/H/S/C/T/V/PC 等 ID 不重编号，B/G/E 新 ID 有明确规则 |
| 4 | 解析事件图：单元 → 条件/选项/循环/标签/调用/效果/文本 | 模型指令码与原始计数逐码一致；`655/657/409` 不建节点；诊断清零或留痕 |
| 5 | 映射文本、选项、标签、调用；处理消息变量层 | 原文本 ID 全覆盖；直接问题、消息候选、无消息/不可达分开记录 |
| 6 | 做文本源审计：用途/程序读取、覆盖清单、已有语言设施、UI 约束 | `text_context` 产出完整；事件文本有用途分类，数据库/插件 UI 等未审计项保持 `unknown`；不按同值字面量误判用途 |
| 7 | 独立校验并写报告 | 事件图、消息状态、文本源审计校验都通过；明确编辑器/Playtest 未验证与语义限制 |

## 资料地图

| 你现在要干的事 | 读这份 |
|---|---|
| MZ 发行包 → 标准工程、`.png_`/`.ogg_`/`.m4a_` 解密、验收 | [references/mz-project-recovery.md](references/mz-project-recovery.md) |
| 事件图模型、MZ 相对 MV 的指令差异、节点/边与文本映射、校验 | [references/mz-event-graph-differences.md](references/mz-event-graph-differences.md) |
| 基于变量的对话显示链（消息变量 + MESSAGE 公共事件）和选项上下文 | [references/message-variable-state.md](references/message-variable-state.md) |
| 进入翻译前的源文本用途/程序读取、覆盖清单、已有语言设施、UI 约束 | [references/text-source-audit.md](references/text-source-audit.md) |
| 常见误判、写报告前自查 | [references/pitfalls.md](references/pitfalls.md) |
| 通用 MV 事件页/条件/选项/跳转语义 | [../rpgmaker-mv-event-graph/references/event-graph-semantics.md](../rpgmaker-mv-event-graph/references/event-graph-semantics.md) |

### 脱敏案例

- [case/skip-109-and-dead-choices.md](case/skip-109-and-dead-choices.md) — MZ `109 Skip` 与“嵌套选项全退出导致后续菜单不可达”
- [case/select-item-104-variable-write.md](case/select-item-104-variable-write.md) — `104 Select Item` 会写变量，需作为 effect
- [case/message-variable-choice-context.md](case/message-variable-choice-context.md) — 53 个“缺问题”的选项菜单并不都由消息变量提供问题
- [case/plugin-interpreter-overrides.md](case/plugin-interpreter-overrides.md) — 插件覆写解释器/事件激活后，静态图口径如何标注
- [case/display-text-usage-and-holders.md](case/display-text-usage-and-holders.md) — 显示文本经 holder 被读取时如何分清自然语言与控制 token，及同值字面量为何不是依赖

案例不保留游戏名、角色名、地图/事件名或剧情正文；数量为经验值。

## 输出约定

建议结构：

```text
<project>/
  src/                    # 发行包内容，只读
  mz_project/             # 标准 MZ 工程（Game.rmmzproject + data/img/audio/js/...）
  extracted/
    event_graph/
      units.jsonl nodes.jsonl edges.jsonl labels.jsonl calls.jsonl
      text_blocks.jsonl text_lines.jsonl choices.jsonl README.md
    message_state/
      menu_message_context.jsonl README.md
    text_context/
      source_attributes.jsonl coverage_manifest.tsv
      existing_localization.json ui_constraints.json
      dependency_report.tsv README.md
  scripts/
  reports/
    mz_project_export.md .json
    event_graph.md event_graph_stats.json event_graph_validation.json
    message_state.md message_state_summary.json message_state_validation.json
    text_context.md text_context_stats.json text_context_validation.json
```

ID 约定：

- 语义节点用 `G######`，边用 `E#######`；
- 若原项目有 B 文本块，复用 B；没有时可生成 B 并保留已有行 ID；
- 若原项目有 102 菜单级 C ID，复用之；若 C 已被选项占用，102 菜单用 G，并明确 `option_id`/`choice_id` 字段；
- 所有既有文本/选项 ID 永远保留。

## 常见误判

- 把 MZ 和 MV 的部署结构混用：MZ 工程标记是 `Game.rmmzproject`；某些 MZ 发行包的项目内容直接在根目录而不是 `www/`，必须以真实目录为准。
- 用 MV 的 `.rpgmvp/.rpgmvo` 规则找 MZ 资源；MZ 引擎在加载图片/音频时通常给 URL 追加 `_`（`.png_`、`.ogg_`、`.m4a_`），实际路径和头格式必须看 `rmmz_core.js`。
- 忘了 `104 Select Item` 会写变量；把 `109 Skip` 当普通指令、或把跳过体里的节点当作正常执行；把 `655/657/409` 当独立语义节点。
- 把 `357` 按旧 `356` 的参数字符串解析。MZ 插件命令参数结构不同；`657` 在 MZ 1.8.0 没有处理函数。
- 看到“没有紧邻的 101 问题”就声称问题一定来自消息变量。必须做变量显示链分析，并允许 UI 菜单没有文本问题、调用者上下文未知、代码不可达。
- 只因为代码里出现同值字符串就断言显示文本是程序键；或只看 101/102 文本字段，漏掉共享消息 holder 的程序读取。两者都要做真实数据流检查。
- 只看事件图节点，漏掉页面条件、357 参数和 205 移动路线里的 45 脚本读取；事件图不建模 205/505，用途审计要另扫原始事件。
- 不做字段/插件审计就把数据库、插件 UI 的用途写成 `display_only`；或把“语言插件已启用”当成“已有语言表/译文”（还要看开关和文件是否真实存在）。
- 把插件通用窗口宽度/行数当成每条文本的硬限制；没有截图却声称 UI 已验证。
- 把词法守卫写成完整必要条件；跳转清 branch 状态、变量赋值、脚本和插件都会改变实际路径。
- 没有 MZ 编辑器却写“工程已验证可打开/Playtest 通过”。

## 测试环境注意

NW.js / RPG Maker 部署包在 DSH 工作区可能带 Low Mandatory Level；从工作区直接启动可能只有进程没有窗口。Playtest 用工作区外普通完整性副本；修改 DACL/完整性标签只对测试副本做。做法见 [MV skill 的同款案例](../rpgmaker-mv-event-graph/case/nwjs-workspace-integrity.md)。

没有 MZ 编辑器时，可以做到的是：目录/资源/JSON 校验、工程标记、事件图独立校验、静态消息状态分析、静态文本源用途/覆盖审计；不能宣称编辑器打开、实机运行或 UI 显示已验证。
