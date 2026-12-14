export const dynamic = 'force-dynamic'

// GET /api/email/calendar?t=<token>
//
// The "Apple" link under a round email's button: answers with the round as an
// .ics file, which an iPhone or Mac opens straight into Calendar (and Outlook
// on a desktop does the same). Public, because it's tapped from an inbox; the
// token carries the event and a signature over it (src/lib/email/calendar.ts),
// so nothing here reads the database and only events we wrote can be served.

import { NextResponse, type NextRequest } from 'next/server'
import { calendarSigningKey, icsFile, verifyCalendarToken } from '@/lib/email/calendar'

export async function GET(req: NextRequest) {
  const entry = verifyCalendarToken(req.nextUrl.searchParams.get('t'), calendarSigningKey())
  if (!entry) {
    return new NextResponse('This calendar link is not valid.', {
      status: 400,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
  return new NextResponse(icsFile(entry), {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="linkup-golf-round.ics"',
      'Cache-Control': 'private, max-age=3600',
    },
  })
}
