import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'

const Fragment = Symbol('Fragment')
function createElement(type, props, ...children) {
  return { type, props: { ...(props || {}), children: children.length <= 1 ? children[0] : children } }
}
const fakeReact = {
  Fragment,
  createElement,
  useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
  useEffect() {},
}

function textOf(node) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object' && typeof node.type === 'function') return textOf(node.type(node.props))
  if (typeof node === 'object' && node.type === Fragment) return textOf(node.props ? node.props.children : null)
  if (typeof node === 'object' && node.props) return textOf(node.props.children)
  return ''
}

function findAll(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out)
    return out
  }
  if (typeof node.type === 'function') {
    findAll(node.type(node.props), predicate, out)
    return out
  }
  if (node.type === Fragment) {
    findAll(node.props ? node.props.children : null, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  if (node.props) findAll(node.props.children, predicate, out)
  return out
}

let capturedModule = null
globalThis.window = {
  __ModuleLoader__: { load(definition) { capturedModule = definition } },
}
const styleNodes = []
globalThis.document = {
  createElement() { return { id: '', textContent: '', parentNode: null } },
  head: { appendChild(node) { node.parentNode = this; styleNodes.push(node) } },
}

await import('../client.js')
assert.ok(capturedModule, 'the browser module registers')
assert.equal(capturedModule.id, 'dsh-ask-first')
const plugin = capturedModule.factory(id => {
  assert.equal(id, 'react')
  return fakeReact
})
for (const service of ['slots', 'sessions', 'conversation', 'locale', 'remote:commands']) {
  assert.ok(plugin.inject.includes(service), `injects ${service}`)
}
assert.ok(!plugin.inject.includes('actionCards'), 'no custom action-card dependency')

const components = new Map()
const definitions = new Map()
const commandCalls = []
const notices = []
let localeRegistrations = 0
const locale = {
  getLocale() { return { active: 'zh' } },
  subscribe() { return () => {} },
  register() { localeRegistrations += 1; return () => {} },
}
const sessionInput = { notify(level, text) { notices.push({ level, text }) } }
const conversation = { input: { for() { return sessionInput } } }
const ctx = {
  locale,
  conversation,
  sessions: { binding(sessionId) { return { sessionId, ctx: { sessionId } } } },
  get(name) {
    if (name === 'locale') return locale
    if (name === 'conversation') return conversation
    return undefined
  },
  effect(fn) {
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  },
  slots: {
    inject(_key, install) { install(); return () => {} },
    register(options, component) {
      components.set(options.id || options.key, component)
      return () => components.delete(options.id || options.key)
    },
  },
  uiConversation: {
    events: { register(definition) { definitions.set(definition.kind, definition); return () => {} } },
  },
  remote: {
    commands: {
      async execute(sessionId, line, attachments) {
        commandCalls.push({ sessionId, line, attachments })
        if (ctx.failCommand) return { ok: false, error: { message: 'offline' } }
        if (ctx.commandError) return { ok: true, value: { commandId: 'cmd-smoke', result: { kind: 'error', text: '〔先问再做〕开关版本已过期，请刷新页面后再试' } } }
        return { ok: true, value: { commandId: 'cmd-smoke', result: { kind: 'success', text: '〔先问再做〕已开启' } } }
      },
    },
  },
}
ctx.failCommand = false
ctx.commandError = false

plugin.apply(ctx)
assert.equal(styleNodes.length, 1)
assert.ok(styleNodes[0].textContent.includes('.dsh-askfirst-chip'))
assert.ok(styleNodes[0].textContent.includes('--dsw-alias-brand-primary'))
assert.ok(styleNodes[0].textContent.includes('prefers-reduced-motion'))
for (const removed of ['dsh-askfirst-card', 'dsh-askfirst-btn', 'dsh-askfirst-more', 'is-waiting']) {
  assert.ok(!styleNodes[0].textContent.includes(removed), `removed style: ${removed}`)
}
assert.ok(localeRegistrations >= 1)
assert.ok(components.has('ask-first.controls'))
assert.deepEqual([...definitions.keys()], ['ask-first-switch'], 'only command output hiding remains')

const switchDef = definitions.get('ask-first-switch')
const switchRun = { type: 'command/run', seq: 2, data: { commandId: 'c1', name: 'askfirst', args: '{"op":"on","v":2}' } }
assert.deepEqual(switchDef.match(switchRun), { id: 'c1', role: 'start', exclusive: true })
assert.deepEqual(switchDef.match({ type: 'command/done', data: { commandId: 'c1', kind: 'success', text: '〔先问再做〕已开启' } }), { id: 'c1', role: 'update', exclusive: true })
assert.equal(switchDef.match({ type: 'command/run', data: { name: 'inspire' } }), null)
assert.equal(switchDef.buildViewNode(), null)

const controls = components.get('ask-first.controls')
function renderControls(projection) {
  return controls({ sessionId: 's1', useProjection(key) { return key === 'askFirst' ? projection : undefined } })
}

let tree = renderControls({ status: 'off' })
assert.match(textOf(tree), /先问再做/)
let button = findAll(tree, node => node.type === 'button')[0]
assert.equal(button.props['aria-pressed'], false)
assert.equal(button.props['aria-label'], '先问再做')
assert.match(button.props.title, /真正有疑问/)
await button.props.onClick()
assert.deepEqual(commandCalls[0], { sessionId: 's1', line: '/askfirst {"op":"on","v":2}', attachments: [] })

tree = renderControls(undefined)
button = findAll(tree, node => node.type === 'button')[0]
assert.equal(button.props.disabled, true, 'a projection that has not arrived is unknown, not off')
assert.equal(button.props['aria-pressed'], false)
assert.match(textOf(tree), /先问再做…/)

tree = renderControls({ status: 'on' })
assert.match(textOf(tree), /先问再做 · 已开/)
button = findAll(tree, node => node.type === 'button')[0]
assert.equal(button.props['aria-pressed'], true)
assert.match(button.props.title, /关闭/)
await button.props.onClick()
assert.deepEqual(commandCalls[1], { sessionId: 's1', line: '/askfirst {"op":"off","v":2}', attachments: [] })

tree = renderControls({ status: 'on' })
ctx.failCommand = true
await findAll(tree, node => node.type === 'button')[0].props.onClick()
assert.equal(notices.at(-1).level, 'error')
assert.match(notices.at(-1).text, /offline/)
ctx.failCommand = false

ctx.commandError = true
await findAll(tree, node => node.type === 'button')[0].props.onClick()
assert.match(notices.at(-1).text, /版本已过期/)
ctx.commandError = false

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
for (const removed of [
  'actionCards', 'ask_first_confirm', '我的理解', '请确认', '理解一致，开始', '继续问我',
  '也可以直接回复「批准」', '展开看具体理解', '收起细节', 'cardKicker', 'guidanceDefinition',
]) {
  assert.ok(!source.includes(removed), `approval UI is gone: ${removed}`)
}
assert.ok(source.includes("inject: ['slots', 'sessions', 'conversation', 'locale', 'uiConversation', 'remote', 'remote:commands']"))
