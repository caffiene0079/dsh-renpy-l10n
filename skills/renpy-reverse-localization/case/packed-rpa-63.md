# 案例：打包发行版里有明文源码

`scripts.rpa` 140 项：63 个游戏 `.rpy` 明文源码（3,468 KB）+ 63 个 `.rpyc` + 一个 7 文件的西班牙语 `tl/` 包。

**教训**：先 `rpa_tool.py list` 看一眼——有源码就不用 unrpyc。
