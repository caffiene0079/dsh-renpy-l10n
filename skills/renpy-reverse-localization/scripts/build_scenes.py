# -*- coding: utf-8 -*-
"""把 ast_dump.json 切成场景表，不改任何文本匹配。

用法：
  # 全游戏（每个 label 的字幕区间，覆盖所有语句）
  python build_scenes.py --dump ast_dump.json --out scenes_all.tsv

  # 只取 gallery 回放段（在 renpy.end_replay() 处截断）
  python build_scenes.py --dump ast_dump.json --out gallery.tsv --replay

  # 导出某个场景，交给翻译流水线（每行 [id] 说话人｜英文）
  python build_scenes.py --dump ast_dump.json --export example_scene --out scene_example_scene.md

场景区间的定义（全部来自引擎，不做文本匹配）：
  start      = label 的起始行
  end        = replay 模式下取 min(end_replay, 同文件下一个 label 的 start-1, block_end)
               否则取 min(同文件下一个 label 的 start-1, block_end)
  语句       = translator.default_translates 里 file 相同、start<=line<=end 的条目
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

WS = re.compile(r'\s+')
TAG = re.compile(r'\{[^}]*\}')


def norm(s):
    return WS.sub(' ', TAG.sub('', s)).strip()


def load(path):
    d = json.load(io.open(path, encoding='utf-8'))
    return d['labels'], d['defaults']


def build(labels, defaults, replay=False):
    by_file = {}
    for tid, rec in defaults.items():
        by_file.setdefault(rec['file'], []).append((rec['line'], tid))
    for f in by_file:
        by_file[f].sort()

    rows = []
    claimed = set()
    for fname, items in by_file.items():
        starts = sorted((v['start'], k) for k, v in labels.items() if v['file'] == fname)
        for st, name in starts:
            info = labels[name]
            # 不再按「下一个 label 的起点」截断：嵌套 label 时那样会丢掉父 label 的后半段。
            # 改成整块取，靠 claimed 去重，最后给没归属的语句收一个 orphan 桶。
            cap = info['block_end']
            if replay and info.get('end_replay'):
                cap = min(cap, info['end_replay'])
            seq = [(ln, tid) for ln, tid in items if st <= ln <= cap and tid not in claimed]
            claimed.update(t for _, t in seq)
            rows.append({
                'label': name, 'file': fname, 'start': st, 'end': cap,
                'lines': len(seq), 'ids': [t for _, t in seq],
                'end_replay': info.get('end_replay'),
            })
        left = [(ln, tid) for ln, tid in items if tid not in claimed]
        if left:
            claimed.update(t for _, t in left)
            rows.append({
                'label': 'zz_orphans_' + fname.replace('/', '_').replace('.rpy', ''),
                'file': fname, 'start': left[0][0], 'end': left[-1][0],
                'lines': len(left), 'ids': [t for _, t in left], 'end_replay': None,
            })
    rows.sort(key=lambda r: (r['file'], r['start']))
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dump', default='ast_dump.json')
    ap.add_argument('--out', default='')
    ap.add_argument('--replay', action='store_true', help='在 end_replay 处截断（gallery 回放段）')
    ap.add_argument('--export', default='', help='导出某个 label 的逐行文档')
    ap.add_argument('--min-lines', type=int, default=0)
    a = ap.parse_args()

    labels, defaults = load(a.dump)
    rows = build(labels, defaults, replay=a.replay)

    if a.export:
        want = [r for r in rows if r['label'] == a.export]
        if not want:
            print('没有这个 label：%s' % a.export, file=sys.stderr)
            return 1
        r = want[0]
        out = a.out or ('scene_%s.md' % a.export)
        with io.open(out, 'w', encoding='utf-8', newline='\n') as fh:
            fh.write('# %s  (%s %d-%d, %d 行)\n\n' % (r['label'], r['file'], r['start'], r['end'], r['lines']))
            for tid in r['ids']:
                rec = defaults[tid]
                who = rec.get('who') or ''
                fh.write('[%s] %s｜EN: %s\n' % (tid, who, norm(rec.get('what') or '')))
        print('%s：%d 行 → %s' % (r['label'], r['lines'], out))
        return 0

    out = a.out or 'scenes.tsv'
    tot = sum(r['lines'] for r in rows)
    with io.open(out, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('label\tfile\tstart\tend\tlines\tend_replay\tfirst_id\tlast_id\n')
        for r in rows:
            if r['lines'] < a.min_lines:
                continue
            fh.write('%s\t%s\t%d\t%d\t%d\t%s\t%s\t%s\n'
                     % (r['label'], r['file'], r['start'], r['end'], r['lines'],
                        r['end_replay'] or '', r['ids'][0] if r['ids'] else '',
                        r['ids'][-1] if r['ids'] else ''))
    empty = len([r for r in rows if r['lines'] == 0])
    print('场景 %d｜语句 %d / 引擎 %d（%.1f%%）｜空场景 %d → %s'
          % (len(rows), tot, len(defaults), 100.0 * tot / len(defaults), empty, out))
    return 0


if __name__ == '__main__':
    sys.exit(main())
