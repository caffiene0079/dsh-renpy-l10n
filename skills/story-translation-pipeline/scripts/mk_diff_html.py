# -*- coding: utf-8 -*-
"""两版译文对照 HTML：初译（Index） vs 最终产物（校对装机版），带逐字差异标记。

- 同一行内把不同的字/词用 <mark> 标出来，红色=只在初译、绿色=只在终稿
- 顶部按钮可切换「全部 / 只看有差异」
- 原文可折叠

用法：
  python mk_diff_html.py --en act_001_en.md --mt act_001_zh_nailong.md \
      --final <终稿.txt> --out act_001_差异对照.html
"""
import argparse
import difflib
import html
import io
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

CSS = """
body{font:14px/1.7 "Segoe UI","Microsoft YaHei",sans-serif;margin:24px;color:#1b1b1b;background:#fafafa}
h1{font-size:18px;margin:0 0 4px}
.meta{color:#666;margin-bottom:14px;font-size:13px}
.bar{margin:0 0 14px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
button{font:inherit;font-size:13px;padding:4px 12px;border:1px solid #cbd5e0;background:#fff;border-radius:4px;cursor:pointer}
button.on{background:#2d3748;color:#fff;border-color:#2d3748}
table{border-collapse:collapse;width:100%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.08)}
th{position:sticky;top:0;background:#2d3748;color:#fff;text-align:left;padding:8px 10px;font-weight:600;font-size:13px;z-index:2}
td{border-bottom:1px solid #eee;padding:8px 10px;vertical-align:top}
tr:nth-child(even) td{background:#fbfbfd}
.id{color:#999;font-variant-numeric:tabular-nums;white-space:nowrap;width:44px}
.sp{color:#7b8794;font-size:12px;white-space:nowrap;width:60px}
.en{color:#888;font-size:12.5px;width:26%}
.ref{width:34%}
.hyp{width:34%}
del{background:#ffd7d5;color:#9b2c2c;text-decoration:line-through}
ins{background:#c6f6d5;color:#22543d;text-decoration:none}
h2{font-size:15px;margin:22px 0 8px;padding:6px 10px;background:#edf2f7;border-left:3px solid #4a5568}
.hide{display:none}
"""

JS = """
function onlyDiff(on){
  document.querySelectorAll('tr[data-same="1"]').forEach(function(tr){
    tr.classList.toggle('hide', on);
  });
  document.getElementById('btnAll').classList.toggle('on', !on);
  document.getElementById('btnDiff').classList.toggle('on', on);
}
"""


def inline_diff(a, b):
    """逐字 diff：a=初译(旧)，b=终稿(新)。返回 (a_html, b_html)。"""
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    ao, bo = [], []
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        sa, sb = a[i1:i2], b[j1:j2]
        if op == 'equal':
            ao.append(html.escape(sa))
            bo.append(html.escape(sb))
        else:
            if sa:
                ao.append('<del>%s</del>' % html.escape(sa))
            if sb:
                bo.append('<ins>%s</ins>' % html.escape(sb))
    return ''.join(ao), ''.join(bo)


LINE = re.compile(r'^\[(\d+)\]\s*(.*)$')
SCENE = re.compile(r'^##\s+(.*)$')


def parse_md(path):
    scenes, cur_title, cur_rows, pending = [], '', [], None
    for raw in io.open(path, encoding='utf-8'):
        line = raw.rstrip('\n')
        m = SCENE.match(line)
        if m:
            if cur_rows:
                scenes.append((cur_title, cur_rows))
            cur_title, cur_rows, pending = m.group(1).strip(), [], None
            continue
        m = LINE.match(line)
        if m:
            rid, rest = int(m.group(1)), m.group(2).strip()
            if rest and len(rest) < 20 and not re.search(r'[。！？，、；：]', rest) and not re.search(r'[a-zA-Z]{4,}', rest):
                pending = (rid, rest)
            else:
                cur_rows.append((rid, '', rest))
                pending = None
            continue
        if pending is not None and line.strip():
            cur_rows.append((pending[0], pending[1], line.strip()))
            pending = None
    if cur_rows:
        scenes.append((cur_title, cur_rows))
    return scenes


def parse_final(path):
    out = {}
    for line in io.open(path, encoding='utf-8'):
        m = LINE.match(line.rstrip('\n'))
        if m:
            out[int(m.group(1))] = m.group(2)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--en', required=True)
    ap.add_argument('--mt', required=True)
    ap.add_argument('--final', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--title', default='初译 vs 最终产物')
    ap.add_argument('--mt-label', default='初译')
    ap.add_argument('--final-label', default='最终产物')
    args = ap.parse_args()

    en_scenes = parse_md(args.en)
    mt_scenes = parse_md(args.mt)
    fin = parse_final(args.final)
    mt = {}
    for _, rows in mt_scenes:
        for rid, who, txt in rows:
            mt[rid] = (who, txt)

    total = same = 0
    body = []
    head = ('<table><thead><tr><th>id</th><th>speaker</th><th>原文</th>'
            '<th>%s</th><th>%s</th></tr></thead><tbody>'
            % (html.escape(args.mt_label), html.escape(args.final_label)))
    for title, rows in en_scenes:
        body.append('<h2>%s <span style="font-weight:400;color:#718096">[%d]–[%d]，%d 行</span></h2>%s'
                    % (html.escape(title), rows[0][0], rows[-1][0], len(rows), head))
        for rid, who, en in rows:
            mwho, mtxt = mt.get(rid, ('', ''))
            ftxt = fin.get(rid, '')
            who2 = who or mwho
            total += 1
            if ftxt.strip() == mtxt.strip():
                same += 1
                a_html, b_html = html.escape(mtxt), html.escape(ftxt)
                flag = '1'
            else:
                a_html, b_html = inline_diff(mtxt, ftxt)
                flag = '0'
            body.append("<tr data-same='%s'><td class='id'>%d</td><td class='sp'>%s</td>"
                        "<td class='en'>%s</td><td class='ref'>%s</td><td class='hyp'>%s</td></tr>"
                        % (flag, rid, html.escape(who2), html.escape(en), a_html, b_html))
        body.append('</tbody></table>')

    diff = total - same
    parts = ['<!doctype html><html lang="zh"><head><meta charset="utf-8">',
             '<title>%s</title>' % html.escape(args.title),
             '<style>%s</style><script>%s</script></head><body>' % (CSS, JS),
             '<h1>%s</h1>' % html.escape(args.title),
             '<div class="meta">共 %d 行；<strong>完全相同 %d 行，有差异 %d 行（%.1f%%）</strong>。'
             '行内标记：<del>红删除线</del>=初译有、终稿改了；<ins>绿底</ins>=终稿新增或改写。</div>'
             % (total, same, diff, 100.0 * diff / max(1, total)),
             '<div class="bar"><button id="btnAll" class="on" onclick="onlyDiff(false)">全部 %d 行</button>'
             '<button id="btnDiff" onclick="onlyDiff(true)">只看差异 %d 行</button></div>' % (total, diff)]
    parts.extend(body)
    parts.append('</body></html>')
    io.open(args.out, 'w', encoding='utf-8').write('\n'.join(parts))
    print('输出 -> %s' % args.out)
    print('共 %d 行：相同 %d，差异 %d（%.1f%%）' % (total, same, diff, 100.0 * diff / max(1, total)))


if __name__ == '__main__':
    main()
