// Smoke test for llama_list with a fake Host context.
import assert from 'node:assert/strict'

// Keep the test offline and deterministic even on a machine with a live server
// or a populated local GGUF cache.
process.env.LLAMA_GGUF_ROOTS = ''

const moduleUrl = new URL('../index.js', import.meta.url).href
const { apply } = await import(moduleUrl)

function makeContext() {
  const tools = new Map()
  return {
    tools,
    ctx: {
      logger: { info: () => {}, warn: () => {} },
      effect: (fn) => { const off = fn(); return () => off?.() },
      on: () => () => {},
      tools: { register: (definition) => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } },
    },
  }
}

const { ctx, tools } = makeContext()
await apply(ctx, { port: 8899 })
const list = tools.get('llama_list')
assert.ok(list !== undefined, 'llama_list is registered')
console.log('tool registered; keyword param:', list.parameters.properties.keyword.type)

const all = await list.execute({ port: 1 })
console.log('--- all ---')
console.log(list.output.render({ port: 1 }, all))
assert.ok(all.models.some((model) => model.id.includes('Qwen4')), 'documented Qwen4 row is present')
assert.ok(all.models.some((model) => model.rows.length > 0), 'at least one model carries a recommendation')

const filtered = await list.execute({ keyword: 'qwen4', port: 1 })
console.log('--- keyword qwen4 ---')
console.log(list.output.render({ keyword: 'qwen4', port: 1 }, filtered))
assert.equal(filtered.modelCount, 1, 'keyword narrows to one model')
assert.match(filtered.models[0].id, /Qwen4/)

const byNote = await list.execute({ keyword: 'mtp', port: 1 })
assert.ok(byNote.modelCount >= 1, 'keyword also matches the note text')

const miss = await list.execute({ keyword: 'zzz-not-a-model', port: 1 })
console.log('--- keyword miss ---')
console.log(list.output.render({ keyword: 'zzz-not-a-model', port: 1 }, miss))
assert.equal(miss.modelCount, 0)

const stopped = await list.execute({ port: 1 })
console.log('--- port 1 (nothing listening) ---')
console.log(list.output.render({}, stopped))
assert.equal(stopped.state, 'stopped')
assert.ok(stopped.models.length > 0, 'documented profiles still answer while stopped')

console.log('all llama_list tests passed')
