# 案例：第四类文本面（`renpy.input` / `renpy.notify`）

前三类（say 块 / `_()` / screen 字面量）统计报「100% 覆盖」时，
玩家开局第一屏的 `renpy.input("What is your first name?")` 仍是英文。

**教训**：单独正则扫 `renpy.(input|notify)("…")`，并进 `Text.__init__` 钩子的对照表。
