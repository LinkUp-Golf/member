const $ = id => document.getElementById(id)
const DEFAULTS = { code: '', app: 'https://app.linkup.golf', auto: false, keepSignedIn: false, book: false, last: null }
const STAGING = 'https://app-dev.linkup.golf'

const text = c =>
  ({ add: 'Add ' + c.to, remove: 'Remove ' + c.from, replace: 'Replace ' + c.from + ' with ' + c.to, hold: 'Hold a slot for a guest' })[c.kind] || ''
const when = x => {
  const [h, m] = x.time.split(':').map(Number)
  const day = new Date(x.date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
  return day + ', ' + (h % 12 || 12) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' AM' : ' PM')
}

// The changes on screen, which are the only ones a click may make.
let shown = []

function list(title, items, each) {
  if (!items || !items.length) return
  const h = document.createElement('h2')
  h.textContent = title
  const ul = document.createElement('ul')
  for (const i of items) {
    const li = document.createElement('li')
    const at = document.createElement('span')
    at.textContent = when(i)
    li.append(at, i.text || text(i))
    if (each) {
      const b = document.createElement('button')
      b.className = 'one'
      b.textContent = 'Enter'
      b.setAttribute('aria-label', 'Enter only: ' + text(i))
      b.addEventListener('click', () => run([i]))
      li.append(b)
    }
    ul.append(li)
  }
  $('lists').append(h, ul)
}

// A sync may be running that this popup didn't start: the 3-hourly one, or one
// from before the popup was closed.
async function running() {
  const { lockedAt = 0, progress = '' } = await chrome.storage.session.get(['lockedAt', 'progress'])
  return Date.now() - lockedAt < 90000 ? progress || 'A sync is running…' : ''
}

let wasRunning = false
async function watch() {
  const now = await running()
  if (now) {
    lockButtons(true)
    $('status').className = ''
    $('status').textContent = now
  } else if (wasRunning) {
    lockButtons(false)
    await show()
  }
  wasRunning = !!now
}
setInterval(watch, 700)

const day = date => new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })

// What the daily booking did on this run.
function showBooking(b) {
  if (!b) return
  const lines = [
    ...b.booked.map(x => day(x.date) + ', ' + when({ date: x.date, time: x.time }).split(', ').pop() + ': booked (' + x.confirmation + ')'),
    ...b.missed.map(x => day(x.date) + ': not booked, ' + x.reason),
    ...(b.error ? ['Booking stopped: ' + b.error] : []),
  ]
  const still = (b.looked || 0) - b.booked.filter(x => x.opened_up).length
  if (still > 0) lines.push('Looked again at ' + still + ' empty day' + (still === 1 ? '' : 's') + ': nothing to book yet.')
  if (b.waiting > 0) lines.push(b.waiting + ' more empty day' + (b.waiting === 1 ? '' : 's') + ' to look at over the next syncs.')
  if (!lines.length) lines.push('Nothing to book: you hold every date up to the last one open.')
  const h = document.createElement('h2')
  h.textContent = 'Booking ahead'
  const ul = document.createElement('ul')
  for (const l of lines) {
    const li = document.createElement('li')
    li.textContent = l
    ul.append(li)
  }
  $('lists').append(h, ul)
}

async function show() {
  const s = await chrome.storage.local.get(DEFAULTS)
  const staging = s.app === STAGING
  $('lists').textContent = ''
  $('check').textContent = s.auto && !staging ? 'Sync now' : 'Check now'
  $('check').disabled = !s.code
  $('enter').hidden = true
  $('bookNow').hidden = !s.code || staging
  $('bookNow').disabled = !s.code
  const last = s.last
  if (!s.code) {
    $('status').className = ''
    $('status').textContent = 'Paste the code from Admin → Tee Sheet under Settings to begin.'
    $('setup').open = true
    return
  }
  if (!last) { $('status').textContent = 'Not run yet.'; return }
  const at = new Date(last.at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })
  if (last.error) {
    $('status').className = last.waiting ? '' : 'bad'
    $('status').textContent = at + ': ' + last.error
    showBooking(last.booking)
    return
  }
  showBooking(last.booking)
  const open = last.pending.length + last.problems.length
  $('status').className = open ? '' : 'good'
  $('status').textContent = at + ': ' + (open ? open + ' to look at.' : 'the tee sheet matches the calendar.')
  list('Entered', last.done)
  shown = last.pending
  list('To enter', last.pending, !staging)
  list('Needs you', last.problems)
  if (last.pending.length && !staging) {
    $('enter').hidden = false
    $('enter').textContent = last.pending.length === 1 ? 'Enter this change' : 'Enter these ' + last.pending.length + ' changes'
  }
}

function lockButtons(on) {
  for (const b of document.querySelectorAll('#check, #enter, #bookNow, .one')) b.disabled = on
}

async function run(approved, book) {
  lockButtons(true)
  $('status').className = ''
  $('status').textContent = 'Looking for the Aviara tab…'
  const answer = await chrome.runtime.sendMessage({ type: 'sync', approved, book: book === true })
  lockButtons(false)
  await show()
  if (answer && answer.error) {
    $('status').className = 'bad'
    $('status').textContent = answer.error
  }
}

// Asks the app about the code before a sync spends a minute finding out. A code
// it accepts gets as far as "400: no tee sheet was sent".
async function codeProblem(app, code) {
  const host = new URL(app).host
  try {
    const res = await fetch(app + '/api/tee-sheet-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + code },
      body: '{}',
      credentials: 'omit',
    })
    if (res.status === 400) return ''
    if (res.status === 401) return host + ' doesn’t know this code. Make a new one at ' + host + '/admin/tee-sheet, paste it here and save.'
    return host + ' could not check the code (' + res.status + ').'
  } catch (e) {
    return host + ' could not be reached.'
  }
}

$('check').addEventListener('click', () => run(null))
$('bookNow').addEventListener('click', () => {
  if (confirm('Book a foursome now on each newly open date, and on up to 5 earlier empty dates, where Aviara has a tee time free?')) run(null, true)
})
$('enter').addEventListener('click', () => run(shown))
$('save').addEventListener('click', async () => {
  await chrome.storage.local.set({
    code: $('code').value.trim(),
    app: $('app').value,
    auto: $('auto').checked,
    keepSignedIn: $('keep').checked,
    book: $('book').checked,
    last: null,
    okAt: 0,
  })
  await chrome.runtime.sendMessage({ type: 'alarms' })
  await show()
  $('saved').textContent = ' Checking the code…'
  const problem = await codeProblem($('app').value, $('code').value.trim())
  $('saved').className = problem ? 'bad' : 'good'
  $('saved').textContent = ' ' + (problem || 'Saved. Connected to ' + new URL($('app').value).host + '.')
})

// ---- Record a booking ----------------------------------------------------------

// Stop and copy is never locked: whatever the Aviara tab holds can be taken,
// whether or not this window was open while it was recorded.
let held = 0
function recording(on, count = held) {
  held = count
  $('recStart').textContent = on || count ? 'Start over' : 'Start'
  $('recStop').disabled = false
  if (on || count) {
    $('record').open = true
    $('recStatus').className = ''
    $('recStatus').textContent = (on ? 'Recording. ' : 'Stopped recording. ') + count + ' request' + (count === 1 ? '' : 's') + ' saved so far.' +
      (on ? ' Book one tee time by hand in your Aviara tab, then click Stop and copy.' : ' Click Stop and copy to take them.')
  }
}

async function refreshRecording() {
  if (!$('recOut').hidden) return
  const s = await chrome.runtime.sendMessage({ type: 'record-count' }).catch(() => null)
  if (s) recording(s.recording, s.count)
}
setInterval(refreshRecording, 3000)

$('recStart').addEventListener('click', async () => {
  if (held && !confirm('Start over? This throws away the ' + held + ' requests already recorded.')) return
  $('recOut').hidden = true
  const answer = await chrome.runtime.sendMessage({ type: 'record-start' })
  if (answer && answer.error) {
    $('recStatus').className = 'bad'
    $('recStatus').textContent = answer.error
    return
  }
  recording(true, 0)
})

$('recStop').addEventListener('click', async () => {
  const answer = await chrome.runtime.sendMessage({ type: 'record-stop' })
  recording(false, 0)
  const n = answer && answer.entries ? answer.entries.length : 0
  const text = JSON.stringify(answer, null, 1)
  $('recOut').value = text
  $('recOut').hidden = false
  let copied = false
  try {
    await navigator.clipboard.writeText(text)
    copied = true
  } catch (e) {}
  $('recStatus').className = n ? 'good' : 'bad'
  $('recStatus').textContent = n
    ? n + ' requests recorded' + (copied ? ' and copied. Paste them to Claude.' : '. Select the text below, copy it and paste it to Claude.')
    : 'Nothing was recorded. Was the booking made in the Aviara tab while recording?'
})

refreshRecording()

chrome.storage.local.get(DEFAULTS).then(s => {
  $('code').value = s.code
  $('app').value = s.app
  $('auto').checked = s.auto
  $('keep').checked = s.keepSignedIn
  $('book').checked = s.book
  show()
})
