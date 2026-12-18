---
name: model-routing
description: "模型调度与调用：选模型、查 DSH provider/model 路由、启动/查看本地模型服务、派子代理、并发与思考/输出预算、直连回退。翻译优先 Index-Translate；本地 Qwen4 走 Basalt。需要指定模型、调用本地模型或排查路由时使用。"
---

# 模型调度与调用

**唯一硬偏好：翻译优先用 Index-Translate-Omni 35B-A3B；没有它才回退到别的可用模型。**
其余环节不规定必须用哪个模型——按任务需要选当前可用模型即可。

专项 skill 只管流程、判据、文件合同和验收；**模型选型、provider/model、服务启停、思考/输出预算、并发、直连**都集中在本页。换模型或换服务只改这一处。

## 0. 先查实时值，别背名字

- `list_subagent_models`（无参数）→ 当前 DSH 注册的 provider id + model id；给 `subagent_task` / `task_workflow` 的 `provider` / `model` 就填这里的值。
- `basalt_status` → 本地 Qwen4 服务状态、model、`contextLength`、`maxRunning`（槽位）、`reasoningBudgetTokens`。
- 本页的 2026-12-18 快照只作参考，**冲突时以这两个工具的返回为准**。

当前本机快照：

| 用途 | 路由 / 服务 | 说明 |
|---|---|---|
| 翻译（优先） | Index-Translate-Omni 35B-A3B | 独立 llama-server，默认端口 8906；**不是** DSH 子代理路由，由 `translate.py` 调用 |
| 本地 Qwen4 | DSH：`basalt-local` / `Qwen4-35B-A3B` | 由 Basalt 提供，默认 `http://127.0.0.1:8088/v1`；服务状态看 `basalt_status` |
| lead / 通用对话 | `deepseek-official` / `deepseek-flash` | profile 默认；以 `list_subagent_models` 为准 |

## 1. 派子代理（正式批量的默认路线）

工具由 task-delegate 提供（完整参数以工具 schema 为准）：

- `subagent_task({ prompt, description, provider, model, cwd, sandbox, time_budget_ms, name, resume_from, remaining })`：单任务，立即返回；要结果用 `wait_task` join，否则等完成通知。
- `task_workflow({ script, concurrency, max_agents, budget_ms, wait })`：批量脚本。`agent(prompt, { description, name, provider, model, cwd, sandbox, budget_ms, schema })`；用 `parallel()` / `pipeline()` 才并发；每个 `agent()` 返回任务信封，按首行 `status=` 分支。
- `provider` 与 `model` 必须成对传；省略就继承主代理路由（通常**不是**本地模型）。不确定就调 `list_subagent_models`。
- 子代理 preset 由 task-delegate 的 `childPresets` 按父 preset 自动选择，不用手传。
- 并发：**本地模型按服务槽位数**——`basalt_status` 的 `maxRunning` 是槽位数，`concurrency` 取槽位数或槽位数+1（本机近期为 1，通常取 1）；超出的请求在服务端排队，不会更快。`concurrency` 只约束 `parallel()` / `pipeline()`；`for … await agent()` 是串行。
- 预算：每个 `agent()` 给 `budget_ms`（或工具级 `budget_ms` / `time_budget_ms`）；子代理在 70% / 90% / 100% 收到检查点，100% 后写 HANDOFF。`wait:false`（默认）让 workflow 在后台跑；需要结果用 `job_output` / `wait_task`。
- `cwd` 是子代理工作目录；`sandbox: 'workspace-write'` 下它同时是**写边界**。`sandbox` 只围写、不限制读——需要只读就显式 `read-only`；需要盲测隔离时不要只靠 sandbox。
- 示例：

  ```js
  const r = await agent(prompt, {
    description: "审校 act_01", name: "proof-act-01",
    provider: "basalt-local", model: "Qwen4-35B-A3B",
    cwd: actDir, sandbox: "workspace-write", budget_ms: 1500000,
  });
  ```

  provider/model 以 `list_subagent_models` 实时结果为准；子代理里读什么、写哪、怎么打勾，由具体专项 skill 的提示词与文件合同决定。

## 2. 本地 Qwen4：Basalt 服务

- 生命周期：先 `basalt_status`（不要直接 restart）；`basalt_start` 按需启动/复用；`basalt_logs` 看日志；`basalt_stop` 收工。替换共享服务会打断其它会话，除非用户要求，不要传 `restart: true`。不要按进程名乱杀。
- 当前配置快照：端口 8088（OpenAI 兼容 `/v1`），上下文 524288/槽，槽位 `maxRunning=1`，KV `int8`，服务端思考预算 4096，模型 `Qwen4-35B-A3B`（NVFP4 pack）。**一律以 `basalt_status` 的返回为准**。
- 思考/输出预算：DSH 子代理的思考预算由服务/路由决定，`subagent_task` / `task_workflow` 没有逐次设 `reasoning_budget_tokens` 的参数；要精确控制就直连（见下）。直连请求可带 `enable_thinking`、`reasoning_effort`、`reasoning_budget_tokens`、`max_tokens`、`temperature`，示例见 [references/qwen4.md](references/qwen4.md)。
- 旧 `llama-service` 的 `llama_start` / `llama_status` / `llama_stop` 已不在本机 DSH 工具里；`localization-director/models.json` 的 Qwen4 `start` 字段是旧 llama.cpp 部署的存档，不是现行配置。

## 3. 翻译首选：Index-Translate-Omni

- 翻译优先模型：**Index-Translate-Omni 35B-A3B（Q4_K_M）**。它是独立 llama-server，默认端口 8906，不在 DSH 的 `list_subagent_models` 路由里；用 `story-translation-pipeline/scripts/start-server.ps1` 起服务，`story-translation-pipeline/scripts/translate.py` 调它。
- 服务参数、提示词格式、批大小、术语注入、坑与命令见 [references/index-mt-pipeline.md](references/index-mt-pipeline.md)。
- 没有 Index 时才考虑其它可用翻译模型；换了模型，批大小、上下文与对齐检查仍按对应适配器和 `story-translation-pipeline` 的格式契约执行。

## 4. 直连与回退

- 正式批量走子代理；**只有**单场调试、没有 DSH 派单工具的裸环境，或明确需要模型没有文件工具（盲测、只判）时才直连。
- Qwen4 直连：`POST http://127.0.0.1:8088/v1/chat/completions`，Bearer key 从 `basalt_status` 的 `apiKeyFile` 指向的文件读取（不要把 key 写进日志）。请求体示例见 [references/qwen4.md](references/qwen4.md)。
- 旧 `proofreading-pipeline/scripts/llm_call.py` 按 `llama-server.exe` 命令行找端口/key，只适用于旧 llama.cpp 环境，当前 Basalt 不适用。
- 回退到其它模型前先用 `list_subagent_models` 看有哪些注册路由；不要相信任何写死的名字。

## 文件

- [references/index-mt-pipeline.md](references/index-mt-pipeline.md) — Index-Translate 适配器：服务参数、提示词、批大小、术语注入、排错。文中 `scripts/`、`case/` 路径都在 `story-translation-pipeline/` 下。
- [references/qwen4.md](references/qwen4.md) — 本地 Qwen4 的调用细节与直连回退。
- `localization-director/models.json` — 仅旧 llama.cpp 项目兼容存档；新流程不要拿它当模型配置。
