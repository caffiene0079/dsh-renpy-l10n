---
name: renpy-reverse-localization
description: "Ren'Py 适配器（属于 localization-director 统一汉化流程）：对 Ren'Py 游戏（.rpyc/发行版）做逆向与本地化工程——反编译与校验、按引擎规则重建翻译 id、导出文本与场景触发/条件上下文、回填与注入、修中文豆腐块与字体、接管界面里未包 _() 的字面量、用 renpy test 量化覆盖率与回归截图。用户提到 Ren'Py 汉化、rpyc 反编译、unrpyc、translate 块、字体缺少字形、方块字、语言切换不生效、翻译不生效、游戏文本替换时使用。"
---

# Ren'Py 逆向 + 本地化

面向**已发行的 Ren'Py 游戏**（只有 `.rpyc`、`lib/`、`game/`、`*.exe`），目标是把文本换成目标语言并证明它真的生效。

> 本页是 [`localization-director`](../localization-director/SKILL.md) 统一流程的 Ren'Py 适配器：负责反编译、AST 文本与条件上下文导出、UI/文字注入、回填、字体、lint/运行期验证；翻译/审校/UI 判据不在此另立。

## 原则

1. **只在副本上动刀。** 先把整个游戏目录复制进工作区（`robocopy <src> <dst> /E /DCOPY:T`），一切编译、补丁、测试都在副本里做；原目录只读。副本还能顺手解决权限问题。
2. **以引擎为准，不以我的解析器为准。** 覆盖率、缺口、id 一律从 `renpy.game.script.translator` 里读；自己写的 `.rpy` 扫描器只用来切片和带上下文，它一旦和引擎不一致，以引擎为准（见 `references/pitfalls.md` 的 menu 失步坑）。
3. **三种注入点各管一段，别混用。**
   - 对白 → `translate <lang> <id>:` 块（id 走 `<label>_<md5>` 规则）
   - `_()` 包裹的字符串/菜单项 → `StringTranslator.translations` 运行期覆盖
   - screen 里裸写的 `text "..."` → 显示层 `Text.__init__` 钩子
4. **每批都验证再进下一批。** 行数、identifier 序列、标记（`{b}{i}[var]%(Me)s`）零丢失，缺一不可；汇总后再用引擎侧计数复核。
5. **术语表是项目资产，一个项目一套。** 开工前从原文提取专名（含昵称/简称），定成 `TERMS.md`（英文→统一译名）+ `canon.tsv`（错形→正形）；放在项目目录里跟着项目走，不要复用别的项目的表。校对、重译、机翻注入都用这一份。
6. **不许自创提示词。** 驱动大模型必须用现成模板：校对走 `proofreading-pipeline`、机翻与术语走 `story-translation-pipeline` 的固定流程。**不要临时拼「帮我看看这段翻译有没有问题」这类 prompt 去跑产物**：这些模板是拿 4.9 万行实测校准过的（行数纪律、A/B 分类、输出硬格式、模型对长指令的耐受度），自拼的 prompt 会让行数漂移、输出无法校验。唯一例外是**诊断性提问**（例如让模型看断点/看术语），但诊断结果不能当产物用。
7. **如实报口径。** 说清“多少条由本补丁提供、多少条仍是原包文本、多少条是无字的空台词”，不要用“已全部汉化”糊过去。

## 资料地图（先看这张表再决定读什么）

正文只放主干和结论；细节都在 `references/`、提示词在 `assets/prompts/`、可执行脚本在 `scripts/`。
**不要一次全读**——按手头这一步查表取用。

| 你现在要干的事 | 读这份 | 大概多长 |
|---|---|---|
| **把剧情文档翻成中文**（术语→机翻→校对→改稿→质检） | **另一个 skill**：`story-translation-pipeline` | — |
| 反编译、翻译表结构、字体查找、`Text` 构造、存档位置 | `references/engine-internals.md` | 7 KB |
| **场景边界怎么算**（label 区间、gallery 回放段、AST 导出） | `references/scene-extraction.md` | 6 KB |
| 打包发行版（只有 `.rpa`）怎么处理 | `references/rpa-packed-release.md` | 9 KB |
| 出问题了：现象→根因→对策 | `references/pitfalls.md` | 11 KB，**按症状查** |
| 怎么证明「真的生效了」、覆盖率怎么报 | `references/verification.md` | 6 KB |
| **文案红线、术语表模板、整条翻译流水线** | **另一个 skill**：`story-translation-pipeline` | — |

### 脚本（都能直接跑；工作区路径按项目指定）

> 翻译/术语/校对相关脚本在 `story-translation-pipeline` / `proofreading-pipeline` skill 里。

| 脚本 | 干什么 |
|---|---|
| `scripts/ast_dump.py` | 从引擎 AST 导出 label 区间 + 全部语句的 id/位置（注入临时 rpy，跑完自删） |
| `scripts/build_scenes.py` | 按行号切场景表；`--replay` 取 gallery 回放段；`--export` 导出单场景 |
| `scripts/idmatch.py` | 按引擎公式重建 translate id，量覆盖率 |
| `scripts/unrpyc_run.py` | 单线程反编译（绕过沙箱命名管道限制） |
| `scripts/font_coverage.py` | 解析字体 cmap，算缺字率 |
| `scripts/rebuild_rpy.py` | 用终稿重建 `zz_zh_dlg_*.rpy`（id 映射替换，不动结构） |
| `scripts/install_zh.ps1` | 装进游戏目录 + 清旧 `.rpyc` |

---

## 两条轨道：先看 `game/` 里有没有散落 `.rpyc`

| 你看到 | 走哪条 | 去哪读 |
|---|---|---|
| `game/*.rpyc` 散落 | 本页主流程（反编译 → 注入） | 本页 |
| 只有 `game/*.rpa` + `cache/` + `saves/` | **打包轨道** | `references/rpa-packed-release.md` |

打包轨道的要点先记住三条，其它都在那份参考里：

1. **很多包把 `.rpy` 明文源码一起打进去了**（实例：`case/packed-rpa-63.md`），先 `rpa_tool.py list` 看一眼——有源码就不用 unrpyc。
2. **绝对不要把与包内同名的 `.rpy` 放进 `game/`**：`scan_script_files()` 按 `(fn, dir)` 去重 → 整脚本加载两遍（`case/loose-rpy-double-load.md`）。
3. 引擎自带的 `translate` 生成器**看不见打包脚本**（`listdirfiles()` 只枚举磁盘），必须用 probe 从运行期 `translator` 里导 id。

## 快速路径

```
1 侦察 → 2 反编译 → 3 度量 → 4 注入点设计 → 5 导出场景文档
   → [翻译流水线接手] → 6 汇编 → 7 字体 → 8 默认语言 → 9 lint/test → 10 交付
```

**本 skill 的边界**：负责「把游戏变成可翻译的文档」和「把译文装回游戏」，**不负责翻译本身**。
中间那段交给 `story-translation-pipeline` skill（吃场景文档、吐按 id 对齐的中文）。

第 2 步在打包轨道上通常变成「rpa 解包 + 读源码」。

### 1. 侦察

```powershell
Get-ChildItem <游戏目录>                       # game/ lib/ renpy/ res/ *.exe *.py
Get-Content <游戏目录>\game\cache\build_info.json   # 名称、版本
Get-Content <游戏目录>\game\script_version.txt      # Ren'Py 版本元组
Get-ChildItem <游戏目录>\game -Filter *.rpyc        # 只有 rpyc 说明是发行版
Get-ChildItem <游戏目录>\game\tl                      # 已带的语言包（先看它够不够）
```

记下 `config.save_directory`（反编译后的 `options.rpyc`）——存档与 `persistent` 都在 `%APPDATA%\RenPy\<save_directory>`，多语言版本常常共用同一个，别把测试塞进用户存档。

**命令行入口**：发行版 exe 是 GUI 子系统，直接带参数调用既没有 stdout 也不会等待。用同目录的 console python：

```powershell
& "<游戏目录>\lib\py3-windows-x86_64\python.exe" "<游戏目录>\<入口>.py" "<游戏目录>" <lint|test|run>
```

（`lint` 静态体检，`test` 跑 testcase，`run` 正常启动。末尾可加 `--savedir <临时目录>`。）

### 2. 反编译

```powershell
git clone --depth 1 https://github.com/CensoredUsername/unrpyc.git <工作区>\tools\unrpyc
python <skill>/scripts/unrpyc_run.py -c <rpyc 副本目录>
```

`unrpyc_run.py` 强制单线程：沙箱/受限环境里 `multiprocessing` 建命名管道会失败（`PermissionError WinError 5`），它把 `_multiprocessing` 置 `None` 绕过。`--try-harder` 只在明显被混淆时用。

`.rpyc` 结构：`RENPY RPC2` + 若干 `(slot, start, length)` + zlib pickle 的 AST。不要试图手改 rpyc，改 **`.rpy`** 让引擎自己编译。

### 3. 度量（先回答“现有汉化到底行不行”）

```powershell
python <skill>/scripts/idmatch.py probe <反编译目录> <反编译目录>/tl/<Lang> <某个label>
python <skill>/scripts/idmatch.py build <反编译目录> <反编译目录>/tl/<Lang> <out.json>
```

`idmatch.py` 按引擎公式重建 id：

```
id = label.replace(".", "_") + "_" + md5( " ".join(Say.get_code() parts) + "\r\n" )[:8]
```

并把“源语言语句数 / 命中数 / 未译数”打出来。**命中率高说明翻译内容在、只是没生效**（多半是字体或语言开关），别急着重译。

### 4. 注入点设计

| 文本在哪 | 用什么 | 依据 |
|---|---|---|
| 对白（say 语句） | `translate <lang> <id>:` | `language_translates[(id, lang)] = node` 是**字典赋值**，后加载的同 id 块静默替换，文件名排序 `zz_*` 天然靠后 |
| `_("...")` 字符串、菜单项 | 运行期改 `translator.strings[lang].translations` | `StringTranslator.add()` 对重复 key 直接抛异常，`translate <lang> strings:` 覆盖会失败（见 pitfalls #2） |
| screen 裸字面量 `text "..."` | 钩 `renpy.text.text.Text.__init__` | 这类文本不进任何翻译表 |
| `renpy.input("…")` / `renpy.notify("…")` | 同上（也走 `Text`） | **第四类**：既不是 say 块也不是 `_()`，前三类统计里完全隐形 |

> 第四类实盘教训：前三类报「100% 覆盖」时首屏 `renpy.input` 仍是英文（`case/fourth-text-surface.md`）。`renpy.(input|notify)("…")` 必须单独正则扫一遍源码。

## 翻译交给另一个 skill

本 skill 是 Ren'Py **适配器**：只负责取文本/上下文与回填/验证。总流程从 `localization-director` 进入；经 `story-text-prep` 归一后，机翻、术语、审校、改稿与 UI 质检都由统一的 core skills 负责：

| 阶段 | 归谁 |
|---|---|
| 反编译、切场景、导出 `[id] 英文｜中文` 文档 | **本 skill** |
| 文本准备、场景触发图、UI 上下文 | `story-text-prep`（场景图契约）+ 本 skill 的 Ren'Py 提取 |
| 术语表、整场机翻、术语审定 | `story-translation-pipeline` |
| 审校、改稿、最终审校 | `proofreading-pipeline` |
| UI 文本的专用翻译/审校 | `ui-localization` |
| 重建 `.rpy`、装机、lint | **本 skill** |

只记一条：**导出文档要带 `[id]`、说话人、英文原文**，没有 id 译文就对不回来。

### 5. 导出场景文档（交给翻译流水线）

**先取场景边界：从引擎 AST 拿，不要从文本猜。**

```powershell
python <skill>/scripts/ast_dump.py --game "<游戏目录>" --out ast_dump.json
python <skill>/scripts/build_scenes.py --dump ast_dump.json --out scenes_all.tsv
python <skill>/scripts/build_scenes.py --dump ast_dump.json --export <label> --out scene.md --replay
```

`example_scene` 这类场景的边界是 `label 起始行` 到 `renpy.end_replay()`；不认会把整章算进来（`case/replay-boundary.md`）。细节见 `references/scene-extraction.md`。

**同时导出 Ren'Py 的场景/触发图**：`label`、`if/elif/else` 条件、`menu` 选项、`jump`/`call`/`return`、相关变量/持久状态必须写进统一的 `scene_graph/v1`（格式见 [`story-text-prep/references/scene-graph-contract.md`](../story-text-prep/references/scene-graph-contract.md)）。**Ren'Py 的线性路径只是 fallback；不能不导条件图。** AST 的 `If`/`Menu`/`Jump`/`Call` 就是证据，不能用 `prev/next` 猜。

```powershell
python <skill>/scripts/build_chapters.py <反编译目录> <反编译目录>/tl/<Lang> <工作区>/chapters
```

产出每行带 `idx / identifier / who / with / old_zh / english / prev / next` 的文档——`prev/next` 是上下文，`old_zh` 是旧译文。

**这份文档就是交接物**：给它贴 `[id]`、说话人、英文原文，翻译流水线才能把中文对回原位。
要打散成小批（例如 400 行一包）再交给译员，用：

```powershell
python <skill>/scripts/make_shards.py <工作区>/chapters <工作区>/shards 400
```

译文回来后先用 `scripts/validate_shards.py` 校验（行数、identifier、空译、标记丢失），**不合格不许进汇编**。
下一步的整条翻译流程见 `story-translation-pipeline` skill。

### 6. 汇编

```powershell
python <skill>/scripts/apply_translations.py <工作区>/chapters <工作区>/translations <out>\zz_zh_full.rpy> [手工译文目录]
```

按**行位置**对齐（不是按 identifier），并复算重复 id 的 `_1/_2` 后缀——全游戏通常有百分之几的行属于重复 id 组，按 id 硬套会互相覆盖。同时剔除屏幕关键字冒充说话人的行（`label`、`text`、`imagebutton`…）和非文本行（资源路径、颜色值、纯占位符）。

### 7. 字体（中文“豆腐块”的唯一正解）

先量：`python <skill>/scripts/font_coverage.py <font.ttf> <map.json>` —— 直接解析 cmap，看译文用到多少字、字体缺多少。

再修：`config.font_replacement_map`（`renpy/text/font.py` 每次取字形都会查）把每个拉丁字体映射到全量 CJK 字体，**不要指望改 `gui.text_font`**——它是 `define`，只在 init 求值一次，运行期切语言不会重算。

```renpy
init 900 python:
    ZZ_FONT = "fonts/<full-cjk>.otf"
    for f in [i for i in renpy.list_files() if i.startswith("fonts/") and i.lower().endswith((".ttf", ".otf"))]:
        for key in (f, f.rsplit("/", 1)[-1]):
            for b in (False, True):
                for i in (False, True):
                    config.font_replacement_map[(key, b, i)] = (ZZ_FONT, b, i)
```

字体选取：思源黑体 / Noto Sans CJK / 系统 YaHei（`.ttc` 多数解析器不吃，优先 `.otf`）。缺的十几个字（emoji、❤、生僻符号）在生成阶段做替换表，不要指望字体全包。

### 8. 默认语言

```renpy
init 1 python:          # 00start.rpy 在 init -1600 置 None；init 1 晚于它和游戏的 init 0
    config.language = "<Lang>"
```

真正生效点是运行期第一次调用 `_init_language()`（`renpy/common/00start.rpy`），所以任何晚于 `init -1600`、早于运行期的 init 都行；`init -1500` 也可以，但 lint 会对 -999..999 之外的优先级发告警。`renpy.change_language()` 只改 `preferences.language`，**不会**更新 `config.language`（拿它当“是否切换成功”的判据会误判）。

### 9. 验证（renpy test 运行器）

```powershell
& "<副本>\lib\py3-windows-x86_64\python.exe" "<副本>\<入口>.py" "<副本>" test <testcase名> --savedir <临时目录>
```

testcase 模板见 `templates/zz_probe.rpy`。关键判据：

- `len([k for k,v in language_translates.items() if k[1]==LANG and v.filename.endswith("zz_zh_full.rpy")])` —— 本补丁提供的节点数；
- `len([k for k in total if k not in covered])` —— 未覆盖块数，并区分“有文字的”和“空台词/占位符”；
- `renpy.screenshot(path)` 抓实际画面（注意：**用 `renpy.show_screen` 临时弹的自建 screen 常常不进截图**，要验证真实界面就点进真实菜单）；
- `renpy.text.text.Text("<原文>").text` —— 断言界面字面量钩子生效。

改完任何 `.rpy` 后的最小回归：`lint` 一次（语法与悬空引用）+ 跑一次 testcase（加载、覆盖计数、截图）。补丁改动大时先 lint，别直接开跑。

### 10. 交付

补丁装法固定：`.rpy` 丢进 `game/`（引擎自动编译 `.rpyc`），字体丢 `game/fonts/`。卸载 = 删同名 `.rpy` 与 `.rpyc`。
交付时列清：每个补丁负责哪类文本、条数、覆盖口径、已知未覆盖项、回滚方式。

**默认交付形态：一个建好的游戏目录 + 原版 zip 备份（不要让用户跑脚本）。**

交付目录不预设：完成后统一询问用户成品放哪。下面示例以 `$dst` 为问定的交付目录。

用户的原话是「点击就能玩，不想自己执行脚本」。所以收尾不是给 install.ps1，而是替他做完：

```powershell
# 1) 复制一份完整游戏到问定用户的交付目录（images.rpa 要真拷贝，不能留符号链接，否则删掉原版就废了）
$src = '<原版目录>\Game-1.0-pc'                  # 原版目录（只读，不动）
$dst = '<交付目录>\Game-1.0-pc-zhCN'              # 交付目录：先问用户
robocopy $src $dst /E /DCOPY:T /NFL /NDL /NJH /NP /R:2 /W:2     # 8.6 GB 在 NVMe 上约 10 s

# 2) 把补丁按最终形态装进新目录（.rpy + fonts/，立刻能被引擎编译）
pwsh -File install-zh.ps1 -GameDir $dst

# 3) 原版打 zip 备份，放原版目录旁（tar.exe 即 bsdtar，能直接写 zip；7z 通常没装，Compress-Archive 又慢又吃内存）
tar -a -c -f '<原版目录>\Game-1.0-pc-original.zip' -C '<原版父目录>' 'Game-1.0-pc'

# 4) 证明「双击就能玩」：直接起 exe，不是 python 入口
$p = Start-Process -FilePath "$dst\Game.exe" -WorkingDirectory $dst -PassThru
Start-Sleep 12; (Get-Process -Id $p.Id).MainWindowTitle      # 期望是游戏名
```

要点：

- **`-zhCN` 目录必须自包含**：`images.rpa` 真拷贝（验证 `(Get-Item $f).LinkType` 为空）。用符号链接省空间会让用户一删原版就打不开。
- **zip 用 `tar -a -c -f x.zip -C <父目录> <目录名>`**，8.7 GB 约 2–3 min，条目数 = 文件数 + 目录数；建完 `tar -tf` 数一遍。
- **双击验证要起 `.exe`**，不是 `python.exe <entry>.py`——后者证明不了用户双击能开。
- 顺手看一眼窗口标题：`config.name = _("<游戏英文名>")` 会被机翻（`case/title-translated.md`），要按 §7 钉死专有名词。
- 原版目录**不删**。让用户自己决定腾不腾空间；要删也是他一句话的事。

## 坑速查

现象→根因→对策见 `references/pitfalls.md`（按症状查，别通读）；引擎内部机制见 `references/engine-internals.md`。

最常踩的五条（全部 16 条见 `references/pitfalls.md`）：

1. **发行版 exe 带参数无输出** → 用 `lib/.../python.exe <入口>.py <basedir> <cmd>`。
2. **`translate <lang> strings:` 覆盖不生效** → 重复 key 抛异常；改为运行期改 `translations` 字典。
3. **切语言后满屏方块** → `gui.text_font` 冻结在 init；用 `font_replacement_map`。
4. **重复 id** → 同一 label 内重复语句会被加 `_1/_2`；按 label 内顺序复算。
5. **打包版放回同名 `.rpy`** → 脚本加载两遍；只能新增文件名或重打包 `.rpa`。

> 翻译侧的坑（机翻 partial、校对输入过期、标签在改稿中被吃掉）见 `story-translation-pipeline` skill 的「硬规矩」。

---
