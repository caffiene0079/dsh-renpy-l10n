# DSH 集成与安装

本仓库除了 `skills/` 里的 10 个 skill，还带了一组 DSH bundle，让这条多引擎汉化流水线能在 DSH 里跑起来。模型如何选、用什么 provider/model、怎样派子代理，统一见 [`skills/model-routing/SKILL.md`](../skills/model-routing/SKILL.md)；下面的 DSH 层只负责把工具和服务准备好。

## 组成

| 路径 | 类型 | 作用 |
|---|---|---|
| `presets/localmt/` | Agent preset | `localmt`（交互式）与 `localmt-batch`（`localmt` 委派出去的子代理，只给 6 个文件 / shell 工具） |
| `presets/rea/` | 可选 Agent preset | `rea`（显示名「REA 逆向」）：只在预设内挂 REA MCP 与 REA skills；不是汉化必需，安装前按 [presets/rea/README.md](../presets/rea/README.md) 填好 REA / Node / Ghidra / JDK 路径 |
| `plugins/basalt-service/` | Host 插件 | `basalt_status` / `basalt_start` / `basalt_stop` / `basalt_logs`；管理本地 Basalt 服务（当前 Qwen4 路由 `basalt-local` / `Qwen4-35B-A3B` 的后端，默认端口 8088） |
| `plugins/dsh-plugin-task-delegate/` | Host 插件 | `subagent_task` / `wait_task` / `task_workflow` / `list_subagent_models`；`childPresets: localmt → localmt-batch`，并拒绝内置 `subagent` / `subagent_fork` |
| `plugins/preset-tool-filter/` | 预设内工具与提示词过滤 | `localmt-batch` 用 `allow` 默认拒绝只保留 6 个工具，并用 `allowPrompt` 隐藏无关的 Host 提示段；插件详情页可运行自检 |

`localmt` 预设故意不挂内置 `subagent` / `workflow`，子代理一律从 task-delegate 走；skill 文档里说的“派子代理”就是 `subagent_task` / `task_workflow`。子代理的 provider/model 要成对传；先 `list_subagent_models` 查实时注册路由（当前本地 Qwen4 路由是 `basalt-local` / `Qwen4-35B-A3B`），并发先看 `basalt_status` 的 `maxRunning`。详见 `model-routing`。

## presets/localmt 做什么

`presets/localmt/` 只有一个 bundle，但里面声明了两个 DSH Agent preset（都在 `presets/localmt/cordis.patch.yml`）：

- **`localmt`（显示名「本地汉化」）**：交互式主会话用。挂载 persona、AGENTS 指令、时间上下文、文件读写 / `apply_patch` / 搜索、PowerShell、skill 加载与调用、后台任务、goal、todo、ask-user、web、present、子代理控制（`tool-subagent-control`，用于查询、等待、给任务子代理发消息）与 compaction；用于查术语、审校、装配、逆向等需要人机协作的环节。不挂内置 `subagent` / `workflow`，委派只走 task-delegate。
- **`localmt-batch`（显示名「本地汉化·子代理」）**：`localmt` 派出的子代理用（task-delegate 的 `childPresets` 会把 `localmt` 的子代理切到它）。只保留 `apply_patch` / `edit` / `grep` / `pwsh` / `read` / `write` 六个工具；用预设内的 `preset-tool-filter` 以 `allow` 默认拒绝隐藏其它 Host 工具，并用 `allowPrompt` 隐藏无关的 Host 提示段；不挂 skill、web、goal、todo，也不挂内置 subagent/workflow。

注意：`localmt-batch` 的 `tool-allowlist` 是**预设内**过滤，`preset-tool-filter` 在 agent 作用域按 `allow` 列表保留这 6 个工具（包含预设自己挂的 scoped 工具）。以后新增这个预设自己的工具时，要同步补进 `allow`；`allowPrompt` 的 Host 提示标签白名单也在同一行配置。

preset 本身不实现工具：工具来自 DSH 内置包和 Host 级插件（`basalt-service`、`dsh-plugin-task-delegate`）。它也不绑定模型——主会话模型由 DSH 会话设置决定，子代理模型由 `subagent_task` / `task_workflow` 的 `provider` + `model` 决定。安装后在会话里选择「本地汉化」；`localmt-batch` 由 task-delegate 自动选择，通常不用手选。

## 安装

1. 先按 [README](../README.md) 的「安装」把 `skills/*` 复制到 DSH skills 目录。
2. 编辑 [`plugins/basalt-service/cordis.patch.yml`](../plugins/basalt-service/cordis.patch.yml)，把 `<BASALT_ROOT>` 及引擎 / 模型 pack / Python / API key / home / logs 的路径换成你机器上的实际路径（参考 [`plugins/basalt-service/README.md`](../plugins/basalt-service/README.md)）。仓库自带的这一行给出的是一组参考运行值（512K、1 槽、NVFP4 KV）；实际可用范围以 Basalt 版本和显存为准。
3. 在 DSH 里安装四个核心 bundle（插件在前，preset 最后）：

```powershell
plugin_manager install_bundle target="<本仓库目录>\plugins\basalt-service"
plugin_manager install_bundle target="<本仓库目录>\plugins\preset-tool-filter"
plugin_manager install_bundle target="<本仓库目录>\plugins\dsh-plugin-task-delegate"
plugin_manager install_bundle target="<本仓库目录>\presets\localmt"
```

也可以在 **Plugins → Add plugin** 里逐个填这些目录的绝对路径。安装 bundle 会在 Host 进程执行插件代码，需要 Full access 或批准；新装的 bundle 要新开会话才会进入 preset 列表。

4. 可选：需要 REA 逆向工具集时，按 [`presets/rea/README.md`](../presets/rea/README.md) 填好 `cordis.patch.yml` 里的路径，再安装这个预设：

   ```powershell
   plugin_manager install_bundle target="<本仓库目录>\presets\rea"
   ```

## 本地模型服务

### Basalt：Qwen4 子代理（8088）

`plugins/basalt-service` 只负责启停本地 Basalt OpenAI 兼容服务，不自动启动它。先调 `basalt_status`（不要直接 restart），需要时 `basalt_start`、`basalt_logs` 排错、`basalt_stop` 收工。替换共享服务会打断其它会话，除非用户要求，不要传 `restart: true`。模型、上下文、槽位、KV 和思考预算以 `basalt_status` 的实时返回为准。

DSH 侧需要有一个名为 `basalt-local` 的 provider 路由，默认指向 `http://127.0.0.1:8088/v1`，模型 id 为 `Qwen4-35B-A3B`。在 DSH 的 Models 设置页面添加一个 OpenAI 兼容 provider（`api: openai-completions`），或在 profile 的 `llm-pi-ai` 的 `providers` 字典里追加下面这一段（**不要整体替换已有的 `providers`**）：

```yaml
basalt-local:
  displayName: Basalt local (8088)
  api: openai-completions
  baseURL: http://127.0.0.1:8088/v1
  apiKeyEnv: BASALT_LOCAL_API_KEY
  models:
    - id: Qwen4-35B-A3B
      name: Qwen4-35B-A3B NVFP4
      contextWindow: 524288
      maxTokens: 32768
      input: [text]
```

`apiKeyEnv` 是凭据引用，不是明文。把 `apiKeyFile` 指向的 key 填进 DSH 的 `BASALT_LOCAL_API_KEY` 凭据即可。DSH 也支持在子代理调用时从 `list_subagent_models` 返回的已注册路由中选模型；如果页面里还没有这个 provider，先在 Models 页面添加。

### Index-Translate：翻译模型（独立 llama-server，默认 8906）

翻译优先用 Index-Translate-Omni 35B-A3B；它**不是** DSH 子代理路由，而是一个独立的 llama-server，由 `skills/story-translation-pipeline/scripts/start-server.ps1 -Model <模型路径>` 启动、`translate.py` 调用。模型参数、批大小、提示词格式、术语注入和排错见 [`skills/model-routing/references/index-mt-pipeline.md`](../skills/model-routing/references/index-mt-pipeline.md)。

旧的 `llama-service` / `llama_start` 部署路径已退役：[`skills/localization-director/models.json`](../skills/localization-director/models.json) 只是旧 llama.cpp 项目的兼容存档，不再是当前模型配置。当前服务状态看 `basalt_status`，当前 DSH 路由看 `list_subagent_models`。

### 不建议经 Unsloth 代理网关

Index 的 llama-server 和 Basalt 都应当由本地工具直连。不要改成 Unsloth Studio 的代理网关：代理会在请求里多塞约 1,000 token 的用不到的工具定义，网关本身也有性能问题。相关实测记录见 [`skills/localization-director/case/proxy-bench.md`](../skills/localization-director/case/proxy-bench.md)。

## 验证

1. 新开一个 DSH 会话，选择 preset **本地汉化**（id `localmt`）；确认能看到 `basalt_status`、`subagent_task`、`task_workflow`、`list_subagent_models` 等工具，以及通过 `tool-subagent-control` 提供的子代理查询/消息工具。
2. 配好 Basalt 路径和模型 pack 后调 `basalt_status` / `basalt_start`；确认 provider 路由 `basalt-local` / `Qwen4-35B-A3B` 出现在 `list_subagent_models` 里。
3. 在会话里派一个 `localmt` 子代理，确认它用的是 `localmt-batch` preset，工具只有 `apply_patch` / `edit` / `grep` / `pwsh` / `read` / `write`，没有 Host 级工具。
4. 两个带离线 smoke test 的插件（不需要 DSH 运行）：

   ```powershell
   node plugins\dsh-plugin-task-delegate\test\smoke.mjs
   node plugins\preset-tool-filter\test\smoke.mjs
   ```
