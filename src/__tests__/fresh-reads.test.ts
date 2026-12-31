import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

// Next 14.2.3 keeps every Supabase read for a year in a route that hasn't
// called cookies(), force-dynamic or not. A job then acts on its first answer
// forever (found 2026-12-31). See CLAUDE.md, gotcha 7.

function routes(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? routes(join(dir, e.name)) : e.name === 'route.ts' ? [join(dir, e.name).replaceAll('\\', '/')] : [],
  )
}

/** These read nothing from a database. */
const READS_NOTHING = ['src/app/api/version/route.ts', 'src/app/api/email/calendar/route.ts']
const SESSION = /\b(cookies|with[A-Za-z]*Auth)\(/
/** Without comments, which may only mention them. */
const code = (path: string) => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '')

const withoutSession = routes('src/app').filter(path => {
  if (READS_NOTHING.includes(path) || path.includes('.well-known')) return false
  // Looks the person up before it reads the session.
  return path === 'src/app/api/auth/magic-link/route.ts' || !SESSION.test(code(path))
})

describe('a route that runs without a session', () => {
  it('finds them', () => expect(withoutSession.length).toBeGreaterThan(20))
  it.each(withoutSession)('%s reads the database fresh every time', path => {
    expect(readFileSync(path, 'utf8')).toContain("export const fetchCache = 'force-no-store'")
  })
})
