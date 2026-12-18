# Index-Translate 翻译（实测数字见 `case/index-benchmark.md`）

> 路径约定：本页原在 `story-translation-pipeline/references/`；文中的 `scripts/`、`case/` 都指 `story-translation-pipeline/` 下的目录。
> 本机 DSH 已没有 `llama_start` / `llama_status` 工具：Index 是独立 llama-server（默认 8906），用 `pwsh -File <story-translation-pipeline>/scripts/start-server.ps1` 起服务，`translate.py` 调它。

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
| `-c` | **总上下文（不是每槽）**：默认 16384 | 官方评测口径；90 行只吃 2,526 token。带 `--parallel 2` 时每槽 = `-c / 2`（16K→8K，可能截断）。要并行 2 且每槽 32K，用 `-c 65536 --parallel 2`；以服务端日志的 `n_ctx_slot` 为准，不能只看参数值 |

`--n-cpu-moe` 反直觉：**3 层 5.07 行/s、5 层 0.15 行/s、6 层 5.5 行/s**。中间值最差，默认 6。

起服务用 `pwsh -File <story-translation-pipeline>/scripts/start-server.ps1`（参数见 [models.json](../../localization-director/models.json) 的 `translate` 旧配置与脚本本身，以脚本为准）。
**不要按旧示例用 Windows PowerShell 5.1 的 `powershell -File`**：脚本含中文且可能没有 UTF-8 BOM，5.1 会按 ANSI 乱码解析并报 `Unexpected token`。若必须用 5.1，先把脚本存成 UTF-8 BOM；或直接用 PowerShell 7 的 `pwsh`。启动后从服务端 `/props` 或日志确认 `n_ctx_slot`，再按实际每槽大小决定送翻 job（多槽不等于每槽都有总上下文）。

## 调用

**进 Index 的任何文本都必须先过 CAT 掩码，没有例外。**（CAT 掩码 = 把标签、占位符、变量等不可译片段替换成 `{vN}` 占位符，翻完再还原的预处理。）

原因：模型对 HTML/Ren'Py 标签有强归纳偏置——「保留标签骨架，翻译里面的正文」。
你用自然语言求它「这段别翻」，压不住这个偏置；把整段换成 `{v0}` 才压得住。
（实验：`case/mask-vs-soft-prompt.md`）

**编号规则**：`{vN}` 按文件从 `{v0}` 开始（0 基）分配，相同片段复用，**不在每行重置**；
模型可能把 `{v1}` 抄成 `{v0}` —— unmask 后变成另一个受保护片段。`unmask` 只查残留、抓不到换号，
还原后要逐行比对原文/译文的占位符多重集。

**输入格式**：`[id] 说话人｜英文`，两段就够。不要写成 `[id] ｜EN: …｜ZH: …`——
多一个 `EN:/ZH:` 标签会让解析列错位，译文里跟着冒出「ZH：」前缀。

**如果来源是 `story-text-prep` 的带标签场景**：不要手改成两段式，先用格式桥 `scripts/scene_format.py to-index --in <prep_scenes> --out <work>/index_in`；翻译完并 unmask 后，用 `to-prep --prep <prep_scenes> --translated <unmasked> --out <work>/proof_input` 还原 `[id] 说话人｜EN: …｜ZH: …` 送审校。格式桥会按 id 对回原说话人/英文，缺行或 id 不一致会报错。

```powershell
# 1) 掩码：标签、占位符、动作标记换成 {vN}（必做）
python scripts/mask.py mask --in scene.md --out scene.masked.md --map scene.map.json --column 2
# RPG Maker 场景额外加 rpgmaker 保护器（\V[n] \FS[n] <center> 等）：
# python scripts/mask.py mask ... --protect "span,renpy_tag,var,url,path,rpgmaker"

# 2) 翻译（整场一次；--glossary 必填）
# 直连带鉴权的 llama-server 时补 --api-key（或设环境变量 LLAMA_API_KEY）；
# 端口以启动输出 / /health 为准（默认 8906），不是 8906 就加 --base
python scripts/translate.py --src <掩码目录> --out <输出> --glossary names.csv `
  --base http://127.0.0.1:<实际端口> --api-key <key>
# 场景超过 --chunk（默认 90 行）时默认拒绝；先用 Qwen4 按语义切点拆场，别加 --allow-chunk 硬切。

# 3) 还原（漏还原的会留 {vN}，必须跑到 0 残留）
python scripts/mask.py unmask --in <译文> --out scene.zh.md --map scene.map.json --column 3
```

**mask.py 是单文件工具**：`--in`/`--out` 是一个 `.md`，`--map` 是该文件的单个 JSON；它没有目录模式。整目录时逐文件循环，map 用 `文件名BaseName + '.json'` 与翻译输出同名对应（`translate.py` 的输出文件与输入同名）：

```powershell
$maskPy = '<story-translation-pipeline>\scripts\mask.py'
$inDir = 'work\index_in'; $maskedDir = 'work\masked'; $mapDir = 'work\masked_maps'
New-Item -ItemType Directory -Force $maskedDir,$mapDir | Out-Null
Get-ChildItem -LiteralPath $inDir -Filter *.md | ForEach-Object {
  python $maskPy mask --in $_.FullName --out (Join-Path $maskedDir $_.Name) `
    --map (Join-Path $mapDir ($_.BaseName + '.json')) --column 2 `
    --protect 'span,renpy_tag,var,url,path,rpgmaker'
}
# 翻译后对每个 <输出>\*.md 同样循环：
# python $maskPy normalize --in <译文> --out <归一> --column 3
# python $maskPy unmask --in <归一> --out <还原> --map $mapDir\<BaseName>.json --column 3
```

`translate.py` 送给模型的是批内位置编号 `[1..N]`，按行位置把译文写回原文件的原 `[id]`；不要求模型回传全局 id。行数必须完全一致。场景文件名以数字开头（如 `0001.md`），不以数字开头的会被跳过并警告；0 个可译文件会非零退出。

## 请求模板

以 `assets/prompts/translate.md` 为唯一真源（这里不再抄一份，避免两边漂移）。

风格要求走 `--note`（可重复，每条变成一个【注意】），不要往 system 里堆。
`--glossary` 不给直接报错——术语注入是 Index-Translate 的 instTrans 格式强制项（`src,dst` 两列的术语表，不是可选风格提示），不是可选建议。

## id 约定（Ren'Py 幕/源码方案）

> **RPG Maker 不走这一节。** RPG Maker 的 `story-text-prep` 场景已经使用全局数字 `[id]` 并对齐回填映射；直接用 `scene_format.py` 去掉 `EN:/ZH:` 标签即可，不需要 `renumber_ids.py` / `apply_ids.py`，也不要把这两个 Ren'Py 脚本套到 MZ/MV 工程上。

引擎 id 又长又乱（`dia11_63db58c6`），人看不清，模型也用不上。约定：

```
scene 导出        [dia11_63db58c6] m｜{v0}(Zzz...){v1}
工作文件（送翻）   [1] m｜{v0}(Zzz...){v1}          ← 每幕重新从 1 开始
译文              [1] 嗯……{v0}(Zzz...){v1}
回填              map.tsv 把 1 → dia11_63db58c6，写 translate chinese dia11_63db58c6:
```

同一份 skill 里的 `renumber_ids.py` / `apply_ids.py` 是历史 Ren'Py 项目原型，没有通用的 `--base` CLI、默认路径写死在某项目，且依赖 Ren'Py rebuild；不要照命令行示例运行到别的工程上。本页保留该方案仅说明 Ren'Py 的每幕 id 做法；RPG Maker 直接用全局数字 id，无需转换。

`work/<幕>/map.tsv` 三列：`n  engine_id  scene`。**编号每幕独立**，跨幕复用 1、2、3……
所以取译文时必须按 `(幕, n)` 定位，只按 n 会串行（`case/per-act-ids.md`）。

发送给模型的是 **`[n] 完整人名｜英文`**，不是纯文本：

```
[1] 主角｜{v0}(That voice... why does that voice sound so familiar?){v1}
[2] 角色B｜Dishes, dishes, shiny and clean!
[3] 旁白｜The kitchen smelled of coffee.
```

- `n` 每幕从 1 开始，和 `map.tsv` 一致；
- 说话人写**完整中文名**（如 `m`→主角、`k`→角色B、空→旁白；按你的 `speakers.json`），不要用变量名——用变量时模型会把对话串行；
- 模型会把这层前缀原样回吐，`translate.py` 用实际正则 `^\[\d+\]\s*(?:[^｜]{1,12}｜\s*)?` 剥掉 `[n] ` 或 `[n] 人名｜`，只留译文；说话人前缀超过 12 个字符时可能剥不干净，优先在 prompt 里不要回吐前缀。

`speakers.json` 由源码里的角色定义生成：`{"m":"主角","k":"角色B","":"旁白",…}`。

## 掩码：只处理需要处理的行

`mask.py` 是逐行正则替换，不含标签的行原样通过——不额外包装、不占位。
所以「该加掩码的加掩码，没必要的不用加」是默认行为：有 `{…}`/`[]`/`*动作*` 的行才被换成 `{vN}`，纯文本行不动。

## 粒度：一场一次，>90 行必须切

整场送进去，语境才完整。**超过 90 行必须切**（16K 下 130 行就顶满，90 行留三成余量）：

先让 **Qwen4（思考 1024）、两路并行**给切点（前半/后半各问一次，合并建议），切在对话轮次结束、场景切换、时间跳跃处；每段仍 ≤90 行，每段带上前一段最后 2–3 行。


## 固定替换表（项目开工就写进 canon.tsv）

按甲方口径写「错形 → 正形」，术语替换阶段机械执行，不靠模型判断。禁用词是**项目配置**（例：某项目要求某些代词/口头禅不得出现），不是所有游戏的通用规则；没有配置就不要套用别的项目的表。

## 术语表：只放主要角色人名

`names.csv` 两列，10–20 条：

**文件首行必须是表头 `src,dst`**（`translate.py` 用 DictReader 读取它会跳过首行；不要只写数据行）：

```csv
src,dst
角色A,甲
角色B,乙
角色C,丙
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
