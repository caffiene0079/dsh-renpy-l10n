# 案例：附加润色子代理改掉了 9 行 id（脱敏）

- **现象**：附加润色子代理改 ZH 时「顺手修正」了行首 `[demo_scene_line_…]` 这类引擎 id → 9 行变成别的 id。
- **后果**：`translate chinese <id>` 写到别的 id 上，那 9 句退回英文或张冠李戴；lint 不报。
- **处置**：`check_ids.py --base <项目> --fix` 按行位置比对 `scenes/` 与译文，改回 id（中文保留）。
- **教训**：给模型的输入一律用**数字序号**（`scene_number.py number/restore`）；回填前必跑 `check_ids.py`。
