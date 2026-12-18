---
name: rpgmaker-localization
description: "RPG Maker MV/MZ 适配器与文件合同（属于 localization-director 统一汉化流程）：源包恢复、事件图/触发条件与 UI 上下文提取、Bxxx 批合同、安全回填、静态/实机验收；翻译、审校与 UI 质量判据统一由 core skills 提供。用户说 RPG Maker 汉化、MV/MZ 汉化、RPG Maker 适配器、事件图、批合同回填、中文版交付时使用。"
---

# RPG Maker 游戏汉化

**输入**是一部英文 RPG Maker 游戏；**输出**是独立、可运行的中文副本（或补丁）+ 验收报告。原版英文只读。

> **本页是 [`localization-director`](../localization-director/SKILL.md) 统一流程的 RPG Maker 适配器，不是第二套流程或判据。** 总阶段、门、文本分轨（Story / UI）与标准来源看 `localization-director`。本页只定义 RPG Maker 的取文本/上下文（事件图、触发条件、UI 上下文）、`Bxxx` 批文件合同、回填、验收与引擎坑；翻译、审校、UI 判据统一用 `story-translation-pipeline` / `proofreading-pipeline` / `ui-localization`。**冲突裁决：质量判据以 core skills 为准，引擎文件布局/回填操作以本页为准。**

**范围：** MV/MZ 的事件图、场景与回填做法已有实测案例和合同；文本、审校、验收的通用步骤也可用于其它版本，但 XP/VX/Ace 必须先自行适配事件解释器、文本存储和回填。Ren'Py 适配器是 `renpy-reverse-localization`，总流程仍从 `localization-director` 走。

> **先读哪页：** 只做还原/事件图 → 对应的 `rpgmaker-mz-event-graph` / `rpgmaker-mv-event-graph`；只做文本准备 → `story-text-prep`。做完整游戏时，**总流程从 `localization-director` 进入**；本页是该统一流程的 RPG Maker 适配器合同。RPG Maker 的文件合同（`Bxxx` 批、`proofs`、`fixes`、`index`、`notes`）以本页为准；与通用页的旧逐场布局不同时，RPG Maker 按本页。翻译/审校/UI 的判据以 core skills 为准，本页不再另立。
>
> **它不是一键安装包。** 本仓库提供的是流程、合同、提示词和部分脚本；事件图/场景抽取和回填适配需要按具体游戏写代码或让 coding agent 按 skill 执行。不要承诺“装完就能跑”。

**需要自己写代码的环节（先看，别以为缺步骤）：**

- 第 1 章：工程解密/还原、事件图、消息状态、文本源审计、`story-text-prep` 的 catalog/scenes/line_map。
- 第 4–6 章：批格式校验器、fixes 合稿、最终术语归一/审计脚本；现成工具（`check_zh.py` / `check_terms.py`）只覆盖部分诊断。
- 第 8–9 章：回填适配器、静态验证器。
- 可直接运行的现成工具：`story-translation-pipeline/scripts`（`scene_format.py`、`mask.py`、`translate.py`、`extract_term_candidates.py`、`merge_terms.py` 等）、`proofreading-pipeline/scripts/check_zh.py`。
- 旧项目的参考实现可能在项目目录的 `scripts/` 里（如约 70 个脚本），但项目脚本不保证随 skill 交付；拿不到时按对应 `references/` 重写，不要把旧项目的批号/路径/白名单照搬。

## 开始前

- 先确认引擎/版本、目录形态、加密/工程标记、插件覆写；记录原版 `game_en` 的文件数和总字节。
- 工具：Python 3.10+；Node.js（校验事件内嵌 JS）；可用的 LLM 服务（模型选型与调用见 [`model-routing`](../model-routing/SKILL.md)）。`story-translation-pipeline`、`proofreading-pipeline` 的 scripts 是现成工具。
- 模型服务、路由、上下文、槽位、缓存与调用方式统一见 [`model-routing`](../model-routing/SKILL.md)；**不要把某个项目的 512k、端口或模型路径当通用常量**。当前服务上下文不足时先减小批次/分块。
- 只在中文工作副本 `game_zh` 写入；`game_en` 只读。所有 `--force` 前先解析绝对路径，不碰其他盘的原版。
- 开始前把与项目相关的**禁用词表**（若有）写进项目配置；没有就不要套用别的项目的词表。

## RPG Maker 适配器路径（对应统一流程 U0–U11）

| # | 阶段 | 谁来做 | 产出 / 通过门 |
|---|---|---|---|
| 0 | 原版与副本 | 本 skill | 原版 `game_en` 只读、中文副本 `game_zh`；原版数/字节已记 |
| 1 | 还原与场景化 | 事件图 skill + `story-text-prep` | 工程、事件图、文本源审计、`line_map`、`scenes`；ID 稳定、覆盖对账 |
| 1b | 插件/UI 可见文本候选（有则做） | 模型审可见性 + 初译 + 审校；UI track 走 `ui-localization` | `visible_candidates.tsv` → `ui_patch_plan.tsv`；只有按**出现 id** 核对过逻辑用途的字符串才回填；见 [references/ui-plugin-text.md](references/ui-plugin-text.md) 与 `ui-localization` |
| 2 | 初译 | `story-translation-pipeline`（格式桥+掩码+初译） | `draft_zh` 覆盖所有待译 `[id]`；行数/占位符/控制符一致 |
| 3 | 术语 | `story-translation-pipeline` 阶段一 + lead | `terms.tsv` + 决策日志；冲突有裁定、候选不丢 |
| 4 | 分批审校 | 本 skill §4 + `proofreading-pipeline` 五类判据 | `proofs/Bxxx.tsv` / `index/Bxxx.tsv` / `notes/Bxxx.txt` 覆盖所有场景 |
| 5 | 独立改稿与合稿 | 本 skill §5（fixer 子代理） | `fixes/Bxxx.tsv` → `final_zh.tsv`；每个 finding 有落实 |
| 6 | 最终术语复扫 | 诊断 `check_terms.py` + 项目术语归一/审计脚本 | `final_zh_terms.tsv` + worklist；字面/头衔例外已核 |
| 7 | 可选附加润色（本仓库不提供提示词或操作细则） | 自行处理 | 没有就跳过；做了则完成复核并重做最终审校 |
| 8 | 回填中文副本 | 见 `references/backfill-contract.md` | 全量已译行写回；0 errors、无漏译；报告可对账 |
| 9 | 验收 | 本 skill §9 | 原版字节/文件数未变；静态 0 errors；启动窗口能开 |
| 10 | 交付与沉淀 | 本 skill §10 | 报告、回滚说明；项目特解放 `case/`，不写回通用段 |

## 0 原版与副本

- 原版英文目录（下文 `game_en`）只读；复制成中文工作副本（`game_zh`）。原始目录与任何其他盘上的安装都不动。
- 新建的中文副本不要直接“在旧目录上改”；先记录原版文件数/总字节，验收时对照。
- 本文默认手上只有英文游戏、从初译开始；如果已有半成品中文草稿，也只能当 initial draft，不能因此跳过初译/术语/审校合同。

## 1 恢复、事件图与场景化

1. 用 `rpgmaker-mz-event-graph` 或 `rpgmaker-mv-event-graph` 恢复工程、建事件图、做文本源审计；按本游戏引擎源码处理下列指令：`Show Text`、`Show Choices`、条件分支/循环/标签/公共事件、`101/401 speakerName`、`104/109`、`122` 控制变量、`355/655` 脚本、`357/657` 插件命令、`409`。动态变量不能当纯文本。
2. 用 `story-text-prep` 生成：全局 `[id]`、来源 ID、场景、说话人、`EN:`/`ZH:`、`line_map.tsv`、上下文和覆盖清单。
3. 行契约：`[数字id] 说话人｜EN: 原文｜ZH: 当前译文`。`[id]` 不改、不合并、不漏；一个显示行对应多个源行时保留 `<NL>` 数量约定。场景 40–90 行是**初译单位**；后续审校可以合并多个场景成 `Bxxx` 批。
4. 先验：ID 唯一、`line_map` 完整、行数/控制符形状一致、菜单原子；再进入翻译。
5. 事件/数据库/静态文本不是全部可见面：检查启用的插件参数、插件 JS 字面量、引擎提示、事件脚本/插件命令。按 [references/ui-plugin-text.md](references/ui-plugin-text.md) 做“候选池→可见性审计→初译→审校→逐出现安全回填”；只用行号清单或 `likely_text` 不能证明覆盖。

## 2 初译

- 按 `story-translation-pipeline` 用翻译专用模型做英文→中文初译（模型选型与调用见 [`model-routing`](../model-routing/SKILL.md)）。初译前 `names.csv` 只放主要角色人名（由 lead 从事件图说话人、数据库角色名、主要角色表核对出 10–20 条；两列 `src,dst`，**首行必须是表头**）；按场景整块，不固定行切；保留掩码与控制符。
- **格式桥与初译编号：** 初译适配器可能要求不同的输入格式（例如把三段式转成裸两段式，翻完再转回）。具体格式桥、适配器脚本与编号机制见 [`model-routing`](../model-routing/SKILL.md) 的初译参考；必须保证每个待译 `[id]` 都有译文且行数 100% 对齐，中文回填时按 `[id]` 对齐、不改、不合并。
- **掩码**：所有进初译模型的文本先跑 `mask.py`；RPG Maker 额外加 `--protect "span,renpy_tag,var,url,path,rpgmaker"`（覆盖 `\V[n]`、`\N[n]`、`\FS[n]`、`<center>`、`<Auto Height>` 及 `\>`/`\.` 等非字母控制码）。**mask.py 一次只处理一个 `.md`**（`--in/--out` 是文件、`--map` 是单个 JSON）；整目录要逐文件循环，具体循环见 [index-mt-pipeline.md](../model-routing/references/index-mt-pipeline.md)。超过单批上限的场景先按语义切点拆场，只有显式 `--allow-chunk` 才允许机械分块；适配器细则见 `model-routing`。
- 初译后验：每个待译 `[id]` 有中文、行数 100% 对齐、无残留 `{vN}`、无大片英文；再 unmask 并转成 `proof_input`，作为 `draft_zh`。初译不是最终稿，不跳过审校。

## 3 术语

- **工具与流程按 [`story-translation-pipeline/references/full-pipeline.md`](../story-translation-pipeline/references/full-pipeline.md) 阶段一：** 先跑 `story-translation-pipeline/scripts/extract_term_candidates.py --en <初译后 to-prep 的三段式场景目录> --known names.csv --out candidates.tsv` 机械抽候选（可逐幕）；术语审阅子代理按 `assets/prompts/terms-verify.md` 审候选（调用见 `model-routing`）；`merge_terms.py` 合并并报冲突；由 lead 裁定。机械扫是脚本活，**不要把几万行原稿一次性塞给模型**；可按幕/段审，但只维护一张权威 `terms.tsv`，不让各批另立标准。这个目录的 `ZH` 必须已填（`terms-verify` 用现有译文作样本）；不要拿 `ZH` 为空的 prep 原目录去抽。脚本默认只保留出现 ≥2 次的候选，单次专名用 `--min-count 1`。
- 抽取范围：人名、地名、机构、头衔、菜单/标题、既有译名；初译的 `names.csv` 只是临时人名注入表，不是最终术语表。
- Lead 裁定并留决策日志：
  - 合并而非替换：已进候选表的词不能因“本批未出现”静默删除；
  - 同形异义按**源上下文**列白名单/例外，不做全局字符串替换（如头衔词同时是字面亲属称呼时逐行核）；
  - 人名/地名/机构/菜单标签/占位符分开管；人名表只在初译时临时用。
- 术语表在审校前定稿；之后只由最终复扫按表归一。表变更留版本/快照。

## 4 分批审校（Bxxx 批；只判不改）

- **批是什么：** 把多个已初译、已还原为三段式的 `scenes/NNNN.md` 合成 `batches/Bxxx.md`（保留各 `# scene` 头与上下文）；批是审校工作单，不是初译场景。批优先按**故事线家族 / MapInfos 语义区域 / 静态类别**整组，不按行数切；`≤1000 id` 只是参考不是门槛，不得为了凑阈值按行数切割或分给不同 agent。语义组过大时只在同一批内分段读、逐段落盘并在 index/notes 中继，**不能只做一块**；上下文确实不够才缩批，且只在完整场景/故事线边界缩。`story-text-prep` 的 90 行不变；两者不冲突。
- **最小批次构建：** 选同一条显示流/路线/连续性的若干 `proof_input/*.md`，按顺序把整文件内容用换行连接成一个 `batches/Bxxx.md`（每个文件的 `# scene` 头保留）；不要改 id。例：
  ```powershell
  $parts = @('proof_input\0001.md','proof_input\0002.md') | ForEach-Object { Get-Content -LiteralPath $_ -Raw }
  Set-Content -LiteralPath 'batches\B001.md' -Value (($parts -join "`n")) -Encoding utf8
  ```
  同时为这些 scene 建 `index/B001.tsv`（表头 `scene	done	note`，每个 scene 一行，初始 done 留空）。`<1000 id` 是目标、不是硬截断；拆分只在场景边界，不切一个场景。
- **判据：** `proofreading-pipeline` 的五类错误（意思对不上 / 漏译或加戏 / 中文读不通 / 上下文不一致 / 英文没译完）+ 明显翻译腔（按该 skill 的判据）；项目若提供声线/禁用词/语域规则，命中按“上下文不一致”或“翻译腔”必报。
- **格式检查分层：** `check_zh.py` 只查 `{}`标签/`[var]`占位符、空行、英文残留、`*动作*` 组数；**不查** RPG Maker 控制符（`\V[n]`、`\N[n]`、`\FS[n]` 等）、`<NL>` 数量、说话人前缀、项目禁用词、proofs/index 表头或覆盖。后几项由自写批校验器检查（未随 skill 交付）；**禁用词是项目配置，不是通用规则**。
- 审校只报 finding，不改译文、不写整句建议。每批一个审校子代理，按 `batches/Bxxx.md` 全批读（可分块）；输出：
  - `proofs/Bxxx.tsv`：表头 `id	issue_type	detail`；`issue_type` 只能是上述五类 + `翻译腔`（中文类型名）；`detail` 写清方向或原意。每 finding 一行。
  - **同一 id 可以有多个 finding**（例如一行里既有漏译又有术语错），不要为迁就 id 合并或漏报；只有 `(id, issue_type, detail)` 完全相同才算重复。自写校验器要按这个唯一键查重，不能简单按 `id` 判重复。
  - 零 finding 的批：表头下一行写 `ALL OK`；**只有表头而没有 `ALL OK` 算未完成**。
  - `index/Bxxx.tsv`：表头 `scene	done	note`，一行一个本批场景，看完填 `DONE`；`notes/Bxxx.txt` 可写自由文本备注。覆盖/备注不用 JSON。
- `proofreading-pipeline` 的逐场 `proof/`、`notes_scene_*.md`、`60–80` 行模板**不用于 RPG Maker 批量模式**；只复用五类判据与提示词原则（项目声线/禁用词规则随批给审校；没给就不凭个人风格偏好判错）。审校用数字 `[id]`，引擎 ID 只留本地。
- 批量审校可直接用的提示词模板：[assets/prompts/batch-proofreading.md](assets/prompts/batch-proofreading.md)。
- 非 DSH 环境没有子代理派发工具时：按 `model-routing` 的直连回退，写一个外层循环，按 batch 逐个调用模型，带上该批输入与同一 prompt，把结果写到 `proofs/index/notes` 后立即落盘；断线/压缩时读 index 从第一个非 DONE 场景续。合同不变；fixer 同样按批循环。裸 API 循环里模型没有文件工具，由外层脚本解析回复并落盘；prompt 里的 `write` 指令只适用于有文件工具的 agent。
- finding 密集或模型输出预算较小时，拆块输出或缩小批，每块立即落盘；不要等一次超大 proofs 输出（不同服务的 `max_tokens` 是上限，不是义务）。
- 覆盖检查靠文件/行号/index，不靠 agent 口头“完成”；缺场景、重复 ID、空结果（未打 DONE）都重跑。

## 5 独立改稿与合稿

- 每个 batch 一个 fixer 子代理，只按 `proofs/Bxxx.tsv` 的 finding 行产 `fixes/Bxxx.tsv`（表头 `id	final_zh	note`）；同一 id 的多条 finding 要合并成一个 `final_zh`、在 note 说明覆盖了哪些问题；**每个唯一 id 一行**。零 finding 保持表头即可。fixer 不重审全批、不顺手润色。
- 保留 `[id]`、行数、说话人/文本图前缀、控制符、`<NL>`、玩家名/角色名占位符、术语定稿和项目禁用词；不改非授权行。
- 对 finding 有四种可追溯结果：修改 / 维持现译并说明 / 误报 / lead 决定。proof 中的 ID 不存在或读错行→lead 查证，不在错行上强改。
- **连带行**只有 proof detail 明确点名才改，记 `accepted_related_extras`（`accepted_related_extras.tsv`：表头 `batch	line_id	reason`）；跨批一致性/术语分歧由 lead 写 `lead_overrides.tsv`（表头 `translation_line_id	final_zh	note`）。
- **合稿：** 以 `draft_zh` 为底，把 fixes 覆盖上去；未被 finding 命中的行保留初译，`final_zh.tsv` 必须覆盖全部待译行。校验：批覆盖齐全、每个 finding 有回应、ID 属本批、控制符/行数/占位符不漂移、issue_type 合法、accepted extras 可枚举。只输出 fixes 行不合格；合并/校验脚本需按本游戏参数实现或复用项目原型。
- 批量 fixer 提示词模板：[assets/prompts/batch-fixer.md](assets/prompts/batch-fixer.md)。
- 任何润色、风格改写或术语变更之后，只要改动过译文，旧 `proofs/` 对当前文本就失效：对受影响批/场重开审校并更新覆盖记录。

### 合稿层最小 schema（TSV，UTF-8，带表头）

- `draft_zh/`：初译完成并经 `scene_format.py to-prep` 回转的**目录**，内含三段式 `.md` 场景；不是 TSV。
- `fixes/Bxxx.tsv`：`id	final_zh	note`。
- `lead_overrides.tsv`：`translation_line_id	final_zh	note`。
- `accepted_related_extras.tsv`：`batch	line_id	reason`，只记 proof detail 点名的连带行。
- 这里 `eligible id` 指**进入送翻场景的待译行**（源资格为 `translate/review`）；`skip/hold` 的跳过体/不可达文本不进入 `final_zh.tsv`，也不回填。
- `final_zh.tsv`：`translation_line_id	final_zh`，**每个 eligible id 恰好一行**；以 `draft_zh/` 为底，覆盖 fixes 与 lead overrides 后生成。
- `final_zh_terms.tsv`：与 `final_zh.tsv` 相同的两列表头，是术语归一后的最终表。
- `check_terms.py` 的 `<terms>_check.tsv`（`en	zh	hit	miss	samples`）或项目 `term_worklist.tsv` 是 lead 诊断 worklist，不是 final 表。

## 6 最终术语复扫

- 先跑 `story-translation-pipeline/scripts/check_terms.py --terms terms.tsv --zh <三段式场景目录>` 做**诊断**：它只接受三段式 `.md`，写 `<terms>_check.tsv` 报告，**不生成 final_zh_terms.tsv**，也不接受 TSV final；没有 `.md` 或解析不到行时会报错，不再“0 处问题”假通过。
- `final_zh_terms.tsv` 必须由术语**归一/审计**脚本（自写或项目 `term_audit`，原型见 [case](case/rebuild-mz-63-batches.md)）依据 `terms.tsv` 的变体与源上下文实际应用后生成；check_terms 报告/term_worklist 是 lead worklist，不是最终表。自动替换之外，字面亲属/头衔等例外要有白名单并复核。
- **按行审计，不按词盲替：** 把 `check_terms` 的 miss 落成带 EN/ZH 原文的 `worklist.tsv`，让术语审阅子代理逐行给 `apply / skip`（skip 写原因）（调用见 `model-routing`）；只把 apply 行的**完整中文**回填并校验 token。`check_terms` 是大小写不敏感的字符串诊断，常见误命中包括普通形容词（`pretty`）、敬语/同形词（`gentlemen`）、被 `<NL>`/控制符拆开的名字、人名简称、同一词在不同语境作普通名词。不要为了清零硬改；尾余 miss 作为“已知误命中审计记录”随报告保留，不要写“0 行 = 全通过”。
- **术语表不要混入普通词/说话人标签：** `PRETTY` 这种既是标签又命中大量普通形容词的词若随手加进 `terms.tsv`，会把整个工作清单淹没。名字/表意见 `terms.tsv`，说话人标签单独映射；若确需加入，给检查器加大小写/语境白名单，或在 worklist 中逐行 skip。项目量化例证见 [case/mv-mirror-nl-terms-ui.md](case/mv-mirror-nl-terms-ui.md)。

## 7 可选附加润色

本仓库不提供这一环节的提示词、词表或操作细则，只保留流程占位。只有项目明确需要并给出范围时才做；没有就跳过，`final_zh_terms.tsv` 即最终表。做则只改允许的行，输出改动行与 index，完成后必须做独立复核并重新执行最终审校；不得改变原文事实、人物关系、主客、控制符或说话人。

## 8 回填中文副本

- 把最终表的**所有待译行**按 `line_map` 写回 `game_zh/data`，不是只写差异；完整合同、surface 分派、控制变量坑和验收见 [`references/backfill-contract.md`](references/backfill-contract.md)。
- 目前**没有随 skill 交付的通用一键回填器**：需要按本游戏源审计/line_map 写适配器，或在工程里复用当时原型（见 [`case/rebuild-mz-63-batches.md`](case/rebuild-mz-63-batches.md)，不是可直接运行的工具）。
- 关键提醒：基准数据是英文时，比对英文源；若你在上一版中文上二次回填，比对该中文基准，不要把 `rec["text"]`（英文源）当旧中文。控制符/占位符/`<NL>`/变量必须回到原值；内嵌 JS 修复后做 Node 语法检查。
- **多位置文本**（EN 权威 + ES mirror 等）逐 position 检查目标行数/格式；行数不一致按源权重做 token 安全的换行重排，不能直接把同一 `<NL>` 串套给所有位置。DB 数组的 1-based 路径、写前 hash 校验、短回答对多行的空行 fallback 见 [backfill-contract.md](references/backfill-contract.md) 的“多位置与数据库”节。
- **插件/UI 文本**（插件参数、JS 字面量、引擎提示、插件/事件脚本中的显示字面量）按 [references/ui-plugin-text.md](references/ui-plugin-text.md)：初译→审校→**逐出现安全映射**（`ui_patch_plan.tsv` 的 `patch_ids`）→按记录 id 回填→`node --check`。绝不能按同值文本全局替换。数字例证见 [case/mv-mirror-nl-terms-ui.md](case/mv-mirror-nl-terms-ui.md)。

## 9 验收

### 静态

- 原版英文**文件数/总字节**与开始前一致；中文副本文件数与原版一致（或解释 UI/资源增删）。所有 data JSON 可解析、可对账；无空译、漏译、残留 `{vN}`/占位符、项目禁用词。
- 每个 eligible `[id]` 已写回；每个 surface 覆盖计数；unsupported/unknown 单列；script repairs 语法通过；未授权字段未变。
- 用验证器（项目 `verify_v2_data.py` 或等价脚本）生成验收 JSON；静态通过≠实机。

### 实机

- 从中文副本启动 `Game.exe`，确认有实际主窗口、标题正确且进程响应；关闭测试进程并清理产生的 `debug.log`/save，再数文件、重跑静态验收。只做启动冒烟就写“启动冒烟通过”，不写成通关。
- **Windows 低完整性标签：** 工作区副本没有窗口、Crashpad 报 `Access is denied` 时，查 `icacls <中文副本>\Game.exe` 的 Mandatory Label。管理员可 `/setintegritylevel "(OI)(CI)Medium" /T`；无管理员可在一个同盘、默认 Medium 的目录复制原版 `Game.exe`，再 Move 到 `Game.exe` 位置（同卷 Move 保留标签）。只改测试/成品副本，不改原版；详细案例见 [nwjs-workspace-integrity.md](../rpgmaker-mv-event-graph/case/nwjs-workspace-integrity.md)。
- **NW.js 用户资料版本/启动器：** 低标签绕过后仍可能弹“您的个人资料来自更高版本的 NW.js”；不要删用户自己的 profile，改用游戏自带的专用目录 `--user-data-dir=<包内新目录>`（随包 `启动中文版.cmd` 最稳）。CUA 对自定义 profile 的 `listApps()` id 可能是 `_crx_...<profile>.Default` 而不是 `Game.exe` 路径；要以 `listApps()` 的实际 id 取窗口。若截图黑/进程有但窗口无，不要先判回填坏，按环境对照（工作区外 Medium 副本上的正常 shell 启动）验证。详见 [nwjs-workspace-integrity.md](../rpgmaker-mv-event-graph/case/nwjs-workspace-integrity.md) 的“profile 版本/launcher”。
- 项目专属的数字/文件名（脚本修复数、JSON 数、变更行数等）来自项目报告，不是通用常量。

## 10 交付与沉淀

- 写 `DELIVERY_REPORT.md`：原版/中文目录、最终表/补丁、翻译行数、JSON 数、脚本修复数、术语统计、静态/实机证据、已知限制、回滚。
- 原版英文不能覆盖；中文副本与原版同布局便于比较回滚。
- 实机用的可运行副本若工作区带 Low 标签，**交付目录另放一份 Medium 完整性副本**；随包放 `启动中文版.cmd`（包内 `--user-data-dir`）和 README，写明不要直接依赖用户默认 NW.js profile；交付报告里的文件数要更新为加入启动/说明/报告后的数，并说明增删不是游戏资源变化。
- **特解放 `case/`**（本仓库统一用单数目录名；即口语的 cases/），主 SKILL 只保留可迁移的通用规则。项目专属批号、路径、角色名、数字、白名单值写到 case/项目报告；不要把另一个项目的决策写进通用段。新增通用经验回写对应 skill。

## 硬禁忌

- 不覆盖原版英文、不改 `game_en` 或其他盘原版；不伪造“已验证通关”。
- 用 `index.tsv` + `notes.txt` 记录覆盖；不拿活动 JSON 做覆盖证明。
- 不让审校改译文，不让 fixer 审全批，不让附加润色 agent 改动无关内容；不硬套别的项目口径。
- 不把控制符/占位符/`<NL>`/玩家名/说话人前缀改没。不把单块完成当全批完成，不把静态验收当实机。
