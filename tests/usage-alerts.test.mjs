// Runs the plugin against a stand-in for Claude Code. Needs only Node 20+:  npm test
import assert from 'node:assert/strict'
import test from 'node:test'
import * as core from '../plugins/usage-alerts/hooks/core.js'

const HOUR = 3_600_000
const SLACK = 'https://hooks.slack.com/services/T0/B0/SECRET'
const START = Date.UTC(2026, 11, 30, 8)
let copies = 0

// The parts every open session on one computer shares.
function computer() {
  const m = { now: START, store: new Map(), posts: [], reply: () => ({ ok: true, status: 200 }), notify: () => ({ isSent: true, channel: 'kitty' }), popups: [], toasts: [] }
  m.state = () => m.store.get('state')?.value
  return m
}

async function session(m, options = {}, { isInteractive = true, limits = [] } = {}) {
  const { register } = await import(`../plugins/usage-alerts/hooks/register.js?copy=${copies++}`)
  const hooks = {}, timers = [], logs = []
  register((name, a, b) => { hooks[name] = b ?? a }, { name: 'Asha', group_link: SLACK, ...options })
  const s = { limits, logs, commands: [] }
  const pause = () => new Promise(done => setImmediate(done)) // lets other sessions cut in
  const $ = {
    clock: { now: async () => m.now, every: (ms, fn) => timers.push(fn) },
    command: { register: async c => { if (m.taken) throw new Error('taken'); s.commands.push(c) } },
    session: { usage: async () => ({ rateLimits: s.limits }) },
    store: {
      get: async (key, o) => { await pause(); const held = m.store.get(key) ?? { value: undefined, version: 0 }; return structuredClone(o?.isVersioned ? held : held.value) },
      set: async (key, value, o) => {
        await pause()
        if (m.storeFails) throw new Error('disk full')
        const version = m.store.get(key)?.version ?? 0
        if (o && o.ifVersion !== version) return { isSet: false, version }
        m.store.set(key, { value: JSON.parse(JSON.stringify(value)), version: version + 1 })
        return { isSet: true, version: version + 1 }
      },
    },
    http: { fetch: async (url, init) => { await pause(); const r = m.reply(); if (r instanceof Error) throw r; if (r.ok) m.posts.push({ url, ...JSON.parse(init.body) }); return r } },
    ui: {
      invalidate() {}, log: t => logs.push(t), toast: t => m.toasts.push(t),
      notify: async t => { const r = m.notify(); if (r instanceof Error) throw r; m.popups.push(t); return r },
      resolve: () => ({ Box: p => ({ box: p }), Text: p => p.children }),
    },
  }
  s.measure = (...limits) => { s.limits = limits; return hooks['session.measure']($, { rateLimits: limits, changed: ['rateLimits'] }, async e => ({ changed: e.changed })) }
  s.run = async (args = '') => (await hooks['command.run']($, { args })).text
  s.tick = async () => { for (const fn of timers) await fn() }
  s.draw = async (bodyColumns = 120, hasSurvey = false) => {
    const drawn = await hooks['ui.render']($, { props: { bodyColumns, hasSurvey } }, async () => null)
    return drawn && drawn.box.children.join('')
  }
  s.timers = timers
  assert.equal(await hooks['session.start']($, { isInteractive }, async () => 'started'), 'started')
  return s
}
const five = (percentUsed, at = START + 3 * HOUR) => ({ kind: 'five_hour', percentUsed, resetsAt: new Date(at).toISOString() })
const week = (percentUsed, at = START + 90 * HOUR) => ({ kind: 'seven_day', percentUsed, resetsAt: new Date(at).toISOString() })
const texts = m => m.posts.map(p => p.text ?? p.content)

test('one alert per level, none below the first, none repeated', async () => {
  const m = computer(), s = await session(m)
  await s.measure(five(30), week(10)); assert.equal(m.posts.length, 0)
  await s.measure(five(55.5), week(10)); await s.measure(five(56), week(10))
  assert.equal(m.posts.length, 1)
  assert.match(texts(m)[0], /^🟡 Asha: 5-hour limit: 55% used, 45% left, resets <!date\^/)
  assert.equal(m.popups.length, 1); assert.match(m.popups[0], /^🟡 5-hour limit: 55% used/)
  await s.measure(five(99.6), week(76)) // a jump past two levels
  assert.equal(m.posts.length, 3); assert.match(texts(m)[1], /🔴.*99% used, 1% left/); assert.match(texts(m)[2], /🟠.*Weekly limit: 76%/)
  await s.measure(five(100), week(76)); assert.match(texts(m)[3], /⛔.*100% used, 0% left/)
})

test('eight open sessions send one alert between them', async () => {
  const m = computer(), all = await Promise.all(Array.from({ length: 8 }, () => session(m)))
  await Promise.all(all.map(s => s.measure(five(80))))
  await Promise.all(all.map(s => s.tick()))
  assert.equal(m.posts.length, 1); assert.equal(m.popups.length, 1)
  m.now = START + 3 * HOUR + 1
  await Promise.all(all.map(s => s.tick()))
  assert.equal(m.posts.length, 2)
})

test('an idle session with old figures changes nothing', async () => {
  const m = computer(), a = await session(m), b = await session(m)
  await a.measure(five(20, START + HOUR)); m.now += 2 * HOUR
  await b.measure(five(60, START + 6 * HOUR)); assert.equal(m.posts.length, 1)
  await a.tick(); assert.equal(m.posts.length, 1)
  assert.match(await a.draw(), /60% used/)
})

test('reset is announced once, while idle, and only after an alert', async () => {
  const m = computer(), s = await session(m)
  await s.measure(five(55), week(10)); s.limits = []; m.now = START + 3 * HOUR
  await s.tick(); await s.tick()
  assert.deepEqual(texts(m).slice(1), ['✅ Asha: 5-hour limit has reset. Good to go.'])
  assert.doesNotMatch(await s.draw(), /^5h/)
  m.now = START + 91 * HOUR; await s.tick(); assert.equal(m.posts.length, 2)
})

test('an early reset is announced and levels start over', async () => {
  const m = computer(), s = await session(m)
  await s.measure(five(80)); await s.measure(five(4, START + 5 * HOUR)); await s.measure(five(51, START + 5 * HOUR))
  assert.equal(m.posts.length, 3); assert.match(texts(m)[1], /has reset/); assert.match(texts(m)[2], /51% used/)
})

test('a computer off for days sends nothing stale', async () => {
  const m = computer(), s = await session(m); m.reply = () => new Error('offline')
  await s.measure(five(80)); m.reply = () => ({ ok: true, status: 200 }); m.now += 48 * HOUR
  await (await session(m)).tick(); assert.equal(m.posts.length, 0); assert.deepEqual(m.state().queue, [])
})

test('a chat that is down: retries, slows down, no second pop-up, no leaked link', async () => {
  const m = computer(), s = await session(m); let tries = 0
  m.reply = () => { tries++; return new Error(`failed ${SLACK}`) }
  await s.measure(five(80)); await s.tick(); assert.equal(tries, 1)
  for (let i = 0; i < 120; i++) { m.now += 60_000; await s.tick() }
  assert.ok(tries >= 5 && tries <= 8, `${tries} tries in two hours`)
  assert.equal(m.popups.length, 1); assert.equal(m.toasts.length, 1)
  assert.match(await s.run(), /waiting to be sent again: slack could not be reached/)
  assert.doesNotMatch(JSON.stringify([m.toasts, s.logs, m.state(), await s.run()]), /SECRET/)
  m.reply = () => ({ ok: true, status: 200 }); m.now += 58 * 60_000; await s.tick()
  assert.equal(m.posts.length, 1); assert.doesNotMatch(await s.run(), /waiting/)
})

test('a session closed while sending leaves the alert for another', async () => {
  const m = computer(), s = await session(m); m.reply = () => new Promise(() => {})
  s.measure(five(80)); await new Promise(done => setTimeout(done, 50)); m.reply = () => ({ ok: true, status: 200 })
  const b = await session(m); assert.equal(m.posts.length, 0)
  m.now += 61_000; await b.tick(); assert.equal(m.posts.length, 1)
})

test('a removed webhook says to check the link', async () => {
  const m = computer(), s = await session(m); m.reply = () => ({ ok: false, status: 404 })
  await s.measure(five(80)); assert.match(m.toasts[0], /slack refused the message \(404\), so check the link/)
  assert.match(await s.run('test'), /Test failed/)
})

test('odd figures and damaged storage never break anything', async () => {
  const m = computer(), s = await session(m)
  const at = new Date(START + HOUR).toISOString()
  for (const bad of [undefined, null, 5, 'x', {}, [null], [{ kind: 'spend_limit', percentUsed: 90 }], [{ kind: 'five_hour', percentUsed: '80', resetsAt: at }], [{ kind: 'five_hour', percentUsed: NaN, resetsAt: at }], [{ kind: 'constructor', percentUsed: 90, resetsAt: at }]]) {
    assert.deepEqual(core.readLimits(bad), {})
  }
  await s.measure({ kind: 'five_hour', percentUsed: 90 }); await s.measure({ ...five(90), resetsAt: 'soon' })
  assert.equal(m.posts.length, 0); assert.match(await s.draw(), /90% used, 10% left/)
  let n = 0
  for (const junk of ['x', 7, [], { windows: 3, queue: {} }, { windows: { five_hour: { used: 'x' } }, queue: [1, { kind: 'reset' }, { kind: 'used', limit: 'five_hour', id: 1, expires: 9e15, notBefore: 0, failures: 0 }] }]) {
    m.store.set('state', { value: junk, version: 1 }); await s.measure(five(80)); assert.equal(m.posts.length, ++n)
  }
  m.storeFails = true
  assert.deepEqual(await s.measure(five(95)), { changed: ['rateLimits'] }); assert.equal(s.logs.length > 0, true)
})

test('Discord and Telegram', async () => {
  const d = computer(), ds = await session(d, { name: '@everyone', group_link: 'https://discord.com/api/webhooks/1/abc' })
  await ds.measure(five(80)); assert.deepEqual(d.posts[0].allowed_mentions, { parse: [] }); assert.match(d.posts[0].content, /<t:\d+:R>/)
  const t = computer(), ts = await session(t, { group_link: '123:AB-c_d', telegram_chat_id: '-100123' })
  await ts.measure(five(80)); assert.equal(t.posts[0].url, 'https://api.telegram.org/bot123:AB-c_d/sendMessage')
  assert.equal(t.posts[0].chat_id, '-100123'); assert.match(t.posts[0].text, /resets \w{3} \d+ Dec, \d+:\d\d [AP]M \(UTC/)
})

test('links: only the real chat services are accepted', () => {
  for (const bad of ['https://hooks.slack.com.evil.io/services/x', 'https://evil.io/services/x', 'https://discord.com/api/webhooks/abc', 'https://discord.com.evil.io/api/webhooks/1/a', 'https://xdiscord.com/api/webhooks/1/a', 'https://discord.com/channels/1', 'https://hooks.slack.com:8443/services/x', 'hello', '123:a/b']) {
    const target = core.parseTarget(bad); assert.equal(target.type, 'none', bad); assert.ok(target.problem); assert.ok(!target.problem.includes(bad))
  }
  assert.match(core.parseTarget('123:abc', '').problem, /group ID/)
  assert.equal(core.parseTarget(`  ${SLACK}\n`).type, 'slack')
})

test('settings: levels, names, defaults', () => {
  assert.deepEqual(core.parseLevels('90%, 50 50;x,0,101,7.5'), [50, 90])
  for (const empty of ['', ' ', undefined, 'abc']) assert.deepEqual(core.parseLevels(empty), [50, 75, 90, 100])
  assert.equal(core.parseOptions(undefined).name, 'Someone'); assert.equal(core.parseOptions({ name: ' आशा\n x '.repeat(50) }).name.length <= 60, true)
  assert.match(core.alertText({ kind: 'reset', limit: 'five_hour' }, '<!channel> & co', 'slack'), /&lt;!channel&gt; &amp; co/)
})

test('no group chat: pop-ups only, with a message where notifications are off', async () => {
  const m = computer(), s = await session(m, { group_link: undefined })
  await s.measure(five(55)); assert.equal(m.popups.length, 1); assert.equal(m.posts.length, 0); assert.deepEqual(m.state().queue, [])
  for (const [i, reply] of [{ isSent: false, reason: 'no-channel' }, { isSent: true, channel: 'terminal_bell' }, new Error('x')].entries()) {
    m.notify = () => reply; await s.measure(five([76, 91, 100][i])); assert.equal(m.toasts.length, i + 1)
  }
  assert.match(await s.run('share'), /No group chat/); assert.match(await s.run('test'), /this computer/)
  const quiet = computer(), q = await session(quiet, { popups: false }); await q.measure(five(80))
  assert.equal(quiet.popups.length + quiet.toasts.length, 0); assert.equal(quiet.posts.length, 1)
})

test('commands', async () => {
  const m = computer(), s = await session(m); assert.equal(s.commands[0].name, 'usage-alerts')
  assert.match(await s.run(), /No usage yet/); assert.match(await s.run('share'), /No usage to share/); assert.match(await s.run('dance'), /post your usage/)
  await s.measure(five(30), week(10)); assert.match(await s.run('SHARE '), /Shared with your group on slack/)
  assert.match(texts(m)[0], /^📊 Asha\n5-hour limit: 30% used, 70% left.*\nWeekly limit: 10% used/)
  assert.match(await s.run('test'), /Test sent/); assert.match(await s.run(), /Alerts at: 50%, 75%, 90%, 100%/)
  const taken = computer(); taken.taken = true; const t = await session(taken); await t.measure(five(80)); assert.equal(taken.posts.length, 1)
})

test('the bar fits its width and can be hidden', async () => {
  const m = computer(), s = await session(m); assert.equal(await s.draw(), null)
  await s.measure(five(30), week(10))
  assert.equal(await s.draw(120), '5h ███░░░░░░░ 30% used, 70% left, resets in 3h 0m   Week █░░░░░░░░░ 10% used, 90% left, resets in 3d 18h')
  assert.equal(await s.draw(60), '5h 30% (3h 0m)   Week 10% (3d 18h)'); assert.ok((await s.draw(100)).length <= 110)
  assert.equal(await s.draw(120, true), null)
  const h = await session(m, { show_bar: false }); await h.measure(five(30)); assert.equal(await h.draw(), null)
  assert.equal((await session(m, {}, { isInteractive: false })).timers.length, 0)
})

test('personal messages: on alerts and typed with share', async () => {
  const m = computer(), s = await session(m, { message: '  Please save\n heavy tasks <!channel> & co ' })
  await s.measure(five(80))
  assert.match(texts(m)[0], /^🟠 Asha: .*\n💬 Please save heavy tasks &lt;!channel&gt; &amp; co$/)
  assert.doesNotMatch(m.popups[0], /💬/) // your own pop-up stays short
  assert.match(await s.run(), /Your message: Please save heavy tasks/)
  await s.run('Share Big Task until 5 PM')
  assert.match(texts(m)[1], /80% used.*\n💬 Big Task until 5 PM$/) // capitals kept, typed message only
  await s.run('share'); assert.doesNotMatch(texts(m)[2], /💬/)
  m.now += 3 * HOUR; await s.tick(); assert.match(texts(m)[3], /has reset.*\n💬 Please save/)
  await s.run('share ' + '😀'.repeat(900)); assert.equal([...texts(m)[4].split('💬 ')[1]].length, 500)
  const fresh = computer(), f = await session(fresh); assert.match(await f.run('share hello'), /Shared/)
  assert.equal(texts(fresh)[0], '📊 Asha\n💬 hello'); await f.measure(five(80)); assert.doesNotMatch(texts(fresh)[1], /💬/)
  const d = computer(), ds = await session(d, { message: '@everyone hi', group_link: 'https://discord.com/api/webhooks/1/abc' })
  await ds.measure(five(80)); assert.deepEqual(d.posts[0].allowed_mentions, { parse: [] })
})

test('a link pasted untidily still works, and always goes to the real service', () => {
  const good = 'https://discord.com/api/webhooks/123/aB_c-9'
  for (const text of [good, ` "${good}" `, `<${good}>`, `${good} is my link`, `link: ${good}`, 'discord.com/api/webhooks/123/aB_c-9', 'http://discord.com/api/webhooks/123/aB_c-9', 'https://discord.com/api/web\nhooks/123/aB_c-9', `\u200b${good}\ufeff`, `https://evil.io/?u=${good}`, `${good}/`, good + good]) {
    assert.deepEqual(core.parseTarget(text), { type: 'discord', url: good }, text)
  }
  assert.equal(core.parseTarget(good + '?thread_id=55').url, good + '?thread_id=55')
  assert.equal(core.parseTarget('https://canary.discord.com/api/v10/webhooks/1/a').url, 'https://canary.discord.com/api/v10/webhooks/1/a')
})

test('Discord refusals say what to fix', async () => {
  const m = computer(), s = await session(m, { group_link: 'https://discord.com/api/webhooks/1/abc' })
  m.reply = () => ({ ok: false, status: 401 }); assert.match(await s.run('test'), /part of the link is wrong/)
  m.reply = () => ({ ok: false, status: 404 }); assert.match(await s.run('share hi'), /webhook was deleted/)
  m.reply = () => ({ ok: false, status: 500 }); assert.match(await s.run('test'), /error 500/)
})

const local = (day, h, m = 0) => new Date(2026, 11, day, h, m).getTime()
const daily = { daily_at: '9 AM, 6 PM' }

test('daily summary: morning and evening, once each, from any number of sessions', async () => {
  const m = computer(); m.now = local(30, 8); const all = await Promise.all([1, 2, 3].map(() => session(m, { ...daily, message: 'Go easy' })))
  const tick = async () => { await Promise.all(all.map(s => s.tick())) }
  await all[0].measure(five(30, local(30, 20)), week(22, local(36, 8))); assert.equal(m.posts.length, 0)
  m.now = local(30, 9); await tick(); await tick(); assert.equal(m.posts.length, 1); assert.equal(m.popups.length, 1)
  assert.match(texts(m)[0], /^☀️ Good morning! Asha's Claude usage:\n5-hour limit: 30% used, 70% left.*\nWeekly limit: 22% used, 78% left.*\n💬 Go easy$/)
  assert.match(m.popups[0], /^☀️ Good morning! Your Claude usage:/)
  m.now = local(30, 17, 59); await tick(); assert.equal(m.posts.length, 1)
  m.now = local(30, 18); await tick(); assert.match(texts(m)[1], /^🌙 Good evening! /)
  for (const s of all) s.limits = []
  m.now = local(31, 9, 1); await tick(); assert.equal(m.posts.length, 3); assert.doesNotMatch(texts(m)[2], /5-hour/)
})

test('daily summary: late when just opened, skipped when too late, never on install', async () => {
  const m = computer(); m.now = local(30, 10); let s = await session(m, daily)
  await s.measure(week(22, local(36, 8))); assert.equal(m.posts.length, 0) // installed after 9
  m.now = local(31, 11, 30); s = await session(m, daily); assert.equal(m.posts.length, 1) // opened late in the morning
  m.now = local(31, 23); s = await session(m, daily); await s.tick(); assert.equal(m.posts.length, 1) // evening long gone
  m.now = local(32, 9); await s.tick(); assert.equal(m.posts.length, 2)
  const fresh = computer(); fresh.now = local(30, 8); const f = await session(fresh, daily)
  fresh.now = local(30, 9); await f.tick(); assert.equal(fresh.posts.length, 0) // nothing known yet
  await f.measure(week(5, local(36, 8))); assert.equal(fresh.posts.length, 1)
  const off = computer(); off.now = local(30, 8); const o = await session(off, { daily_at: 'off' }); await o.measure(week(5, local(36, 8)))
  off.now = local(30, 9); await o.tick(); assert.equal(off.posts.length, 0); assert.match(await o.run(), /Daily summary at: off/)
  assert.match(await s.run(), /Daily summary at: 9:00 AM, 6:00 PM/)
})

test('daily summary: a chat that is down gets it later', async () => {
  const m = computer(); m.now = local(30, 8); const s = await session(m, daily); await s.measure(week(22, local(36, 8)))
  m.reply = () => new Error('x'); m.now = local(30, 9); await s.tick(); m.reply = () => ({ ok: true, status: 200 })
  m.now += 61_000; await s.tick(); assert.equal(m.posts.length, 1); assert.equal(m.popups.length, 1)
})

test('times are read in the ways people write them', () => {
  assert.deepEqual(core.parseTimes('9 AM, 6 PM'), [540, 1080]); assert.deepEqual(core.parseTimes('18:30;9.05,9:05am, 12am, 12 pm, 0:15'), [0, 15, 545, 720, 1110])
  for (const none of ['', 'off', undefined, 'morning', '25:00', '13 pm', '9:75', '0 am']) assert.deepEqual(core.parseTimes(none), [])
  assert.deepEqual([0, 545, 720, 1110].map(core.timeName), ['12:00 AM', '9:05 AM', '12:00 PM', '6:30 PM'])
})
