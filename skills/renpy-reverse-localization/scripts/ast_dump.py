# -*- coding: utf-8 -*-
"""从运行中的 Ren'Py 引擎导出 AST：label 区间 + 全部语句的 id 与位置。

用法：
  python ast_dump.py --game "<游戏目录>" --out ast_dump.json

原理：往 game/ 里临时放一个 zz_ast_dump.rpy，注册 `astdump` 自定义命令；
用游戏自带的 console python 跑它，命令执行完把 JSON 写到 basedir，随后删掉临时文件。

为什么不用文本匹配：见 references/scene-extraction.md。
"""
import argparse
import glob
import io
import json
import os
import shutil
import subprocess
import sys

# 强制 UTF-8 输出（Windows 控制台默认 GBK，被管道捕获时中文会乱码）
try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

RPY = r'''init -100 python:

    def _zz_dump_command():
        import json, io, os
        import renpy.ast as ast

        script = renpy.game.script
        tr = script.translator

        def _is_block(x):
            return (isinstance(x, (list, tuple)) and x
                    and hasattr(x[0], 'linenumber'))

        def walk(block, out):
            for n in block:
                out.append(n)
                b = getattr(n, 'block', None)
                if _is_block(b):
                    walk(b, out)
                # entries 的形状随节点类型变：if -> (cond, block)，menu -> (label, cond, block)
                for e in (getattr(n, 'entries', None) or []):
                    if not isinstance(e, (list, tuple)):
                        continue
                    for part in e:
                        if _is_block(part):
                            walk(part, out)

        labels = {}
        for name, node in script.namemap.items():
            name = getattr(name, 'name', name)
            if not isinstance(name, str):
                name = str(name)
            if not isinstance(node, ast.Label):
                continue
            nodes = []
            walk(node.block, nodes)
            lines = [getattr(n, 'linenumber', 0) for n in nodes]
            lines = [x for x in lines if x]
            er = None
            for n in nodes:
                code = getattr(n, 'code', None)
                src = (getattr(code, 'source', '') or '')
                if 'end_replay' in src:
                    ln = getattr(n, 'linenumber', 0)
                    if ln and (er is None or ln < er):
                        er = ln
            labels[name] = {
                'file': node.filename,
                'start': node.linenumber,
                'block_end': max(lines) if lines else node.linenumber,
                'end_replay': er,
                'nodes': len(nodes),
            }

        def _say_text(node):
            w = getattr(node, 'what', None)
            if w:
                return (getattr(node, 'who', '') or ''), w
            for child in (getattr(node, 'block', None) or []):
                w = getattr(child, 'what', None)
                if w:
                    return (getattr(child, 'who', '') or ''), w
            return '', ''

        defaults = {}
        for tid, node in (getattr(tr, 'default_translates', None) or {}).items():
            if not isinstance(tid, str):
                tid = str(tid)
            who, what = _say_text(node)
            defaults[tid] = {
                'file': getattr(node, 'filename', ''),
                'line': getattr(node, 'linenumber', 0),
                'who': who,
                'what': what,
            }

        dest = os.path.join(config.basedir, 'ast_dump.json')
        txt = json.dumps({'labels': labels, 'defaults': defaults}, ensure_ascii=False, indent=1)
        with io.open(dest, 'wb') as fh:
            fh.write(txt.encode('utf-8'))
        print('labels=%d defaults=%d -> %s' % (len(labels), len(defaults), dest))
        return False

    renpy.arguments.register_command("astdump", lambda: _zz_dump_command())
'''


def find_python(game):
    pats = [
        os.path.join(game, 'lib', 'py3-windows-x86_64', 'python.exe'),
        os.path.join(game, 'lib', 'py3-windows-i686', 'python.exe'),
        os.path.join(game, 'lib', 'windows-x86_64', 'python.exe'),
        os.path.join(game, 'lib', 'windows-i686', 'python.exe'),
    ]
    for p in pats:
        if os.path.isfile(p):
            return p
    for p in glob.glob(os.path.join(game, 'lib', '**', 'python.exe'), recursive=True):
        return p
    return None


def find_entry(game):
    for n in sorted(os.listdir(game)):
        if n.endswith('.py') and n not in ('renpy.py',):
            return n
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--game', required=True, help='游戏根目录（含 game/ 与 lib/）')
    ap.add_argument('--out', default='ast_dump.json')
    ap.add_argument('--entry', default='', help='入口 .py，默认自动找')
    ap.add_argument('--keep', action='store_true', help='保留临时 rpy，便于排错')
    a = ap.parse_args()

    game = os.path.abspath(a.game)
    py = find_python(game)
    entry = a.entry or find_entry(game)
    if not py or not entry:
        print('找不到 console python 或入口 .py', file=sys.stderr)
        return 2

    gdir = os.path.join(game, 'game')
    rpy = os.path.join(gdir, 'zz_ast_dump.rpy')
    rpyc = os.path.join(gdir, 'zz_ast_dump.rpyc')
    dump = os.path.join(game, 'ast_dump.json')
    for f in (rpyc, dump):
        if os.path.isfile(f):
            os.remove(f)
    io.open(rpy, 'w', encoding='utf-8', newline='\n').write(RPY)

    try:
        r = subprocess.run([py, entry, game, 'astdump'], cwd=game,
                           capture_output=True, timeout=600)
        out = (r.stdout or b'').decode('utf-8', 'replace') + (r.stderr or b'').decode('utf-8', 'replace')
        for line in out.strip().splitlines()[-5:]:
            print('  ' + line)
        if not os.path.isfile(dump):
            print('没生成 dump（退出码 %s）' % r.returncode, file=sys.stderr)
            return 1
        shutil.copyfile(dump, os.path.abspath(a.out))
        d = json.load(io.open(a.out, encoding='utf-8'))
        print('label %d｜语句 %d → %s' % (len(d['labels']), len(d['defaults']), a.out))
        return 0
    finally:
        if not a.keep:
            for f in (rpy, rpyc):
                if os.path.isfile(f):
                    os.remove(f)
        if os.path.isfile(dump):
            os.remove(dump)


if __name__ == '__main__':
    sys.exit(main())
