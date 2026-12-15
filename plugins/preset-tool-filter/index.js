/**
 * preset-tool-filter — mask inherited (Host-level) tools for the agents of
 * selected Agent Presets.
 *
 * Why: every agent request carries the schema of every tool the model can see,
 * and Host-level plugins (llama-service, task-delegate, ...) register their
 * tools globally, so a delegated child that never uses them still pays their
 * schema on every request. A preset only decides which preset-scoped plugins
 * mount; it cannot drop a global tool. DSH's public seam for that is
 * `ctx.tools.restrict()`, which masks inherited tools per agent scope.
 *
 * Rule styles:
 *   allow: [...]   whitelist — keep only these inherited tool names and hide
 *                  every other inherited (Host-level) tool, including ones
 *                  registered later. A name that is currently not offered is
 *                  simply ignored, so a whitelist may name a preset's own
 *                  scoped tools too: those are never subject to the mask.
 *   deny/prefixes  blacklist — remove exactly these inherited tool names.
 *
 * The mask is applied in `agent/created`: DSH runs those listeners serially
 * before releasing queued work, so the first request already sees the filtered
 * set. Each deny name is applied on its own so an uninstalled tool never
 * breaks agent creation; the whitelist is one `allow` restriction.
 *
 * @module @local/preset-tool-filter
 */

/** Cordis plugin name used by loader diagnostics. */
export const name = 'presetToolFilter'

/** The tool registry owns the visibility mask this plugin applies. */
export const inject = ['tools']

/** Non-empty string members of an optional list. */
function stringSet(value) {
  return new Set(Array.isArray(value) ? value.filter((entry) => typeof entry === 'string' && entry !== '') : [])
}

/**
 * Compile the configured preset rules, dropping empty ones.
 * @param config - bundle config.
 * @returns preset id → { allow?: Set, deny: Set, prefixes: string[] }.
 */
function compileRules(config) {
  const rules = new Map()
  const presets = config !== null && typeof config === 'object' ? config.presets : undefined
  if (presets === null || typeof presets !== 'object') return rules
  for (const [preset, rule] of Object.entries(presets)) {
    if (typeof preset !== 'string' || preset === '' || rule === null || typeof rule !== 'object') continue
    const allow = Array.isArray(rule.allow) ? stringSet(rule.allow) : undefined
    const deny = stringSet(rule.deny)
    const prefixes = Array.isArray(rule.prefixes)
      ? rule.prefixes.filter((entry) => typeof entry === 'string' && entry !== '')
      : []
    if (allow === undefined && deny.size === 0 && prefixes.length === 0) continue
    rules.set(preset, { allow, deny, prefixes })
  }
  return rules
}

/** The tools service's global tool names across DSH API versions (`getAll` in 0.3, `schemas` before). */
function globalToolNames(tools) {
  if (typeof tools.getAll === 'function') return tools.getAll().map((tool) => tool.name)
  if (typeof tools.schemas === 'function') return tools.schemas().map((schema) => schema.name)
  return []
}

/**
 * Preset-scoped form: the row lives in an Agent preset's `plugins`, so its
 * context is that preset's generation scope. A restriction applied here is
 * inherited by every agent bound to the preset generation through the scope
 * parent chain — no agent listener and no preset-id match needed.
 * In this form `deny` is the reliable choice: it accepts names not offered yet
 * (provider tools are added per Agent after mount) and names only what to hide,
 * leaving this preset's own scoped tools visible.
 * @param ctx - preset-scoped context with the `tools` service.
 * @param config - `allow` and/or `deny` inherited tool names.
 */
function applyScoped(ctx, config) {
  const allow = Array.isArray(config.allow) ? stringSet(config.allow) : undefined
  const deny = stringSet(config.deny)
  if (allow === undefined && deny.size === 0) return
  if (allow === undefined) {
    // `deny` accepts names nothing offers yet. Pass the configured names
    // through unfiltered: provider tools (llama_*, task-delegate, ...) are
    // added to Agents after this preset mounts, so intersecting with the
    // mount-time visible set would drop them and let them reach subagents.
    ctx.tools.restrict({ deny: [...deny] })
    ctx.logger?.info?.(`preset-tool-filter: preset scope denies [${[...deny].join(', ')}]`)
    return
  }
  // `allow` names must be inherited by this scope. Intersect with the
  // currently inherited set so an absent optional tool never fails the mount.
  const global = globalToolNames(ctx.tools)
  const kept = global.filter((tool) => allow.has(tool) && !deny.has(tool))
  ctx.tools.restrict({ allow: kept })
  ctx.logger?.info?.(`preset-tool-filter: preset scope keeps inherited [${kept.join(', ') || 'none'}]`)
}

/**
 * Install the per-preset tool mask.
 * @param ctx - plugin context with the `tools` service.
 * @param config - `presets`: the per-preset allow/deny rules; top-level
 * `allow`/`deny` when mounted inside an Agent preset.
 */
export function apply(ctx, config = {}) {
  if (config !== null && typeof config === 'object'
    && (Array.isArray(config.allow) || Array.isArray(config.deny))) {
    applyScoped(ctx, config)
    return
  }
  const rules = compileRules(config)
  if (rules.size === 0) {
    ctx.logger?.info?.('preset-tool-filter: no rules configured; nothing to mask')
    return
  }

  ctx.on('agent/created', ({ agent }) => {
    // Never let a mask failure break agent creation: log and leave the tools.
    try {
      const preset = agent?.session?.header?.agentPreset ?? agent?.session?.meta?.agentPreset
      const rule = typeof preset === 'string' ? rules.get(preset) : undefined
      if (rule === undefined) return

      // The global view lists every globally registered tool, which is exactly
      // what `restrict()` can mask (a preset's own tools stay visible).
      const global = globalToolNames(ctx.tools)
      const blocked = (tool) => rule.deny.has(tool) || rule.prefixes.some((prefix) => tool.startsWith(prefix))

      if (rule.allow !== undefined) {
        // Whitelist: only inherited tools named in the rule survive. Names the
        // deployment does not offer (e.g. the preset's own scoped tools) are
        // dropped before the allow set, because restrict() only accepts
        // inherited names and scoped tools are not subject to it anyway.
        const kept = global.filter((tool) => rule.allow.has(tool) && !blocked(tool))
        try {
          agent.ctx.tools.restrict({ allow: kept })
          ctx.logger?.info?.(`preset-tool-filter: preset ${preset} keeps inherited [${kept.join(', ') || 'none'}]`)
        } catch (error) {
          ctx.logger?.warn?.(`preset-tool-filter: whitelist for preset ${preset} failed: ${error?.message ?? error}`)
        }
        return
      }

      const deny = global.filter(blocked)
      if (deny.length === 0) return
      const masked = []
      for (const tool of deny) {
        try {
          agent.ctx.tools.restrict({ deny: [tool] })
          masked.push(tool)
        } catch (error) {
          ctx.logger?.warn?.(`preset-tool-filter: could not mask ${tool} for preset ${preset}: ${error?.message ?? error}`)
        }
      }
      if (masked.length > 0) {
        ctx.logger?.info?.(`preset-tool-filter: preset ${preset} hides ${masked.join(', ')}`)
      }
    } catch (error) {
      ctx.logger?.warn?.(`preset-tool-filter: mask failed: ${error?.message ?? error}`)
    }
  })
}
