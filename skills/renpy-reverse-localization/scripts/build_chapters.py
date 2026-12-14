#!/usr/bin/env python
"""Split the translatable dialogue into chapter files for context-aware re-translation.

One chapter = one source .rpy file (the game is organised that way: script.rpy is the
prologue, Scripts/Canon/V7..V17 are the story chapters, one file per character route...).

Each row keeps the identifier (so the finished Chinese can be emitted as a
`translate Chinese <identifier>:` block) plus speaker, with-clause, the English source,
and the previous/next line of the same file as context.

Usage: python build_chapters.py <src_dir> <tl_dir> <out_dir>
"""
import collections
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import idmatch  # noqa: E402

# 强制 UTF-8 输出（Windows 控制台默认 GBK，被管道捕获时中文会乱码）
try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

SAY_LINE = idmatch.SAY_RE
LABEL_RE = idmatch.LABEL_RE
CHOICE_RE = idmatch.CHOICE_RE


def iter_file_says(path):
    """Yield (label, ident, who, with_, english) in file order."""
    label = None
    in_menu = 0
    menu_indent = None
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            raw = line.rstrip("\n")
            stripped = raw.strip()

            m = LABEL_RE.match(raw)
            if m:
                label = m.group("name")
                in_menu = 0
                menu_indent = None
                continue
            if label is None:
                continue

            if stripped.startswith("menu"):
                in_menu = 1
                menu_indent = len(raw) - len(raw.lstrip())
                continue
            if in_menu:
                indent = len(raw) - len(raw.lstrip())
                if stripped and indent <= menu_indent:
                    in_menu = 0
                else:
                    continue

            if CHOICE_RE.match(raw):
                continue

            parsed = idmatch.parse_say_line(raw)
            if not parsed:
                continue
            who, attributes, what, with_ = parsed
            ident = label.replace(".", "_") + "_" + idmatch.digest_of(who, attributes, what, with_)
            yield label, ident, who, with_, what


def main():
    src_dir, tl_dir, out_dir = sys.argv[1], sys.argv[2], sys.argv[3]
    os.makedirs(out_dir, exist_ok=True)

    tl = idmatch.load_tl(tl_dir)

    chapters = []
    for root, dirs, files in os.walk(src_dir):
        dirs[:] = [d for d in dirs if d != "tl"]
        for fn in sorted(files):
            if not fn.endswith(".rpy"):
                continue
            path = os.path.join(root, fn)
            rel = os.path.relpath(path, src_dir).replace("\\", "/")
            rows = list(iter_file_says(path))
            if not rows:
                continue
            chapters.append((rel, rows))

    # biggest chapters first is a bad reading order; keep the script's own file order
    # but surface counts so batches can be planned
    manifest = []
    index = 0
    for rel, rows in chapters:
        index += 1
        slug = re.sub(r"[^A-Za-z0-9]+", "_", os.path.splitext(rel)[0]).strip("_")
        name = f"{index:02d}_{slug}.tsv"
        out_path = os.path.join(out_dir, name)
        with open(out_path, "w", encoding="utf-8", newline="") as fh:
            fh.write("idx\tidentifier\twho\twith\told_zh\tenglish\tprev\tnext\n")
            for i, (label, ident, who, with_, what) in enumerate(rows):
                prev = rows[i - 1][4] if i > 0 else ""
                nxt = rows[i + 1][4] if i + 1 < len(rows) else ""
                clean = lambda s: (s or "").replace("\t", " ").replace("\n", "\\n")
                fh.write("\t".join([
                    str(i), ident, who or "", with_ or "",
                    clean(tl.get(ident, "")), clean(what), clean(prev), clean(nxt),
                ]) + "\n")
        manifest.append({
            "index": index,
            "file": name,
            "source": rel,
            "lines": len(rows),
            "english_chars": sum(len(r[4]) for r in rows),
        })

    with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=1)

    total_lines = sum(m["lines"] for m in manifest)
    total_chars = sum(m["english_chars"] for m in manifest)
    print(f"chapters: {len(manifest)}   dialogue lines: {total_lines}   english chars: {total_chars}")
    for m in manifest:
        print(f"  {m['file']:<44} {m['lines']:>5} lines  {m['english_chars']:>7} chars")


if __name__ == "__main__":
    main()
