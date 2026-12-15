---
name: localization-director
description: "Ren'Py 游戏汉化的入口与调度：把「拿到游戏」到「交付可玩中文版」串成一条线，决定每步走哪个 skill、验收什么、卡住回哪一步。用户说整部游戏汉化、从零做中文版、流程该怎么走、下一步做什么、卡住了怎么办、要交付时使用。具体操作在 renpy-reverse-localization、story-translation-pipeline、proofreading-pipeline 三个 skill 里，本 skill 只做调度与验收。"
---

# 汉化导演

拿到游戏就照这条线走。**每步有验收，不通过不进下一步。**

## 流程

| 步 | 做什么 | 归谁 | 验收标准 |
|---|---|---|---|
| 1 | 复制游戏目录，原版只读 | 本 skill | 副本能独立启动 |
| 2 | 判断轨道：`game/*.rpyc` 散落 → 常规；只有 `.rpa` → 打包轨道 | 本 skill | 说得出走哪条 |
| 3 | 侦察：版本、`config.save_directory`、是否自带 `tl/` | `renpy-reverse-localization` | `lint` 通过（原始状态） |
| 4 | 反编译（无明文源码时） | `renpy-reverse-localization` | `.rpy` 数量与 `.rpyc` 对得上 |
| 5 | **从引擎 AST 导出场景** | `renpy-reverse-localization` | 语句数与 `translator.default_translates` 一致 |
| 6 | 切场景、导出 `[id] 谁｜EN` | 同上 | 抽查 3 个场景行数与引擎一致 |
| 7 | 建术语表 `names.csv` | `story-translation-pipeline` | 只有主要角色人名，10–20 条 |
| 8 | 起 Index 服务 + **强制掩码** | 同上 | `/health` ok；每个场景都有 `{vN}`，数量与原标签一致 |
| 9 | 批量翻译（每场 ≤90 行） | 同上 | 行数 100% 对齐，无残留 `{vN}` |
| 9b | **>90 行的场景先切点** | `story-translation-pipeline`（Qwen4 给切点） | 每段 ≤90 行，切在对话轮次/场景/时间边界 |
| 9c | **术语**：机械抽候选 → Qwen 逐幕审定 → 合并全局表 → 冲突裁定 | `story-translation-pipeline` | 每幕 `terms.tsv` 齐；全局表每词一个译名 |
| 9d | 建幕工作区：`index.tsv` + `consistency.md` + `proof/` | `proofreading-pipeline` | 每幕场景齐全，`done` 列可打勾 |
| 10 | 格式校验 | `proofreading-pipeline` | `check_zh.py` 报 0 处 |
| 11 | 语义审校（**一幕派一个 Qwen4 子代理**，内部逐场打勾） | `proofreading-pipeline` | 每场有输出（问题行或 `ALL OK`）；索引表 `done` 全为 DONE；跨场不一致必须报 |
| 11b | **机械复扫**：按全局术语表扫译文 | `story-translation-pipeline` | 未按表译的行全部列出 |
| 11c | **改稿**：`fixlist` 交 DeepSeek 子代理逐场改 ZH | `proofreading-pipeline` | 清单条目逐条落实 |
| 12 | （可选）校对/润色阶段的成人向附加处理：本仓库只保留流程与润色提示词结构占位 | 自行处理，见 `references/adult-content.md` | 按该文档的流程收尾；占位符与标签未破 |
| 13 | 重建补丁 `zz_zh_dlg_*.rpy`（先跑 `check_ids.py --fix`） | `renpy-reverse-localization` | 块数与 id 数一致 |
| 14 | 字体、默认语言、字号 | 同上 | 无豆腐块，启动即中文 |
| 15 | `lint` + 实机 | 同上 | 0 error，双击 exe 能玩 |
| 16 | 交付 | 本 skill | 自包含目录 + 原版 zip |

## 每一步用什么模型

**只有三种活要模型**（翻译 / 术语审定 / 语义审校），其余都是引擎或脚本。 服务统一用 `llama_start` 起、`llama_status` 查、`llama_stop` 收工。

参数只在 `models.json` 里一份（`translate` / `breakpoint` / `review` / `terms` 四个角色），别抄进文档——抄一份就多一份会漂的副本。

| 步 | 用哪份配置 | 模型 |
|---|---|---|
| 8–9 翻译 | `translate` | Index-Translate-Omni 35B-A3B Q4_K_M |
| 9b 大场景切点 | `breakpoint` | Qwen4-35B-A3B |
| 9c 术语审定 | `terms` | Qwen4-35B-A3B |
| 11 语义审校 | `review` | Qwen4-35B-A3B |
| 5–6 场景提取 | 不用模型 | 引擎 AST |
| 13–15 回填装机 | 不用模型 | 脚本 + `lint` |

Qwen4 的三份配置共用同一个量化/草稿器（**UD-IQ3_XXS + DFlash2** Q4_K_M, n=7），统一开思考、预算 1024，只在 `parallel` 与 `request` 温度/上限上不同；换模型会顶掉现有服务，`llama_stop` 再 `llama_start`。

`start-server.ps1` 只在没有工具的裸环境里用（`-Model <模型路径>`，端口 8906）；有 DSH 工具时用 `llama_start`。

### 三条硬约束

1. **直连 llama-server，不走代理。** 代理会多塞约 1,000 token 的无关工具、甚至自己调 `web_search`（数字见 `case/proxy-bench.md`）。
2. **所有 Qwen4 环节统一开思考、预算 1024。** 不要按任务切换思考参数；无上限时子代理会跑到被中断。
3. **翻译与审校必须用不同模型。** Index 自己评自己看不出主客颠倒；审校固定用 Qwen4。

### 模型文件

模型见仓库 README 的「模型」一节。`models.json` 里的 `<MODELS_DIR>` 与 drafter 路径要换成本机实际路径；参数是本机实测值（RTX 5090 D v2 24GB + 31GB RAM），其他硬件自行调整。

## 一条硬规矩：id 一致性

任何环节改完译文，**回填前必须跑一次 id 校验**：

```powershell
python scripts/check_ids.py --base <项目> --fix
```

实盘教训见 `case/id-drift.md`。校验脚本逐文件按行比对 `scenes/` 与译文，不一致就按位置改回去。

**给模型的输入一律用数字 id**（`scene_number.py`），引擎 id 只留在本地——
模型看不到就不会乱改。

## 云端收尾

改稿（11c）与术语冲突裁定（9c）可派 DeepSeek 子代理做，不占本地 GPU；只动 `ZH` 列、
不重写整句、不碰 `{...}` 与 `[player_name]`、给对账表。

## 三个分叉

**一、`game/` 里是什么**

| 看到 | 走法 |
|---|---|
| `*.rpyc` 散落 | 常规：反编译 → 注入 |
| 只有 `*.rpa` + `cache/` | 打包轨道，读 `renpy-reverse-localization/references/rpa-packed-release.md` |

**二、有没有现成 `tl/<lang>`**

先看它够不够用。命中率高说明译文在、只是没生效（字体或语言开关），**别急着重译**。

**三、成人向场景**

翻译与审校统一走正常流程——翻译阶段使用默认（SFW）提示词，不单独为成人向场景更换翻译提示词；成人向内容只在可选的校对/润色阶段按 `references/adult-content.md` 的流程处理。

## 项目目录建议

```
<项目>/
├─ game_zh/                 副本
├─ ast_dump.json            引擎 AST（场景边界的唯一来源）
├─ scenes/                  送翻的场景（引擎 id）
├─ masked/                  掩码后的场景 + *.json 映射
├─ out_final/               Index 初译（掩码态）
├─ zh_final/                当前译文（引擎 id；改稿都落在这）
├─ proof_work/<幕>/         index.tsv · consistency.md · proof/*.tsv
│                            · candidates.tsv · terms.tsv · fixlist/
├─ terms.tsv                全局术语表（+ terms_conflicts.tsv / terms_resolved.tsv）
└─ patch/                   最终 zz_zh_*.rpy
```

## 卡住了回哪一步

| 症状 | 回哪 |
|---|---|
| 场景行数比预期多很多 | 第 5 步：AST 导出，别用文本匹配 |
| 译文行数对不上 | 第 9 步：大场景先让 Qwen4（思考 1024、两路并行）给切点，不要按行数硬切 |
| 标签丢了或被改 | 第 8 步：掩码，不是提示词 |
| 满屏方块 | 第 14 步：字体映射 |
| 启动还是英文 | 第 14 步：`config.language` + `init` 优先级 |
| 界面还有英文 | 第 14 步：`_()` 与 screen 裸字面量两套注入 |
| 子代理报「文件 not found」 | 名单从磁盘列（`Get-ChildItem` / 脚本），**不要手抄**（`case/handwritten-list.md`） |
| 译文对得上但 id 错位 | 回填前跑 `scripts/check_ids.py --base <项目> --fix`；送模型用数字序号 |
| 同一术语两种译法 | 第 9c 步术语阶段定死，不要在审校里临时拿主意 |

## 两条总原则

**边界问引擎，格式归脚本，意思归另一个模型，风格不设评审。**

**所有脚本必须强制 UTF-8 输出。** Windows 控制台默认 GBK，脚本被管道捕获时中文会变乱码，子代理读到的就是一堆 `锟斤拷`。每个 .py 开头都要有：

```python
import sys; sys.stdout.reconfigure(encoding='utf-8')
```

不要依赖调用方设 `PYTHONIOENCODING`——子代理不会设。

细节不要在这里找——每一步都指向具体 skill。本 skill 只负责「现在该做哪一步」和「做完了算不算数」。
