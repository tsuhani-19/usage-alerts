// The team board: one Discord message that everyone's plugin keeps up to date.
//
// There is no server. The message itself holds the data, one readable line per
// person, and the webhook's name says which message it is. Two computers can
// write at the same moment and one line can be lost, so each checks back a
// minute later and puts its own line back if it is missing.

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const TITLE = '📋 Who has Claude left?'
const POINTER = 'Usage board '
const LEASE = MINUTE // one session at a time on this computer
const CHECK_BACK = 50_000 // after a write, look again to be sure it stayed
const SPACING = MINUTE // at most one write a minute from one person
const REFRESH = 30 * MINUTE // otherwise look this often, so passed resets show
const AFTER_ERROR = 5 * MINUTE
const FORGET = 7 * DAY // people not seen for a week leave the board
const FRESH = DAY // only someone seen lately is suggested for a task
const MAX_LENGTH = 4000 // Discord allows 4096 characters

const isNumber = value => typeof value === 'number' && Number.isFinite(value)

// A name that can't break a line or its formatting. People are told apart by it.
export const boardName = name => name.replace(/[*_~`|<>\\[\](){}#\n:]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40)

// This person's line: whichever limit is closest to running out.
export function myEntry(name, windows, seen) {
  const limits = Object.values(windows).filter(w => isNumber(w.used))
  if (!boardName(name) || !limits.length) return undefined
  const tightest = limits.reduce((a, b) => b.used > a.used ? b : a)
  const entry = { name: boardName(name), left: 100 - Math.floor(tightest.used), seen: Math.floor(seen / 1000) }
  if (isNumber(tightest.resetsAt)) entry.resetsAt = Math.floor(tightest.resetsAt / 1000)
  return entry
}

// Below half, the reset time matters, so it is shown.
function line({ name, left, resetsAt, seen }) {
  const icon = left <= 0 ? '⛔' : left < 25 ? '🟠' : left < 50 ? '🟡' : '🟢'
  const reset = resetsAt && left < 50 ? `, resets <t:${resetsAt}:R>` : ''
  return `${icon} **${name}**: ${left}% left${reset} · <t:${seen}:R>`
}

export function readBoard(text) {
  const entries = []
  for (const row of String(text ?? '').split('\n')) {
    const found = row.match(/^\S+ \*\*([^*]+)\*\*: (\d{1,3})% left(?:, resets <t:(\d+):R>)? · <t:(\d+):R>$/u)
    if (!found) continue
    const entry = { name: found[1], left: Math.min(100, Number(found[2])), seen: Number(found[4]) }
    if (found[3]) entry.resetsAt = Number(found[3])
    entries.push(entry)
  }
  return entries
}

// The newest line for each person, most left first. A limit whose reset has passed is full again.
export function mergeBoard(entries, now) {
  const seconds = Math.floor(now / 1000)
  const people = new Map()
  for (const entry of entries) {
    const key = entry.name.toLowerCase()
    if (!people.has(key) || people.get(key).seen < entry.seen) people.set(key, entry)
  }
  return [...people.values()]
    .filter(entry => entry.seen * 1000 > now - FORGET)
    .map(entry => entry.resetsAt && entry.resetsAt <= seconds ? { name: entry.name, left: 100, seen: entry.seen } : entry)
    .sort((a, b) => b.left - a.left || a.name.localeCompare(b.name))
}

export function bestPerson(people, now) {
  return people.find(p => p.left >= 25 && p.seen * 1000 > now - FRESH)?.name
}

export function writeBoard(people, now) {
  const best = bestPerson(people, now)
  const tip = best ? `💡 Best person for a big task now: **${best}**` : '💡 Nobody has much left right now. Small tasks only.'
  const rows = []
  let length = tip.length + 1
  for (const row of people.map(line)) {
    if ((length += row.length + 1) > MAX_LENGTH) break
    rows.push(row)
  }
  return [...rows, '', tip].join('\n')
}

// The board as text for the terminal, where Discord's times mean nothing.
export function boardText(people, now, inWords) {
  const best = bestPerson(people, now)
  const rows = people.map(p => {
    const reset = p.resetsAt && p.left < 50 ? `, resets in ${inWords(p.resetsAt * 1000 - now)}` : ''
    return `${line(p).split(' ')[0]} ${p.name}: ${p.left}% left${reset} (${inWords(now - p.seen * 1000)} ago)`
  })
  return [TITLE, ...rows, best ? `💡 Best person for a big task now: ${best}` : '💡 Nobody has much left right now.'].join('\n')
}

// ---------- when to look at the board ----------

export function cleanBoardState(raw) {
  const state = { at: 0, busyUntil: 0, checkBack: false }
  if (typeof raw !== 'object' || raw === null) return state
  for (const key of ['at', 'busyUntil', 'left', 'resetsAt']) if (isNumber(raw[key])) state[key] = raw[key]
  if (typeof raw.error === 'string') state.error = raw.error
  if (/^\d+$/.test(raw.made ?? '')) state.made = raw.made
  state.checkBack = raw.checkBack === true
  return state
}

export function boardIsDue(state, mine, now) {
  if (state.busyUntil > now) return false
  const passed = now - state.at
  if (state.error) return passed >= AFTER_ERROR
  if (state.checkBack && passed >= CHECK_BACK) return true
  const changed = state.left !== mine.left || Math.abs((state.resetsAt ?? 0) - (mine.resetsAt ?? 0)) > 600
  return passed >= (changed ? SPACING : REFRESH)
}

export const leaseBoard = (state, now) => ({ ...state, busyUntil: now + LEASE })

// ---------- talking to Discord ----------

// Requests to one webhook, with `send(url, init)` doing the work.
export function discord(link, send) {
  const [base, query = ''] = link.split('?')
  const call = async (path, method, body, extra = '') => {
    const params = [query, extra].filter(Boolean).join('&')
    const response = await send(`${base}${path}${params && path !== '' || extra ? `?${params}` : ''}`, {
      method,
      headers: { 'content-type': 'application/json', 'user-agent': 'usage-alerts/1.3' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      timeoutMs: 10_000,
    })
    if (!response.ok) throw Object.assign(new Error(`status ${response.status}`), { status: response.status })
    return response.text ? JSON.parse(response.text) : undefined
  }
  const message = description => ({
    embeds: [{ title: TITLE, description, color: 0xfca311, footer: { text: 'Updates by itself. Pin this message to keep it handy.' } }],
    allowed_mentions: { parse: [] },
  })
  return {
    findBoard: async () => (await call('', 'GET')).name?.match(/^Usage board (\d+)$/)?.[1],
    pointTo: id => call('', 'PATCH', { name: POINTER + id }),
    create: async text => (await call('', 'POST', { username: 'Usage Alerts', ...message(text) }, 'wait=true')).id,
    edit: (id, text) => call(`/messages/${id}`, 'PATCH', message(text)),
    remove: id => call(`/messages/${id}`, 'DELETE').catch(() => {}),
    read: async id => {
      try {
        return (await call(`/messages/${id}`, 'GET')).embeds?.[0]?.description ?? ''
      } catch (error) {
        if (error.status === 404) return undefined // someone deleted the board
        throw error
      }
    },
  }
}

// One visit: reads the board, adds this person's line, and writes only if something changed.
export async function visitBoard(api, mine, made, now) {
  const id = await api.findBoard()
  // Two people started a board at once and the other one won, so this one goes.
  if (made && id && made !== id) await api.remove(made)
  const text = id ? await api.read(id) : undefined
  const people = mergeBoard([...(mine ? [mine] : []), ...readBoard(text)], now)
  if (!people.length) return { people }
  const next = writeBoard(people, now)
  if (text === undefined) {
    if (!mine) return { people: [] }
    const created = await api.create(next)
    await api.pointTo(created)
    return { people, wrote: true, made: created }
  }
  if (text.trim() === next.trim()) return { people }
  await api.edit(id, next)
  return { people, wrote: true }
}
