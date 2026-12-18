# 场景、目录与上下文契约

本文件定义本 skill 的本地产物与送翻产物。字段名可为了适配现有工具而调整，但列出的语义不能丢。

## 1. 本地可信源

### `text_catalog.jsonl`

每个可显示的源文本出现一行——不是每个英文句子一行，也不是每条底层指令一行。

| 字段 | 含义 |
|---|---|
| `source_id` | 上游唯一的源出现 ID（回填键） |
| `translation_line_id` | 全局唯一数字行号；模型侧只用它 |
| `surface` | 上游定义的表面类型：对白、选项、显示文本块、提示、画面文字、界面文字等 |
| `display_role` | 在显示中承担的角色：对白、旁白、问题、选项、提示、界面等 |
| `source_text` | 用于翻译的原文；说话人/动作语法可另存，显示控制符保留给掩码阶段 |
| `speaker` | `code`、`name`、`syntax` 等分开存；显示名由它派生 |
| `source_ref` | 单元/语句/节点/位置，用于定位及回填 |
| `eligible` | `translate` / `review` / `skip` / `hold` 及原因 |
| `flags` | 空行、格式、动态、跳过、不可达、上下文未知等 |
| `usage` | `display_only` / `code_referenced` / `mixed` / `unknown`；程序引用位置放 `program_refs`（详见 [dependencies-and-coverage.md](dependencies-and-coverage.md)） |
| `ui_constraints` | 可选：`slot`、`max_chars`、`max_lines`、`max_width_px`、`visual_ref` 等；未知留空或标 unknown |
| `group_hint` | 可选的上游分组提示；最终 owner 以 `context_groups` 为准 |

例（ID 均为示意）：

```json
{
  "source_id": "dlg_0042",
  "translation_line_id": 1001,
  "surface": "dialogue",
  "display_role": "dialogue",
  "source_text": "The gate closes at dusk. Do you want to enter?",
  "speaker": {"code": "guard_a", "name": "Guard", "syntax": "calm"},
  "source_ref": {"unit": "map_02:event_07:page_0", "node": "n_17"},
  "eligible": "translate",
  "usage": {"kind": "display_only", "program_refs": []},
  "ui_constraints": {"slot": "dialogue", "max_chars": null, "max_lines": null, "visual_ref": null},
  "flags": {"dynamic": false, "skippable": false, "reachable": true}
}
```

### `context_groups.jsonl`

每个 owner 组一行：

```json
{
  "group_id": "flow:0021",
  "group_type": "narrative_flow",
  "grouping_basis": "display_flow",
  "member_line_ids": [1001, 1002, 1003],
  "readonly_context_line_ids": [],
  "menu_refs": ["m1"],
  "context_refs": ["unit:map_02:event_07:page_0", "callsite:..."]
}
```

- 一个 `translation_line_id` 只能出现在一个 `member_line_ids`（owner）里；只读引用列表可以多次出现。
- 菜单的问题若由本组的成员承担，问题行就是成员；若问题属于别的组/场景，只作为只读引用。
- `group_type` 可扩展；至少区分剧情流、独立选择菜单、提示批次、UI 批次、数据库批次、动态文本、hold 等。
- `grouping_basis` 标 `display_flow`、`source_scope` 等；没有完整显示流时使用回退分组，并记录原因（见 [visibility-and-grouping.md](visibility-and-grouping.md)）。

### `coverage_manifest.tsv`

覆盖清单是本地审计文件，不是送翻场景。建议列：

```text
source_category	path_or_scope	status	reason	count	evidence	notes
```

- `status` 至少区分 included / excluded_out_of_scope / unknown；
- 图片、视频、核心引擎、扩展界面等即使排除也要列出；
- 已有语言表/语言键要记录位置与状态；
- 不能把“没有从事件图提取”写成“游戏没有”。

### `dependency_report.tsv`（可选）

程序键与显示文本需要协调时，建议记录：

```text
source_id	usage_kind	display_refs	program_refs	decision	status	evidence
```

- `decision` 写清保留原文、显示与程序一起改、仅改显示、待定等；
- `status` 至少区分 open / coordinated / blocked；
- 不把程序键的原始标识混进送翻行；报告留在本地。

### `line_map.tsv` / `line_map.json`

至少包含：

```text
translation_line_id, source_id, source_occurrence_id, unit_id, node_id,
source_container_id, group_id, scene_id, text_hash
```

- 一个翻译行若覆盖多个底层源行（例如一个显示文本块由多条显示行组成），在这里登记一对多关系；
- 回填只认这个映射，不用翻译行号猜源位置；
- 上游源 ID、节点 ID 和结构 ID 不进入模型输入；
- `text_hash` 用于检测源文本变化。

本地还应保留翻译状态和项目版本（例如 pending / translated / reviewed / needs_retranslate / retired），使重新提取时能识别：

- 源语义单位未变：保留原译文和数字行号；
- 源文本变化：重新翻译或复审；
- 语义单位切分/合并：分配新行号；
- 占位符/控制规则变化：重新校验现有译文。

## 2. 送翻场景

### 行契约

默认格式：

```text
# scene 0012 | SFW
[1001] Guard｜EN: The gate closes at dusk. Do you want to enter?｜ZH:
[1002] 选项｜EN: Enter the gate｜ZH:
[1003] 选项｜EN: Wait outside｜ZH:
```

- `[id]`：全局唯一**数字**行号；切场景/重新分组不改变它；
- 说话人：可读名称（旁白、角色名、选项、系统等）；内部语法码只放上下文；
- `EN:`：原文，按工程约定保留显示控制符（由掩码阶段保护）；
- `ZH:`：翻译前留空，翻译后填中文；
- 每个场景行是一个语义单位；不要把一个单位拆成两行，也不要跨行合并。

### 语义单位

- 一条对话/旁白消息 = 一个单位（不是每个物理换行/排版行）。
- 一个显示文本块 = 一个单位；块里的多条底层显示行用约定换行标记（如 `<NL>`）保留。
- 一个选项 = 一个单位；同一菜单的各选项各占一行，但同属一个菜单组。
- 一个显示单位若必须映射多条源文本行，在 `line_map` 中登记一对多；
- 永远不要把一句话拆成两行，也不要为了压长度合并两句话。

### 禁止混入

- 上游源 ID、结构节点 ID、命令号、块号等内部标识；
- 只读上下文行、条件说明或 `#` 头之外的非翻译行；
- 空行、纯控制码行、系统/语音 token、编辑器不显示的注释；
- 说话人/情绪/动作语法前缀；
- 视觉资源的内部名称。

模型见到的场景不含引擎 ID；如果工具需要源路径，放在本地 `text_catalog` / `line_map`，不要放进送翻场景。

## 3. 只读上下文侧包

每个场景一份 `contexts/NNNN.json`，由调度器/提示词构建器读取；**不输出、不翻译**。使用翻译行号，不使用源 ID。

```json
{
  "scene_id": "0012",
  "content_rating": "SFW",
  "source_kind": "event_sequence",
  "activation": "静态进入条件（原文照搬或转述）",
  "line_context": {
    "1001": {
      "speaker": "Guard",
      "tone": "wary",
      "addressee": "Player",
      "relationship": "stranger",
      "conditions": []
    }
  },
  "menus": [
    {
      "menu_ref": "m1",
      "question": {
        "basis": "displayed_message",
        "candidate_line_ids": [1001],
        "upstream_status": "upstream_value"
      },
      "option_line_ids": [1002, 1003],
      "notes": ["问题由当前场景的显示消息承担。"]
    }
  ],
  "external_context": [
    {"line_id": 1001, "note": "由多个调用点复用，条件在本地源记录"}
  ],
  "uncertainty": []
}
```

### 问题来源（通用 `question.basis`）

| 值 | 含义 |
|---|---|
| `direct_text` | 菜单直接附带一个或多个问题文本块 |
| `displayed_message` | 一个或多个显示消息是候选父问题 |
| `none` | 上游确认本地没有问题（例如自解释 UI 菜单） |
| `unknown` | 上游无法确定（例如调用者上下文未建模） |
| `unreachable` | 菜单从所属入口静态不可达 |

- `upstream_status` 保留上游原始枚举，方便和提取器对账；
- 多候选时列出**所有** `candidate_line_ids`，不要挑一个；
- 无本地问题时不要编造问题；
- 调用者上下文未建模时用 `unknown`；
- 词法条件写“静态/词法”，不要写成已证明的运行期条件。

### 候选与只读引用

- 候选行可以在本场景内，也可以在别的场景；跨场景的用行号引用，必要时在 `external_context` 附上下文；
- 上下文侧包不创建翻译行，也不要求在场景文件里出现无 `[id]` 的行；
- 如果某个字段对读者没有意义，调度器可以精简；但不能改变问题来源、候选和条件的存在性。
- `line_context` 可选包含 `addressee`、`relationship`、`character_profile_ref`、`style_guide_ref`、`ui_constraints`、`visual_ref`；要标注哪些是上游事实、哪些是推断；
- 视觉/UI 上下文和运行期验收安排见 [ui-and-runtime.md](ui-and-runtime.md)。

## 4. 问题与上下文的归属

1. 一个选择菜单对应一个 `menu_ref`。
2. 一个 `translation_line_id` 只能有一个 owner：
   - 问题若是菜单专属的直接文本块，通常由该菜单组拥有；
   - 问题若本来属于剧情对白或别处，保留原 owner，菜单侧只读引用；
   - 多个菜单复用同一问题时，问题只拥有一次，其它菜单引用；
   - 调用者或别场景的上下文永远只读。
3. 全部选项归属唯一菜单组；不能把选项从前置问题中拆到另一个批次。
4. 归属需要修正时，改 `text_catalog` / `context_groups` 的 owner 关系；不要在翻译稿里复制一行绕过。

## 5. 冻结规则

- 送翻前冻结场景与数字行号；翻译中不改 ID、不重排、不合并/拆行。
- 重新分组而不改变源语义单位时，可以复用原 `translation_line_id`。
- 改变源文本的切分/合并等于改变身份，必须为受影响单位分配新行号，并重跑受影响场景。
- 重新提取时以源 ID + source hash + 语义单位对齐；源未变时保留译文，源变化时进入重译/复审。
- 回填前核对映射、行数和标签形态。
