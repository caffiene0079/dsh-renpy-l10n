# 案例：`example_scene` 这类回放场景的边界

边界是 `label 起始行` 到 `renpy.end_replay()`；不认这个边界会把整章剧情都算进来。
实测：**9 行 → 64 行**。细节见 `references/scene-extraction.md`。
