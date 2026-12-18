# RPG Maker 回填合同

本流程输入是英文游戏，输出是中文副本 `game_zh`。回填阶段把最终表里**所有待译行**写进 `game_zh` 的 `data`（不是只写差异行）。本工作区**没有随 skill 交付的通用一键回填器**；请按本游戏的抽取结果和 `line_map.tsv` 写一个适配器，或在已交付项目里复用其工程专属脚本。

## 输入

- `game_en/`：英文原版，只读；记录文件数/总字节。
- `game_zh/`：复制自 `game_en` 的中文工作副本。
- `final_zh_terms.tsv`：`translation_line_id` → 最终中文；必须覆盖所有 **eligible id**（这里指进入送翻场景的 `translate/review` 行；`skip/hold` 的跳过体/不可达文本不纳入、不回填）。
- `line_map.tsv`：翻译行号 ↔ 一个或多个引擎源记录/定位。按 `story-text-prep` 的输出使用；`surface` 标明文本形态。
- 源抽取记录（事件图/文本源审计/`story-text-prep` 的 catalog/JSONL）：用于生成回填定位和验证。

## 适配器必须做的事

1. **全量**：对每个 eligible `translation_line_id`，把最终中文写回其所有源记录里的**可译字段**；不写未授权字段，不重建整个 JSON。
2. **surface 分派**（以该游戏源审计实际发现的为准，不同游戏可能不同）：
   - 对白/显示文本：按记录定位替换文本字段；一个翻译行对应 `ShowText` 多个源行时，按 `<NL>`/换行约定拆分并核对段数。
   - 选项/菜单：只替换选项文字，不改选项索引、分支目标、变量写入等结构。
   - 文本图片、提示、数据库、插件命令等：只替换各自的文本参数，不改数值、条件或脚本骨架。
   - 事件内嵌 JS / 插件命令中的对话：替换字符串 literal，保留引号、转义、函数调用与控制符；修复清单中的脚本问题后用 Node 等做语法检查（例如 `new Function(script)`）。
3. **控制符和占位符**：`\V[n]`、`\N[n]`、`\C[n]`、`\FS[n]`、`\ME[...]`、`<center>` 等以及 `<NL>`、项目占位符必须原样回到译文；不要因为位置变化而改名或改编号。用多重集/逐类数量比对，不只看总行数。
4. **写前核对当前值**：
   - 若基准数据仍是英文源，核对当前字段确实是抽取记录里的源文本（`rec["text"]` 是英文源）；
   - 若你是在上一版中文数据上做二次回填，核对基准是那份**中文基准**，不要把英文源 `rec["text"]` 当作旧中文；
   - 不匹配就停下来报告，不要强写或猜测。曾出现的错误是 `control variable literal mismatch`。
5. **写回报告**：列 changed files、每个 surface 的 updates、unsupported/unknown、errors；报告与最终文件能对账。

## 多位置与数据库：本项目实测坑

### ShowText 的多位置（EN 权威 + ES mirror 等）

- 同一个 `translation_line_id` 可能对应多个 `positions`（`authoritative`/`mirror`）。回填前必须逐 position 计算 `body_line_ids` 的数量。
- 各 position 的行数不保证相同：有些 mirror 的源行数与权威 EN 的 `<NL>` 分段数不同（实际规模/案例见 [case/mv-mirror-nl-terms-ui.md](../case/mv-mirror-nl-terms-ui.md)）。不能把同一个中文按 `<NL>` 拆成 N 段就写进不同行数的 mirror。
- 行数不等时按该 position 的源行权重/标点做 **token 安全的换行重排**：先把中文 `<NL>` 展平，再在合法边界重新插入；控制符（`\C[...]`、`\N[n]`、`\V[n]`、`<c:...>`、`\.` 等）必须保持完整且不跨行拆断。绝不能把 `<NL>` 插进 `\C[...]`、`\N[n]`、`<c:...>` 内部。
- 极端情况：可用字符数小于目标行数（实测 EN `Yes.` → 中文“嗯。”对 ES 3 行）时 `repair_nl_markers` 可能抛 `min() iterable argument is empty`；必须有 fallback：正文放首行、其余目标行留空（并记报告），或者另定策略；不要让回填整体失败。
- 重排后按**整块**翻译的受保护 token 多重集校验（忽略刻意重排的 `<NL>`），不要拿 mirror 原文逐行 token 对照：西语原文可能与英文控制符/断行不同，逐行比对会大量误报。
- `pair.line_count_match=false` 或 `equivalence=unverified` 时不要把“结构配对”当“逐句等义”。回填前留 pairing 证据，由 lead 明确：按用户口径同中文覆盖、还是对某段单独处理。不要把西语镜像被英文内容覆盖说成“忠实翻译了西语原文”。

### 数据库数组与 `text_hash`

- RPG Maker MV 的 `Actors.json`/`Items.json`/`Weapons.json` 等是 **1-based**（`[0]` 为 null）；`story-text-prep` 的 `line_map` 可能给出 0-based `array_index` 或 `$[0].name` 这类 `json_path`。只按 `json_path` 写可能整体偏一行（案例见 [case/mv-mirror-nl-terms-ui.md](../case/mv-mirror-nl-terms-ui.md)）。
- 数据库表以 `entry_id`（或可靠的字段定位）解析目标行；若必须用生成器给的 path，先用实际当前值和 `text_hash` 校验，不匹配就停下来报告，不要强写。
- `text_hash` 前后都要核：建议每次写入后重新读取/再验证值等于 `final_zh`（或重排后的对应段）；至少记录更新计数，确保没有把同一源字段映射两次/漏一次。

### 插件参数 / JS 字面量

- 插件 UI 不是按整句文本全局替换：先用 [ui-plugin-text.md](ui-plugin-text.md) 的 `visible_candidates.tsv`、`ui_patch_plan.tsv`（含每个出现对应的 `patch_ids`）确认安全，再按原抽取记录 id 回填。
- `js/plugins.js` 可用 JSON 解析 `var $plugins = [...]` 后改 `plugins[plugin_index].parameters[param_key]`；有些参数值本身是 JSON 字符串（如卡牌插件的 `Rules`/`Card Creation`，甚至内层还是 quoted JSON），要 JSON-aware 解析并保留转义层次。
- JS 字面量按 `file:line` + 源序 occurrence 定位，解码旧值→校验→按原引号类型编码；不能简单沿整行 `.replace()`，同一行可有多个字面量或同名键。改完 `node --check` 每个修改的 JS 文件，并做运行冒烟。

## 最小算法

```text
for lid in final_table:
    for row in line_map[lid]:
        loc = resolve(row)                          # unit/command/field, not by line number
        verify(current_base_value(loc) == expected_base(row))
        new = render(final_table[lid], row, game_rules)
        verify_same_structure(expected_base(row), new)
        write(loc, new)
report(...)
```

不要用“同值字符串在整个 JSON 里搜索替换”当定位；同一字符串可能是多个对象的字段或程序查找键。`story-text-prep` 的 `line_map`、用途证据和 `dependencies-and-coverage.md` 是这里的事实来源。

## 写回后的验收

- 每个 eligible id 都有最终中文，源记录/文件一个不漏、一个不多（对缺失/多余分别报）。
- 每个 source surface 都有覆盖计数；unknown/unsupported 留明确清单，不能静默跳过。
- 旧原版英文的**文件数和总字节**与开始时一致；中文副本文件数与原版一致（或解释性说明 UI/资源增删）。
- 全部 data JSON 可解析；控制符、`<NL>`、占位符、玩家名/角色名占位符与源一致；无空译、漏译、禁用词（按项目表）。
- 所有 script repairs 有权重/语法验证（如 13/13 这类数字来自项目，不是通用常量）。
- 所有修改的 JS/plugins.js 做 `node --check`；插件/UI 按 occurrence 报告 changed files/patch ids；未处理项（颜色、内部键、资源键）有 skip 原因，不能静默丢掉可见候选。

## 现成参考

- `case/rebuild-mz-63-batches.md` 记录一个 2026 年 MZ 项目的实际数字、踩坑和当时使用的工程专属原型脚本名；它们是**参考实现**，不在本 skill 的 `scripts/` 里，不要当成可直接运行的工具。
- `rpgmaker-mv-event-graph` 与 `rpgmaker-mz-event-graph` 的 references 提供事件/文本的记录结构；`story-text-prep` 提供回填定位契约。
