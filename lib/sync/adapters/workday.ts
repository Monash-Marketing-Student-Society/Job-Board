/**
 * The Workday ATS adapter.
 *
 * Verified against the real API on 23 Sep 2026 (unilever.wd3.myworkdayjobs.com,
 * tenant "unilever", site "Unilever_Early_Careers" -- 16 live postings,
 * unauthenticated). Fixtures in __fixtures__/workday-*.json are trimmed real
 * responses from that call, not invented shapes.
 *
 * Two requests per posting: the list endpoint (`sources.endpoint` + `/jobs`,
 * POST, paginated) gives title/location/a relative path per posting; the
 * detail endpoint (`sources.endpoint` + that path) gives everything else --
 * closing date, description, the real apply URL. Workday's list response
 * doesn't carry enough to skip the detail call (no closing date, no
 * description, no absolute URL), so this is N+1 by design, not an oversight.
 * Fine at this scale: a 16-posting tenant is 17 requests, and the worker has
 * no per-request time budget to protect (see the TDD's "Scheduling" section).
 *
 * `sources.endpoint` is the full CXS base URL including tenant and site,
 * e.g. `https://unilever.wd3.myworkdayjobs.com/wday/cxs/unilever/Unilever_Early_Careers`
 * -- the "wd3" data-centre number varies unpredictably per company and isn't
 * derivable from the tenant name, so it has to be configured, not guessed.
 *
 * Location facets, for global tenants. An early-careers tenant like
 * Unilever's is small enough to read whole, but P&G's and Mars's are ~800
 * postings each -- 800 detail calls a night for a handful of Australian jobs.
 * `config.location_facet = { parameter, prefix }` narrows the list server-side:
 * the facet ids are opaque per-tenant GUIDs, so instead of storing them the
 * adapter reads the first page's `facets` block and selects every value of
 * `parameter` whose descriptor starts with `prefix`. Verified 30 Sep 2026:
 *   P&G   pg.wd5 / 1000        { parameter: 'locationCountry', prefix: 'Australia' }  -> 5
 *   Mars  mars.wd3 / External  { parameter: 'locations',       prefix: 'AUS-' }       -> 12
 * Resolving at run time means a newly opened Australian office is included
 * without a config edit. City filtering stays with lib/sync/target.ts either
 * way; the facet only saves requests.
 */

import { fetchPublicUrl } from '../../ssrf'
import type { Adapter, AdapterContext, RawPosting, SourceRow } from './types'

const REQUEST_HEADERS = {
  'Content-Type': 'application/json',
  'User-Agent': 'Mozilla/5.0 (compatible; MMSSJobBoard/1.0)',
}
const REQUEST_TIMEOUT_MS = 15_000
const PAGE_SIZE = 20

/**
 * Throttled (429) or unavailable (503) responses are retried only as the
 * server asks: wait out its Retry-After, at most this long, then try again.
 * No Retry-After on a 429 means one wait of DEFAULT_RETRY_WAIT_MS. The wait
 * goes through ctx.sleep (Trigger.dev's wait.for checkpoints, so it bills no
 * compute); without a ctx the adapter doesn't retry at all. Seen from
 * 16 Nov 2026: Cloudflare in front of Workday answered 429 to Trigger.dev's
 * shared addresses on the very first request -- this honours that, it does
 * not try to get around it.
 */
const MAX_RETRY_WAIT_MS = 60_000
const DEFAULT_RETRY_WAIT_MS = 30_000
const MAX_RETRIES = 2

interface WorkdayListPosting {
  title: string
  externalPath: string
  locationsText: string
}

interface WorkdayListResponse {
  total: number
  jobPostings: WorkdayListPosting[]
  /** Present on list responses; only the first page's is read. */
  facets?: WorkdayFacet[]
}

interface WorkdayFacetValue {
  descriptor: string
  id: string
}

/** A facet's values are either selectable values or, for a group, nested facets. */
export interface WorkdayFacet {
  facetParameter: string
  values: Array<WorkdayFacetValue | WorkdayFacet>
}

export interface LocationFacetConfig {
  parameter: string
  prefix: string
}

function isFacet(v: WorkdayFacetValue | WorkdayFacet): v is WorkdayFacet {
  return typeof (v as WorkdayFacet).facetParameter === 'string' && Array.isArray((v as WorkdayFacet).values)
}

/**
 * The ids of every `parameter` value whose descriptor starts with `prefix`
 * (case-insensitive), searching nested facet groups. `null` when the tenant
 * has no facet by that name at all -- a config error, not an empty result.
 */
export function resolveFacetIds(facets: WorkdayFacet[], { parameter, prefix }: LocationFacetConfig): string[] | null {
  let found = false
  const ids: string[] = []
  const want = prefix.toLowerCase()
  const walk = (list: WorkdayFacet[]) => {
    for (const facet of list) {
      if (facet.facetParameter === parameter) {
        found = true
        for (const v of facet.values) {
          if (!isFacet(v) && v.descriptor?.toLowerCase().startsWith(want)) ids.push(v.id)
        }
      }
      walk(facet.values.filter(isFacet))
    }
  }
  walk(facets)
  return found ? ids : null
}

/**
 * `config.title_filter`: a case-insensitive pattern a listing's title must
 * match to be read at all. For big employers that hire across every function
 * (CommBank, Telstra, Accenture), it keeps branch, retail and IT roles out of
 * the review queue, and because it's checked on the list title it skips their
 * detail requests too. Null when unset; throws on an invalid pattern.
 */
export function titleFilter(source: SourceRow): RegExp | null {
  const raw = source.config.title_filter
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string' || !raw) {
    throw new Error(`Source "${source.slug}" has a malformed config.title_filter: ${JSON.stringify(raw)}`)
  }
  try {
    return new RegExp(raw, 'i')
  } catch {
    throw new Error(`Source "${source.slug}" has an invalid config.title_filter pattern: ${raw}`)
  }
}

/** `config.location_facet`, or null when unset. Throws on a malformed value rather than ignoring it. */
export function locationFacetConfig(source: SourceRow): LocationFacetConfig | null {
  const raw = source.config.location_facet
  if (raw === undefined || raw === null) return null
  const c = raw as Partial<LocationFacetConfig>
  if (typeof c.parameter !== 'string' || !c.parameter || typeof c.prefix !== 'string' || !c.prefix) {
    throw new Error(`Source "${source.slug}" has a malformed config.location_facet: ${JSON.stringify(raw)}`)
  }
  return { parameter: c.parameter, prefix: c.prefix }
}

interface WorkdayDetailResponse {
  jobPostingInfo: {
    title: string
    jobDescription: string | null
    location: string | null
    jobReqId: string | null
    externalUrl: string
    endDate: string | null
  }
}

/** What a failed request looked like, for the source's sync_runs.error.
 *  `retryAfterMs` is set on a 429/503: how long the server asked us to wait. */
type Fetched<T> = { ok: true; data: T } | { ok: false; reason: string; retryAfterMs?: number }

/** Retry-After as milliseconds: delta-seconds or an HTTP date. Null when absent or unreadable. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000
  const at = Date.parse(trimmed)
  return Number.isNaN(at) ? null : Math.max(0, at - now)
}

/** First bytes of an error body, on one line: enough to tell a WAF page from
 *  a Workday error object. */
async function bodySnippet(res: Response): Promise<string> {
  try {
    const text = (await res.text()).replace(/\s+/g, ' ').trim()
    return text ? ` "${text.slice(0, 120)}${text.length > 120 ? '…' : ''}"` : ''
  } catch {
    return ''
  }
}

/**
 * The two CXS endpoints take opposite methods -- verified against the real
 * API, 24 Sep 2026:
 *   list   (`/jobs`)          POST with a JSON body; a GET returns 400
 *   detail (`/job/<path>`)    GET;                   a POST returns 400
 *
 * A non-2xx response is a failure even when its body parses: Workday's 400
 * carries a JSON error object ({"errorCode":"HTTP_400",...}), and treating
 * that as a successful payload is exactly what used to crash the adapter.
 * Every failure carries its reason (status, server, body start, or the
 * transport error) so a source's run error says why, not just that it failed.
 */
async function fetchJson<T>(
  url: string,
  init: { method: 'GET' } | { method: 'POST'; body: unknown }
): Promise<Fetched<T>> {
  let reason = 'no response'
  const res = await fetchPublicUrl(new URL(url), {
    timeoutMs: REQUEST_TIMEOUT_MS,
    headers: REQUEST_HEADERS,
    method: init.method,
    body: init.method === 'POST' ? JSON.stringify(init.body) : undefined,
    onFailure: (r) => {
      reason = r
    },
  })
  if (!res) return { ok: false, reason }
  if (!res.ok) {
    const server = res.headers.get('server')
    const retryHeader = res.headers.get('retry-after')
    const throttled = res.status === 429 || res.status === 503
    const asked = parseRetryAfter(retryHeader)
    const retryAfterMs = throttled ? (asked ?? (res.status === 429 ? DEFAULT_RETRY_WAIT_MS : undefined)) : undefined
    const retryNote = throttled && retryHeader ? ` (Retry-After ${retryHeader.trim().slice(0, 40)})` : ''
    return {
      ok: false,
      reason: `HTTP ${res.status}${server ? ` from ${server}` : ''}${retryNote}${await bodySnippet(res)}`,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    }
  }
  try {
    return { ok: true, data: (await res.json()) as T }
  } catch {
    return { ok: false, reason: `HTTP ${res.status} but the body was not JSON` }
  }
}

/**
 * Repeat a request while the server says "try again after N": at most
 * MAX_RETRIES times, never waiting longer than MAX_RETRY_WAIT_MS. A longer
 * Retry-After fails now with the wait named, rather than holding the run.
 */
async function withRetry<T>(request: () => Promise<Fetched<T>>, ctx: AdapterContext | undefined): Promise<Fetched<T>> {
  let result = await request()
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    if (result.ok || result.retryAfterMs === undefined || !ctx) return result
    if (result.retryAfterMs > MAX_RETRY_WAIT_MS) {
      return { ok: false, reason: `${result.reason}; not retried, the asked wait exceeds ${MAX_RETRY_WAIT_MS / 1000}s` }
    }
    await ctx.sleep(result.retryAfterMs)
    result = await request()
  }
  if (!result.ok && result.retryAfterMs !== undefined && ctx) {
    return { ok: false, reason: `${result.reason}; still refused after ${MAX_RETRIES} waits` }
  }
  return result
}

async function fetchList(
  endpoint: string,
  offset: number,
  appliedFacets: Record<string, string[]>,
  ctx: AdapterContext | undefined
): Promise<Fetched<WorkdayListResponse>> {
  const page = await withRetry(
    () =>
      fetchJson<WorkdayListResponse>(`${endpoint}/jobs`, {
        method: 'POST',
        body: { appliedFacets, limit: PAGE_SIZE, offset, searchText: '' },
      }),
    ctx
  )
  if (page.ok && !Array.isArray(page.data.jobPostings)) return { ok: false, reason: 'response had no jobPostings list' }
  return page
}

async function fetchDetail(
  endpoint: string,
  externalPath: string,
  ctx: AdapterContext | undefined
): Promise<WorkdayDetailResponse | null> {
  const res = await withRetry(() => fetchJson<WorkdayDetailResponse>(`${endpoint}${externalPath}`, { method: 'GET' }), ctx)
  const detail = res.ok ? res.data : null
  // Shape-checked, not just parse-checked: a posting with no jobPostingInfo
  // (or no apply URL) is skipped, never allowed to throw out of the adapter
  // and fail every other posting from the same source.
  return detail?.jobPostingInfo?.externalUrl ? detail : null
}

export const workdayAdapter: Adapter = {
  kind: 'ats',

  async fetch(source: SourceRow, ctx?: AdapterContext): Promise<RawPosting[]> {
    const postings: RawPosting[] = []
    let offset = 0
    let appliedFacets: Record<string, string[]> = {}
    const filter = titleFilter(source)
    // Workday reports `total` on the first page only; every later page says 0
    // (verified on CommBank, 2 Oct 2026). Trusting each page's own total
    // stopped every source at 40 postings.
    let total: number | null = null

    const facetConfig = locationFacetConfig(source)
    if (facetConfig) {
      // One unfiltered page, read only for its facets block.
      const probed = await fetchList(source.endpoint, 0, {}, ctx)
      if (!probed.ok) throw new Error(`Workday list request failed for ${source.slug} while reading facets: ${probed.reason}`)
      const probe = probed.data
      const ids = resolveFacetIds(probe.facets ?? [], facetConfig)
      if (ids === null) {
        throw new Error(`Workday tenant for ${source.slug} has no "${facetConfig.parameter}" facet; check config.location_facet`)
      }
      // The parameter exists but nothing matches: no postings there right
      // now. Workday omits zero-count values, so this is a quiet week, not a
      // broken config -- the zero guard judges it against usual_count.
      if (ids.length === 0) return postings
      appliedFacets = { [facetConfig.parameter]: ids }
    }

    for (;;) {
      const fetched = await fetchList(source.endpoint, offset, appliedFacets, ctx)
      if (!fetched.ok) throw new Error(`Workday list request failed for ${source.slug} at offset ${offset}: ${fetched.reason}`)
      const page = fetched.data

      if (total === null) total = page.total

      for (const listed of page.jobPostings) {
        if (filter && !filter.test(listed.title)) continue
        const detail = await fetchDetail(source.endpoint, listed.externalPath, ctx)
        if (!detail) {
          // One posting's detail call failing doesn't fail the whole source --
          // it's just missing from this run, the same as if the list hadn't
          // included it, and the run's `seen` count in sync_runs will read
          // low against usual_count rather than silently looking complete.
          continue
        }

        const info = detail.jobPostingInfo
        const read = new Set(['title', 'company', 'applyUrl'])
        if (info.location) read.add('location')
        if (info.endDate) read.add('closing_at')
        if (info.jobDescription) read.add('description')

        postings.push({
          sourceJobId: info.jobReqId,
          applyUrl: info.externalUrl,
          title: info.title,
          company: source.name, // Workday's hiringOrganization.name is reliably empty
          raw: detail as unknown as Record<string, unknown>,
          read,
        })
      }

      offset += PAGE_SIZE
      if (page.jobPostings.length === 0 || offset >= total) break
    }

    return postings
  },
}
