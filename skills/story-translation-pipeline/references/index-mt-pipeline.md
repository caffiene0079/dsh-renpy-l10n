# Index-Translate 翻译（实测数字见 `case/index-benchmark.md`）

> 本文件只管**机翻这一段**。术语与校对在 `proofreading-pipeline` / `story-translation-pipeline`，
> 回填与装机在 `renpy-reverse-localization`。
>
> 2026-12-14 起默认模型换成 **Index-Translate-Omni 35B-A3B（Q4_K_M）**；本文的吞吐、行数纪律与毛病数字来自旧版的全量实测，Omni 在 9 场 750 行对照中文本表现与旧版基本一致。

## 前提与数字

模型：**Index-Translate-Omni 35B-A3B**（Qwen3.5-MoE 底座，翻译专用；TTS/ASR 不在文本链路内）。长句、术语注入、行数纪律都好。

| 项 | 值 |
|---|---|
| 吞吐（串行） | **8–10 行/s** |
| `--parallel 2` | **默认开** |
| MTP | net loss，别开 |
| 批量 | 按场景整块；固定行数切才看：64 稳、160 开始漂、320 崩 |

## 服务参数三条

| 参数 | 值 | 原因 |
|---|---|---|
| `--n-cpu-moe` | **6** | Q4_K_M 21.2GB 装不进 24GB，必须压专家层到内存 |
| `--jinja` | **不能省** | 不加则 chat template 不生效，模型会顺着 prompt 续写 |
| `-c` | **16384** | 官方评测口径；90 行只吃 2,526 token，再大只占显存 |

`--n-cpu-moe` 反直觉：**3 层 5.07 行/s、5 层 0.15 行/s、6 层 5.5 行/s**。中间值最差，默认 6。

起服务用 `llama_start` 工具（`models.json` 的 `translate` 配置）；裸环境用 `scripts/start-server.ps1 -Model <模型路径>`。

## 调用

**进 Index 的任何文本都必须先过 CAT 掩码，没有例外。**

原因：模型对 HTML/Ren'Py 标签有强归纳偏置——「保留标签骨架，翻译里面的正文」。
你用自然语言求它「这段别翻」，压不住这个偏置；把整段换成 `{v0}` 才压得住。
（实验：`case/mask-vs-soft-prompt.md`）

**编号规则**：`{vN}` 按文件从 `{v0}` 开始（0 基）分配，相同片段复用，**不在每行重置**；
模型可能把 `{v1}` 抄成 `{v0}` —— unmask 后变成另一个受保护片段。`unmask` 只查残留、抓不到换号，
还原后要逐行比对原文/译文的占位符多重集。

**输入格式**：`[id] 说话人｜英文`，两段就够。不要写成 `[id] ｜EN: …｜ZH: …`——
多一个 `EN:/ZH:` 标签会让解析列错位，译文里跟着冒出「ZH：」前缀。

```powershell
# 1) 掩码：标签、占位符、动作标记换成 {vN}（必做）
python scripts/mask.py mask --in scene.md --out scene.masked.md --map scene.map.json --column 2

# 2) 翻译（整场一次；--glossary 必填）
# 直连带鉴权的 llama-server 时补 --api-key（或设环境变量 LLAMA_API_KEY）；
# 端口以 llama_status 报的为准，不是 8906 就加 --base
python scripts/translate.py --src <掩码目录> --out <输出> --glossary names.csv `
  --base http://127.0.0.1:8899 --api-key <key>

# 3) 还原（漏还原的会留 {vN}，必须跑到 0 残留）
python scripts/mask.py unmask --in <译文> --out scene.zh.md --map scene.map.json --column 3
```

## 请求模板

以 `assets/prompts/translate.md` 为唯一真源（这里不再抄一份，避免两边漂移）。

风格要求走 `--note`（可重复，每条变成一个【注意】），不要往 system 里堆。
`--glossary` 不给直接报错——术语注入是 instTrans 格式强制项，不是可选建议。

## id 约定：每幕从 1 编号，回填时还原

引擎 id 又长又乱（`dia11_63db58c6`），人看不清，模型也用不上。约定：

```
scene 导出        [dia11_63db58c6] m｜{v0}(Zzz...){v1}
工作文件（送翻）   [1] m｜{v0}(Zzz...){v1}          ← 每幕重新从 1 开始
译文              [1] 嗯……{v0}(Zzz...){v1}
回填              map.tsv 把 1 → dia11_63db58c6，写 translate chinese dia11_63db58c6:
```

```powershell
# 引擎 id → 数字 id（按幕/源文件分组，从 1 开始）
python scripts/renumber_ids.py --base <项目> --out <项目>\work

# 数字 id → 引擎 id，重建补丁并与现有补丁比对
python scripts/apply_ids.py --base <项目>
```

`work/<幕>/map.tsv` 三列：`n  engine_id  scene`。**编号每幕独立**，跨幕复用 1、2、3……
所以取译文时必须按 `(幕, n)` 定位，只按 n 会串行（`case/per-act-ids.md`）。

发送给模型的是 **`[n] 完整人名｜英文`**，不是纯文本：

```
[1] 主角｜{v0}(That voice... why does that voice sound so familiar?){v1}
[2] 凯特｜Dishes, dishes, shiny and clean!
[3] 旁白｜The kitchen smelled of coffee.
```

- `n` 每幕从 1 开始，和 `map.tsv` 一致；
- 说话人写**完整中文名**（`m`→主角、`k`→凯特、空→旁白），不要用变量名——用变量时模型会把对话串行；
- 模型会把这层前缀原样回吐，`translate.py` 用 `^\[\d+\]\s*[^｜]*｜` 剥掉，只留译文。

`speakers.json` 由源码里的 `define x = Character('Name')` 生成：`{"m":"主角","k":"凯特","":"旁白",…}`。

## 掩码：只处理需要处理的行

`mask.py` 是逐行正则替换，不含标签的行原样通过——不额外包装、不占位。
所以「该加掩码的加掩码，没必要的不用加」是默认行为：有 `{…}`/`[]`/`*动作*` 的行才被换成 `{vN}`，纯文本行不动。

## 粒度：一场一次，>90 行必须切

整场送进去，语境才完整。**超过 90 行必须切**（16K 下 130 行就顶满，90 行留三成余量）：

先让 **Qwen4（思考 1024）、两路并行**给切点（前半/后半各问一次，合并建议），切在对话轮次结束、场景切换、时间跳跃处；每段仍 ≤90 行，每段带上前一段最后 2–3 行。


## 固定替换表（项目开工就写进 canon.tsv）

按甲方口径写「错形 → 正形」，术语替换阶段机械执行，不靠模型判断。
示例：「咱 / 咱们 → 我 / 我们」（见 `case/za-ban.md`）。

## 术语表：只放主要角色人名

`names.csv` 两列，10–20 条：

```csv
src,dst
Alice,爱丽丝
Bob,鲍勃
Sid,西德
```

为什么这么少：注入越长指令越稀释，几十条一起塞反而漏人名；地名、品牌、型号错了用 `canon.tsv` 事后替换，比每次请求背一遍便宜。

简称**必须单独一行**（只列全名时，模型遇到简称就自由发挥）。

## Index 的三个稳定毛病

| 毛病 | 处理 |
|---|---|
| 自己加引号 | `--quote strip` 剥掉，或回填前统一 |
| 英文副词夹在中文里（`earlier`/`maybe`） | 正则 `[A-Za-z]{2,}` 扫一遍 |
| 行数对不上（批次过大） | **不要脚本对半砍**。回到切点流程：Qwen4 两路并行给语义切点，按切点重切再跑；对半砍会把一轮问答劈到两个批次 |

`*动作*` 标签破坏很少（数字见 `case/index-quirks.md`）。

**英文词留不留，看读者能不能懂**：`IT`、`US`、`OK`、`M1911` 这类看得懂的留着；俚语、生造词、看不懂的梗必须译。
