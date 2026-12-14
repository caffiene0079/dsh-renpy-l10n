# -*- coding: utf-8 -*-
"""生成「原文 / 初译 / 最终产物」三栏对照 HTML（验收用）。

样式照搬 idxtrans_act1_full.html（同一套 CSS，含 sticky 表头、等宽 id 列）。
默认**不高亮**；只有「最终产物」与「初译」不同时才整行标红——那正是校对/重译的改动点。

用法：
  python mk_compare_html.py <act>                 # 只出 Act 1 即可（默认要求）
  python mk_compare_html.py <act> --out DIR

数据来源（L10N_PROJECT 指向项目 v2 目录）：
  final/act_NNN.txt                  原文 + 初译
  proof_out/act_NNN.*.txt            A 类格式修正（直接改）
  retrans/act_NNN/<id>.md            B 类重译结果

列：id | speaker | 原文 | 初译 | 最终产物 | 标记
"""
import argparse
import html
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

V2 = os.environ.get('L10N_PROJECT') or os.path.abspath('.')
FINAL = os.path.join(V2, 'final')
PROOF = os.path.join(V2, 'proof_out')
RETRANS = os.path.join(V2, 'retrans')
ACTS = os.path.join(V2, 'acts_zh')
LINE = re.compile(r'^\[(\d+)\]\s*(.*)$')
SRC = re.compile(r'^\[(\d+)\]\s*([^｜]*)\｜EN:\s*(.*?)｜ZH:\s*(.*)$')

# 与 idxtrans_act1_full.html 完全一致的样式
CSS = """
body{font:14px/1.7 "Segoe UI","Microsoft YaHei",sans-serif;margin:24px;color:#1b1b1b;background:#fafafa}
h1{font-size:18px;margin:0 0 4px}
.meta{color:#666;margin-bottom:16px;font-size:13px}
table{border-collapse:collapse;width:100%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.08)}
th{position:sticky;top:0;background:#2d3748;color:#fff;text-align:left;padding:8px 10px;font-weight:600;font-size:13px;z-index:2}
td{border-bottom:1px solid #eee;padding:8px 10px;vertical-align:top}
tr:nth-child(even) td{background:#fbfbfd}
.id{color:#999;font-variant-numeric:tabular-nums;white-space:nowrap;width:44px}
.sp{color:#7b8794;font-size:12px;white-space:nowrap;width:60px}
.en{color:#555;width:34%}
.ref{width:28%}
.hyp{width:28%}
.low{background:#fff1f0 !important}
.s{font-size:11px;color:#888;white-space:nowrap;width:60px}
h2{font-size:15px;margin:22px 0 8px;padding:6px 10px;background:#edf2f7;border-left:3px solid #4a5568}
"""


def load_final(act):
    p = os.path.join(FINAL, act + '.txt')
    out = {}
    if os.path.exists(p):
        for line in io.open(p, encoding='utf-8'):
            m = LINE.match(line.rstrip('\n'))
            if m:
                out[int(m.group(1))] = m.group(2)
    return out


def load_scene(act):
    """场景切分 + 原文（初译就是 final）"""
    d = os.path.join(ACTS, act) if os.path.isdir(ACTS) and os.path.isdir(os.path.join(ACTS, act)) else None
    scenes = []
    if d:
        for f in sorted(os.listdir(d)):
            if not f.endswith('.md'):
                continue
            rows = []
            for line in io.open(os.path.join(d, f), encoding='utf-8'):
                m = SRC.match(line.rstrip('\n'))
                if m:
                    rows.append({'id': int(m.group(1)), 'who': m.group(2).strip(),
                                 'en': m.group(3), 'mt': m.group(4)})
            if rows:
                scenes.append((f, rows))
    return scenes


def load_fixes(act):
    out = {}
    if not os.path.isdir(PROOF):
        return out
    files = [f for f in os.listdir(PROOF) if f.startswith(act + '.') and f.endswith('.txt')]
    if not files and os.path.exists(os.path.join(PROOF, act + '.md')):
        files = [act + '.md']
    for f in files:
        for line in io.open(os.path.join(PROOF, f), encoding='utf-8'):
            if line.startswith('A\t'):
                q = line.rstrip('\n').split('\t')
                if len(q) >= 3:
                    out[int(q[1].strip('[]'))] = '\t'.join(q[2:])
    return out


def load_retrans(act):
    d = os.path.join(RETRANS, act)
    out = {}
    if os.path.isdir(d):
        for f in os.listdir(d):
            if f.endswith('.md'):
                txt = io.open(os.path.join(d, f), encoding='utf-8').read()
                m = re.search(r'## 重译\n(.*)$', txt, re.S)
                if m:
                    out[int(f[:-3])] = m.group(1).strip()
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('act', nargs='?', default='act_001')
    ap.add_argument('--out', default=None)
    args = ap.parse_args()
    act = args.act if args.act.startswith('act_') else 'act_' + args.act.zfill(3)
    outdir = args.out or os.path.join(V2, 'review')
    os.makedirs(outdir, exist_ok=True)

    final = load_final(act)
    fixes = load_fixes(act)
    retr = load_retrans(act)
    scenes = load_scene(act)
    if not scenes:
        # 没有场景切分就退化成整幕一张表
        scenes = [('', [{'id': i, 'who': '', 'en': '', 'mt': final[i]} for i in sorted(final)])]

    changed = 0
    total = 0
    parts = ['<!doctype html><html lang="zh"><head><meta charset="utf-8">',
             '<title>%s 对照</title>' % act, '<style>%s</style></head><body>' % CSS,
             '<h1>%s：原文 / 初译 / 最终产物</h1>' % act,
             '<div class="meta">共 __TOTAL__ 行。<strong>默认不高亮</strong>；'
             '<span class="low" style="padding:0 4px">红底</span>=最终产物与初译不同（即校对或重译改过）。'
             '列：id ｜ speaker ｜ 原文 ｜ 初译（机翻） ｜ 最终产物 ｜ 标记</div>']
    HEAD = ('<table><thead><tr><th>id</th><th>speaker</th><th>原文</th>'
            '<th>初译（机翻）</th><th>最终产物</th><th>标记</th></tr></thead><tbody>')
    for fname, rows in scenes:
        if fname:
            parts.append('<h2>%s <span style="font-weight:400;color:#718096">'
                         '[%d]–[%d]，%d 行</span></h2>%s'
                         % (html.escape(fname), rows[0]['id'], rows[-1]['id'], len(rows), HEAD))
        else:
            parts.append(HEAD)
        for r in rows:
            rid = r['id']
            mt = r['mt'] if r['mt'] else final.get(rid, '')
            fin = fixes.get(rid) or retr.get(rid) or mt
            total += 1
            hit = (fin != mt)
            if hit:
                changed += 1
            parts.append(
                "<tr class='%s'><td class='id'>%d</td><td class='sp'>%s</td>"
                "<td class='en'>%s</td><td class='ref'>%s</td><td class='hyp'>%s</td>"
                "<td class='s'>%s</td></tr>"
                % ('low' if hit else '', rid, html.escape(r['who']),
                   html.escape(r['en']), html.escape(mt), html.escape(fin),
                   '改过' if hit else ''))
    parts.append('</tbody></table>')
    parts.append('<div class="meta" style="margin-top:18px">合计 %d 行，其中 <strong>%d 行</strong>'
                 '（%.1f%%）的最终产物与初译不同。</div>' % (total, changed, 100.0 * changed / max(1, total)))
    parts.append('</body></html>')
    parts = [x.replace('__TOTAL__', str(total)) for x in parts]

    out = os.path.join(outdir, act + '.compare.html')
    io.open(out, 'w', encoding='utf-8').write('\n'.join(parts))
    print('%s -> %s（%d 行，高亮 %d 行）' % (act, out, total, changed))


if __name__ == '__main__':
    main()
