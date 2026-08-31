import { CliError, EXIT, exitForStatus } from './exit.js'
import { backoffMs, note, type Note, type Problem } from './output.js'

/**
 * One fetch wrapper, because the retry policy and the error translation are the parts an
 * agent depends on. Push is idempotent server-side (same bytes, same version), so retrying
 * a 429 or a 5xx is safe by construction rather than by luck (docs/design.md §11.2).
 */

export interface Request {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  path: string
  body?: string | Record<string, unknown>
  /** Raw markdown needs its own content type; JSON is the default. */
  raw?: string
  /** application/x-www-form-urlencoded, which is what OAuth endpoints expect. */
  form?: Record<string, string>
  query?: Record<string, string | number | undefined>
  absolute?: string
  /**
   * A public endpoint: do not fail before the request merely because no token is stored.
   * This does *not* mean `leave my token out` — that is `private`. They were one
   * flag, and the header line implemented only the second meaning, so every public call the
   * CLI makes went out without its credentials.
   */
  anonymous?: boolean
  /** Withhold the bearer header entirely. The device-code poll must stay single-use and must
   *  not be answered by whatever credential happens to be in the keyring. */
  private?: boolean
  /**
   * Sent verbatim. `Idempotency-Key` is the only member today, and it belongs to the caller:
   * the client cannot mint it because it must survive a retry of *this* request, which means
   * it has to be derived from what is being sent.
   */
  headers?: Record<string, string>
}

export interface Reply<T> {
  data: T
  warnings: Note[]
  status: number
}

const TIMEOUT_MS = 45_000
const ATTEMPTS = 3

export class Client {
  constructor(
    readonly url: string,
    readonly token: string | null,
    readonly agent: string,
  ) {}

  href(path: string, query: Record<string, string | number | undefined> = {}): string {
    const base = new URL(this.url)
    const target = new URL(path, base)
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') target.searchParams.set(key, String(value))
    }
    return target.toString()
  }

  async call<T>(request: Request): Promise<Reply<T>> {
    if (!request.anonymous && !this.token) {
      throw new CliError(
        EXIT.AUTH,
        'no_token',
        'No token for this account.',
        'Run `mkdwn login`, or set MKDWN_TOKEN. `mkdwn check` works offline without one.',
      )
    }
    const target = this.href(request.path, request.query ?? {})
    let lastError: Problem | null = null

    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
      let response: Response
      try {
        response = await fetch(target, {
          method: request.method ?? (request.raw || request.body ? 'POST' : 'GET'),
          headers: {
            accept: 'application/json',
            'user-agent': this.agent,
            ...(request.headers ?? {}),
            ...(this.token && !request.private ? { authorization: `Bearer ${this.token}` } : {}),
            ...(request.raw !== undefined
              ? { 'content-type': 'text/markdown; charset=utf-8' }
              : request.form !== undefined
                ? { 'content-type': 'application/x-www-form-urlencoded' }
                : request.body !== undefined
                  ? { 'content-type': 'application/json' }
                  : {}),
          },
          body:
            request.raw ??
            (request.form !== undefined ? new URLSearchParams(request.form).toString() : request.body === undefined ? undefined : JSON.stringify(request.body)),
          signal: controller.signal,
        })
      } catch (error) {
        clearTimeout(timer)
        // DNS, TLS, connection reset, timeout: retry with backoff, then one clean message.
        lastError = {
          status: 0,
          code: 'network_error',
          detail: `${target} is not reachable (${error instanceof Error ? error.cause?.constructor?.name ?? error.name : 'unknown'})`,
          hint: 'Check MKDWN_URL, VPN, and whether the machine has network.',
        }
        if (attempt < ATTEMPTS - 1) {
          note(`${target} unreachable, retrying (${attempt + 1}/${ATTEMPTS - 1})`)
          await sleep(backoffMs(attempt))
        }
        continue
      }
      clearTimeout(timer)

      // Only a JSON body is parsed. `GET /v1/docs/:id/source` answers markdown, and
      // pretending it is an envelope turned the CLI's own `view` into "[object Object]".
      const isJson = (response.headers.get('content-type') ?? '').includes('json')
      const payload = isJson ? await response.json().catch(() => null) : await response.text()
      if (response.ok) {
        if (!isJson) return { data: payload as T, warnings: [], status: response.status }
        const data = (payload as { data?: T } | null)?.data
        return {
          data: (data ?? (payload as T)) as T,
          warnings: ((payload as { warnings?: Note[] } | null)?.warnings ?? []).filter((w) => w && typeof w.code === 'string'),
          status: response.status,
        }
      }

      const problem = asProblem(payload, response)
      // 429 and 5xx are transport-shaped problems: back off and try again.
      if ((response.status === 429 || response.status >= 500) && attempt < ATTEMPTS - 1) {
        const wait = backoffMs(attempt, retryAfter(response))
        note(`${response.status} from ${new URL(target).pathname}, retrying in ${Math.round(wait / 1000)}s`)
        await sleep(wait)
        continue
      }
      throw new CliError(exitForStatus(response.status, problem.code), problem.code, problem.detail, problem.hint, problem)
    }

    throw new CliError(EXIT.NETWORK, lastError?.code ?? 'network_error', lastError?.detail ?? 'request failed', lastError?.hint, lastError)
  }
}



function asProblem(payload: unknown, response: Response): Problem {
  const error = (typeof payload === 'object' && payload !== null ? (payload as { error?: Problem }).error : undefined)
  if (error && typeof error.code === 'string') return error
  if (typeof payload === 'string' && payload) {
    // An HTML error page from a proxy in front of the Worker is a real, diagnosable event.
    return { status: response.status, code: 'bad_gateway', detail: `${response.status} ${response.headers.get('content-type') ?? ''}: ${payload.slice(0, 200).replace(/\s+/g, ' ')}` }
  }
  return {
    status: response.status,
    code: response.status === 410 ? 'gone' : response.status === 404 ? 'not_found' : `http_${response.status}`,
    detail: error?.detail ?? `The server answered ${response.status}.`,
    ...(error?.hint ? { hint: error.hint } : {}),
  }
}

function retryAfter(response: Response): number | undefined {
  const header = response.headers.get('retry-after')
  if (!header) return undefined
  const seconds = Number.parseInt(header, 10)
  return Number.isFinite(seconds) ? seconds : undefined
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
