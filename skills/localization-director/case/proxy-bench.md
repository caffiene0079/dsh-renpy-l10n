# 案例：代理 vs 直连（同一场 17 行）

| | 直连 | 走代理 |
|---|---|---|
| prompt tokens | 896 | 6,510 |
| 单场耗时 | 1.0–1.7 s | 74.8 s |
| 4 路并发（212 行） | 约 5 s | 200 s |
| 输出格式 | 稳定 | 常被工具调用打断 |

代理日志可见它自己执行工具：`execute_tool: name=web_search, timeout=300`。

**结论**：直连 llama-server；代理会塞工具 schema、开思考、甚至发起 web_search。
