/**
 * Client half: one dedicated row for `subagent_task` calls.
 *
 * The Tool row slot is keyed by tool name, so registering this key replaces
 * the generic "tool call" row for our tool only: a task delegation reads as a
 * task (badge + description) instead of an anonymous tool invocation.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-task-delegate',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Read one string argument without trusting the streamed block shape. */
    function argText(block, name) {
      try {
        const value = block?.args?.text?.(name)
        return typeof value === 'string' ? value.trim() : ''
      } catch {
        return ''
      }
    }

    /** First line of the task description, falling back to the prompt. */
    function taskSummary(block) {
      const description = argText(block, 'description') || argText(block, 'label')
      if (description !== '') return description.split(/\r?\n/u, 1)[0] ?? ''
      const prompt = argText(block, 'prompt')
      return prompt === '' ? '' : prompt.split(/\r?\n/u, 1)[0] ?? ''
    }

    /**
     * One-line task row built from the app's own design tokens, so its ink and
     * type match the shipped tool rows instead of approximating them with
     * opacity: [icon] gap6 [title] gap8 [dot] gap8 [summary FILL] [TASK].
     * @param props - Tool call block supplied by the keyed Tool row slot.
     */
    function TaskRow(props) {
      const summary = taskSummary(props?.block)
      return h('div', {
        title: summary,
        style: {
          display: 'flex',
          alignItems: 'center',
          padding: '2px 0',
          fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
          lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))',
          color: 'var(--dsw-alias-label-secondary)',
        },
      },
      h('svg', {
        viewBox: '0 0 16 16',
        width: 14,
        height: 14,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        style: { flexShrink: 0, color: 'var(--dsw-alias-label-tertiary)' },
      },
      h('rect', { x: 2.5, y: 3.6, width: 11, height: 9.9, rx: 2 }),
      h('path', { d: 'M5.5 3.6V2.6h5v1' }),
      h('path', { d: 'M5.5 7.6h5M5.5 10.2h3.2' })),
      h('span', { style: { marginLeft: 6, flexShrink: 0, fontWeight: 400 } }, '任务委派'),
      h('span', {
        'aria-hidden': 'true',
        style: {
          flexShrink: 0,
          width: 2,
          height: 2,
          borderRadius: 1,
          margin: '0 8px',
          background: 'var(--dsw-alias-label-caption)',
        },
      }),
      h('span', {
        style: {
          flex: '1 1 auto',
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        },
      }, summary),
      h('span', {
        style: {
          flexShrink: 0,
          marginLeft: 8,
          fontSize: 'calc(var(--dsh-content-font-size-secondary, 13px) - 2px)',
          letterSpacing: '0.08em',
          color: 'var(--dsw-alias-label-caption)',
        },
      }, 'TASK'))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('tool.call.toolview', function* () {
          yield ctx.slots.register({
            name: 'tool.call.toolview',
            key: 'subagent_task',
            locale: 'conversation',
          }, TaskRow)
        })
      },
    }
  },
})
