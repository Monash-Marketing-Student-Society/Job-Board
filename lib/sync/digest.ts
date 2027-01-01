/**
 * The run digest: one email per sync run to partnerships@, listing every job
 * the run held for review and any source that broke. It's how the PRD's third
 * requirement is met -- risky or incomplete jobs are held AND notified -- and
 * one mail a run (not one a job) keeps inside Resend's free daily allowance.
 *
 * Sent only when something needs a human: a held job, a source error, or a
 * tripped zero-result guard. A quiet night sends nothing, so an email from
 * this always means "go and look".
 *
 * New problems are kept apart from old ones. From 16 Nov 2026 eleven Workday
 * sources failed every night for weeks, and because night 38 read exactly like
 * night 1 (the same ~20 lines under the same subject) the outage went
 * unnoticed. Each problem now carries its streak from sync_runs: problems that
 * began tonight are listed first and named in the subject; ongoing ones say
 * how long they have lasted.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { PARTNERSHIPS_EMAIL } from '../utils'
import { syncDigestEmail, type SyncDigestData } from '../email-templates'
import { riskReasonLabel } from './risk'
import type { WorkerSummary } from './worker'

export interface HeldJob {
  title: string
  company: string
  location: string | null
  source: string
  reasons: string[]
}

export interface DigestMessage {
  subject: string
  html: string
  text: string
}

/**
 * 'review_only_mode' is on every job while a source is in its soak, so it
 * says nothing about this job in particular -- same reasoning as the queue.
 */
const UNINFORMATIVE = new Set(['review_only_mode'])

/** How long a source has been in trouble: consecutive recorded runs with an
 *  error or a tripped zero guard, counting tonight, and when the first was. */
export interface ProblemStreak {
  runs: number
  since: Date
}

export type Streaks = Map<string, ProblemStreak>

/** How far back a streak is read. A longer one reads "since at least" this. */
const STREAK_WINDOW_DAYS = 45

interface Problem {
  name: string
  issue: string
  /** 1 = began tonight (or no history was available). */
  runs: number
}

function problemList(summaries: WorkerSummary[], streaks: Streaks): Problem[] {
  const problems: Problem[] = []
  for (const s of summaries) {
    let issue: string
    if (s.error) issue = `Run failed: ${s.error}`
    else if (s.zeroGuardTripped)
      issue = `Returned ${s.counts.seen} posting${s.counts.seen === 1 ? '' : 's'}, far below usual. The parser may be broken; its jobs were not expired.`
    else continue
    const streak = streaks.get(s.slug)
    const runs = Math.max(1, streak?.runs ?? 1)
    const prefix = runs === 1 ? 'New tonight. ' : `Ongoing: ${runs} runs in a row since ${shortDate(streak!.since)}. `
    problems.push({ name: s.name, issue: prefix + issue, runs })
  }
  // New first, then shortest streak first: the fresher the breakage, the
  // likelier a quick fix.
  return problems.sort((a, b) => a.runs - b.runs)
}

/** "16 Nov" in Melbourne time. */
function shortDate(date: Date): string {
  return new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', day: 'numeric', month: 'short' }).format(date)
}

export function needsDigest(summaries: WorkerSummary[], held: HeldJob[]): boolean {
  return held.length > 0 || problemList(summaries, new Map()).length > 0
}

/**
 * Each source's current problem streak from recorded runs (the worker records
 * tonight's run before the digest is built, so tonight counts). A source whose
 * latest run was clean has no entry. Never throws: without history every
 * problem simply reads as new, and the digest still goes out.
 */
export async function loadProblemStreaks(db: SupabaseClient, now = new Date()): Promise<Streaks> {
  const streaks: Streaks = new Map()
  const from = new Date(now.getTime() - STREAK_WINDOW_DAYS * 86_400_000)
  const { data, error } = await db
    .from('sync_runs')
    .select('started_at, error, zero_guard_tripped, sources(slug)')
    .gte('started_at', from.toISOString())
    .order('started_at', { ascending: false })
    .limit(5000)
  if (error || !Array.isArray(data)) return streaks

  const settled = new Set<string>()
  for (const row of data as Array<{ started_at?: string; error?: string | null; zero_guard_tripped?: boolean; sources?: unknown }>) {
    const src = (Array.isArray(row.sources) ? row.sources[0] : row.sources) as { slug?: string } | null | undefined
    const slug = src?.slug
    if (!slug || !row.started_at || settled.has(slug)) continue
    if (!row.error && !row.zero_guard_tripped) {
      settled.add(slug) // streak ends at the latest clean run
      continue
    }
    const current = streaks.get(slug)
    streaks.set(slug, { runs: (current?.runs ?? 0) + 1, since: new Date(row.started_at) })
  }
  return streaks
}

/** "Wed, 30 Sept" in Melbourne time, whatever timezone the worker runs in. */
export function runLabel(date: Date): string {
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Melbourne',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(date)
}

export function buildDigest(
  summaries: WorkerSummary[],
  held: HeldJob[],
  appUrl: string,
  runDate: Date,
  streaks: Streaks = new Map()
): DigestMessage {
  const queueUrl = `${appUrl.replace(/\/$/, '')}/admin/submissions`
  const heldForEmail = held.map((h) => ({
    ...h,
    reasons: h.reasons.filter((r) => !UNINFORMATIVE.has(r)).map(riskReasonLabel),
  }))
  // A job whose only reason is the soak itself still needs a line saying so.
  for (const h of heldForEmail) if (h.reasons.length === 0) h.reasons.push(riskReasonLabel('review_only_mode'))

  const listed = problemList(summaries, streaks)
  const problems = listed.map(({ name, issue }) => ({ name, issue }))
  const fresh = listed.filter((p) => p.runs === 1).length
  const ongoing = listed.length - fresh
  const data: SyncDigestData = {
    queueUrl,
    runLabel: runLabel(runDate),
    held: heldForEmail,
    problems,
    sources: summaries.map((s) => ({ name: s.name, ...s.counts })),
  }

  const parts: string[] = []
  if (held.length > 0) parts.push(`${held.length} to review`)
  if (fresh > 0) parts.push(`${fresh} NEW source problem${fresh === 1 ? '' : 's'}`)
  if (ongoing > 0) parts.push(`${ongoing} source${ongoing === 1 ? '' : 's'} still broken`)
  const subject = `Job sync, ${data.runLabel}: ${parts.join(', ')}`

  const text = [
    `Nightly job sync, ${data.runLabel}. Nothing held is visible to students until approved.`,
    '',
    ...(held.length > 0
      ? ['HELD FOR REVIEW', ...heldForEmail.map((h) => `- ${[h.title, h.company, h.location, h.source].filter(Boolean).join(' · ')}\n  Held: ${h.reasons.join(', ')}`), '']
      : []),
    ...(problems.length > 0 ? ['SOURCES THAT NEED ATTENTION', ...problems.map((p) => `- ${p.name}: ${p.issue}`), ''] : []),
    `Review queue: ${queueUrl}`,
  ].join('\n')

  return { subject, html: syncDigestEmail(data), text }
}

/** Jobs this run staged, still pending -- the run's own held list, read back from the database. */
export async function loadHeldSince(db: SupabaseClient, since: Date): Promise<HeldJob[]> {
  const { data, error } = await db
    .from('staged_jobs')
    .select('normalised, risk_reasons, sources(name)')
    .eq('status', 'pending')
    .gte('created_at', since.toISOString())
    .order('created_at', { ascending: true })
  if (error) throw new Error(`loadHeldSince: ${error.message}`)

  return (data ?? []).map((row) => {
    const n = row.normalised as { title: string; company: string; location: string | null }
    const src = (Array.isArray(row.sources) ? row.sources[0] : row.sources) as { name: string } | null
    return { title: n.title, company: n.company, location: n.location, source: src?.name ?? 'Unknown source', reasons: row.risk_reasons ?? [] }
  })
}

export type DigestOutcome = 'sent' | 'skipped_nothing_to_report' | 'skipped_disabled' | { failed: string }

/**
 * Sends the digest for a finished run. `enabled` is SYNC_DIGEST=1, which the
 * production Trigger.dev environment sets and a developer's machine doesn't --
 * a local run must never mail the committee.
 */
export async function sendRunDigest(
  db: SupabaseClient,
  summaries: WorkerSummary[],
  startedAt: Date,
  opts: {
    enabled: boolean
    appUrl: string
    send: (msg: DigestMessage & { to: string; from: string }) => Promise<{ ok: true } | { ok: false; error: string }>
  }
): Promise<DigestOutcome> {
  if (!opts.enabled) return 'skipped_disabled'
  const held = await loadHeldSince(db, startedAt)
  if (!needsDigest(summaries, held)) return 'skipped_nothing_to_report'

  const streaks = await loadProblemStreaks(db, startedAt)
  const msg = buildDigest(summaries, held, opts.appUrl, startedAt, streaks)
  const result = await opts.send({ ...msg, to: PARTNERSHIPS_EMAIL, from: 'MMSS Job Board <noreply@monashmss.com>' })
  return result.ok ? 'sent' : { failed: result.error }
}
