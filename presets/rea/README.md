# REA 逆向 Agent 预设（可选）

安装 `presets/rea/` 后会增加一个 Agent preset：**REA 逆向**（id `rea`，order 27）。它只在该预设内加载 REA 的 MCP client 和 REA 的 skills，并提供文件、shell、网页等基础工具；其它 preset 看不到 `mcp__rea__*` 工具。

它不是汉化流程的必需项，适合需要先对游戏做二进制/JS/Electron/.NET 逆向、取文本或查证据时使用。如果你只是做 Ren'Py / RPG Maker 汉化，可以跳过。

## 依赖与配置

该预设按固定的目录布局写路径，安装前请把 [`cordis.patch.yml`](cordis.patch.yml) 里的占位符替换成实际路径：

- `<REA_DIR>\node\node.exe`：运行 REA 的 Node 24+；
- `<REA_DIR>\app\node_modules\rea-agents\scripts\rea.mjs`：`rea-agents` 的脚本；
- `<REA_DIR>\app\node_modules\rea-agents\skills`：REA skill 目录；
- `<GHIDRA_DIR>`：Ghidra（原生分析用）；
- `<JDK25_HOME>`：JDK 25（Ghidra 使用）。

REA 使用 [morluto/rea](https://github.com/morluto/rea) 的 `rea-agents`；安装/升级方法见上游。使用不同目录结构时按你机器上的实际路径改即可。预设开启了 MCP 工具的 `toolLoading: on-demand`，不会把 REA 的全部工具 schema 常驻上下文。

## 安装

填好路径后，用 DSH 的插件管理器安装本目录（`presets/rea`），新开会话就能在 preset 列表中看到 **REA 逆向**。如果没有 Ghidra/JDK，也可以按 REA 的说明删掉对应的 `env` 配置后只使用它的非原生分析工具。
