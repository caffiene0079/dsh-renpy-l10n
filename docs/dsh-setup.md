# DSH 集成与安装

本仓库除了 `skills/` 里的 4 个 skill，还带了一组 DSH bundle，让这条汉化流水线能在 DSH 里跑起来。

## 组成

| 路径 | 类型 | 作用 |
|---|---|---|
| `presets/localmt/` | Agent preset | `localmt`（交互式）与 `localmt-batch`（`localmt` 委派出去的子代理，只给 7 个文件 / shell 工具） |
| `plugins/dsh-plugin-task-delegate/` | Host 插件 | `subagent_task` / `wait_task` / `task_workflow`；`cordis.patch.yml` 里 `childPresets: localmt → localmt-batch`，并拒绝内置 `subagent` / `subagent_fork` |
| `plugins/llama-service/` | Host 插件 | `llama_start` / `llama_status` / `llama_stop` / `llama_logs` / `llama_list`；直接管理本地 `llama-server` |
| `plugins/preset-tool-filter/` | 预设内工具掩码 | 用 deny 列表隐藏 Host 工具，`localmt-batch` 只保留 `read` / `write` / `edit` / `apply_patch` / `glob` / `grep` / `pwsh` |

`localmt` 预设故意不挂内置 `subagent` / `workflow`，子代理一律从 task-delegate 走；skill 文档里说的“派子代理”就是 `subagent_task`。`proofreading-pipeline` 调用子代理时使用 `provider = unsloth-local, model = unsloth/Qwen4-35B-A3B-GGUF`，所以 profile 里要注册这个 provider。

## presets/localmt 做什么

`presets/localmt/` 只有一个 bundle，但里面声明了两个 DSH Agent preset（都在 `presets/localmt/cordis.patch.yml`）：

- **`localmt`（显示名「本地汉化」）**：交互式主会话用。挂载 persona、AGENTS 指令、时间上下文、文件读写 / `apply_patch` / 搜索、PowerShell、skill 加载与调用、后台任务、goal、todo、ask-user、web、present 与 compaction；用于查术语、审校、装配、逆向等需要人机协作的环节。不挂内置 `subagent` / `workflow`，委派只走 task-delegate。
- **`localmt-batch`（显示名「本地汉化·子代理」）**：`localmt` 派出的子代理用（task-delegate 的 `childPresets` 会把 `localmt` 的子代理切到它）。只保留 `read` / `write` / `edit` / `apply_patch` / `glob` / `grep` / `pwsh`，并用预设内的 `preset-tool-filter` deny 列表隐藏 `llama_*`、task-delegate、web、jobs 等 Host 级工具；不挂 skill、web、goal、todo，也不挂内置 subagent/workflow。

预设内要用 `deny` 隐藏 Host 工具，不要改成 `allow` 去列预设自己的 scoped 工具：预设内 `ctx.tools.getAll()` 只看得见继承来的 Host 工具，`allow` 会和空集取交集，把子代理的工具全部隐藏。后续新增 Host 工具时，把它补进 `presets/localmt/cordis.patch.yml` 的 deny 列表。

preset 本身不实现工具：工具来自 DSH 内置包和 Host 级插件（`llama-service`、`dsh-plugin-task-delegate`）。它也不绑定模型——主会话模型由 DSH 会话设置决定，子代理模型由 `subagent_task` / `task_workflow` 的 `provider` + `model` 决定。安装后在会话里选择「本地汉化」；`localmt-batch` 由 task-delegate 自动选择，通常不用手选。

## 安装

先按 [README](../README.md) 的「安装」把 `skills/*` 复制到 DSH skills 目录，再在 DSH 里安装四个 bundle（插件在前，preset 最后）：

```powershell
plugin_manager install_bundle target="<本仓库目录>\plugins\llama-service"
plugin_manager install_bundle target="<本仓库目录>\plugins\preset-tool-filter"
plugin_manager install_bundle target="<本仓库目录>\plugins\dsh-plugin-task-delegate"
plugin_manager install_bundle target="<本仓库目录>\presets\localmt"
```

也可以在 **Plugins → Add plugin** 里逐个填这些目录的绝对路径。安装 bundle 会在 Host 进程执行插件代码，需要 Full access 或批准；新装的 bundle 要新开会话才会进入 preset 列表。

## llama.cpp、模型与 drafter

`llama-service` 直接运行 `llama-server`，需要准备：

1. **llama.cpp**：默认找 `<本仓库目录>\llama-cpp\bin\llama-server.exe`；也可以改 `plugins/llama-service/cordis.patch.yml` 的 `llamaPath`（建议在安装前改）。`llama-cpp/` 不入库。
2. **模型**：默认 `unsloth/Qwen4-35B-A3B-GGUF` + `UD-IQ3_XXS`，192K 上下文、2 槽。模型要放在本地 Hugging Face 缓存里（根目录默认 `$HF_HOME/hub` 或 `~/.cache/huggingface/hub`，可用环境变量 `LLAMA_GGUF_ROOTS` 覆盖，多个根用 `;` 分隔），或调用时直接传 `.gguf` 路径。
3. **Qwen4 DFlash2 drafter**：设置环境变量 `QWEN4_DFLASH_DRAFTER=<path-to-dflash-Qwen4-35B-A3B-Q4_K_M.gguf>`（修改环境变量后重启 DSH），或在安装前编辑 `plugins/llama-service/cordis.patch.yml`，在 `llama-service` 的 `config` 下加：

   ```yaml
   speculationByModel:
     unsloth/Qwen4-35B-A3B-GGUF:
       mode: dflash2
       draftModel: <path-to-dflash-Qwen4-35B-A3B-Q4_K_M.gguf>
   ```

   不配置的话，Qwen4 调 `llama_start` 会报缺 `draftModel`。
4. **skill 的模型路径**：把 [`skills/localization-director/models.json`](../skills/localization-director/models.json) 里的 `<MODELS_DIR>` 换成本机目录；翻译角色指向 Index-Translate，切点 / 审校 / 术语指向 Qwen4 和同一个 drafter。
5. **Index-Translate 模型文件**：Index-Translate-Omni 35B Q4_K_M（下载链接见 README）。
6. **profile provider**：见下一节。

`llama-service` 目前是 Windows only：进程发现依赖 `netstat`、`tasklist`、`taskkill`。

## 在 DSH profile 里注册 `unsloth-local`

`unsloth-local` 是 profile 里的历史 provider 名，实际是直连 `http://127.0.0.1:8899/v1` 的 `llama-server`。在 DSH 的 Models 设置页面添加一个 OpenAI 兼容 provider（`api: openai-completions`），或把下面这条 provider 路由插入 profile 的 `cordis.patch.yml`：

```yaml
- insert:
    - id: llm-pi-ai-local
      name: '@deepseek-ai/dsh-llm-pi-ai/provider'
      config:
        provider: unsloth-local
        displayName: llama.cpp local (8899)
        api: openai-completions
        baseURL: http://127.0.0.1:8899/v1
        apiKeyEnv: UNSLOTH_LOCAL_API_KEY
        models:
          - id: unsloth/Qwen4-35B-A3B-GGUF
            name: Qwen4-35B-A3B UD-IQ3_XXS (2 槽 × 96K)
            contextWindow: 98304
            maxTokens: 16384
            input: [ text ]
```

- 如果 profile 里已经有 `llm-pi-ai` 行带着 `providers` 字典，不要另起一行只写 `providers`——那会替换整张字典；优先用 Models 页面添加，或按上面的 `@deepseek-ai/dsh-llm-pi-ai/provider` 方式追加一条路由。
- `apiKeyEnv` 是凭据引用，不是明文。第一次调用 `llama_start` 后，从 `llama_status` 或 `<DSH_HOME>/logs/llama-service/llama-api-key.txt` 拿到本地 key，在 DSH 里把它填给 `UNSLOTH_LOCAL_API_KEY` 这个凭据引用。
- `contextWindow` 写 98304（= 192K / 2 槽），因为 llama-server 会把上下文按 `parallel` 槽位均分；写 196608 会让压缩点算错。

### 不建议经 Unsloth 代理网关

`llama-service` 直接执行 `llama-server`，provider 也直接连它。不要改成 Unsloth Studio 的代理网关：代理会在请求里多塞约 1,000 token 的完全用不到的工具定义，而且网关本身也有性能问题。实测差异见 [`skills/localization-director/case/proxy-bench.md`](../skills/localization-director/case/proxy-bench.md)：直连 prompt tokens 896、单场 1.0–1.7s；走代理约 1,900 tokens（多约 1,000）、单场 74.8s，4 路并发 212 行从约 5s 变 200s，输出还会被工具调用打断。本仓库只带直连用的 `llama-service`，不带 `unsloth-service`。

## 验证

1. 新开一个 DSH 会话，选择 preset **本地汉化**（id `localmt`）；确认能看到 `llama_status`、`llama_list`、`subagent_task`、`task_workflow` 等工具。
2. 配好 llama.cpp 与模型 / drafter 后调 `llama_status` / `llama_start`。`llama_start` 会按内置推荐值校验 Qwen4 参数；需要偏离时传 `overrideReason`。
3. 在会话里派一个 `localmt` 子代理，确认它用的是 `localmt-batch` preset，工具只有 `read` / `write` / `edit` / `apply_patch` / `glob` / `grep` / `pwsh`。
4. 三个插件都带离线 smoke test（不需要 DSH 运行）：

   ```powershell
   node plugins\dsh-plugin-task-delegate\test\smoke.mjs
   node plugins\llama-service\test\list-smoke.mjs
   node plugins\preset-tool-filter\test\smoke.mjs
   ```
