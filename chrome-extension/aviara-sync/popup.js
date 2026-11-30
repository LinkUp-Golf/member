const $ = id => document.getElementById(id)
const DEFAULTS = { code: '', app: 'https://app.linkup.golf', auto: false, keepSignedIn: false, last: null }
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

async function show() {
  const s = await chrome.storage.local.get(DEFAULTS)
  const staging = s.app === STAGING
  $('lists').textContent = ''
  $('check').textContent = s.auto && !staging ? 'Sync now' : 'Check now'
  $('check').disabled = !s.code
  $('enter').hidden = true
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
    return
  }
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
  for (const b of document.querySelectorAll('#check, #enter, .one')) b.disabled = on
}

async function run(approved) {
  lockButtons(true)
  $('status').className = ''
  $('status').textContent = 'Looking for the Aviara tab…'
  const answer = await chrome.runtime.sendMessage({ type: 'sync', approved })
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
$('enter').addEventListener('click', () => run(shown))
$('save').addEventListener('click', async () => {
  await chrome.storage.local.set({
    code: $('code').value.trim(),
    app: $('app').value,
    auto: $('auto').checked,
    keepSignedIn: $('keep').checked,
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

chrome.storage.local.get(DEFAULTS).then(s => {
  $('code').value = s.code
  $('app').value = s.app
  $('auto').checked = s.auto
  $('keep').checked = s.keepSignedIn
  show()
})
