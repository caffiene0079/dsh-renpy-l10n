# 整本流程（术语优先，机械为主）

> 本页只写阶段顺序、交接物与为什么这样排。用哪个模型、provider/model、服务启停、并发、思考/输出预算，统一见 [`model-routing`](../../model-routing/SKILL.md)。

```
翻译
  → 机械抽候选（每幕）
  → 逐幕审定（子代理）
  → 合并全局表
  → 冲突确认（子代理 / 领队裁定）
  → 按全局表统一校对（每幕一个子代理）
  → 机械复扫
  → 改稿（子代理）
  → 任何润色/风格/术语再改 → 回到“统一校对”复审
  → 回填
```

> 审校只对审的那一版文本有效。改稿、附加润色、风格改写、术语归一只要动过文本，就必须回“统一校对”复审受影响场次；最终交付的审校必须发生在最后一版文本上。
> 若执行过附加润色：先由独立复核确认全部改动，再回到本页的“统一校对”做最终审校。

## 阶段一：术语（先定规矩，再校对）

**1. 机械抽候选**（脚本，零模型）

```powershell
python scripts/extract_term_candidates.py --en <幕目录>/en `
  --known names.csv --out <幕目录>/candidates.tsv
```

四类规则：句中大写词序列、引号词、场所/机构后缀、全大写缩写。已过滤行首词与呼喝词。
产出 10 条左右/幕就够了——**机械负责高召回，模型只负责判断**。

**2. 逐幕审定**（子代理）

提示词 `assets/prompts/terms-verify.md`，输入 `candidates.tsv` + 现有译文片段，
输出 `terms.tsv`（en / zh / kind / count / note）。

**3. 合并全局表**（脚本）

```powershell
python scripts/merge_terms.py --work proof_work --out terms.tsv
```

同词多译会进 `terms_conflicts.tsv`。

`merge_terms.py` 假设 `--work` 下每幕一个子目录、各有 `terms.tsv`。若游戏没有幕分组，可把全部候选当作一个幕使用同一脚本，或人工维护一份全局 `terms.tsv`（仍须保留冲突/裁定记录）。

**4. 冲突确认**（子代理 / 领队）

只处理 `terms_conflicts.tsv`：定死一个译名、写清淘汰理由。冲突通常个位数。

## 阶段二：校对（按全局表，不自创术语）

**5. 统一校对**（每幕一个审校子代理）

输入 `terms.tsv` + `consistency.md` + 该幕场景；判据以 `proofreading-pipeline` 当前版本为准：
`proofread.md` 的五类语义/可读性问题（含明显翻译腔）+ `de-translationese.md` 的边界 + `consistency.md` 里的项目语言/声线/禁用词硬规则。
子代理只报问题，**不自己改术语表、不改译文**。项目没有给声线/禁用词规则时，不凭个人风格偏好扣分。

**6. 机械复扫**

```powershell
python scripts/check_terms.py --terms terms.tsv --zh <译文目录>
```

按表扫译文：英文命中了、译文里没有统一译名 → 列出来。这一步不花模型，先跑。
`check_terms.py` 只接受三段式 `.md`，写 `<terms>_check.tsv` 诊断报告，**不生成** `final_zh_terms.tsv`；final 归一是另一个术语审计/归一脚本，别把诊断“0 行”当最终表。

**7. 改稿**（改稿子代理）

按 `proof/*.tsv` + `check_terms` 结果（多路审校先按 id 合并成唯一 fixlist）逐场改，只动 ZH 列。改完必须回第 5 步复审受影响场次。

**8. 回填**（脚本）

数字 id → 引擎 id（`map.tsv`）→ `zz_zh_dlg_*.rpy` → lint。

## 为什么这么排

| 决定 | 理由 |
|---|---|
| 术语在翻译之后、校对之前定 | 翻译时没有全域视野，术语必然飘；先定表，校对才有判据 |
| 抽候选用脚本 | 规则能覆盖 90%，还免费；模型只判断十个候选中哪几个是术语 |
| 审定与校对分开派子代理 | 判断量小、按幕交付；交接物清楚，模型选择见 model-routing |
| 校对按表 | 子代理各自造词会互相打架，同一时间只有一个权威表 |
| 最后机械复扫 | 模型会漏，脚本不会 |
