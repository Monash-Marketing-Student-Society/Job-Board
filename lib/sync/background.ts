/**
 * A preference for prior work in a sector or work setting: "Agency
 * background preferred", "Luxury industry experience highly regarded",
 * "Previous work in retail banking is desirable".
 *
 * Owner decision, 1 Jan 2027 (MMSS filter review, docs/mmss/ROADMAP.md
 * B1b): when an employer says a certain background is preferred, they are
 * looking for people who already have that experience, so a student isn't
 * realistically in the running. This supersedes the 23 Oct 2026 preference
 * exception for this category only -- "1+ years preferred" (a number with no
 * setting) still follows experience.ts, and a preferred tool, skill or
 * interest ("Experience with Canva preferred", "an interest in fashion")
 * never counts.
 *
 * A "<discipline> background" ("Marketing background preferred") could mean
 * a degree or a job, so it goes to review rather than being removed.
 */

import { descriptionText } from './experience'

// Sectors and work settings a student can't have worked in yet.
const SETTING =
  '(?:agency|agencies|in-house|client[- ]side|consultancy|consulting|start-?ups?|luxury|premium|retail|fmcg|cpg|hospitality|tourism|travel|banking|financial\\s+services|insurance|fashion|beauty|cosmetics|publishing|broadcast(?:ing)?|entertainment|music|sports?|automotive|property|real\\s+estate|healthcare|pharma(?:ceutical)?s?|medical|government|public\\s+sector|not[- ]for[- ]profit|nfp|charity|b2b|saas|e-?commerce|telco|telecommunications|energy|wine|beverage|alcohol|gaming|events)'
// Disciplines: a "background" in one may be study, so it's a question, not a no.
const DISCIPLINE = '(?:marketing|communications|comms|design|creative|business|journalism|pr|public\\s+relations|digital|advertising|media|content)'

const PREFERENCE =
  /\b(?:preferred|preferably|desirable|desired|highly\s+regarded|well\s+regarded|advantageous|an\s+advantage|a\s+plus|beneficial|a\s+bonus|bonus\s+points|ideal(?:ly)?|would\s+be\s+(?:great|nice|a\s+bonus)|nice[- ]to[- ]have|required|essential|must\s+have|mandatory)\b/i
// Section headings that make everything under them a preference.
const PREFERENCE_HEADING =
  /^\W*(?:nice[- ]to[- ]haves?|preferred|desirable|bonus(?:\s+points)?|advantageous|ideally|would\s+be\s+(?:great|nice|a\s+bonus)|great\s+if)\b/i
// Newsroom experience is deliberately not a setting here: newsroom and
// broadcast roles are kept (owner, 27 Oct 2026) and student media counts
// (Nine's trainee journalist programs say "some newsroom experience will be
// well regarded" and admins approved them).

// A sentence that says the background is optional: "agency experience is
// advantageous but not essential", "no prior industry experience required".
const OPTIONAL = /\b(?:not\s+(?:essential|required|necessary|mandatory|a\s+must)|optional|no\s+(?:\w+\s+){0,2}(?:experience|background)\s+(?:is\s+)?(?:required|needed|necessary))\b/i
// "0-24 months prior experience in Consulting": a zero lower bound asks for nothing.
const ZERO_LOWER_BOUND = /\b0\s*(?:-|–|—|to)\s*\d+\s*(?:months?|years?|yrs?)\b[^.;!?]{0,20}$/i

// Words just before the phrase that mean it isn't asked of the candidate.
const NOT_ASKED = /\b(?:no|not|without|don['’]t\s+need|never|gain|gaining|build|develop|learn|our|we|we['’]ve)\b[^.;!?]{0,25}$/i

const PRIOR_WORK = new RegExp(
  `\\b(?:previous|prior|past)\\s+(?:paid\\s+|professional\\s+)?(?:work|employment|experience|roles?)\\s+(?:in|within|at|across)\\s+(?:the\\s+|an?\\s+)?([\\w&/ -]{2,40}?)(\\s+(?:industry|sector|environment|setting))?\\b(?=[^\\w]|$)`,
  'gi'
)
const SECTOR_EXPERIENCE = /\b([\w&-]+(?:\s+[\w&-]+)?)\s+(?:industry|sector)\s+(?:experience|background)\b/gi
const SETTING_BACKGROUND = new RegExp(`\\b(${SETTING}|${DISCIPLINE})(?:[ -]side)?\\s+background\\b`, 'gi')
const SETTING_EXPERIENCE = new RegExp(`\\b(agency|in-house|client[- ]side|consultancy|start-?up)(?:[ -]side)?\\s+experience\\b`, 'gi')

const isSetting = (text: string) => new RegExp(`\\b${SETTING}\\b`, 'i').test(text)
const isDiscipline = (text: string) => new RegExp(`^${DISCIPLINE}$`, 'i').test(text.trim())

// Same block boundaries experience.ts splits on.
const BLOCK_BREAK = /<\s*(?:\/(?:p|div|li|h[1-6]|tr|ul|ol|section)|br\s*\/?|h[1-6]\b[^>]*|b|strong)\s*>/gi

export interface BackgroundSignal {
  verdict: 'reject' | 'unsure'
  evidence: string
}

function isHeadingLine(text: string): boolean {
  return text.length <= 70 && (text.endsWith(':') || !/[.!?]$/.test(text)) && text.split(/\s+/).length <= 6
}

/** The first sought background in the description, or null. */
export function preferredBackground(description: string | null | undefined): BackgroundSignal | null {
  if (!description) return null
  let inPreference = false
  let unsure: BackgroundSignal | null = null

  for (const block of description.split(BLOCK_BREAK)) {
    const text = descriptionText(block)
    if (!text) continue
    if (isHeadingLine(text) && !PREFERENCE.test(text.replace(PREFERENCE_HEADING, ''))) {
      // A heading switches the section on or off; a short bullet isn't a heading.
      if (PREFERENCE_HEADING.test(text)) {
        inPreference = true
        continue
      }
      if (text.endsWith(':')) inPreference = false
    }
    for (const sentence of text.split(/(?<=[.;!?])\s+/)) {
      const asked = inPreference || PREFERENCE.test(sentence)
      if (!asked || OPTIONAL.test(sentence)) continue
      const hit = (pattern: RegExp, judge: (m: RegExpMatchArray) => 'reject' | 'unsure' | null) => {
        for (const m of sentence.matchAll(pattern)) {
          const before = sentence.slice(0, m.index)
          if (NOT_ASKED.test(before) || /^\s*(?:no|not|without)\b/i.test(m[0]) || ZERO_LOWER_BOUND.test(before)) continue
          const verdict = judge(m)
          if (verdict) return { verdict, evidence: m[0].trim() }
        }
        return null
      }
      const found =
        hit(PRIOR_WORK, (m) => (m[2] || isSetting(m[1]) ? 'reject' : null)) ??
        hit(SECTOR_EXPERIENCE, () => 'reject') ??
        hit(SETTING_EXPERIENCE, () => 'reject') ??
        hit(SETTING_BACKGROUND, (m) => (isDiscipline(m[1]) ? 'unsure' : 'reject'))
      if (found?.verdict === 'reject') return found
      if (found && !unsure) unsure = found
    }
  }
  return unsure
}
