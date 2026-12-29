/* 先问再做（Ask first）browser half: one switch, nothing else. */
window.__ModuleLoader__.load({
  id: 'dsh-ask-first',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const NS = 'askFirst'
    const COMMAND = 'askfirst'
    const PROJECTION_KEY = 'askFirst'
    const COMMAND_VERSION = 2
    const OUT_PREFIX = '〔先问再做〕'

    const DICT = {
      zh: {
        appName: '先问再做',
        button: '先问再做',
        buttonOn: '先问再做 · 已开',
        titleOff: '开启先问再做：只在真正有疑问时直接问你，回答后直接继续',
        titleOn: '先问再做已开启：只在真正有疑问时提问，回答后直接继续；再点一次关闭',
        titleDisable: '关闭先问再做',
        toggleFailed: '切换先问再做失败：{msg}',
        unavailable: '开关服务暂时不可用，请稍后再试',
      },
      en: {
        appName: 'Ask first',
        button: 'Ask first',
        buttonOn: 'Ask first · On',
        titleOff: 'Turn on Ask first: only genuine uncertainties are asked, then work continues directly',
        titleOn: 'Ask first is on: only genuine uncertainties are asked, with no approval step; click again to turn off',
        titleDisable: 'Turn off Ask first',
        toggleFailed: 'Could not switch Ask first: {msg}',
        unavailable: 'The switch service is unavailable; try again in a moment',
      },
    }

    let localeApi = null

    function activeLang() {
      try {
        const snapshot = localeApi && typeof localeApi.getLocale === 'function' ? localeApi.getLocale() : null
        const id = String((snapshot && (snapshot.active || snapshot.id)) || 'zh')
        return id.toLowerCase().startsWith('zh') ? 'zh' : 'en'
      } catch {
        return 'zh'
      }
    }

    function T(key, vars) {
      const dict = DICT[activeLang()] || DICT.zh
      let text = dict[key] !== undefined ? dict[key] : (DICT.zh[key] !== undefined ? DICT.zh[key] : key)
      if (vars) {
        for (const name of Object.keys(vars)) text = text.split('{' + name + '}').join(String(vars[name]))
      }
      return text
    }

    function useLocaleTick() {
      const [, setTick] = useState(0)
      useEffect(() => {
        if (!localeApi || typeof localeApi.subscribe !== 'function') return undefined
        return localeApi.subscribe(() => setTick(value => value + 1))
      }, [])
    }

    const services = { sessions: null, conversation: null }

    function errorText(error) {
      return error && error.message ? String(error.message) : String(error)
    }

    function cleanOutcome(text) {
      let value = String(text || '')
      if (value.startsWith(OUT_PREFIX)) value = value.slice(OUT_PREFIX.length).trim()
      return value
    }

    function sessionInputFor(sessionId) {
      try {
        const binding = services.sessions && typeof services.sessions.binding === 'function'
          ? services.sessions.binding(sessionId)
          : undefined
        const conversation = services.conversation
        if (!binding || !conversation || !conversation.input || typeof conversation.input.for !== 'function') return undefined
        return conversation.input.for(binding.ctx)
      } catch {
        return undefined
      }
    }

    function AskIcon({ size = 14 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true',
        style: { display: 'block', flex: 'none' },
      },
        h('path', { d: 'M5.5 4.5h13a2.5 2.5 0 0 1 2.5 2.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.7 3v-3H5.5A2.5 2.5 0 0 1 3 15V7a2.5 2.5 0 0 1 2.5-2.5Z', fill: 'currentColor', opacity: 0.15 }),
        h('path', { d: 'M5.5 4.5h13a2.5 2.5 0 0 1 2.5 2.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.7 3v-3H5.5A2.5 2.5 0 0 1 3 15V7a2.5 2.5 0 0 1 2.5-2.5Z', stroke: 'currentColor', strokeWidth: 1.8, strokeLinejoin: 'round' }),
        h('path', { d: 'M9.1 9.1a3 3 0 1 1 4.8 2.35c-.95.68-1.6 1.17-1.6 2.2', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' }),
        h('circle', { cx: 12.3, cy: 16.35, r: 1.05, fill: 'currentColor' }),
      )
    }

    function AskFirstSwitch({ sessionId, useProjection }) {
      useLocaleTick()
      const projection = typeof useProjection === 'function' ? useProjection(PROJECTION_KEY) : undefined
      const [busy, setBusy] = useState(false)
      const [pending, setPending] = useState(null)
      const projected = projection && (projection.status === 'on' || projection.status === 'off') ? projection.status : null
      const active = pending !== null ? pending === 'on' : projected === 'on'

      useEffect(() => {
        if (pending !== null && projected === pending) setPending(null)
      }, [pending, projected])

      const notify = (level, text) => {
        const input = sessionInputFor(sessionId)
        if (input && typeof input.notify === 'function') {
          try { input.notify(level, text) } catch { /* notices are best-effort */ }
        }
      }

      const toggle = async () => {
        if (busy || pending !== null || projected === null || !sessionId) return
        const target = projected === 'on' ? 'off' : 'on'
        setBusy(true)
        try {
          const payload = JSON.stringify({ op: target, v: COMMAND_VERSION })
          const result = await services.remote.commands.execute(sessionId, '/' + COMMAND + ' ' + payload, [])
          if (!result || result.ok !== true) {
            const error = result && result.error
            notify('error', T('toggleFailed', { msg: (error && (error.message || error.code)) || T('unavailable') }))
            return
          }
          const value = result.value
          if (!value) {
            notify('error', T('toggleFailed', { msg: T('unavailable') }))
            return
          }
          if (value.result && value.result.kind === 'error') {
            notify('error', T('toggleFailed', { msg: cleanOutcome(value.result.text) || T('unavailable') }))
            return
          }
          // The command is now in the log. Keep the button disabled and show
          // the confirmed target until the conversation projection catches up.
          setPending(target)
        } catch (error) {
          notify('error', T('toggleFailed', { msg: errorText(error) }))
        } finally {
          setBusy(false)
        }
      }

      return h('div', { className: 'dsh-askfirst-controls', 'data-ask-first-controls': '' },
        h('button', {
          type: 'button',
          className: 'dsh-askfirst-chip' + (active ? ' is-active' : ''),
          disabled: busy || pending !== null || projected === null || !sessionId,
          'aria-pressed': active,
          'aria-label': T('button'),
          title: active ? T('titleDisable') : T('titleOff'),
          onClick: toggle,
        },
          h(AskIcon, { size: 14 }),
          h('span', { className: 'dsh-askfirst-chip-label' }, busy || projected === null ? T('appName') + '…' : active ? T('buttonOn') : T('button')),
          active ? h('span', { className: 'dsh-askfirst-live-dot', 'aria-hidden': 'true' }) : null,
        ),
      )
    }

    function switchDefinition() {
      return {
        kind: 'ask-first-switch',
        target: 'chat',
        match(event) {
          if (event.type === 'command/run' && event.data && event.data.name === COMMAND) {
            return { id: String(event.data.commandId), role: 'start', exclusive: true }
          }
          if (event.type === 'command/done' && event.data && typeof event.data.text === 'string' && event.data.text.startsWith(OUT_PREFIX)) {
            return { id: String(event.data.commandId), role: 'update', exclusive: true }
          }
          return null
        },
        start(_context, match) {
          return { id: String(match.event.data && match.event.data.commandId || '') }
        },
        update(context) {
          return context.state
        },
        buildViewNode() {
          return null
        },
      }
    }

    const CSS = `
.dsh-askfirst-controls{display:inline-flex;align-items:center;gap:4px;flex:none}
.dsh-askfirst-chip{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:28px;padding:0 10px;border:1px solid transparent;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent);color:var(--dsw-alias-brand-primary);font-family:inherit;font-size:13px;font-weight:550;line-height:20px;white-space:nowrap;cursor:pointer;transition:background-color .14s ease,border-color .14s ease,color .14s ease,box-shadow .14s ease}
.dsh-askfirst-chip:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-label-primary) 12%,transparent)}
.dsh-askfirst-chip.is-active{color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 17%,var(--dsw-alias-bg-layer-1));border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 72%,var(--dsw-alias-border-l1));box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,transparent)}
.dsh-askfirst-chip.is-active:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-brand-primary) 25%,var(--dsw-alias-bg-layer-1))}
.dsh-askfirst-chip:disabled{opacity:.55;cursor:default}
.dsh-askfirst-chip:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dsh-askfirst-live-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none;box-shadow:0 0 0 3px color-mix(in srgb,currentColor 20%,transparent);animation:dsh-askfirst-pulse 1.8s ease-in-out infinite}
@media (prefers-reduced-motion:reduce){.dsh-askfirst-chip{transition:none}.dsh-askfirst-live-dot{animation:none}}
@keyframes dsh-askfirst-pulse{0%,100%{opacity:.55;transform:scale(.9)}50%{opacity:1;transform:scale(1.08)}}
`

    return {
      inject: ['slots', 'sessions', 'conversation', 'locale', 'uiConversation', 'remote', 'remote:commands'],
      apply(ctx) {
        const locale = (typeof ctx.get === 'function' ? ctx.get('locale') : undefined) || ctx.locale || null
        localeApi = locale
        if (locale && typeof locale.register === 'function') {
          ctx.effect(() => {
            try {
              const dispose = locale.register(NS, { zh: DICT.zh, en: DICT.en })
              return typeof dispose === 'function' ? dispose : () => {}
            } catch {
              return () => {}
            }
          }, 'ask-first: dictionaries')
        }
        services.sessions = ctx.sessions || null
        services.conversation = (typeof ctx.get === 'function' ? ctx.get('conversation') : undefined) || ctx.conversation || null
        services.remote = ctx.remote || null

        ctx.effect(() => {
          const style = document.createElement('style')
          style.id = 'dsh-ask-first-style'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => {
            if (style.parentNode) style.parentNode.removeChild(style)
          }
        }, 'ask-first: styles')

        if (ctx.uiConversation && ctx.uiConversation.events) {
          ctx.effect(() => ctx.uiConversation.events.register(switchDefinition()), 'ask-first: hidden switch')
        }

        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'ask-first.controls',
          order: 30,
        }, AskFirstSwitch))
      },
    }
  },
})
