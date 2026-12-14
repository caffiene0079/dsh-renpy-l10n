#!/usr/bin/env python
"""Run unrpyc.py with multiprocessing forcibly disabled.

Sanboxes and restricted Windows environments deny CreateNamedPipe, so
multiprocessing.Pool dies with PermissionError [WinError 5]. unrpyc already ships a
single-threaded mock Pool; it only selects it when `import _multiprocessing` fails.
Putting None into sys.modules makes that import raise ImportError, which trips the
fallback path.

Usage:
    python unrpyc_run.py [-c] [--try-harder] <file-or-dir> [<file-or-dir> ...]

Expects unrpyc at <this skill>/../tools/unrpyc or at $UNRPYC_DIR.
"""
import os
import runpy
import sys

# 强制 UTF-8 输出（Windows 控制台默认 GBK，被管道捕获时中文会乱码）
try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))


def find_unrpyc():
    env = os.environ.get("UNRPYC_DIR")
    if env and os.path.exists(os.path.join(env, "unrpyc.py")):
        return env
    for cand in (
        os.path.join(HERE, "..", "tools", "unrpyc"),
        os.path.join(HERE, "unrpyc"),
        os.path.join(os.getcwd(), "unrpyc"),
    ):
        cand = os.path.abspath(cand)
        if os.path.exists(os.path.join(cand, "unrpyc.py")):
            return cand
    sys.exit("unrpyc not found: set UNRPYC_DIR or clone it to <skill>/tools/unrpyc")


def main():
    tool = find_unrpyc()
    sys.modules["_multiprocessing"] = None      # forces unrpyc's single-threaded mock
    sys.path.insert(0, tool)
    sys.argv = [os.path.join(tool, "unrpyc.py")] + sys.argv[1:]
    runpy.run_path(os.path.join(tool, "unrpyc.py"), run_name="__main__")


if __name__ == "__main__":
    main()
