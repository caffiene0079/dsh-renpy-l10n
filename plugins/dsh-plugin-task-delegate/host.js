/**
 * Task-level delegation — Host half.
 *
 * Two tools:
 *  - `delegate_task` starts one TASK under a wall-clock budget and returns
 *    immediately. It does NOT block the delegating agent.
 *  - `wait_task` joins a started task when the caller decides it needs the
 *    result now, with its own timeout; timing out just means "still running".
 *
 * The task contract travels with the task: budget seconds, checkpoint orders
 * at 70% / 90% / 100%, and a mandatory HANDOFF block (STATUS / REMAINING /
 * RESUME_FROM). Completion notification stays with the subagent manager
 * (`delivery: 'parent'`): an unjoined task settles through the runtime's own
 * subagent notice, never through a user-role message this plugin fabricates.
 *
 * Division of governors: wall clock governs the task, the provider's
 * output-token ceiling stays a per-request safety valve (reported as
 * `partial-truncated`, never hidden), and an optional step guard catches
 * "busy but not progressing".
 */

export const name = 'taskDelegate'

import { createContext, Script } from 'node:vm'
import { randomUUID } from 'node:crypto'

const DEFAULTS = {
  provider: 'spawn',
  toolName: 'delegate_task',
  waitToolName: 'wait_task',
  workflowToolName: 'task_workflow',
  modelsToolName: 'list_subagent_models',
  timeBudgetMs: 1_800_000,
  minTimeBudgetMs: 30_000,
  maxTimeBudgetMs: 7_200_000,
  graceMs: 90_000,
  minGraceMs: 1_000,
  maxGraceMs: 600_000,
  softAt: 0.7,
  hardAt: 0.9,
  maxSteps: 0,
  maxOutputChars: 12_000,
  promptSection: true,
  denyBuiltinSubagent: false,
  workflowConcurrency: 4,
  maxWorkflowAgents: 32,
  maxContinuations: 2,
  // Child Agent Preset id: every child this plugin starts composes this preset
  // instead of inheriting the parent's. Empty keeps the inheritance behaviour.
  agentPreset: '',
  // Parent-preset → child-preset map, so only the sessions that opt in get a
  // trimmed child (a coding session keeps the inherited preset).
  childPresets: {},
}

/** Hard ceiling for the total agents one task_workflow invocation may start. */
const MAX_WORKFLOW_AGENTS = 256

/** Built-in delegation tools this plugin can take over. */
const BUILTIN_DELEGATION_TOOLS = ['subagent', 'subagent_fork']

function numberOption(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

/**
 * Parse the per-call workflow agent cap. Values above the hard ceiling fail
 * before any workflow/job exists so the caller can split the script instead of
 * receiving a silent clamp and partial execution.
 * @param value - the max_agents tool argument.
 * @param fallback - configured default when the argument is absent.
 * @returns a safe per-workflow agent ceiling.
 */
function workflowAgentsOption(value, fallback) {
  if (value === undefined || value === null) return fallback
  const parsed = Number(value)
  if (Number.isFinite(parsed) && parsed > MAX_WORKFLOW_AGENTS) {
    throw new Error(`max_agents may not exceed ${MAX_WORKFLOW_AGENTS} (received ${value}); split the script into multiple workflows`)
  }
  return numberOption(value, fallback, 1, MAX_WORKFLOW_AGENTS)
}

function ratioOption(value, fallback) {
  if (value === undefined || value === null) return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed >= 1) return fallback
  return parsed
}

function booleanOption(value, fallback) {
  if (value === undefined || value === null) return fallback
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true') return true
    if (normalized === 'false') return false
  }
  return fallback
}

function nameOption(value, fallback) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return trimmed === '' ? fallback : trimmed
}

/**
 * Render the live LLM registrations for model-facing discovery: one line per
 * provider with the model ids its adapter advertises. A provider whose catalog
 * fails stays visible with its error so the rest of the listing still helps.
 * @param llm - the DSH LLM service (listProviders + listModels).
 * @returns plain text suitable for a tool result.
 */
async function renderModelRoutes(llm) {
  const providers = llm.listProviders()
  if (providers.length === 0) return 'No LLM providers are registered in this DSH runtime.'
  const lines = [
    'Registered LLM routes for subagent_task / task_workflow (pass provider and model together):',
  ]
  for (const provider of providers) {
    let models
    try {
      models = await llm.listModels(provider.id)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      lines.push(`${provider.id} — ${provider.name}: (model catalog unavailable: ${message})`)
      continue
    }
    const ids = models.map((model) => model.id)
    lines.push(ids.length === 0
      ? `${provider.id} — ${provider.name}: (no advertised models)`
      : `${provider.id} — ${provider.name}: ${ids.join(', ')}`)
  }
  return lines.join('\n')
}

/**
 * Preset id the calling Agent is currently composed under, used to pick a
 * child preset. A session can switch presets after creation without rewriting
 * its initial session header, so the live registry is authoritative. The
 * header remains as a fallback for deployments without the registry service.
 * @param parent - calling Agent (may be undefined for non-agent callers).
 * @returns the preset id, or undefined when this deployment cannot tell.
 */
function parentPresetOf(parent) {
  try {
    const presets = parent?.ctx?.get?.('agentPresets')
    const composed = presets?.composedPreset?.(parent?.ctx)
    if (typeof composed === 'string' && composed !== '') return composed
  } catch {
    /* fall through to the session header */
  }
  try {
    const fromSession = parent?.session?.header?.agentPreset ?? parent?.session?.meta?.agentPreset
    if (typeof fromSession === 'string' && fromSession !== '') return fromSession
  } catch {
    /* unknown: inherit */
  }
  return undefined
}

function firstLine(text, limit = 48) {
  const newline = text.indexOf('\n')
  const line = (newline === -1 ? text : text.slice(0, newline)).trim()
  return line.length <= limit ? line : `${line.slice(0, limit - 1)}…`
}

/** Sandbox modes accepted by the deployment's sandbox policy. */
const SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access']

/** Validate an optional sandbox mode; undefined keeps the inherited mode. */
function sandboxOption(value, fallback) {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'string' || !SANDBOX_MODES.includes(value)) {
    throw new Error(`sandbox must be one of: ${SANDBOX_MODES.join(', ')}`)
  }
  return value
}

/**
 * A child's sandbox mode is a per-session `sandbox/mode` event, and
 * startActivation has no field for it: a child inherits the parent's mode.
 * Reserving the child id lets the event be appended the moment that child is
 * announced — `agent/created` listeners run before its first request is
 * assembled, so the first prompt already sees the restricted policy.
 * @param ctx - plugin context with event subscription.
 * @param childId - the reserved child session id.
 * @param mode - sandbox mode to append; undefined means inherit.
 * @returns idempotent disposer for the one-shot listener.
 */
function reserveChildSandbox(ctx, childId, mode) {
  if (mode === undefined) return () => {}
  let off
  const listener = ({ agent }) => {
    if (String(agent?.session?.id ?? '') !== String(childId)) return
    try {
      agent.session.append('sandbox/mode', { mode })
    } catch (error) {
      ctx.logger?.warn?.(`task-delegate: could not set sandbox ${mode} for ${childId}: ${String(error)}`)
    }
    if (off !== undefined) off()
  }
  off = ctx.on('agent/created', listener)
  return () => { if (off !== undefined) off() }
}

/** Suffix a requested child name with -2/-3/... inside the 32-character limit. */
function suffixedAgentName(name, ordinal) {
  const suffix = `-${ordinal}`
  const room = 32 - suffix.length
  const base = name.slice(0, room).replace(/-+$/, '')
  return `${base}${suffix}`
}

/** Whether an activation failure is only DSH's sibling-name uniqueness rule. */
function isDuplicateAgentName(error) {
  return error !== null && typeof error === 'object' && error.code === 'DUPLICATE_AGENT_NAME'
}

/**
 * Start one child, retrying with a -2/-3/... suffix when the requested name is
 * already held by any child this parent created before (DSH reserves a name in
 * the parent's catalog for finished and cancelled children too). Other failures
 * propagate unchanged.
 * @param subagents - the subagents service.
 * @param spec - start request, with or without a requested `name`.
 * @returns the activation.
 */
async function startActivationWithName(subagents, spec) {
  if (spec.name === undefined) return subagents.startActivation(spec)
  for (let ordinal = 1; ; ordinal += 1) {
    const candidate = ordinal === 1 ? spec.name : suffixedAgentName(spec.name, ordinal)
    try {
      return await subagents.startActivation({ ...spec, name: candidate })
    } catch (error) {
      if (!isDuplicateAgentName(error) || ordinal >= 99) throw error
    }
  }
}

/** One-line regexp escape. */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Error name/message/stack that also works for errors thrown from the script realm (not instanceof Error). */
function errorInfo(error) {
  const isObject = error !== null && typeof error === 'object'
  return {
    name: isObject && typeof error.name === 'string' ? error.name : 'Error',
    message: isObject && typeof error.message === 'string' ? error.message : String(error),
    stack: isObject && typeof error.stack === 'string' ? error.stack : '',
  }
}

/** The script text wrapped the way the workflow vm executes it. */
function workflowScriptSource(script) {
  return `(async () => {\n${script}\n})()`
}

/** Filename carried by the script's vm errors. */
function workflowScriptName(description) {
  return `task_workflow:${String(description ?? 'workflow').replace(/\s+/g, ' ').slice(0, 120)}`
}

/** Compile a workflow script; a syntax error carries its line, source, and caret in the stack. */
function compileWorkflowScript(script, filename) {
  return new Script(workflowScriptSource(script), { filename, lineOffset: -1 })
}

/**
 * Extract the script line/column and (for compile errors) the source + caret
 * lines from a vm error. Uses the error's stack because SyntaxError does not
 * carry lineNumber/columnNumber in this Node version.
 * @param error - the thrown value.
 * @param filename - the filename given to the vm script.
 * @returns located fields, each undefined when the stack had none.
 */
function workflowScriptLocation(error, filename) {
  const stack = errorInfo(error).stack
  const stackLines = stack.split('\n')
  if (stackLines[0]?.startsWith(filename + ':')) {
    const match = /:(\d+)$/.exec(stackLines[0])
    const excerpt = stackLines.slice(1, 3).filter(line => !line.trimStart().startsWith('at ')).join('\n')
    return { line: match ? Number(match[1]) : undefined, column: undefined, excerpt: excerpt || undefined }
  }
  const match = new RegExp(escapeRegExp(filename) + ':(\\d+):(\\d+)').exec(stack)
  if (match !== null) return { line: Number(match[1]), column: Number(match[2]), excerpt: undefined }
  return { line: undefined, column: undefined, excerpt: undefined }
}

/**
 * A workflow script failure with its script line, source excerpt, and (for a
 * syntax error) the caret line. The outer tool and job failure messages carry
 * only the error message, so the line has to live inside that message.
 * @param error - the thrown value.
 * @param filename - the filename given to the vm script.
 * @param script - the workflow script body.
 * @returns a multi-line message that names the script line.
 */
function formatWorkflowScriptError(error, filename, script) {
  const { name, message } = errorInfo(error)
  const location = workflowScriptLocation(error, filename)
  const head = location.line === undefined
    ? `${name}: ${message}`
    : `${name} at script line ${location.line}${location.column === undefined ? '' : `:${location.column}`}: ${message}`
  const parts = [head]
  if (location.excerpt !== undefined) parts.push(location.excerpt)
  else if (location.line !== undefined) {
    const source = script.split('\n')[location.line - 1]
    if (source !== undefined) parts.push(`  ${source}`)
  }
  return parts.join('\n')
}

function closingText(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter(block => block !== null && typeof block === 'object'
      && block.type === 'text' && typeof block.text === 'string' && block.text.length > 0)
    .map(block => block.text)
    .join('\n')
}

function truncate(text, limit) {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n… [truncated: ${text.length - limit} more characters]`
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`
}

function oneLine(text, limit = 300) {
  const flattened = text.replace(/\s+/g, ' ').trim()
  return flattened.length <= limit ? flattened : `${flattened.slice(0, limit - 1)}…`
}

/**
 * Pull the child's HANDOFF block out of its closing text.
 * Tolerant on purpose: a missing or malformed block degrades to "absent"
 * instead of failing the delegation.
 */
function parseHandoff(text) {
  const open = /==+\s*HANDOFF\s*==+/i.exec(text)
  if (open === null) return { body: text }
  const after = text.slice(open.index + open[0].length)
  const close = /==+\s*END\s+HANDOFF\s*==+/i.exec(after)
  const block = close === null ? after : after.slice(0, close.index)
  const tail = close === null ? '' : after.slice(close.index + close[0].length)
  const body = `${text.slice(0, open.index)}${tail}`.trim()

  const status = /^\s*STATUS\s*:[ \t]*(.+)$/im.exec(block)?.[1]?.trim().toLowerCase()
  const remaining = /^\s*REMAINING\s*:[ \t]*([\s\S]*?)(?=^\s*RESUME_FROM\s*:|^\s*==|$)/im.exec(block)?.[1]?.trim()
  const resumeFrom = /^\s*RESUME_FROM\s*:[ \t]*(.+)$/im.exec(block)?.[1]?.trim()
  return {
    body,
    // The END marker proves the model closed its report; a later cut in a
    // continuation can still leave stopReason=max-tokens on an otherwise done task.
    ...close === null ? {} : { closed: true },
    ...status === undefined || status === '' ? {} : { status: /partial|incomplete|未完成/.test(status) ? 'partial' : 'completed' },
    ...remaining === undefined || remaining === '' ? {} : { remaining: oneLine(remaining, 800) },
    ...resumeFrom === undefined || resumeFrom === '' ? {} : { resumeFrom: oneLine(resumeFrom, 800) },
  }
}

/** The contract prepended to every delegated task. */
function contractText({ budgetMs, softAt, hardAt, resumeFrom, remaining }) {
  const resume = resumeFrom === undefined && remaining === undefined
    ? ''
    : `\nRESUMPTION: a previous attempt was cut off. Already done: ${remaining === undefined ? 'unknown — verify before redoing' : `reported left: ${remaining}`}. `
      + `Continue from: ${resumeFrom === undefined ? 'wherever the previous attempt stopped — verify before redoing' : resumeFrom}. `
      + 'Do not redo completed work; verify cheaply, then continue.\n'
  return `TASK CONTRACT — read once, then do the task.
- You are a delegated worker for exactly one task. Nobody will answer questions: never ask, decide, and record the assumption.
- Wall-clock budget: ${Math.round(budgetMs / 1000)}s from now. That is a deadline, not a token limit; the harness sends checkpoint messages at ${Math.round(softAt * 100)}% and ${Math.round(hardAt * 100)}% and expects you to converge, then wrap up.
- Deliver usable partial work rather than a perfect full one. Write results to the filesystem as you go: files are the durable record, your final message is only the report.
- Close your final message with this block, filled in honestly (it is parsed by the caller):
== HANDOFF ==
STATUS: completed | partial
REMAINING: <what is still missing, or "none">
RESUME_FROM: <the exact next action, file, offset or batch to continue from, or "none">
== END HANDOFF ==
${resume}
TASK
`
}

const STEER = {
  soft: percent => `[task-delegate] ${percent}% of your wall-clock budget is gone. Converge now: finish the current line of work, write it to disk, and stop exploring alternatives. A usable partial result beats a perfect unfinished one.`,
  hard: percent => `[task-delegate] ${percent}% of your budget is gone. Stop exploring entirely. Finish the deliverable and answer within your next one or two steps. Anything unfinished goes into the HANDOFF block.`,
  final: () => '[task-delegate] Budget exhausted. Do not call any more tools. Reply in this turn with: what is done, what is missing, and the HANDOFF block. Nothing else.',
  steps: limit => `[task-delegate] You have used ${limit} steps. Stop expanding scope: converge on the deliverable, then answer.`,
}

function classify(stopReason, interrupted, handoff) {
  if (interrupted) return 'partial-deadline'
  switch (stopReason) {
    case 'completed':
      return handoff?.status === 'partial' ? 'partial-reported' : 'completed'
    case 'max-tokens':
      // A closed HANDOFF block means the child finished reporting even though the
      // last step hit the ceiling; reporting partial would make callers re-dispatch
      // a task that is actually done.
      return handoff?.closed === true && handoff?.status !== 'partial' ? 'completed' : 'partial-truncated'
    case 'refusal':
      return 'declined'
    case 'aborted':
      return 'stopped'
    case 'error':
      return 'failed'
    default:
      return 'unknown'
  }
}

const NEXT = {
  completed: 'Accept the closing text as the result.',
  'partial-reported': 'The child reported its own work as incomplete. Treat the closing text as partial and read handoff.resume_from before accepting it.',
  'partial-truncated': 'The child hit the per-request output limit, so its closing text is cut. The work is NOT finished: resume it (send_message to the child) or delegate again with resume_from.',
  'partial-deadline': 'The wall-clock budget ran out. The child was told to wrap up and then stopped; what you have is partial. Resume from handoff.resume_from or accept it explicitly.',
  failed: 'The child failed before finishing. Do not assume its work landed; check what exists before re-delegating.',
  declined: 'The child declined the task. Rephrase it or do it here.',
  stopped: 'The child was stopped before finishing; treat the output as partial.',
  unknown: 'The child ended in a way this plugin does not classify. Inspect the output and stopReason before trusting it.',
  running: 'The task is still running. Do not re-delegate it; wait with wait_task or end the turn and it will report.',
}

function buildEnvelope(fields) {
  const {
    tool, childId, childName, description, status, reason, elapsedMs, budgetMs,
    steps, steers, handoff, body, diagnostic, maxOutputChars, extra,
  } = fields
  const limit = typeof maxOutputChars === 'number' && maxOutputChars > 0 ? maxOutputChars : 12_000
  const lines = [
    `[${tool}] status=${status} reason=${reason} elapsed=${seconds(elapsedMs)} budget=${seconds(budgetMs)} steps=${steps} steers=${steers}`,
    `child=${childId} name=${childName} description="${description}"`,
  ]
  if (handoff === undefined) {
    lines.push('handoff.status=absent remaining="unknown" resume_from="unknown"')
  } else {
    lines.push(
      `handoff.status=${handoff.status ?? 'unknown'} remaining="${handoff.remaining ?? 'unknown'}" resume_from="${handoff.resumeFrom ?? 'unknown'}"`,
    )
  }
  lines.push(`NEXT: ${NEXT[status] ?? NEXT.unknown}`)
  if (extra !== undefined) lines.push(extra)
  if (diagnostic !== undefined && diagnostic !== '') lines.push(`DIAGNOSTIC: ${truncate(diagnostic, 2000)}`)
  lines.push('---')
  lines.push(body === '' ? '(no closing text)' : truncate(body, limit))
  return lines.join('\n')
}

async function disposeQuietly(ctx, activation) {
  try {
    await activation.dispose()
  } catch (error) {
    ctx.logger?.warn(`task-delegate: disposing subagent ${activation.childId} failed: ${String(error)}`)
  }
}

/**
 * Install the landing sequence for one run and return immediately.
 * Timers belong to the run, not to the tool call, so the delegating agent is
 * never blocked by them.
 */
function armRun(ctx, run, { softAt, hardAt, graceMs, budgetMs = run.budgetMs }) {
  const { activation, parent } = run
  const schedule = (delayMs, fn) => {
    const timer = setTimeout(fn, delayMs)
    run.timers.push(timer)
  }

  schedule(Math.floor(budgetMs * softAt), () => {
    if (run.settled !== undefined) return
    run.steers += 1
    void run.steer(STEER.soft(Math.round(softAt * 100)))
  })
  schedule(Math.floor(budgetMs * hardAt), () => {
    if (run.settled !== undefined) return
    run.steers += 1
    void run.steer(STEER.hard(Math.round(hardAt * 100)))
  })
  schedule(budgetMs, () => {
    if (run.settled !== undefined) return
    run.steers += 1
    void run.steer(STEER.final())
    schedule(graceMs, () => {
      if (run.settled !== undefined) return
      run.interrupted = true
      run.interrupt()
      // Give the interrupted child a moment to settle before declaring it done.
      schedule(Math.min(30_000, graceMs), () => {
        if (run.settled !== undefined) return
        finalize(ctx, run, { kind: 'stop', reason: 'deadline+grace' })
      })
    })
  })
}

/** Build the envelope, answer waiters or deliver, then dispose. */
function finalize(ctx, run, outcome) {
  if (run.settled !== undefined) return
  for (const timer of run.timers) clearTimeout(timer)
  run.timers.length = 0
  run.controller.abort()

  let envelope
  if (outcome.kind === 'error') {
    const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error)
    envelope = buildEnvelope({
      tool: run.tool,
      childId: run.activation.childId,
      childName: run.activation.name,
      description: run.description,
      status: 'failed',
      reason: 'error',
      elapsedMs: Date.now() - run.startedAt,
      budgetMs: run.budgetMs,
      steps: run.steps,
      steers: run.steers,
      diagnostic: message,
      body: '',
      maxOutputChars: run.maxOutputChars,
    })
  } else if (outcome.kind === 'stop') {
    envelope = buildEnvelope({
      tool: run.tool,
      childId: run.activation.childId,
      childName: run.activation.name,
      description: run.description,
      status: 'partial-deadline',
      reason: outcome.reason,
      elapsedMs: Date.now() - run.startedAt,
      budgetMs: run.budgetMs,
      steps: run.steps,
      steers: run.steers,
      body: '',
      maxOutputChars: run.maxOutputChars,
      extra: 'It did not answer inside the wrap-up grace and was interrupted; its output so far is in the child session.',
    })
  } else {
    const result = outcome.result
    const raw = run.overrideText ?? (run.fullText !== '' ? run.fullText : closingText(result.output))
    const parsed = parseHandoff(raw)
    const status = classify(result.stopReason, run.interrupted, parsed)
    const body = run.overrideText ?? parsed.body
    envelope = buildEnvelope({
      tool: run.tool,
      childId: run.activation.childId,
      childName: run.activation.name,
      description: run.description,
      status,
      reason: result.stopReason,
      elapsedMs: Date.now() - run.startedAt,
      budgetMs: run.budgetMs,
      steps: run.steps,
      steers: run.steers,
      handoff: parsed.status === undefined && parsed.remaining === undefined && parsed.resumeFrom === undefined ? undefined : parsed,
      body,
      diagnostic: result.diagnostic,
      maxOutputChars: run.maxOutputChars,
      extra: status.startsWith('partial')
        ? `RESUME: send_message to child ${String(run.activation.childId)} to continue it, or call ${run.tool} again with resume_from="${parsed.resumeFrom ?? 'unknown'}".`
        : run.continuations > 0
          ? `CONTINUED: ${run.continuations} automatic continuation${run.continuations > 1 ? 's' : ''} merged; overlapping repeats were removed.`
          : undefined,
    })
  }

  run.settled = envelope
  const waiters = run.settleWaiters
  run.settleWaiters = []
  waiters.forEach(resolve => resolve(envelope))

  // Settlement notification is the subagent manager's job (`delivery: 'parent'`),
  // not a user-role message from this plugin: the runtime delivers it through
  // the same notice channel a background child uses.
  disposeQuietly(ctx, run.activation)
}

/**
 * Join a continuation's output to what came before, dropping a repeated
 * prefix: a model that restarts from the top must not duplicate finished work.
 * @param previous - text collected from earlier attempts.
 * @param next - text produced by the latest attempt.
 * @returns the merged text.
 */
function mergeAttempts(previous, next) {
  if (previous === '') return next
  const trailing = next.split('\n')
  while (trailing.length > 0 && trailing[0].trim() === '') trailing.shift()
  const nextText = trailing.join('\n')
  if (nextText === '') return previous
  const before = previous.split('\n')
  const after = nextText.split('\n')
  const limit = Math.min(before.length, after.length, 400)
  for (let k = limit; k > 0; k -= 1) {
    let same = true
    for (let i = 0; i < k; i += 1) {
      if (before[before.length - k + i].trimEnd() !== after[i].trimEnd()) {
        same = false
        break
      }
    }
    if (same) {
      const remainder = after.slice(k)
      return remainder.length === 0 ? previous : `${previous}\n${remainder.join('\n')}`
    }
  }
  return `${previous}\n${nextText}`
}

/**
 * Inject one continuation into the child that was just cut. The stream observer
 * calls this while the turn is still open, so `inbox.nextStep` keeps the same
 * agent working instead of starting a new one.
 * @param ctx - plugin context for logging.
 * @param run - the live run whose child hit the per-request output limit.
 */
function requestContinuation(ctx, run) {
  if (run.awaitingTurn || run.cancelled || run.signal.aborted || run.interrupted) return
  if (run.continuations >= run.maxContinuations) return
  if (Date.now() >= run.deadline - 5_000) return
  run.continuations += 1
  run.awaitingTurn = true
  run.subagents.sendMessage(run.parent, run.activation.childId, [{ type: 'text', text: 'continue' }], {
    signal: run.signal,
  }).catch((error) => {
    run.awaitingTurn = false
    ctx.logger?.warn(`task-delegate: continuing ${String(run.childId)} failed: ${String(error)}`)
  })
}
/**
 * Run one contract child to settlement and resolve with its envelope text.
 * The workflow tool awaits each child, so unlike `subagent_task` there is no
 * registry and no later delivery: the script holds the only handle.
 * @param options - child task, budget, and the owner's cancellation signal.
 * @returns the envelope text the script branches on.
 */
async function runContractChild(options) {
  const {
    ctx, subagents, parent, provider, description, budgetMs, signal,
    softAt, hardAt, graceMs, maxOutputChars, tool, agentOptions, outputSchema, name, cwd, sandbox,
  } = options
  const childPreset = typeof options.presetFor === 'function' ? options.presetFor(parent) : undefined
  // Only a requested sandbox needs a reserved id so the mode event can be
  // matched to this child; otherwise the runtime generates the id as before.
  const reservedChildId = sandbox === undefined ? undefined : randomUUID()
  const releaseSandbox = reservedChildId === undefined ? () => {} : reserveChildSandbox(ctx, reservedChildId, sandbox)
  const mergedAgentOptions = agentOptions === undefined ? undefined : { ...agentOptions }
  const maxDepth = typeof subagents.resolveMaxDepth === 'function' ? subagents.resolveMaxDepth() : undefined
  const prompt = `${contractText({ budgetMs, softAt, hardAt })}${options.prompt}`
  const startedAt = Date.now()

  let childId
  // Same-child continuation for workflow agents: watch this child's stream and
  // inject `continue` while its turn is still open, so the retry happens in the
  // child that already holds the task instead of a fresh one.
  const parts = []
  let awaitingTurn = false
  let continuationCount = 0
  const maxContinuationsForChild = typeof options.maxContinuations === 'number' ? options.maxContinuations : 0
  const offStream = ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (childId === undefined || String(agent?.id ?? '') !== String(childId)) return
    if (frame?.type === 'start') {
      awaitingTurn = false
      return
    }
    if (frame?.type !== 'chunk' || frame.chunk?.type !== 'finish') return
    if (frame.chunk.reason?.kind !== 'max-tokens') return
    if (awaitingTurn || continuationCount >= maxContinuationsForChild || signal.aborted) return
    continuationCount += 1
    awaitingTurn = true
    options.onContinue?.(continuationCount)
    void subagents.sendMessage(parent, childId, [{ type: 'text', text: 'continue' }], { signal })
      .catch((error) => {
        awaitingTurn = false
        ctx.logger?.warn(`task-delegate: continuing ${String(childId)} failed: ${String(error)}`)
      })
  })
  const offSession = ctx.on('session/event', (session, event) => {
    if (childId === undefined || String(session.id) !== String(childId)) return
    if (event.type !== 'assistant/message') return
    const chunk = closingText(event.data?.message?.content ?? [])
    if (chunk !== '') parts.push(chunk)
  })
  let activation
  try {
    activation = await startActivationWithName(subagents, {
      provider,
      label: description,
      ...name === undefined ? {} : { name },
      ...reservedChildId === undefined ? {} : { childId: reservedChildId },
      ...cwd === undefined ? {} : { cwd },
      prompt: [{ type: 'text', text: prompt }],
      parent,
      ...childPreset === undefined ? {} : { agentPreset: childPreset },
      ...maxDepth === undefined ? {} : { maxDepth },
      signal,
      delivery: 'caller',
      ...mergedAgentOptions === undefined ? {} : { agentOptions: mergedAgentOptions },
      ...outputSchema === undefined ? {} : { outputSchema },
    })
    releaseSandbox()
  } catch (error) {
    releaseSandbox()
    offStream()
    offSession()
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`could not start a workflow agent: ${message}`)
  }

  childId = String(activation.childId)

  const controller = new AbortController()
  let steers = 0
  let interrupted = false
  const steer = async (text) => {
    try {
      await subagents.sendMessage(parent, activation.childId, [{ type: 'text', text }], {
        signal: controller.signal,
      })
    } catch (error) {
      ctx.logger?.warn(`task-delegate: steering ${activation.childId} failed: ${String(error)}`)
    }
  }
  const timers = []
  const later = (delayMs, fn) => timers.push(setTimeout(fn, delayMs))
  later(Math.floor(budgetMs * softAt), () => {
    steers += 1
    void steer(STEER.soft(Math.round(softAt * 100)))
  })
  later(Math.floor(budgetMs * hardAt), () => {
    steers += 1
    void steer(STEER.hard(Math.round(hardAt * 100)))
  })
  later(budgetMs, () => {
    steers += 1
    void steer(STEER.final())
    later(graceMs, () => {
      interrupted = true
      try {
        subagents.interrupt(activation.childId, { kind: 'ancestor', agent: parent })
      } catch (error) {
        ctx.logger?.warn(`task-delegate: interrupting ${activation.childId} failed: ${String(error)}`)
      }
    })
  })


  try {
    const outcome = await new Promise((resolve) => {
      activation.result.then(
        result => resolve({ kind: 'result', result }),
        error => resolve({ kind: 'error', error }),
      )
      if (signal.aborted) resolve({ kind: 'aborted' })
      else signal.addEventListener('abort', () => resolve({ kind: 'aborted' }), { once: true })
    })

    if (outcome.kind === 'aborted') throw new Error('workflow cancelled (the calling turn was aborted or the workflow was stopped)')
    if (outcome.kind === 'error') {
      const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error)
      throw new Error(`workflow agent failed: ${message}`)
    }

    const mergedText = parts.length === 0
      ? closingText(outcome.result.output)
      : parts.reduce((acc, current) => mergeAttempts(acc, current))
    const parsed = parseHandoff(mergedText)
    const status = classify(outcome.result.stopReason, interrupted, parsed)
    const envelope = buildEnvelope({
      tool,
      childId: activation.childId,
      childName: activation.name,
      description,
      status,
      reason: outcome.result.stopReason,
      elapsedMs: Date.now() - startedAt,
      budgetMs,
      steps: 0,
      steers,
      handoff: parsed.status === undefined && parsed.remaining === undefined && parsed.resumeFrom === undefined ? undefined : parsed,
      body: parsed.body,
      diagnostic: outcome.result.diagnostic,
      maxOutputChars,
    })
    if (outcome.result.structured === undefined) return envelope
    let structured
    try {
      structured = JSON.stringify(outcome.result.structured) ?? 'null'
    } catch {
      structured = '"<unserializable>"'
    }
    return `${envelope}\n--- structured ---\n${truncate(structured, 4000)}`
  } finally {
    for (const timer of timers) clearTimeout(timer)
    offStream()
    offSession()
    controller.abort()
    await disposeQuietly(ctx, activation)
  }
}

/**
 * Execute one workflow script with the built-in hook surface, routing every
 * `agent()` through the task contract so each child carries an explicit
 * wall-clock budget instead of running under the provider's ceiling alone.
 * @param options - script, per-child default budget, and shared execution limits.
 * @returns the script's value plus a short phase log.
 */
async function runWorkflow(options) {
  const {
    ctx, subagents, parent, script, args, budgetMs, concurrency, maxAgents, signal,
    provider, softAt, hardAt, graceMs, maxOutputChars, tool, onEvent = () => {},
    maxContinuations = 0, presetFor, workflowSandbox, workflowCwd,
    compiledScript, scriptName,
  } = options
  const started = { count: 0 }
  const logs = []
  let active = 0
  const queue = []
  const acquire = () => new Promise((resolve) => {
    if (active < concurrency) {
      active += 1
      resolve()
      return
    }
    queue.push(resolve)
  })
  const release = () => {
    active -= 1
    const next = queue.shift()
    if (next !== undefined) {
      active += 1
      next()
    }
  }

  const hooks = {
    args,
    // Parse helpers so scripts never regex a child's prose: every agent result is
    // an envelope, and these tolerate output whose header is malformed.
    statusOf: (text) => {
      const match = /^\[[^\]]*\]\s+status=(\S+)/m.exec(String(text))
      return match?.[1] ?? 'unknown'
    },
    bodyOf: (text) => {
      const value = String(text)
      const marker = value.indexOf('\n---\n')
      if (marker >= 0) return value.slice(marker + 5)
      const line = value.indexOf('\n')
      return line >= 0 && /^\[[^\]]*\]\s+status=/.test(value) ? value.slice(line + 1) : value
    },
    handoffOf: (text) => {
      const value = String(text)
      const match = value.indexOf('\n---\n')
      const body = match >= 0 ? value.slice(match + 5) : value
      const parsed = parseHandoff(body)
      return {
        status: parsed.status ?? 'absent',
        remaining: parsed.remaining ?? 'unknown',
        resumeFrom: parsed.resumeFrom ?? 'unknown',
      }
    },
    log: (message) => {
      const line = String(message).slice(0, 500)
      logs.push(line)
      onEvent(line)
    },
    phase: (title) => {
      const line = `# ${String(title).slice(0, 200)}`
      logs.push(line)
      onEvent(line)
    },
    agent: async (prompt, opts) => {
      if (typeof prompt !== 'string' || prompt.trim() === '') {
        throw new Error('agent() requires a non-empty prompt string')
      }
      if (started.count >= maxAgents) {
        throw new Error(maxAgents >= MAX_WORKFLOW_AGENTS
          ? `this workflow already started ${maxAgents} agents, the single-workflow maximum; split the work into multiple workflows`
          : `this workflow already started ${maxAgents} agents; raise max_agents (up to ${MAX_WORKFLOW_AGENTS}) to allow more`)
      }
      if (signal?.aborted) throw new Error('workflow cancelled')
      started.count += 1
      const ordinal = started.count
      const childBudget = numberOption(opts?.budget_ms, budgetMs, DEFAULTS.minTimeBudgetMs, DEFAULTS.maxTimeBudgetMs)
      const childProvider = nameOption(opts?.provider, undefined)
      const childModel = typeof opts?.model === 'string' && opts.model.trim() !== '' ? opts.model.trim() : undefined
      if ((childProvider === undefined) !== (childModel === undefined)) {
        throw new Error('agent() needs both `provider` and `model`, or neither')
      }
      // `label` is the built-in workflow's option name; accepting it here keeps
      // scripted fan-out from falling back to a 48-character prompt first line.
      const description = nameOption(opts?.description, nameOption(opts?.label, firstLine(prompt)))
      // Same `name` rules as the built-in subagent tool: lower-case letters,
      // digits and hyphens, starting with a letter, at most 32 characters.
      const childName = nameOption(opts?.name, undefined)
      const childSandbox = sandboxOption(opts?.sandbox, workflowSandbox)
      const childCwd = nameOption(opts?.cwd, workflowCwd)
      await acquire()
      const note = (line) => {
        logs.push(line)
        onEvent(line)
      }
      note(`agent ${ordinal} started: ${description}`)
      try {
        // One child only: a per-request cut is continued inside its own turn by
        // the stream observer in runContractChild, never by a replacement child.
        const envelope = await runContractChild({
          ctx,
          subagents,
          parent,
          provider,
          tool,
          prompt,
          description,
          ...childName === undefined ? {} : { name: childName },
          ...childSandbox === undefined ? {} : { sandbox: childSandbox },
          ...childCwd === undefined ? {} : { cwd: childCwd },
          budgetMs: childBudget,
          signal,
          softAt,
          hardAt,
          graceMs,
          maxOutputChars,
          maxContinuations,
          onContinue: (attempt) => note(`agent ${ordinal} hit the output limit — continuing in place (attempt ${attempt})`),
          agentOptions: childProvider === undefined ? undefined : { provider: childProvider, model: childModel },
          outputSchema: opts?.schema,
          presetFor,
        })
        const header = envelope.split('\n')[0] ?? ''
        note(/^\[[^\]]*\]\s+status=/.test(header)
          ? `agent ${ordinal} ${header}`
          : `agent ${ordinal} returned non-envelope output: ${header.slice(0, 120) || '(empty)'}`)
        return envelope
      } catch (error) {
        note(`agent ${ordinal} failed: ${error instanceof Error ? error.message : String(error)}`)
        throw error
      } finally {
        release()
      }
    },
    parallel: (thunks) => Promise.all(
      (Array.isArray(thunks) ? thunks : []).map((thunk, index) => Promise.resolve().then(thunk).catch((error) => {
        // Same result shape as the built-in workflow (a failed thunk becomes null),
        // but the reason is logged so a later null dereference can be explained.
        const message = errorInfo(error).message
        logs.push(`parallel item ${index + 1} failed: ${message}`)
        onEvent(`parallel item ${index + 1} failed: ${message}`)
        return null
      })),
    ),
    pipeline: async (items, ...stages) => Promise.all(
      (Array.isArray(items) ? items : []).map(async (item, index) => {
        let previous = item
        for (const stage of stages) previous = await stage(previous, item, index)
        return previous
      }),
    ),
  }

  const context = createContext({
    ...hooks,
    JSON,
    Math,
    console: { log: hooks.log, error: hooks.log, warn: hooks.log },
    setTimeout: undefined,
    setInterval: undefined,
  })
  const filename = scriptName ?? workflowScriptName('workflow')
  let compiled = compiledScript
  if (compiled === undefined) {
    try {
      compiled = compileWorkflowScript(script, filename)
    } catch (error) {
      throw new Error(formatWorkflowScriptError(error, filename, script))
    }
  }
  let value
  try {
    value = await compiled.runInContext(context, { displayErrors: true, timeout: 2_147_483_647 })
  } catch (error) {
    const detail = formatWorkflowScriptError(error, filename, script)
    const tail = logs.slice(-12)
    throw new Error(tail.length === 0 ? detail : `${detail}\n--- last log lines ---\n${tail.join('\n')}`)
  }
  return { value, logs, agents: started.count }
}

export function apply(ctx, config = {}) {
  const providerName = nameOption(config.provider, DEFAULTS.provider)
  // A child preset decides which tools a delegated child carries. Children used
  // to inherit the parent's preset, so a heavy interactive preset (skills, web,
  // jobs, goal, subagent, workflow) was re-sent on every child request.
  const agentPreset = typeof config.agentPreset === 'string' && config.agentPreset.trim() !== ''
    ? config.agentPreset.trim()
    : undefined
  const childPresets = config.childPresets !== null && typeof config.childPresets === 'object'
    ? Object.fromEntries(Object.entries(config.childPresets)
      .filter(([parentId, childId]) => typeof parentId === 'string' && typeof childId === 'string' && childId.trim() !== ''))
    : {}
  /** Preset the child of this parent should compose, or undefined to inherit. */
  const presetFor = (parent) => {
    const parentPreset = parentPresetOf(parent)
    if (parentPreset !== undefined && childPresets[parentPreset] !== undefined) return childPresets[parentPreset]
    return agentPreset
  }
  const toolName = nameOption(config.toolName, DEFAULTS.toolName)
  const waitToolName = nameOption(config.waitToolName, DEFAULTS.waitToolName)
  const workflowToolName = nameOption(config.workflowToolName, DEFAULTS.workflowToolName)
  const modelsToolName = nameOption(config.modelsToolName, DEFAULTS.modelsToolName)
  const workflowConcurrency = numberOption(config.workflowConcurrency, DEFAULTS.workflowConcurrency, 1, 16)
  const maxWorkflowAgents = numberOption(config.maxWorkflowAgents, DEFAULTS.maxWorkflowAgents, 1, MAX_WORKFLOW_AGENTS)
  const maxContinuations = numberOption(config.maxContinuations, DEFAULTS.maxContinuations, 0, 10)
  const minTimeBudgetMs = numberOption(config.minTimeBudgetMs, DEFAULTS.minTimeBudgetMs, 1_000, DEFAULTS.maxTimeBudgetMs)
  const timeBudgetMs = numberOption(config.timeBudgetMs, DEFAULTS.timeBudgetMs, minTimeBudgetMs, DEFAULTS.maxTimeBudgetMs)
  const graceMs = numberOption(config.graceMs, DEFAULTS.graceMs, DEFAULTS.minGraceMs, DEFAULTS.maxGraceMs)
  const softAt = ratioOption(config.softAt, DEFAULTS.softAt)
  const hardAt = ratioOption(config.hardAt, DEFAULTS.hardAt)
  const maxSteps = numberOption(config.maxSteps, DEFAULTS.maxSteps, 0, 100_000)
  const maxOutputChars = numberOption(config.maxOutputChars, DEFAULTS.maxOutputChars, 1_000, 200_000)
  const promptSection = booleanOption(config.promptSection, DEFAULTS.promptSection)
  const denyBuiltinSubagent = booleanOption(config.denyBuiltinSubagent, DEFAULTS.denyBuiltinSubagent)

  /** Live and settled runs, keyed by child session id. */
  const runs = new Map()
  /** Active workflow jobs: label → abort. Populated by the workflow tool. */
  const workflowStops = new Map()

  ctx.effect(() => {
    const off = ctx.on('session/event', (session, event) => {
      const run = runs.get(String(session.id))
      if (run === undefined || run.settled !== undefined) return
      if (event.type === 'step/start') {
        run.steps += 1
        if (maxSteps <= 0 || run.warnedSteps || run.steps < maxSteps) return
        run.warnedSteps = true
        run.steers += 1
        void run.steer(STEER.steps(maxSteps))
        return
      }
      if (event.type === 'assistant/message') {
        const chunk = closingText(event.data?.message?.content ?? [])
        if (chunk !== '') run.fullText = run.fullText === '' ? chunk : `${run.fullText}\n${chunk}`
        return
      }
      if (event.type === 'turn/end' && run.awaitingTurn) {
        // The turn ended before the injected continuation ran: stop waiting, so a
        // later cut in this run can still request one.
        run.awaitingTurn = false
      }
    })
    return () => {
      off()
      runs.clear()
    }
  }, 'task-delegate: step guard')

    ctx.effect(() => ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const run = runs.get(String(agent?.id ?? ''))
    if (run === undefined || run.settled !== undefined) return
    // A new step's stream means the injected continuation was picked up.
    if (frame?.type === 'start') {
      run.awaitingTurn = false
      return
    }
    if (frame?.type !== 'chunk' || frame.chunk?.type !== 'finish') return
    if (frame.chunk.reason?.kind !== 'max-tokens') return
    requestContinuation(ctx, run)
  }), 'task-delegate: stream continuation')

  if (denyBuiltinSubagent) {

  ctx.effect(() => ctx.on('tools/pre-execute', (exec, next) => {
      if (!BUILTIN_DELEGATION_TOOLS.includes(exec.name)) return next()
      ctx.logger?.info(`task-delegate: refused ${exec.name}; delegation goes through ${toolName}`)
      return Promise.resolve({
        kind: 'deny',
        reason: `\`${exec.name}\` is disabled in this profile. Delegate with \`${toolName}\` instead: it starts the task immediately, carries a wall-clock budget, checkpoint messages and a HANDOFF block, and returns a status line you can act on. `
          + `If you genuinely need the built-in fire-and-forget behaviour, say so in your reply; the user can re-enable \`${exec.name}\`.`,
      })
    }), 'task-delegate: deny built-in delegation')
  }

  ctx.inject(['tools', 'subagents'], (scope) => {
    const subagents = scope.subagents

    scope.effect(() => scope.tools.register({
      name: toolName,
      description: 'Start ONE delegated task (not one action) and return immediately. '
        + 'The task runs under a wall-clock budget; the child receives checkpoint orders at 70% / 90% / 100% and must close with a HANDOFF block (REMAINING / RESUME_FROM). '
        + 'It does NOT block you: join it later with `' + waitToolName + '` when you need the result now, or end your turn and let the runtime deliver its completion notice. '
        + 'Use `subagent` only for work you never intend to collect in this turn. '
        + `When a task settles its envelope starts with status= (completed / partial-reported / partial-truncated / partial-deadline / failed / declined). Any partial-* means the work is NOT finished: resume it or re-delegate with resume_from; never present partial work as done.`,
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          prompt: {
            type: 'string',
            description: 'Complete, self-contained task. The subagent does not see this conversation: include the goal, the inputs, the output shape, paths, and what "done" means.',
          },
          description: {
            type: 'string',
            description: 'Short name for the task list: 3-6 words, action + object, e.g. "review dia46 scenes 1-18". Do not paste the prompt\'s first sentence. Omitting it falls back to the prompt\'s first line, which reads badly for long prompts.',
          },
          label: {
            type: 'string',
            description: 'Alias of `description`, kept for compatibility.',
          },
          name: {
            type: 'string',
            description: 'Optional child name, unique among your subagents: lower-case letters, digits and hyphens, starting with a letter, at most 32 characters; `lead` is reserved. Omitted names default to agent-1, agent-2, ... A name already used by any child you created before (finished or cancelled included) is suffixed -2, -3, ... automatically.',
          },
          cwd: {
            type: 'string',
            description: 'Initial child working directory; relative paths use your current directory. Omitted inherits yours. Under workspace-write this directory is the child\'s write boundary.',
          },
          sandbox: {
            type: 'string',
            enum: ['read-only', 'workspace-write', 'danger-full-access'],
            description: 'Sandbox mode for the child session: read-only refuses all writes, workspace-write allows writes only under the child\'s cwd, danger-full-access removes the fence. Only writes are fenced — reads stay unrestricted. Omitted inherits your session\'s mode.',
          },
          time_budget_ms: {
            type: 'integer',
            description: `Wall-clock budget for this task in milliseconds (default ${timeBudgetMs}). The child gets the same number in its contract, so it can pace itself.`,
          },
          resume_from: {
            type: 'string',
            description: 'RESUME_FROM of a previous attempt. Pass it when re-delegating an unfinished task so the new child continues instead of redoing the work.',
          },
          remaining: {
            type: 'string',
            description: 'REMAINING of a previous attempt, quoted back to the new child.',
          },
          provider: {
            type: 'string',
            description: `Child LLM provider id; requires \`model\`. Call \`${modelsToolName}\` for the live provider/model ids registered in this DSH runtime. Omit to inherit your route.`,
          },
          model: {
            type: 'string',
            description: `Model id within \`provider\` (see \`${modelsToolName}\`); requires \`provider\`.`,
          },
        },
        required: ['prompt'],
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const parent = exec.agent
        if (parent === undefined) throw new Error(`${toolName} requires a calling agent (exec.agent was undefined)`)
        const task = typeof args?.prompt === 'string' ? args.prompt.trim() : ''
        if (task === '') throw new Error('prompt must be a non-empty string')
        if (subagents.getProvider(providerName) === undefined) {
          throw new Error(`subagent provider "${providerName}" is not registered; cannot delegate`)
        }

        const budgetMs = numberOption(args?.time_budget_ms, timeBudgetMs, minTimeBudgetMs, DEFAULTS.maxTimeBudgetMs)
        const description = nameOption(args?.description, nameOption(args?.label, firstLine(task))).slice(0, 80)
        const resumeFrom = typeof args?.resume_from === 'string' && args.resume_from.trim() !== '' ? args.resume_from.trim() : undefined
        const remaining = typeof args?.remaining === 'string' && args.remaining.trim() !== '' ? args.remaining.trim() : undefined
        const childProvider = nameOption(args?.provider, undefined)
        const childModel = typeof args?.model === 'string' && args.model.trim() !== '' ? args.model.trim() : undefined
        if ((childProvider === undefined) !== (childModel === undefined)) {
          throw new Error('provider and model must be given together, or neither')
        }
        const childAgentOptions = childProvider === undefined
          ? undefined
          : { provider: childProvider, model: childModel }
        const maxDepth = subagents.resolveMaxDepth()
        const childPreset = presetFor(parent)
        const childName = nameOption(args?.name, undefined)
        const childSandbox = sandboxOption(args?.sandbox, undefined)
        const childCwd = nameOption(args?.cwd, undefined)
        const reservedChildId = childSandbox === undefined ? undefined : randomUUID()
        const releaseSandbox = reservedChildId === undefined ? () => {} : reserveChildSandbox(ctx, reservedChildId, childSandbox)
        const prompt = `${contractText({ budgetMs, softAt, hardAt, resumeFrom, remaining })}${task}`

        let activation
        try {
          activation = await startActivationWithName(subagents, {
            provider: providerName,
            label: description,
            ...childName === undefined ? {} : { name: childName },
            ...reservedChildId === undefined ? {} : { childId: reservedChildId },
            ...childCwd === undefined ? {} : { cwd: childCwd },
            prompt: [{ type: 'text', text: prompt }],
            parent,
            ...childPreset === undefined ? {} : { agentPreset: childPreset },
            ...maxDepth === undefined ? {} : { maxDepth },
            signal: exec.signal,
            // The manager owns the completion notice (a subagent notice, not a
            // user message). wait_task only adds an explicit join.
            delivery: 'parent',
            ...childAgentOptions === undefined ? {} : { agentOptions: childAgentOptions },
          })
          releaseSandbox()
        } catch (error) {
          releaseSandbox()
          const message = error instanceof Error ? error.message : String(error.message ?? error)
          throw new Error(`could not start the delegated task: ${message}`)
        }

        const controller = new AbortController()
        const run = {
          tool: toolName,
          parent,
          activation,
          childId: String(activation.childId),
          description,
          budgetMs,
          maxOutputChars,
          subagents,
          provider: providerName,
          signal: exec.signal,
          task,
          agentOptions: childAgentOptions,
          names: [activation.name],
          softAt,
          hardAt,
          graceMs,
          maxContinuations,
          continuations: 0,
          bodies: [],
          fullText: '',
          cancelled: false,
          awaitingTurn: false,
          turnText: '',
          overrideText: undefined,
          deadline: Date.now() + budgetMs,
          startedAt: Date.now(),
          steps: 0,
          steers: 0,
          warnedSteps: false,
          interrupted: false,
          settleWaiters: [],
          settled: undefined,
          timers: [],
          controller,
          interrupt: () => {
            // Cancel first, then drop queued input: an interrupt preserves
            // unclaimed inbox work, so a queued continuation would revive the
            // child right after the operator stopped it.
            try {
              ctx.get('agents')?.get(activation.childId)?.inbox?.clear?.()
            } catch (error) {
              ctx.logger?.warn(`task-delegate: clearing inbox of ${activation.childId} failed: ${String(error)}`)
            }
            try {
              subagents.interrupt(activation.childId, { kind: 'ancestor', agent: parent })
            } catch (error) {
              ctx.logger?.warn(`task-delegate: interrupting ${activation.childId} failed: ${String(error)}`)
            }
          },
          steer: async (text) => {
            try {
              await subagents.sendMessage(parent, activation.childId, [{ type: 'text', text }], {
                signal: controller.signal,
              })
            } catch (error) {
              ctx.logger?.warn(`task-delegate: steering ${activation.childId} failed: ${String(error)}`)
            }
          },
        }
        runs.set(String(activation.childId), run)

        // A user stop or a turn cancellation ends the whole task: mark it so no
        // continuation can restart work the operator stopped.
        if (exec.signal.aborted) run.cancelled = true
        else exec.signal.addEventListener('abort', () => {
          run.cancelled = true
          run.interrupt()
        }, { once: true })

        activation.result.then(
          result => finalize(ctx, run, { kind: 'result', result }),
          error => finalize(ctx, run, { kind: 'error', error }),
        )
        armRun(ctx, run, { softAt, hardAt, graceMs })

        const text = `started task ${activation.name} (${String(activation.childId)}) — budget ${seconds(budgetMs)}, description "${description}".\n`
          + `It runs in the background. Call ${waitToolName} with name="${activation.name}" when you need the result in this turn; otherwise end the turn and the runtime delivers its completion notice.`
        return text
      },
    }), 'task-delegate: tool')

    scope.effect(() => scope.tools.register({
      name: waitToolName,
      description: 'Wait for a task started by ' + toolName + ' (or the next one to finish) and return its envelope. '
        + 'Blocks only this call, up to timeout_ms; timing out means "still running" and the task is never cancelled. '
        + 'Returns the same status line as the follow-up message, so it is safe to call again after a timeout.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: {
            type: 'string',
            description: 'Task name (`agent-N`) or the child session id returned by ' + toolName + '. Omit to wait for your next running task to settle.',
          },
          timeout_ms: {
            type: 'integer',
            description: 'How long to block before reporting it as still running. Default 120000.',
          },
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const parent = exec.agent
        if (parent === undefined) throw new Error(`${waitToolName} requires a calling agent (exec.agent was undefined)`)
        const wanted = typeof args?.name === 'string' && args.name.trim() !== '' ? args.name.trim() : undefined
        const timeoutMs = numberOption(args?.timeout_ms, 120_000, 1_000, 3_600_000)

        const mine = [...runs.values()].filter(run => run.parent.id === parent.id)
        const target = wanted === undefined
          ? mine.find(run => run.settled === undefined)
          : mine.find(run => (Array.isArray(run.names) && run.names.includes(wanted))
            || run.activation.name === wanted
            || String(run.activation.childId) === wanted
            || run.childId === wanted)

        if (wanted !== undefined && target === undefined) {
          return `${waitToolName}: no task named "${wanted}" belongs to you. Running tasks: ${mine.filter(r => r.settled === undefined).map(r => r.activation.name).join(', ') || '(none)'}.`
        }
        if (target === undefined) return `${waitToolName}: you have no running task to wait for.`

        if (target.settled !== undefined) return target.settled

        let resolver
        const settle = new Promise((resolve) => {
          resolver = resolve
          target.settleWaiters.push(resolve)
        })
        const drop = () => {
          const index = target.settleWaiters.indexOf(resolver)
          if (index >= 0) target.settleWaiters.splice(index, 1)
        }
        let timer
        const timeout = new Promise((resolve) => {
          const ceiling = Math.max(1, target.budgetMs + graceMs + 30_000 - (Date.now() - target.startedAt))
          timer = setTimeout(() => resolve(undefined), Math.min(timeoutMs, ceiling))
        })
        const abort = new Promise((resolve) => {
          if (exec.signal.aborted) resolve(undefined)
          else exec.signal.addEventListener('abort', () => resolve(undefined), { once: true })
        })

        const settled = await Promise.race([settle, timeout, abort])
        clearTimeout(timer)
        if (typeof settled === 'string') {
          drop()
          return settled
        }

        drop()
        const used = Date.now() - target.startedAt
        return `${waitToolName}: task ${target.activation.name} is still running (${seconds(used)} of ${seconds(target.budgetMs)} budget used, steps=${target.steps}, steers=${target.steers}). It was NOT cancelled: end your turn and the runtime delivers its completion notice, or wait again later. Do not start a duplicate task.`
      },
    }), 'task-delegate: wait tool')

    scope.effect(() => scope.tools.register({
      name: 'stop_task',
      description: 'Stop work started by this plugin: subagent_task runs and task_workflow jobs. '
        + 'Omit `name` to stop everything this plugin owns right now. Each stopped child also has its queued input cleared, so a pending auto-continue cannot revive it.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: {
            type: 'string',
            description: 'Task name (`agent-N`), child session id, task description, or workflow label. Omit to stop everything.',
          },
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        const wanted = typeof args?.name === 'string' && args.name.trim() !== '' ? args.name.trim() : undefined
        const stopped = []
        for (const run of runs.values()) {
          if (run.settled !== undefined) continue
          if (wanted !== undefined
            && run.activation.name !== wanted
            && String(run.childId) !== wanted
            && run.description !== wanted) continue
          run.cancelled = true
          run.interrupt()
          stopped.push(`task ${run.activation.name} (${run.description})`)
        }
        for (const [label, stop] of workflowStops) {
          if (wanted !== undefined && label !== wanted) continue
          stop()
          stopped.push(`workflow ${label}`)
        }
        return stopped.length === 0 ? 'stop_task: nothing running that this plugin owns.' : `stop_task: stopped ${stopped.join(', ')}`
      },
    }), 'task-delegate: stop tool')

    scope.effect(() => scope.tools.register({
      name: workflowToolName,
      description: 'Run a workflow SCRIPT whose every `agent()` call is a task with an explicit wall-clock budget. '
        + 'Use this tool for scripted fan-out: `agent()` accepts { description, label, name, cwd, sandbox, budget_ms, provider, model, schema } here (provider+model together; schema returns a structured value; `label` is accepted as an alias of `description`; `name` is the child\'s short unique name — lower-case letters, digits and hyphens, at most 32 characters — and defaults to agent-N when omitted; a name already used by an earlier child of yours, finished or cancelled included, gets a -2, -3, ... suffix automatically; `cwd` is the child\'s workspace and, under workspace-write, its write boundary; `sandbox` is read-only | workspace-write | danger-full-access and only fences writes — reads stay unrestricted), and every child composes the preset chosen for it (childPresets) instead of inheriting yours — the built-in `workflow` tool has a different option set and can do neither. '
        + `Call \`${modelsToolName}\` when you need the provider/model ids for a specific model (for example a local Qwen4); it lists the routes registered in this DSH runtime. `
        + 'Always pass a short `description` (3-6 words, action + object, e.g. "review dia46 scenes 1-18"): it is the child\'s task-list name, and omitting it falls back to the prompt\'s first line. '
        + '`phase(title)`, `log(message)`, `args`, `parallel(thunks)`, `pipeline(items, ...stages)`. '
        + '`parallel(thunks)` awaits every thunk and resolves a failed one to `null` (its error is logged); check `null` before reading a result. '
        + 'Batch work must fan out — `await parallel(items.map(item => () => agent(promptFor(item))))` or `pipeline(items, ...stages)`; '
        + 'a `for (…) await agent(…)` loop runs strictly one agent at a time no matter what `concurrency` says. '
        + 'Each agent returns its task envelope (first line `[task_workflow] status=...`, then HANDOFF fields and the closing text); '
        + 'branch on that status instead of assuming success — partial-* means unfinished work. '
        + 'The script gets no filesystem, network, timers, or Node APIs: the agents do the work. '
        + 'One invocation registers ONE background task: every phase, agent start, and settlement streams into it as log lines.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          script: {
            type: 'string',
            description: 'JavaScript body with top-level await, evaluated with the hooks above. End with a `return` value; it is JSON-serialized into the result.',
          },
          budget_ms: {
            type: 'integer',
            description: `Default wall-clock budget for each agent (default ${timeBudgetMs}); an agent may override it with agent(prompt, { budget_ms }).`,
          },
          args: {
            type: 'object',
            additionalProperties: true,
            description: 'JSON input exposed to the script as `args`.',
          },
          description: {
            type: 'string',
            description: 'Label of the background task this invocation registers. Defaults to the first script line.',
          },
          wait: {
            type: 'boolean',
            description: 'Block this turn until the script finishes. Default false: the workflow runs as a background task and its result arrives as a completion notice.',
          },
          concurrency: {
            type: 'integer',
            description: `Maximum agents running at the same time (default ${workflowConcurrency}). It only binds agents started concurrently by \`parallel()\`/\`pipeline()\`; a sequential \`await\` loop stays one at a time. Before calling a local model, check that model service's parallel slots (for the local Basalt service, \`basalt_status\` reports \`maxRunning\`) and keep this at the slot count or the slot count + 1; anything beyond the slots waits server-side and slows every child.`,
          },
          max_agents: {
            type: 'integer',
            description: `Hard cap on how many agents this script may start (default ${maxWorkflowAgents}, maximum ${MAX_WORKFLOW_AGENTS}). A value above the maximum fails before the workflow starts.`,
          },
          cwd: {
            type: 'string',
            description: 'Default working directory for every child in this script; relative paths use your current directory. A child may override it with agent(prompt, { cwd }). Under workspace-write this directory is the write boundary.',
          },
          sandbox: {
            type: 'string',
            enum: ['read-only', 'workspace-write', 'danger-full-access'],
            description: 'Default sandbox mode for every child in this script; a child may override it with agent(prompt, { sandbox }). read-only refuses all writes, workspace-write allows writes only under the child\'s cwd, danger-full-access removes the fence. Reads are never restricted. Omitted inherits the parent session\'s mode.',
          },
        },
        required: ['script'],
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const parent = exec.agent
        if (parent === undefined) throw new Error(`${workflowToolName} requires a calling agent (exec.agent was undefined)`)
        const script = typeof args?.script === 'string' ? args.script.trim() : ''
        if (script === '') throw new Error('script must be a non-empty string')
        if (subagents.getProvider(providerName) === undefined) {
          throw new Error(`subagent provider "${providerName}" is not registered; cannot run a workflow`)
        }
        const budgetMs = numberOption(args?.budget_ms, timeBudgetMs, minTimeBudgetMs, DEFAULTS.maxTimeBudgetMs)
        const concurrency = numberOption(args?.concurrency, workflowConcurrency, 1, 16)
        const maxAgents = workflowAgentsOption(args?.max_agents, maxWorkflowAgents)
        const description = nameOption(args?.description, `workflow · ${firstLine(script)}`).slice(0, 80)
        const workflowSandbox = sandboxOption(args?.sandbox, undefined)
        const workflowCwd = nameOption(args?.cwd, undefined)
        // Parse before any background job exists: a script syntax error is the
        // caller's mistake and must come back in this tool result, not in a
        // failed job 0ms later, and with a line number rather than a bare vm
        // SyntaxError message.
        const scriptName = workflowScriptName(description)
        let compiledScript
        try {
          compiledScript = compileWorkflowScript(script, scriptName)
        } catch (error) {
          throw new Error(formatWorkflowScriptError(error, scriptName, script))
        }
        const startedAt = Date.now()
        const jobs = typeof ctx.get === 'function' ? ctx.get('jobs') : undefined
        const ownerSessionId = parent.session?.id
        const toolCall = exec.callId === undefined ? undefined : { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId }

        // Cancellation surface. In blocking mode the caller's turn signal also
        // cancels the script; in background mode the tool call returns at once
        // and its signal aborts immediately, so forwarding it would kill the
        // script after the first agent. Background runs stop only on `stop_task`
        // or the job's own cancel.
        const waitMode = args?.wait === true
        const workflowAbort = new AbortController()
        if (waitMode) {
          if (exec.signal.aborted) workflowAbort.abort()
          else exec.signal.addEventListener('abort', () => workflowAbort.abort(), { once: true })
        }
        workflowStops.set(description, () => workflowAbort.abort())

        const run = async (onEvent) => runWorkflow({
          ctx,
          subagents,
          parent,
          script,
          args: args?.args ?? {},
          budgetMs,
          concurrency,
          maxAgents,
          signal: workflowAbort.signal,
          provider: providerName,
          tool: workflowToolName,
          softAt,
          hardAt,
          graceMs,
          maxOutputChars,
          onEvent,
          maxContinuations,
          presetFor,
          workflowSandbox,
          workflowCwd,
          compiledScript,
          scriptName,
        })

        const summary = (result) => {
          let serialized
          try {
            serialized = JSON.stringify(result.value) ?? 'null'
          } catch {
            serialized = '"<unserializable>"'
          }
          const logTail = result.logs.slice(-40)
          return [
            `[${workflowToolName}] status=completed agents=${result.agents} elapsed=${seconds(Date.now() - startedAt)} budget_per_agent=${seconds(budgetMs)}`,
            '--- value ---',
            truncate(serialized, maxOutputChars),
            ...logTail.length === 0 ? [] : ['--- log ---', ...logTail.map(line => truncate(line, 400))],
          ].join('\n')
        }

        // One background job per invocation: the panel shows this workflow, and
        // every agent's progress streams into it as log lines.
        if (jobs !== undefined && ownerSessionId !== undefined) {
          let settle
          const settled = new Promise((resolve, reject) => { settle = { resolve, reject } })
          // Background runs never await this promise. Without a handler a rejected
          // background workflow becomes an unhandled rejection, which the host
          // treats as a fatal load failure and exits the app.
          settled.catch(() => {})
          let jobId
          try {
            jobId = jobs.start({
              kind: 'workflow',
              label: description,
              owner: ownerSessionId,
              ...toolCall === undefined ? {} : { toolCall },
              run(handle) {
                handle.updateProgress('starting')
                const work = (async () => {
                  try {
                    const result = await run(async (line) => {
                      handle.append(`${line}\n`, { channel: 'log' })
                      handle.updateProgress('running')
                    })
                    const text = summary(result)
                    handle.updateProgress(`agents ${result.agents}`)
                    settle.resolve(text)
                    return { status: 'completed', detail: `agents=${result.agents}`, result: text }
                  } catch (error) {
                    const message = error instanceof Error ? error.message : String(error)
                    handle.append(`error: ${message}\n`, { channel: 'stderr' })
                    settle.reject(error)
                    return { status: 'failed', detail: message.slice(0, 200) }
                  } finally {
                    workflowStops.delete(description)
                  }
                })()
                return { cancel: () => workflowAbort.abort(), done: work }
              },
            })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            ctx.logger?.warn(`task-delegate: workflow job registration failed (${message}); running without a job`)
            return summary(await run(() => {}))
          }
          if (!waitMode) {
            // Background by default: the job panel streams the phases, and the
            // completion notice carries the rendered value. Blocking the turn is
            // opt-in through `wait: true`.
            return `started background workflow "${description}" as ${String(jobId)} — phases and agents stream into the background-task panel; its result arrives as a completion notice. Do not start a duplicate workflow.`
          }
          try {
            return await settled
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            throw new Error(`${workflowToolName} failed after ${seconds(Date.now() - startedAt)}: ${message}`)
          }
        }

        try {
          return summary(await run(() => {}))
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          throw new Error(`${workflowToolName} failed after ${seconds(Date.now() - startedAt)}: ${message}`)
        }
      },
    }), 'task-delegate: workflow tool')
  })

  ctx.inject(['tools', 'llm'], (scope) => {
    const llm = scope.llm
    scope.effect(() => scope.tools.register({
      name: modelsToolName,
      description: `List the LLM provider ids and model ids currently registered in this DSH runtime. These are the exact values to pass as \`provider\` and \`model\` to \`${toolName}\` or \`${workflowToolName}\` when delegating to a specific model (for example a local Qwen4). Takes no arguments.`,
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      isConcurrencySafe: () => true,
      async execute() {
        return renderModelRoutes(llm)
      },
    }), 'task-delegate: model route discovery tool')
  })

  if (promptSection) {
    const sectionText = `## Delegated tasks\n\n${toolName} starts one TASK (not one action) and returns immediately; it never blocks you. `
      + `The task carries a wall-clock budget and a HANDOFF contract. Join it with \`${waitToolName}\` only when your next step needs the result now; otherwise end the turn and the runtime delivers its completion notice. `
      + 'Read the envelope\'s first line before anything else: status=completed is a result you may use; any partial-* status means the work is unfinished and you must resume it '
      + '(send_message to the child) or re-delegate with resume_from — never present partial work as done. '
      + `Call \`${modelsToolName}\` when you need provider/model ids for a child; it lists the LLM routes currently registered in this DSH runtime. `
      + 'Before calling a local model, check that model service\'s parallel slots (for the local Basalt service, `basalt_status` reports `maxRunning`) and set fan-out/concurrency to the slot count or the slot count + 1; work beyond the slots only queues server-side.'
    ctx.inject(['systemPrompt'], (scope) => {
      scope.effect(() => scope.systemPrompt.section({
        name: 'task-delegate',
        order: 9100,
        // An agent that cannot see this tool (a batch child whose preset masks
        // it) must not be told to call it: check the viewing scope, not the config.
        text: (context) => {
          const tools = ctx.get('tools')
          if (tools !== undefined && context?.scope !== undefined
            && tools.get(toolName, context.scope) === undefined) return ''
          return sectionText
        },
      }), 'task-delegate: prompt section')
    })
  }
}
