# -*- coding: utf-8 -*-
"""直连本地 llama-server，不经过任何代理。

为什么：代理（unsloth / studio 之类）会在每次请求里多塞约 1,000 token 的无关工具 schema，
还会自己发起 web_search；实测单场从 1.0 秒涨到 74.8 秒，输出格式也容易被打断。

用法：
  python llm_call.py --prompt-file proofread.md --input scene.md [--max-tokens 3072] [--out result.txt]
  echo "..." | python llm_call.py --stdin
  python llm_call.py --probe          # 只打印发现的服务信息

端口与 key 从正在运行的 llama-server 进程命令行里取（--port / --api-key / --api-key-file）。
"""
import argparse
import json
import os
import subprocess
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


def find_server():
    """返回 (port, api_key)。Windows 用 CIM，其它平台用 ps。"""
    cmdline = ''
    if os.name == 'nt':
        ps = ("Get-CimInstance Win32_Process -Filter \"Name='llama-server.exe'\" | "
              "Select-Object -First 1 -ExpandProperty CommandLine")
        try:
            cmdline = subprocess.run(['powershell', '-NoProfile', '-Command', ps],
                                     capture_output=True, text=True, timeout=30).stdout
        except Exception:
            cmdline = ''
    else:
        try:
            cmdline = subprocess.run(['bash', '-lc', "ps -eo args | grep -m1 '[l]lama-server'"],
                                     capture_output=True, text=True, timeout=30).stdout
        except Exception:
            cmdline = ''
    if not cmdline.strip():
        return None, None

    import re
    port = None
    m = re.search(r'--port\s+(\d+)', cmdline)
    if m:
        port = int(m.group(1))
    key = ''
    m = re.search(r'--api-key\s+(\S+)', cmdline)
    if m:
        key = m.group(1)
    else:
        m = re.search(r'--api-key-file\s+(\S+)', cmdline)
        if m and os.path.isfile(m.group(1)):
            key = open(m.group(1), encoding='utf-8').read().strip()
    return port, key


def call(prompt, port, key, max_tokens=3072, temperature=0.0, timeout=1800):
    body = {'messages': [{'role': 'user', 'content': prompt}],
            'temperature': temperature, 'max_tokens': max_tokens, 'stream': False,
            'reasoning_budget_tokens': 1024,
            'chat_template_kwargs': {'enable_thinking': True}}
    req = urllib.request.Request('http://127.0.0.1:%d/v1/chat/completions' % port,
                                 data=json.dumps(body, ensure_ascii=False).encode('utf-8'),
                                 headers={'Content-Type': 'application/json; charset=utf-8',
                                          **({'Authorization': 'Bearer ' + key} if key else {})})
    t0 = time.time()
    obj = json.loads(urllib.request.urlopen(req, timeout=timeout).read().decode('utf-8'))
    usage = obj.get('usage', {})
    return (obj['choices'][0]['message'].get('content') or ''), usage, time.time() - t0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--prompt-file', default='')
    ap.add_argument('--input', default='')
    ap.add_argument('--stdin', action='store_true')
    ap.add_argument('--max-tokens', type=int, default=3072)
    ap.add_argument('--temperature', type=float, default=0.0)
    ap.add_argument('--out', default='')
    ap.add_argument('--probe', action='store_true')
    ap.add_argument('--port', type=int, default=0)
    a = ap.parse_args()

    port, key = find_server()
    if a.port:
        port = a.port
    if not port:
        print('没找到 llama-server 进程（或它没带 --port）', file=sys.stderr)
        return 2
    if a.probe:
        print('端口 %d｜key %s' % (port, '有' if key else '无'))
        return 0

    if a.prompt_file:
        prompt = open(a.prompt_file, encoding='utf-8').read()
    elif a.stdin:
        prompt = sys.stdin.read()
    else:
        prompt = ''
    if a.input:
        prompt += '\n' + open(a.input, encoding='utf-8').read()

    text, usage, dt = call(prompt, port, key, a.max_tokens, a.temperature)
    if a.out:
        open(a.out, 'w', encoding='utf-8', newline='\n').write(text)
    print(text)
    print('\n[%.1fs｜prompt %s｜completion %s]' % (dt, usage.get('prompt_tokens'), usage.get('completion_tokens')),
          file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
