/**
 * How long a job has waited in the review queue, and what that means for the
 * reviewer roster (MMSS filter review, Jan 2027, docs/mmss/ROADMAP.md B3).
 * Nearly half the queue closed before anyone reviewed it (Nov-Dec 2026), so
 * the queue shows age plainly: past 24 hours the backup reviewer should pick
 * it up, past 48 hours it's unresolved. Shown in the admin queue only -- no
 * email or notification goes anywhere.
 */

export const BACKUP_AFTER_HOURS = 24
export const UNRESOLVED_AFTER_HOURS = 48

export type WaitLevel = 'fresh' | 'backup' | 'unresolved'

export interface Waiting {
  hours: number
  level: WaitLevel
  /** "3h", "1d 4h", "5d" */
  label: string
}

export function waiting(createdAt: string, now: Date = new Date()): Waiting {
  const hours = Math.max(0, Math.floor((now.getTime() - new Date(createdAt).getTime()) / 3_600_000))
  const level: WaitLevel = hours >= UNRESOLVED_AFTER_HOURS ? 'unresolved' : hours >= BACKUP_AFTER_HOURS ? 'backup' : 'fresh'
  const days = Math.floor(hours / 24)
  const rest = hours % 24
  const label = days === 0 ? `${hours}h` : rest === 0 || days >= 3 ? `${days}d` : `${days}d ${rest}h`
  return { hours, level, label }
}

/** Oldest first: the job most likely to close before review comes to the top. */
export function byLongestWaiting<T extends { created_at: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at))
}

/** The closing date a LinkedIn record gives is estimated (posted + 30 days), not stated. */
export function closingIsEstimated(riskReasons: string[]): boolean {
  return riskReasons.includes('inferred_closing_date')
}
