---
name: story-text-prep
description: "所有引擎共用的文本准备：把逆向/提取得到的游戏文本整理成标准待翻译输入（源 ID/全局数字行号/可见资格/程序用途/显示流或 fallback 分组/菜单-父问题原子/回填映射）；提供跨引擎统一的 scene_graph/v1 场景触发图（节点 entry_conditions、边 guard/choice、变量/未解决）与 UI 运行期约束上下文；输出 [id] 说话人｜EN:…｜ZH:… 场景 + 只读上下文。覆盖程序键/查找依赖、可见文本覆盖清单、控制符掩码、动态文本、多候选与术语。用户提到待翻译文本整理、场景触发条件、上下文分类、翻译批次、选项父问题、数字行号映射时使用。"
---

# 剧情文本 → 标准待翻译场景

## 这个 skill 解决什么

游戏剧情文本往往分散在事件指令、脚本、变量、消息库和数据表里。逆向/提取阶段能拿到字符串和位置，但这些原始字符串还不能直接送翻译：

- 同一个 “Yes” 可能属于不同菜单，含义不同；
- 同一段台词可能在多个显示路径出现；
- 选择菜单的问题可能由别处的一条消息提供，也可能根本没有问题；
- 有些字符串是系统 token、格式控制符、空行或不可达内容；
- 提取时按文件类型拆批，会把问题和选项拆开。
- 显示文本也可能被程序用于比较、查找或作为键，不能只看显示位置；
- 玩家可见文本可能藏在事件流之外的来源里，不能把“没出现在事件图”当成“游戏没有”。

本 skill 把上游提取结果整理成：

1. 本地可信源：源文本、资格、用途、覆盖清单、显示关系、上下文、回填映射；
2. 送翻场景：每个语义单位一行，ID 稳定，只含待译内容；
3. 只读上下文侧包：说话人、条件、问题候选、UI/视觉约束、分支等；
4. 预检过的回填映射。

本 skill 只做抽取与翻译之间的上游准备，不做反编译、事件图重建、实际翻译、审校或回填。

**本页是文本准备契约与验收判据，不提供现成的抽取/场景化脚本。** 输入目录、catalog、context、line_map 的构建要按你的上游事件图输出实现；MV/MZ 的具体适配见 `case/`。

本 skill 以剧情/选择文本为主；其它可见文本来源可以按同一契约分通道处理，也可以在覆盖清单中明确排除或标未知，但不能因为没进入剧情数据就当游戏没有。

**读者无需知道任何先前会话、项目或特定引擎。** 引擎专用做法全部放在 `case/`，需要时再查阅。若你现在只有原始字符串而没有显示关系、菜单结构，先看 [references/upstream-requirements.md](references/upstream-requirements.md)。

> 整部游戏从哪里开始：**所有引擎的总流程都从 [`localization-director`](../localization-director/SKILL.md) 进入**；本 skill 是其中通用的文本准备、场景触发图与 UI 上下文步骤。引擎适配器：Ren'Py → `renpy-reverse-localization`；RPG Maker → `rpgmaker-localization`。

## 核心术语

| 术语 | 含义 |
|---|---|
| 源文本出现（source occurrence） | 上游识别出的一个可显示语义单位：一条消息、一个显示文本块、一个选项、一条提示等 |
| 源 ID | 上游为该出现分配的稳定 ID，用于回填；引擎相关，格式由上游定 |
| 翻译行号（translation_line_id） | 送翻场景中的全局唯一数字 ID；模型只看到它 |
| owner 组 | 拥有某个翻译行号的上下文组；一个行号只能属于一个 owner 组 |
| 上下文侧包 | 与场景一同提供给翻译/审校的只读上下文；不是待译文本 |
| 显示流 | 文本在游戏执行中显示的关系与顺序，包括分支、菜单和调用的上下文 |
| 资格（eligible） | `translate` / `review` / `skip` / `hold`：该出现是否进入待翻译视图 |
| 文本表面类型（surface） | 上游对文本来源/类别的标签（对白、选项、提示、界面等）；帮助路由与格式，但不直接决定分组 |
| 语义单位 | 一个完整的可翻译显示单位：一条消息、一个显示文本块、一个选项等；送翻行与回填的基本粒度 |
| 用途（usage） | 仅显示、程序引用、混合或未知；决定它能否直接翻译、是否需要与程序位置协调 |
| 覆盖清单（coverage manifest） | 本次准备覆盖/排除/未知的来源清单；不等于“游戏只有这些文本” |

## 上游输入

字段名不限，但至少要能辨认出：

- 每个源文本出现的唯一 ID、文本内容、文本表面类型、出处；
- 该出现的显示资格、动态/空/格式标记、可见性和跳过/不可达状态；
- 文本之间的显示/顺序关系，尤其是菜单位置和问题来源；
- 每个选择菜单的选项顺序、选项到源文本的映射；
- 父问题的来源：直接文本问题、一个或多个前序显示消息、无本地问题、上下文未知或不可达；
- 条件/分支/调用上下文，以及哪些只是静态/词法信息；
- 精确的源位置和回填所需的结构信息。
- 字符串的用途/程序引用证据（显示、比较、查找、键、资源名等）；
- 覆盖范围：哪些来源纳入、排除或尚未检查；是否已有语言表/本地化键；
- 已知的 UI 约束、视觉引用、说话对象/角色关系等可选上下文。

完整清单和缺失处理见 [references/upstream-requirements.md](references/upstream-requirements.md)。**没有这些关系时，不要用字符串相邻或文本猜测替代。**

**所有引擎的剧情触发图（scene_graph）是必需上下文**，不是 RPG Maker 专属：Ren'Py 的 `if`/`menu`/`jump`/`call` 与 RPG Maker 的事件页/开关/变量/自开关/公共事件都进同一张图。每个场景节点要有 `entry_conditions`，每条非顺序边要有 `condition`/`guard`，选择边挂 `choice_text_id`；没有图/没有条件证据就不能声称知道显示流或触发条件，未知放 `unresolved`。格式与最小字段见 [references/scene-graph-contract.md](references/scene-graph-contract.md)。

如果没有完整显示关系但有源作用域/顺序，允许用源作用域+上下文窗口做 fallback 组并标记；不能把 fallback 组伪装成完整运行期显示流。

## 硬规则

1. **源文本出现是身份，英文相同不是身份。** 同一句英文在不同菜单/说话人/分支是不同行，除非上游源 ID 本来就相同。
2. **本地保留源 ID，模型只看数字行号。** 上游源 ID、结构节点 ID 只留在本地映射；全局数字行号进入场景文件。
3. **完整本地可信源与简洁送翻视图分开。** 上下文不写进 `EN:` 列，不加额外列；放只读上下文侧包，由调度器按需渲染进 prompt。
4. **按显示流分组，不按提取文件类型分组。** 菜单、问题和选项是一个原子上下文，不能拆。没有完整显示流时，用源作用域+上下文窗口 fallback 并标记，不能冒充真实显示流。
5. **每个行号只属于一个 owner 组。** 其它场景/菜单对它的引用只读，不复制翻译行。
6. **问题来自上游语义，不靠猜。** 区分直接文本问题、一个或多个显示消息候选、无本地问题、上下文未知和不可达；多候选要全部保留，不能制造单一答案。
7. **只把需要翻译的自然语言放进场景。** 空行、格式行、系统 token、代码、纯资源名留在 catalog 标记；跳过体和不可达文本不静默删除。
8. **保护引擎/插件控制语法。** 送翻前掩码，翻译后还原并校验数量/顺序；具体的控制符清单属于引擎适配。
9. **不确定的上下文要标记。** 词法守卫不是运行期条件；调用者上下文没建模就标 unknown，不能为翻译编造限定。
10. **先冻结场景与行号，再翻译。** 翻译期间不许重排/改 ID；重新分组前先停翻译。
11. **先查用途，再决定可译。** 同一字符串可能既显示又被程序比较/查找；程序键、混合条目和用途未知的文本按依赖规则处理，不能只翻显示位置。
12. **覆盖要有清单。** 记录纳入/排除/未知的来源，优先检查已有语言表/语言包；不能从“事件图有没有”反推游戏有没有。
13. **UI 约束按实际处理，不能删译文凑长度；交付前要运行期验收。** 静态提取和翻译无法证明游戏内显示正确，未验证项必须写明。

## 快速路径

| 步 | 做什么 | 验收 |
|---|---|---|
| 1 | 收齐文本出现、用途/程序引用、覆盖范围与显示关系 | 每个出现有源位置；动态/跳过/不可达/问题来源有依据；覆盖与用途缺口有标记 |
| 2 | 建本地 `text_catalog`、`coverage_manifest` 和数字行号 | 资格明确；源 ID ↔ 行号映射完整唯一；排除/未知来源有记录 |
| 3 | 解析菜单、选项、父问题和上下文 | 菜单原子；问题要么是成员，要么只读引用 |
| 4 | 按显示流或 fallback 建上下文组和场景 | 不按 surface 拆；≤90 行；不拆菜单/句子；fallback 有标记 |
| 5 | 渲染 `scenes` + `contexts` + `line_map`，附 UI/视觉上下文 | 场景符合行契约；模型看不到源 ID；上下文不混入 EN |
| 6 | 预检后交接，安排运行期验收与备份 | 数量、ID、引用、掩码、场景大小、菜单完整性通过；运行期未验证项有记录 |

## 标准输出

送翻场景采用稳定的行契约：

```text
# scene 0012 | SFW
[1001] Guard｜EN: The gate closes at dusk. Do you want to enter?｜ZH:
[1002] 选项｜EN: Enter the gate｜ZH:
[1003] 选项｜EN: Wait outside｜ZH:
```

- 每个 `[id]` 是全局唯一数字行号；模型只输出带 `[id]` 的待译行；
- 行内只放原文/译文，上下文放侧包，不把条件写进 `EN`；
- 问题若在本场景内，就是普通行；若在别处，侧包引用它，不复制其译文；
- 一个语义单位一行；多行消息用约定换行标记保持为一个场景行，送翻前由掩码流程保护/还原；
- 说话人列用可读名称（旁白、角色名、`选项`、`系统`）；引擎语法码/情绪码只进上下文。

本地产物：

```text
text_catalog.jsonl          # 所有源文本出现；源 ID、数字行号、surface、eligible、source_ref
context_groups.jsonl        # owner 组、成员行号、只读引用、问题/分支关系
line_map.tsv / line_map.json  # 数字行号 ↔ 源 ID ↔ 回填位置
coverage_manifest.tsv       # 纳入/排除/未知的文本来源与已有语言表
dependency_report.tsv（可选） # 程序键/显示协调的引用、决策与证据
scenes/NNNN.md              # 送翻场景
contexts/NNNN.json          # 场景级/行级/菜单级只读上下文
scene_graph.json            # 通用场景/触发关系图（所有引擎必需；节点/边/entry_conditions/guard/choice/变量）
scene_manifest.tsv（可选）  # 场景/组/行数/各分类统计，供对账
```

格式、字段和语义单位粒度见 [references/scene-contract.md](references/scene-contract.md)。

## 分组与送翻边界

- **按显示流分组**：从上游事件/语句的显示关系出发，把对白、直接显示文本、选择菜单和相邻显示文字放在同一上下文；顺序有歧义时用分支上下文标注，不凭类型拆批。
- **菜单原子**：选择菜单连同父问题和全部选项不可拆。选项离开父问题会变成孤立的 Yes/No。
- **调用分离**：复用段/公共事件被不同位置调用时，目标文本按自身显示流成组；调用方条件和调用点做上下文，不复制成多份文本，也不给目标强绑一个调用方。
- **UI/提示/系统/数据库/扩展文本**不是 Story 场景：UI 文本走 `ui-localization` 的 UI track（屏幕/位置/widget/动作/状态/截图上下文），共享同一 ID/术语/line_map，但不共享人物的声线审校，也不能当孤立词表；不和叙事混成同一场景。
- 单场景目标 40–90 行；在对话轮次/时间/地点/选项边界切；不切一句话、不切菜单；不为凑行数拼无关事件。
- **场景与审校批的区别：** 这里的 ≤90 行是送初译的场景单位。RPG Maker 初译之后可以把多个场景合成 `Bxxx` 审校批（约 1000 ids/批），这不要求改回本 skill 的场景文件；批的 `proofs/index/notes/fixes` 合同见 `rpgmaker-localization`。本 skill 的 90 行上限只约束初译场景。
- 被别的场景/菜单引用的文本只做只读上下文；不要让同一个行号出现在两个待译位置。
- 没有完整显示流时，按源作用域+前后文窗口 fallback 分组，标 `grouping_basis`/原因；不伪造运行期顺序。
- 程序键/混合条目/用途未知的文本，先按依赖规则决定是否可译、是否需协调；不要混进普通场景行。

详细规则：[references/visibility-and-grouping.md](references/visibility-and-grouping.md)。

## 翻译时注意

这些是对翻译执行/提示词的要求；本 skill 不实际翻译：

- 先读上下文再翻；代词、省略、语气、人物关系由上下文决定，不逐行孤立翻。
- 说话人/情绪码是上下文，不是台词；旁白与对白分开处理。
- 选项对照父问题和分支语义，保留交互长度、取消含义与极性；没有本地父问题时不要硬造；多候选要全列并标歧义。
- 只翻待译行的 `ZH` 列；不改 ID、行序、说话人、EN 列，不输出上下文行，不增删行。
- 引擎/插件控制符、变量、换行等先按该引擎的掩码规则保护，再翻译、还原、校验；具体语法只在对应引擎案例里。
- 运行期拼接/变量表达式保留代码只翻模板；重复英文按 ID 独立；术语、内容分级和审校按项目流程。
- 有程序键依赖的字符串按依赖规则处理；不能只翻显示位置或把不同查找键译成同一个值。
- UI 受限时优先换行/调布局/允许的缩写；不要为适配而悄悄删除或压缩信息，overflow 要记录。
- 静态准备不能证明游戏内正确；交付前在独立的目标构建中做运行期抽查，保留备份，标明未验证项。

详细检查项：[references/translation-guidance.md](references/translation-guidance.md)。

## 送翻前校验

- [ ] 所有应有文本出现恰好有一个稳定行号；eligible 计数与源对账；
- [ ] 所有剧情场景已进统一 `scene_graph/v1`：节点有 `entry_conditions`，非顺序边有 `condition`/`guard`，选择边挂 `choice_text_id`；未知项进 `unresolved`（Ren'Py 与 RPG Maker 一视同仁）；
- [ ] 每个菜单的问题来源来自上游，已区分直接/消息/无/未知/不可达；选项全部归属该菜单；
- [ ] 同一个行号只在一个 owner 组，场景内不重复；
- [ ] 场景行格式符合契约，没有源 ID、条件或结构节点混入；
- [ ] 每个场景 ≤90 行；没有拆菜单、拆句子、跨场景引用被复制；
- [ ] 控制符/变量已按引擎掩码规则安排，还原路径已配置；
- [ ] `line_map` 能回溯源位置；unknown/unreachable/dynamic 标记明确。
- [ ] 程序用途/依赖已分类；混合条目和程序键有处理/协调记录；
- [ ] 覆盖清单记录了纳入/排除/未知来源，已有语言表/语言包已检查；
- [ ] UI 约束/视觉上下文已采集或标 unknown；没有为适配 UI 静默删减原文；
- [ ] 无显示流时的 fallback 分组已标记；运行期验收和源更新/备份交接已安排。

## 资料地图

| 要做什么 | 读什么 |
|---|---|
| 上游实际需要交什么、缺失时怎么办 | [references/upstream-requirements.md](references/upstream-requirements.md) |
| 场景文件、catalog、context、line_map、语义单位 | [references/scene-contract.md](references/scene-contract.md) |
| 可见/资格、显示流、菜单原子、问题归属、场景大小 | [references/visibility-and-grouping.md](references/visibility-and-grouping.md) |
| 通用 scene_graph/v1：所有引擎的节点/边/entry_conditions/guard/choice/变量 | [references/scene-graph-contract.md](references/scene-graph-contract.md) |
| 翻译提示、掩码、选项/分支/动态文本的通用注意 | [references/translation-guidance.md](references/translation-guidance.md) |
| 程序用途/显示与查找键冲突、覆盖清单、已有本地化设施 | [references/dependencies-and-coverage.md](references/dependencies-and-coverage.md) |
| UI 约束、视觉上下文、运行期验收、备份与源更新 | [references/ui-and-runtime.md](references/ui-and-runtime.md) |
| 常见误判与送翻前自查 | [references/pitfalls.md](references/pitfalls.md) |

**第一次使用顺序：** 本页 → [references/upstream-requirements.md](references/upstream-requirements.md) → [references/dependencies-and-coverage.md](references/dependencies-and-coverage.md) / [references/ui-and-runtime.md](references/ui-and-runtime.md) → 对应的引擎案例（若有） → 场景契约/分组参考。下面的相关 skill 只是可选示例，不是前置知识。

### 案例（引擎/场景特解）

引擎特解、历史实验和只在特定项目成立的状态枚举、ID 前缀、指令号、控制符都放在 `case/`：

- [case/mz-event-graph-adapter.md](case/mz-event-graph-adapter.md) — 把 RPG Maker MZ 事件图/消息状态映射到本 skill 的具体适配；含 MZ 状态到通用问题来源的映射
- [case/mv-event-graph-adapter.md](case/mv-event-graph-adapter.md) — 把 RPG Maker MV 1.6.x 的事件图 B/C/D 映射到本 skill；含菜单问题、控制符和覆盖范围
- [case/menu-question-ownership.md](case/menu-question-ownership.md) — 直接问题、前序消息问题、无问题 UI、多候选、不可达菜单的归属
- [case/ids-and-backfill.md](case/ids-and-backfill.md) — 源 ID/数字行号、重复英文、多行语义单元与回填
- [case/control-code-masking.md](case/control-code-masking.md) — MZ 控制符、说话人语法前缀、变量和换行怎么处理

MV 的文本出现格式与 MZ 不同，不要直接套 MZ 的 ID 前缀；按 `rpgmaker-mv-event-graph` 的 B/C/D 字段契约和上面的 MV adapter 做映射。

**维护约定：** 主 SKILL 和 references 只写与引擎无关的契约；特定引擎的指令号、ID 前缀、状态枚举、控制符和案例数字只放 `case/`。案例中的做法若被证明通用，再抽取为通用规则。案例不保留游戏名、角色名、地图/事件 ID 或剧情正文；数字为说明用。

相关 skill（可选示例，不需要先读）：

- 引擎提取示例：[rpgmaker-mz-event-graph](../rpgmaker-mz-event-graph/SKILL.md)、[rpgmaker-mv-event-graph](../rpgmaker-mv-event-graph/SKILL.md)
- 下游翻译示例：[story-translation-pipeline](../story-translation-pipeline/SKILL.md)
- 总流程入口（所有引擎）：[localization-director](../localization-director/SKILL.md)
- RPG Maker 适配器：[rpgmaker-localization](../rpgmaker-localization/SKILL.md)
- Ren'Py 适配器：[renpy-reverse-localization](../renpy-reverse-localization/SKILL.md)
