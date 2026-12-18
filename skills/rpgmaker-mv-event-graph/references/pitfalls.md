# 易错点与报告前自查

按症状查；具体案例在处理里。

| 症状 / 风险 | 处理 | 深入 |
|---|---|---|
| 解密后图片“不是 PNG”/编辑器不显示 | 按真实魔数验证；`.rpgmvp` 里可能是 WebP/JPEG；MV 编辑器要的 PNG 需转码 | [case](../case/webp-inside-rpgmvp.md) |
| 嵌套条件页解析报 “missing End/Else”、出现意外 `411/412` | 可能是分支缩进被压平。先看游戏是否有插件重写解释器；解析时区分“意图结构”和“实际运行”并标记 | [case](../case/flattened-branch-indent.md) |
| 报“公共事件没有语义入口” | 目标可能只含演出指令。调用记录里区分“事件不存在”和“事件存在但无语义节点”，不要当断链 | [case](../case/presentation-only-common-events.md) |
| 标签/跳转很多，给文本挂的条件不可信 | 标签可能从多个分支跳入。记录 `incoming_jump_contexts`；`guards` 只能叫词法守卫，别声称是完整路径条件 | [case](../case/jump-heavy-guard-contexts.md) |
| 选项没有按预期出现/取消行为奇怪 | 取消 `params[1]` 是“禁用 / 选中某选项 / 取消分支”三态；同名字段不是布尔值 | `event-graph-semantics.md` 第 4 节 |
| 重复标签导致跳转目标飘 | 同名标签取第一个；标签只在当前指令列表内生效 | `event-graph-semantics.md` 第 5 节 |
| 公共事件自动执行不生效 | 检查 `trigger=1/2` 的 `switchId`；`trigger=0` 需要外部调用，`switchId` 被忽略 | `event-graph-semantics.md` 第 1.3 节 |
| 敌群事件页从不执行 | `meetsConditions` 要求至少一个条件有效；无条件的页不是“总是执行” | `event-graph-semantics.md` 第 1.4 节 |
| 低编号事件页永远不出现 | 地图页从高编号向低编号选择；高页无条件是恒真页，会遮住所有低页 | `event-graph-semantics.md` 第 1.2 节 |
| `117` 调用覆盖不到所有公共事件入口 | 道具/技能效果、脚本也能触发公共事件；`calls.jsonl` 只是 `117` 调用图 | `event-graph-semantics.md` 第 1.3 节 |
| 脚本/插件改了开关变量却不知道 | 把脚本/插件命令保留为不透明节点；不要把静默效果当“不存在” | `event-graph-semantics.md` 第 6 节 |
| 文本、选项条件表面上完整，实际跨跳转不成立 | 只把词法守卫作为一类证据；要精确必要条件需另做路径和变量数据流分析 | [case](../case/jump-heavy-guard-contexts.md) |
| 没有工程文件就急着跑游戏 | 部署包缺 `Game.rpgproject` 是常见形态；先还原标准工程，再用 MV 编辑器验证 | `mv-project-recovery.md` |
| 从工作区直接运行 Game.exe 没窗口 | 检查文件完整性标签；用工作区外副本测试；不要误判为解密/数据错误 | `../case/nwjs-workspace-integrity.md` |
| 没有 MV 编辑器但报告写“可正常打开” | 只能声明结构、资源、数据校验通过；编辑器打开/Playtest 要标未验证 | 报告要求 |

## 数据与规模

- 原 `src`/原压缩包只读；副本里做解密和导出。不要把一次性实验副本留在项目里。
- 大文件逐文件流式读写；最终 `text_lines`、`nodes` 等 JSONL 可能有数百 MB，用流式过滤，不要一次性读进对话上下文。
- 代码/格式没有实测前不要把“可能”“应该”升级为结论；特别是 MV 编辑器兼容性、未安装编辑器的情况。
- 用真实引擎的版本/常量/方法验证，不要直接套用另一款 MV/MZ 的常数或事件数据假设。
