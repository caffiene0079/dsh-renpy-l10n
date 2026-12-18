# 案例：NW.js 部署包从 DSH 工作区启动只有进程、无窗口

## 现象

双击或 `Start-Process` 运行工作区里的 `Game.exe`：

- 进程列表出现多个 NW.js 进程，但没有窗口；
- 开远程调试端口后，`/json/list` 只有后台扩展页，没有游戏页面。

同一目录复制到工作区外（普通磁盘/临时目录）可正常出窗。

## 定位

1. 查文件完整性标签：

   ```powershell
   icacls <game>\Game.exe
   ```

   工作区副本会多出 `Mandatory Label\Low Mandatory Level`（常见标记 `(I)(NW)`）；工作区外副本没有。
2. 同一份内容的对照：工作区副本不出窗；复制到工作区外正常；正常安装副本再复制回工作区又失败。说明是路径/进程完整性标签，不是游戏数据、解密或翻译补丁。
3. 远程调试默认绑定 `127.0.0.1` 时，用 `Get-NetTCPConnection -LocalPort <port> -State Listen` 确认监听地址；不要把它误判为必须放行 0.0.0.0 防火墙。

## 处理

- 实机测试、起窗口验证一律用工作区外的普通完整性副本；工作区只做编辑/提取。
- 如果确实要在工作区内测窗口，可仅在**测试副本**上改标签：

  ```powershell
  icacls <game> /grant "<current-user>:(OI)(CI)F"
  icacls <game> /setintegritylevel "(OI)(CI)Medium"
  ```

  未授权时可能 `Access is denied`；同时也要有 DACL 授权。不要对原版、原 `src`、工作区根目录或其它工具目录执行。该操作会改 ACL 和完整性标签，必须先确认绝对路径、留回滚。
- **无管理员时的实测替代（只换 exe）：** 在同盘一个默认 Medium 的目录（如 `<工作区外的 Medium 目录>`，不能是 Low 工作区）复制原版的 `Game.exe`，确认副本标签不是 Low；把它 **Move** 到中文副本的 `Game.exe` 位置（先备份旧 exe）。同卷 Move 保留 Medium 标签；直接用 Copy 回 Low 目录会继承 Low。随后启动，若窗口出现再清理临时 stage 目录和备份。实测只换 `Game.exe` 就能解决，其他 Low 文件仍可读；不要修改原版 exe。
- 触发过 Windows 防火墙弹窗后不要反复启动同款带调试端口的程序；调试端口只在需要时短开。
- 清理测试进程只用 PID + 可执行文件路径，不要按进程名批量杀。

## 教训

- “游戏不出窗”先区分：资源/解密/插件问题，还是 NW.js 的工作区完整性环境问题；环境复制对照最省时间。
- 不要把从工作区启动失败当作回填/工程失败，也不要为了启动而改动原版目录。

## 续：即使复制到 Medium 目录，也要换掉默认 NW.js profile

2026-12-17 在另一个 MV 项目上踩到第二层环境问题：

- 工作区外 Medium 副本运行 `Game.exe` 时，仍可能弹窗“**发生个人资料错误：您的个人资料来自更高版本的 NW.js**”，点确定后退出。默认 `%LOCALAPPDATA%\nwjs\User Data` 是用户其它 NW.js 程序留下的、版本更高的资料目录，和本游戏旧 NW.js 不兼容。不要删除/改写用户的默认资料目录。
- 正确做法：给游戏一个包内全新目录，例如
  `Game.exe --user-data-dir="<游戏目录>\nw_zh_profile"`。
  建议随包提供 `启动中文版.cmd`（`chcp 65001` 后 `start "" "%~dp0Game.exe" --user-data-dir="%~dp0nw_zh_profile"`），README 让用户优先双击它。首次启动会生成该目录（属于运行痕迹，不要打包前误当垃圾清理用户数据；交付新包可不带旧 profile）。
- 用 CUA 时，自建 custom profile 启动后的 `cua.listApps()` id 可能是 `_crx_xxxxxxxx.mnlzhprofilefresh1.Default` 这类 Chrome-style id，而**不是** `Game.exe` 路径；`cua.getApp(<exe路径>).getWindows()` 可能返回空。先用 `cua.listApps()` 找到实际 id 再取窗口。
- 在低标签工作区用 CUA 启动的进程即使对内部临时 exe 使用 `--user-data-dir` 指向低标签目录，也可能出黑窗口/无响应；不要把黑截图当译文问题。把完整中文副本复制到工作区外 Medium 目录，以普通 shell（Medium token）启动再截图，才是可靠对照。最终“可直接运行的交付副本”也应放在普通目录；低标签工作区只留编辑/构建备份。
- 桌面冒烟至少走：标题画面 → 新游戏 → 语言选择 → 首段对话。若 UI 回填后标题菜单变中文而顶部 HUD 仍是英文，先在源码/JSON grep（可能已无该字符串），再检查 `data/MapHUD.json` 的变量表达式和图片字牌——PNG 里烘焙的字不在 JS 字符串范围（图片文字需 OCR/改图时另开阶段）。
- 相关经验：`rpgmaker-localization/references/ui-plugin-text.md`（UI 候选）、`backfill-contract.md`（多位置换行）、`rpgmaker-localization/case/mv-mirror-nl-terms-ui.md`。
