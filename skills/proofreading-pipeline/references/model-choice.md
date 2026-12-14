# 用哪个模型、怎么直连

> 当前默认 Qwen4 服务参数见 `localization-director/models.json`：`UD-IQ3_XXS` + `DFlash2`（Q4_K_M drafter，n=7），196608 / q8_0 KV，所有 Qwen4 环节统一开思考、预算 1024。

**Qwen4-35B 开思考（统一 1024 token 预算）**，**直连 llama-server 端口**，不经过任何代理。

## 为什么必须直连

代理（unsloth / Studio 那类网关）会多塞进约 1,000 token 的无关工具 schema，甚至自己发起 `web_search`（实测：`localization-director/case/proxy-bench.md`）。

## 怎么拿到端口和 key

端口与 key 都在 `llama-server` 进程的命令行里：

```powershell
Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'" |
  Select-Object -First 1 -ExpandProperty CommandLine
# 找 --port 8899 与 --api-key sk-llama-xxx（或 --api-key-file 指向的文件）
```

`scripts/llm_call.py` 已经把这段封装好：

```powershell
python scripts/llm_call.py --probe                       # 打印端口与是否有 key
python scripts/llm_call.py --prompt-file assets/prompts/proofread.md --input scene.md
```

## 参数

| 项 | 值 | 说明 |
|---|---|---|
| temperature | **0.0** | 审校不要随机 |
| enable_thinking | **true** | 所有 Qwen4 环节统一开关与预算，不再按任务切换 |
| max_tokens | 3072 | 1024 思考 + 回答余量；实际输出远小于此 |

## 换别的模型

任何 OpenAI 兼容端点都行（Index、本地其它 GGUF）。**只要不是参与翻译的那个模型**——自己评自己看不出主客颠倒。
