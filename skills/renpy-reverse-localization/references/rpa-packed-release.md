# 打包发行版（.rpa）的汉化轨道

前一轨道（`SKILL.md` 主流程）假设 `game/` 下有散落的 `.rpyc`。**但很多发行版把脚本全打进 `game/scripts.rpa`**，`game/` 里只剩 `.rpa` + `cache/` + `saves/`。这一页是那条轨道的完整替代方案，全部来自一次实盘（Persona 4 Rise Gaiden 1.2 / Ren'Py 8.3.2 / 11,745 段对白）。

## 1. 先判断你面对的是哪条轨道

```powershell
Get-ChildItem <game>\game | Select-Object Length,Name
# 只有 *.rpa + cache/ + saves/ + *_background.png  ->  打包轨道（本页）
```

## 2. RPA 格式（Ren'Py 8）

```
头:      b"RPA-3.0 " + b"%016x"(index_offset) + b" " + b"%08x"(key) + b"\n"
索引:    seek(index_offset) -> 读到文件尾 -> zlib.decompress -> pickle -> dict
         { "相对路径": [ (offset, dlen, start_bytes), ... ] }   # 每个整数都与 key 异或
文件体:  明文！不做压缩。renpy.loader.load_from_archive() 直接
         RWopsIO(afn, "rb", base=offset, length=dlen)
```

- 索引键是 **dict**，不是老版本的三元组 list；`start` 为空 bytes 时忽略。
- 常见 key 是 `0x42424242`（"BBBB"，即默认弱 key），但必须从头部读，别写死。
- 因为文件体不压缩，解包只是"算偏移 + 读字节"，不需要解密库，也不需要联网。

可直接用 `scripts/rpa_tool.py`（无第三方依赖）：

```powershell
python scripts/rpa_tool.py list    work/archives/scripts.rpa      # 看包内清单
python scripts/rpa_tool.py extract work/archives/scripts.rpa work/extract/scripts
python scripts/rpa_tool.py cat     work/archives/scripts.rpa "script.rpy"
```

## 3. 关键发现：源码常常就在包里

实盘里 `scripts.rpa` 有 140 项：**63 个游戏 `.rpy` 明文源码（3,468 KB）+ 63 个 `.rpyc` + 一个 7 文件的西班牙语 `tl/` 包**。

```powershell
python scripts/rpa_tool.py list work/archives/scripts.rpa | Select-String "\.rpy$"
```

一旦 `.rpy` 存在：**不需要 unrpyc**，而且拿到的是带注释、带 `screen`、带 `init python` 的真源码，比反编译产物可靠得多。先查这一条，再决定要不要反编译。

## 4. 陷阱：把同名 `.rpy` 放回 `game\` 会让整脚本加载两遍

`renpy/script.py:249 scan_script_files()` 的去重键是 `(fn, dir)`：

- 归档条目的 `dir` 与磁盘条目的 `dir` 不同 → 同一个脚本被当作两个模块各自加载；
- 后果：`translate` 节点翻倍、`init` 块跑两次、`_()` 字符串重复。

实测（同一副本，只改 loose 文件）：

| 状态 | 对白块总数 | 其中 prologue |
|---|---:|---:|
| 只有 `scripts.rpa` | 12,133 | 122 |
| 加一个 loose `prologue.rpy` | **12,255** | **244** |
| 删掉后 | 12,133 | 122 |

**结论**：打包发行版只能两种改法——
1. **新增文件名**（`zz_zh_*.rpy`，绝对不要与包内文件重名）；
2. **重打包 .rpa**（把被替换的文件从包里去掉），版本升级后要重做。

## 5. 陷阱：引擎自带的 `translate` 生成器看不见打包脚本

`renpy/translation/generation.py:436 translate_list_files()` 只枚举 `renpy.loader.listdirfiles()`，即**磁盘文件**；`scanstrings.scan_strings()` 更是直接 `open(filename)`。所以：

```
renpy <base> translate <lang> --empty      # 只会写出 tl/<lang>/common.rpy
```

而且这个 `common.rpy` 的 `new ""` 会把 382 条系统文案清空——**不要原样交付**。

**正解**：自己写 probe，从运行期读引擎的翻译表（`templates/rpa_probe_dump.rpy`）：

```renpy
init 999 python:
    def zz_dump(name):
        T = renpy.game.script.translator
        # 1) 对白：file_translates[filename] -> [(label, Translate|TranslateSay)]
        #    每项有 .identifier / .filename / .linenumber / .block / 以及 Say.get_code()
        # 2) 菜单串：T.additional_strings[filename] -> [(line, text)]   （注意：不是 translate 块！）
        # 3) 屏幕字面量：遍历 renpy.game.script.all_stmts 里的 ast.Screen -> SL2 节点
        #    SLDisplayable 的 .name / .positional / .location
        # 4) _() 字符串：renpy.translation.scanstrings.scan() 只能看到磁盘文件，游戏自己的看不到
```

跑法（与主流程一致）：

```powershell
& "<copy>\lib\py3-windows-x86_64\python.exe" "<copy>\<entry>.py" "<copy>" test zz_dump --savedir <tmp>
```

## 6. 四类文本面（打包轨道实测口径）

| # | 文本在哪 | 数量（实例） | 注入手段 |
|---|---|---:|---|
| 1 | say 语句 | 12,133 块（342 空台词 + 46 个 `...`） | `translate <lang> <id>:`（id 从探针导出） |
| 2 | `menu:` 选项 | 580 条 / 445 唯一 | 引擎在 `take_translates()` 里把 Menu 项塞进 `additional_strings` → 走**字符串表** |
| 3 | screen 裸字面量 `text "..."` | 207 处 / 66 唯一 | `Text.__init__` 钩子或重定义 screen |
| 4 | `renpy.input()` / `renpy.notify()` 的提示串 | 14 处 | 同上（也走 `Text`）——但**只靠前三类统计会漏掉它** |

第 4 类实盘教训：玩家开局第一屏的 `renpy.input("What is your first name?")` 在四类统计里都不出现，前三类"100% 覆盖"时它仍是英文。**`renpy.(input|notify)("…")` 必须单独扫一遍。**

而 `_()` 数量不能只信 `scanstrings`：它读磁盘，游戏自己的 `_()` 全在归档里 → 实盘用源码级正则扫出 **166 处 / 145 唯一**（`screens.rpy` 102、`achievements.rpy` 51）。这些 `_()` 运行期照样查字符串表，所以是能译的。

## 7. 图像内文字：绕不过去的一层

主菜单入口常被改成烧字 PNG：

```renpy
#textbutton _("NEW GAME") action Start()        ← 被注释掉
imagebutton:
    idle "newgame_button2.png"
    hover "newgame_buttonhover.png"
```

实例里 `screen navigation()` 有 24 个 active imagebutton、只剩 3 个 textbutton；被源码引用的"疑似烧字图" 74 个（`images/` 65、`gui/` 2、`gui/overlay` 2、`gui/phone/overlay` 2、vrwaifu 3）。验证方法：从 `images.rpa` 取出那张 PNG 看一眼（`rpa_tool.py extract ... --filter newgame_button2.png`）。

三条路：换图 / 改回 textbutton / 接受英文。**在交付说明里写清楚**，别写"已全部汉化"。

## 8. 字体也在归档里

`fonts.rpa` 里的字体是拉丁字体（实例：15 个字体里 `MinervaModern_Bold/Black` 的 CJK 覆盖率为 0；`Naruto.ttf` 6,713、`Pokemon_Dialogue.TTF` 7,933，都是残子集，不能当主字体）。

做法：把 CJK 字体作为 loose 文件放进 `game/fonts/`，再用 `config.font_replacement_map` 全量映射（见 `SKILL.md` §7）。注意映射要同时覆盖：

- `renpy.list_files()` 里所有 `.ttf/.otf`（含 `fonts.rpa` 内与 `renpy/common` 内的）；
- 源码里以**裸文件名**引用的字体（`font "Danganronpa.ttf"` 这种，没有 `fonts/` 前缀）。

实盘 125 个映射键（15 字体 × bold × italic）覆盖全部取字形路径，包括 `renpy.input` 用的那个样式。

## 9. 交付形态（打包轨道）

```
game\
  fonts\NotoSansSC-VF.ttf
  zz_zh_init.rpy          # config.language + font_replacement_map + Character 显示名 + Text 钩子
  zz_zh_dlg_<scenario>.rpy  # translate <lang> <id>: 按场景分批
  zz_zh_strings.rpy       # 单个 translate <lang> strings: 块（菜单 + _() + 系统串，全表去重）
```

- 卸载 = 删这些 `.rpy` 与同名 `.rpyc` 与 `fonts/` 里那款字体；**不碰任何 `.rpa`**。
- 装完第一次启动引擎会自己编译 `.rpyc`（实盘 8 个文件 → 2.4 MB `.rpyc`），属正常。

### 9.1 最终交付：建好的目录 + 原版 zip（别让用户跑脚本）

打包轨道上 `images.rpa` 动辄 8–9 GB，用户要的是「点开即玩」，不是「把 10 个 rpy 拖进 game\」：

交付目录不预设：完成后统一询问用户成品放哪。示例：

```
<原版父目录>\
  Game-1.0-pc\              原版，只读，不删不改
  Game-1.0-pc-original.zip  原版备份（tar -a -c -f，2–3 min），放原版目录旁

<交付目录>\                  ← 交付目录（示例：先问用户）
  Game-1.0-pc-zhCN\         新建：robocopy 全量拷贝 + 补丁装好 ← 用户双击这里
```

- **`images.rpa` 必须真拷贝**：符号链接省空间，但用户删原版后新目录立刻废掉（`(Get-Item $f).LinkType` 应为空）。
- 装完先在**新目录**里跑 `lint`（要在该目录跑，`--savedir` 指向临时目录），再**起 `.exe`**验证双击可玩，
  窗口标题应是游戏名而不是中文——标题走字符串表查表，`_("Game Title")` 会被机翻（实盘译成「偶尔」）。
  修法：把标题放进装配器的 `FIXED_STRINGS`，从 `translate <lang> strings` 里排除，并在 init 里
  `translator.strings[lang].translations.update({title: title})` + `config.name = title`（init 优先级要晚于
  strings 对齐回调所在层，否则被回调覆盖回去）。
- 原版目录保留；删不删由用户决定。

## 10. 实盘验收数字（可当标尺）

```
lint rc=0
patch_nodes=11,745   covered=11,745   uncovered_all=388   uncovered_nonempty=0
strings_chinese=915  ui_hook=True     font_map_entries=125
config_language='chinese'            preferences.language='chinese'
sample_dialogue_translated=True  sample_string_translated=True  sample_ui_hook_translated=True
```

`uncovered_all=388` 全是 342 条空台词 + 46 条 `...`（无字），所以 `uncovered_nonempty=0` 才是"有文字的都译了"的判据。
