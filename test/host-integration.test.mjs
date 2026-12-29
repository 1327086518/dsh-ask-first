import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  ASK_FIRST_GUIDANCE,
  COMMAND,
  COMMAND_VERSION,
  PROJECTION_KEY,
  apply,
  emptyState,
  foldAskFirst,
  parseSwitchCommand,
  projectionDefinition,
} from '../index.js'

function event(seq, type, data) {
  return { seq, type, data }
}

function commandEvent(seq, args, source = { kind: 'user' }) {
  return event(seq, 'command/run', { commandId: `cmd-${seq}`, name: COMMAND, args: JSON.stringify(args), source })
}

function fold(events, inheritedEventCount = 0) {
  return events.reduce(foldAskFirst, emptyState(inheritedEventCount))
}

test('only the version 2 switch payload is accepted', () => {
  assert.deepEqual(parseSwitchCommand('{"op":"on","v":2}'), { op: 'on' })
  assert.deepEqual(parseSwitchCommand(' {"v":2,"op":"off"} '), { op: 'off' })
  for (const raw of [
    'on', 'off', '{"op":"on"}', '{"op":"on","v":1}', '{"op":"toggle","v":2}',
    '{"op":"on","v":3}', '{"op":"on","v":"2"}', 'not json', '', null, undefined,
  ]) {
    assert.equal(parseSwitchCommand(raw), null, `rejected: ${String(raw)}`)
  }
})

test('the switch is durable, idempotent and never changes on chat content', () => {
  const initial = emptyState()
  assert.equal(initial.version, 2)
  assert.equal(initial.enabled, false)
  assert.equal(foldAskFirst(initial, commandEvent(1, { op: 'on', v: 1 })).enabled, false, 'old clients do not arm')

  const on = foldAskFirst(initial, commandEvent(2, { op: 'on', v: 2 }))
  assert.equal(on.enabled, true)
  assert.equal(on.view.status, 'on')
  assert.equal(foldAskFirst(on, commandEvent(3, { op: 'on', v: 2 })), on, 'repeated on keeps the same state')

  for (const unrelated of [
    event(4, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '直接做' }] }),
    event(5, 'tool/call', { name: 'ask_user_question', callId: 'q1', arguments: '{}' }),
    event(6, 'tool/result', { message: { role: 'tool', toolCallId: 'q1', content: [] } }),
    event(7, 'user/message', { source: { kind: 'user-question-reply', callId: 'q1', outcome: 'answered' } }),
    event(8, 'assistant/message', { message: { role: 'assistant', content: [] } }),
    event(9, 'action-cards/decision', { action: 'ask_first_confirm', phase: 'approved' }),
    commandEvent(10, { op: 'on', v: 2 }, { kind: 'model' }),
    commandEvent(11, { op: 'off', v: 1 }),
  ]) {
    assert.equal(foldAskFirst(on, unrelated), on, `${unrelated.type} must not switch it off`)
  }

  const off = foldAskFirst(on, commandEvent(12, { op: 'off', v: 2 }))
  assert.equal(off.enabled, false)
  assert.equal(off.view.status, 'off')
  assert.equal(foldAskFirst(off, commandEvent(13, { op: 'off', v: 2 })), off, 'repeated off keeps the same state')
})

test('a fork inherits the preference and can then switch independently', () => {
  const inherited = [commandEvent(1, { op: 'on', v: 2 })]
  const fork = fold(inherited, 2)
  assert.equal(fork.enabled, true, 'the conversation preference carries into its fork')
  assert.equal(fork.inheritedEventCount, 2)
  const closed = foldAskFirst(fork, commandEvent(3, { op: 'off', v: 2 }))
  assert.equal(closed.enabled, false)
  assert.equal(fork.enabled, true, 'closing the fork leaves the source state untouched')
  const fresh = fold([commandEvent(3, { op: 'on', v: 2 })], 2)
  assert.equal(fresh.enabled, true, 'a fork may also switch on for itself')
})

test('the projection publishes only off and on', () => {
  assert.equal(projectionDefinition.key, PROJECTION_KEY)
  assert.equal(projectionDefinition.stateVersion, 2)
  assert.equal(projectionDefinition.wire.summary, false)
  assert.deepEqual(projectionDefinition.wire.viewSchema.parse({ status: 'off' }), { status: 'off' })
  assert.deepEqual(projectionDefinition.wire.viewSchema.parse({ status: 'on' }), { status: 'on' })
  assert.throws(() => projectionDefinition.wire.viewSchema.parse({ status: 'clarifying' }))
  assert.throws(() => projectionDefinition.stateSchema.parse({ version: 1, enabled: true, view: { status: 'on' } }))
  assert.throws(() => projectionDefinition.stateSchema.parse({ version: 2, inheritedEventCount: 0, enabled: true, view: { status: 'off' } }))
  assert.throws(() => projectionDefinition.stateSchema.parse({ version: 2, inheritedEventCount: -1, enabled: false, view: { status: 'off' } }))
  assert.doesNotThrow(() => projectionDefinition.stateSchema.parse(emptyState()))
  assert.equal(projectionDefinition.apply(emptyState(), commandEvent(1, { op: 'on', v: 2 })).view.status, 'on')
})

test('host uses no approval service, model calls, wakeups or tool guard', async () => {
  const seen = { registers: 0, prompt: null, command: null }
  const ctx = {
    // Deliberately omit actionCards, agents, tools and event listeners: the new
    // plugin must load without any of the approval machinery.
    sessionProjections: {
      async register(definition) {
        seen.registers += 1
        assert.equal(definition, projectionDefinition)
        return {
          stateOf(session) {
            return session.events.reduce(foldAskFirst, emptyState(session.header.inheritedEventCount || 0))
          },
        }
      },
    },
    commands: { register(definition) { seen.command = definition } },
    systemPrompt: { section(definition) { seen.prompt = definition } },
    effect(fn) { return fn() },
  }
  await apply(ctx)
  assert.equal(seen.registers, 1)
  assert.equal(seen.prompt.name, 'ask-first')
  assert.equal(seen.prompt.order, 460)
  assert.equal(seen.prompt.interpolate, false)

  const root = { header: { origin: 'root' }, events: [] }
  assert.equal(seen.prompt.text({ session: root }), '')
  root.events.push(commandEvent(1, { op: 'on', v: 2 }))
  assert.equal(seen.prompt.text({ session: root }), ASK_FIRST_GUIDANCE)
  assert.equal(seen.prompt.text({ session: { ...root, header: { origin: 'subagent' } } }), '')
  assert.equal(seen.prompt.text({}), '')
  assert.equal(seen.prompt.text({ session: { header: { origin: 'root' }, get events() { throw new Error('broken log') } } }), '')
  root.events.push(commandEvent(2, { op: 'off', v: 2 }))
  assert.equal(seen.prompt.text({ session: root }), '')

  const handler = seen.command.handler
  assert.equal(handler({ agent: { session: root }, rawInput: '{"op":"on","v":2}' }).kind, 'success')
  assert.match(handler({ agent: { session: root }, rawInput: '{"op":"on","v":2}' }).text, /已开启/)
  assert.match(handler({ agent: { session: root }, rawInput: '{"op":"off","v":2}' }).text, /已关闭/)
  assert.equal(handler({ agent: { session: root }, rawInput: '{"op":"on"}' }).kind, 'error')
  assert.equal(handler({ agent: { session: { header: { origin: 'subagent' } } }, rawInput: '{"op":"on","v":2}' }).kind, 'error')
})

test('guidance asks only genuine unknowns through the native card and continues directly', async () => {
  assert.equal(COMMAND_VERSION, 2)
  assert.match(ASK_FIRST_GUIDANCE, /确实会改变目标、范围或做法的未知点/)
  assert.match(ASK_FIRST_GUIDANCE, /没有这样的疑点就直接做，不凑问题/)
  assert.match(ASK_FIRST_GUIDANCE, /直接调用原生 ask_user_question/)
  assert.match(ASK_FIRST_GUIDANCE, /优先给能区分的选项/)
  assert.match(ASK_FIRST_GUIDANCE, /允许用户自填答案/)
  assert.match(ASK_FIRST_GUIDANCE, /不要把问题先写成自己的清单、表格或问卷/)
  assert.match(ASK_FIRST_GUIDANCE, /不要问“是否按这个方案做”“可以开始吗”这类变相批准/)
  assert.match(ASK_FIRST_GUIDANCE, /得到回答后直接继续并完成/)
  assert.match(ASK_FIRST_GUIDANCE, /不要复述完整方案/)
  assert.match(ASK_FIRST_GUIDANCE, /回答仍留下真正影响继续执行的疑点时/)
  assert.match(ASK_FIRST_GUIDANCE, /用户明确说“不用问，直接做”时，照办/)

  const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
  for (const forbidden of [
    'actionCards', 'action-card', 'ask_first_confirm', 'approvedGuidance', 'reviseGuidance',
    'tools.guard', 'agent/pre-step', 'followup(', 'APPROVAL_PHRASES', 'inspiration-board-update',
  ]) {
    assert.ok(!source.includes(forbidden), `approval machinery is gone: ${forbidden}`)
  }
})
