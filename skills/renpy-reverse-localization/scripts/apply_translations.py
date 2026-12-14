#!/usr/bin/env python
"""Assemble translated chapter shards into a Ren'Py `translate <lang> <id>:` patch.

Two things make this correct where a naive assembler is wrong:

1. Duplicate identifiers. Ren'Py appends _1, _2 ... when the very same code repeats
   inside one label (renpy/translation/__init__.py, unique_identifier). A few percent
   of a typical game is affected, so translations are aligned by ROW POSITION per
   chapter and the identifiers are recomputed in order -- never keyed off the printed
   identifier.

2. Junk rows. The line scanner also picks up screen properties (`imagebutton auto
   "gui/..."`, `text "..."`) which are not dialogue; they are dropped by keyword /
   asset-path / placeholder rules.

Usage:
  python apply_translations.py <chapters_dir> <shards_tsv_dir> <out_rpy> <language>
                              [manual_tsv_dir] [--manifest PATH]
"""
import collections
import glob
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

ASSET = re.compile(r"^(gui|images|audio|fonts|video)/|\.(png|webp|jpg|jpeg|ogg|mp3|webm|ttf|otf|rpyb)$", re.I)
IDENT_ONLY = re.compile(r"^[A-Za-z_][A-Za-z0-9_.]*$")
PLACEHOLDER_ONLY = re.compile(r"^(\[[^\[\]]+\]|%\([^)]+\)s)([\s.…,，、!！?？]|\\n)*$")
PUNCT_ONLY = re.compile(r"^[\s.…·\-—!?,，。！？、:；;]+$")
COLOR_LITERAL = re.compile(r"^#[0-9a-fA-F]{3,8}$")

# screen-language keywords that the scanner mistakes for a speaker
BAD_WHO = {"imagebutton", "textbutton", "add", "text", "if", "key", "style", "label", "menu",
           "screen", "translate", "define", "default", "hbox", "vbox", "frame", "button",
           "timer", "for", "python", "init", "jump", "call", "scene", "show", "hide", "with",
           "play", "stop", "pause", "return", "value", "bar", "on", "contains", "use", "nvl"}

# characters CJK fonts commonly lack -> substitution applied at build time
GLYPH_FIX = {"\u2764": "\u2665", "\u2588": "\u25a0", "\u200b": "", "\U0001f42e": "",
             "\U0001f609": "", "\ufe0f": ""}


def is_nontext(text):
    t = (text or "").strip()
    if not t:
        return True
    if ASSET.search(t):
        return True
    if " " not in t and t.isalpha() and len(t) < 40:
        return True
    return bool(IDENT_ONLY.match(t) or PLACEHOLDER_ONLY.match(t) or PUNCT_ONLY.match(t)
                or COLOR_LITERAL.match(t))


def sanitise(zh):
    for bad, good in GLYPH_FIX.items():
        zh = zh.replace(bad, good)
    return zh


def escape(zh):
    return zh.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")


def load_rows(path):
    with open(path, encoding="utf-8") as fh:
        lines = [l.rstrip("\n") for l in fh if l.strip()]
    header = lines[0].split("\t")
    return [dict(zip(header, (l.split("\t") + [""] * len(header))[:len(header)])) for l in lines[1:]]


def read_pairs(path):
    out = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.rstrip("\n")
            if not line.strip():
                continue
            parts = line.split("\t")
            if parts[0].strip() == "identifier":
                continue
            out.append(parts[1] if len(parts) > 1 else "")
    return out


def disambiguate(rows):
    used = set()
    counters = collections.Counter()
    ids = []
    for r in rows:
        base = r["identifier"]
        label = base.rsplit("_", 1)[0]
        if base not in used:
            ident = base
        else:
            n = counters[label] + 1
            ident = "%s_%d" % (base, n)
            while ident in used:
                n += 1
                ident = "%s_%d" % (base, n)
            counters[label] = n
        used.add(ident)
        ids.append(ident)
    return ids


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    manifest = None
    for a in sys.argv[1:]:
        if a.startswith("--manifest="):
            manifest = a.split("=", 1)[1]
    if len(args) < 4:
        sys.exit(__doc__)
    chapters_dir, shards_tsv_dir, out_rpy, language = args[0], args[1], args[2], args[3]
    manual_dirs = args[4].split(";") if len(args) > 4 else []

    if manifest is None:
        manifest = os.path.join(os.path.dirname(os.path.abspath(chapters_dir)), "shards", "manifest.json")
    with open(manifest, encoding="utf-8") as fh:
        entries = json.load(fh)

    per_chapter = collections.defaultdict(list)
    for m in entries:
        per_chapter[m["chapter"]].append((m["start"], m["shard"], m["lines"]))

    manual = {}
    for d in manual_dirs:
        for path in sorted(glob.glob(os.path.join(d, "*.tsv"))):
            with open(path, encoding="utf-8") as fh:
                for line in fh:
                    parts = line.rstrip("\n").split("\t")
                    if len(parts) >= 2 and parts[0].strip() and parts[0].strip() != "identifier":
                        manual[parts[0].strip()] = parts[1]

    blocks, stats = [], collections.Counter()

    for path in sorted(glob.glob(os.path.join(chapters_dir, "*.tsv"))):
        chapter = os.path.splitext(os.path.basename(path))[0]
        rows = load_rows(path)
        ids = disambiguate(rows)

        translated = [None] * len(rows)
        for start, shard, n in sorted(per_chapter.get(chapter, [])):
            out_path = os.path.join(shards_tsv_dir, shard)
            if not os.path.exists(out_path):
                stats["shards_missing"] += 1
                continue
            pairs = read_pairs(out_path)
            if len(pairs) != n:
                stats["shard_row_mismatch"] += 1
            for i, zh in enumerate(pairs):
                if start + i < len(translated):
                    translated[start + i] = zh

        for i, r in enumerate(rows):
            zh = translated[i]
            if zh is None:
                zh = manual.get(r["identifier"])
                if zh is None:
                    stats["rows_untranslated"] += 1
                    continue
            if r["who"] in BAD_WHO:
                stats["rows_bad_speaker"] += 1
                continue
            if is_nontext(r["english"]):
                stats["rows_nontext"] += 1
                continue
            if not zh.strip():
                stats["rows_empty"] += 1
                continue
            parts = []
            if r["who"]:
                parts.append(r["who"])
            parts.append('"%s"' % escape(sanitise(zh)))
            if r.get("with"):
                parts += ["with", r["with"]]
            blocks.append("translate %s %s:\n    %s\n" % (language, ids[i], " ".join(parts)))
            stats["blocks"] += 1

    header = ("# generated by renpy-reverse-localization/scripts/apply_translations.py\n"
              "# %d translate blocks, language=%s\n\n" % (len(blocks), language))
    with open(out_rpy, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(header)
        fh.write("\n".join(blocks))

    for k in ("blocks", "rows_untranslated", "rows_nontext", "rows_bad_speaker",
              "rows_empty", "shards_missing", "shard_row_mismatch"):
        print("%-22s %s" % (k, stats[k]))
    print("output ->", out_rpy)


if __name__ == "__main__":
    main()
