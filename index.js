/**
 * 先问再做（Ask first）Host half.
 *
 * One durable, per-conversation switch and a short model instruction. Questions
 * use DSH's native ask_user_question card; this plugin has no approval flow,
 * custom action card, follow-up messages or tool gate.
 */
export const name = 'ask-first'
export const inject = ['commands', 'sessionProjections', 'systemPrompt']

export const COMMAND = 'askfirst'
export const PROJECTION_KEY = 'askFirst'
export const COMMAND_VERSION = 2

const OFF_VIEW = Object.freeze({ status: 'off' })
const ON_VIEW = Object.freeze({ status: 'on' })

export function emptyState(inheritedEventCount = 0) {
  return { version: 2, inheritedEventCount, enabled: false, view: OFF_VIEW }
}

/** Only the versioned switch command from the current client can change state. */
export function parseSwitchCommand(raw) {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text.startsWith('{')) return null
  try {
    const value = JSON.parse(text)
    if (!value || value.v !== COMMAND_VERSION || (value.op !== 'on' && value.op !== 'off')) return null
    return { op: value.op }
  } catch {
    return null
  }
}

/**
 * Pure session-data fold. Unrelated events and repeated switches keep the
 * same state reference. Commands from version 1 are deliberately ignored.
 *
 * @param {ReturnType<typeof emptyState>} state
 * @param {any} event
 */
export function foldAskFirst(state, event) {
  if (event?.type !== 'command/run' || event.data?.name !== COMMAND || event.data?.source?.kind !== 'user') return state
  const cmd = parseSwitchCommand(event.data.args)
  if (!cmd) return state
  const enabled = cmd.op === 'on'
  if (state.enabled === enabled) return state
  return { ...state, enabled, view: enabled ? ON_VIEW : OFF_VIEW }
}

const stateSchema = {
  parse(value) {
    if (!value || typeof value !== 'object' || value.version !== 2
      || typeof value.enabled !== 'boolean'
      || !Number.isInteger(value.inheritedEventCount) || value.inheritedEventCount < 0
      || !value.view || value.view.status !== (value.enabled ? 'on' : 'off')) {
      throw new Error('ask-first: invalid projected state')
    }
    return value
  },
}

const viewSchema = {
  parse(value) {
    if (!value || !['off', 'on'].includes(value.status)) {
      throw new Error('ask-first: invalid projected view')
    }
    return value
  },
}

export const projectionDefinition = {
  key: PROJECTION_KEY,
  stateVersion: 2,
  stateSchema,
  init: (_header, inheritedEventCount) => emptyState(Number(inheritedEventCount) || 0),
  apply: foldAskFirst,
  wire: { summary: false, viewSchema, view: state => state.view },
}

export const ASK_FIRST_GUIDANCE = [
  '【先问再做 · 当前对话已开启】',
  '用户希望你先弄清真正存疑的地方，再直接完成工作。这不是索要执行许可：不要写理解清单、确认单或大段方案让用户批准。',
  '- 先自行查清能查的事实：文件、截图、历史和运行环境。只把确实会改变目标、范围或做法的未知点留给用户；没有这样的疑点就直接做，不凑问题。',
  '- 需要提问时，直接调用原生 ask_user_question，把问题放进 DSH 原生提问卡。问题要短而具体，优先给能区分的选项，必要时标一个推荐项，并允许用户自填答案。不要把问题先写成自己的清单、表格或问卷。',
  '- 只问当前真正卡住做法的问题，通常一两个。不要问已经能从现有内容确定的事实，也不要问“是否按这个方案做”“可以开始吗”这类变相批准。',
  '- 得到回答后直接继续并完成，不要复述完整方案，不等“批准”或“理解一致”，也不要再给一张确认卡。回答仍留下真正影响继续执行的疑点时，可以继续用同样的原生提问卡追问；否则直接做。',
  '- 用户明确说“不用问，直接做”时，照办。',
].join('\n')

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export async function apply(ctx) {
  const projections = await ctx.sessionProjections.register(projectionDefinition)

  ctx.commands.register({
    name: COMMAND,
    description: '先问再做：开关当前对话的“真正存疑才提问”提示（由输入框旁的按钮自动调用）',
    handler: ({ agent, rawInput }) => {
      if (agent?.session?.header?.origin === 'subagent') {
        return { kind: 'error', text: '〔先问再做〕仅用于主对话' }
      }
      const cmd = parseSwitchCommand(rawInput)
      if (!cmd) return { kind: 'error', text: '〔先问再做〕开关版本已过期，请刷新页面后再试' }
      return cmd.op === 'on'
        ? { kind: 'success', text: '〔先问再做〕已开启：真正有疑问时直接问你' }
        : { kind: 'success', text: '〔先问再做〕已关闭' }
    },
  })

  ctx.systemPrompt.section({
    name: 'ask-first',
    order: 460,
    interpolate: false,
    text: (context) => {
      const session = context?.session
      if (!session || session.header?.origin === 'subagent') return ''
      try {
        const state = projections.stateOf(session)
        return state?.enabled ? ASK_FIRST_GUIDANCE : ''
      } catch {
        return ''
      }
    },
  })
}
