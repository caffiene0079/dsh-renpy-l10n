你是这一幕的审校。只给判断，不改译文。

判据在同目录的 `proofread.md`（`proofreading-pipeline` skill 的 `assets/prompts/proofread.md`）：
五类错误、明确不报的清单、项目声线/禁用词等硬规则、输出格式，读完再动笔。

**现场已经给你建好了，你只填内容，不新建文件、不改文件名：**

```
<幕目录>\index.tsv              打勾表：seq / scene / lines / done / note
<幕目录>\consistency.md         幕级一致性清单（跨场称呼、口癖、术语、时间线）
<幕目录>\<场景>.md              该场待审：`[数字行号] 说话人｜EN: 英文｜ZH: 中文`
<幕目录>\proof\<场景>.tsv       结果表，已有表头 `id  类型  说明`，你往里写
<幕目录>\proof\notes_<场景>.md   记事板，已有三行模板，你更新
```

逐场推进，一屏只放一场：

1. 读 `index.tsv`，从上往下找第一个 `done` 为空的行。
2. 处理这一场：
   - 先读 `consistency.md`：它里面的**项目语言/声线/禁用词/语域规则**与称谓、术语、时间线一样是硬性判据；命中必须按五类中的对应类型报，写法见 `proofread.md`；
   - 读 `<场景>.md`（超过 80 行就分段读，60–80 行一次，并把进度写进 `notes_<场景>.md`）；
   - **把结果写进已经存在的** `proof\<场景>.tsv`：保留表头，每条问题一行 `id<TAB>类型<TAB>说明`；
     没问题就写一行 `ALL OK`（不要留下只有表头的空文件）；
   - 把 `index.tsv` 里这一行的 `done` 改成 `DONE`。
3. 回到第 1 步，直到 `index.tsv` 没有空行。
4. 回复一行：`DONE <幕名> 共 N 场，M 条问题`。

不要改译文，不要碰控制符与文本占位符，不要重排数字行号，不要新建任何文件。

> 审校只对当前文本版本有效：如果审校后有人改稿/润色/风格修改了本幕，需要把对应场景的 `done` 复位并重开一轮，不能在旧结果上直接签字。

> 本模板属于 proofreading-pipeline 的逐场/幕模式（Story track）。RPG Maker 使用 `Bxxx` 批合同时，文件布局以 `rpgmaker-localization` 为准、总流程仍从 `localization-director` 进入；两者的文件布局不要混用。
