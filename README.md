[English](README.en.md) | 简体中文

# DSH 游戏汉化 Skill 套件

面向 **DeepSeek Harness（DSH）** 的多引擎游戏汉化 skill 套件：统一流程覆盖 Ren'Py 与 RPG Maker MV/MZ，也能接入遵守文本契约的其它引擎。把「全量文本盘点与上下文 → 场景图 / UI 上下文 → 文本准备 → 术语 → 初译 → 审校 → 改稿复审 → 可选附加润色 → 最终审校 → 回填 → 实机验收」串成一条带 gate 的流水线。仓库同时附带让这套流程在 DSH 里运行的 Agent preset 与 Host 插件。

> 本仓库不含成人向内容。翻译阶段统一使用默认（SFW）提示词；成人向内容只在可选的校对/润色环节处理，只保留流程与润色提示词结构说明（[adult-content.md](skills/localization-director/references/adult-content.md)），不收录具体提示词、词表与示例；需要更具体的翻译或润色建议时，可自行用 Google AI 模式等搜索式 AI 查询。

## 背景

网上能找到的 Ren'Py 游戏汉化质量参差不齐——这里主要说的是机翻版，不是人工精校版。很多机翻不仅生硬，专名、语气和前后文也很难统一。既然如此，不如自己搭一条能稳定产出高质量汉化的流水线。

这套流程已经在作者实际下载过的几个 Ren'Py 项目上跑通，基本可以确认它的有效性。各个环节的产出情况都可以让 AI 生成「原文 / 初译 / 最终产物」三档对比 HTML 来快速检查结果；对应脚本在 `story-translation-pipeline` 的 [`mk_compare_html.py`](skills/story-translation-pipeline/scripts/mk_compare_html.py) 和 [`mk_diff_html.py`](skills/story-translation-pipeline/scripts/mk_diff_html.py)。

现在流程已统一扩展到 RPG Maker MV/MZ：引擎只改变取文本、上下文和回填适配器，翻译、审校、UI 与 gate 标准不再另起一套。

## 包含的 skill

| Skill | 负责 |
|---|---|
| [`localization-director`](skills/localization-director/SKILL.md) | 多引擎总流程入口与 gate：U0–U11、文本分轨、适配器接口、验收与冲突裁决 |
| [`model-routing`](skills/model-routing/SKILL.md) | 模型选型、DSH provider/model 实时查询、本地模型服务、子代理派发、并发与预算 |
| [`story-text-prep`](skills/story-text-prep/SKILL.md) | 统一文本契约：全量盘点、覆盖、数字 id / line_map、scene_graph/v1、UI 上下文 |
| [`renpy-reverse-localization`](skills/renpy-reverse-localization/SKILL.md) | Ren'Py 适配器：反编译、AST、场景 / 条件图、回填、字体、`lint` / 实机验收 |
| [`rpgmaker-localization`](skills/rpgmaker-localization/SKILL.md) | RPG Maker MV/MZ 适配器：Bxxx 批合同、安全回填、静态 / 实机验收 |
| [`rpgmaker-mv-event-graph`](skills/rpgmaker-mv-event-graph/SKILL.md) | RPG Maker MV 工程还原、解密、事件图、条件 / 分支 / 公共事件解析 |
| [`rpgmaker-mz-event-graph`](skills/rpgmaker-mz-event-graph/SKILL.md) | RPG Maker MZ 工程还原、事件图、消息状态与文本源审计 |
| [`story-translation-pipeline`](skills/story-translation-pipeline/SKILL.md) | 术语表、掩码、按场景批量初译、术语审定、改稿、对照 HTML |
| [`proofreading-pipeline`](skills/proofreading-pipeline/SKILL.md) | 逐场语义 / 项目声线审校、问题表与 fixlist、改后复审、格式与术语复扫 |
| [`ui-localization`](skills/ui-localization/SKILL.md) | UI track：按屏幕 / 控件 / 动作 / 状态理解、UI 审校、屏幕级回填验证 |

## 适用范围

`localization-director` 的主流程与引擎无关。仓库内置两个引擎适配器：Ren'Py（`renpy-reverse-localization`）与 RPG Maker MV/MZ（`rpgmaker-mv-event-graph` / `rpgmaker-mz-event-graph` + `rpgmaker-localization`）。适配器只负责「怎么取文本、取什么上下文、怎么回填、怎么实机验证」，翻译 / 审校 / UI 标准统一由 core skills 提供。

其它引擎（或自写工具）只要按 `story-text-prep` 的 text unit / scene_graph 契约提供文本与上下文，就可以复用后面的翻译、审校与回填流水线；[REA](https://github.com/morluto/rea) 这类逆向工具可以协助取得文本。欢迎提交其它引擎的适配器 / skill。

## 环境要求

- DSH，以及本仓库附带的预设与插件（见「DSH 集成」与 [docs/dsh-setup.md](docs/dsh-setup.md)）
- Python 3.10+（脚本只用标准库）
- Node.js（校验 RPG Maker 的事件内嵌 JS / 插件 JS）
- Ren'Py SDK（或游戏自带的 console Python）用于 Ren'Py 适配器
- llama.cpp（Index 翻译模型）与 Basalt（本地 Qwen4 子代理服务），模型见下
- 实测环境：RTX 5090 D v2 24GB + 31GB RAM；其他硬件自行调整服务上下文与槽位
- 部分脚本是 PowerShell（`start-server.ps1`、`install_zh.ps1`），面向 Windows

## 安装

把 `skills/` 下的十个目录复制到 DSH 的 skills 目录（项目内 `.dsh/skills/` 或你的 DSH profile 的 skills 目录）：

```powershell
Copy-Item -Recurse skills\* <DSH skills 目录>\
```

安装后在 DSH 会话里用入口 skill `localization-director`（它会按引擎转到对应适配器）。DSH 侧的四个核心 bundle（`plugins/*`、`presets/localmt`）按 [docs/dsh-setup.md](docs/dsh-setup.md) 安装；需要 REA 逆向工具集时，可另安装可选的 `presets/rea`。

## DSH 集成

| 路径 | 作用 |
|---|---|
| `presets/localmt/` | Agent preset：`localmt`（交互式）与 `localmt-batch`（`localmt` 委派的子代理，只给 6 个文件 / shell 工具） |
| `presets/rea/` | 可选 Agent preset「REA 逆向」（id `rea`）：加载 REA MCP 与 REA skills；安装前按 [presets/rea/README.md](presets/rea/README.md) 填好 REA / Node / Ghidra / JDK 路径 |
| `plugins/dsh-plugin-task-delegate/` | Host 插件：`subagent_task` / `wait_task` / `task_workflow` / `list_subagent_models`；`childPresets: localmt → localmt-batch` |
| `plugins/basalt-service/` | Host 插件：`basalt_status` / `basalt_start` / `basalt_stop` / `basalt_logs`，管理本地 Basalt 服务（Qwen4 子代理，默认端口 8088） |
| `plugins/preset-tool-filter/` | 预设内工具与提示词过滤：`localmt-batch` 用 `allow` 默认拒绝只保留 6 个工具，用 `allowPrompt` 隐藏无关的 Host 提示段 |

`presets/localmt` 是一个 DSH bundle，里面声明了两个 Agent preset（配置都在 `presets/localmt/cordis.patch.yml`）：

- **`localmt`（本地汉化）**：交互式主会话用。提供 skill 加载与调用、文件读写 / `apply_patch` / 搜索、PowerShell、网页检索、后台任务、goal、todo、ask-user、子代理控制等工具，适合查术语、审校、装配、逆向等需要人机协作的环节。它不挂内置 `subagent` / `workflow`，委派只走 task-delegate 的 `subagent_task` / `task_workflow`；`list_subagent_models` 查实时路由，`basalt_status` 查本地服务。
- **`localmt-batch`（本地汉化·子代理）**：`localmt` 派子代理时自动使用的裁剪版。只保留 `apply_patch` / `edit` / `grep` / `pwsh` / `read` / `write` 六个工具；预设内的 `preset-tool-filter` 以 `allow` 默认拒绝隐藏其它 Host 工具，并用 `allowPrompt` 隐藏无关的 Host 提示段，也不挂 skill / web / goal / todo。

预设本身不实现这些工具，也不绑定模型；它只决定会话使用哪些预设级插件、带哪些提示段和压缩配置。工具来自 DSH 内置包与 Host 级插件（`basalt-service`、`dsh-plugin-task-delegate`），模型由会话设置和子代理调用的 `provider` / `model` 决定。安装后在会话里选择「本地汉化」（id `localmt`）；`localmt-batch` 由 task-delegate 的 `childPresets` 自动选择，通常不用手选。

安装顺序、Basalt 路径与 provider 配置见 [docs/dsh-setup.md](docs/dsh-setup.md)。

**本地模型服务的分工。** 本地 Qwen4 子代理走 Basalt：`plugins/basalt-service` 管理服务进程，DSH 里注册 `basalt-local` provider（默认 `http://127.0.0.1:8088/v1`，模型 `Qwen4-35B-A3B`）。Index-Translate 翻译模型是独立的 llama-server（默认端口 8906），由 `story-translation-pipeline/scripts/start-server.ps1` 启动、`translate.py` 调用。两者都应直连本地端口，不要经 Unsloth 代理网关（会多塞约 1,000 token 的无关工具定义，网关本身也有性能问题，详见 [`case/proxy-bench.md`](skills/localization-director/case/proxy-bench.md)）。旧的 `unsloth-local` / `llama-service` 路径已退役。

## 模型

模型选型、服务启停、子代理路由、并发与预算统一见 [`model-routing`](skills/model-routing/SKILL.md)。**冲突时以 `list_subagent_models` 和 `basalt_status` 的实时返回为准**，不要背死名字。

| 用途 | 模型 / 路由 | 说明 |
|---|---|---|
| 翻译（优先） | Index-Translate-Omni 35B-A3B（Q4_K_M） | 独立 llama-server，默认端口 8906；用 `start-server.ps1 -Model <模型路径>` 启动、`translate.py` 调用；[下载](https://huggingface.co/IndexTeam/Index-Translate-omni-35B-GGUF)（项目：[bilibili/Index-Translate](https://github.com/bilibili/Index-Translate)） |
| 本地 Qwen4 子代理 | DSH 路由 `basalt-local` / `Qwen4-35B-A3B` | 由 `plugins/basalt-service` 管理，默认 `http://127.0.0.1:8088/v1`；服务状态看 `basalt_status`；[Qwen4-35B-A3B](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF) |
| 主会话 / 通用对话 | DSH 会话默认，如 `deepseek-official` / `deepseek-flash` | 以 `list_subagent_models` 为准 |

[`skills/localization-director/models.json`](skills/localization-director/models.json) 只是旧 llama.cpp 项目的兼容存档，含历史 `llama_start` 配置；新流程不要把它当模型配置。DSH / Basalt 的安装和 provider 设置见 [docs/dsh-setup.md](docs/dsh-setup.md)。

## 为什么用 Index-Translate

作者在**自己能找到、能本地部署并调用**的翻译模型里做过测试，结论是 **Index-Translate-Omni 35B-A3B 的效果最好**，所以把它定为默认翻译模型：

- **Hunyuan MT3**：过拟合。
- **Google TranslateGemma**：过于严肃，口语场景不够自然。
- 把两者组合起来，也没有超过 Index-Translate 单模型「一版出」的效果；而且这还是 Index-Translate 的提示词**没有经过优化**的情况下测出来的。
- 同系列的 [Index-Nailong-9B](https://huggingface.co/IndexTeam/Index-Nailong-9B)（「奶龙 9B」）即使在长上下文模式下，初稿质量也不如 Omni-35B；本流程实际按幕、场景切分之后单场的行数并不多，长上下文并不是决定性优势。再加上本仓库的校对流程，Omni 路线整体效果更好。

以上是作者个人测试的结论。**目前只测试过英译中的表现；俄语、日语等其他语种完全没有测试**，不能据此推断它们也有同样效果；题材和硬件变化也请自行验证。要换翻译模型，按 [`model-routing`](skills/model-routing/SKILL.md) 的调度说明及对应适配器契约重新验证。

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

| 阶段 | 做什么 | 归谁 |
|---|---|---|
| U0–U2 | 立规矩；全量盘点、场景触发图、UI 上下文；归一 Story / UI 分轨 | `localization-director` + 引擎适配器 + `story-text-prep` + `ui-localization` |
| U3–U4 | 术语表；强制掩码、批量初译（UI 按屏幕 / 控件上下文成组翻译） | `story-translation-pipeline` / `ui-localization` |
| U5–U6 | 初轮审校；按 id 合并 fixlist、改稿、复审受影响项 | `proofreading-pipeline` / `ui-localization` |
| U7–U8 | 可选附加润色及独立复核（本仓库只保留占位） | 见 [adult-content.md](skills/localization-director/references/adult-content.md) |
| U9 | 在最后一版文本上做最终审校；文本改过旧审校即失效 | `proofreading-pipeline` / `ui-localization` |
| U10–U11 | 安全回填、静态 / 运行期验证、交付报告 | 引擎适配器 + `localization-director` |

几条原则：

- 引擎只换「边界」：取文本、上下文、回填与实机验证；翻译、术语、审校与 UI 标准对所有引擎只有一套。
- 没有上下文不翻译；所有玩家可见文本都进入统一 text_unit / scene_graph / UI context，并记录覆盖与用途。
- 格式归脚本，意思与项目声线归审校；改稿、附加润色或术语变化后必须重做受影响场次的审校。
- 给模型的输入用稳定 id（Ren'Py 用数字 id；其它引擎按自己的 line_map / 全局 id 合同）；回填前必跑格式、ID 与占位符校验。
- 进翻译模型的文本一律先掩码；所有脚本强制 UTF-8 输出；本地模型服务直连，不走代理。

## 成人向内容

本仓库不收录成人向内容的写法、词表、示例或完整提示词。翻译阶段统一使用默认（SFW）提示词，不为成人向场景单独换翻译提示词；成人向内容只在可选的校对/润色环节处理。`localization-director` 的 U7 / U8 只保留流程占位，[adult-content.md](skills/localization-director/references/adult-content.md) 记录了该环节的流程与润色提示词结构。更多相关建议可自行用 Google AI 模式等搜索式 AI 查询。

## 案例

每个 skill 的 `case/` 下是从实际项目里沉淀的教训，均已脱敏（项目名、角色名、机器路径与成人向内容已移除），保留数字、现象与对策。

## 仓库结构

```
skills/              DSH skills
presets/localmt/     Agent 预设（localmt + localmt-batch）
presets/rea/         可选 Agent 预设（REA 逆向）
plugins/             Host 插件（task-delegate / basalt-service / preset-tool-filter）
docs/                DSH 集成与安装说明
```

- 第三方工具不入库：`unrpyc` 按 `renpy-reverse-localization` 里的说明在运行时从上游获取。
- 模型、llama.cpp / Basalt 运行时、游戏资源、译文与项目产物都不入库。

## 使用须知

- 仅用于你合法拥有或获授权的游戏副本；遵守游戏 EULA 与当地法律。
- 不随仓库分发游戏原文、资源、字体或整部作品的译文；本仓库示例均为脱敏内容。
- 模型与第三方工具按其各自许可证使用。

## 许可证

MIT，见 [LICENSE](LICENSE)。
