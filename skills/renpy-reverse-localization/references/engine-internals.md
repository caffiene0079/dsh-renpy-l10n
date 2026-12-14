# Ren'Py 引擎内部机制（本地化相关）

以下路径均相对游戏目录下的 `renpy/`（发行版会把引擎源码一起带出来，可直接读）。

## 1. 文件格式

| 文件 | 内容 |
|---|---|
| `*.rpy` | 脚本源（发行版通常没有） |
| `*.rpyc` | 编译后的 AST：`RENPY RPC2` 头 + 若干 `(slot:u32, start:u32, length:u32)` + zlib 压缩的 pickle |
| `game/cache/bytecode-312.rpyb` | Python 字节码缓存 |
| `game/saves/*.save` | 普通 ZIP：`screenshot.png` + `log`（pickle 的 rollback 数据）+ `json` |
| `persistent` | 跨存档状态（解锁、设置、`preferences.language` 等），zlib+pickle，不是 zip |

改脚本一律改 `.rpy`，让引擎自己编 `.rpyc`。**不要编辑 rpyc 或用 `.rpyc` 覆盖 `.rpy`**（引擎按 mtime 判断是否重编，覆盖会导致行为不可预期）。

## 2. 语言与翻译的两套机制

### 2.1 对白：`translate <lang> <identifier>:`

- 收集：`ScriptTranslator.take_translates()`（`translation/__init__.py`）把每个 `Translate`/`TranslateSay` 节点存进
  `self.language_translates[(identifier, language)] = node` —— **普通字典赋值，同 id 后写覆盖前写，不报错**。
- 查找：`lookup_translate(identifier)` 先看 `language_translates`，没有才回落到 `default_translates`（原文）。
- 因此：把 `zz_*.rpy`（文件名排在后）放进 `game/`，用同 id 写一份 `translate <lang> <id>:` 即可替换任意对白。

**id 生成**（`translation/__init__.py` 的 `create_translate` + `unique_identifier`）：

```
digest = md5(code + "\r\n").hexdigest()[:8]      # code = Say.get_code()
id     = label.replace(".", "_") + "_" + digest
若该 label 内已出现过同 digest：id = base + "_1", "_2", ...   # 按出现顺序递增
```

`Say.get_code()`（`ast.py`）：

```
" ".join([who?] + attributes* + ["@", temporary_attributes*]? + [encode_say_string(what)]
         + ["nointeract"]? + ["id", identifier]? + [arguments?] + ["with", with_]?)
```

`encode_say_string(s)`（`translation/__init__.py`）：`\` → `\\`、换行 → `\n`、`"` → `\"`、连续空格第二个起转义，然后整体加引号。

菜单项、`translate <lang> strings:` 里的 `old/new` 是另一套（字符串表）。

### 2.2 字符串：`StringTranslator`

- `translator.strings[language]` 是 `StringTranslator`，内部 `self.translations: dict[old -> new]`。
- `StringTranslator.add()` 对**重复 old 直接抛异常**：`A translation for "..." already exists`。所以想覆盖别人的 `translate <lang> strings:` 词条，用另一个 strings 块会直接崩。
- 正解：运行期改字典，并在交互开始时反复对齐：

```renpy
def apply( ):
    stl = renpy.game.script.translator.strings.get(LANG)
    if stl: stl.translations.update(MY_MAP)
config.start_interact_callbacks.append(apply)
```

`renpy.translate_string(s)` 读的是同一张表；`_(...)` 包裹的文本、以及**菜单选项**都走它。

### 2.3 语言切换的时序

- `renpy/common/00start.rpy`：`init -1600` 里 `config.language = None`；随后 `_init_language()` 在运行期（`_start` / `after_load` / 主菜单流程）被调用，取 `os.environ["RENPY_LANGUAGE"] or config.language or _preferences.language`。
- 结论：在 `init 1`（或更晚、但早于运行期 `_init_language()`）里设 `config.language = "<Lang>"` 即可；`init -1500` 也行，但 Ren'Py lint 会对超出 -999..999 的 init 优先级发告警。环境变量 `RENPY_LANGUAGE` 能压过 config.language。
- `renpy.change_language(lang)` 只设置 `renpy.game.preferences.language` 与执行 translate 块，**不改 `config.language`**；用 `config.language` 判断“是否切成功”会误判。
- `new_change_language()` 的顺序：`tl.python` → `tl.early_block` → `config.language_callbacks` → deferred styles → `tl.block`。所以 `language_callbacks` 里做的事会被随后的 strings 块覆盖；要压过 strings，必须用 `start_interact_callbacks`。

## 3. 字体

- 文本样式最终落到 `renpy/text/font.py` 的取字形路径，第一件事就是：
  `fn, bold, italics = renpy.config.font_replacement_map.get((fn, bold, italics), (fn, bold, italics))`
  —— 这个替换是**每取字形都查**，值必须是字体文件名字符串（不能塞 FontGroup 对象，后面直接当路径用）。
- 所以“全局换字体”只需维护 `config.font_replacement_map`，无需改任何 style。
- 图片字形走 `image_fonts`，`config.font_replacement_map` 同样先于它生效。
- `gui.text_font` / `gui.interface_text_font` 多为 `define`，**只在 init 求值一次**；运行期切语言不会重算，这是“切了语言仍满屏方块”的根因。
- CJK 字体选型：思源黑体（Source Han Sans / Noto Sans CJK）覆盖约 20,976 个 `U+4E00–9FFF` 字形；`Lite` 子集通常只有 3k 级。`.ttc` 集合在部分解析路径上不可用，优先 `.otf`/`.ttf`。

## 4. 界面文本

- 屏幕里 `text "..."`、`textbutton "..."` 的字面量**不进取任何翻译表**；只有 `_()` 包裹或 `translate <lang> strings:` 里登记过的旧值才会被替换。
- 显示层唯一切口：这些文本最终都构造成 `renpy.text.text.Text`。接管其 `__init__` 即可按字面量精确替换：

```renpy
import renpy.text.text as _rtt
_orig = _rtt.Text.__init__
def _patched(self, text, *a, **kw):
    if isinstance(text, str):
        text = MAP.get(text, text)
    return _orig(self, text, *a, **kw)
_rtt.Text.__init__ = _patched
```

注意：`.rpy` 里的 `"\n"` 在解析时变成真实换行，对照表的键要同时登记“转义形式”和“真实换行形式”。

## 5. 存档与 persistent

- 路径：`%APPDATA%\RenPy\<config.save_directory>`（Windows）；`config.save_directory` 在 `options.rpy` 里。
- 游戏目录下若存在可写的 `game/saves`，引擎会把它也当成一个便携存档位置同时写 —— **`--savedir` 并不能完全隔离**。
- 多语言/多版本发行版常共用同一个 `save_directory`：改文本前先确认存档归属，测试时用临时 `--savedir` 并在测试前后核对用户存档目录的文件数与 mtime。

## 6. 命令行与运行期钩子

- 命令：`<python> <入口>.py <basedir> run|lint|test|compile|rmpersistent`，`run` 可带 `--savedir`、`--warp`。
- `lint`：不做显示，检查语法、悬空 label/screen、缺失资源、image 定义等，输出到 stdout + `log.txt`。
- `test`：跑 `.rpy` 里的 `testcase`，可以 `click pos (x,y)`、`pause`、`$ python`、`assert`、`run <action>`、`exit`；是**唯一**能在无人工干预下验证真实渲染的手段。
- 常用钩子：
  - `config.start_interact_callbacks` —— 每次交互开始（语言块已执行完），适合“持续压过翻译表”
  - `config.language_callbacks[lang]` —— 语言切换时（早于 strings 块）
  - `config.label_overrides` —— 把某个 label 重定向（测试时可跳过 splashscreen）
  - `config.say_menu_text_filter` —— 只过滤 say/菜单标题，**注意**：语言切到目标语言后，它收到的是“已翻译后的文本”，因此不能用来做“英文→中文”的映射
