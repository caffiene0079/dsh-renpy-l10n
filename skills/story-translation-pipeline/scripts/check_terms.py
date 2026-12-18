# -*- coding: utf-8 -*-
"""机械扫一遍：按术语表检查译文有没有按统一译名走。

用法（只做诊断，不生成 final_zh_terms）：
  python check_terms.py --terms terms.tsv --zh <含三段式 .md 的场景目录> [--limit 20]

输入必须是三段式 `.md`（`[id] 谁｜EN: …｜ZH: …` 或 `[id] 谁｜EN｜ZH`）。
`--zh` 传 `final_zh.tsv` 这类 TSV 会被拒绝；本脚本不写 final_zh_terms.tsv。

判据：某行英文里出现了术语 en，该行译文的 ZH 里就应该出现对应的 zh。
      没出现 → 可能漏译/换了说法；全库统计该 en 的译法分布。

输出：
  控制台摘要 + <terms>_check.tsv（en / zh / 命中行 / 缺译行 / 疑似变体），供 lead 看 worklist。
"""
import argparse
import io
import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--terms', required=True)
    ap.add_argument('--zh', required=True)
    ap.add_argument('--limit', type=int, default=20)
    a = ap.parse_args()

    terms = []
    for i, line in enumerate(io.open(a.terms, encoding='utf-8-sig')):
        if i == 0:
            continue
        f = line.rstrip('\n').split('\t')
        if len(f) >= 2 and f[0].strip() and f[1].strip():
            terms.append((f[0].strip(), f[1].strip()))

    # 只读三段式 .md；目录或单文件都可以。TSV final 不是本工具的输入。
    if os.path.isdir(a.zh):
        files = [os.path.join(a.zh, fn) for fn in sorted(os.listdir(a.zh)) if fn.endswith('.md')]
    elif os.path.isfile(a.zh) and a.zh.endswith('.md'):
        files = [a.zh]
    else:
        print('check_terms 只接受含三段式 .md 的目录或单个 .md，不接受 TSV：%s' % a.zh, file=sys.stderr)
        return 2
    if not files:
        print('check_terms：目录里没有 .md，拒绝给出“0 处问题”的假通过：%s' % a.zh, file=sys.stderr)
        return 2

    # 读全部译文
    rows = []
    for path in files:
        fn = os.path.basename(path)
        for line in io.open(path, encoding='utf-8-sig'):
            parts = line.rstrip('\n').split('｜')
            if len(parts) >= 3:
                rows.append((fn, parts[0][1:parts[0].index(']')], parts[1], parts[2]))
    if not rows:
        print('check_terms：没有解析到任何三段式行，拒绝给出“0 处问题”的假通过：%s' % a.zh, file=sys.stderr)
        return 2

    out = []
    for en, zh in terms:
        pat = re.compile(r'(?<![A-Za-z])' + re.escape(en) + r'(?![A-Za-z])', re.I)
        hit = [r for r in rows if pat.search(r[2])]
        ok = [r for r in hit if zh in r[3]]
        bad = [r for r in hit if zh not in r[3]]
        # 疑似变体：英文命中但译文里既没有标准译名，也没有任何中文
        variants = []
        for r in bad[:5]:
            variants.append('%s…' % r[3][:24])
        out.append((en, zh, len(hit), len(bad), ' | '.join(variants)))
        if len(hit) and bad:
            print('%-28s 应译「%s」｜命中 %d 行，其中 %d 行没照做' % (en, zh, len(hit), len(bad)))
            for r in bad[:2]:
                print('    %s %s → %s' % (r[0], r[1], r[3][:60]))

    p = a.terms.replace('.tsv', '_check.tsv')
    with io.open(p, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('en\tzh\thit\tmiss\tsamples\n')
        for r in out:
            fh.write('\t'.join(str(x) for x in r) + '\n')

    bad_total = sum(r[3] for r in out)
    print('\n术语 %d 条｜命中行合计 %d｜未按表译 %d 行'
          % (len(out), sum(r[2] for r in out), bad_total))
    print('明细 →', p)
    print('注意：本工具只做术语诊断；final_zh_terms.tsv 由术语归一/审计脚本应用后生成。')
    return 0 if bad_total == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
