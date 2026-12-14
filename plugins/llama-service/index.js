/**
 * Host half of the llama-service bundle: lifecycle tools for the local
 * llama.cpp OpenAI-compatible model server.
 *
 * The plugin owns at most one server at a time. Live state lives in module
 * scope; a small record under `<DSH_HOME>/logs/llama-service/current.json`
 * lets a later Host process recognise the same server and stop it through the
 * port owner. The log and the endpoint record live beside it.
 *
 * `llama-server` logs its listening URL and API key state on startup
 * banner, after the model has loaded, so the key doubles as the readiness
 * signal: the plugin parses it, then confirms `/v1/models` over HTTP.
 *
 * @module @local/llama-service
 */

import { execFile, spawn } from 'node:child_process'
import { createWriteStream, existsSync, readdirSync } from 'node:fs'
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'llama-service'

/** Services required before the tools can register. */
export const inject = ['tools']

/** Bundled llama.cpp runtime, next to the bundle root (llama-cpp/). */
const DEFAULT_LLAMA = path.resolve(import.meta.dirname, '..', '..', 'llama-cpp', 'bin', 'llama-server.exe')

/** Stable API key file, so restarts keep the same key instead of breaking clients. */
const API_KEY_FILE = 'llama-api-key.txt'

/** Optional Qwen4 DFlash2 drafter path. Set QWEN4_DFLASH_DRAFTER or config.speculationByModel. */
const QWEN4_DFLASH_DRAFTER = (process.env.QWEN4_DFLASH_DRAFTER ?? '').trim()

/** Roots searched for HF-style local GGUF caches (override with LLAMA_GGUF_ROOTS). */
const HF_CACHE_HUB = path.join(process.env.HF_HOME ?? path.join(os.homedir(), '.cache', 'huggingface'), 'hub')
const GGUF_ROOTS = (process.env.LLAMA_GGUF_ROOTS ?? HF_CACHE_HUB)
  .split(';')
  .map(item => item.trim())
  .filter(item => item !== '')

/** Pre-rename directory; its key and endpoint record are reused after the rename. */
const LEGACY_LOG_DIR = path.join(process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh'), 'logs', 'unsloth-service')

/** Default log/state directory under the Harness home. */
const DEFAULT_LOG_DIR = path.join(process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh'), 'logs', 'llama-service')

/** Parsed API key; the CLI prints it once, in the post-load banner. */
const API_KEY_PATTERN = /sk-(?:unsloth|llama)-[A-Za-z0-9_-]+/g

/** Advertised studio URL; the port can differ from the requested one. */
const ADVERTISED_URL_PATTERN = /llama-server listening on\s+(https?:\/\/[^\s]+)/

/** llama-server's own log file, reported by the launcher for crash diagnosis. */
const ENGINE_LOG_PATTERN = /llama-server stdout\/stderr -> ([^"\r\n]+)/

/** Rolling in-memory copy of the child's output used for banner parsing. */
const MAX_MEMORY_LOG = 256 * 1024

/** Tail window used when re-deriving a key from a log written by an earlier Host. */
const MAX_LOG_READ = 512 * 1024

/** One spec field is compared as a unit when deciding whether to reuse a server. */
const SPEC_FIELDS = ['model', 'variant', 'contextLength', 'port', 'parallel', 'vision', 'extraArgs', 'speculative', 'draftModel', 'draftN']

/** Speculation modes this plugin forwards. */
const SPECULATION_MODES = ['auto', 'mtp', 'off', 'dflash', 'dflash2', 'dspark']

/** Modes that load a separate drafter GGUF through `draftModel`. */
const DRAFTER_MODES = ['dflash', 'dflash2', 'dspark']

/**
 * Per-model speculation policy for the models this workflow runs. Auto-detection
 * already reads each GGUF's MTP head, but a head is not a recommendation: the
 * dense 27B gains 2x from MTP, while Qwen4-35B-A3B uses the separate DFlash2
 * drafter when its path is configured (`QWEN4_DFLASH_DRAFTER` or
 * `config.speculationByModel`). A model absent from this table falls back to the
 * configured `speculative` value.
 *
 * A value may be a bare mode or `{ mode, draftModel }`: a model that dropped its
 * MTP head can still speculate through a separate DFlash/DFlash2/DSpark drafter.
 */
const DEFAULT_SPECULATION_BY_MODEL = Object.freeze({
  'unsloth/Qwen4-35B-A3B-GGUF': Object.freeze({
    mode: 'dflash2',
    draftModel: QWEN4_DFLASH_DRAFTER,
  }),
  'unsloth/GLM-4.7-Flash-GGUF': 'off',
  'unsloth/Qwen3.8-27B-GGUF': 'mtp',
})

/** Normalize one table/config entry into `{ mode, draftModel }`. */
function policyOf(value) {
  if (typeof value === 'string') return { mode: value, draftModel: null }
  if (value !== null && typeof value === 'object' && typeof value.mode === 'string') {
    return { mode: value.mode, draftModel: typeof value.draftModel === 'string' ? value.draftModel : null }
  }
  return null
}

/** Case-, path- and quant-insensitive identity for a model id (`repo:QUANT`, a path, or a bare id). */
function speculationKey(model) {
  let text = String(model).trim().toLowerCase()
  const cut = text.lastIndexOf(':')
  if (cut > 2) text = text.slice(0, cut)
  text = text.split(/[\\/]/).pop()
  if (text.endsWith('.gguf')) text = text.slice(0, -5)
  return text
}

/** The policy that applies to one model: call override, then per-model table, then config. */
function resolveSpeculation(config, args, model) {
  if (typeof args.speculative === 'string') {
    return {
      mode: args.speculative,
      draftModel: typeof args.draftModel === 'string' && args.draftModel.trim() !== '' ? args.draftModel.trim() : null,
      source: 'call',
    }
  }
  const map = new Map()
  for (const [key, value] of Object.entries(DEFAULT_SPECULATION_BY_MODEL)) {
    const policy = policyOf(value)
    if (policy !== null) map.set(speculationKey(key), policy)
  }
  for (const [key, value] of Object.entries(config.speculationByModel)) {
    const policy = policyOf(value)
    if (policy !== null) map.set(speculationKey(key), policy)
  }
  const mapped = map.get(speculationKey(model))
  if (mapped !== undefined) return { ...mapped, source: 'model' }
  return { mode: config.speculative, draftModel: null, source: 'config' }
}

/** Live process state; one server per Host process. */
const runtime = {
  phase: 'idle',
  child: null,
  decoder: new StringDecoder('utf8'),
  pid: null,
  requestedPort: null,
  port: null,
  model: null,
  variant: '',
  contextLength: 0,
  parallel: 1,
  vision: false,
  extraArgs: '',
  speculative: null,
  draftModel: null,
  draftN: null,
  /** Where the mode came from: 'call', 'model' (per-model table) or 'config'. */
  speculativeSource: null,
  /** What llama-server was actually launched with ('draft-mtp', 'off', ...). */
  effectiveSpeculation: null,
  apiKey: null,
  logPath: null,
  logStream: null,
  buffer: '',
  startedAt: null,
  exit: null,
  lastError: null,
  /** llama-server log file named by the launcher, when it reported one. */
  engineLog: null,
  /** Record left by an earlier Host process, used for `external` servers. */
  persisted: null,
}

/** Serializes start/stop so concurrent subagent calls cannot race the port. */
let chain = Promise.resolve()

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

/** `20261209-231500`, used in log file names. */
function fileStamp() {
  const now = new Date()
  const pad = value => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
    + `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** Remove every API key occurrence before text can reach a transcript. */
function redact(text) {
  return String(text).replace(API_KEY_PATTERN, 'sk-***')
}

/** Keep only the trailing `count` lines of one multi-line string. */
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

/** Extract model identifiers from an OpenAI `/v1/models` body. */
function describeModels(status, body) {
  const models = []
  const loaded = []
  let hasLoadedFlag = false
  try {
    const parsed = JSON.parse(body)
    const list = Array.isArray(parsed?.data) ? parsed.data
      : Array.isArray(parsed?.models) ? parsed.models
        : []
    for (const entry of list) {
      if (typeof entry === 'string') {
        models.push(entry)
        continue
      }
      if (entry === null || typeof entry !== 'object') continue
      const id = typeof entry.id === 'string' ? entry.id : typeof entry.name === 'string' ? entry.name : null
      if (id === null) continue
      models.push(id)
      if (typeof entry.loaded === 'boolean') {
        hasLoadedFlag = true
        if (entry.loaded) loaded.push(id)
      }
    }
  } catch {
    /* a non-JSON body still counts as a response by status code alone */
  }
  return { status, models, loaded, hasLoadedFlag, error: null }
}

/** Ask the served API for its model catalog. */
function httpProbe(port, apiKey, timeoutMs = 4000) {
  return new Promise(resolve => {
    const request = http.get({
      host: '127.0.0.1',
      port,
      path: '/v1/models',
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      timeout: timeoutMs,
    }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { if (body.length < 65536) body += chunk })
      response.on('end', () => { resolve(describeModels(response.statusCode ?? 0, body)) })
    })
    request.on('timeout', () => { request.destroy(new Error('probe timeout')) })
    request.on('error', error => {
      resolve({ status: 0, models: [], loaded: [], hasLoadedFlag: false, error: error.code ?? error.message })
    })
  })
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

/** Paths owned by this plugin for the resolved config. */
function pathsOf(config) {
  const logDir = config.logDir
  return {
    logDir,
    stateFile: path.join(logDir, 'current.json'),
    endpointFile: path.join(logDir, 'current-endpoint.json'),
  }
}

/** Validate and default the row config; throws with the offending field named. */
function normalizeConfig(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const text = (key, fallback) => {
    const value = source[key]
    if (value === undefined || value === null) return fallback
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`llama-service: config.${key} must be a non-empty string`)
    }
    return value.trim()
  }
  const optionalText = (key, fallback) => {
    const value = source[key]
    if (value === undefined || value === null) return fallback
    if (typeof value !== 'string') throw new Error(`llama-service: config.${key} must be a string`)
    return value.trim()
  }
  const integer = (key, fallback, min, max) => {
    const value = source[key]
    if (value === undefined || value === null) return fallback
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`llama-service: config.${key} must be an integer in ${min}..${max}`)
    }
    return value
  }
  const boolean = (key, fallback) => {
    const value = source[key]
    if (value === undefined || value === null) return fallback
    if (typeof value !== 'boolean') throw new Error(`llama-service: config.${key} must be a boolean`)
    return value
  }
  const speculative = text('speculative', 'auto')
  if (!SPECULATION_MODES.includes(speculative)) {
    throw new Error(`llama-service: config.speculative must be one of ${SPECULATION_MODES.join(', ')}`)
  }
  const envSource = source.env !== null && typeof source.env === 'object' ? source.env : {}
  const env = {}
  for (const [key, value] of Object.entries(envSource)) {
    if (typeof value !== 'string') throw new Error(`llama-service: config.env.${key} must be a string`)
    env[key] = value
  }
  const speculationSource = source.speculationByModel
  const speculationByModel = {}
  if (speculationSource !== undefined && speculationSource !== null) {
    if (typeof speculationSource !== 'object' || Array.isArray(speculationSource)) {
      throw new Error('llama-service: config.speculationByModel must map model ids to a mode or { mode, draftModel }')
    }
    for (const [key, value] of Object.entries(speculationSource)) {
      const policy = policyOf(value)
      if (policy === null || !SPECULATION_MODES.includes(policy.mode)) {
        throw new Error(`llama-service: config.speculationByModel.${key} must be one of ${SPECULATION_MODES.join(', ')}`
          + ', or { mode, draftModel }')
      }
      if (DRAFTER_MODES.includes(policy.mode) && policy.draftModel === null) {
        throw new Error(`llama-service: config.speculationByModel.${key} mode '${policy.mode}' needs a draftModel path`)
      }
      speculationByModel[key] = DRAFTER_MODES.includes(policy.mode)
        ? { mode: policy.mode, draftModel: policy.draftModel }
        : policy.mode
    }
  }
  return {
    llamaPath: text('llamaPath', DEFAULT_LLAMA),
    model: text('model', 'unsloth/Qwen4-35B-A3B-GGUF'),
    variant: optionalText('variant', ''),
    contextLength: integer('contextLength', 262144, 0, 4194304),
    port: integer('port', 8899, 1, 65535),
    parallel: integer('parallel', 1, 1, 64),
    speculative,
    draftN: integer('draftN', 2, 1, 16),
    speculationByModel,
    vision: boolean('vision', false),
    extraArgs: optionalText('extraArgs', '-ngl -1 --fit off --cache-type-k q8_0 --cache-type-v q8_0'),
    env,
    logDir: text('logDir', DEFAULT_LOG_DIR),
    readyTimeoutMs: integer('readyTimeoutMs', 120000, 5000, 1800000),
    stopTimeoutMs: integer('stopTimeoutMs', 25000, 2000, 300000),
    exposeApiKey: boolean('exposeApiKey', true),
  }
}

/**
 * Documented recommendations per model. `llama_start` refuses to launch a
 * spec that disagrees with one of these unless the caller supplies
 * `overrideReason`; `llama_status` reports the same table so a caller can
 * read it before starting.
 *
 * Keys are matched like `speculationByModel` (case-, path- and
 * quant-insensitive), so the repo id, a local .gguf path or a bare stem all
 * resolve to the same row. Numbers are from the reference setup
 * (RTX 5090 D v2 24GB + 31GB RAM); update them when your measurements change.
 */
const RECOMMENDATIONS = [
  {
    model: 'unsloth/Qwen4-35B-A3B-GGUF',
    variant: 'UD-IQ3_XXS',
    contextLength: 196608,
    speculative: 'dflash2',
    draftN: 7,
    parallel: 2,
    vision: false,
    extraArgs: '-ngl -1 --fit off --load-mode mmap --lazy-mode on --cache-type-k q8_0 --cache-type-v q8_0 --reasoning-budget 1024',
    note: 'Qwen4-35B-A3B UD-IQ3_XXS + DFlash2(Q4_K_M,n=7) @192K / 2 槽 / q8 KV / 思考预算 1024；显存约 22.5GB（RTX 5090 D v2 24GB 参考环境）；DFlash2 需要配置草稿器路径',
  },
  {
    model: 'unsloth/GLM-4.7-Flash-GGUF',
    variant: 'IQ4_XS',
    contextLength: 65536,
    speculative: 'off',
    draftN: 2,
    parallel: 1,
    vision: false,
    extraArgs: '-ngl -1 --fit off --load-mode mmap --lazy-mode on',
    note: 'MLA 架构 KV 约 53KB/token，64K 用 f16 KV 即可；无 MTP 头（未实测，首次加载报错就退 32K）',
  },
  {
    model: 'unsloth/Qwen3.8-27B-GGUF',
    variant: 'UD-Q4_K_M',
    contextLength: 65536,
    speculative: 'mtp',
    draftN: 2,
    parallel: 1,
    vision: false,
    extraArgs: '-ngl -1 --fit off --cache-type-k q8_0 --cache-type-v q8_0',
    note: '65 层里 17 层有 KV；有 MTP 头',
  },
  {
    model: 'AngelSlim/Hy-MT2-30B-A3B-GGUF',
    variant: 'Q4_K_M',
    contextLength: 65536,
    speculative: 'off',
    draftN: 2,
    parallel: 1,
    vision: false,
    extraArgs: '-ngl -1 --fit off --cache-type-k q8_0 --cache-type-v q8_0',
    note: 'hy_v3 MoE 128/8，KV 96KB/token（f16），q8_0 才够 64K',
  },
  {
    model: 'tencent/Hy-MT3-30B-A3B-GGUF',
    variant: 'Q4_K_M',
    contextLength: 32768,
    speculative: 'off',
    draftN: 2,
    parallel: 1,
    vision: false,
    extraArgs: '-ngl -1 --fit off --cache-type-k q8_0 --cache-type-v q8_0',
    note: '同架构但权重 19.5GB，64K 会挤掉余量；32K 是安全档',
  },
  {
    model: 'tencent/Hy-MT3-7B-GGUF',
    variant: 'Q8_0',
    contextLength: 32768,
    speculative: 'off',
    draftN: 2,
    parallel: 1,
    vision: false,
    extraArgs: '-ngl -1 --fit off',
    note: '7B 权重约 8GB，KV 小，f16 KV 足够',
  },
  {
    model: '42ailab/TranslateGemma-27B-GGUF',
    variant: 'Q4_K_M',
    contextLength: 16384,
    speculative: 'off',
    draftN: 2,
    parallel: 1,
    vision: false,
    extraArgs: '-ngl -1 --fit off --cache-type-k q8_0 --cache-type-v q8_0',
    note: 'gemma3：62 层全有 KV（16 kv_heads）且带 1024 滑动窗口，是这批里 KV 最贵的；16K 是保守档',
  },
]

/** Recommendation rows that apply to one model, best quant match first. */
function recommendationsFor(model) {
  const key = speculationKey(model)
  const rows = RECOMMENDATIONS.filter((row) => speculationKey(row.model) === key)
  if (rows.length === 0) return []
  return [...rows].sort((left, right) => (left.variant === '' ? 1 : 0) - (right.variant === '' ? 1 : 0))
}

/** Pick the row for a requested variant; falls back to the only row. */
function recommendationForVariant(model, variant) {
  const rows = recommendationsFor(model)
  if (rows.length === 0) return null
  if (variant === '') return rows[0]
  const match = rows.find((row) => row.variant !== '' && speculationKey(row.variant) === speculationKey(variant))
  return match ?? null
}

/** Render one recommendation as copy-pastable lines. */
function formatRecommendation(row) {
  return [
    `variant       ${row.variant === '' ? '(file default)' : row.variant}`,
    `contextLength ${row.contextLength}`,
    `speculative   ${row.speculative}   draftN ${row.draftN}`,
    `parallel      ${row.parallel}`,
    `vision        ${row.vision}`,
    `extraArgs     ${row.extraArgs}`,
  ].join('\n')
}

/** Field-by-field differences between a request and its recommendation. */
function recommendationDiffs(spec, row) {
  const diffs = []
  const want = [
    ['contextLength', 'contextLength'],
    ['speculative', 'speculative'],
    ['draftN', 'draftN'],
    ['parallel', 'parallel'],
    ['vision', 'vision'],
    ['extraArgs', 'extraArgs'],
  ]
  for (const [field, label] of want) {
    const requested = spec[field]
    const recommended = row[field]
    const same = typeof requested === 'string' && typeof recommended === 'string'
      ? requested.trim() === recommended.trim()
      : requested === recommended
    if (!same) diffs.push(`${label}: requested ${JSON.stringify(requested)} vs recommended ${JSON.stringify(recommended)}`)
  }
  return diffs
}

/**
 * Refuse a spec that contradicts the documented recommendation.
 * @param spec resolved server spec.
 * @param args raw tool arguments, for `overrideReason`.
 */
function assertRecommendation(spec, args) {
  const row = recommendationForVariant(spec.model, spec.variant)
  if (row === null) {
    const rows = recommendationsFor(spec.model)
    if (rows.length === 0) return
    throw new Error(
      `llama_start refused: ${spec.model} has documented recommendations for ${rows.map((item) => item.variant || '(file default)').join(', ')}, but this call asks for variant ${JSON.stringify(spec.variant)}.\n`
      + `Documented variants:\n${rows.map((item) => `  ${item.variant || '(file default)'} -> ctx ${item.contextLength}, ${item.speculative} draftN ${item.draftN}`).join('\n')}\n`
      + 'Call llama_status (or check the README) to see the documented variants, then pick one.',
    )
  }
  const diffs = recommendationDiffs(spec, row)
  if (diffs.length === 0) return
  const reason = typeof args.overrideReason === 'string' ? args.overrideReason.trim() : ''
  if (reason !== '') return
  throw new Error(
    `llama_start refused: ${spec.model}${row.variant ? ` ${row.variant}` : ''} has a documented recommendation and this call changes it.\n`
    + `Recommended:\n${formatRecommendation(row)}\n`
    + `Why: ${row.note}\n`
    + `This call asks for:\n${diffs.map((line) => `  ${line}`).join('\n')}\n`
    + 'Call llama_status (or check README) first, then either pass the recommended values or pass `overrideReason: "<why this deviation is measured>"`. '
    + 'A different spec replaces the running server and interrupts other sessions.',
  )
}
/** Merge one tool call over the resolved config into the exact server spec. */
function resolveSpec(config, args) {
  const model = typeof args.model === 'string' && args.model.trim() !== '' ? args.model.trim() : config.model
  const variant = typeof args.variant === 'string' ? args.variant.trim() : config.variant
  const contextLength = args.contextLength === undefined || args.contextLength === null
    ? config.contextLength
    : args.contextLength
  const port = args.port === undefined || args.port === null ? config.port : args.port
  const parallel = args.parallel === undefined || args.parallel === null ? config.parallel : args.parallel
  const vision = args.vision === undefined || args.vision === null ? config.vision : args.vision
  const extraArgs = typeof args.extraArgs === 'string' ? args.extraArgs.trim() : config.extraArgs
  const { mode: speculative, draftModel, source: speculativeSource } = resolveSpeculation(config, args, model)
  const draftN = args.draftN === undefined || args.draftN === null ? config.draftN : args.draftN

  if (!Number.isInteger(contextLength) || contextLength < 0 || contextLength > 4194304) {
    throw new Error('llama_start: `contextLength` must be an integer in 0..4194304')
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('llama_start: `port` must be an integer in 1..65535')
  }
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 64) {
    throw new Error('llama_start: `parallel` must be an integer in 1..64')
  }
  if (typeof vision !== 'boolean') throw new Error('llama_start: `vision` must be a boolean')
  if (!SPECULATION_MODES.includes(speculative)) {
    throw new Error(`llama_start: \`speculative\` must be one of ${SPECULATION_MODES.join(', ')}`)
  }
  if (DRAFTER_MODES.includes(speculative) && (draftModel === null || draftModel === '')) {
    throw new Error(`llama_start: \`speculative: ${speculative}\` needs \`draftModel\` (a drafter .gguf path); pass draftModel, set QWEN4_DFLASH_DRAFTER, or configure llama-service.speculationByModel`)
  }
  if (!Number.isInteger(draftN) || draftN < 1 || draftN > 16) {
    throw new Error('llama_start: `draftN` must be an integer in 1..16')
  }

  return { model, variant, contextLength, port, parallel, vision, extraArgs, speculative, draftModel, speculativeSource, draftN }
}

/** Whether two specs describe the same server. */
function sameSpec(left, right) {
  return SPEC_FIELDS.every(field => (left[field] ?? null) === (right[field] ?? null))
}

/** Resolve an HF repo id (+variant) or a .gguf path to a local GGUF file. */
function resolveGgufPath(model, variant) {
  if (typeof model === 'string' && model.toLowerCase().endsWith('.gguf')) {
    if (!existsSync(model)) throw new Error(`llama_start: model file not found: ${model}`)
    return model
  }
  const dirName = `models--${model.replace('/', '--')}`
  for (const root of GGUF_ROOTS) {
    const repoDir = path.join(root, dirName)
    if (!existsSync(repoDir)) continue
    const snapshotsDir = path.join(repoDir, 'snapshots')
    if (!existsSync(snapshotsDir)) continue
    const snapshots = readdirSync(snapshotsDir, { withFileTypes: true })
      .filter(item => item.isDirectory())
      .map(item => path.join(snapshotsDir, item.name))
      .sort()
      .reverse()
    for (const snapshot of snapshots) {
      const search = variant !== '' ? path.join(snapshot, variant) : snapshot
      if (!existsSync(search)) continue
      const files = collectGguf(search)
      if (files.length === 0) continue
      return files.find(file => /-00001-of-/.test(path.basename(file))) ?? files[0]
    }
  }
  throw new Error(`llama_start: ${model}${variant !== '' ? `:${variant}` : ''} is not in a local GGUF cache (${GGUF_ROOTS.join(', ')}); download it or pass a .gguf path`)
}

/** All .gguf files under a directory, shallow-first. */
function collectGguf(dir, depth = 0) {
  const out = []
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name)
    if (item.isDirectory()) {
      if (depth < 2) out.push(...collectGguf(full, depth + 1))
      continue
    }
    if (item.name.toLowerCase().endsWith('.gguf')) out.push(full)
  }
  return out.sort()
}

/** Copy the key/state records this plugin wrote before the rename, once. */
async function migrateLegacyRecords(config) {
  if (config.logDir === LEGACY_LOG_DIR) return
  if (!existsSync(LEGACY_LOG_DIR)) return
  await mkdir(config.logDir, { recursive: true })
  for (const name of [API_KEY_FILE, 'current.json', 'current-endpoint.json']) {
    const from = path.join(LEGACY_LOG_DIR, name)
    const to = path.join(config.logDir, name)
    if (existsSync(from) && !existsSync(to)) {
      await writeFile(to, await readFile(from))
    }
  }
}

/** Read or create the stable local API key, so restarts do not rotate it. */
async function loadOrCreateApiKey(config) {
  const file = path.join(config.logDir, API_KEY_FILE)
  try {
    const existing = (await readFile(file, 'utf8')).trim()
    if (existing !== '') return existing
  } catch { /* first run */ }
  const key = `sk-llama-${randomBytes(16).toString('hex')}`
  await mkdir(config.logDir, { recursive: true })
  await writeFile(file, `${key}\n`, 'utf8')
  return key
}

/** Build the `llama-server` argv for one spec (no Unsloth proxy in the path). */
function buildArgv(spec, gguf, apiKey) {
  const extra = spec.extraArgs.toLowerCase()
  const argv = [
    '-m', gguf,
    '-c', String(spec.contextLength),
    '--host', '127.0.0.1',
    '--port', String(spec.port),
    '--api-key', apiKey,
    '-ngl', '-1',
    '--flash-attn', 'on',
    '--jinja',
    '--parallel', String(spec.parallel),
    '--load-mode', 'mmap',
  ]
  /* KV type stays llama.cpp's default (f16) unless the caller names one in
     extraArgs: measured IQ2_XS at 192K is 305 tok/s on f16 but 187 on q8_0. */
  if (extra.includes('--spec-type') || extra.includes('--speculative')) {
    /* The caller fixed speculation through extraArgs; do not duplicate the flag. */
  } else if (spec.speculative === 'mtp') {
    argv.push('--spec-type', 'draft-mtp', '--spec-draft-n-max', String(spec.draftN))
  } else if (DRAFTER_MODES.includes(spec.speculative)) {
    argv.push('--spec-type', `draft-${spec.speculative}`)
    if (spec.draftModel !== null) argv.push('--spec-draft-model', spec.draftModel)
    argv.push('--spec-draft-n-max', String(spec.draftN))
  } else {
    /* `auto` has no GGUF header reader here; llama-server's own default decides. */
    argv.push('--spec-type', 'none')
  }
  argv.push(...splitArgs(spec.extraArgs))
  return argv
}
/** The spec of the server this process knows about, if any. */
function knownSpec() {
  if (runtime.child !== null && runtime.model !== null) {
    return {
      model: runtime.model,
      variant: runtime.variant,
      contextLength: runtime.contextLength,
      port: runtime.port,
      parallel: runtime.parallel,
      vision: runtime.vision,
      extraArgs: runtime.extraArgs,
      speculative: runtime.speculative,
      draftModel: runtime.draftModel,
      draftN: runtime.draftN,
    }
  }
  const persisted = runtime.persisted
  if (persisted !== null && typeof persisted.model === 'string') {
    return {
      model: persisted.model,
      variant: typeof persisted.variant === 'string' ? persisted.variant : '',
      contextLength: typeof persisted.contextLength === 'number' ? persisted.contextLength : 0,
      port: typeof persisted.port === 'number' ? persisted.port : null,
      parallel: typeof persisted.parallel === 'number' ? persisted.parallel : 1,
      vision: persisted.vision === true,
      extraArgs: typeof persisted.extraArgs === 'string' ? persisted.extraArgs : '',
      speculative: typeof persisted.speculative === 'string' ? persisted.speculative : null,
      draftModel: typeof persisted.draftModel === 'string' ? persisted.draftModel : null,
      draftN: typeof persisted.draftN === 'number' ? persisted.draftN : null,
    }
  }
  return null
}

/** Describe a conflict so the caller can decide between stop and restart. */
function conflictMessage(owner, childPid, spec) {
  const lines = ['A local llama-server is already present on this machine.']
  if (childPid !== null) lines.push(`- managed launcher pid ${childPid}`)
  if (owner !== null) lines.push(`- port ${spec.port} is held by ${owner.name ?? 'an unknown process'} (pid ${owner.pid})`)
  const current = knownSpec()
  if (current !== null) {
    lines.push(`- current spec: ${current.model}${current.variant === '' ? '' : `:${current.variant}`}, `
      + `context ${current.contextLength}, port ${current.port}, parallel ${current.parallel}, vision ${current.vision}, `
      + `speculation ${current.speculative ?? 'unknown'}${current.speculative === 'mtp' ? `/${current.draftN ?? '?'}` : ''}`)
  }
  lines.push(`- requested: ${spec.model}${spec.variant === '' ? '' : `:${spec.variant}`}, `
    + `context ${spec.contextLength}, port ${spec.port}, parallel ${spec.parallel}, vision ${spec.vision}, `
    + `speculation ${spec.speculative}/${spec.draftN}`)
  lines.push('Call llama_start with `restart: true` to replace it, or llama_stop first.')
  return lines.join('\n')
}

/** Append one child output chunk to the log file and the parsing buffer. */
function recordOutput(chunk) {
  if (runtime.logStream !== null && runtime.logStream.writable) runtime.logStream.write(chunk)
  runtime.buffer += runtime.decoder.write(chunk)
  if (runtime.buffer.length > MAX_MEMORY_LOG) runtime.buffer = runtime.buffer.slice(-MAX_MEMORY_LOG)
}

/** The most recent API key printed by the launcher, if any. */
function extractKey(text) {
  const matches = String(text).match(API_KEY_PATTERN)
  return matches === null || matches.length === 0 ? null : matches[matches.length - 1]
}

/** The speculation mode llama-server was actually launched with, from its argv. */
function extractEffectiveSpeculation(text) {
  const match = /--spec-type\s+([A-Za-z0-9_+-]+)/.exec(text)
  return match === null ? null : match[1]
}

/**
 * Record the effective mode: llama-server's argv names it when speculation is on,
 * and an argv with no `--spec-type` means the launcher resolved it to off.
 */
function noteEffectiveSpeculation(text) {
  const effective = extractEffectiveSpeculation(text)
  if (effective !== null) {
    runtime.effectiveSpeculation = effective
    return
  }
  if (/Starting llama-server/.test(text)) runtime.effectiveSpeculation = 'off'
}

/** The port the launcher advertised, which can differ from the requested one. */
function extractAdvertisedPort(text) {
  const match = ADVERTISED_URL_PATTERN.exec(text)
  if (match === null) return null
  try {
    const parsed = new URL(match[1])
    const port = Number(parsed.port)
    return Number.isInteger(port) && port > 0 ? port : null
  } catch {
    return null
  }
}

/** The llama-server log file named by the launcher, useful when a load fails. */
function extractEngineLog(text) {
  const match = ENGINE_LOG_PATTERN.exec(text)
  return match === null ? null : match[1].trim().replace(/\\\\/g, '\\')
}

/** Handle child exit: stop writing the log and remember why it ended. */
function onChildExit(code, signal) {
  runtime.exit = { code, signal, at: Date.now() }
  if (runtime.phase !== 'stopping') {
    runtime.phase = code === 0 || code === null ? 'idle' : 'failed'
    if (code !== null && code !== 0) runtime.lastError = `llama-server exited with code ${code}`
  }
  if (runtime.logStream !== null) {
    const stream = runtime.logStream
    runtime.logStream = null
    stream.end(() => {})
  }
}

/** Wait until the launcher announces its key and `/v1/models` answers. */
async function waitForReady(config, spec, signal) {
  const deadline = Date.now() + config.readyTimeoutMs
  let lastProbe = null
  while (Date.now() < deadline) {
    if (signal?.aborted) return { outcome: 'aborted', probe: lastProbe }
    if (runtime.exit !== null) return { outcome: 'exited', probe: lastProbe }
    if (runtime.apiKey !== null) {
      const advertised = extractAdvertisedPort(runtime.buffer)
      if (advertised !== null && runtime.port !== advertised) runtime.port = advertised
      const port = advertised ?? spec.port
      lastProbe = await httpProbe(port, runtime.apiKey)
      /* A catalog that answers while nothing is resident is not ready: a concurrent
         request can preempt the load, so require a loaded model when the API says. */
      if (lastProbe.status === 200 && (!lastProbe.hasLoadedFlag || lastProbe.loaded.length > 0)) {
        return { outcome: 'ready', probe: lastProbe, port }
      }
    }
    await delay(700)
  }
  return { outcome: 'timeout', probe: lastProbe }
}

/** Persist the running spec so a later Host process can find and stop it. */
async function persistRunning(config, spec) {
  const paths = pathsOf(config)
  await writeJson(paths.stateFile, {
    version: 1,
    running: true,
    port: runtime.port ?? spec.port,
    requestedPort: spec.port,
    model: spec.model,
    variant: spec.variant,
    gguf: spec.gguf ?? null,
    contextLength: spec.contextLength,
    parallel: spec.parallel,
    vision: spec.vision,
    extraArgs: spec.extraArgs,
    speculative: spec.speculative,
    draftModel: spec.draftModel,
    draftN: spec.draftN,
    speculativeSource: spec.speculativeSource,
    pid: runtime.pid,
    startedAt: runtime.startedAt === null ? null : new Date(runtime.startedAt).toISOString(),
    logPath: runtime.logPath,
  })
  runtime.persisted = await readJson(paths.stateFile)
}

/** Write the endpoint record local tooling (and a future adapter) can read. */
async function persistEndpoint(config, spec) {
  if (runtime.apiKey === null) return
  const paths = pathsOf(config)
  await writeJson(paths.endpointFile, {
    version: 1,
    baseUrl: `http://127.0.0.1:${runtime.port ?? spec.port}/v1`,
    apiKey: runtime.apiKey,
    model: spec.model,
    variant: spec.variant,
    gguf: spec.gguf ?? null,
    contextLength: spec.contextLength,
    updatedAt: new Date().toISOString(),
  })
}

/** Reset the in-memory server state after a stop or a failed start. */
function resetRuntime() {
  runtime.phase = 'idle'
  runtime.child = null
  runtime.pid = null
  runtime.requestedPort = null
  runtime.port = null
  runtime.model = null
  runtime.variant = ''
  runtime.contextLength = 0
  runtime.parallel = 1
  runtime.vision = false
  runtime.extraArgs = ''
  runtime.speculative = null
  runtime.draftN = null
  runtime.draftModel = null
  runtime.speculativeSource = null
  runtime.effectiveSpeculation = null
  runtime.apiKey = null
  runtime.logPath = null
  runtime.buffer = ''
  runtime.startedAt = null
  runtime.exit = null
  runtime.lastError = null
  runtime.engineLog = null
  runtime.decoder = new StringDecoder('utf8')
}

/** Spawn the launcher and wait for its readiness signal. */
async function spawnServer(config, spec, signal) {
  if (!existsSync(config.llamaPath)) {
    throw new Error(`llama-server not found at ${config.llamaPath}. Point config.llamaPath at a llama.cpp build.`)
  }
  await mkdir(config.logDir, { recursive: true })
  const logPath = path.join(config.logDir, `llama-${fileStamp()}.log`)
  const gguf = resolveGgufPath(spec.model, spec.variant)
  const apiKey = await loadOrCreateApiKey(config)
  spec = { ...spec, gguf, apiKey }
  const argv = buildArgv(spec, gguf, apiKey)
  const stream = createWriteStream(logPath, { flags: 'a' })
  stream.on('error', error => { runtime.lastError = `log stream: ${error.message}` })
  stream.write(`# ${new Date().toISOString()} ${config.llamaPath} ${argv.filter(item => item !== apiKey).join(' ')}\n`)

  resetRuntime()
  runtime.phase = 'starting'
  runtime.logPath = logPath
  runtime.logStream = stream
  runtime.requestedPort = spec.port
  runtime.port = spec.port
  runtime.model = spec.model
  runtime.variant = spec.variant
  runtime.contextLength = spec.contextLength
  runtime.parallel = spec.parallel
  runtime.vision = spec.vision
  runtime.extraArgs = spec.extraArgs
  runtime.speculative = spec.speculative
  runtime.draftN = spec.draftN
  runtime.draftModel = spec.draftModel
  runtime.speculativeSource = spec.speculativeSource
  runtime.apiKey = spec.apiKey
  runtime.startedAt = Date.now()

  const env = {
    ...process.env,
    ...config.env,
    PYTHONUTF8: '1',
    PYTHONUNBUFFERED: '1',
  }
  const child = spawn(config.llamaPath, argv, {
    cwd: config.logDir,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  runtime.child = child
  runtime.pid = child.pid ?? null

  child.stdout?.on('data', recordOutput)
  child.stderr?.on('data', recordOutput)
  child.on('error', error => {
    runtime.lastError = error.message
    if (runtime.phase !== 'stopping') runtime.phase = 'failed'
    if (runtime.logStream !== null) {
      const failing = runtime.logStream
      runtime.logStream = null
      failing.end(() => {})
    }
  })
  child.on('exit', onChildExit)

  const waited = await waitForReady(config, spec, signal)
  if (waited.outcome === 'ready') {
    runtime.phase = 'ready'
    await persistRunning(config, spec)
    await persistEndpoint(config, spec)
    return { started: true, pending: false, waited }
  }
  if (waited.outcome === 'exited') {
    const detail = await tailText(logPath, MAX_LOG_READ).catch(() => '')
    const engine = runtime.engineLog
    const engineTail = engine !== null && existsSync(engine)
      ? `\n${redact(lastLines(await tailText(engine, 8192).catch(() => ''), 8))}`
      : ''
    throw new Error([
      `llama-server stopped before serving (exit ${JSON.stringify(runtime.exit)}).`,
      engineTail,
      lastLines(redact(detail), 10),
    ].filter(part => part !== '').join('\n'))
  }
  /* Still loading: leave it running and let later status calls observe it. */
  await persistRunning(config, spec).catch(() => {})
  return { started: true, pending: true, waited }
}

/** Which ports may host the current server, including one an earlier Host started. */
function candidatePorts(requestedPort) {
  const persisted = runtime.persisted
  const ports = new Set()
  for (const value of [
    requestedPort,
    runtime.requestedPort,
    runtime.port,
    persisted?.port,
    persisted?.requestedPort,
  ]) {
    if (Number.isInteger(value) && value > 0) ports.add(value)
  }
  return [...ports]
}

/** Kill every process that serves the given ports, then wait for quiescence. */
async function stopServer(config, requestedPort) {
  const ports = candidatePorts(requestedPort)
  const attempts = []
  const startedAt = Date.now()
  runtime.phase = 'stopping'
  const childPid = runtime.child?.pid ?? null

  if (childPid !== null) {
    const attempt = await killTree(childPid)
    attempts.push({ target: `launcher ${childPid}`, ...attempt })
    /* Let the tree exit before netstat decides which children still hold a port. */
    await delay(800)
  }
  for (const port of ports) {
    const owner = await findListener(port)
    if (owner === null || owner.pid === childPid) continue
    const attempt = await killTree(owner.pid)
    attempts.push({ target: `${owner.name ?? 'process'} ${owner.pid} on port ${port}`, ...attempt })
  }

  const deadline = startedAt + config.stopTimeoutMs
  let open = []
  let secondPassDone = false
  while (Date.now() < deadline) {
    open = []
    for (const port of ports) {
      if (await probeTcp(port, 400)) open.push(port)
    }
    if (open.length === 0) break
    /* A supervisor can respawn llama-server after the launcher dies; retry once. */
    if (!secondPassDone && Date.now() - startedAt > 3000) {
      secondPassDone = true
      for (const port of open) {
        const owner = await findListener(port)
        if (owner === null) continue
        const attempt = await killTree(owner.pid)
        attempts.push({ target: `${owner.name ?? 'process'} ${owner.pid} on port ${port} (retry)`, ...attempt })
      }
    }
    await delay(500)
  }

  /* VRAM was just released; drop the cached reading so status reports the truth. */
  gpuCache = { at: 0, value: null }
  if (runtime.logStream !== null) {
    const stream = runtime.logStream
    runtime.logStream = null
    stream.end(() => {})
  }
  resetRuntime()
  const paths = pathsOf(config)
  await removeFile(paths.endpointFile)
  await writeJson(paths.stateFile, {
    version: 1,
    running: false,
    port: requestedPort,
    at: new Date().toISOString(),
  })
  runtime.persisted = await readJson(paths.stateFile)

  if (open.length > 0) {
    const detail = attempts.map(attempt => `- ${attempt.target}: ${attempt.ok ? 'killed' : attempt.detail || 'failed'}`).join('\n')
    throw new Error(`Port ${open.join(', ')} is still listening after ${config.stopTimeoutMs} ms.\n${detail}`)
  }
  return { attempts, ports }
}

/** Recover the API key of a server this Host did not start, from its log. */
async function adoptKey(config, logPath) {
  if (runtime.apiKey !== null) return runtime.apiKey
  /* llama-server's key is ours and stable: read it from the key file, not a log. */
  const file = path.join(config.logDir, API_KEY_FILE)
  if (existsSync(file)) {
    const key = (await readFile(file, 'utf8').catch(() => '')).trim()
    if (key !== '') runtime.apiKey = key
  }
  if (runtime.apiKey === null && logPath !== null && existsSync(logPath)) {
    const text = await tailText(logPath, MAX_LOG_READ).catch(() => '')
    const key = extractKey(text)
    if (key !== null) runtime.apiKey = key
  }
  return runtime.apiKey
}

/** Build the model-facing status value from live probes. */
async function snapshot(config, options = {}) {
  const paths = pathsOf(config)
  const requestedPort = Number.isInteger(options.port)
    ? options.port
    : runtime.requestedPort ?? runtime.persisted?.requestedPort ?? config.port
  const ports = candidatePorts(requestedPort)

  let listener = null
  for (const port of ports) {
    const owner = await findListener(port)
    if (owner === null) continue
    listener = owner
    break
  }

  const childAlive = runtime.child !== null && runtime.exit === null
  const childFailed = runtime.phase === 'failed' && runtime.exit !== null && runtime.exit.code !== 0
  let state = 'stopped'
  if (childAlive) state = runtime.phase === 'ready' ? 'ready' : runtime.phase === 'failed' ? 'failed' : 'starting'
  else if (listener !== null) state = 'external'
  else if (childFailed) state = 'failed'

  let logPath = runtime.logPath ?? (typeof runtime.persisted?.logPath === 'string' ? runtime.persisted.logPath : null)
  if (listener !== null && logPath === null) {
    /* A server may have been launched after this plugin instance was created. */
    const fresh = await readJson(paths.stateFile)
    if (fresh !== null) runtime.persisted = fresh
    logPath = typeof runtime.persisted?.logPath === 'string' ? runtime.persisted.logPath : null
  }
  let probe = null
  if (listener !== null) {
    const apiKey = await adoptKey(config, logPath)
    if (apiKey !== null) probe = await httpProbe(listener.port, apiKey)
  }

  const persisted = runtime.persisted
  const model = runtime.model ?? (typeof persisted?.model === 'string' ? persisted.model : null) ?? (listener !== null ? config.model : null)
  const variant = runtime.model !== null ? runtime.variant : (typeof persisted?.variant === 'string' ? persisted.variant : '')
  const contextLength = runtime.model !== null ? runtime.contextLength : (typeof persisted?.contextLength === 'number' ? persisted.contextLength : 0)
  const parallel = runtime.model !== null ? runtime.parallel : (typeof persisted?.parallel === 'number' ? persisted.parallel : 1)
  const vision = runtime.model !== null ? runtime.vision : persisted?.vision === true
  const startedAt = runtime.startedAt !== null
    ? new Date(runtime.startedAt).toISOString()
    : typeof persisted?.startedAt === 'string' ? persisted.startedAt : null
  const uptimeSeconds = startedAt === null ? null : Math.max(0, Math.round((Date.now() - Date.parse(startedAt)) / 1000))
  const port = listener?.port ?? runtime.port ?? (Number.isInteger(persisted?.port) ? persisted.port : requestedPort)
  const apiKey = runtime.apiKey
  const endpointExists = existsSync(paths.endpointFile)

  const value = {
    state,
    managed: childAlive,
    healthy: probe !== null && probe.status === 200 && (!probe.hasLoadedFlag || probe.loaded.length > 0),
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model,
    variant,
    contextLength,
    parallel,
    vision,
    speculation: {
      requested: runtime.model !== null
        ? runtime.speculative
        : (typeof persisted?.speculative === 'string' ? persisted.speculative : null),
      source: runtime.model !== null
        ? runtime.speculativeSource
        : (typeof persisted?.speculativeSource === 'string' ? persisted.speculativeSource : null),
      effective: runtime.effectiveSpeculation,
      draftModel: runtime.model !== null
        ? runtime.draftModel
        : (typeof persisted?.draftModel === 'string' ? persisted.draftModel : null),
      draftN: runtime.model !== null
        ? runtime.draftN
        : (typeof persisted?.draftN === 'number' ? persisted.draftN : null),
    },
    pid: listener?.pid ?? runtime.pid ?? null,
    owner: listener === null ? null : { pid: listener.pid, name: listener.name ?? null },
    startedAt,
    uptimeSeconds,
    apiCatalog: probe === null ? [] : probe.models,
    apiKeyMasked: apiKey === null ? null : `${apiKey.slice(0, 11)}****${apiKey.slice(-4)}`,
    endpointFile: endpointExists ? paths.endpointFile : null,
    logPath,
    engineLog: typeof runtime.engineLog === 'string' ? runtime.engineLog : null,
    gpu: await queryGpu(),
    lastError: runtime.lastError,
    hint: null,
  }
  if (config.exposeApiKey && apiKey !== null) value.apiKey = apiKey
  /* Documented recommendation for whatever model this server is about. */
  const recommendationRow = model === null ? null : recommendationForVariant(model, variant ?? '')
  value.recommendation = recommendationRow === null ? null : {
    variant: recommendationRow.variant,
    contextLength: recommendationRow.contextLength,
    speculative: recommendationRow.speculative,
    draftN: recommendationRow.draftN,
    parallel: recommendationRow.parallel,
    vision: recommendationRow.vision,
    extraArgs: recommendationRow.extraArgs,
    note: recommendationRow.note,
  }
  value.matchesRecommendation = recommendationRow === null || value.contextLength === 0 ? null : recommendationDiffs({
    contextLength: value.contextLength,
    speculative: value.speculation?.requested ?? value.speculation?.effective ?? 'auto',
    draftN: value.speculation?.draftN,
    parallel: value.parallel,
    vision: value.vision,
    extraArgs: recommendationRow.extraArgs,
  }, recommendationRow).length === 0
  if (state === 'stopped') {
    value.hint = 'Call llama_start to launch the local server for this model.'
  } else if (state === 'external') {
    value.hint = 'This server was not started by the current Host process. Call llama_start with restart: true to replace it, or llama_stop to stop it.'
  } else if (state === 'starting') {
    value.hint = 'The model is still loading; call llama_status again to poll.'
  } else if (state === 'failed') {
    value.hint = 'The launcher exited; read llama_logs for the failure.'
  }
  return value
}

/** Start the server unless the identical spec is already serving. */
async function startService(config, args, exec) {
  return serialized(async () => {
    const spec = resolveSpec(config, args)
    assertRecommendation(spec, args)
    const childAlive = runtime.child !== null && runtime.exit === null
    const owner = await findListener(spec.port)
    const current = knownSpec()

    /* An explicit restart always rebuilds the process, even for the same spec. */
    if (args.restart !== true && childAlive && current !== null && sameSpec(current, spec)) {
      if (runtime.phase === 'starting') {
        const waited = await waitForReady(config, spec, exec?.signal)
        if (waited.outcome === 'ready') {
          runtime.phase = 'ready'
          await persistRunning(config, spec)
          await persistEndpoint(config, spec)
        }
      }
      if (runtime.phase === 'ready' || runtime.phase === 'starting') {
        return { started: false, alreadyRunning: true, pending: runtime.phase === 'starting', status: await snapshot(config) }
      }
    }
    if (childAlive || owner !== null) {
      if (args.restart !== true) throw new Error(conflictMessage(owner, runtime.pid, spec))
      await stopServer(config, spec.port)
    }

    const result = await spawnServer(config, spec, exec?.signal)
    return {
      started: true,
      alreadyRunning: false,
      pending: result.pending,
      elapsedSeconds: runtime.startedAt === null ? null : Math.round((Date.now() - runtime.startedAt) / 1000),
      status: await snapshot(config),
    }
  })
}

/** Stop whatever serves the requested port. */
async function stopService(config, args) {
  return serialized(async () => {
    const requestedPort = Number.isInteger(args.port) ? args.port : undefined
    const ports = candidatePorts(requestedPort)
    if (runtime.child === null && runtime.exit === null) {
      let listening = []
      for (const port of ports) {
        if (await probeTcp(port, 400)) listening.push(port)
      }
      if (listening.length === 0) {
        return { stopped: false, alreadyStopped: true, ports, status: await snapshot(config) }
      }
    }
    const result = await stopServer(config, requestedPort ?? config.port)
    return { stopped: true, alreadyStopped: false, killed: result.attempts, ports: result.ports, status: await snapshot(config) }
  })
}

/** Tail the log of the current (or last) server. */
async function readLogs(config, args) {
  const count = Number.isInteger(args.lines) ? Math.min(Math.max(args.lines, 1), 500) : 60
  const logPath = runtime.logPath ?? (typeof runtime.persisted?.logPath === 'string' ? runtime.persisted.logPath : null)
  if (logPath === null || !existsSync(logPath)) {
    return {
      available: false,
      path: logPath,
      requestedLines: count,
      text: 'No llama-server log exists yet: start the service first.',
    }
  }
  const text = await tailText(logPath, MAX_LOG_READ).catch(() => '')
  return {
    available: true,
    path: logPath,
    requestedLines: count,
    engineLog: typeof runtime.engineLog === 'string' ? runtime.engineLog : null,
    text: redact(lastLines(text, count)),
  }
}

/** Compact multi-line rendering of one status value. */
function renderStatus(value) {
  const lines = []
  const stateLabel = value.state === 'external' ? 'external (not started by this Host)' : value.state
  lines.push(`llama.cpp service: ${stateLabel}${value.healthy ? ' - API responding' : ''}`)
  lines.push(`endpoint  ${value.baseUrl}${value.state === 'stopped' ? ' (not serving)' : ''}`)
  if (value.state !== 'stopped') {
    const model = value.model === null ? 'unknown model' : value.model
    lines.push(`model     ${model}${value.variant === '' ? '' : ` (${value.variant})`}`
      + `, context ${value.contextLength}, parallel ${value.parallel}${value.vision ? ', vision' : ''}`)
    const pid = value.pid === null ? 'unknown' : String(value.pid)
    const uptime = value.uptimeSeconds === null ? '' : `, uptime ${value.uptimeSeconds}s`
    lines.push(`process   pid ${pid}${uptime}`)
    if (value.speculation.requested !== null) {
      const effective = value.speculation.effective === null
        ? 'detecting...'
        : value.speculation.effective
      const drafter = value.speculation.draftModel === null
        ? ''
        : `, drafter ${String(value.speculation.draftModel).split(/[\\/]/).pop()}`
      const depth = value.speculation.requested === 'off' || DRAFTER_MODES.includes(value.speculation.requested)
        ? ''
        : `, draft-n ${value.speculation.draftN ?? '?'}`
      const origin = value.speculation.source === 'model'
        ? ' (by model)'
        : value.speculation.source === 'call' ? ' (call)' : ''
      lines.push(`spec      ${value.speculation.requested}${origin} -> ${effective}${depth}${drafter}`)
    }
    if (value.recommendation !== null && value.recommendation !== undefined) {
      const rec = value.recommendation
      const flag = value.matchesRecommendation === true
        ? '  [current matches]'
        : value.matchesRecommendation === false ? '  [current DIFFERS - reconcile before any restart]' : ''
      lines.push(`recommend ctx ${rec.contextLength}, ${rec.speculative} draft-n ${rec.draftN}, parallel ${rec.parallel}${rec.vision ? ', vision' : ', no vision'}${flag}`)
      lines.push(`          quant ${rec.variant === '' ? '(file default)' : rec.variant}; extraArgs ${rec.extraArgs}`)
      lines.push(`          why ${rec.note}`)
    }
    if (typeof value.apiKey === 'string') lines.push(`api key   ${value.apiKey}`)
  else if (value.apiKeyMasked !== null) lines.push(`api key   ${value.apiKeyMasked}`)
    if (value.endpointFile !== null) lines.push(`endpoint  ${value.endpointFile}`)
  }
  if (value.gpu !== null) {
    lines.push(`gpu       ${value.gpu.usedMiB} MiB used, ${value.gpu.freeMiB} MiB free`)
  }
  if (value.logPath !== null) lines.push(`log       ${value.logPath}`)
  if (value.lastError !== null) lines.push(`error     ${value.lastError}`)
  if (value.hint !== null) lines.push(`next      ${value.hint}`)
  return lines.join('\n')
}

/** Text rendering of a start result. */
function renderStart(value) {
  const head = value.alreadyRunning === true && value.started !== true
    ? 'The requested llama-server is already running.'
    : value.pending === true
      ? `Launcher started; the model is still loading after ${value.elapsedSeconds ?? 0}s.`
      : `Started the llama.cpp server in ${value.elapsedSeconds ?? 0}s.`
  return `${head}\n${renderStatus(value.status)}`
}

/** Text rendering of a stop result. */
function renderStop(value) {
  if (value.alreadyStopped === true) return `No llama.cpp server was running on ${value.ports.join(', ')}.\n${renderStatus(value.status)}`
  const killed = value.killed.length === 0
    ? 'No process needed to be killed.'
    : value.killed.map(entry => `${entry.target}: ${entry.ok ? 'killed' : entry.gone ? 'already gone' : entry.detail || 'failed'}`).join('\n')
  return `Stopped the llama.cpp server.\n${killed}\n${renderStatus(value.status)}`
}

/**
 * Merge the served model catalog with the documented profiles.
 *
 * Reading `/v1/models` is best effort: a stopped server still answers with the
 * documented rows, which is exactly what a caller needs before starting one.
 * @param config - resolved plugin config.
 * @param options - optional `port` override.
 * @returns models with their recommended startup parameters.
 */
async function listModels(config, options = {}) {
  const paths = pathsOf(config)
  const endpoint = await readJson(paths.endpointFile)
  const requestedPort = Number.isInteger(options.port)
    ? options.port
    : runtime.port
      ?? (Number.isInteger(runtime.persisted?.requestedPort) ? runtime.persisted.requestedPort : null)
      ?? config.port

  // An explicit port means exactly that port; otherwise probe the known ports
  // the same way the lifecycle tools do.
  const ports = Number.isInteger(options.port) ? [options.port] : candidatePorts(requestedPort)
  let listener = null
  for (const port of ports) {
    const owner = await findListener(port)
    if (owner !== null) {
      listener = owner
      break
    }
  }

  let probe = null
  let probeError = null
  if (listener === null) {
    probeError = 'no listener on the service port'
  } else {
    let apiKey = runtime.apiKey
    if (apiKey === null && typeof endpoint?.apiKey === 'string') apiKey = endpoint.apiKey
    if (apiKey === null) {
      apiKey = await adoptKey(config, runtime.logPath ?? (typeof runtime.persisted?.logPath === 'string' ? runtime.persisted.logPath : null))
    }
    if (apiKey === null) {
      probeError = 'no API key recorded for this server'
    } else {
      probe = await httpProbe(listener.port, apiKey)
      if (probe.status !== 200) probeError = probe.error ?? `HTTP ${probe.status}`
    }
  }

  const currentModel = runtime.model
    ?? (typeof runtime.persisted?.model === 'string' ? runtime.persisted.model : null)
    ?? (typeof endpoint?.model === 'string' ? endpoint.model : null)

  const catalogIds = probe?.models ?? []
  const entries = new Map()
  for (const id of catalogIds) entries.set(speculationKey(id), { id, inCatalog: true })
  for (const row of RECOMMENDATIONS) {
    const key = speculationKey(row.model)
    if (!entries.has(key)) entries.set(key, { id: row.model, inCatalog: false })
  }

  const loadedKeys = new Set((probe?.loaded ?? []).map(speculationKey))
  const models = [...entries.values()].map((entry) => {
    const rows = recommendationsFor(entry.id).map(row => ({
      variant: row.variant,
      contextLength: row.contextLength,
      speculative: row.speculative,
      draftN: row.draftN,
      parallel: row.parallel,
      vision: row.vision,
      extraArgs: row.extraArgs,
      note: row.note,
    }))
    // `[loaded]` claims what the server is serving right now, so it needs a live
    // listener; a stale endpoint record must not mark a stopped server as loaded.
    const loaded = listener !== null
      && (loadedKeys.has(speculationKey(entry.id))
        || (currentModel !== null && speculationKey(currentModel) === speculationKey(entry.id)))
    return { id: entry.id, inCatalog: entry.inCatalog, loaded, rows }
  })
  models.sort((left, right) => (left.loaded === right.loaded ? left.id.localeCompare(right.id) : left.loaded ? -1 : 1))

  return {
    state: listener === null ? 'stopped' : probe?.status === 200 ? 'ready' : 'unhealthy',
    port: listener?.port ?? null,
    currentModel,
    probeError,
    catalogCount: catalogIds.length,
    modelCount: models.length,
    models,
  }
}

/** Text rendering of the model list. */
function renderModels(value, keyword) {
  const scope = typeof keyword === 'string' && keyword !== '' ? ` matching ${JSON.stringify(keyword)}` : ''
  const head = value.state === 'ready'
    ? `models ${value.modelCount}${scope} (catalog ${value.catalogCount}; server ready on :${value.port})`
    : value.state === 'unhealthy'
      ? `models ${value.modelCount}${scope} (catalog ${value.catalogCount}; server answered but is not ready: ${value.probeError ?? 'unknown error'})`
      : `models ${value.modelCount}${scope} (server stopped: ${value.probeError ?? 'not running'}; documented profiles only)`
  const lines = [head]
  if (value.models.length === 0) {
    lines.push('   no match; try a shorter keyword')
    return lines.join('\n')
  }
  for (const model of value.models) {
    lines.push(`${model.loaded ? '●' : '○'} ${model.id}${model.loaded ? '  [loaded]' : ''}${model.inCatalog ? '' : '  [not in catalog]'}`)
    if (model.rows.length === 0) {
      lines.push('   no measured recommendation (llama_start accepts any spec for this model)')
      continue
    }
    for (const row of model.rows) {
      lines.push(`   ${row.variant === '' ? '(file default)' : row.variant}  ctx ${row.contextLength}  ${row.speculative} draft-n ${row.draftN}  parallel ${row.parallel}  ${row.vision ? 'vision' : 'no vision'}`)
      lines.push(`     extraArgs ${row.extraArgs}`)
      lines.push(`     why ${row.note}`)
    }
  }
  return lines.join('\n')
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

  /* Recover the record of a server an earlier Host process launched. */
  try {
    await migrateLegacyRecords(normalizeConfig(config))
  } catch { /* best effort: no legacy dir or not readable */ }
  try {
    const paths = pathsOf(normalizeConfig(config))
    runtime.persisted = await readJson(paths.stateFile)
  } catch {
    runtime.persisted = null
  }

  ctx.tools.register({
    name: 'llama_status',
    description: 'Report the local llama.cpp model server: state, endpoint URL, loaded model and context, the owning process, GPU memory, log path, and the plaintext API key (local only, so a program can call it directly). Reports "external" when something other than this Host process serves the port. Use it before starting, and to poll while a model loads.',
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
    async execute(args, exec) {
      const options = Number.isInteger(args.port) ? { port: args.port } : {}
      return snapshot(resolved(), options)
    },
  })

  ctx.tools.register({
    name: 'llama_start',
    description: 'Start the local llama.cpp model server (llama-server, no proxy) in the background and wait until it serves /v1/models; if loading outlasts the wait, returns state "starting" and leaves it running. Fails when another process already holds the port or a different configuration runs, unless `restart` is true. Call `llama_status` first and reuse a matching server: the configured defaults are the reference setup (Qwen4 UD-IQ3_XXS, 192K context, parallel 2, no vision; configure the Qwen4 DFlash2 drafter via QWEN4_DFLASH_DRAFTER or config.speculationByModel). Do not pass your own context/speculation/extraArgs without a measured reason: a different spec forces a restart that interrupts other sessions.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        model: {
          type: 'string',
          description: 'HF repo id or local GGUF path. Defaults to the configured model.',
        },
        variant: {
          type: 'string',
          description: 'GGUF quantization variant such as UD-IQ3_XXS. Defaults to the configured variant; empty selects the repo default.',
        },
        contextLength: {
          type: 'integer',
          description: 'Runtime context in tokens (0 keeps the model default). Defaults to the configured length.',
        },
        port: {
          type: 'integer',
          description: 'Service port. Defaults to the configured port; llama-server may shift to the next free port and the result reports the actual one.',
        },
        parallel: {
          type: 'integer',
          description: 'llama-server decode slots. Defaults to the configured value, normally 1 because extra slots share one KV cache.',
        },
        vision: {
          type: 'boolean',
          description: 'Keep the mmproj vision projector. Defaults to the configured value; false passes --no-mmproj and saves GPU memory.',
        },
        extraArgs: {
          type: 'string',
          description: 'Extra arguments appended to the llama-server command line, for example "-ngl -1 --fit off". Defaults to the configured string; include leading dashes.',
        },
        speculative: {
          type: 'string',
          enum: ['auto', 'mtp', 'off', 'dflash', 'dflash2', 'dspark'],
          description: 'Speculative decoding for this start. Omitted, a built-in per-model policy decides (Qwen3.8-27B mtp, Qwen4-35B-A3B dflash2 with a drafter configured through QWEN4_DFLASH_DRAFTER or config.speculationByModel, GLM-4.7-Flash off), then the configured value ("auto" by default). "mtp" forces MTP; "dflash"/"dflash2"/"dspark" load a separate drafter named by `draftModel`; "off" disables it.',
        },
        draftModel: {
          type: 'string',
          description: 'Path to a drafter .gguf, required when `speculative` is "dflash" or "dspark". Defaults to the configured per-model drafter, if any.',
        },
        draftN: {
          type: 'integer',
          description: 'Maximum draft tokens per step for MTP, from 1 to 16. Defaults to the configured value, normally 2.',
        },
        restart: {
          type: 'boolean',
          description: 'Stop the running server before starting, even when its configuration already matches. Defaults to false, which reuses a matching server or fails on a mismatch.',
        },
        overrideReason: {
          type: 'string',
          description: 'Why this call knowingly deviates from the documented recommendation for the model (contextLength, speculative, draftN, parallel, vision, extraArgs). llama_start refuses a deviating spec without it. Read llama_status first — it returns `recommendation` and `matchesRecommendation` — or read the README. Only pass this with a measured reason: a different spec replaces the shared server and interrupts other sessions.',
        },
      },
    },
    output: { schema: OBJECT_OUTPUT, render: (_args, value) => textBlock(renderStart(value)) },
    isConcurrencySafe: () => false,
    timeoutMs: 300000,
    async execute(args, exec) {
      return startService(resolved(), args, exec)
    },
  })

  ctx.tools.register({
    name: 'llama_stop',
    description: 'Stop the local llama.cpp model server and its llama-server child, then confirm the port is free. Stops whatever owns the service port, including a server started outside this plugin or by an earlier Host process.',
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
    name: 'llama_logs',
    description: 'Read the tail of the current llama.cpp service log, with API keys redacted, and the llama-server log path when the launcher reported one. Use it to diagnose a failed load or a rejected request.',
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

  ctx.tools.register({
    name: 'llama_list',
    description: 'List the models this machine can serve together with the startup parameters each one should use: quant variant, context length, speculation mode and draft depth, parallel slots, extraArgs, and the measured reason behind them. Merges the running server\'s /v1/models catalog with the documented per-model profiles, so it also answers while the server is stopped. Pass `keyword` to narrow by model id, variant or note.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        keyword: {
          type: 'string',
          description: 'Case-insensitive substring matched against the model id, each documented variant, and its note. Omit to list every model.',
        },
        port: {
          type: 'integer',
          description: 'Probe only this port. Omit to probe the running or configured port.',
        },
      },
    },
    output: {
      schema: OBJECT_OUTPUT,
      render: (args, value) => textBlock(renderModels(value, args.keyword)),
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const keyword = typeof args?.keyword === 'string' ? args.keyword.trim().toLowerCase() : ''
      const value = await listModels(resolved(), Number.isInteger(args?.port) ? { port: args.port } : {})
      if (keyword === '') return value
      const models = value.models.filter(model => model.id.toLowerCase().includes(keyword)
        || model.rows.some(row => row.variant.toLowerCase().includes(keyword) || row.note.toLowerCase().includes(keyword)))
      return { ...value, models, modelCount: models.length }
    },
  })
}
