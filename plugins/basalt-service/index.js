/**
 * Host half of the basalt-service bundle: lifecycle tools for the local
 * Basalt OpenAI-compatible model server.
 *
 * The plugin owns at most one server at a time. Live state lives in module
 * scope; a small record under `<logDir>/current.json` lets a later Host process
 * recognise the service and stop it through the port owner. The log and the
 * endpoint record live beside it.
 *
 * Basalt exposes `/health` without authentication and flips `loaded` to true
 * after the weights and KV cache are ready. The plugin waits for that and then
 * exposes the stable endpoint. The API key is read from `apiKeyFile`, which is
 * the same file the DSH `BASALT_LOCAL_API_KEY` credential uses.
 *
 * @module @local/basalt-service
 */

import { execFile, spawn } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'basalt-service'

/** Services required before the tools can register. */
export const inject = ['tools']

/** Default Basalt folder; every child path can be overridden in config. */
const DEFAULT_ROOT = process.env.BASALT_SERVICE_ROOT?.trim() || path.join(os.homedir(), 'basalt')
const DEFAULT_ENGINE_ROOT = process.env.BASALT_ENGINE_ROOT?.trim()
  || path.join(DEFAULT_ROOT, 'engine-0.8.0', 'basalt-v0.8.0-windows-x64')
const DEFAULT_ENGINE = path.join(DEFAULT_ENGINE_ROOT, 'bin', 'basalt.exe')
const DEFAULT_PACK = path.join(DEFAULT_ROOT, 'models', 'Qwen4-35B-A3B-NVFP4.basalt')
const DEFAULT_PYTHON = path.join(DEFAULT_ENGINE_ROOT, '.venv', 'Scripts', 'python.exe')
const DEFAULT_API_KEY_FILE = path.join(DEFAULT_ROOT, 'api-key.txt')
const DEFAULT_BASALT_HOME = path.join(DEFAULT_ROOT, 'home')
const DEFAULT_LOG_DIR = path.join(DEFAULT_ROOT, 'logs')

/** Stable key shape used by Basalt; also used to redact key material from output. */
const API_KEY_PATTERN = /sk-[A-Za-z0-9_-]+/g
const KV_FORMATS = ['fp16', 'int8', 'nvfp4', 'k8v4', 'k8v5']
const SPEC_FIELDS = [
  'enginePath', 'packPath', 'pythonPath', 'apiKeyFile', 'basaltHome', 'host', 'port',
  'kv', 'contextLength', 'maxRunning', 'pleIo', 'reasoningBudgetTokens', 'extraArgs',
]
const MAX_MEMORY_LOG = 256 * 1024

/** Live process state; one server per Host process. */
const runtime = {
  phase: 'idle',
  child: null,
  decoder: new StringDecoder('utf8'),
  pid: null,
  port: null,
  spec: null,
  startedAt: null,
  exit: null,
  logPath: null,
  logStream: null,
  engineLog: null,
  buffer: '',
  persisted: null,
}

/** Serializes start/stop so concurrent subagent calls cannot race the port. */
let chain = Promise.resolve()

/** Per-Process suffix for log names; two starts in the same second stay distinct. */
let logSequence = 0

/** Run one lifecycle task after every earlier one settled. */
function serialized(task) {
  const next = chain.then(task, task)
  chain = next.then(() => undefined, () => undefined)
  return next
}

/** Resolve after `ms` milliseconds. */
function delay(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

/** `20261216-201500`, used in log file names. */
function fileStamp() {
  const now = new Date()
  const pad = value => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
    + `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** Remove every API key occurrence before text can reach a transcript. */
function redact(text, apiKey) {
  let value = String(text).replace(API_KEY_PATTERN, 'sk-***')
  if (typeof apiKey === 'string' && apiKey !== '') value = value.split(apiKey).join('sk-***')
  return value
}

/** Keep only the trailing `count` non-empty lines. */
function lastLines(text, count) {
  return text.split(/\r?\n/).filter(line => line.trim() !== '').slice(-count).join('\n')
}

/** Split a command-line fragment, honouring single and double quotes. */
function splitArgs(text) {
  const tokens = []
  let current = ''
  let quote = null
  for (const character of String(text)) {
    if (quote !== null) {
      if (character === quote) quote = null
      else current += character
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      continue
    }
    if (/\s/.test(character)) {
      if (current !== '') tokens.push(current)
      current = ''
      continue
    }
    current += character
  }
  if (current !== '') tokens.push(current)
  return tokens
}

/** Resolve a Windows system utility, falling back to PATH. */
function systemTool(fileName) {
  const root = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows'
  const candidate = path.join(root, 'System32', fileName)
  return existsSync(candidate) ? candidate : fileName
}

/** Decode a native tool's console output, which may use the OEM code page. */
function decodeNative(buffer) {
  const utf8 = buffer.toString('utf8')
  if (!utf8.includes('\uFFFD')) return utf8
  try {
    return new TextDecoder('gbk').decode(buffer)
  } catch {
    return utf8
  }
}

/** Run one helper process; never throws, reports the exit code instead. */
function run(file, args, options = {}) {
  return new Promise(resolve => {
    execFile(file, args, {
      windowsHide: true,
      timeout: options.timeoutMs ?? 15000,
      maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
      encoding: 'buffer',
    }, (error, stdout, stderr) => {
      const code = error === null ? 0 : (typeof error.code === 'number' ? error.code : null)
      resolve({ code, stdout: decodeNative(stdout ?? Buffer.alloc(0)), stderr: decodeNative(stderr ?? Buffer.alloc(0)) })
    })
  })
}

/** Read one JSON file, or null when it is missing or malformed. */
async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

/** Write one JSON file through a temporary sibling so readers never see a partial file. */
async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, file)
}

/** Delete one file when it exists. */
async function removeFile(file) {
  try {
    await rm(file, { force: true })
  } catch {
    /* a missing or locked file is reported by the next status call */
  }
}

/** Read the trailing slice of a text file without loading the whole log. */
async function tailText(file, maxBytes) {
  const handle = await open(file, 'r')
  try {
    const info = await handle.stat()
    const size = Math.min(info.size, maxBytes)
    const buffer = Buffer.alloc(Number(size))
    await handle.read(buffer, 0, Number(size), Number(info.size) - Number(size))
    const text = buffer.toString('utf8')
    return info.size > size ? text.slice(text.indexOf('\n') + 1) : text
  } finally {
    await handle.close()
  }
}

/** True when something accepts TCP connections on the loopback port. */
function probeTcp(port, timeoutMs = 800) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port })
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(timeoutMs, () => { finish(false) })
    socket.once('connect', () => { finish(true) })
    socket.once('error', () => { finish(false) })
  })
}

/** GET one URL from the loopback service and parse JSON when possible. */
function httpGetJson(port, requestPath, headers = {}, timeoutMs = 2500) {
  return new Promise(resolve => {
    const request = http.get({
      host: '127.0.0.1',
      port,
      path: requestPath,
      headers: { accept: 'application/json', ...headers },
      timeout: timeoutMs,
    }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { if (body.length < 262144) body += chunk })
      response.on('end', () => {
        let json = null
        try { json = JSON.parse(body) } catch { /* non-JSON counts by status alone */ }
        resolve({ status: response.statusCode ?? 0, json, body, error: null })
      })
    })
    request.on('timeout', () => { request.destroy(new Error('probe timeout')) })
    request.on('error', error => {
      resolve({ status: 0, json: null, body: '', error: error.code ?? error.message })
    })
  })
}

/** Read Basalt's unauthenticated health document. */
async function healthProbe(port) {
  const result = await httpGetJson(port, '/health')
  const health = result.json
  return {
    status: result.status,
    serviceStatus: typeof health?.status === 'string' ? health.status : null,
    loaded: health?.loaded === true,
    loading: health?.loading === true,
    model: typeof health?.model === 'string' ? health.model : null,
    maxContext: Number.isInteger(health?.max_context) ? health.max_context : null,
    error: result.error,
  }
}

/** Pull model, slot, and KV metadata from /v1/models. */
function summarizeModels(result) {
  const entries = Array.isArray(result?.json?.data) ? result.json.data : []
  const first = entries.find(entry => entry !== null && typeof entry === 'object') ?? null
  return {
    models: entries.map(entry => (typeof entry === 'string' ? entry : entry?.id)).filter(id => typeof id === 'string'),
    model: typeof first?.id === 'string' ? first.id : null,
    context: Number.isInteger(first?.meta?.n_ctx) ? first.meta.n_ctx
      : Number.isInteger(first?.context_length) ? first.context_length : null,
    slots: Number.isInteger(first?.basalt?.slots) ? first.basalt.slots : null,
    kv: typeof first?.basalt?.kv === 'string' ? first.basalt.kv : null,
    reasoningBudgetTokens: null,
  }
}

/** Name of one live process, or null when it already exited. */
async function processName(pid) {
  const result = await run(systemTool('tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeoutMs: 6000 })
  const line = result.stdout.split(/\r?\n/).find(entry => entry.trim().startsWith('"'))
  if (line === undefined) return null
  const end = line.indexOf('"', 1)
  return end > 1 ? line.slice(1, end) : null
}

/** The process listening on one loopback port, found through netstat. */
async function findListener(port) {
  const result = await run(systemTool('netstat.exe'), ['-ano', '-p', 'TCP'], { timeoutMs: 8000 })
  for (const line of result.stdout.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 5 || parts[0] !== 'TCP' || parts[3] !== 'LISTENING') continue
    const local = parts[1]
    const localPort = Number(local.slice(local.lastIndexOf(':') + 1))
    if (localPort !== port) continue
    const pid = Number(parts[4])
    if (!Number.isInteger(pid) || pid <= 0) continue
    return { pid, name: await processName(pid), address: local, port }
  }
  return null
}

/** Kill one process together with its descendants (Windows taskkill tree). */
async function killTree(pid) {
  const result = await run(systemTool('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { timeoutMs: 15000 })
  const detail = `${result.stdout}${result.stderr}`.trim().replace(/\s+/g, ' ').slice(0, 300)
  const gone = result.code !== 0 && /not found|找不到|no running instance/i.test(detail)
  return { pid, ok: result.code === 0, gone, detail }
}

/** GPU memory totals, cached for a few seconds because status may be polled. */
let gpuCache = { at: 0, value: null }

/** Read used/free VRAM; null when no NVIDIA driver answers. */
async function queryGpu() {
  if (Date.now() - gpuCache.at < 5000) return gpuCache.value
  const result = await run(systemTool('nvidia-smi.exe'), [
    '--query-gpu=memory.used,memory.free',
    '--format=csv,noheader,nounits',
  ], { timeoutMs: 5000 })
  let value = null
  if (result.code === 0) {
    let used = 0
    let free = 0
    let count = 0
    for (const line of result.stdout.split(/\r?\n/)) {
      const match = /^\s*(\d+)\s*,\s*(\d+)\s*$/.exec(line)
      if (match === null) continue
      used += Number(match[1])
      free += Number(match[2])
      count += 1
    }
    if (count > 0) value = { count, usedMiB: used, freeMiB: free }
  }
  gpuCache = { at: Date.now(), value }
  return value
}

/** Mask an API key for transcript-safe status output. */
function maskKey(key) {
  if (typeof key !== 'string' || key === '') return null
  return `${key.slice(0, 8)}***${key.slice(-4)}`
}

/** Paths owned by this plugin for the resolved config. */
function pathsOf(config) {
  return {
    logDir: config.logDir,
    stateFile: path.join(config.logDir, 'current.json'),
    endpointFile: path.join(config.logDir, 'current-endpoint.json'),
  }
}

/** Validate and default the row config; throws with the offending field named. */
function normalizeConfig(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const text = (key, fallback) => {
    const value = source[key]
    if (value === undefined || value === null) return fallback
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`basalt-service: config.${key} must be a non-empty string`)
    }
    return value.trim()
  }
  const optionalText = (key, fallback) => {
    const value = source[key]
    if (value === undefined || value === null) return fallback
    if (typeof value !== 'string') throw new Error(`basalt-service: config.${key} must be a string`)
    return value.trim()
  }
  const integer = (key, fallback, min, max) => {
    const value = source[key]
    if (value === undefined || value === null) return fallback
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`basalt-service: config.${key} must be an integer in ${min}..${max}`)
    }
    return value
  }
  const boolean = (key, fallback) => {
    const value = source[key]
    if (value === undefined || value === null) return fallback
    if (typeof value !== 'boolean') throw new Error(`basalt-service: config.${key} must be a boolean`)
    return value
  }
  const kv = text('kv', 'int8').toLowerCase()
  if (!KV_FORMATS.includes(kv)) {
    throw new Error(`basalt-service: config.kv must be one of ${KV_FORMATS.join(', ')}`)
  }
  const envSource = source.env !== null && typeof source.env === 'object' && !Array.isArray(source.env)
    ? source.env : {}
  const env = {}
  for (const [key, value] of Object.entries(envSource)) {
    if (typeof value !== 'string') throw new Error(`basalt-service: config.env.${key} must be a string`)
    env[key] = value
  }
  return {
    enginePath: text('enginePath', DEFAULT_ENGINE),
    packPath: text('packPath', DEFAULT_PACK),
    pythonPath: text('pythonPath', DEFAULT_PYTHON),
    apiKeyFile: text('apiKeyFile', DEFAULT_API_KEY_FILE),
    basaltHome: text('basaltHome', DEFAULT_BASALT_HOME),
    host: text('host', '0.0.0.0'),
    port: integer('port', 8088, 1, 65535),
    kv,
    contextLength: integer('contextLength', 196608, 0, 4194304),
    maxRunning: integer('maxRunning', 2, 1, 64),
    pleIo: text('pleIo', 'direct'),
    reasoningBudgetTokens: integer('reasoningBudgetTokens', 4096, 0, 1048576),
    extraArgs: optionalText('extraArgs', ''),
    env,
    logDir: text('logDir', DEFAULT_LOG_DIR),
    readyTimeoutMs: integer('readyTimeoutMs', 180000, 5000, 1800000),
    stopTimeoutMs: integer('stopTimeoutMs', 30000, 2000, 300000),
    exposeApiKey: boolean('exposeApiKey', false),
  }
}

/** Apply one start call's overrides, then validate the complete spec again. */
function specForStart(config, args) {
  if (args !== null && typeof args === 'object') {
    if (args.restart !== undefined && typeof args.restart !== 'boolean') {
      throw new Error('basalt_start: `restart` must be a boolean')
    }
    const next = { ...config }
    for (const key of ['port', 'contextLength', 'maxRunning', 'reasoningBudgetTokens']) {
      if (args[key] !== undefined) next[key] = args[key]
    }
    if (args.kv !== undefined) next.kv = args.kv
    if (args.extraArgs !== undefined) next.extraArgs = args.extraArgs
    return normalizeConfig(next)
  }
  return normalizeConfig(config)
}

/** Fields that change the launched process; two starts with equal values reuse it. */
function sameSpec(left, right) {
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
  return SPEC_FIELDS.every(field => left[field] === right[field])
}

/** A transcript-safe record of a process specification (never child env values). */
function publicSpec(spec) {
  const value = {}
  for (const field of SPEC_FIELDS) value[field] = spec[field]
  value.logDir = spec.logDir
  value.readyTimeoutMs = spec.readyTimeoutMs
  value.stopTimeoutMs = spec.stopTimeoutMs
  value.exposeApiKey = spec.exposeApiKey
  return value
}

/** Read the stable API key used both by this plugin and the DSH credential plan. */
async function readApiKey(file) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    const reason = error?.code === 'ENOENT' ? 'not found' : (error?.message ?? 'unreadable')
    throw new Error(`basalt-service: API key file ${file} (${reason})`)
  }
  const key = raw.trim().split(/\r?\n/)[0].trim()
  if (key === '') throw new Error(`basalt-service: API key file ${file} is empty`)
  return key
}

/** Require the start inputs before touching an existing listener. */
function requireStartFiles(spec) {
  const checks = [
    ['enginePath', 'engine executable'],
    ['packPath', 'model pack'],
    ['pythonPath', 'Python interpreter'],
    ['apiKeyFile', 'API key file'],
  ]
  for (const [field, label] of checks) {
    if (!existsSync(spec[field])) throw new Error(`basalt_start: ${label} not found (${field}): ${spec[field]}`)
  }
}

/** Directory to use as the Basalt launcher's working directory. */
function engineRootOf(enginePath) {
  const binDir = path.dirname(enginePath)
  return path.basename(binDir).toLowerCase() === 'bin' ? path.dirname(binDir) : binDir
}

/** Build the Basalt serve command line. */
function buildArgs(spec) {
  return [
    'serve',
    spec.packPath,
    '--python', spec.pythonPath,
    '--host', spec.host,
    '--port', String(spec.port),
    '--api-key-file', spec.apiKeyFile,
    '--kv', spec.kv,
    '--max-context', String(spec.contextLength),
    '--max-running', String(spec.maxRunning),
    '--ple-io', spec.pleIo,
    '--reasoning-budget-tokens', String(spec.reasoningBudgetTokens),
    ...splitArgs(spec.extraArgs),
  ]
}

/** Persist the running spec and the endpoint record. */
async function writeRecord(config, spec, apiKey, extra = {}) {
  const paths = pathsOf(config)
  const startedAt = runtime.startedAt === null ? null : new Date(runtime.startedAt).toISOString()
  await writeJson(paths.stateFile, {
    spec: publicSpec(spec),
    pid: runtime.child?.pid ?? runtime.pid,
    port: spec.port,
    startedAt,
    logPath: runtime.logPath,
    engineLog: runtime.engineLog,
    apiKeyFile: spec.apiKeyFile,
    phase: runtime.phase,
    ...extra,
  })
  await writeJson(paths.endpointFile, {
    baseUrl: `http://127.0.0.1:${spec.port}/v1`,
    model: extra.model ?? null,
    apiKeyFile: spec.apiKeyFile,
    apiKeyMasked: maskKey(apiKey),
    pid: runtime.child?.pid ?? runtime.pid,
    startedAt,
  })
  runtime.persisted = await readJson(paths.stateFile)
}

/** Clear in-memory ownership after a successful stop. */
function resetRuntime() {
  if (runtime.logStream !== null) {
    try { runtime.logStream.end() } catch { /* already closed */ }
  }
  runtime.phase = 'idle'
  runtime.child = null
  runtime.decoder = new StringDecoder('utf8')
  runtime.pid = null
  runtime.port = null
  runtime.spec = null
  runtime.startedAt = null
  runtime.exit = null
  runtime.logPath = null
  runtime.logStream = null
  runtime.engineLog = null
  runtime.buffer = ''
  runtime.persisted = null
}

/** Append one chunk to the log and remember the engine log Basalt announces. */
function observeOutput(chunk) {
  if (runtime.logStream !== null) {
    try { runtime.logStream.write(chunk) } catch { /* log failure must not kill the server */ }
  }
  runtime.buffer += runtime.decoder.write(chunk)
  if (runtime.buffer.length > MAX_MEMORY_LOG) runtime.buffer = runtime.buffer.slice(-MAX_MEMORY_LOG)
  const match = /\[server\] engine log:\s*([^\r\n]+)/.exec(runtime.buffer)
  if (match !== null) runtime.engineLog = match[1].trim()
}

/** Wait until `/health` says the model is loaded, the child exits, or time runs out. */
async function waitForReady(port, child, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (runtime.exit !== null || child.exitCode !== null) return { ready: false, failed: true }
    const health = await healthProbe(port)
    if (health.loaded) return { ready: true, health }
    if (Date.now() >= deadline) return { ready: false, timedOut: true, health }
    await delay(1000)
  }
}

/** Human-readable state for a conflict refusal. */
function conflictMessage(config, spec, listener) {
  const current = runtime.spec ?? runtime.persisted?.spec ?? null
  const owner = listener === null ? 'no listener' : `pid ${listener.pid}${listener.name === null ? '' : ` (${listener.name})`}`
  const currentText = current === null
    ? 'the running configuration is unknown'
    : `current: port ${current.port}, ${current.maxRunning} slot(s), context ${current.contextLength}, kv ${current.kv}`
  return [
    `basalt_start refused: port ${spec.port} is already serving (${owner}).`,
    currentText,
    'Use basalt_status to inspect it. Call basalt_start with `restart: true` to replace it, or basalt_stop first.',
  ].join('\n')
}

/** Start the server if the port is free or replace it when asked. */
async function startService(config, args) {
  return serialized(async () => {
    const spec = specForStart(config, args)
    const restart = args?.restart === true
    requireStartFiles(spec)
    const apiKey = await readApiKey(spec.apiKeyFile)
    const listener = await findListener(spec.port)
    const childAlive = runtime.child !== null && runtime.child.exitCode === null

    if (listener !== null && !restart) {
      if (childAlive && runtime.spec !== null && sameSpec(runtime.spec, spec)) {
        const health = await healthProbe(spec.port)
        return {
          started: false,
          alreadyRunning: true,
          pending: !health.loaded,
          status: await snapshot(config, { port: spec.port }),
        }
      }
      throw new Error(conflictMessage(config, spec, listener))
    }
    if (childAlive && runtime.spec !== null && sameSpec(runtime.spec, spec) && !restart) {
      const health = await healthProbe(spec.port)
      return {
        started: false,
        alreadyRunning: true,
        pending: !health.loaded,
        status: await snapshot(config, { port: spec.port }),
      }
    }
    if (childAlive && runtime.spec !== null && !sameSpec(runtime.spec, spec) && !restart) {
      throw new Error(conflictMessage(config, spec, listener))
    }
    if (listener !== null || childAlive) {
      if (!restart) throw new Error(conflictMessage(config, spec, listener))
      await stopServerInternal(config, spec.port)
    }
    if (await probeTcp(spec.port)) {
      throw new Error(`basalt_start: port ${spec.port} is already accepting connections before launch`)
    }

    await mkdir(config.logDir, { recursive: true })
    const stamp = `${fileStamp()}-${process.pid}-${++logSequence}`
    const logPath = path.join(config.logDir, `basalt-service-${stamp}.log`)
    resetRuntime()
    runtime.phase = 'starting'
    runtime.port = spec.port
    runtime.spec = spec
    runtime.startedAt = Date.now()
    runtime.logPath = logPath
    runtime.logStream = createWriteStream(logPath, { flags: 'a', mode: 0o600 })
    runtime.logStream.on('error', () => { /* log I/O errors must not take down the service */ })

    const child = spawn(spec.enginePath, buildArgs(spec), {
      cwd: engineRootOf(spec.enginePath),
      env: { ...process.env, ...spec.env, USERPROFILE: spec.basaltHome },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    runtime.child = child
    runtime.pid = child.pid ?? null

    child.stdout.on('data', chunk => { observeOutput(chunk) })
    child.stderr.on('data', chunk => { observeOutput(chunk) })
    child.on('error', error => {
      if (runtime.phase !== 'stopping') {
        runtime.phase = 'failed'
        runtime.exit = { error: error.message, at: new Date().toISOString() }
      }
    })
    child.on('exit', (code, signal) => {
      runtime.exit = { code, signal, at: new Date().toISOString() }
      if (runtime.phase !== 'stopping' && runtime.phase !== 'idle') runtime.phase = 'failed'
      if (runtime.logStream !== null) {
        try { runtime.logStream.end() } catch { /* already closed */ }
      }
    })

    let spawned = false
    await new Promise((resolve, reject) => {
      child.once('spawn', () => { spawned = true; resolve() })
      child.once('error', reject)
    }).catch(async error => {
      runtime.phase = 'failed'
      runtime.exit = { error: error.message, at: new Date().toISOString() }
      await writeRecord(config, spec, apiKey, { phase: 'failed', error: error.message })
      throw new Error(`basalt_start: could not launch ${spec.enginePath}: ${error.message}\nlog ${logPath}`)
    })
    if (!spawned) throw new Error('basalt_start: launcher did not spawn')

    await writeRecord(config, spec, apiKey, { phase: 'starting' })
    const wait = await waitForReady(spec.port, child, config.readyTimeoutMs)
    if (wait.failed) {
      runtime.phase = 'failed'
      throw new Error(
        `Basalt launcher exited before serving (exit ${JSON.stringify(runtime.exit)}).\nlog ${logPath}`
        + (runtime.engineLog === null ? '' : `\nengine ${runtime.engineLog}`),
      )
    }
    if (wait.timedOut) {
      runtime.phase = 'starting'
      return {
        started: true,
        alreadyRunning: false,
        pending: true,
        elapsedSeconds: Math.round((Date.now() - runtime.startedAt) / 1000),
        status: await snapshot(config, { port: spec.port }),
      }
    }
    runtime.phase = 'ready'
    const health = wait.health
    await writeRecord(config, spec, apiKey, {
      phase: 'ready',
      model: health?.model ?? null,
      maxContext: health?.maxContext ?? null,
    })
    return {
      started: true,
      alreadyRunning: false,
      pending: false,
      elapsedSeconds: Math.round((Date.now() - runtime.startedAt) / 1000),
      status: await snapshot(config, { port: spec.port }),
    }
  })
}

/** Stop the launcher tree and anything still listening on the service port. */
async function stopServerInternal(config, port) {
  const startedAt = Date.now()
  runtime.phase = 'stopping'
  const attempts = []
  if (runtime.child !== null && runtime.child.exitCode === null) {
    attempts.push(await killTree(runtime.child.pid))
  }
  let listener = await findListener(port)
  while (listener !== null && Date.now() - startedAt < config.stopTimeoutMs) {
    attempts.push(await killTree(listener.pid))
    await delay(500)
    listener = await findListener(port)
  }
  if (listener !== null) {
    throw new Error(`Port ${port} is still listening after ${config.stopTimeoutMs} ms (pid ${listener.pid}).`)
  }
  const paths = pathsOf(config)
  await removeFile(paths.stateFile)
  await removeFile(paths.endpointFile)
  resetRuntime()
  return { attempts, ports: [port] }
}

/** Stop the service; safe to call when it is already stopped. */
async function stopService(config, args) {
  return serialized(async () => {
    const targetPort = Number.isInteger(args?.port) ? args.port : (runtime.port ?? (Number.isInteger(runtime.persisted?.port) ? runtime.persisted.port : config.port))
    const listener = await findListener(targetPort)
    const childAlive = runtime.child !== null && runtime.child.exitCode === null
    if (listener === null && !childAlive) {
      return { stopped: false, alreadyStopped: true, ports: [targetPort], status: await snapshot(config, { port: targetPort }) }
    }
    const result = await stopServerInternal(config, targetPort)
    return { stopped: true, alreadyStopped: false, killed: result.attempts, ports: result.ports, status: await snapshot(config, { port: targetPort }) }
  })
}

/** Trailing warning/error evidence from the current log, for status and diagnostics. */
async function recentWarnings(logPath, apiKey) {
  if (typeof logPath !== 'string') return []
  try {
    const text = await tailText(logPath, 512 * 1024)
    return text.split(/\r?\n/)
      .filter(line => line.startsWith('[server] warning:') || /\bend=error\b/.test(line))
      .slice(-5)
      .map(line => redact(line, apiKey))
  } catch {
    return []
  }
}

/** Newest log in the configured directory; prefer logs this plugin wrote. */
async function latestLogPath(config) {
  try {
    const entries = await readdir(config.logDir, { withFileTypes: true })
    const pluginCandidates = []
    const otherCandidates = []
    for (const entry of entries) {
      if (!entry.isFile() || !/^basalt-service-.*\.log$/.test(entry.name)) continue
      const file = path.join(config.logDir, entry.name)
      try {
        const info = await stat(file)
        const item = { file, mtime: info.mtimeMs }
        if (/^basalt-service-\d{8}-\d{6}-\d+-\d+\.log$/.test(entry.name)) pluginCandidates.push(item)
        else otherCandidates.push(item)
      } catch { /* the file may disappear between readdir and stat */ }
    }
    const candidates = pluginCandidates.length > 0 ? pluginCandidates : otherCandidates
    candidates.sort((left, right) => right.mtime - left.mtime)
    return candidates[0]?.file ?? null
  } catch {
    return null
  }
}

/** Build the model-facing status value from the live process, HTTP probes, and persisted record. */
async function snapshot(config, options = {}) {
  const targetPort = Number.isInteger(options.port)
    ? options.port
    : (runtime.port ?? (Number.isInteger(runtime.persisted?.port) ? runtime.persisted.port : config.port))
  const listener = await findListener(targetPort)
  const childAlive = runtime.child !== null && runtime.child.exitCode === null
  let apiKey = null
  let apiKeyError = null
  try {
    apiKey = await readApiKey(config.apiKeyFile)
  } catch (error) {
    apiKeyError = error.message
  }
  const health = listener !== null ? await healthProbe(targetPort) : null
  let models = null
  if (listener !== null && apiKey !== null) {
    models = summarizeModels(await httpGetJson(targetPort, '/v1/models', { authorization: `Bearer ${apiKey}` }))
  }
  const gpu = await queryGpu()
  const samePort = runtime.port === targetPort || runtime.persisted?.port === targetPort
  const spec = samePort ? (runtime.spec ?? runtime.persisted?.spec ?? null) : null
  const logPath = runtime.logPath ?? runtime.persisted?.logPath ?? await latestLogPath(config)
  const engineLog = runtime.engineLog ?? runtime.persisted?.engineLog ?? null
  const warnings = await recentWarnings(logPath, apiKey)

  let state = 'stopped'
  if (listener !== null) {
    if (!childAlive) state = 'external'
    else if (runtime.phase === 'failed') state = 'failed'
    else if (runtime.phase === 'ready' || health?.loaded === true) state = 'ready'
    else state = 'starting'
  } else if (childAlive) {
    state = 'starting'
  } else if (runtime.phase === 'failed' || runtime.exit !== null) {
    state = 'failed'
  }

  const startedAt = runtime.startedAt !== null
    ? new Date(runtime.startedAt).toISOString()
    : (typeof runtime.persisted?.startedAt === 'string' ? runtime.persisted.startedAt : null)
  const uptimeSeconds = startedAt === null ? null : Math.max(0, Math.round((Date.now() - Date.parse(startedAt)) / 1000))
  const value = {
    state,
    phase: runtime.phase,
    healthy: listener !== null && health?.loaded === true,
    serverStatus: health?.serviceStatus ?? null,
    loaded: health?.loaded ?? null,
    baseUrl: `http://127.0.0.1:${targetPort}/v1`,
    host: runtime.spec?.host ?? runtime.persisted?.spec?.host ?? config.host,
    port: targetPort,
    model: health?.model ?? models?.model ?? runtime.persisted?.model ?? null,
    contextLength: health?.maxContext ?? models?.context ?? spec?.contextLength ?? config.contextLength,
    maxRunning: models?.slots ?? spec?.maxRunning ?? config.maxRunning,
    kv: models?.kv ?? spec?.kv ?? config.kv,
    reasoningBudgetTokens: spec?.reasoningBudgetTokens ?? config.reasoningBudgetTokens,
    gpu,
    pid: listener?.pid ?? runtime.pid ?? null,
    owner: listener,
    childPid: runtime.child?.pid ?? null,
    startedAt,
    uptimeSeconds,
    logPath,
    engineLog,
    apiKeyFile: config.apiKeyFile,
    apiKeyMasked: maskKey(apiKey),
    apiKeyAvailable: apiKey !== null,
    apiKeyError,
    exposeApiKey: config.exposeApiKey,
    warnings,
  }
  if (config.exposeApiKey && apiKey !== null) value.apiKey = apiKey
  if (state === 'stopped') value.hint = 'Call basalt_start to launch the local Basalt server.'
  else if (state === 'external') value.hint = 'This server was not started by the current Host process. Call basalt_start with restart: true to replace it, or basalt_stop first.'
  else if (state === 'starting') value.hint = 'The model is still loading; call basalt_status again to poll.'
  else if (state === 'failed') value.hint = 'The launcher exited; read basalt_logs for the failure.'
  return value
}

/** Read the tail of the current log. */
async function readLogs(config, args) {
  const lines = Number.isInteger(args?.lines) ? Math.min(500, Math.max(1, args.lines)) : 60
  const logPath = runtime.logPath ?? runtime.persisted?.logPath ?? await latestLogPath(config)
  if (logPath === null) return { available: false, path: null, engineLog: null, text: 'No Basalt service log exists yet. Start the service first.' }
  let apiKey = null
  try { apiKey = await readApiKey(config.apiKeyFile) } catch { /* log rendering still works without a key */ }
  const engineLog = runtime.engineLog ?? runtime.persisted?.engineLog ?? null
  let text
  try {
    const raw = await tailText(logPath, 512 * 1024)
    text = redact(lastLines(raw, lines), apiKey)
    const fromText = /\[server\] engine log:\s*([^\r\n]+)/.exec(raw)
    return {
      available: true,
      path: logPath,
      engineLog: engineLog ?? (fromText === null ? null : fromText[1].trim()),
      text,
    }
  } catch (error) {
    return { available: false, path: logPath, engineLog, text: `Could not read ${logPath}: ${error.message}` }
  }
}

/** Compact multi-line rendering of one status value. */
function renderStatus(value) {
  const lines = []
  const stateLabel = value.state === 'external' ? 'external (not started by this Host)' : value.state
  lines.push(`state        ${stateLabel}`)
  lines.push(`endpoint     ${value.baseUrl}${value.state === 'stopped' ? ' (not serving)' : ''}`)
  if (value.serverStatus !== null) lines.push(`health       ${value.serverStatus}`)
  if (value.model !== null) lines.push(`model        ${value.model}`)
  lines.push(`context      ${value.contextLength ?? 'n/a'} tokens per slot`)
  lines.push(`max-running  ${value.maxRunning ?? 'n/a'}   kv ${value.kv ?? 'n/a'}   thinking ${value.reasoningBudgetTokens ?? 'n/a'}`)
  if (value.pid !== null) lines.push(`pid          ${value.pid}${value.owner?.name ? ` (${value.owner.name})` : ''}`)
  if (value.uptimeSeconds !== null) lines.push(`uptime       ${value.uptimeSeconds}s${value.startedAt === null ? '' : ` (started ${value.startedAt})`}`)
  if (value.gpu !== null) lines.push(`gpu          ${value.gpu.usedMiB}MiB used, ${value.gpu.freeMiB}MiB free`)
  if (value.apiKeyMasked !== null) lines.push(`api key      ${value.exposeApiKey ? value.apiKey : value.apiKeyMasked}${value.apiKeyAvailable ? '' : ' (unavailable)'}`)
  else if (value.apiKeyError !== null) lines.push(`api key      ERROR: ${value.apiKeyError}`)
  if (value.logPath !== null) lines.push(`log          ${value.logPath}`)
  if (value.engineLog !== null) lines.push(`engine log   ${value.engineLog}`)
  for (const warning of value.warnings ?? []) lines.push(`warning      ${warning}`)
  if (value.hint !== undefined) lines.push(`hint         ${value.hint}`)
  return lines.join('\n')
}

/** Text rendering of a start result. */
function renderStart(value) {
  const head = value.alreadyRunning === true && value.started !== true
    ? 'Basalt server already running with this configuration.'
    : value.pending === true
      ? `Basalt launcher started; the model is still loading after ${value.elapsedSeconds ?? 0}s.`
      : 'Basalt server started and loaded.'
  return `${head}\n${renderStatus(value.status)}`
}

/** Text rendering of a stop result. */
function renderStop(value) {
  if (value.alreadyStopped === true) return `No Basalt server was running on ${value.ports.join(', ')}.\n${renderStatus(value.status)}`
  const killed = typeof value.killed === 'number' ? value.killed : (value.killed?.length ?? 0)
  return `Stopped the Basalt server (${killed} process pass(es)).\n${renderStatus(value.status)}`
}

/** Tool output schema shared by the lifecycle tools: an object with named fields. */
const OBJECT_OUTPUT = {
  type: 'object',
  additionalProperties: true,
}

/** Render one text block. */
function textBlock(text) {
  return [{ type: 'text', text }]
}

/**
 * Register the lifecycle tools. Config values are validated per call so a typo
 * surfaces as a tool error instead of disabling the whole plugin.
 * @param ctx - root Host context carrying the tool registry.
 * @param rawConfig - the row config from the loader patch.
 */
export async function apply(ctx, rawConfig) {
  const config = rawConfig !== null && typeof rawConfig === 'object' ? rawConfig : {}
  const resolved = () => normalizeConfig(config)

  try {
    const paths = pathsOf(normalizeConfig(config))
    runtime.persisted = await readJson(paths.stateFile)
  } catch {
    runtime.persisted = null
  }

  ctx.tools.register({
    name: 'basalt_status',
    description: 'Report the local Basalt model server: state, endpoint URL, loaded model, context, slot count, KV format, thinking budget, owning process, GPU memory, log paths, recent warnings, and the masked API key (plaintext only when exposeApiKey is enabled). Reports "external" when something other than this Host process serves the port. Use it before starting, and to poll while a model loads.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        port: {
          type: 'integer',
          description: 'Service port to inspect. Defaults to the port this Host started or the configured port.',
        },
      },
    },
    output: { schema: OBJECT_OUTPUT, render: (_args, value) => textBlock(renderStatus(value)) },
    isConcurrencySafe: () => true,
    async execute(args) {
      return snapshot(resolved(), Number.isInteger(args.port) ? { port: args.port } : {})
    },
  })

  ctx.tools.register({
    name: 'basalt_start',
    description: 'Start the local Basalt model server in the background and wait until /health reports loaded; if loading outlasts the wait, returns pending: true and leaves it running. Fails when another process already holds the port, unless restart is true. Defaults are the configured Basalt 0.8.0 engine and Qwen4-35B-A3B NVFP4 pack with 196608 context, 2 slots, int8 KV, 4096 thinking tokens, and port 8088. Call basalt_status first and reuse a matching server; differing specs replace the shared server and interrupt active requests.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        contextLength: {
          type: 'integer',
          description: 'Runtime context per slot in tokens. Defaults to the configured 196608.',
        },
        maxRunning: {
          type: 'integer',
          description: 'Basalt decode slots. Defaults to the configured 2.',
        },
        kv: {
          type: 'string',
          enum: ['fp16', 'int8', 'nvfp4', 'k8v4', 'k8v5'],
          description: 'KV cache precision. Defaults to the configured int8.',
        },
        reasoningBudgetTokens: {
          type: 'integer',
          description: 'Default thinking budget in tokens; 0 leaves no explicit budget. Defaults to 4096.',
        },
        port: {
          type: 'integer',
          description: 'Service port. Defaults to 8088.',
        },
        extraArgs: {
          type: 'string',
          description: 'Extra arguments appended to the Basalt serve command line. Defaults to the configured value.',
        },
        restart: {
          type: 'boolean',
          description: 'Stop the running server before starting, even when its configuration already matches. Defaults to false.',
        },
      },
    },
    output: { schema: OBJECT_OUTPUT, render: (_args, value) => textBlock(renderStart(value)) },
    isConcurrencySafe: () => false,
    timeoutMs: 300000,
    async execute(args) {
      return startService(resolved(), args)
    },
  })

  ctx.tools.register({
    name: 'basalt_stop',
    description: 'Stop the local Basalt model server and its launcher tree, then confirm the service port is free. Stops whatever owns the service port, including a server started outside this plugin or by an earlier Host process.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        port: {
          type: 'integer',
          description: 'Service port whose owner should be stopped. Defaults to the port this Host started or the configured port.',
        },
      },
    },
    output: { schema: OBJECT_OUTPUT, render: (_args, value) => textBlock(renderStop(value)) },
    isConcurrencySafe: () => false,
    timeoutMs: 120000,
    async execute(args) {
      return stopService(resolved(), args)
    },
  })

  ctx.tools.register({
    name: 'basalt_logs',
    description: 'Read the tail of the current Basalt service log, with API keys redacted, and the Basalt engine log path when known. Use it to diagnose a failed load, an engine crash, or a rejected request.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        lines: {
          type: 'integer',
          description: 'Trailing line count from 1 to 500; defaults to 60.',
        },
      },
    },
    output: {
      schema: OBJECT_OUTPUT,
      render: (_args, value) => textBlock(
        value.available === false
          ? String(value.text)
          : `log ${value.path}${value.engineLog === null ? '' : `\nengine ${value.engineLog}`}\n${String(value.text)}`,
      ),
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      return readLogs(resolved(), args)
    },
  })
}
