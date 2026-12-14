# 注意事项（按“会让你白干一轮”的程度排序）

每条只写**该怎么做**和**为什么**。

## 1. 命令行入口：用包内的 console python

```powershell
& "<dir>\lib\py3-windows-x86_64\python.exe" "<dir>\<entry>.py" "<dir>" lint
```

只有 `basedir` 之后的位置才是命令；写 `python.exe <entry>.py lint` 会被当成 `basedir=lint`，报 `Base directory ... does not exist`。
发行版 `.exe` 是 GUI 子系统程序，PowerShell 既不等它、也不接管 stdout —— 所以必须走 console python。

## 2. 覆盖 `_()` 字符串：运行期改字典

改 `translator.strings[lang].translations`，挂 `config.start_interact_callbacks` 持续对齐（见 `engine-internals.md` §2.2）。

原因：`StringTranslator.add()` 对重复 old 抛 `A translation for "..." already exists`；即使不抛，`new_change_language()` 里 strings 块的执行时机晚于 `language_callbacks`，靠 init 顺序压不过。

## 3. 字体：先量化缺字，再全局替换

先跑 `font_coverage.py` 解析 cmap 算缺字率。CJK 字体也不含 emoji、`❤`、`█`、零宽字符、罕见姓氏字——生成阶段做替换表（`❤`→`♥`、`█`→`■`、emoji 去掉），或换覆盖面更大的字体。

然后让所有字体指向它：

```renpy
init 900 python:
    ZZ_FONT = "fonts/<full-cjk>.otf"
    for f in [i for i in renpy.list_files() if i.startswith("fonts/") and i.lower().endswith((".ttf", ".otf"))]:
        for key in (f, f.rsplit("/", 1)[-1]):
            for b in (False, True):
                for i in (False, True):
                    config.font_replacement_map[(key, b, i)] = (ZZ_FONT, b, i)
```

`font_replacement_map` 每次取字形都会查，所以运行期切语言也生效。
`define gui.text_font = …` 只在 init 求值一次，读到的是当时的 `persistent.language`，运行期切语言不会重跑。

## 4. 覆盖率与 `_()`：都从运行期取，别信磁盘扫描器

缺口清单从 `renpy.game.script.translator` 取（`default_translates` / `strings`），减去本补丁已覆盖的 id，剩下的带 `who` / `with_` / 原文 / 旧译文导出。

原因：`generation.py:translate_list_files()` 只枚举 `renpy.loader.listdirfiles()`（磁盘），`scanstrings` 直接 `open()`——打包进 `.rpa` 的源码它看不见，会给出“全部来自 renpy/common”这种假象。

同理，`_()` 的数量（实盘 166 处 / 145 唯一）也得自己从运行期或源码正则数，别用 `scanstrings` 的结论。

自写 `.rpy` 解析器只负责“切片 + 给上下文”，不负责“是否完整”。菜单状态机遇到嵌套 `menu:`、`if` 分支里的 menu、或 `menu:` 后紧跟空行时会失步，之后整段被当成“还在菜单里”，缺口是整块整块的，而且这些行显示的是旧机翻（仍是中文），肉眼极难发现。

## 5. 写补丁文本：UTF-8 + `\n` + 转义

写出的 `.rpy` 必须是 UTF-8 + `\n`；字符串里的 `"` 要写成 `\"`、反斜杠写成 `\\`、换行写成 `\n`。
校验方式：写完后立刻 `lint`，语法错会直接定位到行。

## 6. `--savedir` 不是完全隔离

游戏目录下的 `game/saves` 也会被写（便携存档）。测试前后各查一次，别污染用户进度。

## 7. 截图只作辅助证据

`show_screen` + `pause` + `renpy.screenshot()` 的截图取的是 say 交互的最后渲染帧，临时 screen 常被交互重排掉。
验证真实界面就 `click pos (x,y)` 点进真实菜单；验证机制用对象级断言（`Text("<原文>").text`、`len(MAP)`、`len(language_translates)`）。

## 8. persistent 会盖住新默认值

`default persistent.x` 只在字段缺失时赋值，上一次测试写进 persistent 的旧值会一直赢，看起来像“补丁没生效”。
测试用全新 `--savedir`；probe 里显式 `persistent.x = <期望值>`，或用 `init python` 钉死。

## 9. 界面裸字面量：`Text.__init__` 钩子

screen 里裸写的 `text "..."` 不进取任何翻译表，改语言后仍显示英文。
用 `Text.__init__` 钩子 + 字面量对照表（`scripts/gen_ui_patch.py`）。

## 10. 第四类文本面：`renpy.input` / `renpy.notify`

源码正则扫 `renpy\.(input|notify)\s*\(\s*"…"`，并入 `Text.__init__` 钩子的对照表（实盘 14 处）。

这类提示串既不是 say 块、也没被 `_()` 包、也不是 screen 字面量——前三类统计报 100% 覆盖时，开局第一屏的姓名输入提示仍是英文。

## 11. 菜单选项进 strings 块

菜单/选项一律进 `translate <lang> strings:` 块，生成前全表去重（重复 key 抛异常）。

原因：`take_translates()` 对 `Menu` 节点走 `additional_strings[filename].append((lineno, s))`，即字符串表，不产生 translate 节点。

---

以下 12–16 针对「脚本全在 `game/scripts.rpa` 里」的打包发行版。

## 12. 打包发行版：只允许新增文件名或重打包

打包发行版补丁只能二选一：新增文件名（`zz_zh_*.rpy`），或重打包 `.rpa`（把被替换的文件从包里去掉）。

原因：`renpy/script.py:249 scan_script_files()` 的去重键是 `(fn, dir)`；loose 文件的 `dir` 是 gamedir，归档条目的 `dir` 不同 → 同一个脚本被当成两个模块，对白条数翻倍、`init` 副作用跑两次。
实测（同一副本，只改 loose 文件）：

| 状态 | 对白块 | prologue |
|---|---:|---:|
| 只有 `scripts.rpa` | 12,133 | 122 |
| 加 loose `prologue.rpy` | 12,255 | **244** |

## 13. 打包发行版的 id 从运行期取

写 probe 从 `renpy.game.script.translator` 取 `file_translates` / `additional_strings` / `default_translates`。

原因：`generation.py:translate_list_files()` 只枚举 `renpy.loader.listdirfiles()`（磁盘），`scanstrings` 直接 `open()`，打包进 `.rpa` 的源码它看不见。
另外 `translate chinese --empty` 生成的那个 `common.rpy` 把 `new` 写成空串，不要交付。

## 14. 停顿标签挪到标点之后

后处理把 `{w=…}` / `{p}` / `{nw}` / `{fast}` 这类纯停顿标签挪到标点之后：

```
\{(w=[0-9.]+|p|nw|fast)\}(?=[，。！？、；：])
```

`{/color}` 等闭合标签不动。实盘坏位 46 → 18。

## 15. 繁体与半角标点：离线兜底

离线繁→简用 Windows `Microsoft.VisualBasic.Strings::StrConv(s, SimplifiedChinese)`（不需要 zhconv/opencc，pip 常被墙）。
标点用保守规则：`...` → `……`，行尾 `.` → `。`。实盘：繁体 17/12,813、标点 2,739 段。

## 16. 作品名从字符串表里摘出来

装配器维护 `FIXED_STRINGS`（专有名词/作品名），从 strings 块里排除，再在 init 里钉死：

```renpy
init 940 python:
    _stl = renpy.game.script.translator.strings.get("chinese")
    if _stl is not None:
        _stl.translations.update({"<游戏英文名>": "<游戏英文名>"})
    config.name = "<游戏英文名>"
```

运行期标题栏是查表拿的（`config.name` 在显示前过一次 `translate_string`），所以 `define config.name = _("<游戏英文名>")` 一旦进表，标题栏就跟着表走。
优先级要晚于「字符串表对齐回调」所在的 init 层（模板里对齐在 init 930），否则每次交互被 `update()` 覆盖回去。
验证：`Start-Process game.exe` 后看 `(Get-Process -Id $p.Id).MainWindowTitle`。
