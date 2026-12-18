# 案例：菜单的问题、选项与归属

> 读前：本案例使用 RPG Maker MZ 1.8.0 的事件图/消息状态输出。`101` 是 Show Text，`102` 是 Show Choices；B 是显示文本块，C 是选项，G 是菜单节点；“消息变量”指对白通过变量和公共事件显示的模式。若只关心通用原则，先读 [SKILL.md](../SKILL.md)；MZ 术语与上游字段见 [mz-event-graph-adapter.md](mz-event-graph-adapter.md)。

一个 MZ 1.8.0 脱敏项目有 280 个选择菜单。上游事件图识别到：

- 227 个菜单有紧邻的 ShowText 父问题；
- 53 个菜单没有这种直接问题。

按通用契约，227 个直接问题记为 `question.basis = direct_text`；下面 53 个的映射见“通用 basis”列。

## 53 个无直接问题的真实构成

后续消息状态分析表明，它们不是“53 个消息变量问题”：

| 上游状态 | 数量 | 通用 `question.basis` | 在待翻译场景里的处理 |
|---|---:|---|---|
| 单个消息变量对白候选 | 34 | `displayed_message` | 问题行通常属于剧情流；选项与它同组 |
| 多个消息变量候选 | 4 | `displayed_message`（多候选） | 上下文列全部候选，标明多候选 |
| 只有 ShowText 候选 | 7 | `displayed_message` | 其中 4 个为空文本 B 块；其余是进度/标题等 UI，候选不等于问题 |
| 本地无消息 | 6 | `none` | 合法的 UI 菜单；不补问题 |
| 调用者上下文未知 | 1 | `unknown` | 不猜调用方台词 |
| 静态不可达 | 1 | `unreachable` | 默认 hold；保留源与原因 |

## 三种典型菜单

### 1. 直接 ShowText 问题

一个 101 文本块 “Do you want to proceed?” 后紧接 102 菜单：

- 问题块的译文属于这个菜单的上下文；
- 选项 C 与问题必须在同一个场景里连续出现；
- 如果问题块只服务这个菜单，可以让菜单组拥有它；如果被多个菜单引用，则只拥有一次，其它菜单只读引用；
- 不能把问题拆到“showtext 批次”、把选项拆到“choices 批次”。

### 2. 消息变量问题

剧情流里先有消息变量对白 “The gate closes at dusk. Do you want to enter?”，随后是菜单：

- 这条对白本来就是剧情行，保留它的 owner；不要让选项单独成批；
- 菜单上下文引用该行号；如果该行已在另一个场景，菜单场景显示它的只读引用即可；
- 选项仍然和该菜单在同一场景，翻译时能读到父问题。

### 3. 没有本地问题的 UI 菜单

例如补给/调试/键盘菜单，选项是自解释的：

- 照样保留为菜单组，问题和待译文本分别标明；
- 状态是 `no_local_message`，不是“缺数据”；
- 翻译选项时依靠菜单类别、选项本身和 UI 语境，不能硬加 “Do you want to...”。

## 结论

- 菜单是上下文单元，问题文本是它的一部分或只读引用；
- “无直接问题”不是“问题来自消息变量”的证据；
- 多候选、无本地问题、未知调用者、不可达都要原样进入上下文，不能在准备层被强行归一；
- 选项与问题分开成批会直接损失翻译上下文。

MZ 上游的具体发现见 [rpgmaker-mz-event-graph 的对应案例](../../rpgmaker-mz-event-graph/case/message-variable-choice-context.md)。MZ 状态到通用 `question.basis` 的完整映射见 [mz-event-graph-adapter.md](mz-event-graph-adapter.md)。
