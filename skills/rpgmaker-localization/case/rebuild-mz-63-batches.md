# 案例：63 批 RPG Maker MZ 项目（脱敏）

这是 `rpgmaker-localization` 的来源项目实测记录。为避免把项目特解写进通用流程，只在这里保留它真正可迁移的经验和当时用过的原型名。

## 规模与结果

- 31,651 行，9-Act / G1 场景归属，63 个审校/改稿批；旧译重建（本轮不是英文首译；英文首译按主 SKILL 第 2 阶段补初译）。
- 术语表 159 条；63/63 审校与改稿完成；compose 应用 481 行、接受 9 条 finding 点名的连带行、lead override 6 条、14 条保留在基线；最终相对基线 625 行、112 个数据 JSON、13 个脚本修复。
- 附加润色（可选）：86 个旧 uncertain 二判全部 yes；最终 v5 222 yes / 2,399 no；54 组顺序润色，merge 116 行，最终术语复扫回退 1 条。
- 回填后 `verify_v2_data` 0 errors；旧树 20,428 文件 / 7,144,124,130 字节未动。

## 这次真正踩到、可迁移的坑

- **旧译与源文行号错位**：有一行旧译完全像另一句；附加润色 agent 按源文修复后才是对的。遇到“旧译与源文完全不匹配”不要当风格问题扑灭，回源文查。通用规则是：逐行核对源文，不迷信现有译文。
- **控制变量回填校验**：`extracted/control_var_text.jsonl` 的 `rec["text"]` 是英文源；基准数据曾是旧中文时，拿它比会报 `control variable literal mismatch`。回填器必须分开“源文”与“基准译文”。
- **低完整性标签**：DSH 工作区新建目录为 Low Mandatory Level，复制出来的 `Game.exe` 也是 Low，NW.js 写用户目录 Crashpad 时报 Access denied、无窗口。替换成 Medium 标签的 `Game.exe` 后实际窗口出现；仅换 exe 即可，其他低标签文件仍能读。管理员可用 `icacls /setintegritylevel`；无管理员可使用同盘 Medium stage + Move 的方法。通用做法见 [nwjs-workspace-integrity.md](../../rpgmaker-mv-event-graph/case/nwjs-workspace-integrity.md)。
- **可选附加润色不是通用结构**：这个项目有对应菜单，所以当时单独检查；别的项目不一定有同类东西。通用规则只保留“按本游戏实际清单分类，所有对应内容按用户口径；场景 yes 不等于整场每行都改”。
- **单槽并发**：服务 `max-running=1` 时合并成一个 agent 顺序处理 54 组，比 54 个 worker 更稳；用 `out/index.tsv` 打 DONE，断点续跑。

## 当时的工程专属原型

这些原型只存在于该项目的工作区，**不在本 skill 的 scripts/ 里，不是可搬用的工具**；保留名字方便知道该找什么或重新实现：

`build_final_review.py`、`compose_final_zh_fixes.py`、`term_audit_v2.py`、`apply_extra_v5.py`、`build_extra_polish_work.py`、`merge_extra_polish.py`、`backfill_lib.py`、`apply_final_changes.py`、`verify_v2_data.py`。

它们依赖该项目的抽取 schema 和批号/文件数/术语白名单；迁移到新游戏时必须重写为参数化适配器，不能直接运行。

## 这个案例没有证明的事

- 没有完成整部游戏的人工通关；仅做启动冒烟与静态验收。
- 英文首译阶段的 Index-Translate 全流程与本次旧译重建不同，不能把本案例的旧译数字当作初译质量证明。
- “附加润色菜单”“9-Act/G1”“63 批”等是项目事实，不是通用前提。
