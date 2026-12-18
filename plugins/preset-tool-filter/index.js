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
 *   allow: [...]   default-deny whitelist — keep only these tools and hide
 *                  every other inherited tool, including ones registered
 *                  later. In a preset-scoped row the mask is applied at the
 *                  agent scope, so the list may name the preset's own scoped
 *                  tools too (they are inherited from the agent's view).
 *   deny/prefixes  blacklist — remove exactly these inherited tool names.
 *   hidePrompt: [...] preset-scoped only — shadow the named Host-level system
 *                  prompt sections/contexts with empty text for agents of this
 *                  preset. The nearest scope wins, so the Host registration is
 *                  still visible to every other preset.
 *   allowPrompt: [...] preset-scoped only — default-deny whitelist for Host-level
 *                  system prompt tags. The plugin enumerates the global prompt
 *                  presentation once (at the first agent) and shadows every
 *                  Host tag not listed with an empty same-name section/context.
 *                  Host tags that already have a different effective definition
 *                  at the preset scope are left alone (the preset owns them).
 *
 * A row with `selfcheck: true` is the bundle's Host-side self-check endpoint.
 * It registers a read-only HTTP route for the plugin detail page; querying it
 * reads the currently registered preset configurations and recomputes the
 * Host-versus-preset prompt comparison on demand. It never creates an Agent
 * and writes nothing to disk. Preset rows that want to appear there set
 * `presetId` (the surrounding preset's id) beside `allowPrompt`.
 *
 * Allow restrictions run in `agent/created` at the agent scope: DSH runs those
 * listeners serially before releasing queued work, so the first request already
 * sees the filtered set. A preset-scope allow restriction cannot be used for
 * this because it would also hide the preset's own tools from its agents (they
 * are inherited from the agent's perspective). Each deny name is applied on
 * its own so an uninstalled tool never breaks agent creation.
 *
 * @module @local/preset-tool-filter
 */

/** Cordis plugin name used by loader diagnostics. */
export const name = 'presetToolFilter'

/** Registries this plugin inspects or masks. */
export const inject = ['tools', 'systemPrompt']

/** Exact Host route the Web client reads for the on-demand prompt self-check. */
const SELF_CHECK_PATH = '/api/preset-tool-filter.selfcheck'

/** Process-local handoff from preset-scoped filter rows to the Host self-check row. */
const ACTIVE_FILTERS = Symbol.for('dsh.local.preset-tool-filter.active-filters')

/** Non-empty string members of an optional list. */
function stringSet(value) {
  return new Set(Array.isArray(value) ? value.filter((entry) => typeof entry === 'string' && entry !== '') : [])
}

/** Process-local state shared by the preset filter rows and the Host self-check row. */
function activeFilterStore() {
  let store = globalThis[ACTIVE_FILTERS]
  if (store === undefined) {
    store = { sequence: 0, entries: new Map() }
    globalThis[ACTIVE_FILTERS] = store
  }
  return store
}

/**
 * Make one preset-scoped allowPrompt configuration visible to the Host
 * self-check route. The returned disposer is owned by the row's Cordis effect.
 * @param entry - { presetId, allowPrompt, hidePrompt, allowTools, applied } plain values.
 * @returns a disposer removing this entry.
 */
function registerActiveFilter(entry) {
  const store = activeFilterStore()
  const token = store.sequence
  store.sequence += 1
  entry.token = token
  store.entries.set(token, entry)
  return () => {
    store.entries.delete(token)
  }
}

/** Latest active allowPrompt configuration for each preset id. */
function activeFilterTargets() {
  const byPreset = new Map()
  for (const entry of activeFilterStore().entries.values()) {
    if (typeof entry.presetId === 'string' && entry.presetId !== '') byPreset.set(entry.presetId, entry)
  }
  return [...byPreset.values()]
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
 * Names of the tools one agent can currently see, or undefined when the
 * registry cannot enumerate them. Used to drop allow-list names whose tool is
 * not offered (for example a platform-disabled tool), so restrict() is never
 * handed an absent optional name.
 * @param agent - the created agent.
 * @returns visible tool names, or undefined when enumeration is unavailable.
 */
function agentToolNames(agent) {
  const tools = agent?.ctx?.tools
  if (tools === undefined) return undefined
  try {
    if (typeof tools.getAll === 'function') return new Set(tools.getAll(agent).map((tool) => tool.name))
    if (typeof tools.schemas === 'function') return new Set(tools.schemas(agent).map((tool) => tool.name))
  } catch {
    /* Fall back to applying the configured allow list directly. */
  }
  return undefined
}

/** Register empty same-name overrides that hide Host prompt contributions in this preset scope. */
function hideExtraPrompts(ctx, names) {
  for (const name of names) {
    ctx.systemPrompt.section({ name, order: 0, text: '' })
    ctx.systemPrompt.context({ name, order: 0, text: '', interpolate: false })
  }
  ctx.logger?.info?.(`preset-tool-filter: preset scope hides prompts [${[...names].join(', ')}]`)
}

/** Human-readable message for a thrown value. */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Whether the preset-scope section is still the Host definition. */
function sameSection(left, right) {
  return left.text === right.text
    && left.order === right.order
    && (left.interpolate ?? true) === (right.interpolate ?? true)
    && (left.complete === true) === (right.complete === true)
}

/** Whether the preset-scope context is still the Host definition. */
function sameContext(left, right) {
  return left.text === right.text && (left.interpolate ?? true) === (right.interpolate ?? true)
}

/** The preset a live Agent is composed under, in the same shape the Host records it. */
function presetIdOf(agent, presets) {
  const recorded = agent?.session?.header?.agentPreset ?? agent?.session?.meta?.agentPreset
  if (typeof recorded === 'string' && recorded !== '') return recorded
  let composed
  try {
    composed = presets?.composedPreset?.(agent?.ctx)
  } catch {
    composed = undefined
  }
  return typeof composed === 'string' && composed !== '' ? composed : undefined
}

/** Optional agent-preset registry service, used only to inspect the preset-scope prompt. */
function agentPresetsOf(ctx, agent) {
  try {
    const fromAgent = agent?.ctx?.get?.('agentPresets')
    if (fromAgent !== undefined) return fromAgent
  } catch {
    /* fall through */
  }
  try {
    return ctx.get?.('agentPresets')
  } catch {
    return undefined
  }
}

/**
 * Assemble the effective prompt at the preset generation scope (no Agent), so
 * Host sections the preset itself overrides can be told apart from Host-only
 * sections by comparing their effective definitions.
 * @param systemPrompt - the registry service to assemble with.
 * @param presets - optional agent-preset registry service.
 * @param presetId - current preset identity.
 * @returns the preset-scope presentation, or undefined when unavailable.
 */
async function presetScopePrompt(systemPrompt, presets, presetId) {
  if (presetId === undefined || presets === undefined || typeof presets.acquireScope !== 'function') return undefined
  const lease = await presets.acquireScope(presetId)
  try {
    if (lease?.key === undefined) return undefined
    return await systemPrompt.assemble({ scope: lease.key })
  } finally {
    try {
      await lease?.[Symbol.asyncDispose]?.()
    } catch {
      /* diagnostics only */
    }
  }
}

/**
 * Assemble the Host/global presentation and, when possible, the effective
 * presentation at one preset generation scope.
 * @param systemPrompt - the registry service to assemble with.
 * @param presets - optional agent-preset registry service.
 * @param presetId - preset whose scope should participate.
 * @returns the presentations and the collision-check outcome.
 */
async function readPromptSources(systemPrompt, presets, presetId) {
  const global = await systemPrompt.assemble({})
  let scoped
  let collisionCheck = 'unavailable'
  let error
  if (presetId !== undefined && presets !== undefined && typeof presets.acquireScope === 'function') {
    try {
      scoped = await presetScopePrompt(systemPrompt, presets, presetId)
      collisionCheck = scoped === undefined ? 'unavailable' : 'ok'
    } catch (caught) {
      collisionCheck = 'error'
      error = errorMessage(caught)
    }
  }
  return { global, scoped, collisionCheck, ...error === undefined ? {} : { error } }
}

/**
 * Decide which Host prompt tags an allow list hides. The Host tags owned by a
 * nearer preset scope (different effective definition) are left alone.
 * @param global - Host/global presentation.
 * @param scoped - preset-generation presentation, or undefined when unavailable.
 * @param allowPrompt - tag names to keep.
 * @param explicitHide - names already hidden by the blacklist config.
 * @returns decision report plus the exact empty overrides to register.
 */
function planPromptMask(global, scoped, allowPrompt, explicitHide) {
  const report = {
    hostSections: [],
    hostContexts: [],
    allowedSections: [],
    allowedContexts: [],
    hiddenSections: [],
    hiddenContexts: [],
    overriddenSections: [],
    overriddenContexts: [],
    allowNotHost: [],
  }
  const hides = { sections: [], contexts: [] }
  const scopedSections = scoped === undefined
    ? undefined
    : new Map(scoped.sections.map((section) => [section.name, section]))
  const scopedContexts = scoped === undefined
    ? undefined
    : new Map(scoped.contexts.map((context) => [context.name, context]))

  for (const section of global.sections) {
    const { name } = section
    report.hostSections.push(name)
    if (explicitHide.has(name)) continue
    const scopedSection = scopedSections?.get(name)
    const overridden = scopedSection !== undefined && !sameSection(scopedSection, section)
    if (overridden) report.overriddenSections.push(name)
    if (allowPrompt.has(name)) {
      if (!overridden) report.allowedSections.push(name)
      continue
    }
    if (overridden) continue
    report.hiddenSections.push(name)
    hides.sections.push({ name, order: section.order })
  }

  for (const context of global.contexts) {
    const { name } = context
    report.hostContexts.push(name)
    if (explicitHide.has(name)) continue
    const scopedContext = scopedContexts?.get(name)
    const overridden = scopedContext !== undefined && !sameContext(scopedContext, context)
    if (overridden) report.overriddenContexts.push(name)
    if (allowPrompt.has(name)) {
      if (!overridden) report.allowedContexts.push(name)
      continue
    }
    if (overridden) continue
    report.hiddenContexts.push(name)
    hides.contexts.push(name)
  }

  const hostSectionNames = new Set(report.hostSections)
  const hostContextNames = new Set(report.hostContexts)
  for (const name of allowPrompt) {
    if (!hostSectionNames.has(name) && !hostContextNames.has(name)) report.allowNotHost.push(name)
  }
  return { report, hides }
}

/**
 * Remove the empty overrides this filter itself registered in a preset scope.
 * After the first Agent has applied the allowPrompt mask, the preset-scope
 * presentation contains those empties; a self-check must not mistake them for
 * prompt definitions owned by the preset.
 * @param presentation - effective preset-scope presentation.
 * @param applied - exact hides recorded by the prompt mask, when available.
 * @returns a view without this filter's own empty overrides.
 */
function withoutAppliedPromptHides(presentation, applied) {
  if (presentation === undefined || applied === undefined) return presentation
  const hiddenSections = Array.isArray(applied.sections) ? applied.sections : []
  const hiddenContexts = new Set(Array.isArray(applied.contexts) ? applied.contexts : [])
  const sections = (presentation.sections ?? []).filter((section) => {
    if (section.text !== '' || section.interpolate !== undefined || section.complete === true) return true
    return !hiddenSections.some((hide) => hide.name === section.name && hide.order === section.order)
  })
  const contexts = (presentation.contexts ?? []).filter((context) => !(
    context.text === ''
    && context.interpolate === false
    && hiddenContexts.has(context.name)
  ))
  return { ...presentation, sections, contexts }
}

/**
 * Build the one-shot Host prompt allowlist for a preset-scoped instance.
 * @param ctx - preset-scoped context with the `systemPrompt` service.
 * @param allowPrompt - Host prompt tag names to keep.
 * @param explicitHide - names already hidden by the blacklist config.
 * @param selfCheckTarget - optional self-check entry that records the hides
 *   actually applied so a later self-check can tell them apart from preset-owned
 *   prompt definitions.
 * @returns an idempotent `sync(agent)` that enumerates and registers overrides once.
 */
function createPromptMask(ctx, allowPrompt, explicitHide, selfCheckTarget) {
  let settled = false
  let running

  async function run(agent) {
    try {
      const presets = agentPresetsOf(ctx, agent)
      const presetId = presetIdOf(agent, presets)
      const sources = await readPromptSources(ctx.systemPrompt, presets, presetId)
      const { hides } = planPromptMask(sources.global, sources.scoped, allowPrompt, explicitHide)
      const failures = []
      const applied = { sections: [], contexts: [] }
      try {
        for (const section of hides.sections) {
          try {
            ctx.systemPrompt.section({ name: section.name, order: section.order, text: '' })
            applied.sections.push({ name: section.name, order: section.order })
          } catch (error) {
            failures.push(errorMessage(error))
          }
        }
        for (const name of hides.contexts) {
          try {
            ctx.systemPrompt.context({ name, order: 0, text: '', interpolate: false })
            applied.contexts.push(name)
          } catch (error) {
            failures.push(errorMessage(error))
          }
        }
      } finally {
        if (selfCheckTarget !== undefined) selfCheckTarget.applied = applied
      }
      if (failures.length > 0) {
        ctx.logger?.warn?.(`preset-tool-filter: ${failures.length} prompt hide(s) failed: ${failures[0]}`)
      }
    } catch (error) {
      ctx.logger?.warn?.(`preset-tool-filter: prompt allowlist failed: ${errorMessage(error)}`)
    }
  }

  return {
    async sync(agent) {
      if (settled) return
      if (running !== undefined) return running
      running = run(agent).finally(() => {
        settled = true
        running = undefined
      })
      return running
    },
  }
}

/**
 * Preset-scoped form: the row lives in an Agent preset's `plugins`, so its
 * context is that preset's generation scope. A restriction applied here is
 * inherited by every agent bound to the preset generation through the scope
 * parent chain.
 *
 * `allow` is applied per agent in `agent/created` (its listener is scoped to
 * this preset generation) so the preset's own tools can be named in the allow
 * list. `hidePrompt` registers empty same-name prompt contributions in this
 * preset scope, which shadow Host contributions for this preset's agents.
 * `allowPrompt` enumerates Host prompt tags once on the first agent and hides
 * every Host tag not in its allow list unless the preset already owns that tag.
 * Supplying `presetId` beside it publishes this row's config to the bundle's
 * detail-page self-check, which can recompute the same comparison on demand
 * without an Agent (and without writing anything to disk).
 * @param ctx - preset-scoped context with the `tools` and `systemPrompt` services.
 * @param config - `allow`, `deny`, `hidePrompt`, `allowPrompt` names, and optional `presetId`.
 */
function applyScoped(ctx, config) {
  const allow = Array.isArray(config.allow) ? stringSet(config.allow) : undefined
  const deny = stringSet(config.deny)
  const hidePrompt = stringSet(Array.isArray(config.hidePrompt) ? config.hidePrompt : [])
  const allowPrompt = Array.isArray(config.allowPrompt) ? stringSet(config.allowPrompt) : undefined
  const presetId = typeof config.presetId === 'string' && config.presetId !== '' ? config.presetId : undefined
  if (allow === undefined && deny.size === 0 && hidePrompt.size === 0 && allowPrompt === undefined) return
  if (hidePrompt.size > 0) hideExtraPrompts(ctx, hidePrompt)
  let selfCheckTarget
  if (allowPrompt !== undefined && presetId !== undefined) {
    selfCheckTarget = {
      presetId,
      allowPrompt: [...allowPrompt],
      hidePrompt: [...hidePrompt],
      allowTools: allow === undefined ? [] : [...allow],
      applied: { sections: [], contexts: [] },
    }
    ctx.effect(
      () => registerActiveFilter(selfCheckTarget),
      'preset-tool-filter: prompt self-check registration',
    )
  }
  if (allow === undefined && deny.size > 0) {
    // `deny` accepts names nothing offers yet. Pass the configured names
    // through unfiltered: provider tools (llama_*, task-delegate, ...) are
    // added to Agents after this preset mounts, so intersecting with the
    // mount-time visible set would drop them and let them reach subagents.
    ctx.tools.restrict({ deny: [...deny] })
    ctx.logger?.info?.(`preset-tool-filter: preset scope denies [${[...deny].join(', ')}]`)
  }
  if (allow !== undefined) {
    const allowed = [...allow].filter((name) => !deny.has(name))
    ctx.on('agent/created', ({ agent }) => {
      try {
        const visible = agentToolNames(agent)
        const keep = visible === undefined ? allowed : allowed.filter((name) => visible.has(name))
        if (visible !== undefined) {
          const missing = allowed.filter((name) => !visible.has(name))
          if (missing.length > 0) {
            ctx.logger?.warn?.(`preset-tool-filter: allow names unavailable for ${agent.id}: ${missing.join(', ')}`)
          }
        }
        agent.ctx.tools.restrict({ allow: keep })
      } catch (error) {
        ctx.logger?.warn?.(`preset-tool-filter: allow mask failed for ${agent.id}: ${error?.message ?? error}`)
      }
    })
    ctx.logger?.info?.(`preset-tool-filter: preset scope keeps only [${allowed.join(', ') || 'none'}] per agent`)
  }
  if (allowPrompt !== undefined) {
    const promptMask = createPromptMask(ctx, allowPrompt, hidePrompt, selfCheckTarget)
    // The listener is scoped to this preset generation. Its first run happens
    // before the Agent's first prompt assembly; later Agent creations reuse the
    // already-registered overrides.
    ctx.on('agent/created', async ({ agent }) => {
      await promptMask.sync(agent)
    })
  }
}

/** Build one JSON response for the Host fetch bridge. */
function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/**
 * Recompute the prompt allowlist report for every active preset row. This is
 * deliberately read-only: no Agent, Session, prompt registration, or log file.
 * @param ctx - Host context carrying `systemPrompt` and the optional preset registry.
 * @returns the JSON-ready self-check result.
 */
async function selfCheckResponse(ctx) {
  const generatedAt = new Date().toISOString()
  const targets = activeFilterTargets()
  if (targets.length === 0) return jsonResponse({ ok: true, generatedAt, targets: [] })

  let presets
  try {
    presets = ctx.get?.('agentPresets')
  } catch {
    presets = undefined
  }

  const results = []
  for (const entry of targets) {
    const result = {
      presetId: entry.presetId,
      allowPrompt: [...entry.allowPrompt],
      hidePrompt: [...entry.hidePrompt],
      allowTools: [...(entry.allowTools ?? [])],
      collisionCheck: 'unavailable',
      errors: [],
    }
    try {
      const sources = await readPromptSources(ctx.systemPrompt, presets, entry.presetId)
      result.collisionCheck = sources.collisionCheck
      if (sources.error !== undefined) result.errors.push(sources.error)
      if (presets === undefined) result.errors.push('agentPresets service unavailable')
      const scoped = withoutAppliedPromptHides(sources.scoped, entry.applied)
      const { report } = planPromptMask(
        sources.global,
        scoped,
        new Set(entry.allowPrompt),
        new Set(entry.hidePrompt),
      )
      Object.assign(result, report)
    } catch (error) {
      result.errors.push(errorMessage(error))
    }
    results.push(result)
  }
  return jsonResponse({ ok: true, generatedAt, targets: results })
}

/**
 * Load the Host half of the bundle: expose the read-only self-check route used
 * by the plugin detail page. No agent-time filtering happens in this mode.
 * @param ctx - Host context with optional `connection` and the `systemPrompt` service.
 */
function applySelfcheck(ctx) {
  ctx.inject(['connection'], (scope) => {
    const connection = scope.connection ?? scope.get?.('connection')
    if (connection === undefined || typeof connection.fetch?.register !== 'function') {
      ctx.logger?.warn?.('preset-tool-filter: connection.fetch unavailable; self-check route not registered')
      return
    }
    scope.effect(() => connection.fetch.register({
      path: SELF_CHECK_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => selfCheckResponse(ctx),
    }), 'preset-tool-filter: self-check route')
  })
}

/**
 * Install the per-preset tool mask and, in a preset-scoped row, the prompt allowlist.
 * @param ctx - plugin context with the `tools` and `systemPrompt` services.
 * @param config - `presets`: the per-preset allow/deny rules; top-level
 * `allow`/`deny`/`hidePrompt`/`allowPrompt` when mounted inside an Agent preset;
 * `selfcheck: true` for the Host row behind the detail-page self-check.
 */
export function apply(ctx, config = {}) {
  if (config !== null && typeof config === 'object' && config.selfcheck === true) {
    applySelfcheck(ctx)
    return
  }
  if (config !== null && typeof config === 'object'
    && (Array.isArray(config.allow) || Array.isArray(config.deny)
      || Array.isArray(config.hidePrompt) || Array.isArray(config.allowPrompt))) {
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
