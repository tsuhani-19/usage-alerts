// The rules, with no access to Claude Code: when to alert, and what to say.

export const LABELS = { five_hour: '5-hour limit', seven_day: 'Weekly limit' }
const SHORT = { five_hour: '5h', seven_day: 'Week' }
const KINDS = Object.keys(LABELS)
const MINUTE = 60_000
const HOUR = 60 * MINUTE
// A reset message older than this is no longer news, so it is dropped.
const RESET_NEWS = { five_hour: 5 * HOUR, seven_day: 24 * HOUR }
// Reset times this close belong to the same window.
const SAME_WINDOW = 10 * MINUTE
// How long one session holds an alert while sending it, before another may try.
const LEASE = MINUTE
const MAX_RETRY = HOUR
// A summary due while Claude Code was closed is still sent this long afterwards.
const DAILY_LATE = 4 * HOUR
const DEFAULT_LEVELS = [50, 75, 90, 100]
// Times of day as minutes after midnight: '9 AM, 18:30' is [540, 1110]. Anything else is left out.
export function parseTimes(text) {
  const times = String(text ?? '').toLowerCase().split(/[,;]+/).map(part => {
    const [, hour, minute = '0', half] = part.trim().match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/) ?? []
    const h = Number(hour), m = Number(minute)
    if (hour === undefined || m > 59 || (half ? h < 1 || h > 12 : h > 23)) return NaN
    return (half ? h % 12 + (half === 'pm' ? 12 : 0) : h) * 60 + m
  })
  return [...new Set(times.filter(isNumber))].sort((a, b) => a - b)
}

export function timeName(minutes) {
  const hour = Math.floor(minutes / 60)
  return `${hour % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`
}

// The newest summary time that has passed, today or yesterday, on this computer's clock.
function lastDue(times, now) {
  const d = new Date(now)
  const passed = [0, -1].flatMap(day => times.map(t =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate() + day, Math.floor(t / 60), t % 60).getTime()))
  return Math.max(...passed.filter(at => at <= now))
}

// The links that can post to a group. Text around a link, or a missing https://, does no harm.
const LINKS = {
  slack: /(?<![\w.-])hooks\.slack\.com\/services\/[\w/-]+/,
  discord: /(?<![\w.-])(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/(?:(?!https?:)[\w-])+(?:\?thread_id=\d+)?/,
}

const isNumber = value => typeof value === 'number' && Number.isFinite(value)
const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

// ---------- settings ----------

export function parseLevels(text) {
  const levels = String(text ?? '')
    .split(/[\s,;]+/)
    .map(part => Number(part.replace(/%$/, '') || NaN))
    .filter(n => Number.isInteger(n) && n >= 1 && n <= 100)
  return levels.length ? [...new Set(levels)].sort((a, b) => a - b) : DEFAULT_LEVELS
}

// Works out which chat a link belongs to. `problem` is safe to show: it never repeats the link.
export function parseTarget(link, chatId) {
  // Pasting can add line breaks and invisible characters.
  const value = String(link ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim()
  const chat = String(chatId ?? '').trim()
  if (!value) return { type: 'none' }
  for (const [type, pattern] of Object.entries(LINKS)) {
    const found = value.match(pattern)
    if (found) return { type, url: `https://${found[0]}` }
  }
  const token = value.match(/^["']?(\d+:[\w-]+)["']?$/)
  if (token) {
    if (!/^(-?\d+|@\w+)$/.test(chat)) {
      return { type: 'none', problem: 'Telegram also needs the group ID, such as -1001234567890.' }
    }
    return { type: 'telegram', url: `https://api.telegram.org/bot${token[1]}/sendMessage`, chat }
  }
  return {
    type: 'none',
    problem: `The saved group link (${value.length} characters) isn't one this plugin can use. ` +
      'A Discord link starts with https://discord.com/api/webhooks/ and a Slack link with https://hooks.slack.com/services/. ' +
      'Copy it again, then run /plugin configure usage-alerts@usage-alerts.',
  }
}

// One tidy line, cut to a length every chat accepts.
export const tidy = (text, max) => [...String(text ?? '').replace(/\s+/g, ' ').trim()].slice(0, max).join('')

export function parseOptions(options) {
  const o = isObject(options) ? options : {}
  return {
    name: tidy(o.name, 60) || 'Someone',
    message: tidy(o.message, 500),
    target: parseTarget(o.group_link, o.telegram_chat_id),
    levels: parseLevels(o.alert_at),
    times: parseTimes(o.daily_at),
    popups: o.popups !== false,
    board: o.board === true,
    showBar: o.show_bar !== false,
  }
}

// ---------- usage and alerts ----------

// Claude Code's figures, as { five_hour: { used, resetsAt } }. resetsAt may be missing.
export function readLimits(rateLimits) {
  const usage = {}
  for (const limit of Array.isArray(rateLimits) ? rateLimits : []) {
    if (!isObject(limit) || !KINDS.includes(limit.kind) || !isNumber(limit.percentUsed)) continue
    const resetsAt = Date.parse(limit.resetsAt ?? '')
    usage[limit.kind] = { used: Math.min(100, Math.max(0, limit.percentUsed)) }
    if (Number.isFinite(resetsAt)) usage[limit.kind].resetsAt = resetsAt
  }
  return usage
}

// Saved state with anything damaged left out, so one bad value can't stop alerts.
export function cleanState(raw) {
  const state = { windows: {}, queue: [], nextId: 1 }
  if (!isObject(raw)) return state
  for (const kind of KINDS) {
    const w = isObject(raw.windows) ? raw.windows[kind] : undefined
    if (isObject(w) && [w.used, w.resetsAt, w.alerted].every(isNumber)) {
      state.windows[kind] = { used: w.used, resetsAt: w.resetsAt, alerted: w.alerted }
    }
  }
  for (const a of Array.isArray(raw.queue) ? raw.queue : []) {
    const isAlert = isObject(a) && isNumber(a.id) && isNumber(a.expires) &&
      isNumber(a.notBefore) && isNumber(a.failures)
    const isComplete = a?.kind === 'daily' ? isNumber(a.due) && isObject(a.usage)
      : KINDS.includes(a?.limit) && (a.kind === 'reset' || (a.kind === 'used' && isNumber(a.used) && isNumber(a.resetsAt)))
    if (isAlert && isComplete) {
      state.queue.push({ ...a })
    }
  }
  if (isNumber(raw.nextId)) state.nextId = raw.nextId
  if (isNumber(raw.dailyUpTo)) state.dailyUpTo = raw.dailyUpTo
  if (typeof raw.lastError === 'string') state.lastError = raw.lastError
  return state
}

// Takes the newest figures into the state and queues every alert now due.
export function observe(raw, usage, { levels, times }, now) {
  const state = cleanState(raw)
  const add = alert => state.queue.push({ id: state.nextId++, notBefore: 0, failures: 0, ...alert })
  const addReset = (kind, w) => {
    const expires = Math.min(now, w.resetsAt) + RESET_NEWS[kind]
    if (w.alerted && now < expires) add({ kind: 'reset', limit: kind, expires })
  }
  for (const kind of KINDS) {
    let held = state.windows[kind]
    if (held && now >= held.resetsAt) {
      addReset(kind, held)
      delete state.windows[kind]
      held = undefined
    }
    const seen = usage[kind]
    if (!seen || !isNumber(seen.resetsAt) || now >= seen.resetsAt) continue
    if (held) {
      const gap = seen.resetsAt - held.resetsAt
      if (gap < -SAME_WINDOW) continue // an idle session still holding old figures
      if (gap > SAME_WINDOW) {
        if (seen.used < held.used) addReset(kind, held) // the limit was reset early
        held = undefined
      }
    }
    if (held) {
      // Usage only rises inside a window, so a lower figure is an older one.
      held.used = Math.max(held.used, seen.used)
      held.resetsAt = Math.max(held.resetsAt, seen.resetsAt)
    } else {
      held = state.windows[kind] = { ...seen, alerted: 0 }
    }
    // Usage that jumps past several levels gets one alert, not several.
    const crossed = levels.filter(level => held.alerted < level && level <= held.used)
    if (crossed.length) {
      held.alerted = Math.max(...crossed)
      add({ kind: 'used', limit: kind, used: held.used, resetsAt: held.resetsAt, expires: held.resetsAt })
    }
  }
  if (times.length) {
    state.dailyUpTo ??= now // the first summary is the next one due, not an old one
    const due = lastDue(times, now)
    const hasUsage = Object.keys(state.windows).length > 0
    if (due > state.dailyUpTo && now < due + DAILY_LATE && hasUsage) {
      state.dailyUpTo = due
      const latest = Object.fromEntries(Object.entries(state.windows).map(([kind, w]) => [kind, { used: w.used, resetsAt: w.resetsAt }]))
      add({ kind: 'daily', due, usage: latest, expires: due + DAILY_LATE })
    }
  }
  state.queue = state.queue.filter(alert => now < alert.expires)
  if (!state.queue.length) delete state.lastError
  return state
}

// Marks the alerts this session will send now, so that no other session sends them too.
export function claim(state, now) {
  const claimed = state.queue.filter(alert => alert.notBefore <= now).map(alert => ({ ...alert }))
  for (const alert of state.queue) {
    if (alert.notBefore <= now) Object.assign(alert, { notBefore: now + LEASE, shown: true })
  }
  return claimed
}

// Records how sending went: `outcomes` maps an alert's id to '' or to what went wrong.
export function settle(raw, outcomes, now) {
  const state = cleanState(raw)
  state.queue = state.queue.filter(alert => outcomes.get(alert.id) !== '')
  for (const alert of state.queue) {
    const error = outcomes.get(alert.id)
    if (!error) continue
    alert.failures += 1
    alert.notBefore = now + Math.min(MINUTE * 2 ** (alert.failures - 1), MAX_RETRY)
    state.lastError = error
  }
  if (!state.queue.length) delete state.lastError
  return state
}

// ---------- words ----------

// Rounded down, so 99.6% never reads as used up.
const percent = value => `${Math.floor(value)}%`
const left = value => `${100 - Math.floor(value)}%`

export function countdown(ms) {
  const minutes = Math.max(0, Math.floor(ms / MINUTE))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor(minutes / 60) % 24
  if (days) return `${days}d ${hours}h`
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`
}

export function clockTime(ms) {
  const d = new Date(ms)
  const two = n => String(n).padStart(2, '0')
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]
  const offset = -d.getTimezoneOffset()
  const zone = `UTC${offset < 0 ? '-' : '+'}${two(Math.floor(Math.abs(offset) / 60))}:${two(Math.abs(offset) % 60)}`
  const hour = d.getHours()
  return `${day} ${d.getDate()} ${month}, ${hour % 12 || 12}:${two(d.getMinutes())} ${hour < 12 ? 'AM' : 'PM'} (${zone})`
}

// Slack and Discord show the time in each reader's own time zone.
function resetTime(ms, type) {
  const seconds = Math.floor(ms / 1000)
  if (type === 'discord') return `<t:${seconds}:f> (<t:${seconds}:R>)`
  if (type === 'slack') return `<!date^${seconds}^{date_short_pretty} at {time}|${clockTime(ms)}>`
  return clockTime(ms)
}

const forChat = (text, type) => type === 'slack'
  ? text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  : text

export function limitLine(kind, w, type = 'none') {
  const reset = isNumber(w.resetsAt) ? `, resets ${resetTime(w.resetsAt, type)}` : ''
  return `${LABELS[kind]}: ${percent(w.used)} used, ${left(w.used)} left${reset}`
}

// The person's own words, on a line of their own.
const withMessage = (text, message, type) => message ? `${text}\n💬 ${forChat(message, type)}` : text

export function groupAlert(alert, { name, message, target }) {
  return withMessage(alertText(alert, name, target.type), message, target.type)
}

export function alertText(alert, name, type = 'none') {
  const who = name ? `${forChat(name, type)}: ` : ''
  if (alert.kind === 'daily') return dailyText(alert, name, type)
  if (alert.kind === 'reset') return `✅ ${who}${LABELS[alert.limit]} has reset. Good to go.`
  const icon = alert.used >= 100 ? '⛔' : alert.used >= 90 ? '🔴' : alert.used >= 75 ? '🟠' : '🟡'
  return `${icon} ${who}${limitLine(alert.limit, alert, type)}`
}

function dailyText({ due, usage }, name, type) {
  const hour = new Date(due).getHours()
  const hello = hour < 12 ? '☀️ Good morning' : hour < 17 ? '🌤️ Good afternoon' : '🌙 Good evening'
  const who = name ? `${forChat(name, type)}'s Claude usage` : 'Your Claude usage'
  return [`${hello}! ${who}:`, ...KINDS.filter(k => usage[k]).map(k => limitLine(k, usage[k], type))].join('\n')
}

export function shareText(usage, name, message, type) {
  const text = [`📊 ${forChat(name, type)}`, ...KINDS.filter(k => usage[k]).map(k => limitLine(k, usage[k], type))].join('\n')
  return withMessage(text, message, type)
}

// The web request that posts `text` to the group.
export function chatRequest(target, text) {
  const body = target.type === 'telegram' ? { chat_id: target.chat, text }
    : target.type === 'discord' ? { username: 'Usage Alerts', content: text, allowed_mentions: { parse: [] } }
    : { text }
  return {
    url: target.url,
    init: {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'usage-alerts/1.0' },
      body: JSON.stringify(body),
      timeoutMs: 10_000,
    },
  }
}

// What the bar shows: one entry per limit, shortened to fit the width.
export function barParts(usage, now, columns) {
  const color = used => used >= 90 ? 'red' : used >= 75 ? 'yellow' : 'green'
  return KINDS.filter(kind => usage[kind]).map(kind => {
    const { used, resetsAt } = usage[kind]
    const until = isNumber(resetsAt) ? countdown(resetsAt - now) : ''
    if (columns < 100) {
      return { label: SHORT[kind], color: color(used), meter: percent(used), note: until && ` (${until})` }
    }
    const filled = Math.floor(used / 10)
    return {
      label: SHORT[kind],
      color: color(used),
      meter: '█'.repeat(filled) + '░'.repeat(10 - filled),
      note: ` ${percent(used)} used, ${left(used)} left${until && `, resets in ${until}`}`,
    }
  })
}
