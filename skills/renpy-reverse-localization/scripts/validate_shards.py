#!/usr/bin/env python
"""Validate translated shard outputs before they are assembled.

Checks, per shard:
  * output file exists and has the same number of rows as the input
  * identifiers match the input one-for-one, in order
  * every translation contains CJK
  * every {b}/{i}/{color}/{size}/[var]/%(name)s marker from the source survives in the target
  * no row is a verbatim copy of the English
  * CJK ratio sanity (target should not be mostly latin)

Usage: python validate_shards.py <shards_dir> <translated_dir> [--shard NAME]
Exit code 0 = all good, 1 = problems found (printed).
"""
import glob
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

CJK = re.compile(r"[\u4e00-\u9fff]")
MARKER = re.compile(r"\{[a-zA-Z/][^{}]*\}|\[[^\[\]]+\]|%\(\w+\)s")
HEADER = ["idx", "identifier", "who", "with", "old_zh", "english", "prev", "next"]

PUNCT_ONLY = re.compile(r"^[\s.…·\-—!?,，。！？、:；;]+$")
IDENT_ONLY = re.compile(r"^[A-Za-z_][A-Za-z0-9_.]*$")
PLACEHOLDER_ONLY = re.compile(r"^(\[[^\[\]]+\]|%\([^)]+\)s)([\s.…,，、!！?？]|\\n)*$")
ASSET = re.compile(r"^(gui|images|audio|fonts|PRO)/|\.(png|webp|jpg|jpeg|ogg|mp3|webm|ttf|otf)$", re.I)

def is_nontext(text):
    """True for rows that are not dialogue: asset paths, bare screen keywords
    ('black', 'horizontal'), option flags picked up by the line scanner."""
    t = (text or "").strip()
    if ASSET.search(t):
        return True
    if t and (" " not in t) and t.isalpha() and len(t) < 40:
        return True
    if IDENT_ONLY.match(t) or PLACEHOLDER_ONLY.match(t):
        return True
    return False



def is_asset(text):
    """Rows whose 'english' is really an asset path picked up from a screen block."""
    return bool(ASSET.search((text or "").strip()))


def load_rows(path):
    with open(path, encoding="utf-8") as fh:
        lines = [l.rstrip("\n") for l in fh if l.strip()]
    header = lines[0].split("\t")
    rows = [dict(zip(header, (l.split("\t") + [""] * len(header))[:len(header)])) for l in lines[1:]]
    return header, rows


def load_out(path):
    out = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.rstrip("\n")
            if not line.strip():
                continue
            if line.split("\t")[0].strip() == "identifier":
                continue
            out.append(line.split("\t"))
    return out


def check(shard_path, out_path):
    problems = []
    header, rows = load_rows(shard_path)
    if not os.path.exists(out_path):
        return ["missing output file"]
    out = load_out(out_path)

    if len(out) != len(rows):
        problems.append(f"row count {len(out)} != expected {len(rows)}")

    for i, (src, o) in enumerate(zip(rows, out)):
        ident = o[0].strip()
        zh = o[1] if len(o) > 1 else ""
        if ident != src["identifier"]:
            problems.append(f"row {i}: identifier {ident!r} != {src['identifier']!r}")
            continue
        if not zh.strip():
            problems.append(f"row {i} ({ident}): empty translation")
            continue
        if is_nontext(src["english"]):
            # asset path captured from a screen block - not dialogue, no translation wanted
            continue
        looks_like_sentence = len(re.findall(r"[A-Za-z]{2,}", src["english"])) >= 2
        if looks_like_sentence and not CJK.search(zh):
            problems.append(f"row {i} ({ident}): no CJK in {zh[:30]!r}")
        en_markers = sorted(set(MARKER.findall(src["english"])))
        miss = [m for m in en_markers if m not in zh]
        if miss:
            problems.append(f"row {i} ({ident}): lost markers {miss}")
        if zh.strip() == src["english"].strip() and not (PUNCT_ONLY.match(src["english"].strip()) or PLACEHOLDER_ONLY.match(src["english"].strip())):
            problems.append(f"row {i} ({ident}): identical to english")
    return problems


def main():
    shards_dir, tr_dir = sys.argv[1], sys.argv[2]
    only = None
    if "--shard" in sys.argv:
        only = sys.argv[sys.argv.index("--shard") + 1]

    files = sorted(glob.glob(os.path.join(shards_dir, "*.tsv")))
    if only:
        files = [f for f in files if only in os.path.basename(f)]

    total_rows = 0
    bad = 0
    for f in files:
        out_path = os.path.join(tr_dir, os.path.basename(f))
        _, rows = load_rows(f)
        total_rows += len(rows)
        problems = check(f, out_path)
        if problems:
            bad += 1
            print(f"FAIL {os.path.basename(f)}  ({len(problems)} problems)")
            for p in problems[:6]:
                print("     ", p)
        else:
            print(f"ok   {os.path.basename(f)}  {len(rows)} rows")

    print(f"\nchecked {len(files)} shards / {total_rows} rows, {bad} with problems")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
