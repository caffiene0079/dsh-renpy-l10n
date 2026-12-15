# preset-tool-filter

按 **Agent Preset** 把 Host 级工具从 agent 的工具列表里掩掉。

## 它解决的问题

预设只决定挂哪些**预设级**插件；`llama-service`、`dsh-plugin-task-delegate` 这类 Host 级插件注册的工具是全局的，任何 agent 都看得见——包括只读一个文件、写一个文件的批量子代理。这些 schema 每个子代理**每轮请求**都要重付一遍。

DSH 的公开口子是 `ctx.tools.restrict({ allow, deny })`：只作用于继承来的工具，随作用域 dispose 解除，`getAll(scope)` 会按掩码投影——省的是真 token，不是只在执行时拒绝。

## 两种挂法

### 预设内（当前用法，推荐）

在 Agent preset 的 `plugins` 里加一行，插件运行在预设的 generation scope；绑这个预设的 agent 通过 scope 父链继承限制，不需要监听 `agent/created`、也不按 preset id 匹配：

预设内**用 `deny` 隐藏 Host 工具**，不要用 `allow` 去列本预设自己的 scoped 工具：

```yaml
- id: tool-allowlist
  name: '@local/preset-tool-filter'
  config:
    deny:
      - llama_list
      - subagent_task
      - enter_worktree
```

- 预设内 `ctx.tools.getAll()` 只看得到继承来的工具，看不到同一预设作用域自己挂的 `read/write/edit/apply_patch/glob/grep/pwsh`；`allow` 会跟空集取交集，`restrict({ allow: [] })` 把这些工具连同 Host 工具全部隐藏（实测子代理 `tools=0`）。
- `deny` 可以预先列出尚未注册的工具，所以插件会把配置里的 deny 名单原样下发给 `restrict`。`llama_*`、task-delegate 这类工具是在子代理创建后才注册的，不能拿“加载那一刻可见的工具”去过滤名单，否则会漏掉它们。
- 新增 Host 工具时，把它补进预设的 deny 列表。

`localmt-batch` 预设就是这么挂的（`presets/localmt/cordis.patch.yml`）。

### Host 层（兼容旧规则）

profile 的 `dsh.profile.bundles` 加 `@local/preset-tool-filter` 时，在 `agent/created` 里按 preset id 匹配规则并 `agent.ctx.tools.restrict()`。配置：

```yaml
presets:
  localmt-batch:            # preset id
    allow: [read, write, edit, apply_patch, glob, grep, pwsh]
    deny: ['subagent_task']
    prefixes: ['llama_']
```

- 白名单模式：一次 `restrict({ allow })`；白名单为空就等价于「不给任何 Host 工具」。
- 黑名单模式：逐名 `restrict({ deny: [x] })`、各自 try/catch，某个工具没注册只记一条 warn，不会让 agent 创建失败。
- 空配置不注册监听器。

工具列表同时兼容 DSH 0.3 的 `tools.getAll()` 和旧版 `tools.schemas()`。

## 装配

用 DSH 的插件管理器安装本目录（`plugins/preset-tool-filter`）；`localmt-batch` 预设按包名 `@local/preset-tool-filter` 解析它。若同时把本 bundle 挂在 profile 的 `dsh.profile.bundles`，Host 层规则也会生效，与预设内挂法效果相同。

## 实测（本地汉化子代理）

没挂掩码时，每个子代理每轮请求都要带上一批用不到的 Host 工具 schema；在早期的参考环境里，固定开销约 25.1K 字符（≈7.9K token），用 `localmt-batch` 的 deny 掩码隐藏这些工具后约 14.4K 字符（≈4.6K token）。数字会随 DSH 版本与工具数量变化，但方向上省的就是这部分。

## 验证与回滚

- 验证：在 `localmt-batch` 子代理里看工具列表，应只有 `read` / `write` / `edit` / `apply_patch` / `glob` / `grep` / `pwsh`。
- 回滚：删掉预设里那行 `tool-allowlist`（或修改 deny 列表），重启；已建的会话保持原样。
- 测试：`node test/smoke.mjs`（假 ctx，不需要 DSH 运行）。
