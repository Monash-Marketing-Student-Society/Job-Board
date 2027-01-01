/**
 * Targeting: the three gates a posting must pass before it can publish.
 *
 * Any one gate alone is what would put a software graduate program, a senior
 * brand manager role, or a Perth internship in front of students -- all
 * three run, and the first hit against ANY of them rejects outright. Nothing
 * here calls a model: keyword rules decide first, and only what they can't
 * place returns 'unsure', which is the caller's cue to ask Gemini
 * (gemini-flash-lite-latest, matching the prefill route) before falling back
 * to review. That call lives in the worker, not here -- this module is pure
 * and synchronous on purpose, so it stays inside the vitest suite with no
 * network mocking needed.
 *
 * `tags` on TargetInput is the closed-vocabulary JOB_FUNCTIONS array a
 * normaliser will already have derived (lib/sync/normalise.ts, a later PR) --
 * this gate reads it, it doesn't compute it.
 */

import { statedSeniority, welcomesStudents } from './description-signals'
import { requiredExperience } from './experience'
import { nonMarketingDegree, technicalSkills } from './role-fit'
import { roleTypeRule, salesDuties, thinMarketing } from './role-type'
import { resolveCity } from './location'
import { matchesAny } from './text-match'
import { JOB_FUNCTIONS, type JobFunction } from '../tags'
import type { JobType } from '../types'

export interface TargetInput {
  title: string
  jobType: JobType | null
  location: string | null
  /** Closed-vocabulary tags a normaliser already derived for this posting. */
  tags: JobFunction[]
  /** Sanitised HTML description, read for experience and seniority statements. */
  description?: string | null
  /** The employer's name, for the employer-specific rules. */
  company?: string | null
  /** LinkedIn's industry string ("Mining", "Construction"); absent for career sites. */
  industries?: string | null
  /** Lower bound of the employer's LinkedIn size band; absent when unknown (career sites, failed lookups). */
  employerSize?: number | null
  /** On MMSS's employer list (lib/sync/list-employers.ts): keeps all its Sydney roles. */
  listEmployer?: boolean
  /** ISO closing date, if the posting states one. */
  closingAt?: string | null
  /** Injected for tests; defaults to the current time. */
  now?: Date
}

export type TargetVerdict = 'pass' | 'reject' | 'unsure'

/** Which check removed a posting -- stored so an admin can see why. */
export type TargetRule =
  | 'location'
  | 'excluded_field'
  | 'too_senior_title'
  | 'not_marketing'
  | 'experience_required'
  | 'too_senior_description'
  | 'employer_rule'
  | 'industry'
  | 'employer_size'
  | 'sydney_entry_only'
  | 'degree_mismatch'
  | 'technical_role'
  | 'admin_role'
  | 'tech_title'
  | 'sales_role'
  | 'blocked_poster'
  | 'public_sector'
  | 'gambling'
  | 'thin_marketing'
  | 'closing_soon'

/** Admin-facing wording for each rule, shown on /admin/filters. */
export const TARGET_RULE_LABELS: Record<TargetRule, string> = {
  location: 'Outside Melbourne/Sydney',
  excluded_field: 'Excluded field',
  too_senior_title: 'Too senior (title)',
  not_marketing: 'Not marketing',
  experience_required: 'Needs 1+ year',
  too_senior_description: 'Too senior (description)',
  employer_rule: 'Employer rule',
  industry: 'Industry',
  employer_size: 'Small employer (Sydney)',
  sydney_entry_only: 'Sydney: not a grad program or internship',
  degree_mismatch: 'Degree: not a marketing field',
  technical_role: 'Technical skills required',
  admin_role: 'Admin or support role',
  tech_title: 'Product or tech role',
  sales_role: 'Sales: no program or training',
  blocked_poster: 'Blocked poster',
  public_sector: 'Public sector or university',
  gambling: 'Gambling',
  thin_marketing: 'Description barely mentions marketing',
  closing_soon: 'Closes within 2 weeks',
}

/** A stored rule may predate a rename, so fall back to the raw value. */
export function targetRuleLabel(rule: string): string {
  return (TARGET_RULE_LABELS as Record<string, string>)[rule] ?? rule
}

export interface TargetResult {
  verdict: TargetVerdict
  /** Set on a reject: the first check that fired. */
  rule?: TargetRule
  /** The text that triggered it, where there is one worth showing. */
  evidence?: string
}
type GateVerdict = 'yes' | 'maybe' | 'no'

// Titles carrying any of these are dropped before either the level or
// function gate runs -- PRD: "engineering, IT, accounting-only, legal or
// trades markers". Deliberately narrow rather than broad: 'analyst' and
// 'data' are NOT here, because Analytics is itself a marketing-adjacent
// JOB_FUNCTION (marketing/insights analyst roles are exactly what this board
// wants), and a broad IT/finance net would exclude them by accident.
const EXCLUSION_KEYWORDS = [
  // Engineering / IT
  'engineer', 'engineering', 'software', 'developer', 'programmer',
  'it support', 'information technology', 'systems administrator',
  'network engineer', 'devops', 'cybersecurity', 'help desk',
  // Accounting-only (not broader finance/commercial -- PRD says "accounting-only")
  'accounting', 'accountant', 'bookkeeping', 'bookkeeper', 'auditor',
  // Legal
  'lawyer', 'solicitor', 'paralegal', 'legal counsel',
  // Trades
  'electrician', 'plumber', 'carpenter', 'mechanic', 'welder', 'fitter', 'boilermaker',
]

function excluded(title: string): boolean {
  return matchesAny(title, EXCLUSION_KEYWORDS)
}

// Seniority markers checked first, so "Senior Marketing Coordinator" rejects
// despite "coordinator" being a pass keyword -- a coincidental junior-sounding
// word in an otherwise senior title must not outrank the seniority signal.
const SENIORITY_REJECT_KEYWORDS = ['senior', 'manager', 'head of', 'lead', 'director']

// Any "manager" rejects, "Assistant Brand Manager" included: the committee
// found those roles expect a year or two in industry (3 Oct 2026), so they
// no longer go to review as unsure.

// PRD's level list is {internship, graduate, vacationer, cadet} or an
// entry-level title {junior, assistant, coordinator, associate, trainee}.
// 'graduate'/'grad' are included here too, not just checked via job_type:
// schema.org's employmentType vocabulary (what a JSON-LD adapter maps
// job_type from) has no "graduate" value at all, so a graduate program whose
// only structured signal is employmentType: FULL_TIME needs the title match
// as a safety net, or it would incorrectly fall through to 'maybe'.
const PASS_LEVEL_KEYWORDS = [
  'vacationer', 'cadet', 'junior', 'assistant', 'coordinator', 'associate',
  'trainee', 'graduate', 'grad',
]

// Mid-level titles (12 Oct 2026, from the trial's rejects: 56 of 127 carried
// one of these). They mean a year or two in industry unless the title is an
// entry route -- "Brand Specialist (e-Commerce) Intern" -- or the description
// explicitly welcomes students or graduates. The description decides.
const MID_LEVEL_TITLE_KEYWORDS = ['executive', 'specialist', 'owner', 'consultant', 'partner', 'strategist']
const ENTRY_TITLE_KEYWORDS = [
  'intern', 'internship', 'graduate', 'grad', 'junior', 'trainee', 'cadet', 'student', 'vacationer',
  'program', 'programme',
]

function midLevelTitle(job: TargetInput): boolean {
  if (job.jobType === 'internship' || job.jobType === 'graduate') return false
  if (!matchesAny(job.title, MID_LEVEL_TITLE_KEYWORDS)) return false
  if (matchesAny(job.title, ENTRY_TITLE_KEYWORDS)) return false
  return !welcomesStudents(job.description)
}

// Roles that carry a marketing-sounding tag but aren't marketing -- the
// trial's "Not relevant" rejects (61 of 127). Phrases rather than single
// words where a word is also a marketing role: "Media Buyer" and "Junior
// Graphic Designer" stay, so a title that also names a marketing function
// is left to the other checks.
const NOT_MARKETING_TITLE_PHRASES = [
  // HR
  'human resources', 'hr', 'people and culture', 'people & culture', 'p&c', 'people partner',
  'people solutions', 'talent acquisition', 'recruiter', 'recruitment coordinator',
  // Customer service and travel sales
  'customer service', 'customer care', 'customer support', 'call centre', 'contact centre',
  'travel agent', 'travel consultant', 'travel sales', 'travel advisor', 'concierge',
  // Fashion design, buying and merchandising
  'womenswear', 'menswear', 'kidswear', 'accessories', 'apparel', 'footwear', 'garment', 'textile',
  'buyer', 'buying', 'merchandiser', 'merchandise planner', 'allocation analyst',
  'category coordinator', 'category assistant', 'category executive', 'category analyst', 'trade coordinator',
  // Finance
  'finance', 'financial analyst', 'accounts payable', 'accounts receivable', 'payroll', 'credit controller',
  // Operations, safety, technical
  'maintenance', 'health and safety', 'health safety', 'whs', 'security advisor', 'security officer',
  'driver', 'warehouse', 'supply chain', 'logistics', 'technical analyst', 'sensory',
  'game development officer',
]
const MARKETING_TITLE_WORDS = ['marketing', 'media', 'brand', 'communications', 'content', 'social']

function notMarketingPhrase(title: string): string | null {
  if (matchesAny(title, MARKETING_TITLE_WORDS)) return null
  return NOT_MARKETING_TITLE_PHRASES.find((phrase) => matchesAny(title, [phrase])) ?? null
}

// Employer-specific rules the admins set during the trial.
//
// Professional-services firms list mostly experienced consultant roles; only
// their entry routes belong on the board -- coordinators included in what
// goes (decided 12 Oct 2026).
const PROGRAMS_ONLY_EMPLOYERS = [
  'kpmg', 'deloitte', 'accenture', 'capgemini', 'ey', 'ernst & young', 'pwc', 'pricewaterhousecoopers',
]
const PROGRAM_TITLE_KEYWORDS = [
  ...ENTRY_TITLE_KEYWORDS, 'vacation', 'summer', 'part-time', 'part time', 'casual',
]

function employerRule(job: TargetInput): string | null {
  const company = job.company ?? ''
  if (matchesAny(company, PROGRAMS_ONLY_EMPLOYERS)) {
    const entryType = job.jobType === 'internship' || job.jobType === 'graduate' || job.jobType === 'part-time' || job.jobType === 'casual'
    if (!entryType && !matchesAny(job.title, PROGRAM_TITLE_KEYWORDS)) return `${company}: programs only`
  }
  // Red Bull runs a Student Marketeer role per campus; only Monash's is ours.
  if (matchesAny(company, ['red bull']) && matchesAny(job.title, ['student marketeer']) && !matchesAny(job.title, ['monash'])) {
    return 'Red Bull: Monash only'
  }
  return null
}

// Blue-collar industries (12 Oct 2026): tight budgets and little creative
// work, so not where marketing students look. Read from LinkedIn's industry
// string, the only source that has one. A posting that also names a
// consumer-facing industry stays -- Stryker lists "Industrial Machinery
// Manufacturing" beside medical equipment -- and plain "Manufacturing" is
// not here at all: Ferrero, PepsiCo and Henkel sit under it.
//
// Small firms only (15 Oct 2026): a large national employer in these
// industries -- Reece, CNH -- has the budget and often an established
// graduate or internship program, so it stays. The block applies only when
// LinkedIn's size band says the employer is under LARGE_EMPLOYER_MIN; an
// unknown size goes to review rather than being removed.
export const LARGE_EMPLOYER_MIN = 1000
const BLUE_COLLAR_INDUSTRIES = [
  'mining', 'construction', 'building materials', 'machinery manufacturing',
  'climate technology product manufacturing', 'oil and gas', 'civil engineering',
  'specialty trade contractors', 'primary metal manufacturing', 'fabricated metal',
]
const CONSUMER_INDUSTRIES = [
  'medical', 'pharmaceutical', 'food', 'beverage', 'retail', 'consumer', 'software', 'it services',
  'marketing', 'advertising', 'media', 'appliances', 'personal care', 'entertainment',
]

/** True for a LinkedIn industry string the block covers; the adapter looks these employers' sizes up. */
export function isBlueCollarIndustry(industries: string | null | undefined): boolean {
  if (!industries) return false
  if (matchesAny(industries, CONSUMER_INDUSTRIES)) return false
  return matchesAny(industries, BLUE_COLLAR_INDUSTRIES)
}

function smallBlueCollarEmployer(job: TargetInput): string | null {
  if (!isBlueCollarIndustry(job.industries)) return null
  if (typeof job.employerSize !== 'number' || job.employerSize >= LARGE_EMPLOYER_MIN) return null
  return `${job.industries}; LinkedIn size band starts at ${job.employerSize.toLocaleString('en-AU')} (under ${LARGE_EMPLOYER_MIN.toLocaleString('en-AU')})`
}

// Sydney (21 Oct 2026): a Melbourne student moves to Sydney only for a
// graduate program or an internship at one of the biggest employers in
// Australia or internationally. Every other Sydney job is removed, whoever
// posts it.
//
// "Biggest" is LinkedIn's size band at 1,000+, the line set on 12 Oct (it
// kept Amazon, TikTok, Ferrero and We Are Social and removed the small
// firms). Only LinkedIn carries a size: a job from one of MMSS's own employer
// career sites counts as a big employer, since those were chosen by MMSS,
// and a LinkedIn job whose size couldn't be found goes to review.
export const SYDNEY_MIN_EMPLOYEES = 1000
const ENTRY_ROUTE_KEYWORDS = [
  'intern', 'internship', 'graduate', 'grad', 'vacationer', 'vacation', 'cadet', 'cadetship', 'trainee',
]

/** A graduate program or internship, from the job type or the title. */
export function isEntryRoute(title: string, jobType: JobType | null | undefined): boolean {
  return jobType === 'internship' || jobType === 'graduate' || matchesAny(title, ENTRY_ROUTE_KEYWORDS)
}

function sydneyRule(job: TargetInput, city: string): Pick<TargetResult, 'rule' | 'evidence'> | null {
  // An employer on MMSS's list keeps all its Sydney roles (22 Oct 2026); the
  // other rules still apply to them.
  if (city !== 'sydney' || job.listEmployer) return null
  if (!isEntryRoute(job.title, job.jobType)) {
    return { rule: 'sydney_entry_only', evidence: 'Sydney jobs are limited to graduate programs and internships' }
  }
  if (typeof job.employerSize === 'number' && job.employerSize < SYDNEY_MIN_EMPLOYEES) {
    return {
      rule: 'employer_size',
      evidence: `LinkedIn size band starts at ${job.employerSize.toLocaleString('en-AU')}; a Sydney program needs ${SYDNEY_MIN_EMPLOYEES.toLocaleString('en-AU')}+`,
    }
  }
  return null
}

// Admins review once a week (12 Oct 2026), so a job has to stay open for at
// least two: a week waiting for review, then a week live. No closing date is
// fine -- the nightly check retires those when they disappear (#135).
export const MIN_DAYS_OPEN = 14

function closesTooSoon(closingAt: string | null | undefined, now: Date): boolean {
  if (!closingAt) return false
  const closes = Date.parse(closingAt)
  if (Number.isNaN(closes)) return false
  return (closes - now.getTime()) / 86_400_000 < MIN_DAYS_OPEN
}

function levelGate(job: TargetInput): GateVerdict {
  if (job.jobType === 'internship' || job.jobType === 'graduate') return 'yes'
  if (matchesAny(job.title, SENIORITY_REJECT_KEYWORDS)) return 'no'
  if (matchesAny(job.title, PASS_LEVEL_KEYWORDS)) return 'yes'
  return 'maybe'
}

// The PRD's marketing-adjacent subset -- 10 of the 12 values in
// lib/tags.ts's JOB_FUNCTIONS. Operations and Management are deliberately
// excluded here even though they're valid tags elsewhere on the board: they
// were added in the tag-vocabulary backfill for existing submitted jobs, not
// because a generic ops or management role belongs on a marketing board.
const MARKETING_ADJACENT_FUNCTIONS: JobFunction[] = JOB_FUNCTIONS.filter(
  (fn) => fn !== 'Operations' && fn !== 'Management'
)

// A heuristic, not a certainty -- there is no closed vocabulary for "this is
// a generalist business program" the way there is for JOB_FUNCTIONS. Kept
// narrow (specific phrases, not a bare "business" or "commercial" anywhere
// in the title) so it doesn't swallow unrelated postings. This is why
// rotational intakes at the banks and the big four qualify even when their
// title carries no marketing-adjacent tag at all.
//
// `program(me)?` because Australian and UK employers write "Programme" --
// every Unilever early-careers title does (checked against the live feed,
// 24 Sep 2026). The American-only pattern sent those to review as unsure.
const GENERAL_BUSINESS_PROGRAM_PATTERNS = [
  /\bbusiness\s+graduate\b/i,
  /\bcommercial\s+graduate\b/i,
  /\bgraduate\s+rotational\b/i,
  /\bgraduate\s+development\s+program(me)?\b/i,
  /\bgraduate\s+program(me)?\b/i,
]

function isGeneralBusinessProgram(title: string): boolean {
  return GENERAL_BUSINESS_PROGRAM_PATTERNS.some((pattern) => pattern.test(title))
}

// A broad intake a student can only use if it has a stream they can enter
// (MMSS filter review, Jan 2027, case M47). When neither the title nor the
// description names a marketing-adjacent stream, the job goes to review
// rather than passing on the word "graduate" alone.
const MARKETING_STREAM = /\b(?:marketing|commercial|brand|communications?|media|digital|content|creative|advertising|customer|consumer|insights?|public\s+relations|pr|journalism|design|sales)\b/i

function programWithoutStream(job: TargetInput): boolean {
  if (!isGeneralBusinessProgram(job.title)) return false
  // No description to read: the title alone decides, as it always has (TDD).
  if (!job.description) return false
  if (job.tags.some((tag) => MARKETING_ADJACENT_FUNCTIONS.includes(tag))) return false
  const text = `${job.title} ${job.description ?? ''}`.replace(/<[^>]*>/g, ' ')
  return !MARKETING_STREAM.test(text)
}

function functionGate(job: TargetInput): GateVerdict {
  if (job.tags.some((tag) => MARKETING_ADJACENT_FUNCTIONS.includes(tag))) return 'yes'
  if (isGeneralBusinessProgram(job.title)) return 'yes'
  // No tags at all means normalisation couldn't place it either -- genuine
  // uncertainty, not a confident "not marketing". A non-empty tag set that
  // still misses every marketing-adjacent value (only Operations, say) IS
  // confident enough to reject outright.
  if (job.tags.length === 0) return 'maybe'
  return 'no'
}

/**
 * The gates in order, with the reason for a reject. Location first because
 * it's the cheapest -- a string comparison that removes most of what an
 * aggregator returns before anything else runs. The description is read
 * last, only for a posting every title check would otherwise keep.
 */
export function assessTarget(job: TargetInput): TargetResult {
  const city = resolveCity(job.location)
  if (city === 'other') return { verdict: 'reject', rule: 'location', evidence: job.location ?? undefined }

  if (excluded(job.title)) return { verdict: 'reject', rule: 'excluded_field', evidence: job.title }

  const employer = employerRule(job)
  if (employer) return { verdict: 'reject', rule: 'employer_rule', evidence: employer }

  const industry = smallBlueCollarEmployer(job)
  if (industry) return { verdict: 'reject', rule: 'industry', evidence: industry }

  const sydney = sydneyRule(job, city)
  if (sydney) return { verdict: 'reject', ...sydney }

  const level = levelGate(job)
  if (level === 'no' || midLevelTitle(job)) return { verdict: 'reject', rule: 'too_senior_title', evidence: job.title }
  const notMarketing = notMarketingPhrase(job.title)
  if (notMarketing) return { verdict: 'reject', rule: 'not_marketing', evidence: notMarketing }
  const fn = functionGate(job)
  if (fn === 'no') return { verdict: 'reject', rule: 'not_marketing' }

  // The kinds of role ruled out after three weeks of review (27 Oct 2026):
  // admin, product/tech, untrained sales, blocked posters, public sector and
  // gambling. role-type.ts.
  const entryRoute = isEntryRoute(job.title, job.jobType)
  const roleType = roleTypeRule({ ...job, entryRoute })
  if (roleType) return { verdict: 'reject', ...roleType }
  // A sales title whose duties are pure sales, even under a program or a
  // "Sales and Marketing" title (Jan 2027, R8); unclear duties go to review.
  const sales = salesDuties(job.title, job.description)
  if (sales === 'reject') return { verdict: 'reject', rule: 'sales_role', evidence: 'Sales duties with no campaign, research or content work' }

  // A graduate or intern title is no protection here: an explicit "3+ years'
  // experience" is the employer saying who they will actually hire.
  const experience = requiredExperience(job.description)
  if (experience) return { verdict: 'reject', rule: 'experience_required', evidence: experience.evidence }

  // Any title, "Coordinator" included: the description is what says who
  // the employer will hire. A description that also welcomes graduates is
  // left to review rather than removed.
  const seniority = statedSeniority(job.description)
  if (seniority && !welcomesStudents(job.description)) {
    return { verdict: 'reject', rule: 'too_senior_description', evidence: seniority }
  }

  // What the description says the role is for (23 Oct 2026): the degree it
  // asks for, and the technical skills it needs -- tech graduate programs
  // otherwise pass on a generic title. role-fit.ts.
  const degree = nonMarketingDegree(job.description)
  if (degree) return { verdict: 'reject', rule: 'degree_mismatch', evidence: degree }
  const tech = technicalSkills(job.description)
  if (tech) return { verdict: 'reject', rule: 'technical_role', evidence: `Asks for ${tech.join(', ')}` }

  // Last of the description checks: a role that isn't a program and barely
  // mentions marketing (27 Oct 2026).
  const thin = thinMarketing({ title: job.title, description: job.description, entryRoute })
  if (thin) return { verdict: 'reject', ...thin }

  if (closesTooSoon(job.closingAt, job.now ?? new Date())) {
    return { verdict: 'reject', rule: 'closing_soon', evidence: `Closes ${job.closingAt!.slice(0, 10)}` }
  }

  // A location this gate can't place never publishes on a guess, however
  // clean the other gates are -- checked after them so an otherwise-
  // rejectable posting is rejected outright rather than sent to review for a
  // location that wouldn't have mattered anyway.
  if (city === 'unknown') return { verdict: 'unsure' }

  if (level === 'maybe' || fn === 'maybe') return { verdict: 'unsure' }
  if (sales === 'unsure') return { verdict: 'unsure', evidence: 'Sales role: duties not described' }
  if (programWithoutStream(job)) return { verdict: 'unsure', evidence: 'Graduate program: no marketing stream named' }

  return { verdict: 'pass' }
}

/** The verdict alone, for callers that don't need the reason. */
export function targets(job: TargetInput): TargetVerdict {
  return assessTarget(job).verdict
}
