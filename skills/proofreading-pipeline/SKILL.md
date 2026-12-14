---
name: proofreading-pipeline
description: "剧情文档翻译的校对流水线：先做确定性的格式校验（标签、空行、英文残留、缺行），再用另一个模型逐场做语义审校（五类意思错误 + 幕级一致性），输出逐场问题表，按 fixlist 改稿并用脚本复扫术语与 id。用户提到校对机翻、审校译文、查漏译/错译、译文格式校验、跨场称呼或术语不一致、改稿、回填前检查时使用。"
---

# 校对

机翻之后、回填之前，把**一场戏**交给另一个模型读一遍，只报「意思层面」的错误。

**分工**：格式归脚本，意思归模型。**译文风格不参与评审**——语序怎么排、梗怎么换、语气词用不用，都是译者的判断。

> 整个流程怎么串、现在该做哪一步，见 `localization-director`。

## 两步

**第一步：格式校验（脚本，确定性）**

```powershell
python scripts/check_zh.py --file scene.md
```

**第二步：语义审校——派子代理，不是逐场直连发请求**

```text
subagent_task(
  provider = unsloth-local, model = unsloth/Qwen4-35B-A3B-GGUF,
  提示词   = assets/prompts/subagent.md（填幕目录与幕名）
)
```

一幕派一个子代理：整幕在同一份上下文里，跨场的称呼/口癖/术语/时间线才判得出来。
子代理内部逐场推进——读一场、写一场的 `proof/<场景>.tsv`、在 `index.tsv` 打勾，然后下一场。

| 用什么 | 什么时候 |
|---|---|
| **子代理**（`subagent.md`） | 整幕 / 整本批量审校，默认就用这个 |
| `llm_call.py`（单场直连） | 调试提示词、抽查一两场 |

格式不过的先修，修完再看语义。

## 格式校验查什么

| 查 | 判据 |
|---|---|
| 标签缺失 | `{size=30}`、`[player_name]`、`*动作*` 在译文里没了 |
| 空行 | 译文为空 |
| 英文残留 | 译文出现原文没有的英文单词（没译完） |
| 缺行 | `--expect N` 与实际行数不符 |

**不查**：语气、语序、用词、方言词。这些是译者的选择。

## 粒度：一个场景一个文件，看完打勾

**不要整幕拼成一个大文件**——太大，筛选困难，也定位不到具体行。一场一个 md，**逐场推进、一屏只放一场**，看完一个在表里打勾：

```powershell
# 建索引表
python scripts/mk_index.py --scenes act_NNN --out act_NNN/act_NNN.index.tsv

# 每做完一个场景，把该行 done 列改成 DONE
# 收工前核对
python scripts/mk_index.py --check --scenes act_NNN --out act_NNN/act_NNN.index.tsv
```

| 列 | 含义 |
|---|---|
| seq / scene / lines | 序号、文件名、行数 |
| **done** | 空 = 未做；`DONE` = 已做完 |
| note | 备注 |

## 大场景：分段读 + 记事板

一场超过 80 行就分段读，一次 60–80 行。同时开一块记事板 `proof/notes_scene_xxx.md`，随手记三行：

```
已读：[id] 起 – [id] 止
已确认问题：<id> 类型；<id> 类型
待判断：[id] 起 – [id] 止
```

上下文被压缩、或者换个 agent 接着做时，先读记事板再续，不要从头重读。记事板是过程文件，交付时删掉。

## 跨场景一致性：靠「幕级清单」，不靠大文件

一场一场看，就看不见「前场叫小姐、后场叫宝贝」。解法不是把整幕塞进一次请求，而是给每一场附一份**幕级一致性清单**：

格式与示例见 `case/consistency-examples.md`：人物与称谓、口癖与语域、术语、时间线。

清单由管线生成（`names.csv` + 全局 `terms.tsv` 注入；时间线、口癖人工补），审校只读、不改表。**发现与清单不符就必须报，并写明应统一成哪个。**

## 语义审校查什么

只有五类：

1. **意思对不上** —— 主客颠倒、时态搞反、否定错位、把 A 说成 B
2. **漏译或加戏** —— 原文信息丢了，或原文没有的内容被补进来
3. **中文读不通** —— 病句、指代不清
4. **上下文不一致**（对照幕级清单）—— 同一人前后称呼变了、口癖与语域漂移、称谓与人物关系矛盾、地点或时间线对不上、同一术语两种译法
5. **英文没译完** —— 俚语、生造词、拟声梗留在译文里（`ungga-bunga`、`rizz`）；`IT`、`US`、`OK` 这类人人认识的缩写不算问题

**明确不报**：语序调整、句式合并拆分、同义替换、俚语梗的本地化改写、语气加词减词。

## 为什么必须换模型

Index 自己评自己等于没评——它看不见主客颠倒、习语译歪这类错（实例见 `case/why-different-model.md`）。
只有没参与翻译的读者才看得出来。用 Qwen4（或任何非 Index 模型）；所有 Qwen4 环节统一开思考、1024 token 预算。

## 输入 / 输出

输入一行一条：

```
[12345] Alice｜EN: Hurry, [player_name].｜ZH: 快点，[player_name]。
```

审校输出 TAB 分隔，一条一行，没问题的行不输出：

```
12345	意思对不上	主客颠倒：原文是「我明天打给你」，译文变成「你明天打给我」
```

整场没问题就输出 `ALL OK`。

## 收尾两查（机械，不花模型）

```powershell
python <story>/scripts/check_terms.py --terms terms.tsv --zh zh_final   # 按术语表复扫
python <director>/scripts/check_ids.py --base <项目> --fix               # 回填前 id 对齐
```

术语表定死之后跑；机械扫出的是「模型会漏」的那部分。

## 文件

| 文件 | 用途 |
|---|---|
| `assets/prompts/proofread.md` | **判据**：五类错误 + 不报清单 + 输出格式（送模型的内容标准） |
| `assets/prompts/subagent.md` | **派活**：唤起审校子代理的调度提示词（读什么、写哪、怎么打勾） |
| `scripts/check_zh.py` | 格式校验 |
| `scripts/llm_call.py` | 直连 llama-server 调模型（仅调试用；正式跑走子代理） |
| `story-translation-pipeline/scripts/check_terms.py` | 机械复扫：按全局术语表查漏改 |
| `localization-director/scripts/check_ids.py` | 回填前 id 对齐（`--fix` 修复） |
| `references/model-choice.md` | 选哪个模型、思考参数（统一开思考 1024） |

## 边界

只给问题、不给修正稿（改不改由人定），不碰标签（那是脚本的活），不评审风格（改写得好是本事）。
