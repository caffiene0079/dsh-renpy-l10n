# 事件图语义、节点/边与文本映射

输入是标准 MV 工程的 `data/`（推荐用还原出的 `mv_project/data`）。事件图是对 `Game_Interpreter` 执行语义的结构化重建；不是对台词做关键词匹配。

## 1. 单元与激活

### 1.1 事件单元

最小分析单元：

- 地图事件的每一页（`Map*.json` 的 `events[].pages[]`）；
- 每个公共事件（`CommonEvents.json`）；
- 每个敌群事件的每一页（`Troops.json` 的 `pages[]`）。

即使某页没有显示文本，也要纳入：它可能开关/变量、调用公共事件或修改可被其它单元读取的状态。建议的稳定 ID：

- `Map{map_id:03d}:EV{event_id}:p{page_index}`
- `CE{common_event_id}`
- `Troop{troop_id}:p{page_index}`

`unit_id` + `cmd_index`（0-based 指令下标）是回到原始事件指令的键。

### 1.2 地图事件页

MV 从后往前找第一个条件满足的页。也就是说当前页的条件是：

1. 本页全部条件满足；
2. 对所有编号更高的页，至少有一个条件不满足。

页条件字段：

| 字段 | 含义 |
|---|---|
| `switch1Valid` + `switch1Id` | 该开关 ON |
| `switch2Valid` + `switch2Id` | 该开关 ON |
| `variableValid` + `variableId` + `variableValue` | 该变量 **≥** `variableValue` |
| `selfSwitchValid` + `selfSwitchCh` | 当前地图/该事件的自开关 ON |
| `itemValid` + `itemId` | 队伍持有该物品 |
| `actorValid` + `actorId` | 该角色在队伍中 |

页面触发（`page.trigger`）：0 调查、1 玩家接触、2 事件接触、3 自动执行、4 并行处理。触发方式是激活方式，不是布尔守卫；单独保存。

### 1.3 公共事件

`trigger`：

- `0`：不自动执行，需被调用（`117`、道具/技能效果、脚本等）；
- `1`：自动执行，`switchId` 开关 ON 时生效；
- `2`：并行处理，`switchId` 开关 ON 时生效。

有 `117` 调用时记录调用处；但 `trigger=0` 还可以被道具/技能效果或脚本触发，只靠 `117` 不能覆盖全部入口。继承自公共事件触发的解释器上下文也可能影响自开关等条件。

### 1.4 敌群事件页

`Game_Troop.meetsConditions` 要求 `turnEnding/turnValid/enemyValid/actorValid/switchValid` 至少一个为真；条件全空/全 false 的页永远不会执行。页面按编号从小到大检查，取第一个满足且未因一次战斗事件执行过而被跳过的页。`span` 与战斗回合重置会影响是否会再次触发。敌群页通常没有台词，但解析时仍要保留条件和文本（如果有）。

## 2. 指令结构

每条事件指令是 `{code, indent, parameters}`。块由 `indent` 和分支/结束标记指令定义，不是由 JSON 层级定义。

重要解释器行为：

- `101` 显示文本会消费后面的连续 `401` 行；`105` 滚动文本消费 `405` 行。文本行不是独立的执行节点。
- `111` 条件分支后，条件假时 `skipBranch()` 跳过**紧跟其后、缩进更深**的指令；`411` 在条件为真/非假时跳过 else 块；`412` 是结束标记。缩进错误会改变真实行为，见 [缩进异常案例](../case/flattened-branch-indent.md)。
- `111`/`411`/`412` 使用同一个缩进层级的 `_branch[indent]` 状态；`119` 跳转后 `jumpTo()` 会在跨越缩进变化时清空经过层级的 branch 状态。因此“文件里看到的嵌套”不等于“跨跳转后的实际运行条件”。
- `401`/`405` 是文本数据；`402`/`403`/`404` 是选项分支标记；`411`/`412`/`413` 是结构标记。结构标记一般不作为语义节点。

## 3. 条件分歧 `111`

`111 parameters` 类型（MV 1.6.x）：

| type | 含义 | 主要参数 |
|---|---|---|
| 0 | 开关 | `[0, switchId, 0=ON/1=OFF]` |
| 1 | 变量比较 | `[1, varId, operandType(0常量/1变量), operand, cmp]`；cmp 0==, 1>=, 2<=, 3>, 4<, 5!= |
| 2 | 自开关 | `[2, 'A'..'D', 0=ON/1=OFF]` |
| 3 | 计时器 | `[3, seconds, 0:>=, 1:<=]` |
| 4 | 角色 | `[4, actorId, checkType, value]`；0 在队、1 姓名、2 职业、3 技能、4 武器、5 防具、6 状态 |
| 5 | 敌群成员 | `[5, enemyIndex, 0 出现 / 1 状态, stateId?]` |
| 6 | 角色方向 | `[6, characterRef, direction]` |
| 7 | 金钱比较 | `[7, amount, 0:>=, 1:<=, 2:<]` |
| 8 | 物品 | `[8, itemId]` |
| 9 | 武器 | `[9, weaponId, includeEquip]` |
| 10 | 防具 | `[10, armorId, includeEquip]` |
| 11 | 按键 | `[11, buttonName]` |
| 12 | 脚本表达式 | `[12, expressionString]` |
| 13 | 载具 | `[13, vehicleType]` |

输出节点应把条件解码为可读结构（kind/id/name/值/比较），不要只保留原始参数数组；对 `12` 脚本条件保留原表达式，并标记为不透明。`411` 的 else 分支把该条件记为 `branch: false`；then 为 `branch: true`。

## 4. 显示选项 `102` 与取消

`102 parameters` 通常为 `[choices, cancelType, defaultType, position, background]`。后续：

- 每个选项对应一个 `402 [optionIndex, optionLabel]`；
- 可选的取消分支是 `403`；
- `404` 结束选择块。

取消语义（`setupChoices` + `command402/403` + `Window_ChoiceList`）：

- `cancelType == -1`：禁用取消；
- 若 `cancelType >= choices.length`，引擎把它改为 `-2`；
- 取消键把 effective cancelType 回调为 `_branch[indent]`：
  - `0 <= cancelType < choices.length`：取消等价于选择该选项；
  - 其它负数（非 -1，通常为 -2）：没有选项匹配；有 `403` 就进入取消分支，无 `403` 就继续到 `404` 之后。

所以不要固定假定“有取消分支”，也不要把取消当成独立选项。输出中应分别记录 `raw_cancel_type`、`effective_cancel_type`、`cancel_selects_option_index`、是否有 `403`、以及取消后的分支/落空去向。

选项可见性 = 所在事件页/公共事件的激活条件 + 外层 `111` 守卫 + 外层选项路径；选中后的去向 = 对应的 `402` 分支（可能为空）。

## 5. 循环、退出、调用、标签

- `112` Loop / `413` Repeat Above：循环体在两者之间；`413` 回边。`113` Break Loop 跳到包含它的循环之后（处理嵌套时注意只跳出最近一层）。
- `115` Exit Event Processing：结束当前解释器列表；在公共事件子解释器里时返回调用方。
- `117` Call Common Event：同步创建子解释器执行目标 CE，完成后回到调用指令之后。图里可以同时保留“进入 CE”的 `call` 边和调用节点的 `next` 返回继续边。
- `118` Label / `119` Jump to Label：标签在当前指令列表内按名字查找；**同名标签取第一个**。找不到目标时 `119` 相当于不跳转继续。跳转跨越缩进层级时清空经过层级的 branch 状态。
- 标签不是全局的：每个地图事件页、公共事件、敌群页各有一套指令列表。
- 循环回边、break 目标和 jump 目标都应在语义图中显式建边；不能只保留 `next`。

## 6. 状态与效果指令

与后续条件有关的常见指令：

| 指令 | 含义 |
|---|---|
| `121` | 设置开关范围 ON/OFF：`[start, end, 0=ON/1=OFF]` |
| `122` | 设置变量范围：`[start, end, op, operandType, ...]`；op 0 set/1 add/2 sub/3 mul/4 div/5 mod；operandType 0 常量/1 变量/2 随机/3 游戏数据/4 脚本 |
| `123` | 设置自开关 |
| `124` | 控制计时器 |
| `125`–`129` | 金钱、物品、武器、防具、队伍成员 |
| `103` | 输入数值（写入变量） |
| `303` | 输入角色名 |
| `355` + `655` | 多行脚本；`355` 在 MV 1.6.0 里会消费后续连续 `655`，应视作同一脚本块（不要误当成多个独立执行步骤） |
| `356` | 插件命令（插件命令字符串由 `pluginCommand` 分派）；`657` 等其它版本的续行规则需看该游戏源码 |

`script` 与插件命令必须保留原文，并标为不透明：它们可能改开关/变量/事件页/场景，静态图不能假设不会影响条件。`111` 的脚本条件同理。

纯表现/移动指令（图片、音频、动画、移动路线、地图转场、商店等）可作为不建图指令；如果要复现完整执行步骤，用 `unit_id + cmd_index` 回看原始列表。事件图的目标是条件/分支/调用/文本等可追踪关系，不是逐像素执行模拟器。

## 7. 图模型

建议的节点类型：

- `if`：`111` 条件命令；节点自身带 `condition`。
- `text`：`101/105` 文本块；节点 ID 复用文本基线的 `B######`。
- `choice`：`102` 命令；节点 ID 复用 `C######`。
- `loop` / `break` / `exit`：`112` / `113` / `115`。
- `call`：`117` 调用。
- `label` / `jump`：`118` / `119`。
- `effect`：上表中的状态/脚本/插件指令。

每个语义节点保存：

```json
{
  "node_id": "G000001",
  "unit_id": "Map001:EV2:p0",
  "cmd_index": 12,
  "code": 111,
  "node_type": "if",
  "indent": 0,
  "guards": [],
  "choice_path": []
}
```

每个点还带自身字段（如 if 的 `condition`、text 的 `line_ids`、choice 的 `options`/`cancel_info`、effect 的 `effect`）。

边类型：

| 类型 | 含义 |
|---|---|
| `next` | 顺序执行或合并后的下一语义节点 |
| `if_true` / `if_false` | `111` 两个分支 |
| `option` | `102` 的某个选项分支（带 `choice_id`、`option_index`、`option_text`） |
| `cancel` | 取消键落空/取消分支 |
| `loop_body` / `loop_back` | 循环进入/回边 |
| `break` | `113` 跳到循环之后 |
| `jump` | `119` 到第一个同名标签 |
| `call` | `117` 到公共事件的首个语义节点 |

没有语义节点的空分支可直接把条件边连到后续语义节点。若连后续节点都没有，则没有边，但节点/选项记录仍要生成；不要用“没边”误报解析失败。

### 守卫与选项路径

- `guards` 是从外到内的 `111` 条件列表：`{if_node, cmd_index, branch, condition}`。分支内的文本、选项、效果、标签都继承这些守卫。
- `choice_path` 是从外到内的选项分支列表：`{choice_id, cmd_index, option_index, option_text}`。
- 事件页/公共事件的激活条件单独放在 `activation`，不属于 `guards`。
- 这两类是**词法上下文**，不是跨跳转的路径条件；记录标签的 `incoming_jump_contexts` 以保留替代入口。

## 8. 文本 ID 契约与映射

在事件图之前准备一个稳定的文本基线：

- `B######`：每个 `101`/`105` 文本块；
- `D######`：每个 `401`/`405` 文本行，带 `block_id`；
- `C######`：每个 `102` 选项命令；选项内文本从它的 `parameters[0]` / `402` 取得。

对齐用 `(unit_id, cmd_index)`，不要用“发现顺序”或 B/C/D 数字顺序跨表匹配。建立文本图后不要重新编号。

输出文件建议：

- `nodes.jsonl` / `edges.jsonl` / `units.jsonl` / `labels.jsonl` / `calls.jsonl`；
- `text_blocks.jsonl`：B 的文本、`line_ids`、`guards`、`choice_path`、`activation`；
- `text_lines.jsonl`：D 的文本与 `block_id`，并可直接复制父 B 的上下文，避免调用方还要 join；
- `choices.jsonl`：每个选项一行，带可见条件、分支首节点、图目标、分支内文本/标签/跳转、取消语义。

`graph_targets` 为空要区分原因：分支为空且后续也没有语义节点（合法），还是目标节点丢失（错误）。`labels.jsonl` 的 `jump_source_node_ids`/`incoming_jump_contexts` 用于追踪跳转。公共事件没有语义入口但被调用时，`calls.jsonl` 仍要保留，并标明目标存在但没有语义节点。

## 9. 独立校验

不要只用解析器自身的统计校验它自己。至少检查：

1. 单元、事件页、公共事件、敌群页数量与数据文件一致。
2. 纳入图模型的指令码，其节点数量与原始命令计数逐码一致（结构标记、文本行和明确不建模的表现指令除外）。
3. B/C/D 基线全覆盖，无重复 ID，无重复键；`text_lines` 的父块存在。
4. 所有节点 ID 唯一；每条边的 source/target 都存在；边 ID 唯一。
5. 所有 `guards.if_node` 都能解析到 if 节点；所有 `choice_path` 都能解析到选项命令。
6. 所有 `119` 都有目标标签（或明确记录未命中）；`jump` 边目标是该名字的第一个标签。
7. 每个 `117` 目标公共事件存在；目标有语义入口时存在 `call` 边，没有语义入口时标记存在但无图边，不能当“事件不存在”。
8. 选项记录数量 = 各 `102` 的选项总数；`graph_targets` 和 `branch_first_node` 都存在；每条 option 边都有对应选项记录。
9. 所有 `data/*.json` 和输出 JSONL 能解析；异常缩进等有诊断/标记的计数可复算。
10. 报告里写明未验证项（尤其是没有 MV 编辑器实际打开/Playtest、未做跨跳转完整符号求解等）。

## 10. 解释口径与限制

- `guards` / `choice_path` 是词法上下文；实际到达可能由 `119` 跳转、标签循环、变量赋值、插件脚本改变。
- `jumpTo` 会清 branch 状态；带标签的 goto 密集项目需要额外路径分析才能给出严格必要条件。视图应保留 `incoming_jump_contexts` 和图边，不能把词法条件写成唯一条件。
- `script`、`pluginCommand`、部分道具/技能效果能触发公共事件或改状态；静态图无法解析其内部逻辑。
- 公共事件 `117` 调用不是唯一入口；`trigger=0` 还可能被道具/技能/脚本调用。
- 地图页/事件页条件是快照式门槛；页面切换、动态刷新和触发器时序不在静态图内。
- 不同 MV 版本中个别指令/续行/参数可能变化；以该游戏 `js/` 下实际引擎实现为准。
- 正确性证明靠独立校验和（如有）实机/编辑器验证；没有实测就不能写“已验证可运行”。
