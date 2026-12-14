#!/usr/bin/env python3
"""Minimal Ren'Py .rpa archive reader/extractor (RPA-2.0 / RPA-3.0 / RPA-3.2).

Usage:
  python rpa_tool.py list  <archive.rpa>
  python rpa_tool.py extract <archive.rpa> <outdir> [--filter SUBSTR ...]
  python rpa_tool.py cat <archive.rpa> <internal/path>

No third-party deps. Matches renpy/loader.py RPA semantics:
  header  : b"RPA-3.0 %016x %08x\\n"  -> (index_offset, key)
  index   : zlib-compressed pickle of [(name, [(offset, dlen, start?), ...]), ...]
  each value is XOR'd with `key`; `start` is the length of an uncompressed prefix.
"""
import os
import pickle
import struct
import sys
import zlib

# 强制 UTF-8 输出（Windows 控制台默认 GBK，被管道捕获时中文会乱码）
try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

MAGIC = b"RPA-3.0 "


def read_index(path):
    with open(path, "rb") as f:
        head = f.readline()
        if not head.startswith(MAGIC):
            if head.startswith(b"RPA-2.0 "):
                raise SystemExit("RPA-2.0 unsupported by this tool (rare); report it.")
            raise SystemExit("not an RPA-3.x archive: %r" % head[:32])
        parts = head[len(MAGIC):].split()
        offset = int(parts[0], 16)
        key = int(parts[1], 16)
        f.seek(offset)
        raw = f.read()
    index = pickle.loads(zlib.decompress(raw), encoding="bytes")

    # Mirrors renpy.loader.RPAv3ArchiveHandler.read_index.
    def start_to_bytes(s):
        if not s:
            return b""
        if not isinstance(s, bytes):
            s = s.encode("latin-1")
        return s

    out = {}
    for name, entries in index.items():
        if isinstance(name, bytes):
            name = name.decode("utf-8", "surrogateescape")
        if len(entries[0]) == 2:
            out[name] = [(o ^ key, d ^ key) for o, d in entries]
        else:
            out[name] = [(o ^ key, d ^ key, start_to_bytes(s)) for o, d, s in entries]
    return out


def iter_data(path, entries):
    """Ren'Py 8 stores file bodies RAW (see renpy.loader.load_from_archive:
    RWopsIO(afn, 'rb', base=offset, length=dlen)); only the index is zlib+pickle.
    A non-empty `start` is a prefix chunk stored outside the main block."""
    with open(path, "rb") as f:
        for e in entries:
            offset, dlen = e[0], e[1]
            start = e[2] if len(e) > 2 else b""
            f.seek(offset)
            data = f.read(dlen)
            yield (bytes(start) + data) if start else data


def main():
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    cmd, arc = sys.argv[1], sys.argv[2]
    idx = read_index(arc)
    if cmd == "list":
        total = 0
        for name in sorted(idx):
            n = sum(e[1] for e in idx[name])
            total += n
            print("%10d  %s" % (n, name))
        print("# %d files, %d compressed bytes" % (len(idx), total))
        return
    if cmd == "cat":
        want = sys.argv[3]
        if want not in idx:
            raise SystemExit("not in archive: %s" % want)
        sys.stdout.buffer.write(b"".join(iter_data(arc, idx[want])))
        return
    if cmd == "extract":
        outdir = sys.argv[3]
        filters = []
        if "--filter" in sys.argv:
            filters = sys.argv[sys.argv.index("--filter") + 1:]
        n = 0
        for name in sorted(idx):
            if filters and not any(s in name for s in filters):
                continue
            data = b"".join(iter_data(arc, idx[name]))
            dst = os.path.join(outdir, name.replace("/", os.sep))
            os.makedirs(os.path.dirname(dst) or outdir, exist_ok=True)
            with open(dst, "wb") as g:
                g.write(data)
            n += 1
        print("extracted %d files -> %s" % (n, outdir))
        return
    raise SystemExit("unknown command: %s" % cmd)


if __name__ == "__main__":
    main()
