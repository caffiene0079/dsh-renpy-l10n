# 本地 Qwen4：基线与直连

本机 Qwen4 由 Basalt 提供。**路由名会变：先 `list_subagent_models` 查 provider/model，`basalt_status` 查服务状态与参数。**

## 当前基线（2026-12-18 快照）

| 项 | 值 |
|---|---|
| DSH 路由 | `provider = basalt-local`，`model = Qwen4-35B-A3B` |
| 服务 | Basalt，`http://127.0.0.1:8088/v1`（OpenAI 兼容） |
| 上下文 / 槽位 | 524288 / 槽，`maxRunning = 1` |
| KV / 思考预算 | `int8` / 服务端 `reasoningBudgetTokens = 4096` |
| 配置来源 | `basalt_status` 的实时返回（端口、model、maxRunning、reasoningBudgetTokens 等） |

## 子代理调用（正式批量的默认路线）

Qwen4 在 DSH 里就是一个普通的子代理路由，用 task-delegate 的 `subagent_task` / `task_workflow` 派；`provider`、`model` 成对传：

```js
const r = await agent(prompt, {
  description: "审校 act_01", name: "proof-act-01",
  provider: "basalt-local", model: "Qwen4-35B-A3B",
  cwd: actDir, sandbox: "workspace-write", budget_ms: 1500000,
});
```

- 并发取 `basalt_status` 的 `maxRunning` 或 +1；单槽（1）时 `concurrency: 1`，多派只会在服务端排队。
- `subagent_task` / `task_workflow` 没有逐次设置 `reasoning_budget_tokens` 的参数；思考预算由服务默认值决定。需要精确控制思考预算时走直连。
- 子代理的 `sandbox` 只围写、不限制读；需要只读就显式 `read-only`。不要把 `cwd` 当读隔离。
- 子代理的提示词、读写文件合同、验收都在具体专项 skill 里；这里只定「用哪个路由、怎么派、并发多少」。

## 服务生命周期

- `basalt_status`：先查状态与参数；`state` 为 `ready` 时复用，不要为了「确保在跑」重启。
- `basalt_start`：按需启动；配置与正在跑的服务不同时默认拒绝，除非 `restart: true`——那会打断其它会话，除非用户要求不要传。
- `basalt_logs`：看日志尾部；`basalt_stop`：收工。不要按进程名乱杀。
- 旧的 `llama-service` 工具（`llama_start` / `llama_status` / `llama_stop`）已不在本机 DSH 中；`localization-director/models.json` 的 `start` 字段是旧 llama.cpp 部署的存档，不要拿来配 Basalt。

## 直连（调试 / 无工具场景）

只有单场调试、没有 DSH 派单工具的裸环境，或明确需要模型没有文件工具（盲测、只判）时才直连。直连时模型只看到 `messages`，不会执行 `read` / `write` 等工具。

```python
import json, urllib.request
# key 从 basalt_status 的 apiKeyFile 指向的文件读取，不要写进日志
payload = {
    "model": "Qwen4-35B-A3B",
    "messages": messages,
    "temperature": 0.2,
    "max_tokens": 4096,
    "enable_thinking": True,
    "reasoning_effort": "low",
    "reasoning_budget_tokens": 1024,
}
req = urllib.request.Request(
    "http://127.0.0.1:8088/v1/chat/completions",
    data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
    headers={"Content-Type": "application/json; charset=utf-8",
             "Authorization": f"Bearer {key}"},
)
obj = json.loads(urllib.request.urlopen(req, timeout=1800).read().decode("utf-8"))
text = obj["choices"][0]["message"].get("content") or ""
```

- 直连的端口、模型 id、思考预算以 `basalt_status` 为准；key 只从 `apiKeyFile` 读。
- 项目里现成的直连示例：项目目录下的 `scripts/qwen4_basalt.py`（项目脚本，路径以实际项目为准）。
- 旧 `proofreading-pipeline/scripts/llm_call.py` 是按 `llama-server.exe` 命令行找端口的旧脚本，只适用于旧 llama.cpp 环境，当前 Basalt 不适用。
