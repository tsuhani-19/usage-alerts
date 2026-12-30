// Usage Alerts for Claude Code.
//
// Claude Code tells this plugin how much of each limit is used and when it
// resets. The plugin draws that above the message box, and sends an alert when
// a level is crossed or a limit resets. It never reads prompts, code or logins.
// core.js decides; this file talks to Claude Code.
import {
  alertText, barParts, chatRequest, claim, cleanState, countdown, groupAlert, limitLine, observe, parseOptions, readLimits, settle, shareText,
  tidy, timeName,
} from './core.js'
import {
  boardIsDue, boardText, cleanBoardState, discord, leaseBoard, myEntry, visitBoard,
} from './board.js'

const COMMAND = 'usage-alerts'
const HELP = [
  '/usage-alerts                   show your usage and settings',
  '/usage-alerts share             post your usage to the group now',
  '/usage-alerts share <message>   post your usage with a message',
  '/usage-alerts board             see who in your group has Claude left',
  '/usage-alerts test              send a test alert',
].join('\n')

let config = parseOptions({})
let shown = {} // what the bar draws
let seenAt = 0 // when Claude Code last reported fresh figures
let keepsBoard = false // only a session that stays open looks after the board

export function register(on, options) {
  config = parseOptions(options)

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    if (e.isInteractive) {
      keepsBoard = true
      // Keeps the countdown fresh, and notices resets while nobody is typing.
      $.clock.every(60_000, () => update($))
      await update($)
    }
    try {
      await $.command.register({
        name: COMMAND,
        description: 'See your usage limits, or share them with your group',
        argumentHint: '[share <message> | board | test]',
      })
    } catch {
      $.ui.toast('Another plugin already uses /usage-alerts. Alerts still work.')
    }
    return started
  })

  // Raised after each turn, and whenever a limit moves by a whole percent.
  on('session.measure', async ($, e, next) => {
    await update($, e.rateLimits)
    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    return { text: await runCommand($, e.args), isTextDisplayOnly: true }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!config.showBar || e.props.hasSurvey) return next(e)
    const parts = barParts(shown, await $.clock.now(), e.props.bodyColumns)
    if (!parts.length) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const children = parts.flatMap((part, i) => [
      Text({ dimColor: true, children: `${i ? '   ' : ''}${part.label} ` }),
      Text({ color: part.color, children: part.meter }),
      Text({ dimColor: true, children: part.note }),
    ])
    return Box({ flexDirection: 'row', paddingX: 1, children })
  })
}

// Changes the saved state safely while other sessions change it too.
async function change($, edit) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const saved = await $.store.get('state', { isVersioned: true })
    const { state, result } = edit(saved.value)
    if (JSON.stringify(state) === JSON.stringify(saved.value)) return result
    const written = await $.store.set('state', state, { ifVersion: saved.version })
    if (written.isSet) return result
  }
  return undefined // very busy: the next update tries again
}

async function update($, rateLimits, withBoard = true) {
  try {
    const now = await $.clock.now()
    const usage = readLimits(rateLimits ?? (await $.session.usage()).rateLimits)
    const due = await change($, raw => {
      const state = observe(raw, usage, config, now)
      const alerts = claim(state, now)
      return { state, result: { alerts, windows: state.windows } }
    })
    if (!due) return
    // The saved figures come from every session, so they are at least as new.
    const current = Object.entries(usage).filter(([, w]) => w.resetsAt === undefined || w.resetsAt > now)
    shown = { ...Object.fromEntries(current), ...due.windows }
    $.ui.invalidate('ui.render')
    if (rateLimits) seenAt = now
    // Not awaited: the board must never hold up the session.
    if (withBoard && keepsBoard) void refreshBoard($, now)
    if (due.alerts.length) await deliver($, due.alerts)
  } catch (error) {
    // Never disturb the session. The next update tries again.
    $.ui.log(`usage check failed: ${error?.message ?? error}`, { to: 'debug' })
  }
}

// Visits the team board when it is this session's turn. Problems wait for the next visit.
async function refreshBoard($, now) {
  if (!config.board || config.target.type !== 'discord' || config.name === 'Someone' || !seenAt) return
  const mine = myEntry(config.name, shown, seenAt)
  if (!mine) return
  try {
    const saved = await $.store.get('board', { isVersioned: true })
    const state = cleanBoardState(saved.value)
    if (!boardIsDue(state, mine, now)) return
    const turn = await $.store.set('board', leaseBoard(state, now), { ifVersion: saved.version })
    if (!turn.isSet) return // another session on this computer has it
    const next = { at: now, busyUntil: 0, left: mine.left, resetsAt: mine.resetsAt }
    try {
      const visit = await visitBoard(discord(config.target.url, (url, init) => $.http.fetch(url, init)), mine, state.made, now)
      if (visit.made) next.made = visit.made
      next.checkBack = visit.wrote === true
    } catch (error) {
      next.error = boardProblem(error)
      if (state.made) next.made = state.made
    }
    await $.store.set('board', JSON.parse(JSON.stringify(next)))
  } catch (error) {
    $.ui.log(`board not updated: ${boardProblem(error)}`, { to: 'debug' })
  }
}

const boardProblem = error => error?.status ? refusal('discord', error.status) : 'discord could not be reached'

async function deliver($, alerts) {
  const outcomes = new Map()
  for (const alert of alerts) {
    if (!alert.shown && config.popups) await showHere($, alertText(alert))
    const error = await post($, groupAlert(alert, config))
    outcomes.set(alert.id, error)
    if (error && !alert.failures) $.ui.toast(`Couldn't reach your group: ${error}. Will retry.`)
  }
  const now = await $.clock.now()
  await change($, raw => ({ state: settle(raw, outcomes, now) }))
}

// A desktop notification, or a message inside Claude Code where there is none.
async function showHere($, text) {
  try {
    const sent = await $.ui.notify(text, { title: 'Claude usage' })
    if (sent.isSent && sent.channel !== 'terminal_bell') return
  } catch {
    // Fall through to the message.
  }
  $.ui.toast(text, { timeoutMs: 10_000 })
}

// Posts to the group. Returns '' or what went wrong, without the secret link.
async function post($, text) {
  if (config.target.type === 'none') return ''
  const { url, init } = chatRequest(config.target, text)
  try {
    const response = await $.http.fetch(url, init)
    if (response.ok) return ''
    return refusal(config.target.type, response.status)
  } catch {
    return `${config.target.type} could not be reached`
  }
}

function refusal(type, status) {
  if (type === 'discord' && status === 401) return 'discord says part of the link is wrong (401), so copy the whole link again'
  if (type === 'discord' && status === 404) return 'discord says this webhook was deleted (404), so make a new one'
  return [400, 401, 403, 404, 410].includes(status)
    ? `${type} refused the message (${status}), so check the link`
    : `${type} answered with error ${status}`
}

async function runCommand($, args) {
  const [word, ...rest] = args.trim().split(/\s+/)
  const action = word.toLowerCase()
  const message = tidy(rest.join(' '), 500)
  const target = config.target
  if (action === 'test') {
    await showHere($, 'Test: usage alerts are on.')
    if (target.problem) return target.problem
    if (target.type === 'none') return 'Test alert shown on this computer. No group chat is connected.'
    const error = await post($, `👋 Test from ${config.name.replace(/[<>&]/g, '')}: usage alerts are connected.`)
    return error ? `Test failed: ${error}.` : `Test sent to ${target.type}. Check your group.`
  }
  if (action && !['share', 'board', 'status'].includes(action)) return HELP

  await update($, undefined, action !== 'board') // the board command makes the visit itself
  if (action === 'board') {
    if (target.type !== 'discord') return 'The team board needs a Discord group link.'
    if (config.board && config.name === 'Someone') return 'Add your name first, with /plugin configure usage-alerts@usage-alerts.'
    const now = await $.clock.now()
    // Figures from an earlier session are still true, only older.
    const mine = config.board ? myEntry(config.name, shown, seenAt || now) : undefined
    try {
      const made = cleanBoardState(await $.store.get('board')).made
      const visit = await visitBoard(discord(target.url, (url, init) => $.http.fetch(url, init)), mine, made, now)
      if (visit.made) await $.store.set('board', { at: now, busyUntil: 0, checkBack: true, made: visit.made })
      return visit.people.length ? boardText(visit.people, now, countdown) : 'The board is empty. Send Claude one message first.'
    } catch (error) {
      return `Board not updated: ${boardProblem(error)}.`
    }
  }
  if (action === 'share') {
    if (target.type === 'none') return target.problem ?? 'No group chat is connected. Add one with /plugin configure usage-alerts@usage-alerts.'
    if (!Object.keys(shown).length && !message) return 'No usage to share yet. Send Claude one message first.'
    const error = await post($, shareText(shown, config.name, message, target.type))
    return error ? `Not shared: ${error}.` : `Shared with your group on ${target.type}.`
  }
  const lines = Object.entries(shown).map(([kind, w]) => limitLine(kind, w))
  if (!lines.length) {
    lines.push('No usage yet. Send Claude one message first. API key accounts have no plan limits to show.')
  }
  const { lastError } = cleanState(await $.store.get('state'))
  lines.push(
    '',
    `Group chat: ${target.problem ?? (target.type === 'none' ? 'not connected' : target.type)}`,
    `Your message: ${config.message || 'none'}`,
    `Alerts at: ${config.levels.map(level => `${level}%`).join(', ')}`,
    `Daily summary at: ${config.times.map(timeName).join(', ') || 'off'} (your computer's time)`,
    ...(lastError && target.type !== 'none' ? [`Last alert is waiting to be sent again: ${lastError}`] : []),
    '',
    HELP,
  )
  return lines.join('\n')
}
