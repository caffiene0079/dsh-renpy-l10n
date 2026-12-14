# 整本流程（术语优先，机械为主）

```
翻译
  → 机械抽候选（每幕）
  → Qwen 逐幕审定（thinking 1024）
  → 合并全局表
  → DeepSeek 子代理确认冲突
  → 按全局表统一校对（每幕一个子代理）
  → 机械复扫
  → 改稿
  → 回填
```

## 阶段一：术语（先定规矩，再校对）

**1. 机械抽候选**（脚本，零模型）

```powershell
python scripts/extract_term_candidates.py --en <幕目录>/en --zh <幕目录>/zh `
  --known names.csv --out <幕目录>/candidates.tsv
```

四类规则：句中大写词序列、引号词、场所/机构后缀、全大写缩写。已过滤行首词与呼喝词。
产出 10 条左右/幕就够了——**机械负责高召回，模型只负责判断**。

**2. Qwen 逐幕审定**（子代理，思考 1024）

提示词 `assets/prompts/terms-verify.md`，输入 `candidates.tsv` + 现有译文片段，
输出 `terms.tsv`（en / zh / kind / count / note）。每幕 20 秒左右。

**3. 合并全局表**（脚本）

```powershell
python scripts/merge_terms.py --work proof_work --out terms.tsv
```

同词多译会进 `terms_conflicts.tsv`。

**4. DeepSeek 确认冲突**（子代理）

只处理 `terms_conflicts.tsv`：定死一个译名、写清淘汰理由。冲突通常个位数。

## 阶段二：校对（按全局表，不自创术语）

**5. 统一校对**（每幕一个 Qwen 子代理，思考 1024）

输入 `terms.tsv` + `consistency.md` + 该幕场景；判据是
`proofread.md` 五类 + `de-translationese.md` 翻译腔标准。
子代理只报「偏离清单」，**不自己改术语表**。

**6. 机械复扫**

```powershell
python scripts/check_terms.py --terms terms.tsv --zh <译文目录>
```

按表扫译文：英文命中了、译文里没有统一译名 → 列出来。这一步不花模型，先跑。

**7. 改稿**（DeepSeek 子代理）

按 `proof/*.tsv` + `check_terms` 结果逐场改，只动 ZH 列。

**8. 回填**（脚本）

数字 id → 引擎 id（`map.tsv`）→ `zz_zh_dlg_*.rpy` → lint。

## 为什么这么排

| 决定 | 理由 |
|---|---|
| 术语在翻译之后、校对之前定 | 翻译时没有全域视野，术语必然飘；先定表，校对才有判据 |
| 抽候选用脚本 | 规则能覆盖 90%，还免费；模型只判断十个候选中哪几个是术语 |
| 审定用 Qwen 不用 DeepSeek | 判断量小、无需长思考，20 秒/幕；DeepSeek 只用来定冲突 |
| 校对按表 | 子代理各自造词会互相打架，同一时间只有一个权威表 |
| 最后机械复扫 | 模型会漏，脚本不会 |
