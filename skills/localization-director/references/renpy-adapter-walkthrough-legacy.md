---
name: localization-director
description: "Ren'Py 游戏汉化的入口与调度：把「拿到游戏」到「交付可玩中文版」串成一条线，决定每步走哪个 skill、验收什么、卡住回哪一步。用户说 Ren'Py 汉化、整部游戏汉化、从零做中文版、流程该怎么走、下一步做什么、要交付时使用。RPG Maker MV/MZ 请用 rpgmaker-localization。"
---

# 汉化导演

> **历史存档（2026-12-18 重写前）。** 当前统一流程看 [`../SKILL.md`](../SKILL.md)；本页只剩余旧的 Ren'Py 逐步备忘，其中 `12b`/`12c` 等旧编号和“本页只处理 Ren'Py”为过时表述，不再作为标准。

> **引擎分叉（历史）：本页只处理 Ren'Py。** RPG Maker MV/MZ 的适配器是 [`rpgmaker-localization`](../../rpgmaker-localization/SKILL.md)；不要把它按这里的 `.rpyc`/`.rpa` 流程走。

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
| 8 | 准备初译服务 + **强制掩码** | 同上 | 初译服务可用；每个场景都有 `{vN}`，数量与原标签一致 |
| 9 | 批量翻译（每场 ≤90 行） | 同上 | 行数 100% 对齐，无残留 `{vN}` |
| 9b | **>90 行的场景先切点** | `story-translation-pipeline`（模型给切点） | 每段 ≤90 行，切在对话轮次/场景/时间边界 |
| 9c | **术语**：机械抽候选 → 逐幕审定 → 合并全局表 → 冲突裁定 | `story-translation-pipeline` | 每幕 `terms.tsv` 齐；全局表每词一个译名 |
| 9d | 建幕工作区：`index.tsv` + `consistency.md` + `proof/` | `proofreading-pipeline` | 每幕场景齐全，`done` 列可打勾；项目有语言/声线规则时已写入 `consistency.md` |
| 10 | 格式校验 | `proofreading-pipeline` | `check_zh.py` 报 0 处 |
| 11 | 审校（**一幕派一个审校子代理**，内部逐场打勾）：语义/可读性 + 项目声线/禁用词/语域 | `proofreading-pipeline` | 每场有输出（问题行或 `ALL OK`）；索引表 `done` 全为 DONE；跨场不一致与项目规则命中必须报 |
| 11b | **机械复扫**：按全局术语表扫译文 | `story-translation-pipeline` | 未按表译的行全部列出 |
| 11c | **改稿**：多路审校先按 id 合成唯一 `fixlist`，交改稿子代理逐场改 ZH | `proofreading-pipeline` | 清单条目逐条落实；改完回第 11 步复审受影响场次 |
| 12 | 可选附加润色；没有就跳过 | 本仓库不提供该环节细则，见 `references/adult-content.md` | 范围/授权按项目配置；逐行判断、不越界；标签未破 |
| 12b | **附加润色复核（做了 12 就必须做）**：对 12 的每一处实际改动逐项复核，只判不改 | 独立复核 | 12 的所有 changed ids 都有 PASS/问题结论；有问题的修改/恢复后复审 |
| 12c | **最终审校（必须）**：只要 11c/12/12b 之后还改过文本，就回第 11 步复审受影响场次（语义/可读性 + 项目声线/禁用词/语域）；没有改过才可沿用 | `proofreading-pipeline` | 最终审校发生在最后一版文本之后；旧审校/`ALL OK` 对改后的文本无效 |
| 13 | 重建补丁 `zz_zh_dlg_*.rpy`（先跑 `check_ids.py --fix`） | `renpy-reverse-localization` | 块数与 id 数一致 |
| 14 | 字体、默认语言、字号 | 同上 | 无豆腐块，启动即中文 |
| 15 | `lint` + 实机 | 同上 | 0 error，双击 exe 能玩 |
| 16 | 交付 | 本 skill | 自包含目录 + 原版 zip |

## 模型选择与调用

本页不规定模型。选哪个模型、本地服务启停、provider/model、思考/输出预算、并发与派子代理，统一见 [`model-routing`](../../model-routing/SKILL.md)。

## 一条硬规矩：id 一致性

任何环节改完译文，**回填前必须跑一次 id 校验**：

```powershell
python scripts/check_ids.py --base <项目> --fix
```

实盘教训见 `case/id-drift.md`。校验脚本逐文件按行比对 `scenes/` 与译文，不一致就按位置改回去。

**给模型的输入一律用数字 id**（`scene_number.py`），引擎 id 只留在本地——
模型看不到就不会乱改。

## 收尾分工

改稿（11c）与术语冲突裁定（9c）派子代理做：只动 `ZH` 列、不重写整句、不碰 `{...}` 与 `[player_name]`、给对账表。用哪个模型见 `model-routing`；RPG Maker 链路统一由 `rpgmaker-localization` 调度。

## 三个分叉

**一、`game/` 里是什么**

| 看到 | 走法 |
|---|---|
| `*.rpyc` 散落 | 常规：反编译 → 注入 |
| 只有 `*.rpa` + `cache/` | 打包轨道，读 `renpy-reverse-localization/references/rpa-packed-release.md` |

**二、有没有现成 `tl/<lang>`**

先看它够不够用。命中率高说明译文在、只是没生效（字体或语言开关），**别急着重译**。

**三、可选附加润色**

本仓库不提供这一环节的提示词、词表或操作细则；翻译阶段统一使用默认提示词，不为任何场景单独换提示词。需要时见 `references/adult-content.md` 的流程占位，做完必须重新做最终审校。

## 项目目录建议

```
<项目>/
├─ game_zh/                 副本
├─ ast_dump.json            引擎 AST（场景边界的唯一来源）
├─ scenes/                  送翻的场景（引擎 id）
├─ masked/                  掩码后的场景 + *.json 映射
├─ out_final/               初译（掩码态）
├─ zh_final/                当前译文（引擎 id；改稿/附加润色都落在这）
├─ proof_work/<幕>/         index.tsv · consistency.md · proof/*.tsv
│                            · candidates.tsv · terms.tsv · fixlist/
├─ terms.tsv                全局术语表（+ terms_conflicts.tsv / terms_resolved.tsv）
└─ patch/                   最终 zz_zh_*.rpy
```

## 卡住了回哪一步

| 症状 | 回哪 |
|---|---|
| 场景行数比预期多很多 | 第 5 步：AST 导出，别用文本匹配 |
| 译文行数对不上 | 第 9 步：大场景先让模型给切点（选型与调用见 model-routing），不要按行数硬切 |
| 标签丢了或被改 | 第 8 步：掩码，不是提示词 |
| 满屏方块 | 第 14 步：字体映射 |
| 启动还是英文 | 第 14 步：`config.language` + `init` 优先级 |
| 界面还有英文 | 第 14 步：`_()` 与 screen 裸字面量两套注入 |
| 子代理报「文件 not found」 | 名单从磁盘列（`Get-ChildItem` / 脚本），**不要手抄**（`case/handwritten-list.md`） |
| 译文对得上但 id 错位 | 回填前跑 `scripts/check_ids.py --base <项目> --fix`；送模型用数字序号 |
| 同一术语两种译法 | 第 9c 步术语阶段定死，不要在审校里临时拿主意 |

> 跨引擎环境案例（NW.js / RPG Maker MZ）：工作区副本只有进程、不出窗口时，先检查文件完整性标签并复制到普通目录；见 `case/rpgmaker-mz-workspace-integrity.md`。

## 两条总原则

**边界问引擎，格式归脚本，意思与项目声线/语域归审校，个人风格好恶不设评审；可选附加润色的越界由独立复核负责。**

**所有脚本必须强制 UTF-8 输出。** Windows 控制台默认 GBK，脚本被管道捕获时中文会变乱码，子代理读到的就是一堆 `锟斤拷`。每个 .py 开头都要有：

```python
import sys; sys.stdout.reconfigure(encoding='utf-8')
```

不要依赖调用方设 `PYTHONIOENCODING`——子代理不会设。

细节不要在这里找——每一步都指向具体 skill。本 skill 只负责「现在该做哪一步」和「做完了算不算数」。
