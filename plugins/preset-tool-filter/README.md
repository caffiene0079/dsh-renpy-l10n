# preset-tool-filter

按 **Agent Preset** 把 Host 级工具从 agent 的工具列表里掩掉，并用白名单默认隐藏 Host 级提示词；组合包启用后，在自己的插件详情页提供按需的提示词白名单自检。

## 详情页自检（需要启用组合包）

1. 在 **插件** 页启用 `@local/preset-tool-filter`。它原本只是 profile 的依赖链接，用来给预设解析模块；过滤本身不需要启用它。启用组合包后才会加载 Host 自检接口和详情页 UI。
2. 打开这个组合包的详情页，在顶部操作区（版本/停用/卸载按钮附近）点击 **运行自检**。
3. 每次点击都由 Host 实时读取当前 prompt registry，并按各个 preset 作用域做一次 Host/预设对比。它不创建 Agent、不写 Session、不写日志文件，也不是每个 Agent 自动记录一次。
4. 弹窗会列出每个 preset 的结果：
   - **Preset 已覆盖并自动保留**：Host 同名但预设自己定义了不同内容的标签（例如 `deployment:persona-prefix`）；
   - **按 allowPrompt 隐藏**：不在白名单里的 Host 标签；
   - **allowPrompt 中未出现在 Host 的标签**：拼写错误或 agent 作用域标签；
   - Host 标签总数，以及全部 Host 提示标签的明细。

即使已经有 Agent 创建过、本插件的空覆盖已经生效，自检也会先把这些由它自己注册的空覆盖排除，再比较 preset 自己拥有的提示，所以不会把自己的隐藏动作误报成“Preset 已覆盖”。

自检只覆盖 Host/global 与 preset 作用域。agent 作用域注册的标签（例如 `dsh-file-reference-local` 的 `context:file-reference`、子代理的 `subagent:delegation`）不在范围内，预设作用域的空覆盖也压不过它们。

需要在预设的 `preset-tool-filter` 行里同时配置 `presetId` 和 `allowPrompt`，Host 才知道要检查哪个 preset。`localmt-batch` 已经这样配置；没有 `presetId` 的旧行仍会正常过滤，只是不会出现在详情页自检里。

当前已知被 preset 覆盖的 Host 标签是 `deployment:persona-prefix`（`localmt-batch` 的 persona 配置）；`deployment:persona-suffix` 目前两侧都是空文本，所以通常不会出现在“已覆盖”列表里。两者都已列入 `allowPrompt`。

## 它解决的问题

预设只决定挂哪些**预设级**插件；`llama-service`、`dsh-plugin-task-delegate` 这类 Host 级插件注册的工具是全局的，任何 agent 都看得见——包括只读一个文件、写一个文件的批量子代理。这些 schema 每个子代理**每轮请求**都要重付一遍。

工具用 DSH 的公开口子 `ctx.tools.restrict({ allow, deny })`：只作用于继承来的工具，随作用域 dispose 解除，`getAll(scope)` 会按掩码投影——省的是真 token，不是只在执行时拒绝。提示词用 `ctx.systemPrompt.section()` / `ctx.systemPrompt.context()` 的同名作用域覆盖；最近的作用域优先。

## 预设内挂法（过滤本身）

在 Agent preset 的 `plugins` 里加一行，插件运行在预设的 generation scope：

```yaml
- id: tool-allowlist
  name: '@local/preset-tool-filter'
  config:
    presetId: localmt-batch     # 详情页自检用；过滤不依赖它
    allow:                      # 默认拒绝：没列出来的继承工具全部隐藏
      - apply_patch
      - edit
      - grep
      - pwsh
      - read
      - write
    allowPrompt:                # Host 级提示标签白名单：没列出的 Host 标签默认隐藏
      - "harness:identity"
      - "deployment:persona-prefix"
      - "deployment:persona-suffix"
      - "working-directory:current"
      - "sandbox:policy"
      - "approval:policy"
```

要点：

- **预设内 `allow` 在 `agent/created` 的 agent 作用域应用**：预设作用域直接 `restrict({ allow })` 会把本预设自己挂的 `read/write/edit/apply_patch/grep/pwsh` 也一起藏掉（2026-12-15 实测子代理 `tools=0`），因为这些工具对 agent 来说也是继承工具。preset 作用域的 `agent/created` 监听器只收到绑定本预设的 agent，所以不会影响其他预设。
- `allow` 里可以列本预设自己的 scoped 工具；插件会调用 `agent.ctx.tools.getAll(agent)`，把当前没提供的可选工具从 allow 里去掉并记 warn，避免 `restrict` 因可选项缺失而失败。实际 `allow` 为空时会把该 agent 的继承工具全部隐藏。
- **默认拒绝**：未列在 `allow` 里的继承工具（包括以后新增的 Host 工具）自动隐藏；给本预设新增工具时要补进 `allow`。
- `allowPrompt` 同样只作用在预设作用域：插件在本预设 generation 第一次创建 agent 时用 `ctx.systemPrompt.assemble({})` 枚举 Host/global 层的 section/context（无 scope，只有全局 provider），把不在白名单里的标签注册成同名空 section/context。
- **被预设覆盖的同名标签会被自动保留**：枚举时插件还会取一次 preset generation 作用域的有效提示，对每个 Host 标签比较是否存在更近作用域定义（文本/顺序不同）。比如 `deployment:persona-prefix` 由本预设的 persona 插件覆盖，就自动不隐藏它；想看最新比较结果就点详情页的 **运行自检**。需要强制隐藏时再用 `hidePrompt`（显式黑名单，优先于 `allowPrompt`）。
- 空 context 在渲染阶段被过滤，空 section 对新建 agent 不产生提交。旧会话如果系统提示里已经提交过同名段，下一次装配会收到框架的替换/退役通知。
- 用 `deny` 仍然可用（黑名单模式，在预设作用域直接 `restrict`，可以列出尚未注册的名字）。

```yaml
# 黑名单写法（可继续用）
- id: tool-allowlist
  name: '@local/preset-tool-filter'
  config:
    deny:
      - llama_list
      - subagent_task
```

`localmt-batch` 预设就是这么挂的（`presets/localmt/cordis.patch.yml`）；profile 的 `package.json` 用 `"@local/preset-tool-filter": "link:<本仓库目录>/plugins/preset-tool-filter"` 提供模块。

## Host 层（兼容旧规则）

代码仍支持 Host 层的 `presets` 规则（不再由本组合包的 patch 插入）：在 profile 的 Host 行上配置 `presets: { <id>: { allow, deny, prefixes } }` 后，插件会在 `agent/created` 里按 preset id 对 Host 工具做旧式掩码。当前组合包的 `cordis.patch.yml` 只有一行 `selfcheck: true`，用于详情页自检；预设内过滤与它无关，不需要启用组合包。

- Host 层的白名单模式：一次 `restrict({ allow })`，只与全局工具名求交。
- Host 层的黑名单模式：逐名 `restrict({ deny: [x] })`，某个工具没注册只记 warn，不会让 agent 创建失败。
- Host 层不支持 `hidePrompt`/`allowPrompt`，也不读 `presetId`。

## 装配

用 DSH 的插件管理器安装本 bundle（`plugins/preset-tool-filter`）；`localmt-batch` 预设按包名 `@local/preset-tool-filter` 解析它。预设内过滤不需要在 profile 里启用 Host 组合包；要用详情页的“运行自检”，在插件页启用 `@local/preset-tool-filter`。修改包文件后需要让 profile 重新组合（重启 Desktop，或在插件页对相关行做一次启用/重载）。

## 实测（本地汉化子代理，Host 层掩码时代）

| | 无掩码 | 掩 `unsloth_*` | 掩 `unsloth_*` + task-delegate |
|---|---|---|---|
| 工具数 | 14 | 10 | 6 |
| 工具 schema | 17,622 字符 | 12,703 字符 | 7,390 字符 |
| 固定开销 | ≈25.1K 字符 ≈7.9K token | ≈20.2K 字符 ≈6.3K token | ≈14.4K 字符 ≈4.6K token |

## 验证与回滚

- 验证自检：在插件页启用本组合包，打开本组合包详情页，点击顶部操作区的 **运行自检**。弹窗结果应包含 `localmt-batch`，并列出当前被 preset 覆盖（至少含 `deployment:persona-prefix`）以及按 `allowPrompt` 隐藏的 Host 标签；不需要先创建 Agent。
- 验证过滤：让 localmt 主会话跑一个新的 localmt-batch 子代理，检查它的工具列表，应只看到 6 个工具；system prompt 里不再有 `ui:deliverable-file-references`、`harness:source`、`app:web-surface` 等 Host 标签。
- 回滚：从 `allowPrompt` 里删掉某项即可恢复该 Host 提示；删掉 `allowPrompt` 则不做提示词过滤（`hidePrompt` 显式黑名单仍独立生效）；重启/重载后生效；已建的会话保持原样。
- 测试：`node test/smoke.mjs`（假 ctx，不需要 DSH 运行；现在有 18 项，含 Host 自检 HTTP 路由和已应用空覆盖后的自检测试）。
