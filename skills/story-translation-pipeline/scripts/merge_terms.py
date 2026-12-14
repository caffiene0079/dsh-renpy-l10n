# -*- coding: utf-8 -*-
"""把各幕 terms.tsv 合并成全局术语表，并报冲突。

用法：
  python merge_terms.py --work proof_work --out terms.tsv
输出：
  terms.tsv             en / zh / kind / total_count / acts / note
  terms_conflicts.tsv   同一 en 在不同幕定了不同译名的条目
"""
import argparse
import io
import os
from collections import defaultdict

try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--work', required=True, help='幕目录的父目录（里面每幕一个子目录）')
    ap.add_argument('--out', default='terms.tsv')
    a = ap.parse_args()

    entries = defaultdict(list)   # en -> [(zh, kind, count, act, note)]
    for act in sorted(os.listdir(a.work)):
        d = os.path.join(a.work, act)
        p = os.path.join(d, 'terms.tsv')
        if not os.path.isfile(p):
            continue
        for i, line in enumerate(io.open(p, encoding='utf-8')):
            if i == 0:
                continue
            f = line.rstrip('\n').split('\t')
            if len(f) < 3 or not f[0].strip():
                continue
            en, zh, kind = f[0].strip(), f[1].strip(), f[2].strip()
            cnt = int(f[3]) if len(f) > 3 and f[3].strip().isdigit() else 0
            note = f[4].strip() if len(f) > 4 else ''
            entries[en].append((zh, kind, cnt, act, note))

    rows = []
    conflicts = []
    for en, items in sorted(entries.items()):
        by_zh = defaultdict(int)
        for zh, kind, cnt, act, note in items:
            by_zh[zh] += max(cnt, 1)
        best_zh, best_cnt = max(by_zh.items(), key=lambda kv: kv[1])
        kinds = sorted({k for _, k, _, _, _ in items})
        acts = sorted({act for _, _, _, act, _ in items})
        notes = [n for _, _, _, _, n in items if n and n != '无争议']
        if len(by_zh) > 1:
            conflicts.append((en, '；'.join('%s×%d' % (z, c) for z, c in
                                            sorted(by_zh.items(), key=lambda kv: -kv[1])), ','.join(acts)))
        rows.append((en, best_zh, '/'.join(kinds), best_cnt, len(acts),
                     (notes[0] if notes else '')))

    with io.open(a.out, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('en\tzh\tkind\ttotal_count\tacts\tnote\n')
        for r in rows:
            fh.write('\t'.join(str(x) for x in r) + '\n')

    cp = a.out.replace('.tsv', '_conflicts.tsv')
    with io.open(cp, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('en\tvariants\tacts\n')
        for r in conflicts:
            fh.write('\t'.join(r) + '\n')

    print('术语 %d 条 → %s' % (len(rows), a.out))
    print('冲突 %d 条 → %s' % (len(conflicts), cp))
    for en, v, acts in conflicts[:10]:
        print('  %-28s %s' % (en, v))


if __name__ == '__main__':
    main()
