# 插件 / JS / 插件参数里的可见文本

> 本文件只负责 **RPG Maker 的 UI 文本提取/可见性审计/安全回填** 细节；UI 文本的上下文契约、翻译标准与 UI 专用审校统一在 [`ui-localization`](../../ui-localization/SKILL.md)。必须把这批 UI 文本的 screen/widget/action/state/截图等上下文交给该 track；不要当孤立单词表翻。总流程见 `localization-director`。

适用：RPG Maker MV/MZ 中，玩家能看到的文本不只在事件和数据库里，还在启用插件的参数、插件 JS 字面量、核心引擎提示、插件/事件脚本设置的变量中。本文件管**怎么找、怎么审、怎么安全回填**；不要把插件 UI 当作“可选”后静默留英文。

## 候选池

对还原后的工程做机械抽取，先得到**每次出现一条**的 JSONL（至少 `id,file,line,literal_kind,text,likely_text`）：

1. 启用的 `js/plugins.js` 的 `parameters`（键 `参数名` 不是文案，值是候选；值也可能是字符串化 JSON）。
2. 启用插件的 JS 字面量（`js/plugins/*.js`）；停用/开发者编辑器插件不作为玩家 UI，除非确认运行。
3. 核心引擎 JS 字面量（`js/rpg_*.js`）。大多数是内部键/异常/调试；只收真正显示给玩家的词句。
4. 事件脚本（`355/655` 等）和插件指令参数。通常 0 条可见文本，但它们可能把 `"SOME_TEXT"` 这类值写进变量，被 HUD 再画出来；不要只看 literal 是不是在 `drawText` 里。示例入口：HUD 配置里的 `type:"Text"`，`Value` 可能是 `${$gameVariables.value(n)}`。

`likely_text` 只是启发式，不能当证据；常见反例：颜色 `rgba(...)`、资源/图标名 `Icon_Attack`、内部页面值 `pageResult`、对象键、文件名、`throw new Error`、开发 console 日志。

## 阶段 A：可见性审计（不改译文）

让审阅子代理逐文件看启用情况/源码上下文（模型与调用见 [`model-routing`](../../model-routing/SKILL.md)），输出：

- `visible_candidates.tsv`：`candidate_id, source_pool, file, line, text, count, kind, confidence, evidence`
- `ui_audit_summary.md`：各池总数/入选数、未收类别、低置信/需 lead 决定项。

要求：

- **保留代表 id 和出现次数**；同一文本可跨文件重复，聚合只为读起来方便，不能丢掉“每次出现”的来源信息。
- `evidence` 写为什么可见（`drawText`/窗口标签/存档帮助/提示等）；不能只写 `likely_text:true`。
- 不要把开发者工具（如 SRD SuperToolsEngine/HUDMaker 编辑器）、未启用插件、调试面板、资源文件名纳入。
- 对 0 条入选的池也要留结论（如纯代码/枚举，不含显示文本）。这与“候选面没有做”不是一回事。

## 阶段 B：初译与审校

- **初译必须由初译模型生成**（模型选择见 [`model-routing`](../../model-routing/SKILL.md)）；审阅/改稿子代理只审阅或改稿，不得自译充初稿。可用 UI 专用 system prompt + 项目术语表（`src,dst` CSV）；英文/西语混排的 UI 应在 prompt 里说明两种源语言。
- 每个候选先送审校子代理，输出 `ui_review.tsv`：`candidate_id, decision(accept/fix/skip), final_zh, note`。`skip` 用于初译输出仍不对或其实不是文案；skip 的 `final_zh` 留空。
- 保留全部受保护 token、`%1`/`%s`/`\c[...]`/`\n`、数字、颜色码；UI 拼接用的首尾空格按原文保留。短按钮用短中文，不写解释。
- **嵌套 JSON 参数**（如卡牌/规则/设置项的整段 JSON 字符串）不要整串翻译：拆出显示字段（名字/描述），用唯一行号或 `<NL>` 占位符分开处理。初译模型对带反斜线转义的描述容易误改转义，建议给源文本用 `<NL>` 等无歧义占位符，翻完校验数量再编码回 JSON。卡牌描述实测还会被模型多吐 `t`/`\t` 等转义残片；必须审校并逐项验证。

## 阶段 C：逐出现安全映射（最关键）

**不能把 text 里的英文全局替换，也不能只改 candidate_id 那个代表位置。** 同一个字符串可能既是显示文案，又是逻辑值/查找键；例：

- `AVAILABLE` 在状态机里被 `===` 比较，只有某个 `status()` 返回是显示用途；
- `PROTECTION`/`SOCIAL` 是 likes/dislikes/tags 数据，改所有出现会改变匹配；
- `Icon_Attack` 是图片资源名；`pageResult` 是 `_page` 值。

让审阅子代理或脚本逐个 occurrence 读源码上下文，输出 `ui_patch_plan.tsv`：

`candidate_id, decision(apply/skip), patch_ids, note`

- `patch_ids` = 真正可安全修改的**原抽取记录 id**（JS…/JE…/PP…），逗号分隔；无安全出现就留空，并在 note 写 hold 原因。
- 显示与逻辑双用：只列显示出现（如 `status()` return）；无法拆开就 hold。全部是内部键/状态的 hold，不能为了“看起来译完了”硬改。
- 以抽取记录 id 唯一点位，不按文本、不按整行 grep 替换。对 `plugin_params` 记 `plugin_index/param_key/value_path`；对 JS 记 `file/line/源序出现`。

## 阶段 D：回填与验证

1. `game_zh` 改前备份到 `ui_work/backup_before_ui_apply/`。
2. JS 字面量：按 `file:line` 读该行字符串 token（处理单/双引号与转义），解码匹配旧 `text`，用同引号类型编码新译文（含换行、引号、Unicode round-trip）；同一行多个目标按源序定位。不能用“replace 第一处”碰运气。
3. `js/plugins.js`：读 `var $plugins = [...]` JSON，按 `plugin_index/param_key` 改参数值；若 `value_path` 是 `parameters["Rules"].One` 这类字符串化 JSON，先解析内层、改叶子、再序列化，保留内层 escaped-quote 层次。
4. 全部修改文件用 `node --check` 语法检查；再启动游戏至少过标题→新游戏→首段对话。观察 HUD 等仍出现的英文，回查源码；若源码已无该英文，再查变量/图片字牌/预渲染资源，并记入交付报告的“图片/视频文字未做 OCR”限制。
5. 写 `ui_backfill_report.json`：changed JS files、literal ids、plugin params、skipped/holded 原因；最终报告写清“已覆盖”和“未覆盖”的可见面，不要只报总数。

## 最低交付清单

- `translation_work/ui_work/visible_candidates.tsv`
- `ui_audit_summary.md`
- `index_input.tsv` / `index_out/_all.csv`（或等价初译证据）
- `ui_review.tsv` / `ui_review_summary.md`
- `ui_patch_plan.tsv` / `ui_patch_plan_summary.md`
- `ui_backfill_report.json` + 备份 + JS 语法检查记录
- 如运行后仍见英文：截图 + 源码检索结果 + 归类（变量/图片字牌/未启用插件/失败/待修）。
