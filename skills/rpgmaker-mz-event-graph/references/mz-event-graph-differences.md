# MZ 事件图：相对 MV 的语义差异与建模

通用事件页、`111` 条件、`102` 选项、`112/113` 循环、`115` 退出、`117` 公共事件调用、`118/119` 标签/跳转、`121–129` 变量、`303` 自开关等语义，先读 MV skill 的 [event-graph-semantics](../../rpgmaker-mv-event-graph/references/event-graph-semantics.md) 和 [pitfalls](../../rpgmaker-mv-event-graph/references/pitfalls.md)。本文件只列 MZ 需要注意的差异与图模型适配。

## 1. 输入与引擎取证

数据源：标准工程 `data/Map###.json`、`data/CommonEvents.json`、`data/Troops.json`、`data/System.json`，以及必要时 `data/Actors/Items` 等数据库文本。

先在本作：

- `js/rmmz_objects.js` 搜 `Game_Interpreter.prototype.commandXXX`、`Game_Event.prototype.meetsConditions`、`Game_CommonEvent.prototype.isActive`；
- `js/rmmz_managers.js`、`rmmz_windows.js` 查选项/消息显示和输入；
- `js/plugins.js` 与插件源查覆写方法。

命令码在数据里相同，但具体参数与 `commandXXX` 实现以本作源码为准。

## 2. 图模型

推荐复用 MV 的语义图结构，保持：

- `units`：地图页面、公共事件、敌群事件；
- `nodes`：`effect`、`if`、`choice`、`loop`、`break`、`call`、`label`、`jump`、`exit`、`skip`、`text` 等；
- `edges`：`next`、`if_true/if_false`、`option`、`loop_body/loop_back`、`break`、`jump`、`call`、`skip_body` 等；
- `text_blocks` / `text_lines` / `choices` / `labels` / `calls` 分别承载文本、选项、标签和调用；
- 节点的 `guards` 和 `choice_path` 是**词法**条件；不要冒称完整路径条件。

地图页面仍按 `meetsConditions` 取**最高页号**；记录页面条件和更高页条件。公共事件保留触发条件。

## 3. MZ 命令差异

### 101 Show Text / 401

- `params[4]` 是 `speakerName`（MZ 新增）；`params[4]` 之后紧接 `401` 文本行。
- 将 `101` 解析为文本块/节点，401 合并为文本行，与 `102` 的邻接关系保留。
- 原文文本 ID 已有映射方式时沿用；若没有 B 块 ID，可按固定规则生成，不改已有行 ID。

### 102 Show Choices

- 选项、取消类型、默认索引、取消分支语义与 MV 基本一致；以 `Game_Interpreter.command102` / `Window_ChoiceList` 为准。
- 若现有 ID 体系已有 `C` 但记录的是**选项**而不是 102 菜单，那么为 102 菜单使用新的 `G` 节点 ID，保留现有 C 选项 ID。若原项目已有唯一的菜单级 C ID，则复用。

### 104 Select Item（会写变量）

- 显示道具选择；选择结果写入指定变量（取消/无道具时按引擎值处理）。
- **它是状态变更指令**，不是纯展示；至少标为 `effect`，保留 `variable_id`，不要把它当透明节点或忽略。
- 它不会消耗 `401/405` 行；`402/403` 的选项分支按实际数据解析。
- 具体细节见 [case/select-item-104-variable-write](../case/select-item-104-variable-write.md)。

### 109 Skip / 409

引擎：

```js
Game_Interpreter.prototype.skipBranch = function() {
    while (this._list[this._index + 1].indent > this._indent) {
        this._index++;
    }
};
```

1.8.0 没有 `command409` 处理器；409 是编辑器用来标记 Skip 区块结束的标记。

- `109` 建 `skip` 节点；
- 其后 indent 更深的命令属于**词法上的**跳过体，标记为 `lexically_skipped`，记录 `skip_containers`；
- 可建 `skip_body` 边表示词法包含关系，但**执行数据流不要沿 skip_body 边进入**；
- 用原始 `indent` 区间校验跳过体范围，不要用语义节点来推断；
- 跳过体中的文本/选项仍要保留 ID 和词法位置，不能删；
- 跳过体不是“死代码”的同义词：可通过标签跳转、循环或外部入口进入，必须按图分析；
- 反过来，嵌套选项/分支全部以 `115 Exit Event Processing` 结束时，块后面的菜单可能是**静态不可达**，不要把它误报成“缺少问题文本”。

案例见 [case/skip-109-and-dead-choices](../case/skip-109-and-dead-choices.md)。

### 355 Script + 655 Script continuation

1.8.0 的引擎：

```js
Game_Interpreter.prototype.command355 = function() {
    let script = this.currentCommand().parameters[0] + "\n";
    while (this.nextEventCode() === 655) {
        this._index++;
        script += this.currentCommand().parameters[0] + "\n";
    }
    eval(script);
    return true;
};
```

- 一个 355 与后续连续 655 组成一个脚本 effect；
- 655 不单独建节点；
- `effect.script` 应保留拼接后的完整脚本文本/行结构，供追踪变量写入（例如消息变量）；
- 对 `eval` 内部逻辑保持“不透明”标记，不能仅靠文本猜执行结果。

### 356 / 357 / 657（插件命令）

- `356`：MV 的旧式插件命令（已废弃），本作引擎仍保留；参数是字符串，引擎按空格拆分。若数据里出现，作为不透明 effect。
- `357`：MZ 结构化插件命令，参数通常为 `[pluginFile, commandName, displayName, argsObject]`：

  ```js
  Game_Interpreter.prototype.command357 = function(params) {
      const pluginName = Utils.extractFileName(params[0]);
      PluginManager.callCommand(this, pluginName, params[1], params[3]);
      return true;
  };
  ```

  记录插件名/命令名/参数；不要按 356 的字符串切分逻辑解释。
- `657`：1.8.0 **没有引擎处理器**，通常是编辑器/插件命令参数的显示行（例如一条“参数名 = 值”的可读描述），不是独立可执行命令。默认不建语义节点；如果某插件自行解释它，需在报告中记录覆盖。
- `655` 是 355 的脚本延续；`657` 不是 357 的引擎延续参数。
- `357` 的语义可能依赖插件，至少保留为不透明 effect，并记录插件名以便追踪状态写入。

### 106/108/408/409/402/404/412/413 等标记

- 108/408 是注释；不执行。
- 402 是选项分支、403 是取消分支、404 是选项结束；411/412 是条件否则/结束，413 是循环回跳；没有独立引擎 handler，按结构消费，不建可执行节点。
- 409 是 Skip 结束标记（见上）。
- 任何“无 handler 的命令”都先在该版本引擎里验证，再决定是不建节点还是保留为元数据。

### 105/405（旧 Show Scrolling Text）

- MZ 引擎仍可能有 105/405；如数据出现，按 ShowText 类似方式处理文本块/行，并保留其滚动参数。不要因为它较少见而静默漏掉文本。

## 4. 状态变更与插件

凡是会改开关/变量/自开关/队伍/地图/角色等状态或可能触发外部事件的指令，至少应是 effect 或显式不透明节点：

- 103/104（输入数值/选择道具，均可能写变量）、121–129（开关/变量/自开关/计时器/货币/物品/武器/防具/队伍成员）、301/302（战斗/商店）、303（输入角色名字）、355（脚本）、356/357（插件）、117（调用公共事件）等；
- `117` 指向的公共事件若没有语义节点（纯演出），可保留 call 记录但不强造 call 边；
- 标签、跳转、循环会改变实际控制流；`guards` 仍是词法上下文。

插件可能重写：

- `Game_Interpreter.prototype.command*`（例如 101、102、111、117、355/357）；
- `Game_Event.prototype.meetsConditions`（例如将 `SV:xxx` 自开关解析为开关条件）；
- `Game_CommonEvent.prototype.isActive`、`Game_Map`、消息窗口/选项窗口。

静态图无法自动展开所有插件语义。至少：

1. 搜出覆写的方法和作用的指令码/条件类型；
2. 在报告中列“已知差异”与“未建模”；
3. 若插件创建的页面条件并未出现在当前数据中，不要谎称解析了它；
4. 对实际数据里出现的插件自定义条件/文本，单独记录。

案例见 [case/plugin-interpreter-overrides](../case/plugin-interpreter-overrides.md)。

## 5. 文本 ID 与选项 ID

- 先固定已有文本/选项 ID，再建图；图只引用，不重编号。
- 如果原项目已经用 B/C/D 表示 ShowText 块/选项/对白，沿用；只有缺失时才新生成。
- 选项必须保留菜单节点（102）与选项记录（每项一行）的关系；`question_block_id` 是直接 101 问题，不是任意最近消息。
- 基于变量的消息显示链（var21 → MESSAGE 公共事件 → ShowText）属于另一层，见 [message-variable-state.md](message-variable-state.md)。
- 数据库文本、图片文本、插件窗口文本不属于事件图行；报告要明确边界。

## 6. 校验清单

1. 每种已建模指令码的节点数/调用数与原始数据逐码对账；
2. `655` 全部按 355 脚本延续消费；`657`、`409`、`402/404` 等不建可执行节点，计数只作核对；
3. 109 跳过体的原始 indent 区间与泄漏标记逐项比对；
4. 101 文本块/行、S/T/V/PC 等已有文本 ID 覆盖完整；B/G/新 ID 有唯一规则且无冲突；
5. 选项菜单与选项的关系完整；直接问题 B 块只能指向真实紧邻的 101；
6. 标签、跳转、调用、`guards` 引用合法；纯演出公共事件调用保留记录；
7. 所有可达性/分支诊断与原始解析诊断有记录；
8. 消息状态层不能只看直接问题：单独校验候选消息、显示节点、可达性、无本地消息和调用上下文未知；
9. 不把 `guards` 当完整路径条件；不把图通过校验当作编辑器/Playtest 通过。

## 7. 常见限制

- JS 脚本/插件内部逻辑、变量数值、运行期开关：不透明；
- 变量数据流、路径条件、循环次数、嵌套调用和返回：未完整求解；
- 插件覆写：记录但不一定展开；
- 发行包布局、加密、工程标记：由项目恢复流程处理，见 [mz-project-recovery.md](mz-project-recovery.md)；
- 没有官方编辑器时，只能做结构/静态校验。
