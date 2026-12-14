# llama-service

本地 llama.cpp（`llama-server`）的启停、状态、日志与模型清单工具，供本地模型 agent 和子代理调用。插件最多持有一个服务，不会自动启动；调用 `llama_start` 才会起服务。

**直连，不走 Unsloth 代理网关。** 这个插件直接执行 `llama-server`，profile 里的 `llm-pi-ai` provider 也应直接指向 `http://127.0.0.1:8899/v1`（provider 名 `unsloth-local` 是历史命名，实际是 llama 直连）。不要经 Unsloth Studio 的代理网关：它会在请求里多塞约 1,000 token 的完全用不到的工具定义，网关本身也有性能问题；实测数字见 [localization-director 的 proxy-bench 案例](../../skills/localization-director/case/proxy-bench.md)。

## 工具

| Tool | What it does |
|---|---|
| `llama_status` | 报告 `state`（`stopped` / `starting` / `ready` / `external` / `failed`）、`baseUrl`、模型、量化、上下文、并行槽位、PID、显存、掩码后的 API key、日志路径，以及 llama-server 日志路径。可用 `port` 查看别的端口。先调它，再决定要不要 start。 |
| `llama_start` | 后台启动 `llama-server`，等到 `/v1/models` 可访问才返回；等待超时则返回 `state: "starting"` 并继续运行。端口被别的进程占着、或者已有不同配置的服务在跑时默认拒绝，除非传 `restart: true`。可传 `model`、`variant`、`contextLength`、`port`、`parallel`、`vision`、`extraArgs`、`speculative`、`draftModel`、`draftN`。 |
| `llama_stop` | 结束启动器进程树，以及仍占着服务端口的进程，并确认端口已释放。不是这个 Host 启动的服务也能停。 |
| `llama_logs` | 返回最近的日志尾部（API key 已打码）与 llama-server 日志路径。 |
| `llama_list` | 列出本机可服务的模型及其推荐启动参数（量化、上下文、投机、draft 深度、并行、extraArgs 与实测说明），合并实时 `/v1/models` 目录和文档化配置；`keyword` 可按模型 id、variant 或说明过滤。服务停着也能回答。 |

## 推荐配置（先读这一节）

参考环境（RTX 5090 D v2 24GB + 31GB RAM，llama.cpp 独立运行，**不经 Unsloth 代理**）下，`cordis.patch.yml` 的默认值是：

```
model         unsloth/Qwen4-35B-A3B-GGUF
variant       UD-IQ3_XXS
contextLength 196608          # 192K（2 槽各 96K）
speculative   dflash2  draftN 7
parallel      2
vision        false
extraArgs     -ngl -1 --fit off --load-mode mmap --lazy-mode on --cache-type-k q8_0 --cache-type-v q8_0 --reasoning-budget 1024
```

Qwen4 的 DFlash2 需要一份 drafter GGUF；本插件不附带模型文件。用环境变量 `QWEN4_DFLASH_DRAFTER` 指向它（改环境变量后要重启 DSH），或在安装前编辑本 bundle 的 `cordis.patch.yml` 配置 `speculationByModel`（底部有注释示例）。不配置时，用 Qwen4 调 `llama_start` 会报缺少 `draftModel`；`models.json` 里三个 Qwen4 角色的 `draftModel` 占位符也要换成同一路径。

**改参数前先确认：**

1. **192K 上下文下用 q8_0 KV**：IQ3_XXS 权重约 20GB 级，f16 KV 在 24GB 卡上装不下。
2. **别把上下文拉到 262144**：参考环境里 192K 的余量已经不多，再拉大容易触发换页。
3. **别在没确认的情况下 `restart: true`**：这是唯一会打断其它会话的操作。先 `llama_status`，规范一致就复用。

**推荐值强制校验**：`llama_start` 会拿调用参数和内置 `RECOMMENDATIONS` 表逐项比对，`contextLength` / `speculative` / `draftN` / `parallel` / `vision` / `extraArgs` 与推荐值不同时会直接报错，错误里列出推荐值、差异项与 `overrideReason` 提示；要越过必须显式传 `overrideReason: "<实测依据>"`。`llama_status` 会返回 `recommendation` 与 `matchesRecommendation`，并在文本里打印 `recommend ...` 三行。模型/量化没登记进表时，`llama_start` 会列出该模型已登记的量化档。

## 安装与运行环境

- 用 DSH 插件管理器安装本目录（`plugins/llama-service`）。
- 需要 `llama.cpp` 的 `llama-server`。默认找本仓库的 `llama-cpp/bin/llama-server.exe`（与 `plugins/` 同级）；用 `llamaPath` 改路径。
- 模型要事先放到 Hugging Face 本地缓存，或直接给 `.gguf` 路径。缓存根目录默认 `$HF_HOME/hub`（或 `~/.cache/huggingface/hub`），用环境变量 `LLAMA_GGUF_ROOTS`（分号分隔多个根）覆盖。
- Windows only：进程发现依赖 `netstat`、`tasklist`、`taskkill`。

## Configuration

bundle 的 `cordis.patch.yml` 设默认值；profile patch 层可按行 id `llama-service` 覆盖任意一项：

| Key | Default | Meaning |
|---|---|---|
| `llamaPath` | `<repo>/llama-cpp/bin/llama-server.exe` | `llama-server` 可执行文件位置 |
| `model` | `unsloth/Qwen4-35B-A3B-GGUF` | HF repo id 或本地 GGUF 路径 |
| `variant` | `UD-IQ3_XXS` | GGUF 量化；空字符串选仓库默认 |
| `contextLength` | `196608` | 运行上下文（`0` 用模型默认值） |
| `port` | `8899` | 服务端口；端口被占时 llama.cpp 会换到下一个空闲端口，结果里回报实际端口 |
| `parallel` | `2` | 解码槽位；上下文按槽均分 |
| `speculative` | `auto` | 未登记模型的兜底投机模式；`auto` 交给 llama.cpp 的 GGUF 元数据判断 |
| `speculationByModel` | `{}` | 按模型指定投机策略，值为模式或 `{ mode, draftModel }`；优先级高于内置表 |
| `draftN` | `7` | draft token 上限（Qwen4 DFlash2 用 block size 8 → n=7） |
| `vision` | `false` | `false` 传 `--no-mmproj`，省显存 |
| `extraArgs` | 见上 | 追加到 `llama-server` 命令行；参考值用于 IQ3_XXS @192K |
| `env` | `{}` | 子进程额外环境变量，例如 `HF_HOME` |
| `logDir` | `<DSH_HOME>/logs/llama-service` | 日志、`current.json` 与 endpoint 记录 |
| `readyTimeoutMs` | `120000` | 启动等待上限，超时后返回 `starting` |
| `stopTimeoutMs` | `25000` | 等待端口释放的时间 |
| `exposeApiKey` | `true` | `llama_status` 打印明文 key（仅本机方便调用；要打码就设 false） |

内置投机策略表：

| Model | Mode |
|---|---|
| `unsloth/Qwen4-35B-A3B-GGUF` | `dflash2`，draft-n 7；drafter 由 `QWEN4_DFLASH_DRAFTER` 或 `speculationByModel` 指定 |
| `unsloth/Qwen3.8-27B-GGUF` | `mtp`，draft-n 2 |
| `unsloth/GLM-4.7-Flash-GGUF` | `off` |

## 文件与 endpoint 记录

`<DSH_HOME>/logs/llama-service/` 保存每次启动的日志、`current.json`（当前 spec 与 PID，供后续 Host 进程识别并停止服务），以及运行期间的 `current-endpoint.json`：

```json
{ "baseUrl": "http://127.0.0.1:8899/v1", "apiKey": "sk-llama-...", "model": "unsloth/Qwen4-35B-A3B-GGUF" }
```

endpoint 记录只有所有者可读，停止服务时删除。OpenAI 兼容客户端用 `baseUrl` 和 `apiKey` 作为 Bearer token 即可；`/v1/models`、`/v1/chat/completions`、`/v1/responses` 由 llama-server 提供。

API key 还会保存在同目录的 `llama-api-key.txt`，重启后 key 不变，避免客户端断开。profile 里的 `llm-pi-ai` provider 把 `apiKeyEnv` 指向保存这个 key 的 DSH 凭据/环境变量即可（本仓库示例用 `UNSLOTH_LOCAL_API_KEY`）。

## 行为说明与限制

- 一个 Host 进程一个服务。端口是身份标识：配置变了但服务还没重启时，`llama_status` 报的仍是旧 spec。
- `external` 表示端口有响应，但不是本 Host 进程启动的启动器（比如 DSH 重启之后）。`llama_stop` 仍可停止它；`llama_start` 加 `restart: true` 可替换，能恢复 API key 时会从记录的日志里找回。
- 禁用插件只会移除工具，不会停止已在运行的服务。
- 本插件不下载模型；模型要在本地缓存里，或传本地 `.gguf` 路径。

## 排障

| 症状 | 原因 | 处理 |
|---|---|---|
| `start` 报 `unknown argument` | llama.cpp 改了参数名 | 看 `llama-server --help`，调整 `index.js` 里的 argv |
| `start` 报 `llama-server not found` | 运行时不在默认位置 | 把 llama.cpp 放到 `<repo>/llama-cpp/bin`，或配置 `llamaPath` |
| `start` 报缺少 `draftModel` | Qwen4 选了 dflash2 但没给 drafter | 设 `QWEN4_DFLASH_DRAFTER`，或配置 `speculationByModel`，或调用时传 `draftModel` |
| 重启后马上变成 `external` | 服务由上一个 Host 进程启动 | `llama_stop`，或 `llama_start` 加 `restart: true` |
| 能加载但返回 401 | key 不一致 | 看 `current-endpoint.json` 或调 `llama_logs` |
| `stop` 后端口还在忙 | 有 supervisor 在重启子进程 | 插件会重试一次；看 `llama_logs` 和列出的 PID |

## 测试

```powershell
node test/list-smoke.mjs
```
