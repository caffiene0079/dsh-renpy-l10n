#!/usr/bin/env python
"""Split chapter TSVs into ~400-line shards that a translator can handle in one go.

Each shard keeps the full context columns (who / with / old_zh / english / prev / next)
so the translation can be done with local context, and keeps the identifier so the
result can be keyed back exactly.

Usage: python make_shards.py <chapters_dir> <shards_dir> [lines_per_shard]
"""
import glob
import json
import os
import sys

# 强制 UTF-8 输出（Windows 控制台默认 GBK，被管道捕获时中文会乱码）
try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

HEADER = ["idx", "identifier", "who", "with", "old_zh", "english", "prev", "next"]


def main():
    chapters_dir, shards_dir = sys.argv[1], sys.argv[2]
    size = int(sys.argv[3]) if len(sys.argv) > 3 else 400
    os.makedirs(shards_dir, exist_ok=True)

    manifest = []
    n = 0
    for path in sorted(glob.glob(os.path.join(chapters_dir, "*.tsv"))):
        if os.path.basename(path) == "manifest.json":
            continue
        with open(path, encoding="utf-8") as fh:
            rows = [l.rstrip("\n").split("\t") for l in fh][1:]
        if not rows:
            continue
        base = os.path.splitext(os.path.basename(path))[0]
        for start in range(0, len(rows), size):
            chunk = rows[start:start + size]
            n += 1
            name = "%03d_%s_%04d.tsv" % (n, base, start)
            out = os.path.join(shards_dir, name)
            with open(out, "w", encoding="utf-8", newline="") as fh:
                fh.write("\t".join(HEADER) + "\n")
                for r in chunk:
                    r = (r + [""] * len(HEADER))[:len(HEADER)]
                    fh.write("\t".join(r) + "\n")
            manifest.append({
                "shard": name,
                "chapter": base,
                "start": start,
                "lines": len(chunk),
                "english_chars": sum(len(r[5]) for r in chunk),
            })

    with open(os.path.join(shards_dir, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=1)

    print("shards:", len(manifest), " lines:", sum(m["lines"] for m in manifest),
          " english chars:", sum(m["english_chars"] for m in manifest))
    for m in manifest:
        print("  %-46s %4d lines" % (m["shard"], m["lines"]))


if __name__ == "__main__":
    main()
