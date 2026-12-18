# -*- coding: utf-8 -*-
"""Bridge: story-text-prep labeled scenes <-> Index-Translate bare scenes.

story-text-prep emits:
    [1001] Guard｜EN: The gate closes at dusk.｜ZH:
Index-Translate (translate.py) expects/emits bare delimiter fields:
    [1001] Guard｜The gate closes at dusk.
    [1001] Guard｜The gate closes at dusk.｜译文
proofreading-pipeline (and the RPG Maker batch contract) wants the labeled form again.

Usage:
    python scene_format.py to-index --in <prep_scenes_dir> --out <index_in_dir>
    python scene_format.py to-prep  --prep <original_prep_dir> \
        --translated <translated_unmasked_dir> --out <proof_input_dir>

The two commands handle one file or a directory of .md files.  They refuse
silent row loss: every prep row must appear exactly once in the translated file.
"""
from __future__ import annotations

import argparse
import io
import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

PREP_RE = re.compile(r"^\[([^\]]+)\]\s*(.*?)\s*｜EN:\s*(.*?)\s*｜ZH:\s*(.*)$")
BARE_RE = re.compile(r"^\[([^\]]+)\]\s*(.*?)\s*｜(.+)$")
HEADING_RE = re.compile(r"^#")


def input_files(path: str):
    if os.path.isfile(path):
        return [(os.path.basename(path), path)]
    if not os.path.isdir(path):
        raise SystemExit("not a file or directory: %s" % path)
    return [
        (n, os.path.join(path, n))
        for n in sorted(os.listdir(path))
        if n.lower().endswith(".md") and os.path.isfile(os.path.join(path, n))
    ]


def parse_prep(path: str):
    header, rows = "", []
    for no, raw in enumerate(io.open(path, encoding="utf-8-sig"), 1):
        line = raw.rstrip("\n")
        if not line.strip():
            continue
        if HEADING_RE.match(line):
            if header:
                raise SystemExit("%s:%d multiple # headings are not supported; use single-scene prep files, not batches" % (path, no))
            header = line
            continue
        m = PREP_RE.match(line)
        if not m:
            raise SystemExit("%s:%d not a labeled prep line: %r" % (path, no, line[:120]))
        rows.append({
            "id": m.group(1), "speaker": m.group(2).strip(),
            "en": m.group(3), "prep_zh": m.group(4),
        })
    if not rows:
        raise SystemExit("%s: no labeled prep rows found" % path)
    return header, rows


def parse_translation(path: str):
    """Return {id: translated_zh} from either labeled or bare translated rows."""
    out = {}
    for no, raw in enumerate(io.open(path, encoding="utf-8-sig"), 1):
        line = raw.rstrip("\n")
        if not line.strip() or HEADING_RE.match(line):
            continue
        m = PREP_RE.match(line)
        if m:
            zh = m.group(4)
        else:
            m = BARE_RE.match(line)
            if not m:
                raise SystemExit("%s:%d not a scene line: %r" % (path, no, line[:120]))
            parts = m.group(3).split("｜")
            if len(parts) < 2:
                raise SystemExit("%s:%d expected bare translated `EN｜ZH`: %r" % (path, no, line[:120]))
            zh = parts[-1]
        rid = m.group(1)
        if rid in out:
            raise SystemExit("%s:%d duplicate id %s" % (path, no, rid))
        out[rid] = zh
    return out


def cmd_to_index(args):
    files = input_files(args.inp)
    os.makedirs(args.out, exist_ok=True)
    total = 0
    for name, path in files:
        header, rows = parse_prep(path)
        lines = ([header, ""] if header else []) + [
            "[%s] %s｜%s" % (r["id"], r["speaker"], r["en"]) for r in rows
        ]
        io.open(os.path.join(args.out, name), "w", encoding="utf-8", newline="\n").write(
            "\n".join(lines) + "\n")
        total += len(rows)
    print("to-index: %d files, %d rows -> %s" % (len(files), total, args.out))
    return 0


def cmd_to_prep(args):
    prep_files = input_files(args.prep)
    tr_dir = args.translated
    os.makedirs(args.out, exist_ok=True)
    total = 0
    for name, prep_path in prep_files:
        tr_path = os.path.join(tr_dir, name) if os.path.isdir(tr_dir) else tr_dir
        if not os.path.exists(tr_path):
            raise SystemExit("missing translated file for %s: %s" % (name, tr_path))
        header, rows = parse_prep(prep_path)
        translated = parse_translation(tr_path)
        prep_ids = {r["id"] for r in rows}
        missing = [r["id"] for r in rows if r["id"] not in translated]
        extra = sorted(set(translated) - prep_ids)
        if missing or extra:
            raise SystemExit("%s: id mismatch missing=%s extra=%s" % (name, missing[:10], extra[:10]))
        lines = ([header, ""] if header else []) + [
            "[%s] %s｜EN: %s｜ZH: %s" % (
                r["id"], r["speaker"], r["en"], translated[r["id"]])
            for r in rows
        ]
        io.open(os.path.join(args.out, name), "w", encoding="utf-8", newline="\n").write(
            "\n".join(lines) + "\n")
        total += len(rows)
    print("to-prep: %d files, %d rows -> %s" % (len(prep_files), total, args.out))
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("to-index", help="labeled story-text-prep scene -> Index bare scene")
    p.add_argument("--in", dest="inp", required=True)
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_to_index)
    p = sub.add_parser("to-prep", help="translated bare scene -> labeled proofreading scene")
    p.add_argument("--prep", required=True, help="original labeled prep file or directory")
    p.add_argument("--translated", required=True, help="translated bare file, or directory")
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_to_prep)
    args = ap.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
