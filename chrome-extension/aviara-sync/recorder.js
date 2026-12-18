// Records what the Aviara portal's own pages ask its server while Greg books a
// tee time by hand, so the extension can learn to book one itself. Runs in the
// page's own world (it has to see the page's requests); reads only, sends
// nothing anywhere. Kept in the tab's sessionStorage, which survives a page
// reload, until the popup's "Stop and copy" takes it. Saves only while the
// tab's linkupRecordingOn is '1' (Start sets it, Stop and copy clears it), so
// it can be put on every portal page and stay quiet.
//
// Sign-in requests are never recorded, and any field that looks like a
// password, card or token is hidden.

;(function () {
  if (window.__linkupRecording) return
  window.__linkupRecording = true

  const KEY = 'linkupRecording'
  const MAX_ENTRIES = 200
  const MAX_TEXT = 20000
  const SECRET = /pass|card|cvv|cvc|token|secret|authori|cookie/i

  const skip = url => !/\/api\//i.test(url) || /login|logout|password/i.test(url)

  function hide(value) {
    if (Array.isArray(value)) return value.map(hide)
    if (value && typeof value === 'object') {
      const out = {}
      for (const [k, v] of Object.entries(value)) out[k] = SECRET.test(k) ? '[hidden]' : hide(v)
      return out
    }
    return value
  }

  function tidy(text) {
    if (typeof text !== 'string' || !text) return text || null
    try {
      return hide(JSON.parse(text))
    } catch (e) {
      return text.slice(0, MAX_TEXT)
    }
  }

  function save(entry) {
    if (sessionStorage.getItem('linkupRecordingOn') !== '1') return
    try {
      const list = JSON.parse(sessionStorage.getItem(KEY) || '[]')
      list.push({ at: new Date().toISOString(), page: location.pathname + location.hash, ...entry })
      let kept = list.slice(-MAX_ENTRIES)
      // Oldest first out, so what's kept is still whole and readable.
      while (kept.length > 1 && JSON.stringify(kept).length > 4000000) kept = kept.slice(1)
      sessionStorage.setItem(KEY, JSON.stringify(kept))
    } catch (e) {}
  }

  const headersOf = h => {
    const out = {}
    for (const [k, v] of Object.entries(h || {})) out[k] = SECRET.test(k) ? '[hidden]' : String(v).slice(0, 200)
    return out
  }

  const fetchBefore = window.fetch
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || ''
    const method = (init && init.method) || (input && input.method) || 'GET'
    const body = init && typeof init.body === 'string' ? init.body : null
    const res = await fetchBefore.apply(this, arguments)
    if (!skip(url)) {
      res.clone().text().then(
        text => save({ via: 'fetch', method, url, headers: headersOf(init && init.headers), body: tidy(body), status: res.status, response: tidy(text) }),
        () => {},
      )
    }
    return res
  }

  const open = XMLHttpRequest.prototype.open
  const setHeader = XMLHttpRequest.prototype.setRequestHeader
  const send = XMLHttpRequest.prototype.send
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__linkup = { method, url: String(url), headers: {} }
    return open.apply(this, arguments)
  }
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (this.__linkup) this.__linkup.headers[name] = value
    return setHeader.apply(this, arguments)
  }
  XMLHttpRequest.prototype.send = function (body) {
    const r = this.__linkup
    if (r && !skip(r.url)) {
      this.addEventListener('loadend', () => {
        let text = null
        try {
          text = this.responseType === '' || this.responseType === 'text' ? this.responseText : JSON.stringify(this.response)
        } catch (e) {}
        save({ via: 'xhr', method: r.method, url: r.url, headers: headersOf(r.headers), body: tidy(typeof body === 'string' ? body : null), status: this.status, response: tidy(text) })
      })
    }
    return send.apply(this, arguments)
  }
})()
