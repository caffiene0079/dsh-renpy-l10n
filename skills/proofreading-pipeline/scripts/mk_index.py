# -*- coding: utf-8 -*-
"""给一幕的所有场景建索引表，做完一个打一个勾。

用法：
  python mk_index.py --scenes <幕目录> --out <幕目录>/act_NNN.index.tsv
  python mk_index.py --check --scenes <幕目录> --out <幕目录>/act_NNN.index.tsv

索引表列：
  seq    场景序号（按文件名前缀）
  scene  场景文件名
  lines  行数
  done   空 = 未做；DONE = 已做完（人/代理填）
  note   备注

`--check` 只报告还剩几个没打勾，不写文件；全打完返回 0，否则 1。
已存在的索引表不会被覆盖，只补新场景、保留原有 done 状态。
"""
import argparse
import io
import os
import re
import sys

try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

LINE = re.compile(r'^\[([^\]]+)\]\s*[^｜]*｜EN:')


def scan(scenes_dir):
    rows = []
    for n in sorted(os.listdir(scenes_dir)):
        if not n.endswith('.md'):
            continue
        p = os.path.join(scenes_dir, n)
        cnt = 0
        for line in io.open(p, encoding='utf-8'):
            if LINE.match(line.rstrip('\n')):
                cnt += 1
        rows.append((n, cnt))
    return rows


def load_existing(path):
    done, notes = {}, {}
    if os.path.exists(path):
        for i, line in enumerate(io.open(path, encoding='utf-8')):
            if i == 0:
                continue
            f = line.rstrip('\n').split('\t')
            if len(f) >= 5:
                done[f[1]] = f[3]
                notes[f[1]] = f[4]
    return done, notes


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--scenes', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--check', action='store_true')
    a = ap.parse_args()

    rows = scan(a.scenes)
    done, notes = load_existing(a.out)

    if a.check:
        left = [n for n, _ in rows if done.get(n, '') != 'DONE']
        if left:
            print('还没打勾 %d / %d：%s' % (len(left), len(rows), ', '.join(left[:8])))
            return 1
        print('全部 %d 个场景已打勾' % len(rows))
        return 0

    with io.open(a.out, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('seq\tscene\tlines\tdone\tnote\n')
        for i, (n, cnt) in enumerate(rows, 1):
            fh.write('%d\t%s\t%d\t%s\t%s\n' % (i, n, cnt, done.get(n, ''), notes.get(n, '')))
    print('索引表 → %s（%d 个场景，已打勾 %d）'
          % (a.out, len(rows), len([n for n, _ in rows if done.get(n) == 'DONE'])))
    return 0


if __name__ == '__main__':
    sys.exit(main())
