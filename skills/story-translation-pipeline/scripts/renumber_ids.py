# -*- coding: utf-8 -*-
"""把引擎 id 换成「每幕从 1 开始」的数字 id，并产出映射表。

幕 = 源文件（cenas/dia11.rpy 这样的章节）。
输入：scenes/*.md（[engine_id] who｜EN）与 zh/*.md（[engine_id] who｜EN｜ZH）
输出：work/<act>/NNNN.md（[n] who｜EN）与 work/<act>/map.tsv（n<TAB>engine_id）
"""
import argparse
import io
import os
import re

try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

_ap = argparse.ArgumentParser(description='引擎 id → 每幕从 1 开始的数字 id')
_ap.add_argument('--base', required=True, help='项目目录（含 scenes/、zh/）')
_ap.add_argument('--out', default='', help='输出目录，默认 <base>/work')
_args = _ap.parse_args()

BASE = os.path.abspath(_args.base)
OUT = os.path.abspath(_args.out) if _args.out else os.path.join(BASE, 'work')
LINE = re.compile(r'^\[([^\]]+)\]\s*(.*?)｜(.*?)｜(.*)$')
LINE2 = re.compile(r'^\[([^\]]+)\]\s*(.*?)｜(.*)$')


def act_of(scene_name):
    # 001_cenas_dia11_s0001.md -> cenas_dia11
    m = re.match(r'^\d+_(.+)_s\d+\.md$', scene_name)
    return m.group(1) if m else scene_name[:-3]


def load_zh():
    d = {}
    for f in os.listdir(os.path.join(BASE, 'zh')):
        if not f.endswith('.md'):
            continue
        for line in io.open(os.path.join(BASE, 'zh', f), encoding='utf-8'):
            m = LINE.match(line.rstrip('\n'))
            if m:
                d[m.group(1)] = m.group(4)
    return d


zh = load_zh()

# 按幕收集（保持场景文件名顺序 = 剧本顺序）
scenes = sorted(f for f in os.listdir(os.path.join(BASE, 'scenes')) if f.endswith('.md'))
by_act = {}
for s in scenes:
    by_act.setdefault(act_of(s), []).append(s)

if os.path.isdir(OUT):
    import shutil
    shutil.rmtree(OUT)

total = 0
for act, files in by_act.items():
    d = os.path.join(OUT, act)
    os.makedirs(d, exist_ok=True)
    n = 0
    rows = []
    for idx, fn in enumerate(files, 1):
        for line in io.open(os.path.join(BASE, 'scenes', fn), encoding='utf-8'):
            m = LINE2.match(line.rstrip('\n'))
            if not m:
                continue
            tid, who, en = m.groups()
            n += 1
            zh_text = zh.get(tid, '')
            rows.append((n, tid, who.strip(), en, zh_text, fn))
        # 一个场景一个文件，便于送翻
        with io.open(os.path.join(d, '%04d_%04d.md' % (idx, n)), 'w', encoding='utf-8', newline='\n') as fh:
            fh.write('# %s / %s\n\n' % (act, fn))
            start = sum(1 for r in rows if r[5] == fn)
            for r in rows[-start:]:
                fh.write('[%d] %s｜%s\n' % (r[0], r[2], r[3]))
    with io.open(os.path.join(d, 'map.tsv'), 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('n\tengine_id\tscene\n')
        for r in rows:
            fh.write('%d\t%s\t%s\n' % (r[0], r[1], r[5]))
    total += len(rows)
    print('%-22s %3d 个场景 %5d 行 → %s' % (act, len(files), len(rows), d))

print('\n合计 %d 行' % total)
