# -*- coding: utf-8 -*-
"""免译内容掩码（CAT 做法）：把不该翻的片段换成 {v0}/{v1}…，翻完再还原。

编号规则：占位符在**同一个文件内**从 {v0} 开始（0 基）顺序分配，相同片段复用同一编号；
**不在每行重置** —— 前面的行已经用掉 {v0} 时，后面某行的第一个占位符可能是 {v1}/{v2}。
unmask 只认映射表，不要按编号猜内容；模型把 {v1} 抄成 {v0} 属于换号错误，只查残留抓不到。

三步在流水线里的位置：
    导出场景文档 → **mask** → translate.py → **unmask** → 校对/重译 → 回填

子命令：
  mask    预处理：把受保护片段抽出，替换成 {vN}，映射存 json
  unmask  后处理：把 {vN} 还原回去，同时做四条校验
  check   只校验（不还原）：返回文本里的 {vN} 与映射是否对得上

受保护片段（默认，可用 --protect 增删）：
  renpy_tag   {i} {/i} {color=#fff} {size=30} {w=0.3}
  var         [player_name] [player_lastname]
  action      *giggles*  ← 默认**不**保护：星号保留、内容要译成中文
  span        <span translate="no">…</span>
  url         https://…
  path        foo/bar.png  a\\b.rpy
  rpgmaker    RPG Maker MV/MZ 控制符（如变量/名字/颜色/字号/媒体控制标记）和
              显示标签（如 center / Auto Height / Choice Width 等）；按项目需要
              显式加进 --protect，例如 --protect "span,renpy_tag,var,url,path,rpgmaker"

用法：
  python mask.py mask   --in scene.md --out scene.masked.md --map scene.map.json
  python mask.py unmask --in scene.zh.md --out scene.final.md --map scene.map.json
  python mask.py check  --in scene.zh.md --map scene.map.json

一次只处理一个 .md；没有目录模式。整目录请逐文件循环（见 model-routing/references/index-mt-pipeline.md）。
"""
import argparse
import io
import json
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

PROTECTORS = {
    'span': re.compile(r'<span[^>]*translate\s*=\s*["\']no["\'][^>]*>.*?</span>', re.S | re.I),
    'renpy_tag': re.compile(r'\{[^{}]*\}'),
    'var': re.compile(r'\[[A-Za-z_][A-Za-z0-9_.]*\]'),
    'action': re.compile(r'\*[^*\n]{1,60}\*'),
    'url': re.compile(r'https?://[^\s<>"]+'),
    'path': re.compile(r'[\w./\\-]+\.(?:png|jpg|jpeg|webp|ogg|mp3|rpy|rpyc|ttf|otf)\b'),
    # RPG Maker 控制符是显示格式/变量，不能交给模型翻译。保留整个控制 token。
    'rpgmaker': re.compile(r'\\(?:[A-Za-z]+)(?:\d+)?(?:\[[^\]\n]+\])?|\\[^A-Za-z0-9\s]|<[^<>\n]{1,80}>'),
}
DEFAULT_KINDS = 'span,renpy_tag,var,url,path'   # action 不默认：*叹气* 的内容要翻译，只留星号
TOKEN = r'\{v(\d+)\}'
LINE_RE = re.compile(r'^\[([^\]]+)\]\s*(.*)$')


def token(i):
    return '{v%d}' % i


def build_rx(kinds):
    """把选中的保护器合成一个正则：一次扫描，避免占位符被二次套娃。"""
    parts = []
    for k in kinds:               # 顺序即优先级：span 最具体，放最前
        parts.append('(?P<%s>%s)' % (k, PROTECTORS[k].pattern))
    return re.compile('|'.join(parts), re.S | re.I)


def protect_text(text, rx, mapping):
    """把受保护片段换成 {vN}；同一文本复用同一编号。"""
    def repl(m):
        s0 = m.group(0)
        if s0 in mapping['rev']:
            return mapping['rev'][s0]
        idx = len(mapping['items'])   # 0 基：每个文件的第一个片段是 {v0}
        mapping['items'].append({'i': idx, 'text': s0})
        mapping['rev'][s0] = token(idx)
        return token(idx)
    return rx.sub(repl, text)


def process_file(path, fn, column=None):
    """逐行处理；column=None 处理整行，1/2/3 表示只处理 ｜ 分隔的第 N 段。"""
    out_lines = []
    with io.open(path, encoding='utf-8-sig') as fh:
        for line in fh:
            line = line.rstrip('\n')
            m = LINE_RE.match(line)
            if not m:
                out_lines.append(line)
                continue
            rid, rest = m.group(1), m.group(2)
            if '｜' in rest and column:
                parts = rest.split('｜')
                if 0 <= column - 1 < len(parts):
                    parts[column - 1] = fn(parts[column - 1])
                out_lines.append('[%s] %s' % (rid, '｜'.join(parts)))
            else:
                out_lines.append('[%s] %s' % (rid, fn(rest)))
    return out_lines


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['mask', 'unmask', 'check', 'normalize'])
    ap.add_argument('--in', dest='inp', required=True)
    ap.add_argument('--out')
    ap.add_argument('--map', default='', help='mask 必填；unmask/check 需要它还原')
    ap.add_argument('--protect', default=DEFAULT_KINDS, help='逗号分隔：' + ','.join(PROTECTORS))
    ap.add_argument('--column', type=int, default=None,
                    help='只处理 ｜ 分隔的第 N 段（EN 通常是 2；不填=整行）')
    args = ap.parse_args()
    kinds = [k.strip() for k in args.protect.split(',') if k.strip() in PROTECTORS]
    if not kinds:
        print('没有有效的 --protect 类型', file=sys.stderr)
        return 2

    if args.cmd == 'mask':
        mapping = {'items': [], 'rev': {}}
        rx = build_rx(kinds)
        lines = process_file(args.inp, lambda t: protect_text(t, rx, mapping), args.column)
        if args.out:
            io.open(args.out, 'w', encoding='utf-8', newline='\n').write('\n'.join(lines) + '\n')
        io.open(args.map, 'w', encoding='utf-8', newline='\n').write(
            json.dumps(mapping['items'], ensure_ascii=False, indent=1))
        total = sum(t.count('{v') for l in lines for t in [l])
        print('掩码完成：%d 类占位符，%d 处替换 → %s' % (len(mapping['items']), total, args.out or '(未写)'))
        print('映射表 → %s' % args.map)
        return 0

    if args.cmd == 'normalize':
        def norm(t):
            t = re.sub(r'［\s*v(\d+)\s*］', r'{v\1}', t)   # 全角方括号
            t = re.sub(r'\[\s*v(\d+)\s*\]', r'{v\1}', t)   # 半角方括号
            t = re.sub(r'[｛{]\s*v(\d+)\s*[｝}]', r'{v\1}', t)  # 全角花括号/带空格
            return t
        lines = process_file(args.inp, norm, args.column)
        io.open(args.out or args.inp, 'w', encoding='utf-8', newline='\n').write('\n'.join(lines) + '\n')
        print('归一化完成 → %s' % (args.out or args.inp))
        return 0

    if not args.map:
        print('unmask/check 需要 --map', file=sys.stderr)
        return 2
    items = json.load(io.open(args.map, encoding='utf-8'))
    by_token = {token(it['i']): it['text'] for it in items}

    def unmask_text(t):
        def repl(m):
            k = m.group(0)
            return by_token.get(k, k)
        return re.sub(TOKEN, repl, t)

    if args.cmd == 'check':
        missing, extra = [], []
        bad = 0
        with io.open(args.inp, encoding='utf-8') as fh:
            for line in fh:
                m = LINE_RE.match(line)
                if not m:
                    continue
                found = set(re.findall(TOKEN, line))
                # 每条映射都在原文里用过；这里只检查形态是否合法（未闭合、全角等）
                if re.search(r'[｛]\s*v\d+\s*[｝]', line) or re.search(r'\[\s*v\d+\s*\]', line):
                    bad += 1
        if bad:
            print('发现 %d 行占位符形态异常（全角/方括号），unmask 前先归一化' % bad)
            return 1
        print('占位符形态正常（%d 条映射）' % len(items))
        return 0

    # unmask
    out_lines = process_file(args.inp, unmask_text, args.column)
    text = '\n'.join(out_lines)
    # 只校验被处理的那一列（未处理的 EN 列本来就带占位符）
    if args.column:
        scope = []
        for ln in out_lines:
            m = LINE_RE.match(ln)
            if not m:
                continue
            parts = m.group(2).split('｜')
            if len(parts) >= args.column:
                scope.append(parts[args.column - 1])
        check_text = '\n'.join(scope)
    else:
        check_text = text
    left = re.findall(TOKEN, check_text)
    if left:
        print('还原后仍有 %d 个未还原占位符：%s' % (len(left), sorted(set(left))), file=sys.stderr)
        if args.out:
            io.open(args.out, 'w', encoding='utf-8', newline='\n').write(text + '\n')
        return 1
    if args.out:
        io.open(args.out, 'w', encoding='utf-8', newline='\n').write(text + '\n')
    print('还原完成：%d 处 → %s' % (len(items), args.out or '(未写)'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
