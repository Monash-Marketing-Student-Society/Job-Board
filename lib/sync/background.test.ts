import { describe, it, expect } from 'vitest'
import { preferredBackground } from './background'
import { assessTarget } from './target'
import { inferJobFunctions } from './normalise'

// MMSS filter review, Jan 2027 (docs/mmss/ROADMAP.md B1b, cases M10-M13, M23-M28).
describe('preferredBackground — a sought sector or setting removes', () => {
  const removed = [
    'Agency background preferred.', // M10
    'Luxury industry experience highly regarded.', // M11
    'Previous work in retail banking is desirable.', // M12
    '<b>Preferred qualifications</b><ul><li>Previous work in the hospitality industry.</li></ul>', // M13
    '<p>Bonus points</p><ul><li>Agency experience.</li></ul>',
    'Previous experience in retail, homewares, or lifestyle brands is advantageous.',
    'Tertiary sector experience is desirable.',
    'Agency experience required.',
  ]
  it.each(removed)('%s', (text) => {
    expect(preferredBackground(text)?.verdict).toBe('reject')
  })
})

describe('preferredBackground — keeps everything else', () => {
  const kept = [
    'An interest in the fashion industry preferred.', // M23
    'Experience with Canva preferred.', // M24
    'No agency background required.', // M25
    'Our agency has spent 20 years in retail.', // M26
    'A background in marketing through your degree is enough.', // M27
    'You will gain agency experience.',
    // Real ads, Dec 2026
    "0-2 years' experience in a copywriting role (agency experience is advantageous but not essential).",
    'Genuine interest in financial services; no prior industry experience required.',
    'Previous experience in events, hospitality, retail, sales or team environments is beneficial, but not essential.',
    '<p>Preferred Qualifications</p><p>0-24 months prior experience in Consulting or Finance.</p>',
    'Some newsroom experience will be well regarded.', // newsroom roles are kept (27 Oct 2026)
  ]
  it.each(kept)('%s', (text) => {
    expect(preferredBackground(text)).toBeNull()
  })

  it('a discipline background goes to review, not out (M28)', () => {
    expect(preferredBackground('Marketing background preferred.')).toEqual({ verdict: 'unsure', evidence: 'Marketing background' })
  })
})

describe('assessTarget — background_preferred', () => {
  const base = {
    title: 'Marketing Intern',
    jobType: 'internship' as const,
    location: 'Melbourne, VIC',
    company: 'Example Studio',
    employerSize: 1500,
    listEmployer: false,
    now: new Date('2027-01-04T00:00:00Z'),
  }
  const lead = 'You will create campaign content and test brand messages. '
  const job = (description: string) => ({ ...base, description, tags: inferJobFunctions(base.title, description) })

  it('removes with the phrase as evidence', () => {
    expect(assessTarget(job(`${lead}Agency background preferred.`))).toEqual({
      verdict: 'reject',
      rule: 'background_preferred',
      evidence: 'Agency background',
    })
  })

  it('sends a discipline background to review', () => {
    expect(assessTarget(job(`${lead}Marketing background preferred.`)).verdict).toBe('unsure')
  })
})
