// What the sync does on the Aviara portal (EZLinks), run inside one of its own
// pages so it uses the signed-in session. It does four things: list the
// reservations, read one, change the name in one slot, and (for the daily
// booking) search and book a tee time. Names are changed with the portal's
// own player-name request; it has no code to move or cancel anything.
//
// Every function answers { ok: true, ... } or { ok: false, reason }, where
// reason is one the app knows: signed_out, blocked, unreadable, error.

;(function () {
  const COURSE_ID = 4790

  function fail(reason, detail) {
    return { ok: false, reason, detail: detail || '' }
  }

  // Reading again is harmless, and one bad answer shouldn't end a sync. Never
  // when refused (403, 429, 503), and a change is sent once: reading it back
  // says whether it took.
  const RETRY_AFTER_MS = [2000, 5000]

  async function read(path) {
    let answer = await call(path)
    for (const wait of RETRY_AFTER_MS) {
      if (answer.ok || !answer.again) return answer
      await new Promise(r => setTimeout(r, wait))
      answer = await call(path)
    }
    return answer
  }

  async function call(path, body) {
    const what = path.split('?')[0].split('/').pop()
    let res
    try {
      res = await fetch(path, {
        method: body ? 'POST' : 'GET',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    } catch (e) {
      return { ...fail('error', 'The portal could not be reached.'), again: true }
    }
    if (res.status === 401) return fail('signed_out')
    if (res.status === 403 || res.status === 429 || res.status === 503) return fail('blocked', 'HTTP ' + res.status)
    if (res.status >= 500) {
      return { ...fail('error', 'The Aviara portal had a problem of its own: HTTP ' + res.status + ' on ' + what + '. Try again shortly.'), again: true }
    }
    if (!res.ok) return fail('unreadable', 'HTTP ' + res.status + ' on ' + what)
    try {
      return { ok: true, data: await res.json() }
    } catch (e) {
      return fail('blocked', 'The portal did not answer with data.')
    }
  }

  // Signed out, the portal doesn't say so: it answers normally, sometimes even
  // with a name, and no reservations. The request its own pages make on loading
  // to see who is signed in does say, with no contact.
  async function signedOut() {
    const r = await read('/api/login/login')
    return r.ok && !!r.data && r.data.ContactID === 0
  }

  async function orders() {
    const r = await read('/api/account/ordershistory')
    if (!r.ok) return r
    const list = r.data && r.data.FutureOrders
    if (!Array.isArray(list)) return fail('unreadable', 'No list of reservations.')
    if (!list.length || !r.data.ReservationName) {
      return (await signedOut()) ? fail('signed_out') : fail('unreadable', 'The list of reservations is empty.')
    }
    return {
      ok: true,
      orders: list
        .filter(o => o.CourseID === COURSE_ID)
        .map(o => ({ confirmation: String(o.ConfirmationNumber), sponsor: o.AffiliateSponsorID })),
    }
  }

  async function info(confirmation) {
    const r = await read('/api/account/getreservationinfo?p=' + encodeURIComponent(confirmation))
    if (!r.ok) return r
    const problem = unreadableBecause(r.data)
    if (!problem) return { ok: true, items: r.data.ReservationItems }
    return (await signedOut())
      ? fail('signed_out')
      : fail('unreadable', 'Reservation ' + confirmation + ' could not be read: ' + problem + '.')
  }

  // Why a reservation's answer isn't one to plan from, in words, or '' if it is.
  // Saying which part is wrong is what tells a cancelled reservation from a
  // change in the portal.
  function unreadableBecause(data) {
    if (!data || data.Success !== true) return 'the portal said the lookup failed (it may have been cancelled or changed)'
    const items = data.ReservationItems
    if (!Array.isArray(items) || !items.length) return 'the portal listed no player slots'
    const badNumber = items.find(i => !Number.isInteger(i.SlotNumber))
    if (badNumber) return 'a slot had no slot number'
    const noName = items.find(i => typeof i.SlotName !== 'string')
    if (noName) return 'slot ' + noName.SlotNumber + ' came back with no name field'
    if (items.some(i => i.TeeTime !== items[0].TeeTime)) return 'its slots have different tee times'
    // A blank or missing slot 1 is read (the app reports it and plans nothing
    // for it); apply() refuses to write to such a reservation.
    return ''
  }

  async function reservation(confirmation) {
    const r = await info(confirmation)
    if (!r.ok) return r
    return {
      ok: true,
      reservation: {
        confirmation,
        tee_time: r.items[0].TeeTime,
        slots: r.items.map(i => ({ n: i.SlotNumber, name: i.SlotName })),
      },
    }
  }

  const same = (a, b) => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase()

  // "Last, First", or the portal's own "Lipper, Greg/Player 2" and ".../Guest".
  const NAME = /^[\p{L}\p{M}'’. -]+, [\p{L}\p{M}'’. -]+$/u
  function mayWrite(to, captain, slot) {
    return to.length <= 80 && (NAME.test(to) || to === captain + '/Player ' + slot || to === captain + '/Guest')
  }

  // `stop` means the whole sync should end, not just this change.
  async function apply(change, sponsor, teeTime) {
    if (!Number.isInteger(change.slot) || change.slot < 2 || change.slot > 4) return { ok: false, error: 'Not a player slot.' }
    const before = await info(change.confirmation)
    if (!before.ok) return { ok: false, stop: before.reason, error: 'Could not read the reservation first.' }
    if (before.items[0].TeeTime !== teeTime) return { ok: false, error: 'The reservation has moved.' }
    const captain = before.items.find(i => i.SlotNumber === 1)
    if (!captain || !captain.SlotName.trim()) return { ok: false, error: 'This reservation has no booker in slot 1; it is left alone.' }
    const slot = before.items.find(i => i.SlotNumber === change.slot)
    if (!slot || slot.SlotName !== change.from) return { ok: false, error: 'The slot changed in the meantime.' }
    if (!mayWrite(change.to, captain.SlotName.trim(), change.slot)) return { ok: false, error: 'Not a name this may enter.' }

    const sent = await call('/api/account/updatereservationinfo', {
      ConfirmID: Number(change.confirmation),
      SlotName: change.to,
      PlayerContactID: captain.PlayerContactID,
      SlotNumber: change.slot,
      SponsorID: sponsor,
    })
    const after = await info(change.confirmation)
    if (!after.ok) return { ok: false, stop: after.reason, error: 'Could not read it back to check.' }
    const now = after.items.find(i => i.SlotNumber === change.slot)
    const others = before.items.every(i => {
      if (i.SlotNumber === change.slot) return true
      const x = after.items.find(j => j.SlotNumber === i.SlotNumber)
      return x && x.SlotName === i.SlotName
    })
    if (!others || after.items.length !== before.items.length || after.items[0].TeeTime !== teeTime) {
      return { ok: false, stop: 'unreadable', error: 'Something else on the reservation changed too. Please look at it.' }
    }
    if (now && same(now.SlotName, change.to)) return { ok: true }
    return {
      ok: false,
      ...(sent.ok ? {} : { stop: sent.reason }),
      error: 'The tee sheet shows “' + (now ? now.SlotName : '') + '” instead.',
    }
  }

  // ---- Booking a tee time ahead ------------------------------------------------
  // The portal's own requests, in the order its pages make them when Greg books
  // by hand (recorded 2026-12-17): search, reservation, cart/add, then
  // holdreservation, checkteetimeconflicts and finish. A booking that would
  // cost anything, or isn't exactly the tee time chosen, is abandoned before
  // it's finished.

  async function post(path, body) {
    let answer = await call(path, body)
    for (const wait of RETRY_AFTER_MS) {
      if (answer.ok || !answer.again) return answer
      await new Promise(r => setTimeout(r, wait))
      answer = await call(path, body)
    }
    return answer
  }

  // What every booking needs: who is signed in, the club's group, and the
  // last date it takes bookings for.
  async function bookingSetup() {
    const login = await read('/api/login/login')
    if (!login.ok) return login
    if (!login.data || !login.data.ContactID) return fail('signed_out')
    const init = await read('/api/search/init')
    if (!init.ok) return init
    const d = init.data || {}
    const lastOpen = typeof d.SearchMaxDate === 'string' ? d.SearchMaxDate.slice(0, 10) : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lastOpen) || !d.GroupID || !d.MasterSponsorID) return fail('unreadable', 'The booking page’s settings could not be read.')
    return { ok: true, setup: { contactId: login.data.ContactID, groupId: String(d.GroupID), masterSponsor: String(d.MasterSponsorID), lastOpen } }
  }

  // The tee times open for a whole foursome that day ('YYYY-MM-DD').
  async function teeTimes(date) {
    const [y, m, d] = date.split('-')
    const r = await post('/api/search/search', { p01: [COURSE_ID], p02: m + '/' + d + '/' + y, p03: '5:00 AM', p04: '7:00 PM', p05: 0, p06: 4, p07: false })
    if (!r.ok) return r
    const list = r.data && r.data.r06
    if (!Array.isArray(list) || typeof r.data.r03 !== 'string') return fail('unreadable', 'The tee times for ' + date + ' could not be read.')
    return {
      ok: true,
      searchId: r.data.r01,
      session: r.data.r03,
      times: list
        .filter(t => t.r07 === COURSE_ID && typeof t.r15 === 'string' && t.r15.startsWith(date + 'T'))
        .map(t => ({ id: t.r01, time: t.r15.slice(11, 16), players: t.r14, sponsor: t.r06, r10: t.r10, r13: t.r13, r12: t.r12, r08: t.r08, r02: t.r02, r20: t.r20 })),
    }
  }

  // Books one tee time found by teeTimes(). { ok, confirmation } or { ok: false,
  // error, stop? }: `stop` when it's not known whether it was booked, so
  // nothing more should be tried until the reservations are read again.
  // `group`: a group day, where Greg holds other tee times that day on
  // purpose, so the portal's clash with them is expected.
  async function book(date, found, t, setup, group) {
    const session = found.session
    const sponsor = String(t.sponsor)
    const clear = () => call('/api/cart/removeall', { SessionID: session })
    // Refused (403, 429, 503) at any step: nothing more should be asked.
    const abandon = async (error, answer) => {
      if (answer && answer.reason === 'blocked') return { ok: false, stop: 'blocked', error }
      await clear()
      return { ok: false, error }
    }

    const cleared = await clear()
    if (!cleared.ok) return { ok: false, stop: cleared.reason, error: 'The portal’s cart could not be emptied.' }

    const fee = await call('/api/search/reservation', {
      p01: t.id,
      p02: [{ r01: t.sponsor, r02: t.r10, r03: t.r13, r04: t.r12, r05: t.r08, r06: t.r02, r07: t.r20 }],
      p03: session,
    })
    const feeItem = fee.ok && fee.data && Array.isArray(fee.data.r02) ? fee.data.r02[0] : null
    if (!feeItem) return abandon('The portal didn’t offer the member rate for ' + t.time + '.', fee)

    const added = await call('/api/cart/add', {
      r01: t.id, r02: feeItem, r03: 4, r04: false, r05: setup.contactId, r06: false, r07: session, r08: t.sponsor, r09: found.searchId,
    })
    if (!added.ok || !added.data || added.data.IsSuccessful !== true || added.data.TeeTimeConflict) {
      return abandon((added.data && added.data.StatusMessage) || t.time + ' could not be held (someone may have taken it).', added)
    }

    const cart = await read('/api/cart/getallitems')
    const items = cart.ok && cart.data && cart.data.CartItems
    const fees = cart.ok && cart.data && cart.data.FeeItems
    const want = date + 'T' + t.time + ':00'
    if (!Array.isArray(items) || items.length !== 1 || items[0].TeeTime !== want) return abandon('The portal’s cart didn’t hold just ' + t.time + '.', cart)
    if (!Array.isArray(fees) || fees.some(f => Number(f.TotalPrice) !== 0) || Number(items[0].Price) !== 0) return abandon('This booking would cost money, so it was left alone.')

    const held = await call('/api/cart/holdreservation', { ContactID: setup.contactId, MasterSponsorID: setup.masterSponsor, PriceWindowIDs: null, SessionID: session, SponsorID: sponsor })
    if (!held.ok || !held.data || held.data.StatusCode !== 0) return abandon('The portal wouldn’t hold ' + t.time + '.', held)

    const conflicts = await call('/api/cart/checkteetimeconflicts', { ContactID: String(setup.contactId), CourseID: String(COURSE_ID), SponsorID: sponsor, TeeTime: want })
    if (!conflicts.ok) return abandon('The portal couldn’t check for clashes.', conflicts)
    if (!group && conflicts.data && (conflicts.data.CaptainTeeTimeConflictsFound || conflicts.data.PartnerTeeTimeConflictsFound)) {
      return abandon('The portal says this clashes with another reservation of yours.')
    }

    const done = await call('/api/cart/finish', {
      ContactID: String(setup.contactId),
      ContinueOnPartnerTeeTimeConflict: true,
      CourseID: String(COURSE_ID),
      DeclineSensibleWeatherQuotation: false,
      Email1: null,
      Email2: null,
      Email3: null,
      GroupID: setup.groupId,
      MasterSponsorID: setup.masterSponsor,
      ReservationTypeID: String(t.r13),
      SensibleWeatherQuoteId: null,
      SessionID: session,
      SponsorID: sponsor,
    })
    if (done.ok && done.data && done.data.IsSuccessful === true && /^\d+$/.test(String(done.data.ConfirmationNumber || ''))) {
      return { ok: true, confirmation: String(done.data.ConfirmationNumber) }
    }
    // Whether it went through isn't known: the reservations will say.
    return { ok: false, stop: done.ok ? 'unreadable' : done.reason, error: 'The portal didn’t confirm the booking of ' + t.time + '. Check your reservations.' }
  }

  globalThis.linkupPortal = { orders, reservation, apply, bookingSetup, teeTimes, book }
})()
