# 案例：RPG Maker MV 事件图适配

这是 **RPG Maker MV 1.6.x** 把事件图喂给通用 `story-text-prep` 的适配例子，对应 [MZ 案例](mz-event-graph-adapter.md)。通用规则仍以 [SKILL.md](../SKILL.md) 和 [references/](../references/) 为准；MV 的字段/ID 只在本案例里说明。

MV 已发行的部署包通常是 `Game.exe + NW.js + www/`，没有 `Game.rpgproject`；先按 [rpgmaker-mv-event-graph](../../rpgmaker-mv-event-graph/SKILL.md) 还原 `mv_project/`，再按它的事件图输出建文本基线。

## 1 可用输入

```text
extracted/event_graph/
  units.jsonl        # 地图页 / 公共事件 / 敌群页
  nodes.jsonl        # if / text / choice / loop / break / exit / call / label / jump / effect
  edges.jsonl        # next / if_true / if_false / option / cancel / loop / break / jump / call
  labels.jsonl       # 标签定义与 incoming_jump_contexts
  calls.jsonl        # 117 的调用点与外围条件
  text_blocks.jsonl  # B：101/105 文本块 + line_ids + guards + choice_path + activation
  text_lines.jsonl   # D：401/405 文本行 + block_id
  choices.jsonl      # C：102 的选项、可见条件、分支去向、取消语义
```

`B/C/D` 是文本基线 ID：**B 是显示文本块，D 是它的原始文本行，C 是 102 选项命令**。它们不是翻译行号；送给 `story-text-prep` 后再生成稳定的全局数字行号。对齐用 `(unit_id, cmd_index)`，不要按发现顺序或数字大小跨表对齐；已有 B/C/D 不能被重编号。

## 2 文本面 → 翻译单元

| MV 文本面 | 上游事实 | 通用翻译单元 |
|---|---|---|
| 显示文本 `B` | `101`（Show Text）或 `105`（Scroll Text）；随后连续 `401`/`405` 组成块，`text_blocks.line_ids` 指向 D | **整个 B 块一个语义单位**；D 行通过 `<NL>`/换行约定保留，`line_map` 一对多 |
| 显示行 `D` | `401`/`405` 行，带 `block_id` | 只作 B 的源行；**不要默认把每个 D 当独立翻译行**。若回填器只能按行写，才保留 D→行号的一对多映射，且仍不得拆散父 B 的语义与场景 |
| 选项 `C` | `102` 的 `parameters[0]` 选项数组；`choices.jsonl` 每个选项一行 | 一个选项一个语义单位；整个菜单（问题 + 全部选项）为一组；不翻 `402` 里重复的选项标签（它是分支标记） |
| `402` / `403` / `404` | 选项分支、取消分支、结束选择块 | 不是独立翻译对象；仅提供选项去向/取消语义。取消等价于某选项时不要新造一个“取消”文本 |
| `355/655` 脚本、`357/657` 插件命令、控制变量、数据库 | 上游文本源审计未纳入时不可假设没有 | 若实际承载显示文本，另列 source surface/权限；先补用途与回填定位再送翻，不能混进普通剧情行 |

MV 不保证有 MZ 的 `H/S/T/V/PC` 这些文本类别，也没有 MZ 的 `message_state`；不要为了套 MZ adapter 编造它们。插件/UI/文本图片等来源以本游戏的实际审计结果为准。

## 3 说话人

- `101`/`105` 的 `speakerName` 有值时映射为可读说话人；空值时按上游语法/旁白处理，不凭空命名。
- 显示在选项前的说话人/角色标签用 `选项` 或上游 UI 标签；不要把选项写成角色对白。
- `402` 的选项标签不是第二份待译文本；说话人/情绪/资源 token 只进上下文，不写入 `EN`/`ZH`。

## 4 可见性、问题与上下文

- 对白正文可见；区分 `401/405` 中空行、纯格式/控制符、纯变量/数字与自然语言。没有自然语言的 B 行留 `skip` 并记录，不静默删。
- 玩家可见之外，**别漏掉** `Troops.json` 的敌群事件、公共事件、数据库/插件 UI、插件 JS/参数里写死的文字；未审计来源记 `unknown`，不能反推“事件图没有=游戏没有”。
- 菜单问题来源（通用 `question.basis`）：
  - 紧邻/上游确认的 `101/105` 问题 B → `direct_text`；
  - 没有直接问题，但上游能给出同流前序显示消息候选 → `displayed_message`，有几个候选就保留几个；
  - 上游确认无本地问题 → `none`；
  - 调用者上下文未知 → `unknown`；静态不可达 → `unreachable`。
  - MV 没有 MZ 的 `menu_message_context.jsonl` 时，不要伪造它；直接从事件图的显示流/词法 guard 与调用关系取证，证据不足就标 unknown。
- `activation` 取事件页触发条件（MV 页面从后往前选满足页）；`guards`/`choice_path` 是词法上下文，不是完整运行期条件。跨 `119` 跳转、变量写、脚本/插件改状态时要在报告里说明限制。
- 共用 B/C 被多处调用时按自身显示流成组；调用方条件放上下文，不复制译文，也不强绑某一个调用者。

## 5 控制符与掩码

- MV 原生/常用控制符示例：`\V[n]`、`\N[n]`、`\C[n]`、`\FS[n]`、`\ME[文件名]`、`\SE[文件名]`、`\W` 等；插件可能引入 `<...>` 或别的显示标签。以本游戏引擎/插件实际文本为准，**不要假设 MZ 的 `<center>`/`<Auto Height>` 在 MV 也有**。
- 送翻前用 `story-translation-pipeline/scripts/mask.py` 的 `rpgmaker` 保护器（按实际源码中的控制符调整），翻译后还原并核对控制符/变量/换行的多重集；真换行和 `<NL>` 都按回填器的约定保留。
- 选项目标是 `102` 的选项文本；`402` 的重复标签、`401/405` 行号、脚本表达式和资源名都不是可翻自然语言。

## 6 输出与验收

- 交付给 `story-text-prep` 的输入至少包含：B 的 `line_ids`、D 的父 `block_id`、C 的选项顺序/分支目标、`guards`、`choice_path`、`activation`、`calls`/label 信息；按通用契约再生成 `text_catalog`、`context_groups`、`line_map`、`coverage_manifest`、`scenes`、`contexts`。
- 独立校验：单元/事件页/公共事件/敌群页数量与 `data` 一致；B/C/D 全覆盖；D 的 `block_id` 存在；选项记录数=各 `102` 选项总数；所有 `guards`/`choice_path` 引用存在；不把 `402/403/404` 当重复文本或独立节点。
- 报告注明未验证项：没有 MV 编辑器/Playtest 时，只能说结构与引用校验通过，不能宣称编辑器能打开、实机显示已验证、跨跳转路径已完整求解。
