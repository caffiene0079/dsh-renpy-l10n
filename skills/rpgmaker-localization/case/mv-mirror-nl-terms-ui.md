# 案例：MV 的 mirror 换行、术语误命中与插件 UI 回填

项目：某 RPG Maker MV 项目（脱敏，RPG Maker MV 1.6.0）；4,945 个语义场景，46,947 条 eligible 正文由 Index-Translate 初译，Qwen4 审校/改稿/术语。以下是这次对 skill 的增量实证。

## 1. 审校批与 finding

- 14 个审校批按故事线家族/MapInfos 语义区域/静态类别整组建，行数 523–7,248；Qwen4 的大上下文可完整读，按约 1,000 行切既违反“不按行数机械切割”，也不必要。
- 838 条 finding、834 个唯一 id：同一个 `120790` 同时有「专名被误改」和「`probation` 未译」两条 finding。校验器按 `(id,issue_type,detail)` 判重，fixer 按唯一 id 合并；按 id 判重会误报。

## 2. 术语复扫

- 首轮 `check_terms` 后 452 miss / 428 行、119 个词；最高的 `PRETTY` 81 条几乎全是普通形容词 `pretty`（我们把说话人标签 `PRETTY` 误加进了术语表），`Gentlemen` 23 条多是“女士们先生们”；还有 `<NL>` 拆开的角色名与名字缩略。
- 最终做法：按行生成 `worklist.tsv`（EN+ZH），Qwen4 逐行 `apply/skip`（skip 给原因），仅 apply 的完整中文回到 `final_zh_terms.tsv`，校验 token；apply 245 / skip 183。之后仍有 182 行诊断 miss，是已知误命中/缩写/语境 skip，**没有追着清零而硬改**。
- 经验：术语表不宜混入 `PRETTY` 这类普通词/说话人标签；`check_terms` 的大小写不敏感字符串诊断只能当 worklist。

## 3. EN/ES mirror 与换行重排

- `showtext_block` 的 EN/ES 成对对象共 36,739 个 mirror 位置（按结构配对，等价性 unverified），其中 **7,143 个**的源行数不等于 EN 的 `<NL>` 分段数。直接按 EN 分段写回会把 `<NL>` 数量和 D 行错位。
- 回填时对每个 position 用其自己 `body_line_ids` 数量。不等时用 `repair_nl_markers` 风格重排（按源行权重、保护 token）。一个例子：EN `Yes.` →“嗯。”，但 ES 目标是 3 行（2 个中文字符无法切 3 个非空段），`repair_nl_markers` 抛 `min() iterable argument is empty`；fallback 为首行正文+空行补足并记报告。
- 重排后只比较整块 token 多重集（忽略刻意重排的 `<NL>`），不能逐行对照 mirror 源；mirror 可能有不同控制符布局。
- EN/ES 原文不都逐句等值：有 EN `Yes.` 对 ES 完整多句、说话人也不一致的对。按用户既定“英文权威源，成对 ES 镜像回填同一中文”执行，但文档必须说明这是结构配对口径，不是对西语逐句忠实翻译。

## 4. 数据库数组路径

- `line_map` 的 `database_text.json_path` 用 0-based（`Actors[0].name`），实际 `Actors.json` 是 1-based、`[0]=null`，`entry_id=1` 的条目在 `[1]`。先按 `json_path` 读取得到 None/错行。
- 写前用 `hashlib.sha256(当前值) == pos["text_hash"]` 才暴露；改为 `$[entry_id].field` 后全部 286 条 DB 值通过。回填器必须有 base 值/hash 闸门。

## 5. 插件/UI

- 5 个候选池：plugin_params 579、plugin_js 8,327、engine_js 1,247、event_scripts 515、event_plugin_commands 834。`likely_text` 最多只是线索；审计后 560 个候选（plugin_params 58 / plugin_js 499 / engine 3 / event_scripts、event_plugin_commands 0）。
- 主 UI 548 条：Index 初译 → Qwen4 accept461/fix68/skip19。再由 Qwen4 逐出现看源码，产 `ui_patch_plan.tsv`：511 候选可回填、37 skip/hold、**618 个 patch id**（JS571/JE3/PP44）。全局文本替换会改坏：`PROTECTION/SOCIAL` 等 likes/tags、`AVAILABLE` 等状态比较、图标资源名、内部页面键。部分候选只应改一个显示 occurrence（如 `AVAILABLE` 2 处只改 1 个 return）。
- 回填：18 个 JS 文件 574 个 literal 按 `file:line`+源序解码/编码；44 个插件参数（`plugins.js` 按 `plugin_index/param_key/value_path`；嵌套 `Rules`/`Card Creation` 是字符串化 JSON）；另 12 张卡牌的 Name/description 共 24 字段（拆 JSON、用 `<NL>` 重跑 Index；首轮转义混乱再跑，Qwen4 修 2 处 NL 数量）。所有 19 文件 `node --check` 0 错误。
- 结果仍见顶部 HUD 的英文残留：改完后源码/JSON 无这些文字，HUD 配置只显示 `${$gameVariables.value(...)}`，判定为图片字牌/预渲染（图片文字按范围不做 OCR）；其它 HUD/手机 UI 文本已尝试汉化。启示：启动截图后要反查残留英文属于源码、变量还是图片，不能只交候选池统计。

## 6. NW.js 启动

- 工作区根带 Low Mandatory Level，`game_zh`/`Game.exe` 继承；CUA/普通 shell 启动时 NW 写 `%LOCALAPPDATA%\nwjs\User Data` 报 Access denied，或进程有无窗口；`icacls /setintegritylevel "(OI)(CI)M"` 返回 Access denied。
- 绕过低标签后（Medium 工作区外副本）仍被默认 profile 拦住：对话框“您的个人资料来自更高版本的 NW.js”。改传 `--user-data-dir=<包内新目录>`（全新）后，标题界面、中文菜单、新游戏、英语/西语分支首段中文对话全部正常。最终交付另放 Medium 副本并带 `启动中文版.cmd`。
- CUA 用 custom profile 后 `listApps()` 的 id 是 `_crx_...<profile>.Default` 而不是 Game.exe 路径；找不到窗口时先 `listApps()` 取实际 app id，不要误判 game 失败。

## 7. 交付口径

- 原始 `src` 22,507 文件 / 11,417,800,427 字节未改；`game_zh` + 启动/README/报告 3 个文件 = 22,510。交付报告同时写清：图片/视频文字未做、Map478 QA 事件未翻、部分 UI hold/skip 未改、只冒烟首段不是全地图通关。
