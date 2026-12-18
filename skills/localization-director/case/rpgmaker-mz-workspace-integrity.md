# 案例：NW.js / RPG Maker MZ 工作区副本只有进程、不出窗口

这不是 Ren'Py 专有问题，而是 Windows 下 NW.js 游戏在 DSH 工作区里启动时碰到的一个环境案例。

## 现象

- 双击或 `Start-Process` 运行工作区里的 `Game.exe`，进程列表会出现多个 NW.js 进程，但没有游戏窗口。
- 打开 `--remote-debugging-port` 后，`/json/list` 只有 `CryptoTokenExtension` 后台页，没有 `rmmz-game` 游戏页面；详细日志没有加载 `index.html`。
- 同一个目录复制到工作区外后可以正常出窗。

## 关键排查

1. 先查文件完整性标签：

   ```powershell
   icacls <游戏目录>\Game.exe
   ```

   工作区副本会多出：

   ```text
   Mandatory Label\Low Mandatory Level:(I)(NW)
   ```

   普通路径（F:、`%TEMP%`）的副本没有这条标签。

2. 同一份文件内容的对照：
   - 工作区副本 → 只起进程、无窗口；
   - 复制到 `%TEMP%` → 窗口正常，DevTools 出现 `rmmz-game` 页面；
   - 正常安装副本再复制回工作区 → 又失败。

   结论是目录完整性，不是游戏数据、回填内容或防火墙。

3. remote debugging 默认绑定 `127.0.0.1`，可用 `Get-NetTCPConnection -LocalPort <port> -State Listen` 核实；它不监听 `0.0.0.0`，本机连接不需要防火墙放行。

## 处理

- 启动/实机测试一律使用工作区外的正常完整性副本（`%TEMP%` 或游戏盘）；工作区只做编辑。
- 最终交付目录也应放到工作区外或让用户解压后再运行。
- 若只是验证数据，可以在工作区内提取/回填；验证窗口则必须复制出去。
- 避免用 `--remote-debugging-port` 做重复启动测试；调试端口只在需要时开一次，测完按 PID/路径关闭。不要把调试端口暴露到 `0.0.0.0`。

如果要在工作区内直接启动，也可以去掉低完整性标签（已在一个 `_bench` 测试副本验证）：

```powershell
icacls <游戏目录> /grant "<当前用户>:(OI)(CI)F"
icacls <游戏目录> /setintegritylevel "(OI)(CI)Medium"
```

当前 DSH shell 非管理员时，不先授权会得到 `Access is denied`；授权并改标签后，子文件继承 Medium，窗口正常出现。此操作会修改该目录的 DACL 和完整性标签，只对游戏副本做，不要对工作区根目录/原始 `src` 做。

## 操作纪律

- 触发过 Windows 防火墙拦截弹窗后，不要再反复启动同一带调试端口的程序；弹窗可能无法正常关闭。
- 清理进程只按 PID + 可执行文件路径，禁止按进程名批量杀（曾有 `Stop-Process -Name notepad` 误关用户编辑器的教训）。
- 启动测试使用隔离的 profile/save 目录，不动用户真实存档。

## 补充：旧 NW.js 与用户默认 profile 不兼容

即使把游戏复制到工作区外、完整性已是 Medium，旧版 NW.js 仍可能弹“您的个人资料来自更高版本的 NW.js”后退出：用户默认 `%LOCALAPPDATA%\nwjs\User Data` 被其它较新 NW.js 程序写过。不要删用户 profile；用 `Game.exe --user-data-dir="<包内专用目录>"` 给游戏一个隔离 profile。交付时随包提供启动 `.cmd`（含这个参数）并实测；CUA 对自定义 profile 的 `listApps()` id 可能是 `_crx_...<profile>.Default` 而不是 exe 路径，按 `listApps()` 的实际 id 找窗口。完整记录见 MV 案例 `rpgmaker-mv-event-graph/case/nwjs-workspace-integrity.md` 的“续”节。
