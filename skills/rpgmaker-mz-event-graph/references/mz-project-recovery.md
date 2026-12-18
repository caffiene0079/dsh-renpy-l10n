# RPG Maker MZ 发行包 → 标准工程

面向 **RPG Maker MZ 1.8.x** 部署包（实测 1.8.0）。先读本作引擎源，不要先套 MV 规则。

## 1. 侦察

1. `js/rmmz_core.js`：

   ```text
   Utils.RPGMAKER_NAME    → "MZ"
   Utils.RPGMAKER_VERSION → 实际版本，例如 "1.8.0"
   ```

2. `data/System.json`：
   - `hasEncryptedImages` / `hasEncryptedAudio`
   - `encryptionKey`
3. 目录形态：
   - MZ 发行包可能把项目内容放在**根目录**（`data/`、`img/`、`js/`、`index.html`、`package.json` 等）而不是 `www/`；必须先看实际目录，不能预设 MV 的 `www/`；
   - 根目录/外层可能同时有 `Game.exe`、DLL、`.pak`、`locales/`、`swiftshader/` 等 NW.js 运行时；
   - 若存在 `Game.rmmzproject`，说明已经是工程；部署包通常没有。
4. `js/plugins.js` 与实际插件：记录会覆写解释器、事件页条件、菜单/选项或消息系统的插件。
5. 资源：统计真实加密后缀、明文资源、资源类型和潜在同名冲突。

## 2. 工程目录与标记

1. 新建独立工程目录（如 `mz_project/`），源目录只读。
2. **复制项目内容**；不要复制 NW.js 运行时。哪些是运行时、哪些是项目内容，以实际布局为准。常见运行时：
   - `Game.exe`、`*.dll`、`*.pak`、`*.dat`、`*.bin`（根目录）
   - `locales/`、`swiftshader/`
3. 项目内容常见目录：

   ```text
   audio/ css/ data/ effects/ fonts/ icon/ img/ js/ movies/
   ```

   `effects/` 是 MZ 相对 MV 新增的目录；`index.html`、`package.json` 等按实际项目保留。不要漏掉项目自带的自定义顶层文件/目录。
4. 补工程标记：

   ```text
   Game.rmmzproject
   ```

   在本作 1.8.0 中其内容为版本行 `RPGMZ 1.8.0`（无换行，11 字节）。版本必须从引擎版本读取并核对；不要照抄 MV 的 `RPGMZ`/`RPGMV` 混用写法。没有编辑器验证时，在报告里明确标记“标记格式未在编辑器中打开验证”。

5. `data/System.json`：
   - 将 `hasEncryptedImages`、`hasEncryptedAudio` 设为 `false`；
   - 其余字段（包括 `encryptionKey`）保留；
   - 其他 `data/*.json` 与源保持逐字节一致。

## 3. 资源解密

MZ 1.8.0 的典型寻址方式（以游戏自带 `rmmz_core.js` 为准）：

- 图片加载 `xml.open("GET", this._url + "_")`；
- 音频的 `_realUrl()` 在 `hasEncryptedAudio` 为真时追加 `_`；
- 因而部署包中的加密文件通常为：

  | 逻辑资源 | 部署后缀 |
  |---|---|
  | `.png` | `.png_` |
  | `.ogg` | `.ogg_` |
  | `.m4a` | `.m4a_` |

解密步骤（先从本作 `Utils.decryptArrayBuffer` 读取常量）：

1. 读 16 字节头并校验；
2. 去掉这 16 字节；
3. 只对其后正文的前 16 字节与 `encryptionKey` 的 16 字节逐字节 XOR；其余内容原样复制；
4. 输出文件大小应等于源大小 − 16；
5. 去除末尾 `_`，保留真实逻辑扩展名。

1.8.0 中 `Utils.decryptArrayBuffer` 的头部检查字符串为：

```text
52 50 47 4d 56 00 00 00 00 03 01 00 00 00 00 00
```

必须从引擎源码确认，不要跨版本硬编码。

其他注意点：

- 部署包可能同时有明文 `.png`（例如效果纹理、图标）和加密 `.png_`；应按文件实际后缀和实际使用路径处理，不要假定全部图片/音频都加密。
- 解密/转换前检查逻辑目标名是否碰撞（同一目录同时存在 `.png` 和 `.png_`）。
- 按真实魔数验证，不仅看扩展名：PNG、`OggS`、MP4/M4A 的 `ftyp`。若扩展名是 `.png` 但实际内容是 WebP，按项目需要转 PNG 并记录（参见 MV skill 的 WebP 案例）。
- 数据 JSON 是明文；不要解密它们。

## 4. 验收清单

在报告“标准工程已生成”前，独立检查：

1. 所有项目内容目录/文件存在，且没有混入 NW.js 运行时；
2. 根目录文件数与源内容分类一致；输出文件数 = 内容文件数 + `Game.rmmzproject`；
3. 输出中没有残留 `.png_`/`.ogg_`/`.m4a_` 加密后缀；
4. 所有输出图片/音频魔数有效；记录 WebP 转换数（若有）；
5. 所有 JSON 可解析；
6. 除 `System.json` 的两个加密标志外，`data/` 与源一致（逐字节或语义对账）；
7. `Game.rmmzproject` 的版本内容与引擎版本一致；
8. 源目录未改动（文件计数、总字节、元数据哈希）；
9. 报告区分“结构校验通过”与“未在官方编辑器中打开/未 Playtest”。

## 5. 工程 ≠ 已验证可运行

- 本机没有 MZ 编辑器时，不能写“编辑器打开成功”或“Playtest 验证通过”。可以只做结构、目录、资源、JSON、事件图和独立校验。
- 资源解密和目录恢复只解决工程形态；事件图语义还必须另按 `rmmz_objects.js`/插件分析。
- DSH 工作区可能有 Low Mandatory Level；NW.js 窗口测试请使用工作区外的普通完整性副本。做法见 MV skill 的 [NW.js 案例](../../rpgmaker-mv-event-graph/case/nwjs-workspace-integrity.md)。
