#!/usr/bin/env python
"""Exact identifier-level matcher for the Boobies Ren'Py translation.

Ren'Py keys every dialogue translation by an identifier built as
(label + "_" + md5(code + "\\r\\n")[:8])  where code is Say.get_code():
renpy/ast.py:937-971 and renpy/translation/__init__.py:337-357. encode_say_string
lives at renpy/translation/__init__.py:277.

If the reconstruction here reproduces the identifiers that appear in
game/tl/Chinese/*.rpyc, pairing is exact instead of order-based, and every
untranslated line becomes measurable.

Usage:
  python idmatch.py probe   <src_dir> <tl_dir> <label>        # validate on one label
  python idmatch.py build   <src_dir> <tl_dir> <out_json>     # full map + stats
"""
import hashlib
import json
import os
import re
import sys
import collections

# 强制 UTF-8 输出（Windows 控制台默认 GBK，被管道捕获时中文会乱码）
try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

LABEL_RE = re.compile(r'^label\s+(?P<name>[\w.]+)\s*(?:\(.*\))?\s*:\s*$')
BLOCK_RE = re.compile(r'^translate\s+(?P<lang>\w+)\s+(?P<id>\S+?):\s*$')
CHOICE_RE = re.compile(r'^\s*(?:"(?:[^"\\]|\\.)*"\s*:\s*$)')

# <indent> [who] [attributes...] "what" [with X] [nointeract] [(args)]
SAY_RE = re.compile(
    r'^(?P<indent>\s+)'
    r'(?P<pre>[A-Za-z_][\w.]*(?:\s+[A-Za-z_][\w.]*)*\s+)?'
    r'"(?P<what>(?:[^"\\]|\\.)*)"'
    r'(?P<post>.*)$'
)


def unescape(s):
    out = []
    i = 0
    while i < len(s):
        c = s[i]
        if c == "\\" and i + 1 < len(s):
            n = s[i + 1]
            if n == "n":
                out.append("\n")
            elif n == "t":
                out.append("\t")
            elif n == " ":
                out.append(" ")
            else:
                out.append(n)
            i += 2
        else:
            out.append(c)
            i += 1
    return "".join(out)


def encode_say_string(s):
    s = s.replace("\\", "\\\\")
    s = s.replace("\n", "\\n")
    s = s.replace('"', '\\"')
    s = re.sub(r"(?<= ) ", "\\ ", s)
    return '"' + s + '"'


def parse_say_line(line):
    """Return (who, attributes, what, with_) or None."""
    m = SAY_RE.match(line)
    if not m:
        return None
    post = m.group("post").strip()
    if post.startswith(":"):
        return None                      # menu choice, not a say statement
    pre = (m.group("pre") or "").strip()

    who = None
    attributes = ()
    if pre:
        toks = pre.split()
        if toks and toks[0] not in ("with",):
            who = toks[0]
            attributes = tuple(toks[1:])

    with_ = None
    pm = re.match(r'^with\s+([\w.]+)\s*$', post)
    if pm:
        with_ = pm.group(1)
    elif post:
        # say with arguments / nointeract etc. - keep it simple, bail out
        if "nointeract" in post:
            pass
    return who, attributes, unescape(m.group("what")), with_


def get_code(who, attributes, what, with_):
    rv = []
    if who:
        rv.append(who)
    if attributes:
        rv.extend(attributes)
    rv.append(encode_say_string(what))
    if with_:
        rv.append("with")
        rv.append(with_)
    return " ".join(rv)


def digest_of(who, attributes, what, with_):
    code = get_code(who, attributes, what, with_)
    return hashlib.md5((code + "\r\n").encode("utf-8")).hexdigest()[:8]


def iter_source(path):
    """Yield (label, identifier, what_english) per say statement in a source file."""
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

            parsed = parse_say_line(raw)
            if not parsed:
                continue
            who, attributes, what, with_ = parsed
            ident = label.replace(".", "_") + "_" + digest_of(who, attributes, what, with_)
            yield label, ident, what


def iter_tl(path):
    """Yield (ident, translated_text) for every say-bearing translate block."""
    with open(path, encoding="utf-8", errors="replace") as fh:
        lines = fh.read().split("\n")
    i = 0
    while i < len(lines):
        m = BLOCK_RE.match(lines[i])
        if not m:
            i += 1
            continue
        ident = m.group("id")
        j = i + 1
        body = []
        while j < len(lines) and not BLOCK_RE.match(lines[j]):
            body.append(lines[j])
            j += 1
        i = j
        if ident == "strings":
            continue
        for line in body:
            if not line.strip():
                continue
            parsed = parse_say_line(line)
            if parsed:
                yield ident, parsed[2]
            break


def load_src(src_dir):
    out = collections.OrderedDict()
    for root, dirs, files in os.walk(src_dir):
        dirs[:] = [d for d in dirs if d != "tl"]
        for fn in sorted(files):
            if not fn.endswith(".rpy"):
                continue
            for label, ident, what in iter_source(os.path.join(root, fn)):
                out[ident] = what
    return out


def load_tl(tl_dir):
    out = {}
    for fn in sorted(os.listdir(tl_dir)):
        if fn.endswith(".rpy"):
            for ident, text in iter_tl(os.path.join(tl_dir, fn)):
                out.setdefault(ident, text)
    return out


def main():
    mode = sys.argv[1]
    src_dir, tl_dir = sys.argv[2], sys.argv[3]

    src = load_src(src_dir)
    tl = load_tl(tl_dir)

    if mode == "probe":
        label = sys.argv[4]
        hits = 0
        miss = 0
        for ident, what in src.items():
            if not ident.startswith(label + "_"):
                continue
            got = tl.get(ident)
            if got is None:
                miss += 1
                print("  MISS", ident, "|", what[:60])
            else:
                hits += 1
                if hits <= 5:
                    print("  HIT ", ident, "|", what[:45], "->", got[:45])
        print(f"label={label} hits={hits} misses={miss}")
        return

    out_json = sys.argv[4]
    stats = collections.Counter()
    pairs = collections.OrderedDict()

    for ident, what in src.items():
        stats["source_say"] += 1
        zh = tl.get(ident)
        if zh is None:
            stats["untranslated"] += 1
            continue
        stats["matched"] += 1
        if not re.search(r'[\u4e00-\u9fff]', zh):
            stats["matched_but_no_cjk"] += 1
            continue
        if zh == what:
            stats["identical_text"] += 1
            continue
        if what in pairs and pairs[what] != zh:
            stats["conflict"] += 1
            continue
        pairs[what] = zh
        stats["pairs"] += 1

    stats["missing_source_side"] = len([i for i in tl if i not in src])
    data = {"stats": dict(stats), "pairs": pairs,
            "sample_missing": [i for i in src if i not in tl][:40]}
    with open(out_json, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=0)

    print("source say statements :", stats["source_say"])
    print("matched translate ids :", stats["matched"],
          f"({stats['matched']/max(1,stats['source_say']):.1%})")
    print("untranslated          :", stats["untranslated"])
    print("pairs written         :", stats["pairs"])
    for k in ("matched_but_no_cjk", "identical_text", "conflict", "missing_source_side"):
        print(f"  {k:<22} {stats[k]}")


if __name__ == "__main__":
    main()
