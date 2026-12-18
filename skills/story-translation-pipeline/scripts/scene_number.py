# -*- coding: utf-8 -*-
"""给模型看的场景：把引擎 id 换成每场从 1 起的数字 id，回填时再换回去。

用法：
  python scene_number.py number  --in scene.md --out scene.numbered.md --map scene.map.tsv
  python scene_number.py restore --in scene.numbered.md --out scene.md --map scene.map.tsv
  python scene_number.py check   --file scene.numbered.md [--ref scene.md]
  # check = 给模型用的：一眼看当前文档编号有没有断号、重号、串行

为什么：引擎 id 又长又怪（demo_scene_line_67c5a69e），模型会自作主张
“纠正”它——实际发生过的案例：附加润色子代理把 9 行的 id 改成了别的 id，回填就会错位。
数字 id 短、模型不会碰；真要碰也一眼看得出来。
"""
import argparse
import io
import sys

sys.stdout.reconfigure(encoding='utf-8')


def number(a):
    idmap = []
    out = []
    for line in io.open(a.inp, encoding='utf-8'):
        s = line.rstrip('\n')
        if s.startswith('['):
            rest = s[s.index(']') + 1:]
            n = len(idmap) + 1
            idmap.append((n, s[1:s.index(']')]))
            out.append('[%d]%s' % (n, rest))
        else:
            out.append(s)
    io.open(a.out, 'w', encoding='utf-8', newline='\n').write('\n'.join(out) + '\n')
    with io.open(a.map, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('n\tengine_id\n')
        for n, eid in idmap:
            fh.write('%d\t%s\n' % (n, eid))
    print('编号 %d 行 → %s（映射 %s）' % (len(idmap), a.out, a.map))


def restore(a):
    m = {}
    for i, line in enumerate(io.open(a.map, encoding='utf-8')):
        if i == 0:
            continue
        f = line.rstrip('\n').split('\t')
        if len(f) >= 2:
            m[int(f[0])] = f[1]
    out = []
    missing = 0
    for line in io.open(a.inp, encoding='utf-8'):
        s = line.rstrip('\n')
        if s.startswith('['):
            n = int(s[1:s.index(']')])
            if n in m:
                out.append('[%s]%s' % (m[n], s[s.index(']') + 1:]))
            else:
                missing += 1
                out.append(s)
        else:
            out.append(s)
    io.open(a.out, 'w', encoding='utf-8', newline='\n').write('\n'.join(out) + '\n')
    print('还原 %d 行（找不到映射 %d）→ %s' % (len(out), missing, a.out))


def check(a):
    """给模型用的体检：编号连续、无重复、每行三段、条数对得上。"""
    import re
    rows = []
    for line in io.open(a.inp, encoding='utf-8'):
        s = line.rstrip('\n')
        if s.startswith('['):
            rows.append(s)
    problems = []
    nums = []
    for i, s in enumerate(rows, 1):
        m = re.match(r'^\[(\d+)\]\s*(.*)$', s)
        if not m:
            problems.append('第 %d 个条目不是 [数字] 开头：%s' % (i, s[:40]))
            continue
        nums.append(int(m.group(1)))
        rest = m.group(2)
        if '｜' not in rest:
            problems.append('第 %d 条缺「｜」：%s' % (i, s[:50]))
            continue
        seg = rest.split('｜')
        if len(seg) < 3:
            problems.append('第 %d 条不足三段（说话人｜EN｜ZH）：%s' % (i, s[:50]))
        if not seg[0].strip():
            problems.append('第 %d 条没有说话人：%s' % (i, s[:50]))
        if len(seg) >= 3 and not seg[2].strip():
            problems.append('第 %d 条译文为空：%s' % (i, s[:50]))
    if nums and nums != list(range(1, len(nums) + 1)):
        missing = sorted(set(range(1, max(nums) + 1)) - set(nums))
        dup = sorted({n for n in nums if nums.count(n) > 1})
        problems.append('编号不连续：缺 %s，重 %s' % (missing[:10], dup[:10]))
    if getattr(a, 'ref', ''):
        refn = sum(1 for line in io.open(a.ref, encoding='utf-8') if line.startswith('['))
        if refn != len(rows):
            problems.append('条数不符：%d 条，参考文件 %d 条' % (len(rows), refn))
    if getattr(a, 'map', ''):
        mm = {}
        for i, line in enumerate(io.open(a.map, encoding='utf-8')):
            if i == 0:
                continue
            f = line.rstrip('\n').split('\t')
            if len(f) >= 2 and f[0].strip().isdigit():
                mm[int(f[0])] = f[1]
        if len(mm) != len(rows):
            problems.append('映射条数不符：map %d 条，文档 %d 条' % (len(mm), len(rows)))
        missing = [n for n in nums if n not in mm]
        if missing:
            problems.append('映射缺号：%s' % missing[:10])

    if problems:
        print('✗ %d 条问题：' % len(problems))
        for x in problems[:20]:
            print('  ' + x)
        return 1
    print('✓ %d 条，编号 1..%d 连续，三段齐全' % (len(rows), len(rows)))
    return 0


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    for name in ('number', 'restore'):
        p = sub.add_parser(name)
        p.add_argument('--in', dest='inp', required=True)
        p.add_argument('--out', required=True)
        p.add_argument('--map', required=True)
    pc = sub.add_parser('check')
    pc.add_argument('--file', dest='inp', required=True)
    pc.add_argument('--ref', default='')
    pc.add_argument('--map', default='', help='scene.map.tsv：n → engine_id，可选，管线用')
    a = ap.parse_args()
    if a.cmd == 'number':
        number(a)
    elif a.cmd == 'restore':
        restore(a)
    else:
        raise SystemExit(check(a))


if __name__ == '__main__':
    main()
