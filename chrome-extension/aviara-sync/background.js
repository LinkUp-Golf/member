// Runs the sync: every 3 hours, on signing in to the portal when one is due, and
// from the popup. Reads the Aviara
// reservations (portal.js, in the tab Greg is signed in on), asks the LinkUp
// app what should change, makes those changes one at a time, and reports back.
// The app decides everything; see src/lib/tee-sheet/plan.ts.

const PORTAL = 'https://aviaramem.ezlinksgolf.com'
const APPS = ['https://app.linkup.golf', 'https://app-dev.linkup.golf']
const SYNC_MINUTES = 180
const KEEP_MINUTES = 10
const PAUSE_MS = 250
// After a portal page loads, before asking whether one is due: time to sign in.
const SETTLE_MS = 5000
// Not sooner than this after a sync nobody asked for, whatever came of it.
const RETRY_MS = 10 * 60 * 1000
// A run says it's alive at every step; one silent this long has been cut off
// (Chrome stopped it), and the next may start.
const LOCK_MS = 90 * 1000
const STEP_MS = 60 * 1000

const DEFAULTS = { code: '', app: APPS[0], auto: false, keepSignedIn: false, book: false, last: null, okAt: 0 }
const TIMEZONE = 'America/Los_Angeles'
const todayAtClub = () => new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE }).format(new Date())

const pause = ms => new Promise(r => setTimeout(r, ms))
const settings = () => chrome.storage.local.get(DEFAULTS)

// ---- Alarms -----------------------------------------------------------------

async function setAlarms() {
  const { keepSignedIn } = await settings()
  if (!(await chrome.alarms.get('sync'))) chrome.alarms.create('sync', { delayInMinutes: 2, periodInMinutes: SYNC_MINUTES })
  if (!keepSignedIn) await chrome.alarms.clear('keep')
  else if (!(await chrome.alarms.get('keep'))) chrome.alarms.create('keep', { periodInMinutes: KEEP_MINUTES })
}

chrome.runtime.onInstalled.addListener(() => { setAlarms() })
chrome.runtime.onStartup.addListener(() => { setAlarms() })
chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name === 'sync') await syncIfDue()
  if (alarm.name === 'keep') await keepSignedIn()
})

// On a portal page loading, or moving on from its sign-in screen. Several come
// together; one answer does for all of them.
// Every portal page also gets the recorder (see "Recording a booking"), which
// records only while that tab says to, so a recording survives a page load and
// the extension being reloaded.
let settling = false
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (!(tab.url || '').startsWith(PORTAL + '/')) return
  if (info.status === 'complete') void recordIn(tabId)
  if (!(info.url || info.status === 'complete') || settling) return
  settling = true
  try {
    await pause(SETTLE_MS)
    await syncIfDue()
  } finally {
    settling = false
  }
})

// A sync nobody clicked for. Not signed in yet is the usual start to the day,
// not a failure: it waits, and the sign-in sets it off. (The app still says so
// if none has finished in hours.)
async function syncIfDue() {
  const s = await settings()
  const { triedAt = 0 } = await chrome.storage.session.get('triedAt')
  const due = Date.now() - s.okAt > (SYNC_MINUTES - 5) * 60 * 1000
  if (!s.code || !due || Date.now() - triedAt < RETRY_MS) return
  const last = await sync(s.auto ? 'enter' : 'check', undefined, true)
  // Waiting for a sign-in costs nothing to look again for.
  if (last && !last.waiting) await chrome.storage.session.set({ triedAt: Date.now() })
}

// ---- The portal's page ------------------------------------------------------

// Always in a tab Greg is signed in on, never one of its own: the portal ties a
// sign-in to its tab, and its pages sign the whole browser out when they load in
// a new one. Nothing on the tab's page is touched; only requests are made.
async function withPortal(work) {
  const tabs = (await chrome.tabs.query({ url: PORTAL + '/*' })).filter(t => !t.discarded && t.status === 'complete')
  let refused = { ok: false, reason: 'signed_out', detail: 'No Aviara tab is open.' }
  for (const tab of tabs) {
    const run = runner(tab.id)
    let first
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['portal.js'] })
      first = await run('orders')
    } catch (e) {
      first = { ok: false, reason: 'error', detail: e.message }
    }
    if (first.ok) return work(run)
    refused = first
  }
  // Nothing has been read or changed.
  throw Object.assign(new Error(refused.detail || refused.reason), { reason: refused.reason, notSignedIn: refused.reason === 'signed_out' })
}

function runner(tabId) {
  return async (name, ...args) => {
    const [frame] = await withinTime(chrome.scripting.executeScript({
      target: { tabId },
      func: (n, a) => globalThis.linkupPortal[n](...a),
      args: [name, args],
    }))
    if (!frame || !frame.result) throw Object.assign(new Error('The Aviara tab was closed or moved to another page.'), { reason: 'error' })
    return frame.result
  }
}

function withinTime(work) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('The portal took too long to answer.'), { reason: 'error' })), STEP_MS)
    work.then(v => { clearTimeout(timer); resolve(v) }, e => { clearTimeout(timer); reject(e) })
  })
}

function need(answer) {
  if (!answer.ok) throw Object.assign(new Error(answer.detail || answer.reason), { reason: answer.reason })
  return answer
}

// Every reservation or none: a sheet with a piece missing isn't one to plan from.
async function readSheet(run, label) {
  const { orders } = need(await run('orders'))
  if (!orders.length) throw Object.assign(new Error('No reservations found.'), { reason: 'unreadable' })
  const reservations = []
  for (const o of orders) {
    await alive(label + ' ' + (reservations.length + 1) + ' of ' + orders.length + '…')
    reservations.push(need(await run('reservation', o.confirmation)).reservation)
    await pause(PAUSE_MS)
  }
  return { orders, reservations }
}

// ---- The app ----------------------------------------------------------------

async function tell(s, body) {
  const res = await fetch(s.app + '/api/tee-sheet-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.code },
    body: JSON.stringify(body),
    credentials: 'omit',
    redirect: 'error',
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(json.error || 'The LinkUp app did not answer.'), { fromApp: true })
  return json
}

// ---- Booking a foursome ahead ------------------------------------------------

// Greg's daily booking (rules in the app: src/lib/tee-sheet/booking.ts). At
// every sync: the app says which dates to book and how to choose, this books
// them in the portal, and the app puts each on the calendar and tells Greg by
// email and push. Aviara's sheet changes all day as members cancel, so earlier
// dates with nothing on them are looked at again, a few each time. Production only.

// Aviara limits tee time searches (2026-12-26: it answered 429 to Greg's
// browser, and its own page then spun forever until its site data was cleared).
// So: searches are spaced out, one run looks at only a few of the earlier
// empty dates (the ones looked at longest ago), and a refusal stops all
// searching for hours, Book now included.
const SEARCH_GAP_MS = 8000
const MAX_OPEN_LOOKS = 5
const REST_MS = 6 * 60 * 60 * 1000

// The only way this searches: never sooner than SEARCH_GAP_MS after the last
// one, whichever run made it.
async function search(run, date) {
  const { searchedAt = 0 } = await chrome.storage.session.get('searchedAt')
  const wait = searchedAt + SEARCH_GAP_MS - Date.now()
  if (wait > 0) await pause(wait)
  await chrome.storage.session.set({ searchedAt: Date.now() })
  return need(await run('teeTimes', date))
}

async function restingUntil() {
  const { restUntil = 0 } = await chrome.storage.local.get('restUntil')
  return restUntil > Date.now() ? restUntil : 0
}

const restMessage = until =>
  'Aviara is limiting requests, so no tee times will be searched or booked until ' +
  new Date(until).toLocaleString('en-US', { timeZone: TIMEZONE, weekday: 'short', hour: 'numeric', minute: '2-digit' }) + '.'

async function rest() {
  const until = Date.now() + REST_MS
  await chrome.storage.local.set({ restUntil: until })
  return restMessage(until)
}

// Which of the earlier empty dates to look at this time: those looked at
// longest ago, soonest date first among equals, so all get their turn.
async function openToLookAt(open) {
  const { lookedAt = {} } = await chrome.storage.local.get('lookedAt')
  return [...open]
    .sort((a, b) => (lookedAt[a.date] || 0) - (lookedAt[b.date] || 0) || a.date.localeCompare(b.date))
    .slice(0, MAX_OPEN_LOOKS)
}

async function lookedAtNow(date) {
  const { lookedAt = {} } = await chrome.storage.local.get('lookedAt')
  const today = todayAtClub()
  const kept = Object.fromEntries(Object.entries(lookedAt).filter(([d]) => d >= today))
  await chrome.storage.local.set({ lookedAt: { ...kept, [date]: Date.now() } })
}

const twelve = hhmm => {
  const [h, m] = hhmm.split(':').map(Number)
  return (h % 12 || 12) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' AM' : ' PM')
}

// The same choice as pickTeeTime in the app's booking.ts, which is tested.
function pickTeeTime(times, rule) {
  const open = new Set(times.filter(t => t.players >= 4).map(t => t.time))
  for (const t of rule.prefer) if (open.has(t)) return t
  return [...open].filter(t => t >= rule.from && t <= rule.to).sort()[0] || null
}

// Why no time would do, in words, with the nearest open times when the rule
// is a single time (summer's 1:30), so Greg can see what Aviara has instead.
function missedReason(times, rule) {
  if (rule.from !== rule.to) return 'nothing free for a foursome from ' + twelve(rule.from) + ' to ' + twelve(rule.to)
  const mins = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
  const near = times
    .filter(t => t.players >= 4)
    .map(t => t.time)
    .sort((x, y) => Math.abs(mins(x) - mins(rule.from)) - Math.abs(mins(y) - mins(rule.from)))
    .slice(0, 2)
    .sort()
  return twelve(rule.from) + ' not free for a foursome' + (near.length ? ' (nearest open: ' + near.map(twelve).join(', ') + ')' : '')
}

// The same choice as pickGroupTimes in the app's booking.ts, which is tested:
// four tee times in a row (each within 10 minutes of the last), the first in
// the window, holding every one Greg already holds that date.
const NEXT_TEE_TIME_MINUTES = 10
const mins = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
function pickGroupTimes(times, group) {
  const held = new Set(group.held)
  const usable = [...new Set([...times.filter(t => t.players >= 4).map(t => t.time), ...held])].sort()
  const score = b => [b.length, b.filter(t => held.has(t)).length, -mins(b[0])]
  const better = (a, b) => {
    const [x, y] = [score(a), score(b)]
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i]
    return false
  }
  let best = null
  usable.forEach((first, i) => {
    if (first < group.firstFrom || first > group.firstTo) return
    const block = [first]
    for (let j = i + 1; j < usable.length && block.length < group.foursomes; j++) {
      if (mins(usable[j]) - mins(block[block.length - 1]) > NEXT_TEE_TIME_MINUTES) break
      block.push(usable[j])
    }
    if ([...held].some(t => !block.includes(t))) return
    if (!best || better(block, best)) best = block
  })
  if (!best) return null
  const add = best.filter(t => !held.has(t))
  return add.length ? { block: best, add } : null
}

function groupMissedReason(group) {
  const window = group.firstFrom === '12:00' && group.firstTo === '12:08'
    ? '12:00 or 12:08'
    : 'from ' + twelve(group.firstFrom) + ' to ' + twelve(group.firstTo)
  if (group.held.length) return 'group day: no free tee times next to your ' + group.held.map(twelve).join(', ') + ' (' + group.held.length + ' of ' + group.foursomes + ' foursomes held)'
  return 'group day: no tee time free for a foursome starting ' + window
}

// A group day: books the block's tee times one at a time, searching again
// before each so the portal's answers are fresh. Returns why to stop, if it must.
async function bookGroup(run, day, setup, booked, missed) {
  const g = day.group
  let found = await search(run, day.date)
  const pick = pickGroupTimes(found.times, g)
  if (!pick) {
    missed.push({ date: day.date, reason: groupMissedReason(g), key: 'group ' + g.held.length })
    return null
  }
  let got = g.held.length
  for (const [n, time] of pick.add.entries()) {
    await alive('Booking ' + day.date + ', ' + twelve(time) + '…')
    if (n > 0) found = await search(run, day.date)
    const t = found.times.find(x => x.time === time && x.players >= 4)
    if (!t) {
      missed.push({ date: day.date, reason: 'group day: ' + twelve(time) + ' was taken while booking' })
      break
    }
    const r = await run('book', day.date, found, t, setup, true)
    if (r.ok) {
      booked.push({ date: day.date, time, confirmation: r.confirmation })
      got++
    } else missed.push({ date: day.date, reason: r.error })
    if (r.stop) return r.stop
    if (!r.ok) break
    await pause(PAUSE_MS)
  }
  if (got < g.foursomes && got === g.held.length + pick.add.length) {
    missed.push({ date: day.date, reason: 'group day: ' + got + ' of ' + g.foursomes + ' foursomes in a row (' + pick.block.map(twelve).join(', ') + '); no more free next to them yet', key: 'group ' + got })
  }
  return null
}

function mayBookNow(s, force) {
  return s.app === APPS[0] && (force || s.book)
}

// Bookings the app hasn't been told of (it couldn't be reached) go with the next run.
async function report(s, booked, missed) {
  const { unreported = [] } = await chrome.storage.local.get('unreported')
  const all = [...unreported, ...booked]
  if (!all.length && !missed.length) return
  try {
    await tell(s, { action: 'booked', booked: all, missed })
    await chrome.storage.local.set({ unreported: [] })
  } catch (e) {
    await chrome.storage.local.set({ unreported: all })
  }
}

async function bookAhead(s, run, reservations) {
  const today = todayAtClub()
  const booked = []
  const missed = []
  let looked = 0
  let waiting = 0
  let stop = null
  let error
  const resting = await restingUntil()
  if (resting) return { booked, missed, looked, waiting, error: restMessage(resting) }
  try {
    await alive('Looking for tee times to book…')
    const { setup } = need(await run('bookingSetup'))
    const plan = await tell(s, { action: 'booking_days', reservations, last_open: setup.lastOpen })
    for (const x of plan.skipped || []) missed.push({ date: x.date, reason: x.reason })
    // `openedUp`: an earlier date looked at again. Still nothing is no news.
    const open = await openToLookAt(plan.open || [])
    waiting = (plan.open || []).length - open.length
    for (const day of [...(plan.days || []), ...open.map(d => ({ ...d, openedUp: true }))]) {
      await alive((day.openedUp ? 'Looking again at ' : 'Booking ') + day.date + '…')
      if (day.group) {
        stop = await bookGroup(run, day, setup, booked, missed)
        if (stop) break
        await pause(PAUSE_MS)
        continue
      }
      const found = await search(run, day.date)
      const pick = pickTeeTime(found.times, day.rule)
      if (day.openedUp) {
        looked++
        await lookedAtNow(day.date)
      }
      if (!pick) {
        if (!day.openedUp) missed.push({ date: day.date, reason: missedReason(found.times, day.rule), key: 'none' })
        await pause(PAUSE_MS)
        continue
      }
      const r = await run('book', day.date, found, found.times.find(t => t.time === pick), setup)
      if (r.ok) booked.push({ date: day.date, time: pick, confirmation: r.confirmation, ...(day.openedUp ? { opened_up: true } : {}) })
      else missed.push({ date: day.date, reason: r.error })
      stop = r.stop
      if (stop) break
      await pause(PAUSE_MS)
    }
  } catch (e) {
    // What was booked before it still counts, so this is told, not thrown.
    stop = e.reason
    error = e.message
  } finally {
    if (stop === 'blocked') error = await rest()

    // A date missed for the same reason as before isn't news; the app only
    // hears of it once. `key` is the reason without the times in it, which
    // change through the day.
    const keyOf = m => m.date + '|' + (m.key || m.reason)
    const { missedTold = {} } = await chrome.storage.local.get('missedTold')
    const told = Object.fromEntries(Object.entries(missedTold).filter(([k]) => k.slice(0, 10) >= today))
    const fresh = missed.filter(m => !told[keyOf(m)])
    for (const m of fresh) told[keyOf(m)] = true
    await report(s, booked, fresh.map(({ date, reason }) => ({ date, reason })))
    await chrome.storage.local.set({ missedTold: told })
  }
  return { booked, missed, looked, waiting, error }
}

// ---- A sync -----------------------------------------------------------------

async function lock() {
  const { lockedAt = 0 } = await chrome.storage.session.get('lockedAt')
  if (Date.now() - lockedAt < LOCK_MS) return false
  await alive('Looking for the Aviara tab…')
  return true
}

function alive(progress) {
  return chrome.storage.session.set({ lockedAt: Date.now(), progress })
}

const sameChange = (a, b) => ['confirmation', 'slot', 'from', 'to'].every(k => a[k] === b[k])

async function remember(last) {
  await chrome.storage.local.set({ last: { at: Date.now(), ...last } })
  const n = last.error ? '!' : last.pending && last.pending.length ? String(last.pending.length) : ''
  chrome.action.setBadgeBackgroundColor({ color: last.error ? '#b91c1c' : '#b45309' })
  chrome.action.setBadgeText({ text: n })
}

// `approved`: only these changes may be made (the ones the popup showed).
// `unasked`: nobody clicked; see syncIfDue.
// `forceBook`: the popup's Book now, whether or not daily booking is on.
async function sync(asked, approved, unasked, forceBook) {
  const s = await settings()
  // Entering the changes he ticked is not a sync: it only enters those.
  const mayBook = !approved && mayBookNow(s, forceBook)
  let booking = null
  // Staging is test data: it never writes to the real tee sheet. The app
  // refuses too.
  const mode = asked === 'enter' && s.app === APPS[0] ? 'enter' : 'check'
  if (!s.code || !APPS.includes(s.app)) return { error: 'Paste the code from Admin → Tee Sheet first.' }
  if (!(await lock())) return { error: 'A sync is already running.' }
  let runId
  let last
  try {
    last = await withPortal(async run => {
      let { orders, reservations } = await readSheet(run, 'Reading reservation')
      if (mayBook) {
        booking = await bookAhead(s, run, reservations).catch(e => ({ booked: [], missed: [], error: e.message }))
        if (booking.booked.length) ({ orders, reservations } = await readSheet(run, 'Reading reservation'))
      }
      await alive('Comparing with the calendar…')
      const plan = await tell(s, { action: 'plan', mode, automatic: !approved, reservations })
      if (mode === 'check' || plan.mode !== 'enter' || !plan.changes.length) return { mode, done: [], pending: plan.changes, problems: plan.problems }
      runId = plan.run_id

      const results = []
      for (const change of plan.changes) {
        if (approved && !approved.some(a => sameChange(a, change))) continue
        await alive('Entering change ' + (results.length + 1) + '…')
        const order = orders.find(o => o.confirmation === change.confirmation)
        const r = reservations.find(x => x.confirmation === change.confirmation)
        if (!order || !r) continue
        const answer = await run('apply', change, order.sponsor, r.tee_time)
        results.push({ confirmation: change.confirmation, slot: change.slot, ok: answer.ok === true, error: answer.error })
        if (answer.stop) break
        await pause(PAUSE_MS)
      }

      const after = await readSheet(run, 'Checking reservation')
      const end = await tell(s, { action: 'result', run_id: runId, results, reservations: after.reservations })
      runId = undefined
      const done = plan.changes.filter(c => results.some(x => x.ok && x.confirmation === c.confirmation && x.slot === c.slot))
      return { mode, done, pending: end.pending, problems: end.problems }
    })
    await chrome.storage.local.set({ okAt: Date.now() })
    chrome.alarms.create('sync', { delayInMinutes: SYNC_MINUTES, periodInMinutes: SYNC_MINUTES })
  } catch (e) {
    let message = e.message
    if (e.notSignedIn && unasked) {
      message = 'Waiting for you to sign in to Aviara. The sync will run then.'
    } else if (!e.fromApp) {
      const noted = await tell(s, { action: 'failed', reason: e.reason || 'error', run_id: runId }).catch(() => null)
      // With what exactly went wrong, where there's more than the reason.
      const detail = e.message && e.message !== e.reason ? ' (' + e.message + ')' : ''
      message = noted && noted.message ? noted.message + detail : message
    }
    last = { mode, error: message, waiting: !!(e.notSignedIn && unasked) }
  } finally {
    if (booking && last) last.booking = booking
    await chrome.storage.session.set({ lockedAt: 0, progress: '' })
  }
  await remember(last)
  return last
}

// ---- Staying signed in (off unless turned on in the popup) -------------------

// Reloads the signed-in tabs. A tab left idle signs the whole browser out after
// 20 minutes, so each one counts. One Greg is looking at is left alone while
// he's at the computer, as is one part way through something, and none is
// reloaded while a sync is using it.
async function keepSignedIn() {
  const s = await settings()
  const { lockedAt = 0 } = await chrome.storage.session.get('lockedAt')
  if (!s.keepSignedIn || Date.now() - lockedAt < LOCK_MS) return
  const away = (await chrome.idle.queryState(300)) !== 'active'
  for (const t of await chrome.tabs.query({ url: PORTAL + '/*' })) {
    const inFront = t.active && (await chrome.windows.get(t.windowId).catch(() => ({}))).focused
    if ((inFront && !away) || /modify-players|checkout|cart|login/.test(t.url || '')) continue
    // So Chrome doesn't put it to sleep to save memory.
    await chrome.tabs.update(t.id, { autoDiscardable: false }).catch(() => {})
    await chrome.tabs.reload(t.id).catch(() => {})
  }
}

// ---- Recording a booking made by hand ---------------------------------------

// While on, every Aviara tab has recorder.js in its own world, put back after
// each page load. Reads only: the extension learns from it how the portal
// books, nothing is sent anywhere.
async function recordIn(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['recorder.js'] }).catch(() => {})
}

async function portalTabs() {
  return (await chrome.tabs.query({ url: PORTAL + '/*' })).filter(t => !t.discarded)
}

async function startRecording() {
  const tabs = await portalTabs()
  if (!tabs.length) return { error: 'Open your signed-in Aviara tab first.' }
  for (const t of tabs) {
    await chrome.scripting
      .executeScript({
        target: { tabId: t.id },
        world: 'MAIN',
        func: () => {
          sessionStorage.removeItem('linkupRecording')
          sessionStorage.setItem('linkupRecordingOn', '1')
        },
      })
      .catch(() => {})
    await recordIn(t.id)
  }
  return { recording: true }
}

async function stopRecording() {
  const entries = []
  for (const t of await portalTabs()) {
    const [frame] = await chrome.scripting
      .executeScript({
        target: { tabId: t.id },
        world: 'MAIN',
        func: () => {
          const list = JSON.parse(sessionStorage.getItem('linkupRecording') || '[]')
          sessionStorage.removeItem('linkupRecording')
          sessionStorage.removeItem('linkupRecordingOn')
          return list
        },
      })
      .catch(() => [])
    if (frame && Array.isArray(frame.result)) entries.push(...frame.result)
  }
  entries.sort((a, b) => String(a.at).localeCompare(String(b.at)))
  return { entries, version: chrome.runtime.getManifest().version }
}

// How many requests the Aviara tabs hold, recording or not: a recording
// outlives the popup being closed, and is only taken by Stop and copy.
async function recordedCount() {
  let n = 0
  let recording = false
  for (const t of await portalTabs()) {
    const [frame] = await chrome.scripting
      .executeScript({
        target: { tabId: t.id },
        world: 'MAIN',
        func: () => ({
          count: JSON.parse(sessionStorage.getItem('linkupRecording') || '[]').length,
          on: sessionStorage.getItem('linkupRecordingOn') === '1',
        }),
      })
      .catch(() => [])
    if (frame && frame.result) {
      n += frame.result.count || 0
      recording = recording || !!frame.result.on
    }
  }
  return { count: n, recording }
}

// ---- The extension's window -------------------------------------------------

// Its own window rather than a drop-down: Chrome closes a drop-down at the
// first click on the page, and it can't be moved off the portal's buttons.
chrome.action.onClicked.addListener(async () => {
  const { windowId } = await chrome.storage.session.get('windowId')
  if (windowId) {
    const ok = await chrome.windows.update(windowId, { focused: true }).then(() => true, () => false)
    if (ok) return
  }
  const win = await chrome.windows.create({ url: 'popup.html', type: 'popup', width: 400, height: 640 })
  await chrome.storage.session.set({ windowId: win.id })
})

chrome.windows.onRemoved.addListener(async id => {
  const { windowId } = await chrome.storage.session.get('windowId')
  if (id === windowId) await chrome.storage.session.remove('windowId')
})

// ---- The popup --------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false
  if (msg.type === 'sync') {
    settings()
      .then(s => (msg.approved ? sync('enter', (Array.isArray(msg.approved) ? msg.approved : [])) : sync(s.auto ? 'enter' : 'check', undefined, false, msg.book === true)))
      .then(reply, e => reply({ error: e.message }))
    return true
  }
  if (msg.type === 'record-start') {
    startRecording().then(reply, e => reply({ error: e.message }))
    return true
  }
  if (msg.type === 'record-count') {
    recordedCount().then(reply, () => reply({ count: 0, recording: false }))
    return true
  }
  if (msg.type === 'record-stop') {
    stopRecording().then(reply, e => reply({ error: e.message }))
    return true
  }
  if (msg.type === 'alarms') {
    setAlarms().then(() => reply({}))
    return true
  }
  return false
})
