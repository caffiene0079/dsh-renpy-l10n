---
name: ui-localization
description: "游戏 UI 文本的专用本地化 track（所有引擎共用）：按屏幕、控件、出现位置、作用和状态理解 UI 文本，而不是按孤立单词逐条翻译；覆盖菜单/按钮/设置/标签/提示/HUD/存读档/插件 UI，包含 UI 上下文契约、UI 专用审校（功能/位置/状态/术语/长度/技术）和屏幕级回填验证。用户说 UI 汉化、界面翻译、菜单按钮/设置/文本速度、UI 审校、插件 UI 文本时使用。"
---

# UI 文本本地化（UI track）

UI 文本是一个有**屏幕位置和功能**的交互文本，不是一个单词表。`Play` 在媒体/语音区是“播放”，不是“玩家”；`Text Speed` 是文本显示速度，不是“打字速度”。本 skill 负责在 `localization-director` 的统一流程里，给所有引擎的 UI 文本一套专用但共享的上下文、翻译与审校标准。

- 这是 `localization-director` **U2–U5、U9–U10 的 UI track**；不是独立工程流程，也不另立翻译/审校标准。
- 不负责：故事对白/旁白/分支选项（走 Story track：`story-text-prep` → `story-translation-pipeline` → `proofreading-pipeline`）；反编译/注入/回填实现（引擎适配器）；可选附加润色（UI 通常不进入）。
- **UI track 共用**：同一 `text_catalog`/ID、同一术语表、同一项目 `consistency.md`、同一 fixlist 合并规则、同一“最后一版复审” gate。它只是多一套 UI 专用的上下文与审校项。

## 1. 输入契约（没有上下文，不翻 UI 字）

每条 UI 文本是一项独立 `ui_id`（沿用统一数字行号）。同一英文在不同屏幕/控件/状态是不同项，**禁止按文本值合并或全局替换**。适配器至少提供：

- `ui_id` / `source_ref`（文件/屏幕/控件/JS 字面量/插件参数/数据库位置）
- `text`（EN）、可选旧译、`visible/eligible`、出现条件
- `screen_id` / `screen_title` / `panel_section`（它出现在哪个界面、哪个分区）
- `widget_type`：button / tab / label / menu item / toggle / slider / dropdown / tooltip / help / input prompt / notification / HUD / error / confirm dialog / 存档槽 / 其它
- `action`：点击/确认/切换后发生什么（打开、关闭、播放、存档、跳过、应用……）
- `state`：normal / hover / selected / disabled / on / off；`state_pair`（如 On/Off、Auto/Manual）
- 相邻的可见文字/上级标题/同组项目（如 “Playback / Play / Pause”）
- `screenshot_ref` 或屏幕预览；没有截图要标 `no_screenshot`
- 长度/排版约束：`max_chars`、`max_lines`、`max_width_px`、`max_height_px`；无法知道标 `unknown`
- 文本机制：`%1`/`%s`/`{}`/`[var]`/`\n` / `<NL>` / 快捷键/大小写、首尾空格等

上下文不全的 UI：记 `unknown`；影响功能的必须 `BLOCKED` 或先补上下文。**绝不能只看一份孤立单词表翻译 UI。**

**UI 与逻辑共用**的字符串：按 `story-text-prep` 的用途/依赖规则与 `rpgmaker-localization/references/ui-plugin-text.md`（RPG Maker）处理，必须用出现 id 安全回填；显示值不是逻辑值。UI 上下文也分“已知来源”与“推断”，推断要标注。

## 2. 先按“作用”分类，再翻译

| 屏幕/控件作用 | 翻译时看什么 | 例 |
|---|---|---|
| 媒体/语音播放按钮 | 动作、图标/邻近标签（Play/Pause） | Play → 播放；不是玩家、玩耍 |
| 设置项标签 / 滑块 | 设置的对象、旁边当前值、所在面板 | Text Speed → 文本显示速度（或 文字显示速度），不是 打字速度；Text Speed 的数值含义是文字逐字出现速度 |
| 设置开关/下拉的选项 | 所属设置项、状态/互斥项 | On/Off → 开启/关闭（或按项目规范）；Auto → 自动 |
| 存档/读档菜单 | 屏幕标题、槽位状态、动作 | Load → 读取存档；Save → 保存；Slot → 存档位 |
| 按钮/页签/主菜单 | 点了会发生什么 | Back → 返回；Quit → 退出游戏；Options → 设置 |
| 提示/帮助/教程 | 触发条件、上下文、跟哪一条设置/操作有关 | 不能翻成与该功能无关的字典义 |
| HUD / 状态 / 通知 | 屏幕位置、实时含义、状态变化 | 不能只看单词；与其他界面/术语保持一致 |
| 确认框/报错/输入提示 | 触发原因、用户要做什么 | 保留操作指令，不改语义和语气强度 |
| 故事内的选择菜单/父问题 | 不属于 UI；Story track，菜单原子 | 走 `story-text-prep` → 故事翻译/审校 |

**禁止按词典义孤立翻。** 先看“这个控件在哪里、控制什么、点击会发生什么、当前是什么状态、周围有什么文字”。没有动作/位置证据时不要凭 word sense 猜。

## 3. 翻译要求

1. **先理解功能，再确定中文**：看 `action`、屏幕/面板、同级控件，必要时看截图；不要把名词/动词同形词按最常见意思套。
2. **短而明确**：按钮/标签要短，但不得为短而丢功能；设置项用设置界面里常见的中文习惯说法。
3. **状态/配对一致**：On/Off、Auto/Manual、Show/Hide、可点/禁用、空槽/已用槽必须成对一致。
4. **共享术语**：同术语表/同一功能跨屏幕统一；UI 专属简称可进 `terms.tsv` 的 UI 子表（含 ID/上下文），不得与故事术语冲突。
5. **长度/排版**：在约束内；不知道约束就记 `unknown`，不要悄悄删意/截断/压到不可读；溢或换行问题报给 lead，必要时调布局/字号。
6. **占位/快捷键/格式**：原样保留 `%1`、`%s`、`{...}`、`[var]`、`\n`、`<NL>`、空格、大小写敏感项；不要改 key/程序查找值。
7. **跨 UI 一致性**：同一按钮在所有屏幕、设置和教程中的同一术语/动作保持一致。

## 4. UI 专用审校（与 Story proofreading 区分）

所有 UI 文本（所有屏幕）必须经本审校，再进入最终报告。判据共用 `proofreading-pipeline` 的“意思对不上 / 漏译或加戏 / 中文读不通 / 项目规则”语义底线；UI 追加下列必查项：

| 类别 | 查什么 | 反例 |
|---|---|---|
| `UI_FUNCTION` | 译文说的是不是这个控件**实际做的事** | Play（播放）→ 玩家；Text Speed → 打字速度 |
| `UI_CONTEXT` | 屏幕/分区/位置/状态下是否成立 | 把通用 Back 翻成“后背”；把 Auto 音乐/自动播放混用 |
| `UI_STATE` | 状态对/互斥项/当前值是否一致、可逆 | On 译 On 却 Off 译关闭；单选/复选、禁用状态错 |
| `UI_LENGTH` | 长度/行数/切行/溢出；是否偷偷删意 | 按钮被截断但无记录；长标签溢出无处理 |
| `UI_TERMS` | 同功能/同屏幕/同设置术语一致；和 terms.tsv 对齐 | 同一功能两屏两种叫法 |
| `UI_SEMANTICS` | 错译/漏译/加戏/指代不明（同 Story 五类） | — |
| `UI_TECH` | `%1`/`%s`/`{}`/`\n`/`<NL>`/空格/快捷键/大小写 | 改坏格式串、翻译变量名 |

输出：与 `proofreading-pipeline` 相同的 3 列 TSV：`ui_id<TAB>问题类型<TAB>具体说明`；问题类型取 `UI_FUNCTION / UI_CONTEXT / UI_STATE / UI_LENGTH / UI_TERMS / UI_SEMANTICS / UI_TECH`（语义错也可沿用 Story 的五类名，但需注明 UI）。每个 **屏幕** 要有覆盖结论；整屏没问题写 `ALL OK`。未改动的行/屏幕不写 PASS 行，覆盖清单记 done。

**审校是在屏幕上、按当前版本做的**：审校后再改任何 UI 文本 → 该屏幕审校失效，重审。UI 不做 Story 的人物声线/附加润色判断；除非项目明确指定，不要把故事声线卡套到按钮文字上（但全篇语气可以按项目的 UI 语气配置）。

## 5. 输出与回填验收

建议产物（路径由主管线指定）：

```
ui_catalog.tsv          # ui_id, source_ref, text, screen/widget/action/state, evidence, coverage
ui_contexts.jsonl       # 每条 UI 的只读上下文（可含 screenshot_ref）
ui_translation.tsv      # ui_id, final_zh（先有初译；不能自译充初稿）
ui_review.tsv           # 3 列问题表；每屏 ALL OK/问题；覆盖 done
ui_fixlist.tsv          # 唯一 fixlist（与 Story 的按 id 合并）
ui_backfill_plan.tsv    # 哪些出现可安全回填；逻辑值/双用字符串 hold 或 skip
```

回填必须由引擎适配器按**出现 id** 安全执行（Ren'Py：screen/strings/translate 对应注入；RPG Maker：按 `ui-plugin-text.md` 的出记录 id / 插件参数路径）。**逐出现**验证：显示正确、当前状态正确、长度/换行/字体正常、快捷键/占位符/Runtime 无异常。仅看静态文本不算验证 UI。

## 6. 门与关系（统一流程中的位置）

```
U1 文本盘点/上下文（适配器 + story-text-prep）
  → U2 分流：UI → 本 skill
  → U3 术语（共享 terms.tsv）
  → U4 UI 初译（带 UI 上下文，不是词表）
  → U5 UI 审校（本 skill；按屏幕/状态，五类语义+UI_FUNCTION/CONTEXT/STATE/LENGTH/TERMS/TECH）
  → U6 fixlist 合并/改稿/复审
  → U9 最终 UI 复审（最后一版）
  → U10 引擎适配器回填 + 屏幕级运行期验证
```

- UI 文本与 Story 共用 `text_catalog`/IDs/术语/fixlist/终审失效规则；但 **UI track 的最终 gate 由本 skill 的 UI 审校完成**，不是拿 Story proofreading 的声线/附加润色标准来审 UI。
- 统一流程、Gate 顺序、适配器接口、冲突裁决见 `localization-director`。
- 引擎取 UI 上下文：Ren'Py → `renpy-reverse-localization`（screen/strings/translate/AST；导出 screen 控件上下文）；RPG Maker → `rpgmaker-mv-event-graph` / `rpgmaker-mz-event-graph` + `rpgmaker-localization` 的 `references/ui-plugin-text.md`（数据库/插件/JS/事件脚本可见文本）。**引擎只负责提取/回填，不另立 UI 标准。**
- 项目语言/禁用词/UI 语气规则写入 `consistency.md`；未配置时不得凭个人 UI 译文口味扣分。
