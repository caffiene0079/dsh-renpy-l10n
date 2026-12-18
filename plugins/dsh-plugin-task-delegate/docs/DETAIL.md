# 任务委派

## 它做什么

内置的 `subagent` 是"派出去、回头再收"：派活后立刻返回，结果靠完成通知。这个插件保留"不阻塞"，但把**任务契约**补上：

- `subagent_task`：**立刻返回**，不卡主代理。子代理收到的任务前面带一段 `TASK CONTRACT`——预算秒数、70% / 90% / 100% 三档检查点指令、必须用 `HANDOFF` 块收尾。
- `wait_task`：**你要结果时才等**。可指名某个任务（`agent-N` 或会话 id），可给 `timeout_ms`；等超时只说明"还在跑"，**不会取消任务**。
- `list_subagent_models`：**实时路由发现**。无参数；从 DSH 的 LLM 服务列出当前注册的 provider id 和各自公布的 model id，供 `subagent_task` / `task_workflow` 的 `provider` / `model` 使用（例如本地 Qwen4 为 `basalt-local` / `Qwen4-35B-A3B`）。单个 provider 的模型目录失败时只在该行带上错误，其它 provider 照常列出。
- 任务结算时：有人在等 → 直接把信封交给他；没人等 → **由 DSH 的子代理管理器自己发完成通知**（走 `delivery: 'parent'` 的原生通道），本插件绝不伪造一条用户消息塞进父代理收件箱。
- 到 70% 提醒"收敛，别再探索"；90% "停止探索，收尾"；100% "不许再调工具，只写交接"；再给一个宽限窗口（默认 90 秒）让它写完才中断。

一次典型用法：连发三个 `subagent_task`，然后 `wait_task` 逐个收；或者一个都不等，等消息自己回来。

子代理的最终消息要写 `HANDOFF` 块（`STATUS` / `REMAINING` / `RESUME_FROM`），插件解析后放进信封，并在 `partial-*` 时给出 `RESUME:` 行：直接 `send_message` 续跑那个子代理，或带 `resume_from` 重派一个新子代理——不用重做已完成的部分。

## 显示

客户端半（`client.js`）通过 `tool.call.toolview` 槽的**工具名 key** 给 `subagent_task` 注册了专用行：描边任务图标 + "任务委派" + 描述 + 淡色 `TASK`。配色与排版引用设计系统 token（`--dsw-alias-label-secondary` / `tertiary` / `caption`，字号 `--dsh-content-font-size-secondary`），因此与"读取 · 路径"这类工具行同一灰度、字重与行高，并跟随主题和字号设置。

因为工具名以 `subagent_` 开头，客户端把它归入 `subagents` 活动类别，步骤摘要显示"已协调子智能体"（措辞来自内置 locale，插件不可改）。

## 状态词表

| status | 含义 | 父代理应该做什么 |
| --- | --- | --- |
| `completed` | 子代理正常完成，且交接块没说没做完 | 直接把结果当结果 |
| `partial-reported` | 子代理自己说没做完 | 按 `resume_from` 续派，或显式接受残稿 |
| `partial-truncated` | 撞到单次请求输出上限（token 安全阀）被截断 | 同上；**不能当完成** |
| `partial-deadline` | 墙钟预算用完，宽限后仍未收尾，被中断 | 同上；最终文本稍后以跟进消息送达 |
| `running` | 已过预算但仍在宽限内 | 不要重复派同一件事，等跟进消息 |
| `failed` | 子代理报错 | 先确认它做过的事有没有落地 |
| `declined` | 子代理拒绝任务 | 换措辞或自己做 |
| `stopped` | 被取消（用户中断） | 视为未完成 |

## 配置

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `timeBudgetMs` | 1800000 | 一次任务默认墙钟预算（工具参数 `time_budget_ms` 可逐次覆盖） |
| `minTimeBudgetMs` / `maxTimeBudgetMs` | 30000 / 7200000 | 预算钳制范围 |
| `softAt` / `hardAt` | 0.7 / 0.9 | 两个检查点比例 |
| `graceMs` | 90000 | 100% 之后给子代理收尾的宽限 |
| `maxSteps` | 0（关） | 步数防呆：到该步数提醒一次收敛 |
| `maxOutputChars` | 12000 | 返回文本里残稿的截断长度 |
| `toolName` / `provider` | `subagent_task` / `spawn` | 工具名与子代理后端 |
| `workflowToolName` | `task_workflow` | 脚本编排工具名（每 `agent()` 走任务契约） |
| `modelsToolName` | `list_subagent_models` | 实时路由发现工具名；若与其它来源的 `list_subagent_models` 重名可改名 |
| `workflowConcurrency` / `maxWorkflowAgents` | 4 / 32 | 同时运行的 agent 上限、单个脚本能派的总数；工具参数 `max_agents` 硬上限 256，超过会在创建 workflow 前报错 |
| `promptSection` | true | 是否写一段系统提示教模型读状态行 |
| `denyBuiltinSubagent` | true（本 profile） | 硬拒内置 `subagent` / `subagent_fork`，把模型引导到 `subagent_task` |

## 怎么强制模型走任务委派

三层杠杆，从软到硬：

1. **系统提示段**（`promptSection: true`）。告诉模型"派活默认用 `subagent_task`，只有必须后台跑且本轮不依赖结果时才用 `subagent`"。改一段文字就能调，但只是倾向。
2. **硬拒**（`denyBuiltinSubagent: true`）。在 `tools/pre-execute` 上拦内置委派工具，模型调用时直接拿到一条错误结果，**错误信息里点名替代工具**——所以它不会重试同一个调用，而是换路。这是本 profile 当前的设置。
3. **个人规则**。在 `~/.dsh/AGENTS.md` 里写一条，跨会话、跨工作区生效；适合写"什么时候才允许后台派活"这类判断标准。

关掉硬拒：把 `cordis.patch.yml` 的 `denyBuiltinSubagent` 改成 `false`，然后在插件页把本 bundle 关一次再开（实测不需要重启 DSH，重载即生效）。

硬拒**只拦模型对内置委派工具的调用**，不影响 `send_message` / `list_agents` / `wait_agent`，也不影响你从界面操作。

## 边界与已知限制

- **不控制单次请求的 token 上限**。本插件不读取、不设置也不覆盖子代理的 `maxTokens`，该值始终由 DSH 的模型路由解析；撞上它时本插件只能如实报告为 `partial-truncated`，不能替你抬高（那会压掉上下文）。
- **交接块依赖子代理配合**。模型没写 `HANDOFF` 时状态是 `handoff.status=absent`，插件不会伪造 `resume_from`。
- **步数防呆只提醒不杀**。硬杀步数会让"正在写大文件"这种正常长步被误判。
- **超时后不取消**。这是故意的：慢子代理继续干，完成通知由子代理管理器发出；只有工具调用被取消、或宽限用尽才中断。
- **重启会丢内存里的任务登记**：之前启动、还没结算的任务不再出现在 `wait_task` 里，但子代理会话还在（`send_message` 可续跑），已结算的通知也不会补发。
- 只支持进程内 `spawn` 后端。

## 验证

安装后在**新会话**里让模型派一个明确的小任务（例如"数三个文件的字数并给出 HANDOFF 块"），检查：

1. 工具列表里出现 `subagent_task`；
2. 调用 `list_subagent_models`（无参数）能看到当前本地 Qwen4 的 provider id 与 model id；
3. 返回第一行是 `[subagent_task] status=...`；
4. 把 `time_budget_ms` 设成 30000（最小值）再派一次，观察 70% / 90% 是否收到检查点（子代理的后续回复里会体现"收敛/收尾"行为）；
5. 故意让任务做不完，确认 `status=partial-*` 且带 `RESUME:` 行。
