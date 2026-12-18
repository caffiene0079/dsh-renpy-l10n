# MV 部署包 → 标准工程

适用于 RPG Maker MV 1.6.x 的 NW.js 部署包。判断依据以实际文件为准；有 `Game.rpgproject` 时优先检查是否已经是工程，不要重复还原。

## 1. 先侦察

```text
<game>/
  Game.exe、*.dll、package.nw / *.pak、locales/、swiftshader/   ← NW.js 运行时
  package.json                                             ← "main": "www/index.html"
  www/
    data/ img/ audio/ js/ fonts/ movies/ ...
    index.html  package.json
```

- 读取 `www/js/rpg_core.js` 里的 `Utils.RPGMAKER_VERSION` 判断引擎版本。
- 读取 `www/data/System.json` 的 `hasEncryptedImages`、`hasEncryptedAudio`、`encryptionKey`。
- 检查根目录有无 `Game.rpgproject`；检查 `www` 内资源扩展名计数（`.rpgmvp/.rpgmvo/.rpgmvm` 以及明文 `.png/.ogg/.mp3/.webm`）。
- 查看 `js/plugins.js` 启用的插件和自定义脚本/插件命令。事件图之外的行为可能改写开关/变量或事件页。
- 统计事件规模：`Map*.json`、`CommonEvents.json`、`Troops.json` 中的事件页和指令码。

先做只读侦察，不要在 `src/` 内解密、改写或移动文件。

## 2. 标准工程布局

MV 编辑器工程的根目录直接包含 `data/`、`img/`、`audio/`、`js/` 等，**不是** `www/`。部署包把工程内容放在 `www/` 里，外层是 NW.js 包装。

还原后的根目录应形如：

```text
mv_project/
  Game.rpgproject
  data/ img/ audio/ js/ fonts/ movies/ icon/
  index.html package.json
  <www 里其它工程辅助文件>
```

操作原则：

- 把 `www/` 的**内容**复制到工程根目录；不要保留 `www/www` 或只复制 `data`。
- 不复制 `Game.exe`、NW.js DLL/包、`locales/`、`swiftshader/`、根级运行时 `package.json` 等。工程由编辑器提供运行时；这些文件只用于发布包启动。
- 根 `package.json` 使用 `www/package.json`（`main` 指向 `index.html`），不要用外层 NW.js 的 `package.json`。
- 新建 `Game.rpgproject`，内容通常是一行版本标记，例如 `RPGMV 1.6.0`；版本取引擎版本。是否兼容更高版本编辑器要实测。
- 资源解密后放入对应位置；`data/` 下 JSON 原样复制，只改 `System.json` 的加密标志。
- 保留插件、插件参数和开发者辅助文件（`tools/` 等）；它们是工程内容。不要因为“不是运行必需”就删掉。

## 3. 资源解密

MV 的加密实现和常量以游戏自己的 `rpg_core.js` 为准。典型 1.6.0 结构（实测）：

- 每个加密文件开头是 16 字节头；1.6.0 中可见头为：

  ```text
  5250474d560000000003010000000000
  ```

  其中 `5250474d56000000` 为 `RPGMV\0\0\0`，后面是 3 字节版本/标志和 5 字节保留位。其它版本先核对引擎实现。
- 头之后的正文，**只有前 16 字节**被 `System.json.encryptionKey` 的 16 个字节逐字节 XOR；其余内容保持明文。不要整文件 XOR。
- `System.json.encryptionKey` 是十六进制字符串，解码为 16 字节 key；key 存在不等于加密开启，仍要看两个 `hasEncrypted*` 标志。
- 扩展名映射（从引擎/资源规则确认）：

  | 工程扩展名 | 部署加密扩展名 |
  |---|---|
  | `.png` | `.rpgmvp` |
  | `.ogg` | `.rpgmvo` |
  | `.m4a` | `.rpgmvm` |

流式解密的最小逻辑：

```python
header = fin.read(16)
if header != expected_header: raise ValueError("not MV encrypted payload")
first = fin.read(16)
fout.write(bytes(b ^ key[i] for i, b in enumerate(first)))
copy_remaining(fin, fout)
```

- 解密文件大小应为原文大小减 16。
- 解密后按**真实内容**验证：PNG 头 `89 50 4e 47 0d 0a 1a 0a`、Ogg 头 `OggS`、PNG/JPEG/WebP 区别等。不要只改扩展名就宣布成功。
- 混合格式时（例如原始 `.rpgmvp` 里实际是 WebP）单独处理并记录，见 [WebP 案例](../case/webp-inside-rpgmvp.md)。
- 某些系统图片/资源可能本来就是明文 PNG（例如 `img/system/Window.png` 这类直接复制的文件）；逐个按原扩展名分别处理，不要假定“所有 `.png` 都不存在”。
- 用目标文件名写之前检查同名冲突：如果同目录同时有 `foo.png` 和 `foo.rpgmvp`，先决定优先级并记录。
- 解密到新目录，不要覆盖 `src/www`。保留插件自带的明文资源。

`System.json` 调整：

```json
{
  "hasEncryptedImages": false,
  "hasEncryptedAudio": false
}
```

加密标志关闭后，工程编辑器/Playtest 按明文资源读取；`encryptionKey` 保留通常无害，但要在重新部署前明确设置。

## 4. 验收清单

在把工程交给别人或声明“工程已生成”前，独立核对：

1. 源 `www` 文件数与工程文件数：差值只来自重命名和 `Game.rpgproject`。
2. 所有图片/音频输出是有效内容：逐文件魔数检查；WebP 转换后是真正 PNG。
3. 工程内没有残留 `.rpgmvp/.rpgmvo/.rpgmvm`。
4. 所有 `data/*.json` 可解析；除 `System.json` 的加密标志外，`data/` 文件与源一致。
5. `Game.rpgproject` 存在、内容为版本行；`System.json` 加密标志为 false。
6. 根目录没有 NW.js 运行时文件；没有 `www` 嵌套。
7. 工程副本的原 `src` 文件未被修改。
8. 如实记录：没有 MV 编辑器或没有实机打开过时，不能声称“编辑器/Playtest 验证通过”。

可用文件头检查和 JSON 解析做批处理验证；本方法不需要真的启动游戏。

## 5. 运行环境边界

- **编辑器缺失**：结构再完整，也不能替代在目标编辑器版本里打开一次。报告要写明未验证。
- **NW.js 低完整性环境**：在 DSH 工作区直接启动发布包的 `Game.exe` 可能只有进程没有窗口；测试请用工作区外的普通副本。环境判据、复制对照和 `icacls` 处理后验证见 [NW.js 工作区案例](../case/nwjs-workspace-integrity.md)。这是环境问题，不要误判为资源解密失败。修改 DACL/完整性标签只做在测试副本。
- **插件发布路径**：插件可能硬编码 `www/...`、用 `process.cwd()` 找 `audio/`，或假设运行时目录。这些在标准工程 Playtest 时可能需要小改；先记录，不要为了编辑器能打开而批量改游戏逻辑。
- **工程 ≠ 可发布包**：标准工程给编辑器使用；如果要运行，需要用编辑器/运行时重新打包，或保留原部署包。
- **第三方解密工具不是裁判**：只把工具当实现；最终以游戏自身 `Decrypter` 逻辑、文件魔数和 JSON/数据校验为准。
- **体积**：完整工程可能有数 GB 到十余 GB；使用逐文件流式 I/O。不要把大文件全读入内存，也不要在临时目录留下项目特解副本。

## 6. 相关案例

- [WebP 伪装在 `.rpgmvp` 内](../case/webp-inside-rpgmvp.md)
- [NW.js 工作区低完整性](../case/nwjs-workspace-integrity.md)
