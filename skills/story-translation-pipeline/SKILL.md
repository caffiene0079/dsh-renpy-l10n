---
name: story-translation-pipeline
description: "把一部作品的剧情文档翻成中文的整条流水线：建术语表 → 按场景整块初译 → 术语审定（机械抽候选 + 模型判断）→ 逐场校对 → 改稿 → 质检归一 → 出对照报告。输入是带 [id] 行号与说话人的场景文件，输出是同 id 的中文文本。用户提到整部游戏/小说怎么翻、机翻后怎么校对、校对完怎么重译、翻译质量验收、术语不统一、口癖不一致、译文行数对不上、要出中英对照时使用。不负责反编译与装机；整部游戏总流程从 localization-director 进入（Ren'Py 适配器 renpy-reverse-localization，RPG Maker 适配器 rpgmaker-localization）。"
---

# 剧情文档翻译流水线

**只干一件事：把剧情文档翻成中文。** 输入是一批带 `[id]` 行号的场景文件，输出是同 id 的中文文本。

不负责：反编译、切分（上游做）、封装回游戏（下游做）。边界清楚，才能单独复用——游戏、小说、字幕都能接。

> 整个流程怎么串、现在该做哪一步：**所有引擎的总流程都从 [`localization-director`](../localization-director/SKILL.md) 进入**；本页是共享的剧情/文本初译与术语流水线，所有引擎都用同一套。Ren'Py 适配器为 `renpy-reverse-localization`，RPG Maker 适配器为 `rpgmaker-localization`（含批合同/回填）。上游场景、场景触发图与 UI 上下文由适配器 + `story-text-prep` 提供；UI 文本另走 `ui-localization`。
>
> 本页不规定模型：用哪个模型、provider/model、服务启停、并发与预算，统一见 [`model-routing`](../model-routing/SKILL.md)。

## 输入长什么样（契约）

上游（如 `renpy-reverse-localization`）产出的场景文件，每行一个 id：

```
[12345] 旁白｜EN: Breakfast. Bacon and eggs.｜ZH: 早餐。培根和鸡蛋。
```

- `[id]` 是**全局唯一行号**，回填靠它对齐 —— **不许改、不许删、不许重排**
- `EN:` 英文原文，`ZH:` 当前译文（首轮为空或机翻）
- 一行一个语义单位，不跨行合并

拿到的不是这个格式，先跟上游确认，不要自己猜。

从引擎原始文本准备待翻译场景（资格筛选、按显示流分组、菜单父问题、上下文侧包、数字行号映射）用 [`story-text-prep`](../story-text-prep/SKILL.md)；它产出的场景直接进入本流水线。

### 从 story-text-prep 的三段式场景起步

`story-text-prep` 的场景带 `EN:`/`ZH:` 标签，而某些初译适配器要裸英文（两段式）输入；这时先用适配器自带的格式桥转换，不要手改场景文件。当前初译模型的格式桥命令（`scene_format.py to-index` / `to-prep`）、掩码与端口见 [`model-routing`](../model-routing/SKILL.md) 的初译参考。

无论用哪个适配器，`to-prep` 都必须按 id 对回原 prep 的说话人与 `EN`，把译文放到 `ZH`，并拒绝漏行/多行；输出可直接送逐场校对。

## 流程

主流程（术语 → 校对 → 改稿）见 `references/full-pipeline.md`：

```
翻译 → 机械抽候选 → 逐幕审定 → 合并全局表 → 冲突裁定
     → 按全局表统一审校 → 机械复扫 → 改稿
     →（任何润色/风格/术语再改后）→ 回审校 → 回填
```

> **审校不是一次性。** 初译后的审校、改稿后的复查、附加润色/风格改写后的终审：只要文本改过，旧的问题表/`ALL OK` 对当前文本就失效，必须对受影响场次重跑 `proofreading-pipeline`。最终交付的审校必须发生在最后一版文本上。
> 如做过附加润色：先用独立复核确认每一处改动，再回 `proofreading-pipeline` 做最终整幕审校。
> **UI 文本不是 Story 文本**：走 `ui-localization` 的 UI track（同一 ID/术语/fixlist，但按屏幕/控件/动作/状态审；不用人物声线/附加润色规则）。本页的剧情翻译流水线与它共享术语/掩码/回填合同。

### 1 术语

- 机翻注入只放 `names.csv`（主要角色人名 10–20 条）；地名/品牌/型号不进机翻表，留给术语阶段
- 术语表在**翻译之后、校对之前**定：机械抽候选 → 逐幕审定 → 合并 → 冲突裁定（见 full-pipeline.md）
- `canon.tsv`（错形→正形）可选；术语统一靠术语表 + 改稿落实

### 2 整场机翻

**按场景整块进，不要按固定行数硬切**（40–90 行 / 场）。

**一场超过 90 行就必须切**：先用模型给语义断点（选型与调用见 `model-routing`），切在对话轮次结束、场景切换、时间跳跃处，不切在一句话中间；每段仍 ≤90 行。
90 行不是拍脑袋——16K 上下文下 prompt 约 28 token/行，加上 `max_tokens = 行数×90+512`，130 行就顶满，90 行留三成余量。

初译优先用翻译专用模型（选型见 `model-routing`）；没有专用模型时才用通用模型回退。

### 3 逐场校对 → 交给 `proofreading-pipeline`

校对有自己的 skill：格式校验 + 审校（五类语义/可读性错误 + 明显翻译腔 + 项目声线/禁用词/语域），输出逐场问题表。判据与派活都在那边。

对应 SKILL：`proofreading-pipeline`。

### 4 改稿

由子代理按 `fixlist` 逐场改 ZH（见 `proofreading-pipeline`）。

改稿、附加润色、术语归一或风格修订之后，必须回到第 3 步复审受影响场次——不能拿改稿前审过的结果当最终验收。

### 5 质检归一

- **标签/占位符**：对照原文校验，丢了的补回（`{i}`、`[变量]`、`*动作*`）
- **术语**：`canon.tsv` 只在已确认的错形→正形范围机械替换；`check_terms.py` 只做诊断（大小写不敏感、会命中普通词/同形词/`<NL>` 拆字），不是归一器。把 miss 落成带原文的逐行 worklist，由术语审阅子代理给 apply/skip 及理由（调用见 `model-routing`），只将 apply 的完整中文写回并校验 token；不要追着把诊断清零，也不要把说话人标签/普通词随意加入术语表。RPG Maker 版细化见 `rpgmaker-localization` §6。
- **口癖**：同一说话人、同一关系下同一个英文口头禅（I guess / you mean / you know）在译文里有几种写法，超过 2 种就统一；不同人物/语境可以不同
- **语言/声线项目配置（不是通用口味）**：项目需要通用普通话、禁用强方言/幼态网络语、角色声线/年龄语域、Mwah 等拟声处理时，写进项目 style/notes：用 `translate.py --note` 传初译，并写入 `proofreading-pipeline` 的 `consistency.md` 给审校。通用 skill 不预设某一种口音或风格。

## 六个环节各自读什么

| 要干的事 | 读 / 用 |
|---|---|
| 初译模型的参数与避坑 | [model-routing/references/index-mt-pipeline.md](../model-routing/references/index-mt-pipeline.md) |
| 模型选型、路由、服务、并发与预算 | [`model-routing`](../model-routing/SKILL.md) |
| **整条流程**（术语→校对→改稿） | `references/full-pipeline.md` |
| 术语表模板 | `references/terms-template.md` |
| **拟声词**（人声/丧尸/动物怎么叫） | `references/sound-words.md` |
| **校对提示词、文案红线、校对脚本** | **另开 skill**：`proofreading-pipeline` |
| 可选附加润色（本仓库不提供提示词或操作细则） | 自行处理；完成后必须重新做最终审校 |
| UI 文本的上下文、翻译、审校、屏幕级验证 | **另开 skill**：`ui-localization` |

### 脚本

| 脚本 | 干什么 |
|---|---|
| `mk_compare_html.py` | 三档对照（原文 / 初译 / 最终产物） |
| `mk_diff_html.py` | 两版逐字差异（红删 / 绿增） |
| `mask.py` | 免译内容掩码：`mask` / `normalize` / `check` / `unmask` |

`scene_format.py`、`translate.py`、`start-server.ps1` 是当前初译模型的适配脚本；用法、参数与坑见 model-routing 的初译参考。

## 免译内容掩码（所有进初译模型的文本都必须做）

**问题**：专名、标签、占位符、URL、原文里本来就有的中文，模型总会忍不住"翻一下"——翻错、漏翻、改大小写、把 `[player_name]` 译成「[玩家姓名]」。

**解法是前后置处理，不是靠提示词求它别翻。** 所有送进初译模型的文本一律先掩码，没有例外。 脚本：`scripts/mask.py`（四个子命令）。

### 在流水线里的位置

```
导出场景文档 → mask → 初译 → check → normalize → unmask → 校对/改稿 → 回填
                ↑ 受保护片段换成 {vN}      ↑ 校验形态   ↑ 还原
```

### 四步命令

```powershell
# 预处理：只掩 EN 列（第 2 段），映射存 json
python scripts/mask.py mask --in scene.md --out scene.masked.md --map scene.map.json --column 2

# 正常翻译（把 scene.masked.md 交给选定的初译模型）
#    送进模型的 EN 列长这样：She said {v0}nothing{v1} to {v2}.

# 校验形态：模型把 {v0} 写成 ｛v0｝/[v0]/{ v0 } 时先归一
python scripts/mask.py check     --in scene.zh.md --map scene.map.json
python scripts/mask.py normalize --in scene.zh.md --out scene.zh.norm.md --column 3

# 还原：把 {vN} 换回原文，同时校验没有漏还原
python scripts/mask.py unmask --in scene.zh.norm.md --out scene.final.md --map scene.map.json --column 3
```

`--column` 指的是 `[id] 说话人｜EN: …｜ZH: …` 里 `｜` 分隔的第 N 段（EN = 2，ZH = 3）。不填就整行处理。

**编号规则**：`{vN}` 按**文件**从 `{v0}` 开始（0 基）递增，相同片段复用同一编号，**不在每行重置**——
如果前面的行已经用了 `{v0}`，后面某行的第一个占位符可能是 `{v1}`/`{v2}`。
模型只看到 `{vN}`，必须原样抄编号；把 `{v1}` 抄成 `{v0}` 会在 unmask 后变成另一个受保护片段。
`unmask` 只查形态和残留，查不出换号，所以还原后要逐行比对原文与译文的标签/占位符多重集（`{…}`、`[…]`）。

### 默认保护什么

| 类型 | `--protect` 名 | 例 |
|---|---|---|
| `<span translate="no">…</span>` | `span` | 免译片段 |
| Ren'Py 标签 | `renpy_tag` | `{i}` `{/i}` `{color=#fff}` `{size=30}` `{w=0.3}` |
| 变量占位符 | `var` | `[player_name]` `[player_lastname]` |
| 动作标记 | `action`（**默认不保护**） | `*giggles*` 星号保留，内容照常翻译 |
| URL | `url` | `https://…` |
| 资源路径 | `path` | `foo/bar.png` `a\\b.rpy` |
| RPG Maker 控制符/显示标签 | `rpgmaker`（按项目显式加） | `\V[25]` `\N[1]` `\FS[70]` `<center>` `<Auto Height>` |

只保护其中几类：`--protect renpy_tag,var,action`。

### 后处理的四条校验（脚本已实现）

| 校验 | 行为 |
|---|---|
| 数量一致 | 还原后仍有 `{vN}` → 报错并列出编号，**退出码 1** |
| 形态容错 | `｛v0｝` / `[v0]` / `{ v0 }` / `{V0}` → `normalize` 先归一 |
| 顺序不限 | 占位符在句中位置可变，按编号还原即可 |
| 不猜内容 | 数量不符整条重做，**不许**拿原文硬替换 |

## 硬规矩

1. **`[id]` 不动** —— 改了就回填不上。免译内容用掩码（见上一节），不要靠提示词交代。
2. **切分在翻译前按语义断点完成；终稿后不再重切/不改 id** —— 晚切或终稿后重切都得重跑。

## 输出

同 id 的中文文本（`[id] 译文` 一行一条），交给下游封装。
要给人看的验收物是**三栏对照 HTML**（原文 / 初译 / 最终产物，默认只出第 1 幕，改动处高亮）：

## 验收：三栏对照 HTML

翻译与校对收尾后，出**原文 / 初译 / 最终产物**三栏对照（`scripts/mk_compare_html.py`，默认只出第 1 幕）。

| 列 | 内容 |
|---|---|
| id / speaker | 行号与说话人 |
| 原文 · 初译（机翻） · 最终产物 | 「最终产物 ≠ 初译」的行整行红底 |
| 底栏 | 合计 N 行，其中 M 行改过 |

对比两版译文用逐字差异版（中文没有空格，逐字 `SequenceMatcher`，不是按词）：

```powershell
python <skill>/scripts/mk_diff_html.py --en a.md --mt b.md --final c.txt --out diff.html
```

`<del>` 红删除线 = 初译有、终稿改掉；`<ins>` 绿底 = 终稿新增。
