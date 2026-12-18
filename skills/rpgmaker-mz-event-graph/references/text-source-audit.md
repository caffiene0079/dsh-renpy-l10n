# 文本源审计：用途、覆盖、UI 与语言设施

事件图和消息状态回答“文本在哪里显示、和什么放一起”；本阶段在 [`story-text-prep`](../../story-text-prep/SKILL.md) 之前回答：

- 这条源文本是否被程序读取/比较/查找；
- 事件图外还有哪些可见文本面，没有处理的有哪些；
- 项目是否已有语言表或语言切换插件；
- 哪些 UI 约束可以明确归属到单条源文本；
- 源发生变化时怎样识别。

它产出的是**源文本元数据覆盖层**，不替代事件图，不生成翻译行号、owner 组和场景。数据契约见 [`story-text-prep` 的输入要求](../../story-text-prep/references/upstream-requirements.md)。

## 输入与输出

输入：

- 还原后的 `mz_project/` 与 `js/plugins.js`、启用的插件参数和 JS；
- `extracted/event_graph/`、`extracted/message_state/`；
- 若已有提取结果：`database_text.jsonl`、插件 UI 候选/人工选中表、`credits_pages.jsonl`、`commands.jsonl`、`anomalies.jsonl` 等。

建议输出到 `extracted/text_context/`：

```text
source_attributes.jsonl    # 源 ID、源族、surface、usage、source_hash、ui_constraints
coverage_manifest.tsv       # included / excluded_out_of_scope / unknown
existing_localization.json  # 语言切换参数、语言文件、启用状态
ui_constraints.json         # 单源显式约束+通道默认值+截图状态
dependency_report.tsv       # 需要处理的 code_referenced 源
README.md
```

配套的 `reports/text_context.md`、`_stats.json`、`_validation.json` 记录统计、限制和校验结果。

`source_attributes` 以 `source_id` 与已有源记录联接：

| `source_family` | 源记录 |
|---|---|
| `event_graph.text_lines` | 事件文本行 `D/H/S/T/V/PC` |
| `event_graph.choices` | 选项记录 `C` |
| 数据库提取 | `DB…` |
| 插件 UI 选择表 | `P…` |

不要另起一套源 ID；没有源记录时，在覆盖清单里写未知，而不是把它们塞进事件图。

## 用途判定

### 先取真实读取路径

优先记录数据流/代码中**真的读取这个源字段或变量**的位置：

- `111` 变量条件的左右操作数；
- 事件页/更高页条件中的变量比较；
- 脚本条件、`355/655` 脚本中的 `$gameVariables.value(N)`、`_data[N]`；
- `122` 控制变量的变量操作数；
- `357` 插件命令参数中会被求值的 JS 表达式（如坐标/显示表达式）；
- 原始事件数据里 `205` 移动路线的 `45` 脚本命令；**事件图不建模 `205/505`**，必须额外扫描原始事件，且不要把 `505` 镜像命令重复计数；
- 启用插件的项目 JS 中读取变量的位置（第三方 `js/libs` 不作为项目逻辑）；
- 显示文本里的 `\v[N]` 宏是**显示读取**，不能自动当程序键。

不要只做“全文搜索代码里有没有相同字符串”：

- 相同值可能来自完全独立的另一份数据（例如角色名同时是脸部变量值、通用 UI 词在插件注释里出现）；
- 反过来，消息正文被放入 holder 变量后，就算没有明显的同值字面量，代码也可能通过变量比较、索引或插件读取它。

### 分类

| 情况 | usage.kind | 说明 |
|---|---|---|
| 引擎显示字段，没有别的程序读取 | `display_only` | 仍需保留显示链证据 |
| 源值/变量被程序读取、比较、查找或作索引 | `code_referenced` | `program_refs` 记录节点、变量、插件文件等 |
| 一条文本同时含结构/键+显示片段 | `mixed` | 只翻显示部分，键/分隔符保留 |
| 未审计或证据不足 | `unknown` | 不要为了覆盖率伪装成已知 |

`basis` 应说明依据（例如显示命令、控制变量读取、数据库字段角色），`confidence` 为证据强度；`program_refs` 为本地引用，不进送翻场景。

### 显示文本与 holder 复用

当消息正文由变量链路显示时（典型：`var21` 存带说话人语法的原文，显示公共事件解析为消息 holder，再用 ShowText 显示）：

- 消息正文本身可能是显示文本，但 holder 变量可能被别的程序读取；
- 要区分“对自然语言正文的比较”与“对控制 token/语法码的比较”；
- 如果比较集合只是 `/...` 之类控制 token，控制 token 不在待译源里，自然语言正文仍可记 `display_only`；
- 如果 holder 被用来和自然语言文本比较、按文本查表或作索引，就必须标 `code_referenced` 并给引用；
- 把“holder 曾被读取”对整个消息类型一刀切标 `code_referenced` 也会制造大量误报；要记录读取的具体对象和用途。
- 显示链可能对正文做运行时替换（角色名、玩家名等占位 token）；这类 token 不是程序键，但必须在报告或下游格式保护中明确记录。

详见 [案例：显示文本、holder 与同值字面量](../case/display-text-usage-and-holders.md)。

### 控制变量文本

`122` 脚本写入变量的字符串既可能是 UI 标签，也可能是内部值：

- 被显示文本 `\v[N]` 使用、没有程序读取 → `display_only`；
- 有程序读取 → `code_referenced`，并列出读取节点/插件；
- 被移动路线脚本等当作图像/资源名读取的变量值也属于 `code_referenced`，不要因为外观像资源名就跳过；
- 既没显示、也没查到程序读取 → `unknown`，不要硬当自然语言。

### 数据库与插件 UI

数据库字段、插件参数 UI 往往和显示/逻辑共用一个源对象。未逐字段、逐插件审计之前：

- 仍可进入 `source_attributes`（带稳定 ID 与哈希）；
- `usage.kind` 标 `unknown`，`basis` 写审计待办；
- 在覆盖清单里写 included 但注明用途待审，不能写成 `display_only` 或“已安全”。

按字段/插件做读取路径审计后再更新；不要借“这看起来是 UI 文案”跳过审计。

审计时至少区分三类证据：

- **字段角色**：名称、描述、战斗消息、System 术语、类型标签、标题、货币单位等本身是显示角色；但名称类字段仍可能被用作条件；引擎支持 `111` 角色姓名条件（type 4 / subtype 1），必须检查实际事件数据是否使用，以及 JS/插件是否按名称比较或查表。
- **事件中的数据库文本引用**：`$dataItems[...].name/description` 等引用如果只进入显示变量、没有后续程序读取，仍是显示用途；如果进入条件、查找或资源名，就转 `code_referenced`。
- **插件 UI 参数**：先区分标签/词汇/格式参数与内部枚举/键；对标签值做代码比较/查表检查。代码里出现同值字面量只是候选，必须找到参数到该比较的数据流。

找不到足够证据的字段或参数保留 `unknown`；审计完成后才把可按角色/读取路径确认的字段改成 `display_only`。

### 源哈希

`source_hash` 用 SHA-256，哈希输入与下游 `source_text` 一致：事件文本行用该行 `text`，选项用 `option_text`，数据库/插件 UI 用其文本值。记录算法在 README；源变更/重新提取时用它识别未变单元。

## 覆盖清单

至少为以下来源各建一行（或可合并的等价类别）：

- 事件 D/H/S/T/V/PC、选项 C、Troops；
- 数据库/System、插件参数 UI（已选/未选分开）；
- 插件 JS 硬编码文案、核心引擎 JS；
- 制作名单、异常、语音/系统控制 token；
- 图片、视频；
- 已有语言表/语言切换插件。

列：`source_category`、`path_or_scope`、`status`、`reason`、`count`、`evidence`、`notes`。

- `status` 至少区分 included / excluded_out_of_scope / unknown；
- included 行的 `count` 之和要等于 `source_attributes` 行数（若采用统一源清单）；不能把只有部分来源纳入却说成 100%；
- 排除的也要记录，例如控制 token 标 excluded；未提取的图像/视频/插件 JS 标 unknown；
- 仅静态提取不能证明没有别的显示文本面。

## 已有语言设施

递归解析启用的（以及必要时停用的）插件参数，查找 localization/language/translation 类配置：

- 记录插件名、参数路径、启用标志、默认语言、配置文件、语言列表数量/内容；
- 核对配置的语言文件是否真的存在，并扫描工程里独立的语言文件；
- 不要把语言名称列表或插件默认 UI 文案当作已有译文/翻译键；
- 若有语言表，应先确认键和文件结构，不要另建平行体系。

输出示例字段：`language_features`、`enabled_features`、`configured_files`、`configured_file_checks`、`language_asset_files`、`notes`。

## UI 约束

- **单源**：只把能明确归属到该源文本的约束放入 `source_attributes.ui_constraints`，例如 102 选项行内的 `<Choice Width: N>`；
- **通道默认**：插件中的消息窗口宽度/行数、选项行高/最小宽度/最大行数等属于通道默认，不是每条文本的硬上限；放在 `ui_constraints.json`，标出可被事件运行时覆盖；
- 视觉引用只有在真实采集到截图/预览时才写；没有 MZ 编辑器/Playtest 就明确 `captured=false`，不能把默认配置伪装成视觉验证。

## 校验与报告

独立校验脚本至少检查：

- 源 ID 集合与各源文件对账，无重复/遗漏；
- 每个源哈希从原文重算一致；
- usage.kind 合法，`basis` 存在；display_only/unknown 的 program_refs 为空；
- 控制变量记录的 code_referenced 与重算的程序读取变量一致（读取索引要含事件节点、页面条件、`357` 参数、`205` 移动路线和项目 JS）；
- 数据库/插件 UI 的审计规则覆盖所有源属性，或把未覆盖项标为 `unknown`；不得以同值字面量代替真实读取证据；
- 消息 holder 的关键读取（如 111 比较、脚本读取）与 `display_only` 判定一致，且用于比较的 token 确实是控制 token；
- 覆盖清单 included 计数总和等于源属性行数，各类别计数与源一致；
- UI 显式约束数量与标签一致；通道默认与插件参数一致；截图状态真实；
- 语言设施探测结果与插件参数/工程文件一致；
- 依赖报告覆盖全部 code_referenced 源。

仍要明确：没有编辑器/Playtest 时无法确认运行期显示、换行和视觉；静态审计不是运行期验收。

## 测试工程经验

一个大型 MZ 1.8.0 工程在审计阶段得到：

- 32,495 个源属性（事件文本 30,660、数据库 1,669、选中的插件 UI 166）；
- 完成审计后：32,407 条 `display_only`、88 条 `code_referenced`（全部是控制变量文本，变量 63/66/137/186）、0 条 `unknown`；
- 1,669 条数据库字段和 166 条已选插件 UI 经字段/参数角色与代码读取检查后为 `display_only`；
- 变量 186 的 4 条资源名由 `205` 移动路线里的 `45` 脚本读取，事件图漏掉 205/505 时容易误判；补扫原始事件后归入 `code_referenced`；
- 发现 MessageCore 的 Text Language 能力未启用、`Languages.csv` 不存在，语言文件扫描为空；
- 独立校验通过（70/70），原有事件图和消息状态校验也保持通过。

这些数字只作量级和流程示例。
