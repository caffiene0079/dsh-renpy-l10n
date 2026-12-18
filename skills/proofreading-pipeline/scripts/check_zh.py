# -*- coding: utf-8 -*-
"""格式校验：只查确定性的东西，不评价译文的审美。

用法：
  python check_zh.py --file scene.md          # 单场
  python check_zh.py --dir scenes/            # 整个目录

输入格式（一行一条）：
  [12345] 角色A｜EN: Hurry, [player_name].｜ZH: 快点，[player_name]。

查四类格式问题：
  1. 标签不一致 —— {...} 标签、[...] 占位符缺失；*动作/强调* 只比组数（内容照常翻译）
  2. 缺行 / 空行 —— id 对不上，或译文为空
  3. 英文残留 —— 译文里出现原文没有的英文单词（多半是没译完）
  4. 占位符被译 —— 原文有 [player_name]，译文里没了

译文风格（语气、语序、梗怎么换、语气词用不用）不在这里管——那是译者的判断。
"""
import argparse
import io
import os
import re
import sys

# 强制 UTF-8 输出（Windows 控制台默认 GBK，被管道捕获时中文会乱码）
try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

LINE = re.compile(r'^\[([^\]]+)\]\s*([^｜]*)\｜EN:\s*(.*?)｜ZH:\s*(.*)$')
TAG = re.compile(r'\{[^}]*\}|\[[A-Za-z_][A-Za-z0-9_.]*\]')
# *动作/强调* 的内容要翻译，只比组数，不比原文（否则 *accidentally*→*不小心* 会被误报）
STAR = re.compile(r'\*[^*\n]{1,40}\*')
LATIN = re.compile(r'[A-Za-z]{3,}')


def check_line(en, zh):
    out = []

    e_tags = sorted(TAG.findall(en))
    z_tags = sorted(TAG.findall(zh))
    due = [t for t in e_tags if z_tags.count(t) < e_tags.count(t)]
    if due:
        out.append(('标签缺失', ' '.join(due[:3])))

    e_star = len(STAR.findall(en))
    z_star = len(STAR.findall(zh))
    if z_star != e_star:
        out.append(('动作标记组数', '原文 %d 组，译文 %d 组' % (e_star, z_star)))

    if not zh.strip():
        out.append(('空行', ''))
        return out

    stripped = re.sub(r'\{[^}]*\}|\[[A-Za-z_][A-Za-z0-9_.]*\]|\*', '', zh)
    for m in LATIN.finditer(stripped):
        word = m.group(0)
        if word.lower() not in en.lower():
            out.append(('英文残留', word))
            break

    return out


def run_file(path):
    rows, seen = [], set()
    for line in io.open(path, encoding='utf-8-sig'):
        m = LINE.match(line.rstrip('\n'))
        if not m:
            continue
        rid, who, en, zh = m.group(1), m.group(2).strip(), m.group(3), m.group(4)
        seen.add(rid)
        for kind, detail in check_line(en, zh):
            rows.append((rid, who, kind, detail, zh[:40]))
    return rows, len(seen)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--file', default='')
    ap.add_argument('--dir', default='')
    ap.add_argument('--expect', type=int, default=0, help='该场应有的行数（可核对缺行）')
    a = ap.parse_args()

    files = []
    if a.file:
        files = [a.file]
    elif a.dir:
        files = [os.path.join(a.dir, n) for n in sorted(os.listdir(a.dir)) if n.endswith('.md')]
    else:
        print('给 --file 或 --dir', file=sys.stderr)
        return 2

    total = 0
    for f in files:
        rows, n = run_file(f)
        total += len(rows)
        if n == 0:
            total += 1
            print('== %s（0 行匹配：格式不符或空文件）' % os.path.basename(f))
            continue
        head = '== %s（%d 行' % (os.path.basename(f), n)
        if a.expect and n != a.expect:
            head += '，应为 %d' % a.expect
            total += 1
        head += '，%d 处问题）' % len(rows)
        print(head)
        for rid, who, kind, detail, zh in rows:
            print('  [%s] %s｜%s｜%s' % (rid, kind, detail, zh))

    print('\n合计 %d 处问题 / %d 个文件' % (total, len(files)))
    return 0 if total == 0 else 1


if __name__ == '__main__':
    sys.exit(main())
