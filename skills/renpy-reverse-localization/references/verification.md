# 验证与覆盖率口径

本地化最容易自欺欺人的地方是“看起来都是中文”。这里给一套可复现的判据。

## 1. 静态：先确认补丁能被解析

```powershell
& "<copy>\lib\py3-windows-x86_64\python.exe" "<copy>\<entry>.py" "<copy>" lint > lint.txt
```

看三件事：

- 输出里没有新增的 `expected 'label_name' not found` / `unterminated string literal`（多半是说话人列混进关键字、或换行没转义）；
- `Screen xxx does not exist` 之类是原包自带的（改前先跑一次做基线，改后 diff）；
- `The game contains N menus, M images, and K screens` 里的 screen 数应只增不减（新补丁里的 screen 计入）。

## 2. 运行期：覆盖率从引擎读，不靠估算

testcase（模板见 `templates/zz_probe.rpy`）：

```renpy
$ t = renpy.game.script.translator
$ ours = set(k[0] for k, v in t.language_translates.items()
             if k[1] == LANG and str(getattr(v, "filename", "")).endswith("zz_zh_full.rpy"))
$ total = set(t.default_translates)
$ covered = ours & total
$ uncovered = sorted(total - covered)
$ nonempty = [i for i in uncovered if str(getattr(t.default_translates[i], "what", "") or "").strip() not in ("", "...")]
```

判据：

| 指标 | 期望 |
|---|---|
| `len(ours)` | 等于补丁里的 `translate` 块数（少说明有块没被当成该语言的 translate 节点） |
| `len(covered)` / `len(total)` | 分母含菜单/字符串块，95%+ 即“有文字的都已覆盖” |
| `len(nonempty)` | **必须是 0 或个位数**；非零就要把它们导出补掉 |
| 抽样 id 的 `.what` | 应是新译文，而不是旧机翻（这条能证明“覆盖”而不只是“存在”） |

注意 `default_translates` 的 key 是 identifier 字符串，而 `language_translates` 的 key 是 `(identifier, language)` 元组——比较时取 `k[0]`，否则永远算成 0 覆盖。

## 3. 视觉：截图只作辅助证据

- `renpy.screenshot(path)` 抓当前帧；适合验证对白/字体/排版。
- 自建 screen 用 `show_screen` 弹出来多半不进截图（见 pitfalls #9）。要证明界面汉化，用 `click pos (x,y)` 真实点进菜单，或退一步用对象级断言：
  `renpy.text.text.Text("Full Name: X").text` 应等于译文。
- 字体验证：截图里**数字/英文正常、汉字全是方块** = 字体问题；两者都方块 = 文本本身没被替换。

## 4. 字形覆盖

```powershell
python <skill>/scripts/font_coverage.py <font.otf> <map.json>
```

输出“译文用到多少非 ASCII 字 / 字体有多少 / 缺哪些 / 影响多少行”。缺字影响 >1% 就换字体或加替换表。

## 5. 回归清单（每次改补丁都跑）

1. `lint` 与基线 diff，只允许出现预期的新增；
2. testcase：`len(ours)`、覆盖率、`nonempty` 三项；
3. 截图一张（对白）确认字体与排版；
4. `game/saves` 与 `%APPDATA%\RenPy\<save_dir>` 前后文件数一致（测试不污染存档）；
5. 补丁文件 mtime 与 `.rpyc` mtime 一致（确认引擎真的重编译了）。

## 6. 机翻质量的量化口径（人工/模型译文都适用）

单看覆盖率骗人：100% 覆盖也可能是 100% 直译腔。这里给三个可复现的量化判据，全部无第三方依赖。

### 6.1 回译 F1（唯一能横向比两个译本的指标）

把两侧中文都用**同一个裁判模型**回译成英文，与英文原句算词级 F1（对称、只看内容不看风格）：

```powershell
python `proofreading-pipeline` 的审校流程 --ids work/mt/qa/probe_ids.json ^
  --systems "old=work/mt/out/dialogue.jsonl,new=work/mt/out/dialogue_7b-chat3-sys-t0-all.jsonl" ^
  --key <KEY> --model <JUDGE_MODEL>
```

- 探针集要**固定**并含两类：批次接缝（每批首行）+ 随机抽样，否则看不出"上下文有没有救到接缝"。
- 判据：**它是回归守卫，不是排序器**。实测在 0.68 附近饱和：7B 0.6847 / 多轮上下文 0.6787 / 30B 0.6911 —— 差值都在噪声内（±0.02/√n）。掉 0.02 以上才值得查，谁"更好"必须人工对读。
- 逐段胜负（|ΔF1|>0.10）比均值更直观：`81 胜 / 84 负 / 437 平` 就是"没差别"。

### 6.2 结构完整性（必须 0）

```powershell
python `proofreading-pipeline` 的 `check_zh.py`      # 输出 qa_summary.json + suspects.csv
```

对每一段同时检查：`{tag}` 多重集、`[var]` 多重集、换行哨兵数、是否等于原文（echo）、CJK 占比、汉字/英文词长度比、英文残留词数。**结构破坏必须是 0**，其余按阈值抽样。

### 6.3 具体错误类计数（比 F1 更能说明问题）

按类统计，实例基线（12,813 段）：

| 类 | 定义 | 实例值 |
|---|---|---:|
| 繁体泄漏 | 简体目标里出现繁体字 | 17 (0.13%) |
| 半角标点 | 汉字后紧跟 `,` `.` `!` `?` | 2,739 段（规范化后清零） |
| 停顿标签错位 | `{w=}` 紧跟中文标点 | 46 → 18 |
| 未译散文段 | 无 CJK 且源文 ≥3 英文词 | 3（日期占位与两个 `???` 成就名，本就不该译） |
| 批级重试 | 整批校验失败、降级兜底 | 4.1%（1,392 批中 57） |

## 7. 交付口径怎么写

不要写“已完全汉化”。写：

```
对白 30,368 条 + 补漏 2,740 条（覆盖 32,720 / 32,789 个可翻译块 = 99.79%）
未覆盖 69 条，全部是空台词（"" 与 "..."），无文字
界面字面量 584 条（另有 61 条纯占位符不译）
字体：全量思源黑体，译文用到 3,118 个非 ASCII 字，字体缺 20 个（已做替换表）
人工修订 341 条（overrides.json），机翻批级重试率 4.1%（该部分为无上下文兜底）
回译 F1 0.6847；主菜单 9 个入口为烧字 PNG，仍英文（已知未覆盖项）
```

这样对方能自己判断还差什么，而不是被“完成”两个字糊过去。
