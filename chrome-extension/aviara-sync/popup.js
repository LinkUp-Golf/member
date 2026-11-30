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

function list(title, items) {
  if (!items || !items.length) return
  const h = document.createElement('h2')
  h.textContent = title
  const ul = document.createElement('ul')
  for (const i of items) {
    const li = document.createElement('li')
    const at = document.createElement('span')
    at.textContent = when(i)
    li.append(at, i.text || text(i))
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
    $('check').disabled = true
    $('enter').disabled = true
    $('status').className = ''
    $('status').textContent = now
  } else if (wasRunning) {
    $('enter').disabled = false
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
    $('status').className = 'bad'
    $('status').textContent = at + ': ' + last.error
    return
  }
  const open = last.pending.length + last.problems.length
  $('status').className = open ? '' : 'good'
  $('status').textContent = at + ': ' + (open ? open + ' to look at.' : 'the tee sheet matches the calendar.')
  list('Entered', last.done)
  list('To enter', last.pending)
  list('Needs you', last.problems)
  if (last.pending.length && !staging) {
    $('enter').hidden = false
    $('enter').textContent = last.pending.length === 1 ? 'Enter this change' : 'Enter these ' + last.pending.length + ' changes'
  }
}

async function run(approvedOnly) {
  $('check').disabled = true
  $('enter').disabled = true
  $('status').className = ''
  $('status').textContent = 'Looking for the Aviara tab…'
  const answer = await chrome.runtime.sendMessage({ type: 'sync', approvedOnly })
  $('enter').disabled = false
  await show()
  if (answer && answer.error) {
    $('status').className = 'bad'
    $('status').textContent = answer.error
  }
}

$('check').addEventListener('click', () => run(false))
$('enter').addEventListener('click', () => run(true))
$('save').addEventListener('click', async () => {
  await chrome.storage.local.set({
    code: $('code').value.trim(),
    app: $('app').value,
    auto: $('auto').checked,
    keepSignedIn: $('keep').checked,
    last: null,
  })
  await chrome.runtime.sendMessage({ type: 'alarms' })
  $('saved').textContent = ' Saved.'
  show()
})

chrome.storage.local.get(DEFAULTS).then(s => {
  $('code').value = s.code
  $('app').value = s.app
  $('auto').checked = s.auto
  $('keep').checked = s.keepSignedIn
  show()
})
