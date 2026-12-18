---
name: localization-director
description: "多引擎游戏汉化总流程（兼 Ren'Py / RPG Maker 适配器入口）：统一同一套文本盘点→场景触发图/UI上下文→文本准备→术语→初译→审校→改稿→可选附加润色及复核→最终审校→回填/实机验证。引擎只更换提取/上下文与回填适配器，不另立质量标准和流程。用户说整部游戏汉化、流程怎么走、下一步做什么、Ren'Py、RPG Maker、UI 文本、要交付时使用。"
---

# 汉化总导演（多引擎统一流程）

**核心原则：引擎只改变“怎么取文本、取什么上下文、怎么回填、怎么实机验证”；翻译、术语、审校、改稿与可选附加润色的流程和标准，对所有引擎和所有文本类型只有一套。**

- 两种引擎不是两条流程：`renpy-reverse-localization`、`rpgmaker-localization` 是**适配器**；它们只定义引擎的文本提取/上下文、回填、文件布局与实机方式。
- 任何来源/任何方式取得的文本（AST、事件图、JS、插件参数、数据库、截图/OCR、人工清单）都必须进入同一套 **text unit contract** 和同一套 gate；没有“UI 小字随便翻”“配置文件不用上下文”的旁路。
- 没有足够上下文（剧情的前置条件/分支 guard、UI 的屏幕位置与功能）的文本**不能直接翻译**；先补上下文，补不了标 `unknown/unresolved` 并停下，不得用词面猜。

## 统一主流程（所有引擎共用）

| 阶段 | 必须做什么 | 唯一归谁 / 产物 |
|---|---|---|
| **U0 立规矩** | 项目配置：names/术语起点、语言基线/人物声线卡/禁用词、可选附加润色的范围与授权、UI 语言与长度规则；写入 `consistency.md` / 项目配置。 | lead/项目；缺附加润色范围时对应复核 `BLOCKED`；缺声线配置时交付报告要显式写“未启用”，不能默认为已审 |
| **U1 全量盘点 + 上下文** | 枚举**所有**玩家可见文本：对白/旁白/选项/分支、菜单/按钮/设置/提示/通知/HUD/数据库/插件/系统文本；每项有稳定 ID、`kind`、`source_ref`、可见性与覆盖证据。剧情要有**场景/触发关系图**（节点、边、guard/entry condition、变量/分支）；UI 要有屏幕/控件/动作/状态/截图上下文。 | 引擎适配器 + `story-text-prep`（统一契约）；产 `text_catalog`、`coverage_manifest`、`scene_graph`、`ui_context` |
| **U2 归一分轨** | 归一到同一 `text_unit`/`line_map` 契约；按 kind 分轨：对白/旁白/选择/剧情文本 → **Story track**；按钮/菜单/设置/标签/提示/HUD/系统消息等 → **UI track**（`ui-localization`）。其它 surface 显式归类，不能留未分类。 | `story-text-prep` + `ui-localization`；不按“提取文件类型”分；菜单问题与选项不可拆 |
| **U3 术语** | 术语在翻译后、审校前定死：机械抽候选 → 逐幕审定 → 合并全局表 → 冲突裁定；UI 与剧情共用术语表，UI 专属简短术语另记。 | `story-translation-pipeline`；唯一权威 `terms.tsv` |
| **U4 初译** | **强制掩码** → 整场/按 batch ≤90 行初译；UI 按屏幕/控件上下文成组翻译，不是词表孤立翻。 | Story：`story-translation-pipeline`；UI：`ui-localization`（共用同一 ID/术语/掩码/回写合同）；`out_final` + 行数/占位符对账 |
| **U5 初轮审校** | Story 用 `proofreading-pipeline` 五类语义/可读性 + 项目声线/禁用词硬规则；UI 用 `ui-localization` 的 UI 专用评审（功能/屏幕位置/动作/状态/术语/长度/技术）。同一 3 列问题表 schema，可合并。 | `proofreading-pipeline` / `ui-localization`（**只判不改**）；更新 index/`ALL OK`/覆盖 |
| **U6 改稿 + 复审闭环** | 多路审校按 `id` 合并成**唯一** fixlist；fixer 逐条改 ZH；每个 finding 有落实记录。改完回 U5 复审受影响项；未复审不得进入下一 gate。 | `proofreading-pipeline` 合并规则 + fixer + lead；`fixes→final_zh` 或 `zh_final` |
| **U7 可选附加润色** | 不是每个游戏都有。先确认做不做、范围与授权；只改项目允许的行并保留 id、占位符与标签；写 `out/<group>.md` 只放改动行 + index。本仓库不提供这一环节的提示词或操作细则。 | 可选；没有/不做就跳过整段 |
| **U8 可选附加润色复核** | **做了 U7 就必须做**：独立复核检查每一处实际改动（changed ids）：越界、事实/主客/关系、项目范围/声线、可读性、技术；只判不改。缺范围→BLOCKED。 | 独立 gate；问题→fixer 只撤回/删减越界部分→复审 |
| **U9 最终审校** | 所有内容改动结束后，**在最后一版文本上**复审受影响场次：Story 走 `proofreading-pipeline`（合法附加改动不当“漏译/加戏”，改错事实/主客/关系仍报）；UI 走 `ui-localization` 复审受影响屏幕。旧审校/`ALL OK` 失效。 | `proofreading-pipeline`（终审）+ `ui-localization` 的 UI 复审；没有改过才能沿用 |
| **U10 回填/安装/运行期验证** | 适配器按各自安全映射回填（id/占位符/控制符/token 全对账）；静态校验 → 运行时验证：剧情分支/条件路径、UI 各屏幕、菜单、HUD、存读档、字数溢出、字体；截图与未验证项留痕。 | 引擎适配器（`renpy-reverse-localization` / `rpgmaker-localization`）；覆盖与实机证据 |
| **U11 交付** | 自包含中文副本/补丁 + 交付报告（配置启用状态、覆盖、实机证据、未验证、回滚说明）。**交付目录不预设：完成后统一询问用户成品放哪**。 | 本 skill + 适配器 |

**Gate 链（不得绕过）**：

```
全量盘点/上下文(G0) → 格式/ID(G1) → 初轮审校(G2) → 改稿→复审(G3)
→（可选）附加润色 → 附加润色复核(G4) → 最终审校(G5)
  → 回填/静态(G6) → 运行期/UI/分支验证(G7) → 交付
```

任何改稿、附加润色、风格/术语改变，旧审校结果对当前文本即失效；最终审校必须发生在**最后一版文本**。G0/G1 发现没有上下文、ID/覆盖断链、未分类文本，先修源信息再翻译；不允许跳 gate。

## 适配器接口（只负责“取文本/上下文”和“回填/实机”）

| 引擎 | 提取 + 上下文 | 回填 + 验证 | 引擎专属契约 |
|---|---|---|---|
| **Ren'Py** | `renpy-reverse-localization`：反编译/AST 导出、翻译节点与 id、**条件/菜单/跳转/调用 guard 图**、字体、screen/UI 注入 | 同 skill：重建 `zz_zh_dlg_*.rpy`、check_ids、lint、运行期验证 | `.rpyc/.rpa`、translate 块、`_()`、screen 字面量、`config`、字体豆腐块 |
| **RPG Maker MV/MZ** | `rpgmaker-mv-event-graph` / `rpgmaker-mz-event-graph` + `rpgmaker-localization`：工程还原、事件图与页面/开关/变量/自开关/公共事件条件、数据库/插件/JS/UI 可见文本审计 | `rpgmaker-localization`：batch `Bxxx` 合同、安全回填、`node --check`、静态/实机验收 | `Bxxx` 批、`proofs/index/notes/fixes`、data/插件/JS 文件 |
| 其它/自写 | 写一个遵守同一契约的 adapter；可复用 `story-text-prep` | 自写 safe-backfill + 运行期验证 | 只决定提取/回填格式，不另定判据 |

每个 adapter 必须交付/接受：

1. **TextUnit 契约**（统一字段，至少）：`id`/`source_ref`、`kind`（dialogue/narration/choice/menu/ui/system/db/plugin…）、`text`、`speaker`、`context_ref`、`line_map`、`visible/eligible`、`source_hash`、覆盖与用途证据。没有的标 `unknown`。
2. **场景/触发关系图（所有引擎都必须有）**：每个剧情场景节点有 `entry_conditions`（允许 `always`），每条边有 `kind`（顺序/选择/跳转/调用/返回）和 `guard` 条件；分支/循环/公共事件/选项路径、变量/开关/持久状态要能追。格式与最小字段以 `story-text-prep/references/scene-graph-contract.md` 为准。**Ren'Py 的 if/menu/jump/call 与 RPG Maker 的事件页/开关/变量/自开关/公共事件同属这一张图**——不要因为 Ren'Py 更线性就省略，也不要只有 RPG Maker 才有条件图。
3. **UI 上下文**：每条 UI 文本带 `screen_id/screen_title`、`widget_type`、`action`（点击/切换/进入什么）、`state`（normal/hover/disabled/on/off）、相邻标签/提示、`screenshot_ref`、长度/换行/快捷字约束、出现条件。具体格式与审校见 `ui-localization`。
4. 适配器负责**可信提取**（不能用文本相邻猜显示关系/触发条件）与**安全回填**（id、占位符、控制符、token、插件逻辑用途都核对）。它**不定义**翻译/审校标准，也不得跳过任何 gate。**冲突规则**：质量判据以 core skill（`proofreading-pipeline` / `story-translation-pipeline` / `ui-localization`）为准；引擎文件布局、回填方式以适配器页为准。

## 单一标准来源（不要复制/另立）

| 问题 | 唯一权威 |
|---|---|
| 文本契约、显示关系、场景图、ID/line_map、覆盖、UI 约束收集 | [`story-text-prep`](../story-text-prep/SKILL.md) + `references/scene-graph-contract.md` |
| 初译、术语、掩码、术语归一、三栏对照 | [`story-translation-pipeline`](../story-translation-pipeline/SKILL.md) |
| 审校、五类判据、项目声线/禁用词、合并 fixlist、改后复审 | [`proofreading-pipeline`](../proofreading-pipeline/SKILL.md) |
| 可选附加润色的流程与边界 | 见 [`references/adult-content.md`](references/adult-content.md)（本仓库只保留占位，不提供写法） |
| UI 文本的上下文、翻译法、UI 专用审校、屏幕级回填验证 | [`ui-localization`](../ui-localization/SKILL.md) |
| 模型/route/服务/子代理/并发/预算 | [`model-routing`](../model-routing/SKILL.md) |

引擎适配器 skill 里遇到与本表重复的质量标准：以本表为准；**由本表指向的核心 skill 维护**。引擎适配器可保留自己的文件布局/批次合同，但不得改写五类判据或另写一套“通过标准”。

## 文本类型路由（必须先分类，再翻译）

- **Story track**：对白、旁白、内心独白、选择菜单及父问题、分支后果文本、叙事性提示。走 `story-text-prep` → `story-translation-pipeline` → `proofreading-pipeline`。
- **UI track**：主菜单/暂停菜单/设置、按钮、标签、页签、下拉、开关、滑块、确认框、提示/错误、HUD、存读档界面、帮助/教程、插件窗口、键位说明等。走 `ui-localization`（专用上下文+翻译+UI 审校+屏幕级回填验证）。**绝不把 UI 当孤立单词表翻**：同一个“Play”在媒体控制/播放中是“播放”，不是“玩家”；“Text Speed”是文字显示速度，不是打字速度。必须看它出现在哪个屏幕、是什么控件、点了会发生什么、周围是什么字。
- **其它 surface**（数据库说明、插件参数、系统/报错文本等）：先判用途是叙事 → Story、界面/控件 → UI、纯程序内部键 → 不翻但要记录；没有 `kind`/用途证据不能送翻。

UI 与 Story 共用：同一个 `text_catalog`/ID 空间、同一份术语表、同一份 `consistency.md` 声线/禁用词/项目政策、同一 fixlist 合并规则、同一“最后一版复审” gate。**区别只是上下文合同和审校项（UI 不做人物声线/附加润色）。**

## 开始 / 卡住时看哪

- 引擎判定与适配器：Ren'Py → `renpy-reverse-localization`；RPG Maker MV/MZ → `rpgmaker-mv-event-graph` / `rpgmaker-mz-event-graph` + `rpgmaker-localization`；**总流程永远从本页 U0–U11 走**。
- 文本准备/场景图/UI上下文：`story-text-prep`；UI 专用：`ui-localization`。
- 具体引擎的手动步骤备忘见 `references/renpy-adapter-walkthrough-legacy.md`（旧 Ren'Py 流水账，仅作适配细节参考，编号不是标准）；RPG Maker 的适配细节看其 skill 本身。
- 模型选择/子代理派发：`model-routing`。
- 交付前必须回答：全量覆盖了吗？场景触发/条件图有吗？UI 屏幕/控件/动作/状态/截图有吗？审校是在最后一版上的吗？可选附加改动经过复核了吗？运行期验证过分支和 UI 吗？未验证项写了吗？

## 两条总原则

**边界问引擎，格式归脚本，意思与项目声线/语域归审校，个人风格好恶不设评审；可选附加润色的越界由独立复核负责；UI 文本用专用 UI 上下文与 UI 审校，不得当孤立单词翻。**

**所有脚本必须强制 UTF-8 输出。** Windows 控制台默认 GBK，脚本被管道捕获时中文会变乱码。每个 .py 开头都要有 `import sys; sys.stdout.reconfigure(encoding='utf-8')`。
