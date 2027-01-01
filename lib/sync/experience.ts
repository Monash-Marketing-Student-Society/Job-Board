/**
 * Reads a job description for an explicit experience requirement of one
 * year or more -- the point at which a student realistically can't get the
 * role, whatever its title says ("Marketing Coordinator", 1+ years required).
 *
 * The threshold was 2 from 3 Oct 2026 and dropped to 1 on 5 Oct 2026, after a
 * run over the live queue showed "1+ years" / "1-3 years" roles were mostly
 * not winnable from university. What the 2-year threshold protected against
 * -- graduate-friendly ads that mention a year loosely -- is handled
 * directly instead: a requirement offered as an alternative to a degree or to
 * graduating ("graduates or emerging professionals with 1-4 years", "degree
 * or minimum 1 year"), stated as a preference ("1 year preferred", "nice to
 * have"), or met by internships ("1+ years, including internships") doesn't
 * count. "Ideally 1+ years" DOES count (admin rule, 23 Oct 2026): employers
 * who write it shortlist on it. Only an explicit requirement counts --
 * nothing is inferred from tone or seniority words here (target.ts does
 * titles).
 *
 * The number has to sit right next to "experience" (or "in a similar role"),
 * so the common false hits don't fire: "our 2-year graduate program", "a
 * 12-month contract", "two years of rotations", "up to 3 years' experience
 * welcome". Pure and synchronous, like the rest of the gates.
 */

import { decodeHtmlEntities } from '../utils'

/** The threshold: a stated requirement at or above this many years rejects. */
export const MIN_REJECT_YEARS = 1

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
}
const NUM = `(\\d{1,2}|${Object.keys(NUMBER_WORDS).join('|')})`
// "2-3", "2 – 3", "2 to 3": the lower bound is what the employer insists on.
const RANGE = `${NUM}\\s*\\+?(?:\\s*(?:-|–|—|to)\\s*${NUM})?\\s*\\+?`
const UNIT = `(years?|yrs?|months?)`
// Up to five words between the unit and "experience" -- "years of agency
// experience", "years' relevant industry experience" -- but never across a
// sentence or list item, which the character class can't step over. A filler
// word that names the program itself ("2 year graduate program that builds
// experience") means the number is the program's length, not a requirement.
// "Combined" or "collective" between the two ("25+ years combined
// experience between our two Founders", Oct 2026) means a total across
// people, never what a candidate must bring.
const FILLER = `(?:(?!program|rotation|contract|course|degree|stud|internship|placement|combined|collective)[\\w'’&/,-]+\\s+){0,5}?`
const AFTER_NUMBER = new RegExp(
  `(up\\s+to\\s+|under\\s+|less\\s+than\\s+)?\\b${RANGE}\\s*${UNIT}\\b['’]?\\s*(?:of\\s+)?${FILLER}(?:experience|in\\s+a\\s+(?:similar|related|relevant|comparable)\\s+(?:role|position))\\b`,
  'gi'
)
// "Experience: minimum 3 years", "experience of at least two years".
const BEFORE_NUMBER = new RegExp(
  `\\bexperience\\b\\s*(?:of|:|-|–)?\\s*(?:at\\s+least|a\\s+minimum\\s+of|minimum(?:\\s+of)?|min\\.?|over|more\\s+than)\\s+${RANGE}\\s*${UNIT}\\b`,
  'gi'
)

// The same requirement written without the word "experience" (Jan 2027,
// from the MMSS filter review): "at least three years in graphic design",
// "Ideally 1+ years in brand marketing", "minimum 18 months as a designer".
// A requirement word has to come first, and the field can't open with
// "the"/"this"/"our"/"a", so "a minimum of 12 months in the role" (a
// commitment) and "2 years in our program" don't read as experience.
const LEAD = `(?:at\\s+least|a\\s+minimum\\s+of|minimum(?:\\s+of)?|min\\.?|over|more\\s+than|ideally|must\\s+have|you(?:'ll|’ll|\\s+will)?\\s+(?:have|bring)|requires?|need)`
const FIELD = `(?:(?:in|within)\\s+(?!(?:the|this|our|a|an|your|their|us)\\b)|as\\s+(?!(?:the|this|our|your|their|us)\\b)(?:an?\\s+)?)[\\w&/-]+`
const LED_FIELD_YEARS = new RegExp(`\\b${LEAD}\\s+()${RANGE}\\s*${UNIT}\\b['’]?\\s+(?:of\\s+)?(?:working\\s+)?${FIELD}`, 'gi')
// "Two years working in PR", with no requirement word: "working" makes it
// the candidate's history rather than a program's length.
const WORKING_YEARS = new RegExp(`(up\\s+to\\s+|under\\s+|less\\s+than\\s+)?\\b${RANGE}\\s*${UNIT}\\b['’]?\\s+(?:of\\s+)?working\\s+(?:in|as|within)\\s+[\\w&/-]+`, 'gi')
// "Two years in content marketing required", "3 years in advertising is essential".
const REQUIRED_FIELD_YEARS = new RegExp(
  `(up\\s+to\\s+|under\\s+|less\\s+than\\s+)?\\b${RANGE}\\s*${UNIT}\\b['’]?\\s+${FIELD}\\s+${FILLER}(?:is\\s+|are\\s+)?(?:required|essential|mandatory|a\\s+must)\\b`,
  'gi'
)

/** Plain text from a sanitised HTML description, with entities decoded. */
export function descriptionText(html: string | null | undefined): string {
  if (!html) return ''
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

// Words directly before the number that make it something other than a
// requirement on the candidate. Only those words, so "Join our team: you
// bring 3+ years' experience" still counts.
const NOT_A_REQUIREMENT = [
  // The employer describing itself: "we have 10 years of experience", "our
  // agency has over 10 years' experience", "Managing Directors have a
  // collective 50 years of experience" (Accenture, 3 Oct 2026).
  /\b(?:we|we've|our\s+\w+|the\s+(?:company|business|agency|group))\s+(?:have|has|bring|brings|boasts?)(?:\s+(?:over|more\s+than|almost|nearly))?\s*$/i,
  /\b(?:collective|combined)\s*$/i,
  // A named person or the team describing themselves: "StudioBetter's
  // founder, who has over nine years of experience" (Oct 2026). A bare
  // "someone who has 2+ years" stays a requirement -- the subject has to
  // be the employer's own people.
  /\b(?:founders?|co-founders?|ceo|owners?|directors?|principals?|leadership|our\s+team|the\s+team)\b[^.;!?]{0,40}?\b(?:has|have|brings?|boasts?)(?:\s+(?:over|more\s+than|almost|nearly))?\s*$/i,
  // One route in among others: "tertiary qualifications, or 3–5 years'
  // experience" (Deloitte, 3 Oct 2026) -- a graduate qualifies by the degree.
  /\bor\s*$/i,
  // A preference, not a requirement: "Nice to have: 2+ years in agency",
  // "Preferably 1 year" (23 Oct 2026: a student can still be shortlisted, so
  // the job stays). Not "Ideally": admins read "Ideally 1+ years" as a no.
  /\b(?:preferably|desirable|desired|nice[- ]to[- ]haves?|bonus(?:\s+points)?|not\s+essential|optional)\b[^.;!?]{0,30}$/i,
]

/**
 * Further back than NOT_A_REQUIREMENT looks: a graduate or a degree offered as
 * the other route in, a few words before the number. "Recent graduates and
 * those with 1-3 years", "a graduate or emerging professional with 1-4 years",
 * "Bachelor's degree in Marketing or related field or minimum 1 year".
 *
 * Errs towards keeping: bullet points flatten into one line, so "Degree in
 * Marketing or Communications" followed by a "2+ years" bullet also matches
 * and the job goes to human review instead of being removed. The safe miss.
 */
const GRADUATE_ALTERNATIVE =
  /\b(?:graduates?|degree|qualifications?|diploma)\b[^.;!?]{0,80}?\b(?:or|and\s+(?:those|people|candidates|anyone))\s+(?:[\w’'-]+\s+){0,4}$/i

/** Straight after the phrase: "1 year experience preferred", "is an advantage". */
const PREFERENCE_AFTER =
  /^[^.;!?]{0,40}?\b(?:preferred|desirable|an advantage|a plus|advantageous|nice[- ]to[- ]have|beneficial|not essential|not required|optional|a bonus|highly regarded|well regarded)\b/i

/**
 * Section headings that make everything under them a preference: "Nice to
 * have", "Preferred qualifications:", "Desirable", "Bonus points". Not
 * "Ideally you'll bring" (admin rule, 23 Oct 2026: still a no) nor "The ideal
 * candidate", which head the requirements.
 */
const PREFERENCE_HEADING =
  /\b(?:nice[- ]to[- ]haves?|preferred|desirable|bonus(?:\s+points)?|advantageous|not\s+essential|would\s+be\s+(?:great|nice|a\s+bonus)|great\s+if|optional)\b/i

/**
 * Experience a student can have: "1+ years' experience, including
 * internships", "(internships count)", "inclusive of placements" (admin rule,
 * 23 Oct 2026). Read in the same sentence, just after the years.
 */
const INTERNSHIPS_COUNT =
  /^[^.;!?]{0,60}?(?:\b(?:includ(?:ing|es)|incl\.?|inclusive\s+of|counting|through|via|such\s+as|e\.g\.?)\s+(?:\w+\s+){0,3}?(?:internships?|placements?|vacation(?:er)?\s+programs?|work\s+experience)\b|\b(?:internships?|placements?)\b[^.;!?]{0,20}\b(?:count|included|welcome|accepted|considered)\b)/i

// Where one block of a description ends: list items, paragraphs, headings, line breaks.
const BLOCK_BREAK = /<\s*(?:\/(?:p|div|li|h[1-6]|tr|ul|ol|section)|br\s*\/?|h[1-6]\b[^>]*)\s*>/gi

/**
 * A short line on its own reads as a heading: one ending in a colon, one in
 * capitals, or a short title-case line with no full stop ("Nice To Have",
 * "Experience And Education").
 */
function isHeading(text: string): boolean {
  if (text.length === 0 || text.length > 70) return false
  if (text.endsWith(':')) return true
  if (/[A-Z]/.test(text) && text === text.toUpperCase()) return true
  if (text.length > 40 || /[.!?]$/.test(text)) return false
  // "Experience And Education", "About You": short, title case, no full stop.
  return text.split(/\s+/).every((word) => /^[A-Z&(]/.test(word) || /^(?:and|or|of|the|to|you|you'll|a|an|in|for|with)$/i.test(word))
}

/** A heading that opens a preference section: it starts with the preference word. */
function isPreferenceHeading(text: string): boolean {
  return new RegExp(`^\\W*${PREFERENCE_HEADING.source}`, 'i').test(text)
}

/**
 * The description with every preference section taken out. A section runs
 * from its heading to the next heading; a line that opens with a preference
 * label ("Nice to have: 2+ years in agency") is dropped on its own.
 */
function requirementText(html: string): string {
  const kept: string[] = []
  let inPreference = false
  for (const block of html.split(BLOCK_BREAK)) {
    const text = descriptionText(block)
    if (!text) continue
    if (isHeading(text)) {
      inPreference = isPreferenceHeading(text)
      if (!inPreference) kept.push(text)
      continue
    }
    if (inPreference) continue
    const label = text.match(/^([^:]{1,40}):/)
    if (label && isPreferenceHeading(label[1])) continue
    kept.push(text)
  }
  // A hard stop between blocks (Jan 2027): a "preferred" in the next bullet,
  // or a degree named in a different bullet, no longer cancels a
  // requirement stated in this one. Every look-around below stops at ";".
  return kept.join(' ; ')
}

function toNumber(token: string): number {
  return NUMBER_WORDS[token.toLowerCase()] ?? Number(token)
}

function toYears(amount: number, unit: string): number {
  return unit.toLowerCase().startsWith('m') ? amount / 12 : amount
}

export interface ExperienceRequirement {
  /** The smallest requirement the posting states, in years. */
  years: number
  /** The phrase that said so, for the admin to see why a job was removed. */
  evidence: string
}

/**
 * The first stated requirement of MIN_REJECT_YEARS or more, or null. A
 * posting that says "0-2 years" or "up to 3 years" states no minimum worth
 * rejecting on, so those are skipped rather than ending the search -- a
 * later sentence may still say "minimum 3 years".
 */
export function requiredExperience(description: string | null | undefined): ExperienceRequirement | null {
  const text = description ? requirementText(description) : ''
  if (!text) return null

  const requirement = (phrase: string, index: number, low: string, unit: string): ExperienceRequirement | null => {
    const years = toYears(toNumber(low), unit)
    if (years < MIN_REJECT_YEARS) return null
    const before = text.slice(Math.max(0, index - 60), index)
    if (NOT_A_REQUIREMENT.some((pattern) => pattern.test(before))) return null
    if (GRADUATE_ALTERNATIVE.test(text.slice(Math.max(0, index - 120), index))) return null
    if (PREFERENCE_AFTER.test(text.slice(index + phrase.length))) return null
    if (INTERNSHIPS_COUNT.test(text.slice(index + phrase.length))) return null
    return { years, evidence: phrase.trim() }
  }

  for (const match of text.matchAll(AFTER_NUMBER)) {
    const [phrase, ceiling, low, , unit] = match
    if (ceiling) continue
    const found = requirement(phrase, match.index, low, unit)
    if (found) return found
  }
  for (const match of text.matchAll(BEFORE_NUMBER)) {
    const [phrase, low, , unit] = match
    const found = requirement(phrase, match.index, low, unit)
    if (found) return found
  }
  for (const pattern of [LED_FIELD_YEARS, WORKING_YEARS, REQUIRED_FIELD_YEARS]) {
    for (const match of text.matchAll(pattern)) {
      const [phrase, ceiling, low, , unit] = match
      if (ceiling) continue
      const found = requirement(phrase, match.index, low, unit)
      if (found) return found
    }
  }
  return null
}
