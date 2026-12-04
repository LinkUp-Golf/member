// Saving a member's Curated Introductions answers, and the AI's reading of
// them. Server-only, service role throughout: member_match_readings and
// match_categories have RLS on and no policies (20261203000001).
//
// saveAnswers is cheap and always succeeds or reports why; readMember asks
// Claude only when the answers differ from the ones last read, and never
// throws — a failed reading is recorded on the row and retried on the next
// save, so a member is never refused because the AI was unreachable.

import type { createAdminClient } from '@/lib/supabase-server'
import { logger } from '@/lib/logger'
import { READING_MODEL, askForReading, readingEnabled } from './ask'
import {
  answersHash,
  canonicalId,
  categoryKey,
  hasAnyAnswer,
  newCategoryLabels,
  toStoredReading,
  validateAnswers,
  type Answers,
  type Category,
  type CategoryKind,
  type MatchReading,
} from './rules'

type AdminClient = ReturnType<typeof createAdminClient>

const log = logger.child({ action: 'match-reading' })

// ---- Categories ----------------------------------------------

export async function loadCategories(admin: AdminClient): Promise<Category[]> {
  const { data, error } = await admin
    .from('match_categories')
    .select('id, kind, label, key, merged_into, legacy_value')
  if (error) throw new Error(`match_categories: ${error.message}`)
  return (data ?? []) as Category[]
}

/**
 * Adds labels a member's words named that weren't on the list. Two readings
 * naming the same new label at once both land on the one row: the unique
 * (kind, key) makes the second insert a no-op.
 */
export async function addCategories(admin: AdminClient, kind: CategoryKind, labels: readonly string[]): Promise<void> {
  if (!labels.length) return
  const rows = labels.map(label => ({ kind, label, key: categoryKey(label), source: 'member' }))
  const { error } = await admin
    .from('match_categories')
    .upsert(rows, { onConflict: 'kind,key', ignoreDuplicates: true })
  if (error) log.warn('Could not add new categories', { errorMessage: error.message, metadata: { kind, labels } })
}

/**
 * Folds one category into another. Readings keep the old id; every reader
 * follows merged_into (canonicalId), so nothing has to be rewritten.
 */
export async function mergeCategory(admin: AdminClient, fromId: string, intoId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (fromId === intoId) return { ok: false, reason: 'A category cannot be merged into itself.' }
  const categories = await loadCategories(admin)
  const byId = new Map(categories.map(c => [c.id, c]))
  const from = byId.get(fromId)
  const into = byId.get(intoId)
  if (!from || !into) return { ok: false, reason: 'Category not found.' }
  if (from.kind !== into.kind) return { ok: false, reason: 'An industry can only be merged into an industry, and a role into a role.' }
  // Merging into something that already leads back here would make a loop.
  if (canonicalId(intoId, byId) === fromId) return { ok: false, reason: 'That would merge the category into itself.' }
  const { error } = await admin.from('match_categories').update({ merged_into: intoId }).eq('id', fromId)
  return error ? { ok: false, reason: error.message } : { ok: true }
}

/** Undoes a merge: the category stands on its own again. */
export async function unmergeCategory(admin: AdminClient, id: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { error } = await admin.from('match_categories').update({ merged_into: null }).eq('id', id)
  return error ? { ok: false, reason: error.message } : { ok: true }
}

// ---- Answers and reading -------------------------------------

export interface ReadingRow {
  member_id: string
  answers: Answers
  answers_hash: string | null
  reading: MatchReading | null
  read_hash: string | null
  status: 'pending' | 'read' | 'failed'
  error: string | null
  model: string | null
  read_at: string | null
  updated_at: string
}

export async function loadReading(admin: AdminClient, memberId: string): Promise<ReadingRow | null> {
  const { data, error } = await admin
    .from('member_match_readings')
    .select('*')
    .eq('member_id', memberId)
    .maybeSingle()
  if (error) throw new Error(`member_match_readings: ${error.message}`)
  if (!data) return null
  return { ...(data as ReadingRow), answers: validateAnswers((data as ReadingRow).answers).answers }
}

/**
 * Saves the five answers. Status goes back to "pending" only if they changed,
 * so saving the same words twice doesn't ask Claude twice.
 */
export async function saveAnswers(
  admin: AdminClient,
  memberId: string,
  input: unknown,
): Promise<{ ok: true; changed: boolean } | { ok: false; errors: string[] }> {
  const { valid, errors, answers } = validateAnswers(input)
  if (!valid) return { ok: false, errors }
  const hash = answersHash(answers)
  const current = await loadReading(admin, memberId)
  const changed = current?.answers_hash !== hash
  const fields = {
    member_id: memberId,
    answers,
    answers_hash: hash,
    updated_at: new Date().toISOString(),
    ...(changed && current?.read_hash !== hash ? { status: 'pending' as const, error: null } : {}),
  }
  const { error } = await admin.from('member_match_readings').upsert(fields, { onConflict: 'member_id' })
  if (error) return { ok: false, errors: [error.message] }
  return { ok: true, changed }
}

export type ReadOutcome =
  | { status: 'read'; reading: MatchReading }
  | { status: 'unchanged' }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; reason: string }

/**
 * Reads the member's saved answers with Claude, adds any new industries and
 * roles, and stores the reading. `force` re-reads even unchanged answers (an
 * admin's "read again").
 */
export async function readMember(admin: AdminClient, memberId: string, opts: { force?: boolean } = {}): Promise<ReadOutcome> {
  try {
    const row = await loadReading(admin, memberId)
    if (!row) return { status: 'skipped', reason: 'no answers saved' }
    if (!hasAnyAnswer(row.answers)) return { status: 'skipped', reason: 'all answers blank' }
    if (!opts.force && row.status === 'read' && row.read_hash === row.answers_hash) return { status: 'unchanged' }
    if (!readingEnabled()) return { status: 'skipped', reason: 'ANTHROPIC_API_KEY is not set' }

    const hash = row.answers_hash ?? answersHash(row.answers)
    const before = await loadCategories(admin)
    const result = await askForReading(row.answers, before)
    if (!result.ok) {
      await admin.from('member_match_readings')
        .update({ status: 'failed', error: result.reason, updated_at: new Date().toISOString() })
        .eq('member_id', memberId)
      log.warn('Reading failed', { metadata: { memberId, reason: result.reason } })
      return { status: 'failed', reason: result.reason }
    }

    const added = newCategoryLabels(result.reading, before)
    await addCategories(admin, 'industry', added.industry)
    await addCategories(admin, 'role', added.role)
    const after = added.industry.length || added.role.length ? await loadCategories(admin) : before
    const reading = toStoredReading(result.reading, after)

    // Only store it if the answers are still the ones that were read: a save
    // that landed meanwhile has set them back to pending, and wins.
    const { error } = await admin.from('member_match_readings')
      .update({
        reading,
        read_hash: hash,
        status: 'read',
        error: null,
        model: READING_MODEL,
        read_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('member_id', memberId)
      .eq('answers_hash', hash)
    if (error) throw new Error(error.message)

    log.info('Read answers', { metadata: { memberId, tokens: result.tokens, newCategories: added } })
    return { status: 'read', reading }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    log.error('Reading crashed', { errorMessage: reason, metadata: { memberId } })
    return { status: 'failed', reason }
  }
}
