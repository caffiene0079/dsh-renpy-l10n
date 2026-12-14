// Smoke test for dsh-plugin-task-delegate (async + wait_task) with a fake DSH context.
import assert from 'node:assert/strict'

const hostUrl = new URL('../host.js', import.meta.url).href
const { apply } = await import(hostUrl)

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function makeContext() {
  const handlers = new Map()
  const followups = []
  const steers = []
  const state = {
    activation: undefined,
    interrupted: false,
    specs: [],
    tools: new Map(),
    registrations: [],
  }
  const parentAgent = {
    id: 'lead-1',
    followup: (message) => followups.push(message),
  }
  const ctx = {
    logger: { warn: () => {}, info: () => {} },
    effect: (fn) => { const off = fn(); return () => off?.() },
    on: (name, handler) => { handlers.set(name, handler); return () => handlers.delete(name) },
    get: (name) => name === 'agents' ? { get: () => parentAgent } : undefined,
    inject: (deps, cb) => {
      if (!deps.includes('tools') || !deps.includes('subagents')) return
      cb({
        effect: (fn) => { const off = fn(); return () => off?.() },
        tools: {
          register: (def) => {
            state.tools.set(def.name, def)
            state.registrations.push(def)
            return () => state.tools.delete(def.name)
          },
        },
        subagents: {
          getProvider: () => ({ name: 'spawn' }),
          resolveMaxDepth: () => undefined,
          sendMessage: async (_sender, _target, blocks) => { steers.push(blocks[0].text) },
          interrupt: () => { state.interrupted = true },
          startActivation: async (spec) => {
            state.specs.push(spec)
            return state.activationFactory === undefined ? state.activation : state.activationFactory(spec)
          },
        },
      })
    },
  }
  return { ctx, state, followups, steers, handlers, parentAgent }
}

function makeActivation(childId, name, resultPromise) {
  return { childId, name, result: resultPromise, dispose: async () => {} }
}

const call = { agent: { id: 'lead-1' }, signal: new AbortController().signal }
const tick = () => new Promise(resolve => setTimeout(resolve, 20))

// 1. delegate_task returns immediately and stays open in the background
{
  const env = makeContext()
  const pending = deferred()
  env.state.activation = makeActivation('child-1', 'agent-1', pending.promise)
  apply(env.ctx, { timeBudgetMs: 60000 })
  const delegate = env.state.tools.get('delegate_task')
  const startedAt = Date.now()
  const receipt = await delegate.execute({ prompt: 'do the thing', description: 'the thing' }, call)
  const elapsed = Date.now() - startedAt
  assert.equal(typeof receipt, 'string', 'the tool result is plain text the chat renders')
  assert.match(receipt, /started task agent-1/)
  assert.match(receipt, /wait_task/)
  assert.ok(elapsed < 500, `delegate_task must not block (took ${elapsed}ms)`)
  console.log('ok 1 non-blocking start')
  pending.resolve({ output: [{ type: 'text', text: 'done' }], stopReason: 'completed' })
  await tick()
}

// 2. wait_task joins a task started earlier and returns its envelope
{
  const env = makeContext()
  const pending = deferred()
  env.state.activation = makeActivation('child-2', 'agent-2', pending.promise)
  apply(env.ctx, { timeBudgetMs: 60000, deliverDelayMs: 5000 })
  await env.state.tools.get('delegate_task').execute({ prompt: 'join me' }, call)
  const waiter = env.state.tools.get('wait_task').execute({ name: 'agent-2', timeout_ms: 5000 }, call)
  setTimeout(() => pending.resolve({
    output: [{ type: 'text', text: 'All done.\n\n== HANDOFF ==\nSTATUS: completed\nREMAINING: none\nRESUME_FROM: none\n== END HANDOFF ==' }],
    stopReason: 'completed',
  }), 50)
  const envelope = await waiter
  assert.match(envelope, /^\[delegate_task\] status=completed/)
  assert.match(envelope, /handoff\.status=completed/)
  assert.equal(env.followups.length, 0, 'a joined task must not fabricate a user message')
  console.log('ok 2 wait_task joins')
}

// 3. completion notification is delegated to the manager (delivery: 'parent'),
//    so this plugin never writes a user-role message into the parent's inbox
{
  const env = makeContext()
  env.state.activation = makeActivation('child-3', 'agent-3', new Promise(() => {}))
  apply(env.ctx, { timeBudgetMs: 60000 })
  await env.state.tools.get('delegate_task').execute({ prompt: 'leave me running' }, call)
  assert.equal(env.state.specs.length, 1)
  assert.equal(env.state.specs[0].delivery, 'parent', 'the manager owns the completion notice')
  assert.equal(env.followups.length, 0)
  console.log('ok 3 delivery is manager-owned')
}

// 4. wait_task times out as "still running" without cancelling anything
{
  const env = makeContext()
  const pending = deferred()
  env.state.activation = makeActivation('child-4', 'agent-4', pending.promise)
  apply(env.ctx, { timeBudgetMs: 60000, minTimeBudgetMs: 1000 })
  await env.state.tools.get('delegate_task').execute({ prompt: 'slow' }, call)
  const message = await env.state.tools.get('wait_task').execute({ name: 'agent-4', timeout_ms: 300 }, call)
  assert.match(message, /still running/)
  assert.equal(env.state.interrupted, false)
  console.log('ok 4 wait timeout is not a cancel')
}

// 5. the landing ladder runs in the background and interrupts after the grace
{
  const env = makeContext()
  const pending = new Promise(() => {})
  env.state.activation = makeActivation('child-5', 'agent-5', pending)
  apply(env.ctx, { timeBudgetMs: 1000, minTimeBudgetMs: 1000, graceMs: 700 })
  await env.state.tools.get('delegate_task').execute({ prompt: 'never finishes' }, call)
  const started = Date.now()
  const envelope = await env.state.tools.get('wait_task').execute({ name: 'agent-5', timeout_ms: 6000 }, call)
  const elapsed = Date.now() - started
  assert.match(envelope, /status=partial-deadline/)
  assert.equal(env.steers.length, 3, `expected 3 checkpoint steers, got ${env.steers.length}`)
  assert.ok(env.state.interrupted, 'interrupted after the grace')
  assert.ok(elapsed >= 1500, `ladder finished too early: ${elapsed}ms`)
  console.log(`ok 5 ladder in ${elapsed}ms with ${env.steers.length} steers`)
}

// 6. the built-in delegation tools can be refused outright
{
  const env = makeContext()
  env.state.activation = makeActivation('child-6', 'agent-6', new Promise(() => {}))
  apply(env.ctx, { timeBudgetMs: 60000, denyBuiltinSubagent: true })
  const hook = env.handlers.get('tools/pre-execute')
  assert.equal(typeof hook, 'function')
  let passedThrough = false
  const decision = await hook({ name: 'subagent', agent: { id: 'lead-1' } }, () => { passedThrough = true })
  assert.equal(decision.kind, 'deny')
  assert.match(decision.reason, /delegate_task/)
  assert.equal(passedThrough, false)
  await hook({ name: 'read', agent: { id: 'lead-1' } }, () => { passedThrough = true })
  assert.equal(passedThrough, true)
  console.log('ok 6 built-in delegation refused')
}

// 7. a task that settles before the waiter arrives is still joinable, once
{
  const env = makeContext()
  const pending = deferred()
  env.state.activation = makeActivation('child-7', 'agent-7', pending.promise)
  apply(env.ctx, { timeBudgetMs: 60000 })
  await env.state.tools.get('delegate_task').execute({ prompt: 'settles fast' }, call)
  pending.resolve({
    output: [{ type: 'text', text: 'half\n== HANDOFF ==\nSTATUS: partial\nREMAINING: lines 9-20\nRESUME_FROM: offset 9\n== END HANDOFF ==' }],
    stopReason: 'completed',
  })
  await tick()
  const first = await env.state.tools.get('wait_task').execute({ name: 'agent-7' }, call)
  assert.match(first, /status=partial-reported/)
  assert.match(first, /resume_from="offset 9"/)
  const second = await env.state.tools.get('wait_task').execute({ name: 'agent-7' }, call)
  assert.equal(second, first, 'joining a settled task is idempotent')
  assert.equal(env.followups.length, 0)
  console.log('ok 7 late join returns the stored envelope')
}

// 8. task_workflow runs a script whose agents all carry the contract budget
{
  const env = makeContext()
  env.state.activationFactory = (spec) => ({
    childId: `child-w${env.state.specs.length}`,
    name: `agent-w${env.state.specs.length}`,
    result: Promise.resolve({
      output: [{ type: 'text', text: `done ${spec.label}\n== HANDOFF ==\nSTATUS: completed\nREMAINING: none\nRESUME_FROM: none\n== END HANDOFF ==` }],
      stopReason: 'completed',
    }),
    dispose: async () => {},
  })
  apply(env.ctx, { timeBudgetMs: 60000, defaultMaxTokens: 32768 })
  const workflow = env.state.tools.get('task_workflow')
  assert.equal(typeof workflow, 'object', 'task_workflow is registered')
  const output = await workflow.execute({
    budget_ms: 60000,
    script: `
      phase('start')
      const [a, b] = await parallel([() => agent('task one'), () => agent('task two')])
      log('settled')
      return { both: a.startsWith('[task_workflow] status=completed') && b.startsWith('[task_workflow] status=completed') }
    `,
  }, call)
  assert.match(output, /^\[task_workflow\] status=completed agents=2/)
  assert.match(output, /"both":true/)
  assert.equal(env.state.specs.length, 2)
  for (const spec of env.state.specs) {
    assert.match(spec.prompt[0].text, /TASK CONTRACT/)
    assert.match(spec.prompt[0].text, /Wall-clock budget: 60s/)
    assert.equal(spec.agentOptions?.maxTokens, 32768, 'the configured ceiling is applied to every child')
    assert.equal(spec.delivery, 'caller')
  }
  console.log('ok 8 workflow agents carry the contract')
}

// 9. pipeline keeps per-item ordering across stages
{
  const env = makeContext()
  env.state.activationFactory = () => ({
    childId: 'child-p', name: 'agent-p',
    result: Promise.resolve({ output: [{ type: 'text', text: 'x' }], stopReason: 'completed' }),
    dispose: async () => {},
  })
  apply(env.ctx, { timeBudgetMs: 60000 })
  const output = await env.state.tools.get('task_workflow').execute({
    script: 'return await pipeline([1,2,3], async x => x + 1, (x, item) => x * item)',
  }, call)
  assert.match(output, /\[2,6,12\]/)
  console.log('ok 9 pipeline ordering')
}

// 10. per-agent model route and structured output
{
  const env = makeContext()
  env.state.activationFactory = (spec) => ({
    childId: `child-r${env.state.specs.length}`,
    name: `agent-r${env.state.specs.length}`,
    result: Promise.resolve({
      output: [{ type: 'text', text: 'x' }],
      structured: { ok: true },
      stopReason: 'completed',
    }),
    dispose: async () => {},
  })
  apply(env.ctx, { timeBudgetMs: 60000, maxTokensByProvider: { 'unsloth-local': 1_000_000_000 } })
  const output = await env.state.tools.get('task_workflow').execute({
    script: 'return await agent("hi", { provider: "unsloth-local", model: "test-model", schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } })',
  }, call)
  assert.deepEqual(env.state.specs[0].agentOptions, { provider: 'unsloth-local', model: 'test-model', maxTokens: 1_000_000_000 })
  assert.equal(env.state.specs[0].outputSchema.type, 'object')
  assert.match(output, /--- structured ---/)
  assert.match(output, /ok/)
  console.log('ok 10 per-agent model route + structured output')
}

// 11. a per-request cut is continued inside the SAME child, driven by the stream
{
  const env = makeContext()
  const pending = deferred()
  env.state.activationFactory = () => ({
    childId: 'child-c1',
    name: 'agent-c1',
    result: pending.promise,
    dispose: async () => {},
  })
  apply(env.ctx, { timeBudgetMs: 60000, maxContinuations: 2 })
  await env.state.tools.get('delegate_task').execute({ prompt: 'write it' }, call)

  const onSession = env.handlers.get('session/event')
  const onStream = env.handlers.get('agent/assistant-stream')
  const session = { id: 'child-c1' }
  onSession(session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '1\n2\n3' }] } } })
  onStream({
    agent: { id: 'child-c1' },
    frame: { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'max-tokens' } } },
  })
  assert.equal(env.state.specs.length, 1, 'continuation reuses the child instead of starting a new one')
  assert.equal(env.steers.at(-1), 'continue', 'the continuation message is just "continue"')

  onStream({ agent: { id: 'child-c1' }, frame: { type: 'start' } })
  onSession(session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '4' }] } } })
  pending.resolve({ output: [{ type: 'text', text: '4' }], stopReason: 'completed' })

  const envelope = await env.state.tools.get('wait_task').execute({ name: 'agent-c1', timeout_ms: 5000 }, call)
  assert.match(envelope, /status=completed/)
  assert.match(envelope, /CONTINUED: 1 automatic continuation/)
  assert.ok(envelope.trimEnd().endsWith('1\n2\n3\n4'), 'the same child resumes from where it was cut')
  console.log('ok 11 truncated task continues in the same child')
}

// 12. the workflow path continues in the same child as well
{
  const env = makeContext()
  const pending = deferred()
  env.state.activationFactory = () => ({
    childId: 'child-w1',
    name: 'agent-w1',
    result: pending.promise,
    dispose: async () => {},
  })
  apply(env.ctx, { timeBudgetMs: 60000, maxContinuations: 2 })
  const running = env.state.tools.get('task_workflow').execute({
    script: 'return await agent("write the batch")',
  }, call)
  await tick()
  assert.equal(env.state.specs.length, 1)
  const onStream = env.handlers.get('agent/assistant-stream')
  const onSession = env.handlers.get('session/event')
  const session = { id: 'child-w1' }
  onSession(session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'part one' }] } } })
  onStream({ agent: { id: 'child-w1' }, frame: { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'max-tokens' } } } })
  assert.equal(env.state.specs.length, 1, 'the workflow must not start a replacement child')
  assert.equal(env.steers.at(-1), 'continue')
  onStream({ agent: { id: 'child-w1' }, frame: { type: 'start' } })
  onSession(session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'part two' }] } } })
  pending.resolve({ output: [{ type: 'text', text: 'part two' }], stopReason: 'completed' })
  const output = await running
  assert.match(output, /status=completed/)
  assert.match(output, /part one/)
  assert.match(output, /part two/)
  console.log('ok 12 workflow agent continues in the same child')
}

// 13. childPresets picks the child's Agent Preset from the PARENT's preset id,
//     so a trimmed child only happens for the sessions that opt in
{
  const env = makeContext()
  const activation = () => ({
    childId: 'child-p1', name: 'agent-p1',
    result: Promise.resolve({ output: [{ type: 'text', text: 'x' }], stopReason: 'completed' }),
    dispose: async () => {},
  })
  env.state.activationFactory = activation
  apply(env.ctx, { timeBudgetMs: 60000, childPresets: { localmt: 'localmt-batch' } })
  const localmtCall = { agent: { id: 'lead-1', session: { header: { agentPreset: 'localmt' } } }, signal: new AbortController().signal }
  await env.state.tools.get('delegate_task').execute({ prompt: 'merge a batch' }, localmtCall)
  assert.equal(env.state.specs[0].agentPreset, 'localmt-batch')
  const standardCall = { agent: { id: 'lead-1', session: { header: { agentPreset: 'standard' } } }, signal: new AbortController().signal }
  await env.state.tools.get('delegate_task').execute({ prompt: 'fix the build' }, standardCall)
  assert.equal(env.state.specs[1].agentPreset, undefined, 'an unmapped parent keeps the inherited preset')
  console.log('ok 13 child preset follows the parent preset')
}

// 14. the workflow path carries the same child preset, and an explicit
//     `agentPreset` still applies to every parent that has no mapping
{
  const env = makeContext()
  env.state.activationFactory = () => ({
    childId: 'child-p2', name: 'agent-p2',
    result: Promise.resolve({ output: [{ type: 'text', text: 'x' }], stopReason: 'completed' }),
    dispose: async () => {},
  })
  apply(env.ctx, { timeBudgetMs: 60000, agentPreset: 'batch', childPresets: { localmt: 'localmt-batch' } })
  const localmtCall = { agent: { id: 'lead-1', session: { header: { agentPreset: 'localmt' } } }, signal: new AbortController().signal }
  await env.state.tools.get('task_workflow').execute({ script: 'return await agent("one unit")' }, localmtCall)
  assert.equal(env.state.specs[0].agentPreset, 'localmt-batch')
  const standardCall = { agent: { id: 'lead-1', session: { header: { agentPreset: 'standard' } } }, signal: new AbortController().signal }
  await env.state.tools.get('task_workflow').execute({ script: 'return await agent("one unit")' }, standardCall)
  assert.equal(env.state.specs[1].agentPreset, 'batch')
  console.log('ok 14 workflow children carry the preset; unmapped parents use the default')
}

// 15. the prompt section disappears for an agent that cannot see the tool
//     (preset-tool-filter masks task-delegate tools for batch children)
{
  const sections = []
  const tools = {
    get: (name, scope) => (scope === 'sees-tool' ? { name } : undefined),
    register: () => () => {},
  }
  const ctx = {
    logger: { warn: () => {}, info: () => {} },
    effect: (fn) => { const off = fn(); return () => off?.() },
    on: () => () => {},
    get: (name) => (name === 'tools' ? tools : undefined),
    inject: (deps, cb) => {
      if (!deps.includes('systemPrompt')) return
      cb({
        effect: (fn) => { const off = fn(); return () => off?.() },
        systemPrompt: { section: (definition) => { sections.push(definition); return () => {} } },
      })
    },
  }
  apply(ctx, { timeBudgetMs: 60000 })
  assert.equal(sections.length, 1)
  assert.equal(sections[0].text({ scope: 'blind' }), '', 'a scope that cannot see the tool gets no guidance')
  assert.match(sections[0].text({ scope: 'sees-tool' }), /Delegated tasks/)
  assert.match(sections[0].text({ scope: 'sees-tool' }), /delegate_task/)
  console.log('ok 15 prompt section follows tool visibility')
}
// 16. `label` is accepted as an alias of `description` inside agent()
//     (the built-in workflow names this option `label`; scripts carry that habit)
{
  const env = makeContext()
  env.state.activationFactory = () => ({
    childId: 'child-p3', name: 'agent-p3',
    result: Promise.resolve({ output: [{ type: 'text', text: 'x' }], stopReason: 'completed' }),
    dispose: async () => {},
  })
  apply(env.ctx, { timeBudgetMs: 60000 })
  await env.state.tools.get('task_workflow').execute({
    script: 'return await agent("a long prompt whose first line would make a bad label", { label: "review b07" })',
  }, call)
  assert.equal(env.state.specs[0].label, 'review b07', 'label becomes the child task-list name')
  console.log('ok 16 label aliases description in agent()')
}
// 17. `name` is passed through to the child activation, like the built-in subagent tool
{
  const env = makeContext()
  env.state.activationFactory = () => ({
    childId: 'child-n1', name: 'agent-n1',
    result: Promise.resolve({ output: [{ type: 'text', text: 'ok' }], stopReason: 'completed' }),
    dispose: async () => {},
  })
  apply(env.ctx, { timeBudgetMs: 60000 })
  await env.state.tools.get('task_workflow').execute({
    script: 'return await agent("do it", { name: "review-b07", description: "review b07" })',
  }, call)
  assert.equal(env.state.specs[0].name, 'review-b07', 'the workflow child carries the requested name')
  assert.equal(env.state.specs[0].label, 'review b07')
  await env.state.tools.get('task_workflow').execute({ script: 'return await agent("do it", { description: "no name" })' }, call)
  assert.equal(env.state.specs[1].name, undefined, 'omitting name leaves the runtime default')
  await env.state.tools.get('delegate_task').execute({ prompt: 'x', name: 'task-a' }, call)
  assert.equal(env.state.specs[2].name, 'task-a', 'subagent_task carries the requested name')
  console.log('ok 17 child name passthrough (workflow + task)')
}
// 18. cwd and sandbox reach the child; sandbox/mode lands on creation
{
  const env = makeContext()
  const appended = []
  env.state.activationFactory = (spec) => {
    const listener = env.handlers.get('agent/created')
    if (listener !== undefined && spec.childId !== undefined) {
      listener({ agent: { session: { id: spec.childId, append: (type, data) => appended.push([type, data]) } } })
    }
    return {
      childId: spec.childId ?? 'child-s1', name: 'agent-s1',
      result: Promise.resolve({ output: [{ type: 'text', text: 'ok' }], stopReason: 'completed' }),
      dispose: async () => {},
    }
  }
  apply(env.ctx, { timeBudgetMs: 60000 })

  const workflow = env.state.tools.get('task_workflow')
  await workflow.execute({ sandbox: 'workspace-write', cwd: 'D:/work/default', script: 'return await agent("one")' }, call)
  assert.equal(env.state.specs[0].cwd, 'D:/work/default')
  assert.equal(env.state.specs[0].childId !== undefined, true, 'explicit sandbox reserves the child id')
  assert.deepEqual(appended[0], ['sandbox/mode', { mode: 'workspace-write' }])

  await workflow.execute({ sandbox: 'workspace-write', script: 'return await agent("two", { sandbox: "read-only", cwd: "D:/work/other" })' }, call)
  assert.equal(env.state.specs[1].cwd, 'D:/work/other')
  assert.deepEqual(appended[1], ['sandbox/mode', { mode: 'read-only' }])

  await env.state.tools.get('delegate_task').execute({ prompt: 'x', sandbox: 'read-only', cwd: 'D:/ro' }, call)
  assert.equal(env.state.specs[2].cwd, 'D:/ro')
  assert.deepEqual(appended[2], ['sandbox/mode', { mode: 'read-only' }])

  await assert.rejects(() => workflow.execute({ script: 'return 1', sandbox: 'bogus' }, call), /sandbox must be one of/)
  console.log('ok 18 sandbox/cwd pass through; sandbox/mode appended on child creation')
}
// 19. a name already held by an earlier child is suffixed -2, -3, ... instead of failing
{
  const duplicateError = () => {
    const error = new Error('agent name "proof-act11" is already used by another subagent you created; choose another name')
    error.code = 'DUPLICATE_AGENT_NAME'
    return error
  }
  const activationFactory = (spec) => {
    if (spec.name === 'proof-act11') throw duplicateError()
    return { childId: spec.childId ?? 'child-dup-1', name: spec.name, result: Promise.resolve({ output: [{ type: 'text', text: 'ok' }], stopReason: 'completed' }), dispose: async () => {} }
  }
  const env = makeContext()
  env.state.activationFactory = activationFactory
  apply(env.ctx, { timeBudgetMs: 60000 })
  await env.state.tools.get('task_workflow').execute({ script: 'return await agent("x", { name: "proof-act11" })' }, call)
  assert.deepEqual(env.state.specs.map((s) => s.name), ['proof-act11', 'proof-act11-2'], 'workflow retries with -2')

  const env2 = makeContext()
  env2.state.activationFactory = activationFactory
  apply(env2.ctx, { timeBudgetMs: 60000 })
  await env2.state.tools.get('delegate_task').execute({ prompt: 'x', name: 'proof-act11' }, call)
  assert.deepEqual(env2.state.specs.map((s) => s.name), ['proof-act11', 'proof-act11-2'], 'task retries with -2')
  console.log('ok 19 colliding names are suffixed -2')
}

// 20. a workflow script syntax error comes back with its line, before any job or child starts
{
  const env = makeContext()
  apply(env.ctx, { timeBudgetMs: 60000 })
  const workflow = env.state.tools.get('task_workflow')
  await assert.rejects(
    () => workflow.execute({ script: "const s = `中文 `[id] 改写后的中文` tail`; return s" }, call),
    (error) => {
      assert.match(error.message, /SyntaxError/)
      assert.match(error.message, /script line 1/)
      return true
    },
  )
  assert.equal(env.state.specs.length, 0, 'no child is started for an unparseable script')
  console.log('ok 20 syntax error carries its script line before any job')
}

// 21. a failed parallel thunk stays null but its reason reaches the workflow failure
{
  const env = makeContext()
  apply(env.ctx, { timeBudgetMs: 60000 })
  const workflow = env.state.tools.get('task_workflow')
  await assert.rejects(
    () => workflow.execute({ script: 'const r = await parallel([() => Promise.reject(new Error("boom"))]); return r[0].act' }, call),
    (error) => {
      assert.match(error.message, /script line 1/)
      assert.match(error.message, /parallel item 1 failed: boom/)
      return true
    },
  )
  console.log('ok 21 failed parallel worker reason is included in the failure')
}

console.log('all smoke tests passed')
process.exit(0)
