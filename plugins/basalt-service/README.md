# Basalt local service

Lifecycle tools for the local Basalt OpenAI-compatible model server used by
local-model agents and subagents. The plugin owns at most one Basalt server and
never starts it on its own: the agent or the user calls a tool.

## Tools

| Tool | What it does |
|---|---|
| `basalt_status` | Reports `state` (`stopped`, `starting`, `ready`, `external`, `failed`), endpoint URL, loaded model, context, slots, KV format, reasoning budget, PID, uptime, GPU memory, API key path/masked value, log path, engine log, and recent `warning` / `end=error` lines. |
| `basalt_start` | Runs `basalt serve` in the background and waits until `/health` reports `loaded: true`. Defaults are the configured engine, pack, 196608 context, 2 slots, int8 KV, 4096-token thinking budget, and port 8088. Accepts `restart` and per-call overrides for context, slots, KV, thinking budget, port, and extra arguments. |
| `basalt_stop` | Ends the launcher tree and any process holding the service port, then confirms the port is released. Works for a server this Host did not start. |
| `basalt_logs` | Returns the trailing plugin log (API keys redacted), the Basalt engine log path when known, and a text tail. |

`basalt_start` is idempotent for an identical configuration and fails with a
description of the current server when a different one is running; pass
`restart: true` to replace it. When model loading outlasts `readyTimeoutMs`,
`start` returns `pending: true` and leaves the server running; poll
`basalt_status`.

## Configuration

The bundle's `cordis.patch.yml` ships with `<BASALT_ROOT>` placeholder paths
for the engine, pack, Python, API key file, home, and logs. Replace those with
the paths on your machine before using the tools. The profile patch layer may
override any of them by row id `basalt-service`.

| Key | Default | Meaning |
|---|---|---|
| `enginePath` | Basalt 0.8.0 `bin\basalt.exe` | Basalt executable |
| `packPath` | `basalt\models\Qwen4-35B-A3B-NVFP4.basalt` | Model pack |
| `pythonPath` | Basalt 0.8.0 `.venv\Scripts\python.exe` | Python interpreter for the server |
| `apiKeyFile` | `basalt\api-key.txt` | Stable API key; the DSH `BASALT_LOCAL_API_KEY` credential should match it |
| `basaltHome` | `basalt\home` | `USERPROFILE` for the child, so its cache stays under the Basalt folder |
| `logDir` | `basalt\logs` | Plugin logs, `current.json`, `current-endpoint.json` |
| `host` | `0.0.0.0` | Bind address passed to Basalt |
| `port` | `8088` | Service port |
| `kv` | `int8` | KV cache precision: `fp16`, `int8`, `nvfp4`, `k8v4`, `k8v5` |
| `contextLength` | `196608` | `--max-context`; every Basalt 0.8.0 slot can reach the whole value |
| `maxRunning` | `2` | `--max-running` decode slots |
| `pleIo` | `direct` | Basalt PLE I/O mode |
| `reasoningBudgetTokens` | `4096` | Default thinking budget; `0` leaves no explicit budget |
| `extraArgs` | empty | Additional Basalt `serve` flags |
| `env` | `{}` | Extra child environment variables |
| `readyTimeoutMs` | `180000` | Startup wait before `start` returns `pending` |
| `stopTimeoutMs` | `30000` | Time allowed for the port to close |
| `exposeApiKey` | `false` | When false, never print the plaintext API key in tool output |

## DSH provider

This plugin manages the process only. The existing `basalt-local` pi-ai
provider still points at `http://127.0.0.1:8088/v1` and uses the
`BASALT_LOCAL_API_KEY` credential. The service reads the same key from
`apiKeyFile`; keep those two values in sync. The plugin does not edit the
provider or the `subagent-model-selection-settings` list.

## Behavior notes and limitations

- Windows only: process discovery uses `netstat`, `tasklist`, and `taskkill`.
- One server per Host process. The port is the identity.
- `external` means the port answers but this Host process does not own the
  launcher (for example, a manually started server or one left by a previous
  Host process). `basalt_stop` can stop it; `basalt_start` with `restart: true`
  replaces it.
- A two-slot 196608-context startup on a 24GB card can still reduce the GPU
  expert cache and make experts swap. `basalt_status` surfaces the engine's
  warning lines; this is a hardware-memory limitation, not a plugin error.
- Disabling the bundle removes the tools but does not stop a running server.
- The plugin does not download or convert model packs.

## Files

`logDir` holds one `basalt-service-<stamp>-<pid>-<seq>.log` per start,
`current.json` (spec, PID, port, timestamps), and `current-endpoint.json`
(base URL, API key file path, masked key) while the plugin owns a start. Both
JSON files are removed on a successful stop.
