# dsh-plugin-task-delegate

把一个**任务**派给子代理：立刻返回、不卡主代理，但要带墙钟预算和收尾契约；要用结果时再用 `wait_task` 显式 join。

## 四个工具，一个契约

- `subagent_task`：启动即返回（`started task agent-N …`），任务在后台跑，检查点消息照发。
- `wait_task`：需要结果时才阻塞；`name` 可指名任务，`timeout_ms` 到了就报"还在跑"，**从不取消**。
- `task_workflow`：脚本编排（`agent/parallel/pipeline/phase/log/args`），每个 `agent()` 都带显式预算。
- `list_subagent_models`：无参数；列出当前 DSH runtime 注册的 provider id 与 model id，供 `subagent_task` / `task_workflow` 的 `provider` / `model` 使用（例如本地 Qwen4 现在应填 `basalt-local` / `Qwen4-35B-A3B`，但以工具的实时结果为准）。

任务结算时：有人 wait → 直接拿到信封；没人 wait → 由 DSH 的子代理管理器发原生完成通知（`delivery: 'parent'`），本插件不伪造用户消息。

## 批量：`task_workflow`

第三个工具，保留内置 workflow 的**脚本语义**，但每个 `agent()` 都是一份带预算的任务：

```js
phase('translate')
const batches = await parallel(
  ['a', 'b', 'c'].map(id => () =>
    agent(`翻译 ${id}.jsonl 的第 1-270 行，给出 HANDOFF 块`, { description: `翻译 ${id}`, budget_ms: 900000 })),
)
const done = batches.filter(text => text.startsWith('[task_workflow] status=completed'))
return { done: done.length, total: batches.length }
```

- 钩子：`phase(title)`、`log(msg)`、`args`、`agent(prompt, { description, budget_ms, provider, model, schema })`、`parallel(thunks)`、`pipeline(items, ...stages)`；
- **模型选择**：`agent()` 的 `provider` + `model` 必须成对出现（与内置 workflow 一致），省略则继承父代理路由；`subagent_task` 同样支持这两个参数。不知道填什么时先调 `list_subagent_models`，它读的是 DSH 实时注册表，不依赖提示词里写死的名字；
- **结构化结果**：`schema` 走 `outputSchema`，子代理的 structured 值以 `--- structured ---` 段附在信封后；
- 每个 `agent()` 返回**任务信封**（首行 `[task_workflow] status=...`），所以脚本能按 `status` 分支，而不是默认成功；
- **任务标签**：`agent()` 的 description（别名 label，与内置 workflow 同名）就是子代理在任务列表里的名字，写 3–6 个词、动作+对象（例如「翻译 batch 12」）；漏传会回退到 prompt 首行，长 prompt 会截成 48 字垃圾标签。`subagent_task` 同时认这两个键。
- **沙箱与工作目录**：`subagent_task({ sandbox, cwd })` 和 `task_workflow({ sandbox, cwd })` / `agent(prompt, { sandbox, cwd })` 可以在创建时把子代理限制住：sandbox 取 `read-only` / `workspace-write` / `danger-full-access`，cwd 是子代理工作区（workspace-write 的写入边界）。实现：cwd 直接走 startActivation.cwd；sandbox 因为 start 请求没有该字段，先预留 childId，再在 `agent/created`（首次请求组装之前）给子会话补一条 sandbox/mode 事件。**只围写入，不围读取**。
- **任务名字**：`subagent_task` 和 `agent()` 都接受 `name`（小写字母、数字、连字符，≤32 字符，lead 保留），规则与内置 subagent 一致；不传时运行时默认 `agent-N`。`name` 用来在 `wait_task` / `stop_task` 和子代理列表里指认这个任务。
- **批量要 fan-out**：`await parallel(units.map(u => () => agent(promptFor(u), {...})))`（或 `pipeline`）才会真的并发；`for (…) await agent(…)` 是严格串行，`concurrency` 写多少都一样——它只约束 `parallel()`/`pipeline()` 起的那些；
- 预算：工具参数 `budget_ms` 是默认值，`agent()` 可逐个覆盖；`concurrency` / `max_agents` 限并发与总量（`max_agents` 默认 32、硬上限 256；旧默认 8，扇出超过 8 个会被拒）。传入超过 256 的 `max_agents` 会在创建 workflow 前直接报错，不会静默截断；
- **本地模型的并发槽位**：扇出到本地模型之前，先看模型服务状态里的并行槽位数（当前 Basalt 看 `basalt_status` 的 `maxRunning`），`concurrency` 设成槽位数或槽位数 + 1；超出的子代理只会在服务端排队，不会更快。这条提示已写进 `concurrency` 参数描述和 `Delegated tasks` 系统提示段；
- **失败信息**：脚本会在启动后台 job 之前先 `vm.Script` 预编译，语法错直接作为 `task_workflow` 工具错误返回，带 `script line N`、源码行和 caret；运行期脚本错误同样带行号，并附最后 12 条 log；`parallel()` 失败的 thunk 仍然是 `null`（与内置 workflow 一致），但会记一行 `parallel item N failed: ...` 随失败信息一起给出；`agent()` 被中断的文案是 `workflow cancelled (…)`；
- **子代理名字**：`subagent_task` / `agent()` 的 `name` 在父级唯一；如果同名的子代理以前建过（已结束或已取消也算），会自动加 `-2`、`-3`、… 后缀（总长仍 ≤32），不会因 `DUPLICATE_AGENT_NAME` 让整个 workflow 失败；
- **一次调用 = 一条后台任务**：`ctx.jobs` 注册 `kind: 'workflow'`，label 取 `description`；`phase` / `log` / 每个 agent 的起止都作为 log 行流进这条任务，结束时用完整汇总做 `result`。取消这条 job 会 abort 所有子代理。
- 隔离：脚本跑在 `node:vm` 的独立上下文里，只有钩子、`args`、`JSON/Math`，**没有** fs / net / timer；真正干活的永远是子代理。

和内置 `workflow` 的关系：语义同构，但内置那个直接调 `ctx.subagents.startActivation`（`dsh-workflow-ptc/src/host.ts:203`），子代理拿不到预算、检查点与交接块；`task_workflow` 是同一套编排换成"任务契约"执行。内置版支持逐个子代理的 `outputSchema`，本工具暂不支持。


## 为什么不是"再写一个 subagent 工具"

内置 `subagent` 解决的是"派出去、回头收"；它的问题是**传输层事件污染任务层语义**：单次请求的输出上限（`max_tokens`）一撞，本轮就结束，子代理拿到 `stopReason: 'max-tokens'`，父代理只看到一个看起来正常的残稿。DSH 对"上下文溢出"有一整套恢复机制（compaction / tool-result-pruner / image-offload），对"输出溢出"却只有终止——这个不对称就是本插件要补的位置。

四个治理者分工：

| 治理者 | 管什么 | 本插件的处理 |
| --- | --- | --- |
| 墙钟 | 人（SLA、等待） | **主闸**：预算随任务下发，70/90/100% 三段软着陆，宽限后才中断 |
| token | 物理（单次请求、上下文） | **安全阀**：不修改，只在结果里如实报告为 `partial-truncated` |
| 步数 | 病（忙但没进展） | **防呆**：可选 `maxSteps`，到点提醒一次，不硬杀 |
| 费用 | 钱（云端） | 不在本插件范围；时间预算对云端不等于费用预算 |

## 契约（这是本插件的重点）

子代理收到的任务前面带一段合同：预算秒数、检查点约定、"可交付的部分胜过完美的未完成"、以及必须在最后写：

```
== HANDOFF ==
STATUS: completed | partial
REMAINING: <还差什么，或 none>
RESUME_FROM: <下一步从哪继续：文件、偏移、批次，或 none>
== END HANDOFF ==
```

插件解析这段，和 `stopReason`、真实耗时、步数、发了几个检查点一起组成返回的第一行：

```
[subagent_task] status=partial-deadline reason=deadline+grace elapsed=912.3s budget=900.0s steps=23 steers=3
child=<session id> name=agent-3 label="translate batch 12"
handoff.status=partial remaining="lines 41-69 of batch 12" resume_from="batch12.jsonl offset 41"
NEXT: The wall-clock budget ran out. ...
RESUME: send_message to child <id> to continue it, or call subagent_task again with resume_from="..."
---
<残稿>
```

父代理因此不可能"搞不清楚发生了什么"：状态、原因、停在哪、下一步怎么续，全在结构化的一行里。

## 让模型默认用它，而不是内置 `subagent`

三层杠杆，按硬度递增：

| 层 | 做法 | 效果 |
| --- | --- | --- |
| 提示 | `promptSection: true`（默认） | 系统提示写明"派活默认 `subagent_task`，后台才用 `subagent`"——是倾向，不是保证 |
| 硬拒 | `denyBuiltinSubagent: true` | `tools/pre-execute` 拒绝 `subagent` / `subagent_fork`，错误信息里点名替代工具，模型只能改道 |
| 个人规则 | 在 `~/.dsh/AGENTS.md` 写一条 | 跨会话、跨工作区生效，适合写"什么时候才允许后台派活" |

硬拒不碰 `send_message` / `list_agents` / `wait_agent`（它们属于 `dsh-tool-subagent-control`，是另一条链路）。关掉硬拒后把 bundle 关一次再开即可重载，不需要重启 DSH。

## 安装

```powershell
# 在 DSH 里：
plugin_manager install_bundle target="<repo>\plugins\dsh-plugin-task-delegate"
```

或在 **Plugins → Add plugin** 里填这个目录的绝对路径。

## 配置

见 `cordis.patch.yml`（每一项都有注释）。默认 30 分钟预算、90 秒收尾宽限、步数防呆关闭、工具名 `subagent_task` / `wait_task`。插件不读取、不设置也不覆盖子代理的 `maxTokens`；输出上限一直接由模型路由决定。

### 子代理的工具列表：`childPresets`

子代理默认**继承父会话的 preset**，所以父会话挂着多少工具，每个子代理每轮请求就要重付多少 schema。`childPresets` 按**父会话的 preset id** 换一个更轻的子 preset：

```yaml
childPresets:
  localmt: localmt-batch     # 本地汉化：33 个工具 → 14 个
```

没映射的父 preset 照旧继承；想给所有会话都换，用 `agentPreset: <id>`（没有匹配映射时的兜底）。预设本身用普通的 bundle 声明（见 `<repo>\presets\localmt`），插件只负责把 id 传给 `startActivation`。

实测（200 行批、Qwen4 子代理）：工具 schema 33,861 → 17,622 字符，system 6,843 → ~3,300，AGENTS/skill 上下文 8,370 → 4,208，固定开销 49,074 → ~25,100 字符（≈15.3K → ≈7.9K token）。再叠加 `@local/preset-tool-filter` 掩掉 `unsloth_*` 与本插件的 5 个工具后是 7,390 字符 / ≈14,400 字符 / ≈4.6K token。

## 开发与验证

- `host.js` 零依赖，工具用普通对象注册（与 `dsh-plugin-sync-delegate` 同一种写法）；`client.js` 走 `__ModuleLoader__` 的懒加载工厂，只依赖模块表里的 React。
- `test/smoke.mjs` 用假 ctx 跑 23 项断言：非阻塞启动、`wait_task` join、投递归管理器、超时不取消、三段阶梯 + 宽限中断、内置委派被拒、晚到 join 幂等、子 preset 按父 preset 选择、按作用域隐藏提示段、子代理 name 撞名自动加后缀、脚本文法错预检、parallel 失败原因进入错误信息、`max_agents` 超过 256 前置失败与运行时上限提示。`node test/smoke.mjs` 即可，不需要 DSH 运行。
- 客户端改动需要刷新页面才生效；Host 半改完把 bundle 关一次再开即可热重载。
- 已知限制见 `docs/DETAIL.md`：不控制单次 token 上限、交接块依赖模型配合、重启丢内存登记、只支持 `spawn` 后端。

## 显示形态（专用行，不用改 DSH）

客户端有一层 `tool.call.toolview` 槽，**按工具名做 key** 注册（内置的 `subagent`、`wait_agent` 都这么挂）。`client.js` 给 `subagent_task` 注册了一个自己的行：描边任务图标 + "任务委派" + 描述 + 很淡的 `TASK`。配色与排版直接用设计系统 token（`--dsw-alias-label-secondary` / `tertiary` / `caption`，字号 `--dsh-content-font-size-secondary`），所以它和"读取 · 路径"这类行同一灰度、字重、行高，并跟随主题与字号设置。

## 设计来源

- 痛点与四类解法（引擎限思考 / 截断续写 / 显式上报 / 预算分层）见同目录上级的调研笔记。
- 同类先行者：`dsh-plugin-sync-delegate`（超时不取消）、`pi-subagents` 的 `turnBudget`（软上限+宽限+残稿）、`gollem` 的 `TimeBudgetMiddleware`（向模型注入剩余时间）、`pydantic-ai-harness` 的 `SubAgentLimits`（软/硬结果契约）。
- 本插件相对它们的差异点：**HANDOFF 游标 + 状态词表 + "上游必须处置"的 NEXT/RESUME 行**。
