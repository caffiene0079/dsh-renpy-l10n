// Smoke test for preset-tool-filter with a fake DSH context.
import assert from 'node:assert/strict'

const hostUrl = new URL('../index.js', import.meta.url).href
const { apply } = await import(hostUrl)

function makeContext(globalToolNames) {
  const listeners = new Map()
  const restrictions = []
  const scopedRestrictions = []
  const ctx = {
    logger: { info: () => {}, warn: () => {} },
    on: (name, handler) => { listeners.set(name, handler); return () => listeners.delete(name) },
    tools: {
      getAll: () => globalToolNames.map((name) => ({ name })),
      schemas: () => globalToolNames.map((name) => ({ name })),
      restrict: (filter) => { scopedRestrictions.push(filter) },
    },
  }
  const agentFor = (preset, options = {}) => ({
    session: { header: { agentPreset: preset } },
    ctx: {
      tools: {
        restrict: (filter) => {
          const names = [...(filter.allow ?? []), ...(filter.deny ?? [])]
          if (options.failOn?.some((name) => names.includes(name))) throw new Error('unknown global tool')
          restrictions.push(filter)
        },
      },
    },
  })
  return { ctx, listeners, restrictions, scopedRestrictions, agentFor }
}

const GLOBAL = [
  'llama_start', 'llama_stop', 'llama_status', 'llama_logs',
  'subagent_task', 'wait_task', 'task_workflow', 'stop_task',
  'web_search', 'read',
]
const created = (env, agent) => env.listeners.get('agent/created')({ agent })
const denied = (env) => env.restrictions.flatMap((filter) => filter.deny ?? []).sort()

// 1. prefix rule masks exactly the matching global tools
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { prefixes: ['llama_'] } } })
  created(env, env.agentFor('localmt-batch'))
  assert.deepEqual(denied(env), ['llama_logs', 'llama_start', 'llama_status', 'llama_stop'])
  console.log('ok 1 prefix rule masks llama_* only')
}

// 2. a preset without a rule keeps every tool
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { prefixes: ['llama_'] } } })
  created(env, env.agentFor('standard'))
  created(env, env.agentFor(undefined))
  assert.equal(env.restrictions.length, 0)
  console.log('ok 2 unmapped presets keep their tools')
}

// 3. explicit deny names plus prefix rules combine
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { prefixes: ['llama_'], deny: ['subagent_task', 'wait_task'] } } })
  created(env, env.agentFor('localmt-batch'))
  assert.deepEqual(denied(env), ['llama_logs', 'llama_start', 'llama_status', 'llama_stop', 'subagent_task', 'wait_task'])
  console.log('ok 3 deny list and prefixes combine')
}

// 4. a name rejected by the registry does not stop the others
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { prefixes: ['llama_'] } } })
  created(env, env.agentFor('localmt-batch', { failOn: ['llama_status'] }))
  assert.deepEqual(denied(env), ['llama_logs', 'llama_start', 'llama_stop'])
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
  apply(env.ctx, { presets: { 'localmt-batch': { allow: ['read', 'not_a_tool'] } } })
  created(env, env.agentFor('localmt-batch'))
  assert.equal(env.restrictions.length, 1)
  assert.deepEqual(env.restrictions[0], { allow: ['read'] })
  console.log('ok 6 whitelist keeps only inherited names it can offer')
}

// 7. an empty or scoped-only whitelist hides every inherited tool
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { allow: ['read', 'write', 'edit', 'glob', 'grep', 'pwsh'] } } })
  created(env, env.agentFor('localmt-batch'))
  assert.deepEqual(env.restrictions, [{ allow: ['read'] }])
  const env2 = makeContext(GLOBAL.filter((name) => name !== 'read'))
  apply(env2.ctx, { presets: { 'localmt-batch': { allow: ['write', 'edit', 'pwsh'] } } })
  created(env2, env2.agentFor('localmt-batch'))
  assert.deepEqual(env2.restrictions, [{ allow: [] }])
  console.log('ok 7 scoped-only whitelist hides all inherited tools')
}

// 8. whitelist plus deny removes from the allowed set
{
  const env = makeContext(GLOBAL)
  apply(env.ctx, { presets: { 'localmt-batch': { allow: ['read', 'web_search'], deny: ['web_search'] } } })
  created(env, env.agentFor('localmt-batch'))
  assert.deepEqual(env.restrictions, [{ allow: ['read'] }])
  console.log('ok 8 allow and deny intersect')
}

// 9. preset-scoped form restricts the calling scope directly, without a listener
{
  const env = makeContext(['llama_start', 'task_workflow', 'read', 'write', 'edit', 'glob', 'grep', 'pwsh'])
  apply(env.ctx, { allow: ['read', 'write', 'edit', 'glob', 'grep', 'pwsh'] })
  assert.equal(env.listeners.size, 0, 'the preset-scoped form registers no agent listener')
  assert.deepEqual(env.scopedRestrictions, [{ allow: ['read', 'write', 'edit', 'glob', 'grep', 'pwsh'] }])
  console.log('ok 9 preset-scoped allow restricts the calling scope')
}

// 10. preset-scoped deny passes configured names through, including ones not
//     offered yet (provider tools are added per Agent after mount)
{
  const env = makeContext(['llama_start', 'read'])
  apply(env.ctx, { deny: ['llama_start', 'not_a_tool'] })
  assert.deepEqual(env.scopedRestrictions, [{ deny: ['llama_start', 'not_a_tool'] }])
  console.log('ok 10 preset-scoped deny keeps unoffered names for later tools')
}

console.log('all preset-tool-filter tests passed')
