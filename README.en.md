[简体中文](README.md) | English

# DSH Game Localization Skill Suite

A multi-engine game localization skill suite for **DeepSeek Harness (DSH)**: one unified workflow covers Ren'Py and RPG Maker MV/MZ, and other engines can plug in through the text contract. It chains full text inventory and context → scene graph / UI context → text preparation → glossary → first-pass translation → review → revision and re-review → optional additional polish → final review → backfill → runtime verification into a gated pipeline. The repository also includes the Agent presets and Host plugins that run this pipeline inside DSH.

> This repository contains no adult content. Translation uses the default (SFW) prompt throughout; adult content is handled only in the optional proofreading/polish stage. Only the flow and the structure of the polish prompt are kept ([adult-content.md](skills/localization-director/references/adult-content.md)); concrete prompts, word lists, and examples are not included. For more specific translation or polish suggestions, consult a search-capable AI such as Google AI Mode yourself.

## Background

The quality of Ren'Py game translations available online varies wildly — mostly machine-translated releases, not carefully hand-edited ones. Many machine translations read stiffly and struggle to keep names, tone, and cross-references consistent. So why not build a pipeline that reliably produces high-quality localization?

This workflow has been used on several games the author actually downloaded, which largely confirms its effectiveness. At every stage you can have an AI generate a three-column comparison HTML (original / first-pass translation / final output) to inspect results quickly. The scripts are [`mk_compare_html.py`](skills/story-translation-pipeline/scripts/mk_compare_html.py) and [`mk_diff_html.py`](skills/story-translation-pipeline/scripts/mk_diff_html.py) in `story-translation-pipeline`.

The workflow now also covers RPG Maker MV/MZ with the same standards: engines only change text extraction, context, and backfill adapters.

## Included skills

| Skill | Responsibility |
|---|---|
| [`localization-director`](skills/localization-director/SKILL.md) | Multi-engine flow entry and gates: U0–U11, text tracks, adapter contracts, verification and conflict resolution |
| [`model-routing`](skills/model-routing/SKILL.md) | Model selection, live DSH provider/model discovery, local services, delegation, concurrency and budgets |
| [`story-text-prep`](skills/story-text-prep/SKILL.md) | Unified text contract: full inventory, coverage, numeric IDs / line_map, scene_graph/v1, UI context |
| [`renpy-reverse-localization`](skills/renpy-reverse-localization/SKILL.md) | Ren'Py adapter: decompilation, AST, scene/condition graph, backfill, fonts, `lint`/runtime verification |
| [`rpgmaker-localization`](skills/rpgmaker-localization/SKILL.md) | RPG Maker MV/MZ adapter: Bxxx batch contract, safe backfill, static/runtime verification |
| [`rpgmaker-mv-event-graph`](skills/rpgmaker-mv-event-graph/SKILL.md) | RPG Maker MV project recovery, decryption, event graph, conditions/branches/common events |
| [`rpgmaker-mz-event-graph`](skills/rpgmaker-mz-event-graph/SKILL.md) | RPG Maker MZ project recovery, event graph, message state and text-source audit |
| [`story-translation-pipeline`](skills/story-translation-pipeline/SKILL.md) | Glossary, masking, batched first-pass translation, terminology review, revision, comparison HTML |
| [`proofreading-pipeline`](skills/proofreading-pipeline/SKILL.md) | Per-scene semantic/project-voice review, issue tables and fixlists, post-revision review, format/terminology rescan |
| [`ui-localization`](skills/ui-localization/SKILL.md) | UI track: screen/widget/action/state context, UI review, screen-level backfill verification |

## Scope

The main flow in `localization-director` is engine-agnostic. Two engine adapters ship in this repository: Ren'Py (`renpy-reverse-localization`) and RPG Maker MV/MZ (`rpgmaker-mv-event-graph` / `rpgmaker-mz-event-graph` + `rpgmaker-localization`). Adapters only decide how to extract text, collect context, backfill, and verify a running game; translation, review, and UI standards are shared core skills.

Other engines (or custom tools) can reuse the translation, review, and backfill pipeline by providing text and context through the `story-text-prep` text-unit / scene_graph contract. Reverse-engineering tools such as [REA](https://github.com/morluto/rea) can help with text acquisition. Contributions of adapters or skills for other engines are welcome.

## Requirements

- DSH, plus the presets and plugins bundled with this repository (see "DSH integration" and [docs/dsh-setup.md](docs/dsh-setup.md))
- Python 3.10+ (the scripts use only the standard library)
- Node.js (for validating RPG Maker event-embedded JS / plugin JS)
- Ren'Py SDK, or the console Python bundled with the game, for the Ren'Py adapter
- llama.cpp for the Index translation model and Basalt for the local Qwen4 subagent service (see below)
- Reference environment: RTX 5090 D v2 24GB + 31GB RAM; on other hardware, adjust service context and slots
- Some scripts are PowerShell (`start-server.ps1`, `install_zh.ps1`) and target Windows

## Installation

Copy the ten directories under `skills/` into your DSH skills directory (the project's `.dsh/skills/` or your DSH profile's skills directory):

```powershell
Copy-Item -Recurse skills\* <DSH skills directory>\
```

After installation, use `localization-director` in a DSH session (it routes to the appropriate engine adapter). Install the four core DSH-side bundles (`plugins/*`, `presets/localmt`) as described in [docs/dsh-setup.md](docs/dsh-setup.md) (the setup guide is currently in Chinese); optionally install `presets/rea` for the REA reverse-engineering toolset.

## DSH integration

| Path | Purpose |
|---|---|
| `presets/localmt/` | Agent presets: `localmt` (interactive) and `localmt-batch` (subagents delegated by `localmt`, limited to 6 file/shell tools) |
| `presets/rea/` | Optional Agent preset "REA 逆向" (id `rea`): loads REA MCP and REA skills; fill in REA / Node / Ghidra / JDK paths per [presets/rea/README.md](presets/rea/README.md) before installing |
| `plugins/dsh-plugin-task-delegate/` | Host plugin: `subagent_task` / `wait_task` / `task_workflow` / `list_subagent_models`; `childPresets: localmt → localmt-batch` |
| `plugins/basalt-service/` | Host plugin: `basalt_status` / `basalt_start` / `basalt_stop` / `basalt_logs`; manages the local Basalt service for Qwen4 subagents (default port 8088) |
| `plugins/preset-tool-filter/` | Preset-scoped tool and prompt filter: `localmt-batch` uses an `allow` default-deny list to keep 6 tools, and `allowPrompt` to hide unrelated Host prompt tags |

`presets/localmt` is a DSH bundle that declares two Agent presets (config in `presets/localmt/cordis.patch.yml`):

- **`localmt` ("本地汉化")**: for interactive main sessions. Provides skill loading and invocation, file read/write, `apply_patch`, search, PowerShell, web search, background jobs, goal, todo, ask-user, subagent control, and similar tools. It suits human-in-the-loop work such as checking terminology, reviewing, assembling builds, and reverse engineering. It does not mount the built-in `subagent` / `workflow`; delegation goes only through task-delegate's `subagent_task` / `task_workflow`; use `list_subagent_models` for live routes and `basalt_status` for the local service.
- **`localmt-batch` ("本地汉化·子代理")**: the trimmed preset used automatically when `localmt` delegates work. It keeps only 6 tools: `apply_patch` / `edit` / `grep` / `pwsh` / `read` / `write`. The preset-scoped `preset-tool-filter` uses an `allow` default-deny list to hide other Host tools and `allowPrompt` to hide unrelated Host prompt tags; this preset also omits skill, web, goal, and todo tools.

The presets do not implement tools and do not bind a model; they only select which preset-scoped plugins a session gets, which prompt sections it carries, and its compaction settings. Tools come from DSH's built-in packages and Host plugins (`basalt-service`, `dsh-plugin-task-delegate`); the model is determined by session settings and by the `provider` / `model` arguments used for subagents. After installation, select the **本地汉化** preset (id `localmt`) in a session; task-delegate's `childPresets` selects `localmt-batch` automatically, so you normally do not pick it by hand.

Installation order, Basalt paths, and provider setup are covered in [docs/dsh-setup.md](docs/dsh-setup.md) (in Chinese).

**Local model services.** Local Qwen4 subagents use Basalt: `plugins/basalt-service` manages the process, and DSH registers the `basalt-local` provider (default `http://127.0.0.1:8088/v1`, model `Qwen4-35B-A3B`). Index-Translate is a separate llama-server (default port 8906), started by `story-translation-pipeline/scripts/start-server.ps1` and called by `translate.py`. Connect to local ports directly; do not route through Unsloth Studio's proxy gateway, which adds about 1,000 tokens of unnecessary tool definitions and has its own performance issues (see [`case/proxy-bench.md`](skills/localization-director/case/proxy-bench.md)). The old `unsloth-local` / `llama-service` path is retired.

## Models

Model selection, service lifecycle, subagent routes, concurrency, and budgets are centralized in [`model-routing`](skills/model-routing/SKILL.md). **When in doubt, trust the live results of `list_subagent_models` and `basalt_status`** rather than memorized names.

| Purpose | Model / route | Notes |
|---|---|---|
| Translation (preferred) | Index-Translate-Omni 35B-A3B (Q4_K_M) | Separate llama-server, default port 8906; start with `start-server.ps1 -Model <model path>`, called by `translate.py`; [download](https://huggingface.co/IndexTeam/Index-Translate-omni-35B-GGUF) (project: [bilibili/Index-Translate](https://github.com/bilibili/Index-Translate)) |
| Local Qwen4 subagents | DSH route `basalt-local` / `Qwen4-35B-A3B` | Managed by `plugins/basalt-service`, default `http://127.0.0.1:8088/v1`; check `basalt_status`; [Qwen4-35B-A3B](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF) |
| Lead / general chat | DSH session default, e.g. `deepseek-official` / `deepseek-flash` | Use `list_subagent_models` as the source of truth |

[`skills/localization-director/models.json`](skills/localization-director/models.json) is only a compatibility archive for legacy llama.cpp projects, including historical `llama_start` configurations; do not use it as current model configuration. See [docs/dsh-setup.md](docs/dsh-setup.md) for DSH / Basalt installation and provider setup.

## Why Index-Translate

Among the translation models the author could find, deploy locally, and call, **Index-Translate-Omni 35B-A3B performed best**, so it is the default translation model:

- **Hunyuan MT3**: overfits.
- **Google TranslateGemma**: overly serious; not natural enough for colloquial dialogue.
- Combining the two models still did not beat the single-pass output of Index-Translate — and that was measured before the Index-Translate prompt had been optimized.
- The smaller [Index-Nailong-9B](https://huggingface.co/IndexTeam/Index-Nailong-9B) ("Nailong 9B") from the same family produces lower-quality drafts than Omni-35B even in long-context mode. Since this pipeline splits by act and scene, individual scenes contain relatively few lines, so long context is not a decisive advantage. Combined with this repository's proofreading pipeline, the Omni route performs better overall.

These are the author's personal test results. **Only English-to-Chinese has been tested; Russian, Japanese, and other language pairs are completely untested**, and should not be assumed to behave the same. Please verify for your own genre and hardware. To switch the translation model, consult the routing guidance in [`model-routing`](skills/model-routing/SKILL.md) and re-validate it with the adapter contract.

### On uncensored models

Uncensored variants were not adopted: in testing, once the default model was given scene-specific vocabulary and phrasing guidance, it was already sufficient. Uncensored variants were often less stable across the whole pipeline and tended to degrade non-adult (SFW) content. If you find a particularly good uncensored variant, recommendations are welcome.

## Give the model pages a like

If this workflow helps you, please give the two model pages a like and thank the Index Team and Qwen Team for their excellent work:

- Index Team: [Index-Translate-Omni-35B-GGUF](https://huggingface.co/IndexTeam/Index-Translate-omni-35B-GGUF)
- Qwen Team: [Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B)

Omni 35B is genuinely impressive and deserves more visibility.

## Improvement directions

- **Use a higher-precision model**: switching to the corresponding model with less quantization loss will improve quality, at the cost of more VRAM.
- **Quality improvements mainly come from proofreading and polish**: the translation model's first draft is only the starting point; most of the quality gain comes from the proofreading and polish stages.
- **Add more context during translation**: the current specialized translation model has not been tested with more aggressive instructions. An AI could prepare extra context before translation — a plot summary, character relationships, and so on — to help stabilize names, tone, and terminology, at the cost of a longer end-to-end runtime.

## Pipeline at a glance

| Stage | What happens | Owner |
|---|---|---|
| U0–U2 | Set project rules; full inventory, scene trigger graph, UI context; normalize into Story / UI tracks | `localization-director` + engine adapters + `story-text-prep` + `ui-localization` |
| U3–U4 | Glossary; mandatory masking and batched first-pass translation (UI translated in screen/widget context) | `story-translation-pipeline` / `ui-localization` |
| U5–U6 | First review; merge findings by ID into one fixlist, revise, re-review affected items | `proofreading-pipeline` / `ui-localization` |
| U7–U8 | Optional additional polish and independent review (workflow placeholder only in this repo) | See [adult-content.md](skills/localization-director/references/adult-content.md) |
| U9 | Final review on the last version; prior reviews expire when text changes | `proofreading-pipeline` / `ui-localization` |
| U10–U11 | Safe backfill, static/runtime verification, delivery report | Engine adapters + `localization-director` |

A few principles:

- Engines only change the boundary — text extraction, context, backfill, runtime verification; translation, terminology, review, and UI standards are shared.
- Do not translate without context; every player-visible string enters the unified text_unit / scene_graph / UI context with coverage and purpose evidence.
- Formatting belongs to scripts; meaning and project voice belong to review; any text change expires reviews of affected scenes.
- Use stable IDs for model input (numeric IDs for Ren'Py; the engine's line_map/global-ID contract elsewhere); validate formats, IDs, and placeholders before backfill.
- Mask all text before it reaches the translation model; every script forces UTF-8 output; connect directly to local model services, not through a proxy.

## Adult content

This repository does not include adult-content style guidance, word lists, examples, or full prompts. Translation uses the default (SFW) prompt throughout; adult scenes do not get a separate translation prompt. Adult content is handled only in the optional proofreading/polish stage. U7 / U8 of `localization-director` are workflow placeholders; [adult-content.md](skills/localization-director/references/adult-content.md) documents that stage's workflow and the structure of the polish prompt. For more guidance, consult a search-capable AI such as Google AI Mode yourself.

## Case studies

Each skill's `case/` directory contains sanitized lessons from real projects (project names, character names, machine paths, and adult content removed), keeping the numbers, symptoms, and fixes.

## Repository layout

```
skills/              DSH skills
presets/localmt/     Agent presets (localmt + localmt-batch)
presets/rea/         Optional Agent preset (REA reverse engineering)
plugins/             Host plugins (task-delegate / basalt-service / preset-tool-filter)
docs/                DSH integration and setup guide (Chinese)
```

- Third-party tools are not vendored: `unrpyc` is fetched from upstream at runtime as described in `renpy-reverse-localization`.
- Models, the llama.cpp / Basalt runtimes, game assets, translations, and project artifacts are not committed.

## Usage notes

- Use only game copies you legally own or are authorized to localize; follow the game's EULA and local laws.
- This repository does not distribute game text, assets, fonts, or full translations; all examples are sanitized.
- Models and third-party tools are used under their respective licenses.

## License

MIT. See [LICENSE](LICENSE).
