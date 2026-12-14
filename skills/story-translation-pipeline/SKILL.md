---
name: story-translation-pipeline
description: "把一部作品的剧情文档翻成中文的整条流水线：建术语表 → 按场景整块机翻（Index-Translate）→ 术语审定（机械抽候选 + Qwen）→ 逐场校对（Qwen4 开思考 1024）→ 改稿 → 质检归一 → 出对照报告。输入是带 [id] 行号与说话人的场景文件，输出是同 id 的中文文本。用户提到整部游戏/小说怎么翻、机翻后怎么校对、校对完怎么重译、翻译质量验收、术语不统一、口癖不一致、译文行数对不上、要出中英对照时使用。不负责反编译与装机——那些在 renpy-reverse-localization。"
---

# 剧情文档翻译流水线

**只干一件事：把剧情文档翻成中文。** 输入是一批带 `[id]` 行号的场景文件，输出是同 id 的中文文本。

不负责：反编译、切分（上游做）、封装回游戏（下游做）。边界清楚，才能单独复用——游戏、小说、字幕都能接。

> 整个流程怎么串、现在该做哪一步，见 `localization-director`。

## 输入长什么样（契约）

上游（如 `renpy-reverse-localization`）产出的场景文件，每行一个 id：

```
[12345] 旁白｜EN: Breakfast. Bacon and eggs.｜ZH: 早餐。培根和鸡蛋。
```

- `[id]` 是**全局唯一行号**，回填靠它对齐 —— **不许改、不许删、不许重排**
- `EN:` 英文原文，`ZH:` 当前译文（首轮为空或机翻）
- 一行一个语义单位，不跨行合并

拿到的不是这个格式，先跟上游确认，不要自己猜。

## 流程

主流程（术语 → 校对 → 改稿）见 `references/full-pipeline.md`：

```
翻译 → 机械抽候选 → Qwen 逐幕审定 → 合并全局表 → 冲突裁定
     → 按全局表统一校对 → 机械复扫 → 改稿 → 回填
```

### 1 术语

- 机翻注入只放 `names.csv`（主要角色人名 10–20 条）；地名/品牌/型号不进机翻表，留给术语阶段
- 术语表在**翻译之后、校对之前**定：机械抽候选 → Qwen 逐幕审定 → 合并 → 冲突裁定（见 full-pipeline.md）
- `canon.tsv`（错形→正形）可选；术语统一靠术语表 + 改稿落实

### 2 整场机翻

**按场景整块进，不要按固定行数硬切**（40–80 行 / 场）。

**一场超过 90 行就必须切**：先让 Qwen4（思考 1024）给断点，切在对话轮次结束、场景切换、时间跳跃处，不切在一句话中间；每段仍 ≤90 行。
90 行不是拍脑袋——16K 上下文下 prompt 约 28 token/行，加上 `max_tokens = 行数×90+512`，130 行就顶满，90 行留三成余量。

模型用 Index-Translate-Omni 35B-A3B（翻译专用，8–10 行/s，起法与参数见 `references/index-mt-pipeline.md`）；通用模型只在没有专用模型时退而求其次。

### 3 逐场校对 → 交给 `proofreading-pipeline`

校对有自己的 skill：格式校验 + 语义审校（五类错误 + 翻译腔），输出逐场问题表。判据与派活都在那边。

对应 SKILL：`proofreading-pipeline`。

### 4 改稿

由子代理按 `fixlist` 逐场改 ZH（见 `proofreading-pipeline`）。

### 5 质检归一

- **标签/占位符**：对照原文校验，丢了的补回（`{i}`、`[变量]`、`*动作*`）
- **术语**：跑 `canon.tsv` 机械替换
- **口癖**：同一个英文口头禅（I guess / you mean / you know）在译文里有几种写法，超过 2 种就统一
- **翻译腔黑名单**：咋 / 爹 / 娘 / 网络梗

## 六个环节各自读什么

| 要干的事 | 读 / 用 |
|---|---|
| 机翻的实测参数与避坑 | `references/index-mt-pipeline.md` |
| **整条流程**（术语→校对→改稿） | `references/full-pipeline.md` |
| 术语表模板 | `references/terms-template.md` |
| **拟声词**（人声/丧尸/动物怎么叫） | `references/sound-words.md` |
| **校对提示词、文案红线、校对脚本** | **另开 skill**：`proofreading-pipeline` |

### 脚本

| 脚本 | 干什么 |
|---|---|
| `mk_compare_html.py` | 三档对照（原文 / 初译 / 最终产物） |
| `mk_diff_html.py` | 两版逐字差异（红删 / 绿增） |
| `mask.py` | 免译内容掩码：`mask` / `normalize` / `check` / `unmask` |
| `translate.py` | Index 批量翻译：整场送、行数校验、instTrans 术语注入 |
| `start-server.ps1` | 起 Index 服务（n-cpu-moe 6 / 16K / 8906） |

## 免译内容掩码（所有进 Index 的文本都必须做）

**问题**：专名、标签、占位符、URL、原文里本来就有的中文，模型总会忍不住"翻一下"——翻错、漏翻、改大小写、把 `[player_name]` 译成「[玩家姓名]」。

**解法是前后置处理，不是靠提示词求它别翻。** 所有送进 Index 的文本一律先掩码，没有例外。 脚本：`scripts/mask.py`（四个子命令）。

### 在流水线里的位置

```
导出场景文档 → mask → translate.py → check → normalize → unmask → 校对/改稿 → 回填
                ↑ 受保护片段换成 {vN}          ↑ 校验形态   ↑ 还原
```

### 四步命令

```powershell
# 预处理：只掩 EN 列（第 2 段），映射存 json
python scripts/mask.py mask --in scene.md --out scene.masked.md --map scene.map.json --column 2

# 正常翻译（把 scene.masked.md 交给 translate.py / 任何模型）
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
2. **场景文件在终稿定了之后再切** —— 早切就得重跑。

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
