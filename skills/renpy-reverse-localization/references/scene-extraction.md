# 场景提取：从引擎 AST 拿，不要从文本猜

要回答的问题只有一个：**某段剧情从哪一行到哪一行**。答错一步，后面全是脏数据。

## 从文本反推的三个后果（都是实测）

早期做法：把 label 里的台词串拿出来，去全书英文里做字符串匹配，取 `min..max`。三个坑同时踩：

| 坑 | 后果 |
|---|---|
| 不认 `renpy.end_replay()` | `example_scene` 从 9 行被撑到 **64 行**，多出的 55 行是丧尸袭击与次日早餐 |
| 只认行首 `label` | 6 个缩进在 `if` 块里的嵌套 label 完全找不到 |
| 取 `min..max` | 全书夹带 **1273 行**属于别的场景的台词 |

根因：**文本不是结构**。同一句台词可能在多个分支里重复出现，匹配到哪一处纯看运气。

## 正确做法：让引擎把 AST 吐出来

Ren'Py 支持 `renpy.arguments.register_command()`。注册一个命令，遍历 `renpy.game.script`，把两样东西写进 JSON：

| 数据 | 来源 | 用途 |
|---|---|---|
| label 列表 | `script.namemap` 里所有 `ast.Label` | 每个 label 的 `file / start / block_end / end_replay` |
| 语句表 | `script.translator.default_translates` | `id → file / line / who / what`，**这就是 id 与行号的权威映射** |

```powershell
python scripts/ast_dump.py --game "<游戏目录>" --out ast_dump.json
# label 557｜语句 48747
```

脚本会自动：写入临时 `game/zz_ast_dump.rpy` → 用游戏自带的 console python 跑自定义命令 → 复制出 JSON → 删掉 `.rpy` 和 `.rpyc`。

**注意两个 Ren'Py 实现细节**：

1. `default_translates` 里的节点在已翻译的游戏上可能是 `ast.Translate` 包装，`what` 为空。要往下钻一层取子节点的 `what`（脚本里已处理，不处理就是 48747 条全空）。
2. label 可以**嵌在任何缩进位置**（`if` 块里也算），扫 `^label` 会漏。AST 里没有这个问题。

## 切场景

```powershell
# 全游戏：每个 label 的字幕区间
python scripts/build_scenes.py --dump ast_dump.json --out scenes_all.tsv

# gallery 回放段：在 renpy.end_replay() 处截断
python scripts/build_scenes.py --dump ast_dump.json --out gallery.tsv --replay

# 导出单个场景（交给翻译流水线）
python scripts/build_scenes.py --dump ast_dump.json --export example_scene --out scene.md --replay
```

区间定义（纯行号比较，不碰文本）：

```
start = label 起始行
end   = min( 同文件下一个 label 的 start - 1, block_end )        # 全游戏模式
        min( 上面那个, end_replay )                              # --replay 模式
语句  = defaults 里 file 相同、start <= line <= end 的条目
```

## 实测数字（某 Ren'Py 项目 1.00.1）

| 项 | 数量 |
|---|---|
| label | 557（其中 110 个带 `end_replay`） |
| 引擎语句 | 48,747 |
| 全游戏模式覆盖 | 39,021（80.0%），503 个场景 |
| `--replay` 模式覆盖 | 36,961（75.8%） |
| `example_scene` | **9 行**（start 2044 → end_replay 2069） |
| 空场景 | 107 个 |

**空场景是正常的**：纯 `jump`/`call` 的 label、只含 menu 的 label、语句全部归到子 label 的父 label。不要试图用文本匹配把它们"补出来"——那正是产生脏数据的入口。

## 导出格式

```
[example_scene_695e35c3] ｜EN: I wonder if that shirt is even worth saving. ...
[example_scene_60e7410d] c｜EN: Unh… oh…
```

`[id]` 是引擎原生的 translate id（`<label>_<md5前8位>`），与 `translate <lang> <id>:` 块一一对应，翻译回填时不需要任何转换。

## 不要用 renpy-capture

试过 [renpy-capture](https://pypi.org/project/renpy-capture/)：它要下载对应版本的官方 SDK、真跑游戏并遍历所有分支。两个硬限制：

- 首次要下载 150–165 MB SDK，且默认写到 `%LOCALAPPDATA%\renpy-capture`，受限环境直接 `PermissionError`
- 官方说明里写明「修改过引擎的游戏可能无法启动」——打过补丁的发行版正好属于这类

它的价值在**截图与分支遍历**，不在取行号。取行号 AST 两秒就能做完。

## 与后续步骤的衔接

- 导出的 `[id]` 直接进 `story-translation-pipeline`，回填时按 id 匹配
- 需要旧译文或上下文时，再用 `build_chapters.py`（带 `prev/next/old_zh`）
- 场景区间一旦算错，后面所有验收都是假的——**先核对几个已知长度的场景再往下走**
