# -*- coding: utf-8 -*-
"""检查 zh_final 与 scenes 的 id 是否逐行一致；不一致的按位置修复 id。

用法：
   python check_ids.py --base <项目>            # 只检查、报告
   python check_ids.py --base <项目> --fix      # 按位置把 id 改回 scenes 的 id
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

LINE = re.compile(r'^\[([^\]]+)\]\s*(.*?)｜(.*)$')


def rows(path):
    out = []
    for line in io.open(path, encoding='utf-8'):
        s = line.rstrip('\n')
        if s.startswith('['):
            out.append(s)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', required=True)
    ap.add_argument('--fix', action='store_true')
    a = ap.parse_args()
    sc_dir = os.path.join(a.base, 'scenes')
    zh_dir = os.path.join(a.base, 'zh_final')

    bad_files = []
    bad_lines = 0
    for fn in sorted(os.listdir(sc_dir)):
        if not fn.endswith('.md'):
            continue
        sp = os.path.join(sc_dir, fn)
        zp = os.path.join(zh_dir, fn)
        if not os.path.exists(zp):
            continue
        srows = rows(sp)
        zrows = rows(zp)
        if len(srows) != len(zrows):
            bad_files.append((fn, '行数 %d vs %d' % (len(srows), len(zrows))))
            continue
        n = 0
        out = []
        for s, z in zip(srows, zrows):
            sid = s[1:s.index(']')]
            zid = z[1:z.index(']')]
            if sid != zid:
                n += 1
                if a.fix:
                    rest = z[z.index(']') + 1:]
                    z = '[%s]%s' % (sid, rest)
            out.append(z)
        if n:
            bad_lines += n
            bad_files.append((fn, '%d 行 id 不一致' % n))
            if a.fix:
                lines = io.open(zp, encoding='utf-8').read().splitlines()
                idx = 0
                fixed = []
                for line in lines:
                    if line.startswith('['):
                        fixed.append(out[idx])
                        idx += 1
                    else:
                        fixed.append(line)
                io.open(zp, 'w', encoding='utf-8', newline='\n').write('\n'.join(fixed) + '\n')

    print('不一致文件 %d 个，行 %d' % (len(bad_files), bad_lines))
    for fn, why in bad_files[:20]:
        print('  %-40s %s' % (fn, why))
    if a.fix:
        print('已按位置改回 scenes 的 id' if bad_files else '无需修复')


if __name__ == '__main__':
    main()
