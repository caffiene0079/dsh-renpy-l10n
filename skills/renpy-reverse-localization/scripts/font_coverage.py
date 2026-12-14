#!/usr/bin/env python
"""Check whether a TTF/OTF actually contains the glyphs a translation needs.

Parses the cmap table (format 4 for the BMP, format 12 for anything above it)
without external dependencies - Pillow/fontTools are not required.

Usage: python font_coverage.py <font.ttf> <zh_map.json>
Prints how many distinct Chinese characters the translation uses and how many of
them the font can actually draw.
"""
import json
import struct
import sys

# 强制 UTF-8 输出（Windows 控制台默认 GBK，被管道捕获时中文会乱码）
try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass


def read_cmap(path):
    with open(path, "rb") as fh:
        data = fh.read()

    tag = data[:4]
    if tag not in (b"\x00\x01\x00\x00", b"OTTO", b"true", b"ttcf"):
        raise SystemExit(f"not a TTF/OTF: {path} (tag {tag!r})")

    num_tables = struct.unpack(">H", data[4:6])[0]
    cmap_off = None
    for i in range(num_tables):
        off = 12 + i * 16
        name, _checksum, _offset, _length = struct.unpack(">4sIII", data[off:off + 16])
        if name == b"cmap":
            cmap_off = _offset
            break
    if cmap_off is None:
        raise SystemExit("no cmap table")

    n_sub = struct.unpack(">H", data[cmap_off + 2:cmap_off + 4])[0]
    subtables = []
    for i in range(n_sub):
        rec = cmap_off + 4 + i * 8
        pid, eid, sub_off = struct.unpack(">HHI", data[rec:rec + 8])
        subtables.append((pid, eid, cmap_off + sub_off))

    covered = set()
    for pid, eid, off in subtables:
        fmt = struct.unpack(">H", data[off:off + 2])[0]
        if fmt == 4:
            length = struct.unpack(">H", data[off + 2:off + 4])[0]
            seg_x2 = struct.unpack(">H", data[off + 6:off + 8])[0]
            seg = seg_x2 // 2
            end = struct.unpack(">%dH" % seg, data[off + 14:off + 14 + seg_x2])
            start_off = off + 16 + seg_x2
            start = struct.unpack(">%dH" % seg, data[start_off:start_off + seg_x2])
            delta_off = start_off + seg_x2
            delta = struct.unpack(">%dh" % seg, data[delta_off:delta_off + seg_x2])
            range_off = delta_off + seg_x2
            ranges = struct.unpack(">%dH" % seg, data[range_off:range_off + seg_x2])
            for i in range(seg):
                for c in range(start[i], end[i] + 1):
                    if c == 0xFFFF:
                        continue
                    if ranges[i] == 0:
                        g = (c + delta[i]) & 0xFFFF
                    else:
                        gi = range_off + i * 2 + ranges[i] + (c - start[i]) * 2
                        if gi + 2 > len(data):
                            continue
                        g = struct.unpack(">H", data[gi:gi + 2])[0]
                        if g:
                            g = (g + delta[i]) & 0xFFFF
                    if g:
                        covered.add(c)
        elif fmt == 12:
            ngroups = struct.unpack(">I", data[off + 12:off + 16])[0]
            for gi in range(ngroups):
                p = off + 16 + gi * 12
                s, e, _gid = struct.unpack(">III", data[p:p + 12])
                for c in range(s, min(e, 0x10FFFF) + 1):
                    covered.add(c)
    return covered


def main():
    font, map_json = sys.argv[1], sys.argv[2]
    with open(map_json, encoding="utf-8") as fh:
        data = json.load(fh)
    pairs = data["pairs"]

    used = set()
    for zh in pairs.values():
        for ch in zh:
            if ord(ch) > 0x7F:
                used.add(ch)

    covered = read_cmap(font)
    missing = sorted(ch for ch in used if ord(ch) not in covered)
    print(f"font            : {font}")
    print(f"non-ASCII chars used by translation : {len(used)}")
    print(f"present in font : {len(used) - len(missing)}")
    print(f"missing         : {len(missing)}")
    if missing:
        print("missing chars:", "".join(missing[:200]))
    # how many translated lines would be affected
    affected = sum(1 for zh in pairs.values() if any(ord(c) not in covered for c in zh if ord(c) > 0x7F))
    print(f"translated lines containing at least one missing glyph: {affected} / {len(pairs)}")


if __name__ == "__main__":
    main()
