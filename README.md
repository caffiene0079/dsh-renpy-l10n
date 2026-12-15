[English](README.en.md) | 简体中文

# DSH 游戏汉化 Skill 套件

面向 **DeepSeek Harness（DSH）** 的一套 Ren'Py 游戏汉化 skill：从拿到游戏到交付可玩中文版，把「反编译 → 场景提取 → 批量翻译 → 术语 → 校对改稿 → 回填 → 字体与语言 → 验收」串成一条每一步都有验收标准的流水线。仓库同时附带让这套流程在 DSH 里运行的 Agent preset 与 Host 插件。

> 本仓库不含成人向内容。翻译阶段统一使用默认（SFW）提示词；成人向内容只在可选的校对/润色环节处理，只保留流程与润色提示词结构说明（[adult-content.md](skills/localization-director/references/adult-content.md)），不收录具体提示词、词表与示例；需要更具体的翻译或润色建议时，可自行用 Google AI 模式等搜索式 AI 查询。

## 背景

网上能找到的 Ren'Py 游戏汉化质量参差不齐——这里主要说的是机翻版，不是人工精校版。很多机翻不仅生硬，专名、语气和前后文也很难统一。既然如此，不如自己搭一条能稳定产出高质量汉化的流水线。

这套流程已经在作者实际下载过的几个 Ren'Py 项目上跑通，基本可以确认它的有效性。各个环节的产出情况都可以让 AI 生成「原文 / 初译 / 最终产物」三档对比 HTML 来快速检查结果；对应脚本在 `story-translation-pipeline` 的 [`mk_compare_html.py`](skills/story-translation-pipeline/scripts/mk_compare_html.py) 和 [`mk_diff_html.py`](skills/story-translation-pipeline/scripts/mk_diff_html.py)。

## 包含的 skill

| Skill | 负责 |
|---|---|
| [`localization-director`](skills/localization-director/SKILL.md) | 流程入口与调度：每步走哪个 skill、验收什么、卡住回哪一步 |
| [`renpy-reverse-localization`](skills/renpy-reverse-localization/SKILL.md) | 反编译、引擎 AST 导出场景、翻译 id 生成、回填补丁、字体与默认语言、`lint`/test 验收 |
| [`story-translation-pipeline`](skills/story-translation-pipeline/SKILL.md) | 术语表、掩码、按场景批量翻译、术语审定、改稿与质检归一、对照 HTML |
| [`proofreading-pipeline`](skills/proofreading-pipeline/SKILL.md) | 格式校验、逐场语义审校（换模型）、问题表与改稿清单、术语复扫与 id 校验 |

## 适用范围

这套流程跟 Ren'Py 不是强绑定关系。项目名带 `renpy` 只是因为最初按 Ren'Py 游戏做；真正专用于 Ren'Py 的只有 `renpy-reverse-localization`（取文本、回填、装机），以及入口 `localization-director` 里对应的默认路径。

中间的翻译流水线（`story-translation-pipeline` + `proofreading-pipeline`）与引擎无关：只要把要翻译的文本整理成 `[id] 说话人｜EN` 的场景文档，任何类型的游戏都能接进来。其他引擎的游戏用 [REA](https://github.com/morluto/rea) 这类逆向工具把文本处理出来、按这个格式整理好，就能直接走后面的翻译、校对和回填流程。

欢迎提交其他引擎的对应 skill 来补充：需要补的只是「怎么拿到文本 / 怎么对齐 id / 怎么装回去」，翻译 pipeline 可以直接复用。

## 环境要求

- DSH，以及本仓库附带的预设与插件（见「DSH 集成」与 [docs/dsh-setup.md](docs/dsh-setup.md)）
- Python 3.10+（脚本只用标准库）
- Ren'Py SDK / 游戏自带的 console Python（反编译与 AST 导出）
- llama.cpp 与模型（见下）
- 实测环境：RTX 5090 D v2 24GB + 31GB RAM；其他硬件自行调整 `models.json` 里的 `extraArgs` 与上下文
- 部分脚本是 PowerShell（`start-server.ps1`、`install_zh.ps1`），面向 Windows

## 安装

把 `skills/` 下的四个目录复制到 DSH 的 skills 目录（项目内 `.dsh/skills/` 或你的 DSH profile 的 skills 目录）：

```powershell
Copy-Item -Recurse skills\* <DSH skills 目录>\
```

安装后在 DSH 会话里用入口 skill `localization-director`。DSH 侧的四个 bundle（`plugins/*`、`presets/localmt`）按 [docs/dsh-setup.md](docs/dsh-setup.md) 安装。

## DSH 集成

| 路径 | 作用 |
|---|---|
| `presets/localmt/` | Agent preset：`localmt`（交互式）与 `localmt-batch`（`localmt` 委派的子代理，只给 7 个文件 / shell 工具） |
| `plugins/dsh-plugin-task-delegate/` | Host 插件：`subagent_task` / `wait_task` / `task_workflow`；`childPresets: localmt → localmt-batch` |
| `plugins/llama-service/` | Host 插件：`llama_start` / `llama_status` / `llama_stop` / `llama_logs` / `llama_list`，管理本地 `llama-server` |
| `plugins/preset-tool-filter/` | 预设内工具掩码：用 deny 列表隐藏 Host 工具，`localmt-batch` 只保留 `read` / `write` / `edit` / `apply_patch` / `glob` / `grep` / `pwsh` |

`presets/localmt` 是一个 DSH bundle，里面声明了两个 Agent preset（配置都在 `presets/localmt/cordis.patch.yml`）：

- **`localmt`（本地汉化）**：交互式主会话用。提供 skill 加载与调用、文件读写 / `apply_patch` / 搜索、PowerShell、网页检索、后台任务、goal、todo、ask-user 等工具，适合查术语、审校、装配、逆向等需要人机协作的环节。它不挂内置 `subagent` / `workflow`，委派只走 task-delegate 的 `subagent_task` / `task_workflow`。
- **`localmt-batch`（本地汉化·子代理）**：`localmt` 派子代理时自动使用的裁剪版。只保留 `read` / `write` / `edit` / `apply_patch` / `glob` / `grep` / `pwsh` 七个工具；预设内的 `preset-tool-filter` 通过 deny 列表把 `llama_*`、task-delegate、web、jobs 等 Host 级工具隐藏掉，也不挂 skill / goal / todo。

预设本身不实现这些工具，也不绑定模型；它只决定会话使用哪些预设级插件、带哪些提示段和压缩配置。工具来自 DSH 内置包与 Host 级插件，模型由会话设置和子代理调用的 `provider` / `model` 决定。安装后在会话里选择「本地汉化」（id `localmt`）；`localmt-batch` 由 task-delegate 的 `childPresets` 自动选择，通常不用手选。

安装顺序、llama.cpp 路径、模型与 drafter 配置、profile provider 配置见 [docs/dsh-setup.md](docs/dsh-setup.md)。

**`unsloth-local` 是 llama 直连，不是 Unsloth 网关。** profile 里的 provider 名 `unsloth-local` 是历史命名，`baseURL` 直接指向 `http://127.0.0.1:8899/v1` 的 `llama-server`。不建议使用 Unsloth 的代理网关：它会在请求里多塞约 1,000 token 的完全用不到的工具定义，网关本身也有性能问题；直连与代理的实测对比见 [`case/proxy-bench.md`](skills/localization-director/case/proxy-bench.md)。本仓库只带直连用的 `llama-service`，不带 `unsloth-service`。

## 模型

[`models.json`](skills/localization-director/models.json) 是参数唯一来源（`translate` / `breakpoint` / `review` / `terms` 四个角色）。首次使用前把其中的 `<MODELS_DIR>` 与 drafter 文件名换成你的本机路径。

| 角色 | 模型 | 下载 |
|---|---|---|
| 翻译 | Index-Translate-Omni 35B-A3B（Q4_K_M） | [IndexTeam/Index-Translate-omni-35B-GGUF](https://huggingface.co/IndexTeam/Index-Translate-omni-35B-GGUF)（项目：[bilibili/Index-Translate](https://github.com/bilibili/Index-Translate)） |
| 切点 / 审校 / 术语 | Qwen4-35B-A3B（UD-IQ3_XXS）+ DFlash2 drafter（Q4_K_M, n=7） | [unsloth/Qwen4-35B-A3B-GGUF](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF) |

没有 DSH 工具时，可以用 `skills/story-translation-pipeline/scripts/start-server.ps1 -Model <模型路径>` 起 Index 服务。

DSH 侧 `llama-service` 的推荐参数与 Qwen4 DFlash2 drafter 配置见 [docs/dsh-setup.md](docs/dsh-setup.md)。

## 为什么用 Index-Translate

作者在**自己能找到、能本地部署并调用**的翻译模型里做过测试，结论是 **Index-Translate-Omni 35B-A3B 的效果最好**，所以把它定为默认翻译模型：

- **Hunyuan MT3**：过拟合。
- **Google TranslateGemma**：过于严肃，口语场景不够自然。
- 把两者组合起来，也没有超过 Index-Translate 单模型「一版出」的效果；而且这还是 Index-Translate 的提示词**没有经过优化**的情况下测出来的。
- 同系列的 [Index-Nailong-9B](https://huggingface.co/IndexTeam/Index-Nailong-9B)（「奶龙 9B」）即使在长上下文模式下，初稿质量也不如 Omni-35B；本流程实际按幕、场景切分之后单场的行数并不多，长上下文并不是决定性优势。再加上本仓库的校对流程，Omni 路线整体效果更好。

以上是作者个人测试的结论。**目前只测试过英译中的表现；俄语、日语等其他语种完全没有测试**，不能据此推断它们也有同样效果；题材和硬件变化也请自行验证。想换别的翻译模型，改 [`models.json`](skills/localization-director/models.json) 里的 `translate` 配置即可。

### 关于未审查（uncensored）版本

没有采用未审查模型：实际测试里，针对相关场景做词组和写法上的指点之后，默认模型的表现已经足够；未审查版本在整条流程里的表现往往不够稳定，还容易污染普通（SFW）内容的表现。如果试到特别好的版本，欢迎推荐。

## 给模型页面点赞

如果这套流程对你有帮助，也请顺手给两个模型页面点个赞，感谢 Index Team 和 Qwen Team 的出色工作：

- Index Team：[Index-Translate-Omni-35B-GGUF](https://huggingface.co/IndexTeam/Index-Translate-omni-35B-GGUF)
- Qwen Team：[Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B)

Omni 35B 的表现非常惊艳，值得被更多人看到。

## 改进方向

- **换精度更高的模型**：换成精度损失更小的对应模型（更高的量化档）质量肯定更好，代价是更吃显存。
- **质量提升主要靠校对与润色**：翻译模型出初稿只是第一步，整条流程的效果提升主要来自后面的校对和润色环节。
- **翻译阶段可以补更多上下文**：目前用的是特化翻译模型，还没有做更激进的指令测试；可以让 AI 在翻译前先整理更多上下文，比如梳理故事情节、人物关系等。这样做能帮助稳定称谓、语气和术语，但也会拉长整个流程的时间。

## 流程一览

| 步 | 做什么 | 归谁 |
|---|---|---|
| 1–2 | 复制游戏、判断常规轨道 / 打包轨道 | `localization-director` |
| 3–6 | 侦察、反编译、AST 导出场景、切场景 | `renpy-reverse-localization` |
| 7–9 | 术语表、掩码、批量翻译、大场景切点 | `story-translation-pipeline` |
| 9c–9d | 术语审定、建幕工作区 | `story-translation-pipeline` / `proofreading-pipeline` |
| 10–11c | 格式校验、语义审校、机械复扫、改稿 | `proofreading-pipeline` |
| 12 | 校对/润色阶段的成人向附加处理（可选，本仓库只保留流程占位） | 见 [adult-content.md](skills/localization-director/references/adult-content.md) |
| 13–16 | 回填补丁、字体与默认语言、`lint`/实机、交付 | `renpy-reverse-localization` / `localization-director` |

几条原则：

- 格式归脚本，意思归另一个模型，风格不设评审。
- 给模型的输入一律用数字 id；回填前必跑 `check_ids.py --fix`。
- 翻译与审校必须用不同模型。
- 进翻译模型的文本一律先掩码；所有脚本强制 UTF-8 输出。
- 直连 llama-server，不走代理。

## 成人向内容

本仓库不收录成人向内容的写法、词表、示例或完整提示词。翻译阶段统一使用默认（SFW）提示词，不为成人向场景单独换翻译提示词；成人向内容只在可选的校对/润色环节处理。`localization-director` 第 12 步只保留流程占位，[adult-content.md](skills/localization-director/references/adult-content.md) 记录了该环节的流程与润色提示词结构。更多相关建议可自行用 Google AI 模式等搜索式 AI 查询。

## 案例

每个 skill 的 `case/` 下是从实际项目里沉淀的教训，均已脱敏（项目名、角色名、机器路径与成人向内容已移除），保留数字、现象与对策。

## 仓库结构

```
skills/              DSH skills
presets/localmt/     Agent 预设（localmt + localmt-batch）
plugins/             Host 插件（task-delegate / llama-service / preset-tool-filter）
docs/                DSH 集成与安装说明
```

- 第三方工具不入库：`unrpyc` 按 `renpy-reverse-localization` 里的说明在运行时从上游获取。
- 模型、llama.cpp 运行时、游戏资源、译文与项目产物都不入库。

## 使用须知

- 仅用于你合法拥有或获授权的游戏副本；遵守游戏 EULA 与当地法律。
- 不随仓库分发游戏原文、资源、字体或整部作品的译文；本仓库示例均为脱敏内容。
- 模型与第三方工具按其各自许可证使用。

## 许可证

MIT，见 [LICENSE](LICENSE)。
