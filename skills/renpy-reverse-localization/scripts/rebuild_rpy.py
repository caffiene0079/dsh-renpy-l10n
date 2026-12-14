# -*- coding: utf-8 -*-
"""用 v2/final 的终稿重建 zz_zh_dlg_*.rpy 补丁。

映射：work/corpus.jsonl 的 `id`（Ren'Py translate 块 id）↔ `i`（我们的数字 id）
文本：project/v2/final/act_NNN.txt
输出：project/v2/out_new/*.rpy（不动原 out/）
"""
import io
import json
import os
import re

# 强制 UTF-8 输出（Windows 控制台默认 GBK，被管道捕获时中文会乱码）
try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

ROOT = os.environ.get('L10N_PROJECT') or os.path.dirname(os.path.abspath(__file__))
OUT_SRC = os.path.join(ROOT, 'out')
OUT_NEW = os.path.join(ROOT, 'out_new')
CORPUS = os.path.join(ROOT, '..', 'work', 'corpus.jsonl')
FINAL = os.path.join(ROOT, 'final')

BLOCK = re.compile(r'^translate\s+chinese\s+(\S+):\s*$')
SAY = re.compile(r'^(\s*)([A-Za-z_][A-Za-z0-9_]*\s+)?"(.*)"\s*$')


def load_final():
    out = {}
    for a in range(1, 31):
        p = os.path.join(FINAL, 'act_%03d.txt' % a)
        if not os.path.exists(p):
            continue
        for line in io.open(p, encoding='utf-8'):
            m = re.match(r'^\[(\d+)\]\s*(.*)$', line.rstrip('\n'))
            if m:
                out[int(m.group(1))] = m.group(2)
    return out


def load_map():
    m = {}
    if not os.path.exists(CORPUS):
        return m
    for line in io.open(CORPUS, encoding='utf-8'):
        try:
            o = json.loads(line)
        except Exception:
            continue
        rid, i = o.get('id'), o.get('i')
        if rid and i is not None and str(i).isdigit():
            m[rid] = int(i)
    return m


def esc(s):
    s = s.replace('\\', '\\\\').replace('\n', '\\n').replace('"', '\\"')
    return s


def rebuild(fname, mapping, final):
    src = os.path.join(OUT_SRC, fname)
    lines = io.open(src, encoding='utf-8').read().splitlines()
    out = []
    cur = None
    updated = 0
    missing = 0
    for line in lines:
        mb = BLOCK.match(line)
        if mb:
            cur = mb.group(1)
            out.append(line)
            continue
        ms = SAY.match(line)
        if ms and cur:
            indent, who, old = ms.group(1), ms.group(2) or '', ms.group(3)
            i = mapping.get(cur)
            if i is not None and i in final:
                new = final[i]
                out.append('%s%s"%s"' % (indent, who, esc(new)))
                updated += 1
                continue
            missing += 1
        out.append(line)
    dst = os.path.join(OUT_NEW, fname)
    io.open(dst, 'w', encoding='utf-8', newline='\n').write('\n'.join(out) + '\n')
    return updated, missing


def main():
    os.makedirs(OUT_NEW, exist_ok=True)
    mapping = load_map()
    final = load_final()
    print('corpus 映射 %d 条，终稿 %d 行' % (len(mapping), len(final)))
    tot_u = tot_m = 0
    for f in sorted(os.listdir(OUT_SRC)):
        if not f.endswith('.rpy') or not f.startswith('zz_zh_dlg_'):
            continue
        u, m = rebuild(f, mapping, final)
        tot_u += u
        tot_m += m
        print('%-32s 更新 %5d，无映射 %3d' % (f, u, m))
    print('合计更新 %d 块，无映射 %d 块' % (tot_u, tot_m))


if __name__ == '__main__':
    main()
