# -*- coding: utf-8 -*-
"""机械抽术语候选：不判定，只把「可能是专名」的东西捞出来，附上下文给模型看。

用法：
  python extract_term_candidates.py --en scenes/ --known names.csv --out candidates.tsv

抽四类（纯规则，零模型）：
  1. 句中大写词序列（排除句首）
  2. 引号里的话（"..." / “...”）
  3. 带场所/机构后缀的（Café / Club / Gym / Bar / Street / Hotel / School …）
  4. 全大写缩写（2–8 个字母）

输出：en / kind / en_count / samples（该英文出现处的译文片段，最多 3 条）
默认只输出出现 >=2 次的候选；可用 --min-count 调整（一次性专名可设 1）。
"""
import argparse
import io
import os
import re
import sys
from collections import Counter, defaultdict

try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

STOP = set('''I The A An And But Or So If Then That This These Those There Here What When Where Why How
Yes No Not Do Does Did Is Are Was Were Be Been Have Has Had Will Would Can Could Should May Might
Mr Mrs Ms Dr Sir Madam God Oh Ah Um Uh Wow Hey Hi Hello Okay OK Well Now Just Even Still Very Really
Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July
August September October November December
Alright Alrighty Anyway Anyways Damn Damn_it Hahaha Haha Hehe Holy Jesus Lord Gosh Geez
Please Thanks Thank Sorry Come Look Wait Right Sure Fine Good Great Okay Ok Well Maybe
Yeah Yep Nope Nah Hi Hey Hello Oh Ah Um Uh Wow Whoa Hmm Huh Mm Mmm Ugh Ouch Oops
You Your Yours We Us Our They Them Their He She It Its His Her My Mine
Shit Fuck Crap Damn Big Small Little Nice Bad Crazy Funny Sick Bitch Hell Idiot
Boss Buddy Dude Guy Men Women Boy Girl Kid Son Mom Dad Sir Ma'am'''.split())

SENT_END = re.compile(r'(^|[.!?…]\s+|["”]\s*)$')
CAP_SEQ = re.compile(r'(?<![A-Za-z\'’])([A-Z][a-zA-Z\'’]+(?:\s+[A-Z][a-zA-Z\'’]+){0,3})(?![A-Za-z])')
QUOTED = re.compile(r'["“]([^"”]{2,40})["”]')
PLACE = re.compile(r'\b([A-Z][\w\'’]*(?:\s+[A-Z][\w\'’]*){0,2}\s+'
                   r'(?:Caf[ée]|Club|Gym|Bar|Street|St\.|Avenue|Ave\.|Hotel|School|Park|Center|Centre|'
                   r'Market|Store|Shop|Diner|Restaurant|Church|Camp))\b')
ACRONYM = re.compile(r'\b([A-Z]{2,8})\b')



def parse_line(line):
    """支持三种行：`[id] who｜EN` / `[id] who｜EN｜ZH` / `[id] who｜EN: …｜ZH: …`"""
    line = line.rstrip('\n')
    if not line.startswith('['):
        return None
    try:
        tid = line[1:line.index(']')]
    except ValueError:
        return None
    body = line[line.index(']') + 1:]
    if '｜EN:' in body and '｜ZH:' in body:
        en = body.split('｜EN:', 1)[1].split('｜ZH:', 1)[0].strip()
        zh = body.split('｜ZH:', 1)[1].strip()
        return tid, en, zh
    parts = body.split('｜')
    en = parts[1].strip() if len(parts) > 1 else ''
    zh = parts[2].strip() if len(parts) > 2 else ''
    return tid, en, zh

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--en', required=True)
    ap.add_argument('--known', default='', help='known names csv(en,zh)，这些不抽')
    ap.add_argument('--out', default='candidates.tsv')
    ap.add_argument('--max-samples', type=int, default=3)
    ap.add_argument('--min-count', type=int, default=2, help='只输出出现至少 N 次的候选（默认 2）')
    a = ap.parse_args()

    known = set()
    if a.known and os.path.exists(a.known):
        for i, line in enumerate(io.open(a.known, encoding='utf-8')):
            if i == 0:
                continue
            p = line.strip().split(',')
            if len(p) >= 1 and p[0]:
                known.add(p[0].strip())

    # 逐行配对：(en, zh)
    pairs = []
    for fn in sorted(os.listdir(a.en)):
        if not fn.endswith('.md'):
            continue
        for line in io.open(os.path.join(a.en, fn), encoding='utf-8'):
            rec = parse_line(line)
            if rec:
                pairs.append((rec[1], rec[2]))

    cand = defaultdict(lambda: {'kind': set(), 'cnt': 0, 'samples': []})
    for en, zh in pairs:
        for m in CAP_SEQ.finditer(en):
            s = m.group(1).strip()
            s = re.sub(r'[\'’]s$', '', s)
            pre = en[:m.start(1)]
            if SENT_END.search(pre) or not re.search(r'[A-Za-z]', pre):
                continue
            # 带撇号的（I'll / I'm）基本不是名字
            if re.search(r"[\'’]", s):
                continue
            words = s.split()
            if words[0] in STOP:
                continue
            if s in known:
                continue
            cand[s]['kind'].add('大写序列')
        for m in QUOTED.finditer(en):
            s = m.group(1).strip()
            if len(s) > 40 or not re.search(r'[A-Za-z]', s):
                continue
            cand[s]['kind'].add('引号词')
        for m in PLACE.finditer(en):
            s = m.group(1).strip()
            if s not in known:
                cand[s]['kind'].add('场所/机构')
        for m in ACRONYM.finditer(en):
            s = m.group(1)
            if s in STOP or s in known or len(s) < 2:
                continue
            if s in ('THE','FUCK','WHAT','WHY','WHEN','HOW','WHO','WHERE','YES','NOT','AND',
                     'YOU','FOR','THAT','THIS','WITH','FROM','ALL','NOW','OUT','OFF','GOT',
                     'GOOD','OK','OKAY','HEY','WOW','GOD','DAMN','SHIT','HELL','WAIT','LOOK'):
                continue
            cand[s]['kind'].add('缩写')
        for s in cand:
            if s in en and len(cand[s]['samples']) < 3 and zh:
                cand[s]['samples'].append(zh[:40])
            if re.search(r'(?<![A-Za-z])' + re.escape(s) + r'(?![A-Za-z])', en):
                cand[s]['cnt'] += 1

    rows = sorted(cand.items(), key=lambda kv: -kv[1]['cnt'])
    with io.open(a.out, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('en\tkind\ten_count\tsamples\n')
        for en, info in rows:
            if info['cnt'] < a.min_count:
                continue
            fh.write('%s\t%s\t%d\t%s\n' % (en, '/'.join(sorted(info['kind'])), info['cnt'],
                                           ' ｜ '.join(info['samples'])[:200]))
    print('候选 %d 条 → %s' % (sum(1 for _, i in rows if i['cnt'] >= a.min_count), a.out))


if __name__ == '__main__':
    main()
