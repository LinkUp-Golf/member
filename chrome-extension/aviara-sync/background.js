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

const DEFAULTS = { code: '', app: APPS[0], auto: false, keepSignedIn: false, last: null, okAt: 0 }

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
let settling = false
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (!(tab.url || '').startsWith(PORTAL + '/') || !(info.url || info.status === 'complete') || settling) return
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
async function sync(asked, approved, unasked) {
  const s = await settings()
  // Staging is test data: it never writes to the real tee sheet. The app
  // refuses too.
  const mode = asked === 'enter' && s.app === APPS[0] ? 'enter' : 'check'
  if (!s.code || !APPS.includes(s.app)) return { error: 'Paste the code from Admin → Tee Sheet first.' }
  if (!(await lock())) return { error: 'A sync is already running.' }
  let runId
  let last
  try {
    last = await withPortal(async run => {
      const { orders, reservations } = await readSheet(run, 'Reading reservation')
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

// ---- The popup --------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false
  if (msg.type === 'sync') {
    settings()
      .then(s => (msg.approved ? sync('enter', (Array.isArray(msg.approved) ? msg.approved : [])) : sync(s.auto ? 'enter' : 'check')))
      .then(reply, e => reply({ error: e.message }))
    return true
  }
  if (msg.type === 'alarms') {
    setAlarms().then(() => reply({}))
    return true
  }
  return false
})
