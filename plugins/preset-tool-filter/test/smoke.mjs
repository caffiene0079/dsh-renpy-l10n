// Smoke test for preset-tool-filter with a fake DSH context.
import assert from 'node:assert/strict'

const hostUrl = new URL('../index.js', import.meta.url).href
const { apply } = await import(hostUrl)

function makeContext(globalToolNames, options = {}) {
  const listeners = new Map()
  const restrictions = []
  const scopedRestrictions = []
  const promptSections = options.promptSections ?? []
  const promptContexts = options.promptContexts ?? []
  const effects = []
  let assembleCalls = 0
  const promptAssemblies = options.promptAssemblies ?? {
    host: { sections: [], contexts: [] },
    preset: undefined,
  }
  const ctx = {
    logger: { info: () => {}, warn: () => {} },
    on: (name, handler) => {
      const handlers = listeners.get(name) ?? []
      handlers.push(handler)
      listeners.set(name, handlers)
      return () => {
        const current = listeners.get(name)
        if (current === undefined) return
        const next = current.filter((entry) => entry !== handler)
        if (next.length === 0) listeners.delete(name)
        else listeners.set(name, next)
      }
    },
    get: (name) => {
      if (name === 'agentPresets') return options.agentPresets
      if (name === 'connection') return options.connection
      return undefined
    },
    effect: (callback) => {
      const dispose = callback()
      if (typeof dispose === 'function') effects.push(dispose)
      else if (typeof dispose?.[Symbol.asyncDispose] === 'function') effects.push(() => dispose[Symbol.asyncDispose]())
      return dispose
    },
    inject: (names, callback) => {
      if (names.includes('connection') && options.connection === undefined) return
      callback(ctx)
    },
    systemPrompt: {
      section: (section) => { promptSections.push(section); return () => {} },
      context: (context) => { promptContexts.push(context); return () => {} },
      assemble: async (assembleContext = {}) => {
        assembleCalls += 1
        if (assembleContext.scope !== undefined) {
          const base = promptAssemblies.preset ?? { sections: [], contexts: [] }
          if (promptSections.length === 0 && promptContexts.length === 0) return base
          const sections = new Map(base.sections.map((section) => [section.name, section]))
          for (const section of promptSections) sections.set(section.name, section)
          const contexts = new Map(base.contexts.map((context) => [context.name, context]))
          for (const context of promptContexts) contexts.set(context.name, context)
          return { ...base, sections: [...sections.values()], contexts: [...contexts.values()] }
        }
        return promptAssemblies.host
      },
    },
    tools: {
      getAll: () => globalToolNames.map((name) => ({ name })),
      schemas: () => globalToolNames.map((name) => ({ name })),
      restrict: (filter) => { scopedRestrictions.push(filter) },
    },
  }
  const agentFor = (preset, options = {}) => ({
    id: options.id ?? `agent-${preset}`,
    session: { header: { agentPreset: preset } },
    ctx: {
      tools: {
        getAll: (_scope) => (options.visible ?? globalToolNames).map((name) => ({ name })),
        restrict: (filter) => {
          const names = [...(filter.allow ?? []), ...(filter.deny ?? [])]
          if (options.failOn?.some((name) => names.includes(name))) throw new Error('unknown global tool')
          restrictions.push(filter)
        },
      },
    },
  })
  return {
    ctx,
    listeners,
    restrictions,
    scopedRestrictions,
    agentFor,
    promptSections,
    promptContexts,
    effects,
    assembleCalls: () => assembleCalls,
  }
}

const disposeEnv = async (env) => {
  while (env.effects.length > 0) {
    const dispose = env.effects.pop()
    await dispose()
  }
}

const GLOBAL = [
  'unsloth_start', 'unsloth_stop', 'unsloth_status', 'unsloth_logs',
  'subagent_task', 'wait_task', 'task_workflow', 'stop_task',
  'web_search', 'read',
]
const created = async (env, agent) => {
  for (const handler of env.listeners.get('agent/created') ?? []) await handler({ agent })
}
const denied = (env) => env.restrictions.flatMap((filter) => filter.deny ?? []).sort()

/** Host prompt tags, plus a preset scope that owns two of the same-named sections. */
function makePromptFixture() {
  return {
    host: {
      sections: [
        { name: 'harness:identity', order: -1000, text: 'host identity' },
        { name: 'deployment:persona-prefix', order: 0, text: 'host persona' },
        { name: 'deployment:persona-suffix', order: 10200, text: 'host suffix' },
        { name: 'harness:source', order: 10000, text: 'host harness guidance' },
        { name: 'timeline:planning', order: 120, text: 'manager instructions' },
      ],
      contexts: [
        { name: 'working-directory:current', text: 'cwd' },
        { name: 'harness:source', text: 'checkout' },
        { name: 'app:web-surface', text: 'gui' },
      ],
    },
    preset: {
      sections: [
        { name: 'harness:identity', order: -1000, text: 'host identity' },
        { name: 'deployment:persona-prefix', order: 0, text: 'preset persona' },
        { name: 'deployment:persona-suffix', order: 10200, text: 'preset suffix' },
        { name: 'harness:source', order: 10000, text: 'host harness guidance' },
        { name: 'timeline:planning', order: 120, text: 'manager instructions' },
      ],
      contexts: [
        { name: 'working-directory:current', text: 'cwd' },
        { name: 'harness:source', text: 'checkout' },
        { name: 'app:web-surface', text: 'gui' },
      ],
    },
  }
}

function makeAgentPresets() {
  return {
    acquireScope: async (preset) => ({
      key: `preset:${preset}`,
      [Symbol.asyncDispose]: async () => {},
    }),
  }
}

function makeConnection() {
  const routes = []
  return {
    routes,
    fetch: {
      register: (route) => {
        routes.push(route)
        return () => {
          const index = routes.indexOf(route)
          if (index >= 0) routes.splice(index, 1)
        }
      },
    },
  }
}

// 1. prefix rule masks exactly the matching global tools
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { prefixes: ['unsloth_'] } } })
  await created(env, env.agentFor('localmt-batch'))
  assert.deepEqual(denied(env), ['unsloth_logs', 'unsloth_start', 'unsloth_status', 'unsloth_stop'])
  console.log('ok 1 prefix rule masks unsloth_* only')
}

// 2. a preset without a rule keeps every tool
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { prefixes: ['unsloth_'] } } })
  await created(env, env.agentFor('standard'))
  await created(env, env.agentFor(undefined))
  assert.equal(env.restrictions.length, 0)
  console.log('ok 2 unmapped presets keep their tools')
}

// 3. explicit deny names plus prefix rules combine
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { prefixes: ['unsloth_'], deny: ['subagent_task', 'wait_task'] } } })
  await created(env, env.agentFor('localmt-batch'))
  assert.deepEqual(denied(env), ['subagent_task', 'unsloth_logs', 'unsloth_start', 'unsloth_status', 'unsloth_stop', 'wait_task'])
  console.log('ok 3 deny list and prefixes combine')
}

// 4. a name rejected by the registry does not stop the others
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { prefixes: ['unsloth_'] } } })
  await created(env, env.agentFor('localmt-batch', { failOn: ['unsloth_status'] }))
  assert.deepEqual(denied(env), ['unsloth_logs', 'unsloth_start', 'unsloth_stop'])
  console.log('ok 4 one rejected name is skipped')
}

// 5. an empty rule set and an empty config are no-ops
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, {})
  apply(env.ctx, { presets: { 'localmt-batch': {} } })
  assert.equal(env.listeners.size, 0)
  console.log('ok 5 empty config registers no listener')
}

// 6. whitelist: only the inherited tools named in `allow` stay; unknown names
//    (e.g. a preset's own scoped tools) are dropped quietly
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { allow: ['read', 'llama_start', 'not_a_tool'] } } })
  await created(env, env.agentFor('localmt-batch'))
  assert.equal(env.restrictions.length, 1)
  assert.deepEqual(env.restrictions[0], { allow: ['read'] })
  console.log('ok 6 whitelist keeps only inherited names it can offer')
}

// 7. an empty or scoped-only whitelist hides every inherited tool
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { allow: ['read', 'write', 'edit', 'glob', 'grep', 'pwsh'] } } })
  await created(env, env.agentFor('localmt-batch'))
  assert.deepEqual(env.restrictions, [{ allow: ['read'] }])
  const env2 = makeContext(GLOBAL.filter((name) => name !== 'read'))
  apply(env2.ctx, { presets: { 'localmt-batch': { allow: ['write', 'edit', 'pwsh'] } } })
  await created(env2, env2.agentFor('localmt-batch'))
  assert.deepEqual(env2.restrictions, [{ allow: [] }])
  console.log('ok 7 scoped-only whitelist hides all inherited tools')
}

// 8. whitelist plus deny removes from the allowed set
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { allow: ['read', 'web_search'], deny: ['web_search'] } } })
  await created(env, env.agentFor('localmt-batch'))
  assert.deepEqual(env.restrictions, [{ allow: ['read'] }])
  console.log('ok 8 allow and deny intersect')
}

// 9. preset-scoped allow yields a default-deny allow mask at the agent scope
{
  const presetTools = ['apply_patch', 'edit', 'glob', 'grep', 'pwsh', 'read', 'write']
  const env = makeContext(['llama_start', 'task_workflow', ...presetTools])
  apply(env.ctx, { allow: ['apply_patch', 'edit', 'grep', 'pwsh', 'read', 'write'] })
  assert.equal(env.listeners.size, 1, 'preset-scoped allow waits for each agent')
  assert.equal(env.scopedRestrictions.length, 0, 'no preset-scope restriction hides the preset tools')
  await created(env, env.agentFor('localmt-batch', { visible: ['llama_start', 'task_workflow', ...presetTools] }))
  assert.deepEqual(env.restrictions, [{ allow: ['apply_patch', 'edit', 'grep', 'pwsh', 'read', 'write'] }])
  console.log('ok 9 preset-scoped allow default-denies inherited tools at agent scope')
}

// 10. allow names a tool does not offer are dropped before restrict()
{
  const env = makeContext(['llama_start', 'read'])
  apply(env.ctx, { allow: ['read', 'pwsh', 'not_a_tool'] })
  await created(env, env.agentFor('localmt-batch', { visible: ['llama_start', 'read'] }))
  assert.deepEqual(env.restrictions, [{ allow: ['read'] }])
  console.log('ok 10 optional allow names that are not offered are omitted')
}

// 11. preset-scoped deny still applies at the preset scope and keeps
//     unoffered names (provider tools are added per Agent after mount)
{
  const env = makeContext(['llama_start', 'read'])
  apply(env.ctx, { deny: ['llama_start', 'not_a_tool'] })
  assert.equal(env.listeners.size, 0)
  assert.deepEqual(env.scopedRestrictions, [{ deny: ['llama_start', 'not_a_tool'] }])
  console.log('ok 11 preset-scoped deny keeps unoffered names for later tools')
}

// 12. hidePrompt shadows named prompt sections and contexts with empty text
{
  const names = ['timeline:planning', 'timeline:state', 'harness:source']
  const env = makeContext(GLOBAL)
  apply(env.ctx, { hidePrompt: names })
  assert.equal(env.listeners.size, 0)
  assert.deepEqual(env.promptSections.map((section) => section.name), names)
  assert.ok(env.promptSections.every((section) => section.text === '' && section.order === 0))
  assert.deepEqual(env.promptContexts.map((context) => context.name), names)
  assert.ok(env.promptContexts.every((context) => context.text === '' && context.order === 0))
  console.log('ok 12 hidePrompt shadows prompt sections and contexts in this preset scope')
}

// 13. hidePrompt can be combined with an allow mask
{
  const env = makeContext(['read', 'llama_start'])
  apply(env.ctx, { allow: ['read'], hidePrompt: ['app:web-surface'] })
  assert.equal(env.listeners.size, 1)
  assert.deepEqual(env.promptSections.map((section) => section.name), ['app:web-surface'])
  await created(env, env.agentFor('localmt-batch', { visible: ['read', 'llama_start'] }))
  assert.deepEqual(env.restrictions, [{ allow: ['read'] }])
  console.log('ok 13 hidePrompt combines with an allow mask')
}

// 14. allowPrompt hides Host-only tags and auto-keeps preset-owned ones
{
  const env = makeContext(GLOBAL, {
    promptAssemblies: makePromptFixture(),
    agentPresets: makeAgentPresets(),
  })
  apply(env.ctx, {
    allowPrompt: ['harness:identity', 'deployment:persona-prefix', 'working-directory:current', 'typo:not-host'],
  })
  assert.equal(env.listeners.size, 1)
  await created(env, env.agentFor('localmt-batch'))
  assert.deepEqual(
    env.promptSections.map((section) => section.name).sort(),
    ['harness:source', 'timeline:planning'].sort(),
  )
  assert.ok(env.promptSections.every((section) => section.text === ''))
  assert.ok(!env.promptSections.some((section) => section.name.startsWith('deployment:persona-')))
  assert.deepEqual(
    env.promptContexts.map((context) => context.name).sort(),
    ['app:web-surface', 'harness:source'].sort(),
  )

  console.log('ok 14 allowPrompt default-denies Host tags while preserving preset-owned ones')
}

// 15. the Host prompt enumeration is cached for the plugin instance, not per agent
{
  const env = makeContext(GLOBAL, {
    promptAssemblies: makePromptFixture(),
    agentPresets: makeAgentPresets(),
  })
  apply(env.ctx, { allowPrompt: [] })
  await created(env, env.agentFor('localmt-batch', { id: 'batch-1' }))
  const afterFirst = env.promptSections.length
  await created(env, env.agentFor('localmt-batch', { id: 'batch-2' }))
  assert.equal(env.assembleCalls(), 2, 'one global and one preset-scope assembly')
  assert.equal(env.promptSections.length, afterFirst, 'the second agent does not re-register hides')
  console.log('ok 15 prompt enumeration runs once per plugin instance')
}

// 16. without the preset registry, the Host whitelist still applies, with no collision check
{
  const env = makeContext(GLOBAL, { promptAssemblies: makePromptFixture() })
  apply(env.ctx, { allowPrompt: ['harness:identity'] })
  await created(env, env.agentFor('localmt-batch'))
  assert.equal(env.assembleCalls(), 1)
  assert.ok(env.promptSections.some((section) => section.name === 'deployment:persona-prefix'))
  console.log('ok 16 unavailable preset registry falls back to strict Host hiding')
}

// 17. the Host self-check route reads active preset configs without an Agent
{
  const prompts = makePromptFixture()
  const presets = makeAgentPresets()
  const filterEnv = makeContext(GLOBAL, { promptAssemblies: prompts, agentPresets: presets })
  apply(filterEnv.ctx, {
    allowPrompt: ['harness:identity', 'deployment:persona-prefix', 'working-directory:current', 'typo:not-host'],
    presetId: 'localmt-batch',
  })
  assert.equal(filterEnv.assembleCalls(), 0, 'mounting the preset row does not enumerate prompts')

  const connection = makeConnection()
  const selfcheckEnv = makeContext(GLOBAL, {
    promptAssemblies: prompts,
    agentPresets: presets,
    connection,
  })
  apply(selfcheckEnv.ctx, { selfcheck: true })
  assert.equal(connection.routes.length, 1)
  assert.equal(connection.routes[0].path, '/api/preset-tool-filter.selfcheck')
  assert.equal(selfcheckEnv.listeners.size, 0, 'the self-check row installs no agent listener')

  const response = await connection.routes[0].fetch(new Request('http://localhost/api/preset-tool-filter.selfcheck'))
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.ok, true)
  assert.equal(payload.targets.length, 1)
  const target = payload.targets[0]
  assert.equal(target.presetId, 'localmt-batch')
  assert.equal(target.collisionCheck, 'ok')
  assert.deepEqual(target.hiddenSections.slice().sort(), ['harness:source', 'timeline:planning'].sort())
  assert.deepEqual(target.hiddenContexts.slice().sort(), ['app:web-surface', 'harness:source'].sort())
  assert.ok(target.overriddenSections.includes('deployment:persona-prefix'))
  assert.ok(target.overriddenSections.includes('deployment:persona-suffix'))
  assert.deepEqual(target.allowNotHost, ['typo:not-host'])
  assert.deepEqual(target.errors, [])
  assert.equal(selfcheckEnv.assembleCalls(), 2, 'one global and one preset-scope assembly')
  assert.equal(filterEnv.assembleCalls(), 0, 'the query creates no Agent work')

  await disposeEnv(filterEnv)
  const afterDispose = await connection.routes[0].fetch(new Request('http://localhost/api/preset-tool-filter.selfcheck'))
  const empty = await afterDispose.json()
  assert.deepEqual(empty.targets, [], 'disposed preset rows stop appearing in the self-check')
  await disposeEnv(selfcheckEnv)
  console.log('ok 17 Host self-check route serves active allowed-prompt targets on demand')
}

// 18. after the first Agent, the self-check ignores empties applied by the filter itself
{
  const prompts = makePromptFixture()
  const presets = makeAgentPresets()
  const filterEnv = makeContext(GLOBAL, { promptAssemblies: prompts, agentPresets: presets })
  apply(filterEnv.ctx, {
    allowPrompt: ['harness:identity', 'deployment:persona-prefix', 'working-directory:current', 'typo:not-host'],
    presetId: 'localmt-batch',
  })
  await created(filterEnv, filterEnv.agentFor('localmt-batch'))
  assert.deepEqual(
    filterEnv.promptSections.map((section) => section.name).sort(),
    ['harness:source', 'timeline:planning'].sort(),
  )
  assert.deepEqual(
    filterEnv.promptContexts.map((context) => context.name).sort(),
    ['app:web-surface', 'harness:source'].sort(),
  )

  const connection = makeConnection()
  const selfcheckEnv = makeContext(GLOBAL, {
    promptAssemblies: prompts,
    agentPresets: presets,
    connection,
    // Both contexts see the preset generation's prompt registrations, as they do in DSH.
    promptSections: filterEnv.promptSections,
    promptContexts: filterEnv.promptContexts,
  })
  apply(selfcheckEnv.ctx, { selfcheck: true })
  const response = await connection.routes[0].fetch(new Request('http://localhost/api/preset-tool-filter.selfcheck'))
  const payload = await response.json()
  const target = payload.targets[0]
  assert.deepEqual(target.hiddenSections.slice().sort(), ['harness:source', 'timeline:planning'].sort())
  assert.deepEqual(target.hiddenContexts.slice().sort(), ['app:web-surface', 'harness:source'].sort())
  assert.ok(target.overriddenSections.includes('deployment:persona-prefix'))
  assert.ok(!target.overriddenSections.includes('harness:source'))
  assert.ok(!target.overriddenSections.includes('timeline:planning'))
  assert.ok(!target.overriddenContexts.includes('harness:source'))
  assert.ok(!target.overriddenContexts.includes('app:web-surface'))
  await disposeEnv(filterEnv)
  await disposeEnv(selfcheckEnv)
  console.log('ok 18 self-check ignores the prompt hides applied by the filter itself')
}

console.log('all preset-tool-filter tests passed')
