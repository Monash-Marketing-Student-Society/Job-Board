import { describe, it, expect } from 'vitest'
import { byLongestWaiting, closingIsEstimated, waiting } from './review-age'

const now = new Date('2027-01-04T12:00:00Z')
const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString()

describe('waiting', () => {
  it.each([
    [0, 'fresh', '0h'],
    [23, 'fresh', '23h'],
    [24, 'backup', '1d'],
    [30, 'backup', '1d 6h'],
    [48, 'unresolved', '2d'],
    [80, 'unresolved', '3d'],
  ] as const)('%ih → %s (%s)', (h, level, label) => {
    expect(waiting(ago(h), now)).toEqual({ hours: h, level, label })
  })

  it('never goes negative for a clock slightly ahead', () => {
    expect(waiting(ago(-1), now).hours).toBe(0)
  })
})

describe('byLongestWaiting', () => {
  it('puts the oldest first without mutating the input', () => {
    const rows = [{ id: 'b', created_at: ago(2) }, { id: 'a', created_at: ago(50) }, { id: 'c', created_at: ago(1) }]
    expect(byLongestWaiting(rows).map((r) => r.id)).toEqual(['a', 'b', 'c'])
    expect(rows.map((r) => r.id)).toEqual(['b', 'a', 'c'])
  })
})

describe('closingIsEstimated', () => {
  it('reads the inferred_closing_date hold', () => {
    expect(closingIsEstimated(['tier_b_or_c', 'inferred_closing_date'])).toBe(true)
    expect(closingIsEstimated(['tier_b_or_c'])).toBe(false)
  })
})
