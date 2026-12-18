/**
 * Client half of preset-tool-filter: a "Run self-check" action at the head of
 * this bundle's plugin detail page. Opening it asks the Host for a fresh
 * Host-versus-preset comparison and shows the result in a dialog. It creates no
 * Agent and writes no log.
 */

window.__ModuleLoader__.load({
  id: '@local/preset-tool-filter',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React
    const NS = 'preset-tool-filter'
    const PACKAGE_NAME = '@local/preset-tool-filter'
    const SELF_CHECK_ROUTE = 'api/preset-tool-filter.selfcheck'
    const TITLE_ID = 'dsh-preset-tool-filter-selfcheck-title'

    const zh = {
      title: '提示词白名单自检',
      run: '运行自检',
      close: '关闭',
      running: '正在检查…',
      description: '读取当前 Host 提示标签和每个预设的有效提示，列出被 preset 覆盖的标签，以及按 allowPrompt 会隐藏的 Host 标签。',
      scopeNote: '只比较 Host 与 preset 作用域；agent 作用域的提示标签不在范围内。不会创建 Agent，也不会写入日志。',
      noTargets: '没有找到带 presetId 的 allowPrompt 配置。请在 preset 的 preset-tool-filter 行配置 presetId 和 allowPrompt。',
      failed: '自检失败：{message}',
      hostCount: 'Host 标签 {count} 个',
      overridden: 'Preset 已覆盖并自动保留',
      hidden: '按 allowPrompt 隐藏',
      allowNotHost: 'allowPrompt 中未出现在 Host 的标签',
      allHost: '全部 Host 提示标签（{count}）',
      sections: '段',
      contexts: '上下文',
      none: '无',
      errors: '错误',
      collisionUnavailable: '未能比较 preset 作用域（{status}）',
      unknownPreset: '(未知 preset)',
    }
    const en = {
      title: 'Prompt allowlist self-check',
      run: 'Run self-check',
      close: 'Close',
      running: 'Checking…',
      description: 'Reads the current Host prompt tags and each preset’s effective prompt, listing tags overridden by the preset and Host tags hidden by allowPrompt.',
      scopeNote: 'Compares Host and preset scopes only; agent-scoped prompt tags are outside this check. It creates no Agent and writes no log.',
      noTargets: 'No allowPrompt configuration with a presetId was found. Set presetId and allowPrompt on the preset’s preset-tool-filter row.',
      failed: 'Self-check failed: {message}',
      hostCount: 'Host tags: {count}',
      overridden: 'Overridden by the preset (kept)',
      hidden: 'Hidden by allowPrompt',
      allowNotHost: 'allowPrompt names not in Host',
      allHost: 'All Host prompt tags ({count})',
      sections: 'Sections',
      contexts: 'Contexts',
      none: 'None',
      errors: 'Errors',
      collisionUnavailable: 'Could not compare the preset scope ({status})',
      unknownPreset: '(unknown preset)',
    }

    const CSS = `
.dsh-ptf-trigger { display: inline-flex; align-items: center; justify-content: center; flex: none; height: 28px; padding: 0 10px; border: 1px solid var(--dsw-alias-border-l3); border-radius: 6px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 20px; font-weight: 500; cursor: pointer; }
.dsh-ptf-trigger:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
@media (hover: hover) { .dsh-ptf-trigger:hover { background: var(--dsw-alias-interactive-bg-hover); } }
.dsh-ptf-dialog { width: min(640px, calc(100vw - 32px)); max-height: min(80vh, 760px); margin: auto; padding: 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); overflow: hidden; box-shadow: 0 20px 60px rgba(0, 0, 0, 0.24); }
.dsh-ptf-dialog::backdrop { background: rgba(0, 0, 0, 0.36); }
.dsh-ptf-dialog-shell { display: flex; flex-direction: column; max-height: min(80vh, 760px); min-width: 0; }
.dsh-ptf-dialog-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 16px 20px 0; }
.dsh-ptf-dialog-title { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }
.dsh-ptf-close { flex: none; padding: 4px 8px; border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 20px; cursor: pointer; }
@media (hover: hover) { .dsh-ptf-close:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); } }
.dsh-ptf-close:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dsh-ptf-dialog-body { display: flex; flex-direction: column; gap: 12px; min-height: 0; padding: 12px 20px 20px; overflow: auto; }
.dsh-ptf-desc { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }
.dsh-ptf-note { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.dsh-ptf-results { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.dsh-ptf-target { display: flex; flex-direction: column; gap: 10px; min-width: 0; padding: 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-base); }
.dsh-ptf-target-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; min-width: 0; }
.dsh-ptf-preset { font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-primary); font-weight: 600; }
.dsh-ptf-row { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.dsh-ptf-label { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-ptf-tags { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
.dsh-ptf-tag { padding: 0 6px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 11px; line-height: 18px; overflow-wrap: anywhere; }
.dsh-ptf-none { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.dsh-ptf-error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; white-space: pre-wrap; }
.dsh-ptf-errors { display: flex; flex-direction: column; gap: 4px; }
.dsh-ptf-details { min-width: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsh-ptf-details > summary { cursor: pointer; }
.dsh-ptf-detail-body { display: flex; flex-direction: column; gap: 6px; padding-top: 6px; }
`

    function isOurSubject(subject) {
      return subject !== null && typeof subject === 'object'
        && (subject.kind === 'bundle' || subject.kind === 'row')
        && subject.pkg?.name === PACKAGE_NAME
    }

    function unique(values) {
      return [...new Set(values)]
    }

    function chips(values) {
      if (!Array.isArray(values) || values.length === 0) return null
      return h('div', { className: 'dsh-ptf-tags' },
        values.map((value, index) => h('code', { key: `${index}:${value}`, className: 'dsh-ptf-tag' }, value)))
    }

    function TagRow({ t, label, values }) {
      const items = Array.isArray(values) ? values : []
      return h('div', { className: 'dsh-ptf-row' },
        h('span', { className: 'dsh-ptf-label' }, label),
        items.length === 0 ? h('span', { className: 'dsh-ptf-none' }, t('none')) : chips(items))
    }

    function TargetCard({ t, target }) {
      const sections = Array.isArray(target.hostSections) ? target.hostSections : []
      const contexts = Array.isArray(target.hostContexts) ? target.hostContexts : []
      const overridden = unique([
        ...(Array.isArray(target.overriddenSections) ? target.overriddenSections : []),
        ...(Array.isArray(target.overriddenContexts) ? target.overriddenContexts : []),
      ])
      const hidden = unique([
        ...(Array.isArray(target.hiddenSections) ? target.hiddenSections : []),
        ...(Array.isArray(target.hiddenContexts) ? target.hiddenContexts : []),
      ])
      const errors = Array.isArray(target.errors) ? target.errors.filter((entry) => typeof entry === 'string') : []
      const hostCount = sections.length + contexts.length
      const preset = typeof target.presetId === 'string' && target.presetId !== '' ? target.presetId : t('unknownPreset')
      return h('div', { className: 'dsh-ptf-target' },
        h('div', { className: 'dsh-ptf-target-head' },
          h('code', { className: 'dsh-ptf-preset' }, preset),
          h('span', { className: 'dsh-ptf-label' }, t('hostCount', { count: hostCount }))),
        target.collisionCheck !== 'ok'
          ? h('p', { className: 'dsh-ptf-error' }, t('collisionUnavailable', { status: target.collisionCheck }))
          : null,
        errors.length > 0
          ? h('div', { className: 'dsh-ptf-row' },
            h('span', { className: 'dsh-ptf-label' }, t('errors')),
            h('div', { className: 'dsh-ptf-errors' },
              errors.map((message, index) => h('p', { key: `${index}:${message}`, className: 'dsh-ptf-error' }, message))))
          : null,
        h(TagRow, { t, label: t('overridden'), values: overridden }),
        h(TagRow, { t, label: t('hidden'), values: hidden }),
        h(TagRow, { t, label: t('allowNotHost'), values: target.allowNotHost }),
        h('details', { className: 'dsh-ptf-details' },
          h('summary', null, t('allHost', { count: hostCount })),
          h('div', { className: 'dsh-ptf-detail-body' },
            h(TagRow, { t, label: t('sections'), values: sections }),
            h(TagRow, { t, label: t('contexts'), values: contexts }))))
    }

    function SelfCheckAction({ subject, t }) {
      if (!isOurSubject(subject)) return null
      return h(SelfCheckButton, { t })
    }

    function SelfCheckButton({ t }) {
      const [open, setOpen] = useState(false)
      const [state, setState] = useState({ status: 'idle', targets: [], error: undefined })
      const dialogRef = useRef(null)

      useEffect(() => {
        const dialog = dialogRef.current
        if (dialog === null) return
        try {
          if (open) {
            if (!dialog.open) dialog.showModal()
          } else if (dialog.open) {
            dialog.close()
          }
        } catch {
          /* Leave the detail action usable if the browser refuses the dialog operation. */
        }
      }, [open])

      async function runCheck() {
        setOpen(true)
        setState({ status: 'loading', targets: [], error: undefined })
        try {
          const transport = globalThis.__DSH_TRANSPORT__
          const fetcher = typeof transport?.fetch === 'function' ? transport.fetch.bind(transport) : null
          const url = new URL(SELF_CHECK_ROUTE, document.baseURI)
          const init = {
            method: 'GET',
            headers: { accept: 'application/json' },
            credentials: 'include',
            cache: 'no-store',
          }
          const response = fetcher === null ? await fetch(url, init) : await fetcher(url, init)
          const text = await response.text()
          let payload
          try {
            payload = JSON.parse(text)
          } catch {
            payload = undefined
          }
          if (!response.ok || payload === null || typeof payload !== 'object' || payload.ok !== true) {
            const message = payload !== null && typeof payload === 'object' && typeof payload.error === 'string'
              ? payload.error
              : text || `HTTP ${response.status}`
            throw new Error(message)
          }
          setState({
            status: 'done',
            targets: Array.isArray(payload.targets) ? payload.targets : [],
            error: undefined,
          })
        } catch (error) {
          setState({
            status: 'error',
            targets: [],
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }

      function close() {
        setOpen(false)
      }

      let result
      if (state.status === 'loading') {
        result = h('p', { className: 'dsh-ptf-none' }, t('running'))
      } else if (state.status === 'error') {
        result = h('p', { className: 'dsh-ptf-error', role: 'alert' }, t('failed', { message: state.error }))
      } else if (state.status === 'done') {
        result = state.targets.length === 0
          ? h('p', { className: 'dsh-ptf-none' }, t('noTargets'))
          : h('div', { className: 'dsh-ptf-results', 'aria-live': 'polite' },
            state.targets.map((target, index) => h(TargetCard, {
              key: `${typeof target?.presetId === 'string' ? target.presetId : 'preset'}:${index}`,
              t,
              target,
            })))
      }

      return h(React.Fragment, null,
        h('style', { key: 'styles' }, CSS),
        h('button', {
          type: 'button',
          className: 'dsh-ptf-trigger',
          'aria-haspopup': 'dialog',
          onClick: runCheck,
        }, t('run')),
        h('dialog', {
          ref: dialogRef,
          className: 'dsh-ptf-dialog',
          'aria-labelledby': TITLE_ID,
          onClose: close,
          onClick: (event) => {
            if (event.target === event.currentTarget) close()
          },
        },
        h('div', { className: 'dsh-ptf-dialog-shell' },
          h('div', { className: 'dsh-ptf-dialog-head' },
            h('h2', { id: TITLE_ID, className: 'dsh-ptf-dialog-title' }, t('title')),
            h('button', { type: 'button', className: 'dsh-ptf-close', onClick: close }, t('close'))),
          h('div', { className: 'dsh-ptf-dialog-body' },
            h('p', { className: 'dsh-ptf-desc' }, t('description')),
            h('p', { className: 'dsh-ptf-note' }, t('scopeNote')),
            result))))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'preset-tool-filter: locale')
        ctx.slots.inject('plugins.detail.actions', () => ctx.slots.register({
          name: 'plugins.detail.actions',
          id: 'preset-tool-filter.selfcheck',
          order: 100,
          locale: NS,
        }, SelfCheckAction))
      },
    }
  },
})
