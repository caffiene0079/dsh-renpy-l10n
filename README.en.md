[简体中文](README.md) | English

# DSH Game Localization Skill Suite

A set of localization skills for **DeepSeek Harness (DSH)** on Ren'Py games: from a fresh game folder to a playable Chinese release, chaining decompilation → scene extraction → batched translation → terminology → proofreading and revision → patch injection → fonts and language setup → verification into a pipeline with acceptance criteria at every step. The repository also includes the Agent presets and Host plugins that run this pipeline inside DSH.

> This repository contains no adult content. Translation uses the default (SFW) prompt throughout; adult content is handled only in the optional proofreading/polish stage. Only the flow and the structure of the polish prompt are kept ([adult-content.md](skills/localization-director/references/adult-content.md)); concrete prompts, word lists, and examples are not included. For more specific translation or polish suggestions, consult a search-capable AI such as Google AI Mode yourself.

## Background

The quality of Ren'Py game translations available online varies wildly — mostly machine-translated releases, not carefully hand-edited ones. Many machine translations read stiffly and struggle to keep names, tone, and cross-references consistent. So why not build a pipeline that reliably produces high-quality localization?

This workflow has been used on several Ren'Py projects the author actually downloaded, which largely confirms its effectiveness. At every stage you can have an AI generate a three-column comparison HTML (original / first-pass translation / final output) to inspect results quickly. The scripts are [`mk_compare_html.py`](skills/story-translation-pipeline/scripts/mk_compare_html.py) and [`mk_diff_html.py`](skills/story-translation-pipeline/scripts/mk_diff_html.py) in `story-translation-pipeline`.

## Included skills

| Skill | Responsibility |
|---|---|
| [`localization-director`](skills/localization-director/SKILL.md) | Pipeline entry point and orchestration: which skill to use at each step, what to verify, and where to return when stuck |
| [`renpy-reverse-localization`](skills/renpy-reverse-localization/SKILL.md) | Decompilation, engine AST scene export, translation ID generation, patch injection, fonts and default language, `lint`/test verification |
| [`story-translation-pipeline`](skills/story-translation-pipeline/SKILL.md) | Glossary, masking, batched scene translation, terminology review, revision, quality normalization, comparison HTML |
| [`proofreading-pipeline`](skills/proofreading-pipeline/SKILL.md) | Format checks, per-scene semantic review with a different model, issue tables and revision lists, terminology rescan, ID validation |

## Scope

This workflow is not tightly coupled to Ren'Py. The `renpy` in the project name is only because the project started with Ren'Py games; the genuinely Ren'Py-specific parts are `renpy-reverse-localization` (text extraction, patch injection, installation) and the corresponding default path in the `localization-director` entry point.

The translation pipeline in the middle (`story-translation-pipeline` + `proofreading-pipeline`) is engine-agnostic: as long as the text is exported as scene files in the format `[id] speaker｜EN`, any game can plug in. For other engines, use a reverse-engineering tool like [REA](https://github.com/morluto/rea) to extract the text and normalize it into that format, then feed it into the translation, proofreading, and patch-injection stages.

Contributions of skills for other engines are welcome: you only need to cover text extraction, ID alignment, and injecting the result back — the translation pipeline can be reused directly.

## Requirements

- DSH, plus the presets and plugins bundled with this repository (see "DSH integration" and [docs/dsh-setup.md](docs/dsh-setup.md))
- Python 3.10+ (the scripts use only the standard library)
- Ren'Py SDK, or the console Python bundled with the game (for decompilation and AST export)
- llama.cpp and models (see below)
- Reference environment: RTX 5090 D v2 24GB + 31GB RAM; on other hardware, adjust `extraArgs` and context in `models.json`
- Some scripts are PowerShell (`start-server.ps1`, `install_zh.ps1`) and target Windows

## Installation

Copy the four directories under `skills/` into your DSH skills directory (the project's `.dsh/skills/` or your DSH profile's skills directory):

```powershell
Copy-Item -Recurse skills\* <DSH skills directory>\
```

After installation, use `localization-director` in a DSH session. Install the four DSH-side bundles (`plugins/*`, `presets/localmt`) as described in [docs/dsh-setup.md](docs/dsh-setup.md) (the setup guide is currently in Chinese).

## DSH integration

| Path | Purpose |
|---|---|
| `presets/localmt/` | Agent presets: `localmt` (interactive) and `localmt-batch` (subagents delegated by `localmt`, limited to 7 file/shell tools) |
| `plugins/dsh-plugin-task-delegate/` | Host plugin: `subagent_task` / `wait_task` / `task_workflow`; `childPresets: localmt → localmt-batch` |
| `plugins/llama-service/` | Host plugin: `llama_start` / `llama_status` / `llama_stop` / `llama_logs` / `llama_list`; manages the local `llama-server` |
| `plugins/preset-tool-filter/` | Preset-scoped tool mask: hides Host tools with a deny list; `localmt-batch` keeps only `read` / `write` / `edit` / `apply_patch` / `glob` / `grep` / `pwsh` |

`presets/localmt` is a DSH bundle that declares two Agent presets (config in `presets/localmt/cordis.patch.yml`):

- **`localmt` ("本地汉化")**: for interactive main sessions. Provides skill loading and invocation, file read/write, `apply_patch`, search, PowerShell, web search, background jobs, goal, todo, ask-user, and similar tools. It suits human-in-the-loop work such as checking terminology, reviewing, assembling builds, and reverse engineering. It does not mount the built-in `subagent` / `workflow`; delegation goes only through task-delegate's `subagent_task` / `task_workflow`.
- **`localmt-batch` ("本地汉化·子代理")**: the trimmed preset used automatically when `localmt` delegates work. It keeps only 7 tools: `read` / `write` / `edit` / `apply_patch` / `glob` / `grep` / `pwsh`. The preset-scoped `preset-tool-filter` hides Host-level tools such as `llama_*`, task-delegate, web, and jobs with a deny list; this preset also omits skill, goal, and todo tools.

The presets do not implement tools and do not bind a model; they only select which preset-scoped plugins a session gets, which prompt sections it carries, and its compaction settings. Tools come from DSH's built-in packages and Host plugins; the model is determined by session settings and by the `provider` / `model` arguments used for subagents. After installation, select the **本地汉化** preset (id `localmt`) in a session; task-delegate's `childPresets` selects `localmt-batch` automatically, so you normally do not pick it by hand.

Installation order, the llama.cpp path, model and drafter configuration, and profile provider setup are covered in [docs/dsh-setup.md](docs/dsh-setup.md) (in Chinese).

**`unsloth-local` is a direct llama.cpp connection, not an Unsloth gateway.** The provider name `unsloth-local` in the profile is historical; its `baseURL` points directly at `llama-server` at `http://127.0.0.1:8899/v1`. We do not recommend routing through Unsloth Studio's proxy gateway: it adds about 1,000 tokens of completely unnecessary tool definitions to each request, and the gateway itself has performance issues. See the measured comparison in [`case/proxy-bench.md`](skills/localization-director/case/proxy-bench.md). This repository ships only the direct-connection `llama-service`, not `unsloth-service`.

## Models

[`models.json`](skills/localization-director/models.json) is the single source of truth for parameters (four roles: `translate` / `breakpoint` / `review` / `terms`). Before first use, replace `<MODELS_DIR>` and the drafter filename in it with paths on your machine.

| Role | Model | Download |
|---|---|---|
| Translation | Index-Translate-Omni 35B-A3B (Q4_K_M) | [IndexTeam/Index-Translate-omni-35B-GGUF](https://huggingface.co/IndexTeam/Index-Translate-omni-35B-GGUF) (project: [bilibili/Index-Translate](https://github.com/bilibili/Index-Translate)) |
| Breakpoints / review / terms | Qwen4-35B-A3B (UD-IQ3_XXS) + DFlash2 drafter (Q4_K_M, n=7) | [unsloth/Qwen4-35B-A3B-GGUF](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF) |

Without DSH tools, you can start the Index server with `skills/story-translation-pipeline/scripts/start-server.ps1 -Model <model path>`.

For the recommended DSH-side `llama-service` settings and Qwen4 DFlash2 drafter configuration, see [docs/dsh-setup.md](docs/dsh-setup.md).

## Why Index-Translate

Among the translation models the author could find, deploy locally, and call, **Index-Translate-Omni 35B-A3B performed best**, so it is the default translation model:

- **Hunyuan MT3**: overfits.
- **Google TranslateGemma**: overly serious; not natural enough for colloquial dialogue.
- Combining the two models still did not beat the single-pass output of Index-Translate — and that was measured before the Index-Translate prompt had been optimized.
- The smaller [Index-Nailong-9B](https://huggingface.co/IndexTeam/Index-Nailong-9B) ("Nailong 9B") from the same family produces lower-quality drafts than Omni-35B even in long-context mode. Since this pipeline splits by act and scene, individual scenes contain relatively few lines, so long context is not a decisive advantage. Combined with this repository's proofreading pipeline, the Omni route performs better overall.

These are the author's personal test results. **Only English-to-Chinese has been tested; Russian, Japanese, and other language pairs are completely untested**, and should not be assumed to behave the same. Please verify for your own genre and hardware. To switch the translation model, edit the `translate` entry in [`models.json`](skills/localization-director/models.json).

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

| Step | What happens | Owner |
|---|---|---|
| 1–2 | Copy the game; decide between the regular and packed-release track | `localization-director` |
| 3–6 | Reconnaissance, decompilation, AST scene export, scene splitting | `renpy-reverse-localization` |
| 7–9 | Glossary, masking, batch translation, breakpoints for large scenes | `story-translation-pipeline` |
| 9c–9d | Terminology review, per-act workspace | `story-translation-pipeline` / `proofreading-pipeline` |
| 10–11c | Format checks, semantic review, mechanical rescan, revision | `proofreading-pipeline` |
| 12 | Optional adult-content pass in the proofreading/polish stage (workflow placeholder only) | See [adult-content.md](skills/localization-director/references/adult-content.md) |
| 13–16 | Patch rebuild/injection, fonts and default language, `lint`/real run, delivery | `renpy-reverse-localization` / `localization-director` |

A few principles:

- Formatting is the script's job; meaning is the job of another model; style is not reviewed.
- Use numeric IDs in all model inputs; always run `check_ids.py --fix` before injecting translations.
- Translation and proofreading must use different models.
- Mask all text before it reaches the translation model; every script forces UTF-8 output.
- Connect directly to llama-server; do not use a proxy.

## Adult content

This repository does not include adult-content style guidance, word lists, examples, or full prompts. Translation uses the default (SFW) prompt throughout; adult scenes do not get a separate translation prompt. Adult content is handled only in the optional proofreading/polish stage. Step 12 of `localization-director` is a workflow placeholder; [adult-content.md](skills/localization-director/references/adult-content.md) documents that stage's workflow and the structure of the polish prompt. For more guidance, consult a search-capable AI such as Google AI Mode yourself.

## Case studies

Each skill's `case/` directory contains sanitized lessons from real projects (project names, character names, machine paths, and adult content removed), keeping the numbers, symptoms, and fixes.

## Repository layout

```
skills/              DSH skills
presets/localmt/     Agent presets (localmt + localmt-batch)
plugins/             Host plugins (task-delegate / llama-service / preset-tool-filter)
docs/                DSH integration and setup guide (Chinese)
```

- Third-party tools are not vendored: `unrpyc` is fetched from upstream at runtime as described in `renpy-reverse-localization`.
- Models, the llama.cpp runtime, game assets, translations, and project artifacts are not committed.

## Usage notes

- Use only game copies you legally own or are authorized to localize; follow the game's EULA and local laws.
- This repository does not distribute game text, assets, fonts, or full translations; all examples are sanitized.
- Models and third-party tools are used under their respective licenses.

## License

MIT. See [LICENSE](LICENSE).
