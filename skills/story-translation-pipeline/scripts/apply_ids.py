# -*- coding: utf-8 -*-
"""数字 id → 引擎 id 回填，并校验与现有补丁一致（round-trip）。

worked/ 里的文件是 `[n] who｜EN`；译文按数字 id 存（worked/<act>/out/<file>.md）。
本脚本：
  1. 把数字 id 的译文挂回引擎 id，生成 zh2/<scene>.md（格式与 zh/ 相同）
  2. 用 rebuild.py 生成补丁 → patch2/
  3. 与现有 patch/ 逐字节比对
"""
import argparse
import io
import os
import re
import subprocess
import sys

try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

_ap = argparse.ArgumentParser(description='数字 id 译文回填为引擎 id，并做 round-trip 校验')
_ap.add_argument('--base', required=True, help='项目目录（含 scenes/、zh/、work/、rebuild.py）')
_args = _ap.parse_args()

BASE = os.path.abspath(_args.base)
WORK = os.path.join(BASE, 'work')
ZH = os.path.join(BASE, 'zh')
ZH2 = os.path.join(BASE, 'zh2')
LINE = re.compile(r'^\[([^\]]+)\]\s*(.*?)｜(.*)$')


def esc(s):
    return s.replace('\\', '\\\\').replace('"', '\\"').replace('%', '%%')


# 现有译文：engine_id -> zh
zh_by_engine = {}
for f in os.listdir(ZH):
    if not f.endswith('.md'):
        continue
    for line in io.open(os.path.join(ZH, f), encoding='utf-8'):
        parts = line.rstrip('\n').split('｜')
        if len(parts) < 3:
            continue
        tid = parts[0][1:parts[0].index(']')]
        zh_by_engine[tid] = parts[2]

os.makedirs(ZH2, exist_ok=True)
for f in os.listdir(ZH2):
    os.remove(os.path.join(ZH2, f))

# 用数字 id 造一份「按数字 id 的译文」，模拟送翻后的产物
n2zh = {}   # (act, n) -> 译文；每幕独立编号，不能只按 n
acts = sorted(os.listdir(WORK))
for act in acts:
    d = os.path.join(WORK, act)
    if not os.path.isdir(d):
        continue
    mp = os.path.join(d, 'map.tsv')
    if not os.path.exists(mp):
        continue
    rows = [l.rstrip('\n').split('\t') for l in io.open(mp, encoding='utf-8')][1:]
    for n, eid, scene in rows:
        n2zh[(act, int(n))] = zh_by_engine.get(eid, '')

# 把数字 id 译文写回成 scenes 形态（engine id 通过 map 还原）
for act in acts:
    d = os.path.join(WORK, act)
    mp = os.path.join(d, 'map.tsv')
    if not os.path.exists(mp):
        continue
    rows = [l.rstrip('\n').split('\t') for l in io.open(mp, encoding='utf-8')][1:]
    by_scene = {}
    for n, eid, scene in rows:
        by_scene.setdefault(scene, []).append((int(n), eid))
    for scene, items in by_scene.items():
        src = os.path.join(BASE, 'scenes', scene)
        out_lines = []
        en_by_id = {}
        who_by_id = {}
        for line in io.open(src, encoding='utf-8'):
            parts = line.rstrip('\n').split('｜')
            if len(parts) < 2:
                continue
            head = parts[0]
            en_by_id[head[1:head.index(']')]] = parts[1]
            who_by_id[head[1:head.index(']')]] = head[head.index(']') + 1:].strip()
        for n, eid in sorted(items):
            out_lines.append('[%s] %s｜%s｜%s'
                             % (eid, who_by_id.get(eid, ''), en_by_id.get(eid, ''),
                                n2zh.get((act, int(n)), '')))
        head = io.open(src, encoding='utf-8').readline().strip()
        io.open(os.path.join(ZH2, scene), 'w', encoding='utf-8', newline='\n').write(
            head + '\n' + '\n'.join(out_lines) + '\n')

# 用 rebuild 生成补丁到 patch2
code = io.open(os.path.join(BASE, 'rebuild.py'), encoding='utf-8').read()
code = code.replace("src = os.path.join(BASE, 'zh')", "src = os.path.join(BASE, 'zh2')")
code = code.replace("out = os.path.join(BASE, 'patch')", "out = os.path.join(BASE, 'patch2')")
open(os.path.join(BASE, '_rebuild_tmp.py'), 'w', encoding='utf-8').write(code)
subprocess.run([sys.executable, os.path.join(BASE, '_rebuild_tmp.py')], check=True)
os.remove(os.path.join(BASE, '_rebuild_tmp.py'))

# 比对
p1 = os.path.join(BASE, 'patch')
p2 = os.path.join(BASE, 'patch2')
same = diff = 0
for f in sorted(os.listdir(p1)):
    if not f.endswith('.rpy'):
        continue
    a = io.open(os.path.join(p1, f), encoding='utf-8').read()
    b_path = os.path.join(p2, f)
    b = io.open(b_path, encoding='utf-8').read() if os.path.exists(b_path) else ''
    if a == b:
        same += 1
    else:
        diff += 1
        print('不一致:', f, len(a), len(b))
print('round-trip：一致 %d 个，不一致 %d 个' % (same, diff))
