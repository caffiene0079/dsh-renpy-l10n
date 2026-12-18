#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Index-Translate 批量翻译：场景目录 / tsv → 译文 + _all.csv。

核心保证：**输出行数必须与输入行数完全一致**；不一致就对半劈批重试，直到 1 行为止。
（实测：≤80 行一批稳定对齐，160 行开始多吐行，320+ 会截断。）

用法：
  python translate.py --src <素材>\\scenes --out <输出>\\out
  python translate.py --src act1_clean.tsv --out <输出>\\out --chunk 48
  python translate.py ... --glossary 术语表.csv --quote strip
  python translate.py ... --resume          # 已存在且行数对得上的场景直接跳过

输入格式（二选一）：
  A) 目录：*.md，首行 `# 标题`，正文 `[id] 说话人｜英文` 或 `[id] 说话人｜英文｜参考中文`
  B) 单个 .tsv：表头含 id / speaker / en / zh（zh 可空）

送模型时每批按位置重新编号 [1..N]；译文按行位置写回原文件的原 [id]，不依赖模型回传全局 id。
行数必须一致。`.md` 文件名必须以数字开头；否则跳过并警告，0 个可译文件会非零退出。

输出：
  <out>/<原文件名>.md   同格式，追加译文：`[id] 说话人｜英文｜译文`
  <out>/_all.csv        汇总：id, speaker, scene, en, zh, hyp
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import re
import sys
import time
import urllib.request

# 强制 UTF-8 输出（Windows 控制台默认 GBK，被管道捕获时中文会乱码）
try:
    import sys as _sys
    if hasattr(_sys.stdout, 'reconfigure'):
        _sys.stdout.reconfigure(encoding='utf-8')
        _sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

SYS_DEFAULT = "你是游戏本地化译者，擅长把英文对白译成自然、口语化的简体中文。"

GLOSS = ''      # 术语对照串，形如 "角色A→甲、角色B→乙"
SPEAKERS = {}   # 说话人变量 → 完整人名（m→主角，空→旁白）
ECHO = re.compile(r'^\[\d+\]\s*(?:[^｜]{1,12}｜\s*)?')   # 模型回吐的 "[n]" 或 "[n] 人名｜"
NOTES = []      # 【注意】条目（风格要求等）


def label_lines(entries, start=1):
    """把 (who, en) 拼成 `[n] 人名｜英文`；说话人映射不到就写旁白。"""
    out = []
    for i, item in enumerate(entries, start):
        if isinstance(item, dict):
            who, en = item.get("speaker", ""), item.get("en", "")
        else:
            who, en = item
        name = SPEAKERS.get(who.strip(), who.strip()) or "旁白"
        out.append("[%d] %s｜%s" % (i, name, en))
    return out


PROMPT_MD = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                         "assets", "prompts", "translate.md")
_prompt_cache = {}


def load_prompt():
    """读 assets/prompts/translate.md，按 [system] / [user] 两段切开。"""
    if "v" in _prompt_cache:
        return _prompt_cache["v"]
    if os.path.exists(PROMPT_MD):
        txt = open(PROMPT_MD, encoding="utf-8").read()
        sys_part, user_part = "", txt
        if "[system]" in txt and "[user]" in txt:
            head, rest = txt.split("[user]", 1)
            sys_part = head.replace("[system]", "").strip()
            user_part = rest.strip()
        _prompt_cache["v"] = (sys_part, user_part)
    else:
        _prompt_cache["v"] = (SYS_DEFAULT, FALLBACK_USER)
    return _prompt_cache["v"]


def build_user(lines: list[str]) -> str:
    """填 translate.md 的 {lines} / {glossary} / {notes}。"""
    _, tpl = load_prompt()
    if GLOSS:
        gloss = GLOSS
    else:
        gloss = "（无，专名按常规音译）"
    notes = ""
    if NOTES:
        base = len([x for x in tpl.split("\n") if x.strip().startswith(("1.", "2.", "3.", "4.", "5."))])
        notes = "\n" + "\n".join("%d. 【注意】%s" % (base + i, n) for i, n in enumerate(NOTES, 1))
    body = "\n".join(lines)
    t = tpl
    if notes:
        t = t.replace("{notes}", notes)
    else:
        t = t.replace("{notes}\n", "").replace("{notes}", "")
    return t.replace("{lines}", body).replace("{glossary}", gloss)


FALLBACK_USER = """请将以下英文游戏对白翻译成简体中文，并且严格遵循所有约束要求。

【源文】
{lines}

【约束要求】
1. 【硬性要求】行数要保持一致，不能多也不能少。

只输出译文，不要有任何额外说明。"""
LINE_RE = re.compile(r"^\[([^\]]+)\]\s*(.+?)｜(.+)$")
LATIN = re.compile(r"[A-Za-z]")
QUOTES = ("“", "”", "「", "」")


def strip_quotes(s: str) -> str:
    t = s.strip()
    changed = True
    while changed and len(t) >= 2:
        changed = False
        for a, b in (("“", "”"), ("「", "」"), ('"', '"')):
            if t.startswith(a) and t.endswith(b):
                t = t[1:-1].strip()
                changed = True
    return t


API_KEY = ''
HALVE = False


class SceneMismatch(Exception):
    pass



def ask(base: str, system: str, lines: list[str], max_tokens: int, timeout: int = 900):
    body = {"model": "index-translate",
            "messages": [{"role": "system", "content": system},
                         {"role": "user", "content": build_user(lines)}],
            "max_tokens": max_tokens, "temperature": 0.0, "stream": False,
            "chat_template_kwargs": {"enable_thinking": False}}
    hdrs = {"Content-Type": "application/json; charset=utf-8"}
    if API_KEY:
        hdrs["Authorization"] = "Bearer " + API_KEY
    req = urllib.request.Request(base + "/v1/chat/completions",
                                 data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
                                 headers=hdrs)
    d = json.loads(urllib.request.urlopen(req, timeout=timeout).read().decode("utf-8"))
    ch = d["choices"][0]
    return (ch["message"].get("content") or ""), ch.get("finish_reason"), (d.get("usage") or {})


def translate_block(base, system, texts, quote, depth=0):
    """返回等长译文列表。

    行数不匹配时：默认**不**对半砍，直接抛 SceneMismatch，让人回到切点流程；
    显式加 --halve-on-mismatch 才走旧的机械对半（不推荐）。"""
    out, fin, usage = ask(base, system, texts, min(16384, len(texts) * 90 + 512))
    got = [ECHO.sub('', x.strip()) for x in out.splitlines() if x.strip()]
    ok = len(got) == len(texts) and fin != "length"
    if ok:
        return [strip_quotes(g) if quote == "strip" else g for g in got], usage, 0
    if not HALVE:
        raise SceneMismatch("输出 %d 行 ≠ 输入 %d 行（finish=%s）" % (len(got), len(texts), fin))
    if len(texts) == 1:
        one = got[0] if got else ""
        if quote == "strip":
            one = strip_quotes(one)
        return [one], usage, 1
    mid = len(texts) // 2
    print("      ↳ %d 行 ≠ %d 行（finish=%s），劈半重试" % (len(got), len(texts), fin), flush=True)
    a, u1, r1 = translate_block(base, system, texts[:mid], quote, depth + 1)
    b, u2, r2 = translate_block(base, system, texts[mid:], quote, depth + 1)
    return a + b, {"prompt_tokens": u1.get("prompt_tokens", 0) + u2.get("prompt_tokens", 0),
                   "completion_tokens": u1.get("completion_tokens", 0) + u2.get("completion_tokens", 0)}, r1 + r2 + 1


def load_glossary(path: str) -> str:
    if not path:
        return ""
    pairs = []
    with open(path, encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            src = (row.get("src") or row.get("en") or row.get("原文") or "").strip()
            dst = (row.get("dst") or row.get("zh") or row.get("译名") or "").strip()
            if src and dst:
                pairs.append("%s→%s" % (src, dst))
    if not pairs:
        return ""
    return "、".join(pairs)


TAG_RE = re.compile(
    r'\{[^{}]*\}|\[[A-Za-z_][A-Za-z0-9_.]*\]|\*[^*\n]{1,40}\*'
    r'|\\(?:[A-Za-z]+)(?:\d+)?(?:\[[^\]\n]+\])?|\\[^A-Za-z0-9\s]|<[^<>\n]{1,80}>'
)
MASK_RE = re.compile(r'\{v\d+\}')


def check_masked(src_dir, files):
    """没掩码就拒跑：标签会被模型翻掉，掩码是硬前提。"""
    problems = []
    for fn in files:
        tagged = masked = 0
        for line in open(os.path.join(src_dir, fn), encoding='utf-8'):
            if not LINE_RE.match(line.strip()):
                continue
            # 整行看：{vN} 在 EN 列，行里出现任一个就算已掩码
            if MASK_RE.search(line):
                masked += 1
            elif TAG_RE.search(line):
                tagged += 1
        if tagged and not masked:
            problems.append((fn, tagged))
    return problems


def parse_md(path: str):
    lines = open(path, encoding="utf-8").read().splitlines()
    header = lines[0] if lines and lines[0].startswith("#") else ""
    entries = []
    for ln in lines[1:]:
        m = LINE_RE.match(ln.strip())
        if not m:
            continue
        parts = m.group(3).split("｜")
        entries.append({"id": m.group(1), "speaker": m.group(2).strip(),
                        "en": parts[0].strip(),
                        "zh": parts[1].strip() if len(parts) > 1 else ""})
    return header, entries


def parse_tsv(path: str):
    entries = []
    with open(path, encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh, delimiter="\t"):
            en = (row.get("en") or "").strip()
            if not en:
                continue
            entries.append({"id": (row.get("id") or "").strip(),
                            "speaker": (row.get("speaker") or "").strip(),
                            "en": en, "zh": (row.get("zh") or "").strip()})
    return "", entries


def write_md(path, header, entries, hyps, quote):
    with open(path, "w", encoding="utf-8") as fh:
        fh.write((header or "# 译文") + "\n\n")
        for e, h in zip(entries, hyps):
            if quote == "strip":
                h = strip_quotes(h)
            fh.write("[%s] %s｜%s｜%s\n" % (e["id"], e["speaker"], e["en"], h))


def scene_line_ok(path: str, n: int) -> bool:
    if not os.path.exists(path):
        return False
    return sum(1 for ln in open(path, encoding="utf-8") if LINE_RE.match(ln.strip())) == n


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--base", default="http://127.0.0.1:8906")
    ap.add_argument("--chunk", type=int, default=90, help="每场一次送；>90 行的场景先切点")
    ap.add_argument("--allow-chunk", action="store_true",
                    help="允许对超过 --chunk 的场景按行机械分块；默认拒绝，应先用语义切点拆场")
    ap.add_argument("--system", default=SYS_DEFAULT)
    ap.add_argument("--glossary", default="", help="csv，列 src,dst（必填；instTrans 格式强制）")
    ap.add_argument("--no-glossary", action="store_true", help="显式跳过术语注入（不推荐）")
    ap.add_argument("--quote", choices=["keep", "strip"], default="keep")
    ap.add_argument("--api-key", default=os.environ.get("LLAMA_API_KEY", ""),
                    help="直连带鉴权的 llama-server 时必填；也可设环境变量 LLAMA_API_KEY")
    ap.add_argument("--halve-on-mismatch", action="store_true",
                    help="行数不符时机械对半重试（不推荐：会把一轮问答劈到两个批次）")
    ap.add_argument("--allow-unmasked", action="store_true",
                    help="允许未掩码的输入（不推荐：标签会被模型翻掉）")
    ap.add_argument("--speakers", default="", help="speakers.json：说话人变量→完整人名")
    ap.add_argument("--note", action="append", default=[],
                    help="追加一条【注意】（可重复，写风格要求，例如「对话用口语」）")
    ap.add_argument("--workers", type=int, default=2, help="并发文件数，配 --parallel 2")
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--limit-files", type=int, default=0, help="只跑前 N 个文件（调试用）")
    a = ap.parse_args()

    if not a.glossary and not a.no_glossary:
        ap.error("必须提供 --glossary 术语表（instTrans 格式强制）；确实没有术语就先建一份，"
                 "或显式加 --no-glossary 跳过")
    gloss = load_glossary(a.glossary)
    if not gloss and not a.no_glossary:
        ap.error("--glossary 里没有有效条目（需要列 src,dst）；或用 --no-glossary 跳过")
    global API_KEY, GLOSS, NOTES, HALVE, SPEAKERS
    API_KEY = a.api_key
    if a.speakers and os.path.exists(a.speakers):
        SPEAKERS = json.load(open(a.speakers, encoding='utf-8'))
        print('说话人映射 %d 条（%s）' % (len(SPEAKERS), os.path.basename(a.speakers)), flush=True)
    HALVE = a.halve_on_mismatch
    GLOSS = gloss
    NOTES = list(a.note or [])
    system = load_prompt()[0] if not a.system else a.system
    os.makedirs(a.out, exist_ok=True)
    rows, p_tok, c_tok, splits, t0 = [], 0, 0, 0, time.time()

    single_md = os.path.isfile(a.src) and a.src.lower().endswith(".md")
    if single_md or os.path.isdir(a.src):
        src_dir = os.path.dirname(a.src) if single_md else a.src
        all_md = [os.path.basename(a.src)] if single_md else sorted(
            f for f in os.listdir(a.src) if f.endswith(".md"))
        files = [f for f in all_md if f and f[0].isdigit()]
        skipped = [f for f in all_md if not (f and f[0].isdigit())]
        if skipped:
            print('跳过不以数字开头的 .md（请按场景契约命名，如 0001_xxxx.md）：%s'
                  % ', '.join(skipped[:10]), file=sys.stderr)
        if not files:
            print('没有可翻译的场景 .md（需以数字开头），退出。', file=sys.stderr)
            return 2
        if a.limit_files:
            files = files[:a.limit_files]
        if not a.allow_chunk:
            oversized = []
            for fn in files:
                nlines = sum(1 for ln in open(os.path.join(src_dir, fn), encoding='utf-8')
                             if LINE_RE.match(ln.strip()))
                if nlines > a.chunk:
                    oversized.append((fn, nlines))
            if oversized:
                print('拒绝执行：以下场景超过 --chunk %d 行；请先用 Qwen4/语义切点拆成每段 <=%d 行的场景，'
                      '或显式加 --allow-chunk 才允许按行机械分块：' % (a.chunk, a.chunk), file=sys.stderr)
                for bad_fn, nlines in oversized[:20]:
                    print('  %s：%d 行' % (bad_fn, nlines), file=sys.stderr)
                return 2
        if not a.allow_unmasked:
            problems = check_masked(src_dir, files)
            if problems:
                print('拒绝执行：以下文件的行含标签却没有任何 {vN} 掩码（逐文件检查）：', file=sys.stderr)
                for bad_fn, tagged in problems[:20]:
                    print('  %s：%d 行' % (bad_fn, tagged), file=sys.stderr)
                print('标签会被模型翻掉（实测 <span translate="no"> 里的内容会被译）。', file=sys.stderr)
                print('先跑：python scripts/mask.py mask --in <src> --out <masked> --map <map.json> --column 2',
                      file=sys.stderr)
                print('确实要跳过掩码，加 --allow-unmasked。', file=sys.stderr)
                return 2
        def do_file(item):
            i, fn = item
            header, entries = parse_md(os.path.join(src_dir, fn))
            if not entries:
                return None
            dst = os.path.join(a.out, fn)
            if a.resume and scene_line_ok(dst, len(entries)):
                rws = []
                for e, ln in zip(entries, [l for l in open(dst, encoding="utf-8") if LINE_RE.match(l.strip())]):
                    parts = LINE_RE.match(ln.strip()).group(3).split("｜")
                    rws.append({**e, "scene": fn, "hyp": parts[1].strip() if len(parts) > 1 else ""})
                print("[%02d/%d] %-18s 跳过（已存在且行数一致）" % (i, len(files), fn), flush=True)
                return (fn, 0, 0, 0, rws)
            ts = time.time()
            hyps, pt, ct, sp = [], 0, 0, 0
            try:
                for k in range(0, len(entries), a.chunk):
                    block = entries[k:k + a.chunk]
                    got, usage, s2 = translate_block(a.base, system, label_lines(block), a.quote)
                    hyps += got
                    pt += usage.get("prompt_tokens", 0)
                    ct += usage.get("completion_tokens", 0)
                    sp += s2
            except SceneMismatch as e:
                print("[%02d/%d] %-18s 失败：%s" % (i, len(files), fn, e), flush=True)
                print("            → 回到切点流程（Qwen4 两路并行给语义切点），不要硬砍", flush=True)
                return (fn, -1, 0, 0, [])
            write_md(dst, header, entries, hyps, a.quote)
            el = time.time() - ts
            print("[%02d/%d] %-18s %3d 行  %.1fs  %.1f 行/s%s"
                  % (i, len(files), fn, len(entries), el, len(entries) / el,
                     "  (劈批 %d 次)" % sp if sp else ""), flush=True)
            return (fn, pt, ct, sp, [{**e, "hyp": h, "scene": fn} for e, h in zip(entries, hyps)])

        if a.workers > 1 and len(files) > 1:
            from concurrent.futures import ThreadPoolExecutor
            with ThreadPoolExecutor(max_workers=a.workers) as ex:
                results = list(ex.map(do_file, list(enumerate(files, 1))))
        else:
            results = [do_file(x) for x in enumerate(files, 1)]

        for r in results:
            if not r:
                continue
            _, pt, ct, sp, rws = r
            p_tok += pt
            c_tok += ct
            splits += sp
            rows.extend(rws)

    else:
        _, entries = parse_tsv(a.src)
        hyps = []
        for k in range(0, len(entries), a.chunk):
            got, usage, s = translate_block(a.base, system, label_lines(entries[k:k + a.chunk]), a.quote)
            hyps += got
            p_tok += usage.get("prompt_tokens", 0)
            c_tok += usage.get("completion_tokens", 0)
            splits += s
            print("  %d/%d" % (min(k + a.chunk, len(entries)), len(entries)), flush=True)
        for e, h in zip(entries, hyps):
            rows.append({**e, "scene": "", "hyp": h})

    all_csv = os.path.join(a.out, "_all.csv")
    with open(all_csv, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=["id", "speaker", "scene", "en", "zh", "hyp"])
        w.writeheader()
        for r in rows:
            w.writerow({k: r.get(k, "") for k in w.fieldnames})

    el = time.time() - t0
    print("\n完成 %d 行，用时 %.1fs（%.2f 行/s），劈批 %d 次" % (len(rows), el, len(rows) / max(el, .001), splits))
    print("tokens: prompt %d / completion %d（%.0f / %.0f 每行）"
          % (p_tok, c_tok, p_tok / max(len(rows), 1), c_tok / max(len(rows), 1)))
    print("CSV ->", all_csv)
    return 0


if __name__ == "__main__":
    sys.exit(main())
