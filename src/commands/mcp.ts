import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'

import { note, style } from '../output.js'
import { USER_AGENT } from '../version.js'

/**
 * `mkdwn mcp` — a stdio bridge to the hosted MCP endpoint.
 *
 * mkdwn's MCP server is one stateless `POST /mcp` route on the Worker: JSON-RPC 2.0 in, JSON-RPC
 * 2.0 out, no sessions, no SSE, no sampling. That is a deliberate position — the endpoint is a
 * convenience shim over the API rather than a second product — and it has one consequence: a client
 * that speaks *remote* Streamable HTTP can point straight at `https://mkdwn.sh/mcp`, but a client
 * that only speaks **stdio** has nothing to point at. Claude Desktop and a chunk of the IDE
 * integrations are still that kind of client.
 *
 * This file is the missing transport, and nothing else. It is a proxy:
 *
 *   stdin line  →  POST <url>/mcp  →  stdout line
 *
 * It does not know the tool list, does not validate `tools/call` arguments, and does not implement
 * `initialize` locally. Every one of those would be a second implementation to keep in step with a
 * server this repository does not contain, and a bridge that answers `tools/list` from a cached copy
 * is how you get a client that confidently calls a tool that no longer exists. Pass-through is the
 * whole design: whatever the endpoint can do, this can do, on the day the endpoint changes.
 *
 * What it *does* own is the stuff a proxy is uniquely placed to get wrong:
 *
 *   · **One message per line, both directions.** Newline-delimited JSON-RPC is the stdio transport.
 *     Responses are written whole and in one queue, so a 5 MiB `publish_document` answer cannot
 *     interleave with a concurrent `usage` answer and leave both clients with half an object.
 *   · **stdout is protocol.** A single human-readable line on stdout breaks the client. Everything
 *     this command wants to say about itself goes to stderr (`note()`), like every other command here.
 *   · **Notifications get no answer.** A JSON-RPC notification has no `id`, so it gets no response —
 *     and the endpoint answers them with `202` and an empty body. Forwarding that as an empty *stdout
 *     line* would look like a truncated message, so an empty response becomes no output at all.
 *   · **A request that goes unanswered is an error, not silence.** If the caller sent an `id` and the
 *     endpoint answered with nothing, the client would hang until its own timeout and blame the
 *     server. This turns that case into an explicit `-32001`.
 *   · **Never send `Origin`.** The endpoint rejects a foreign `Origin` as a DNS-rebinding defence and
 *     accepts its absence for native clients. A bridge that forwarded a browser's `Origin` header
 *     would be the reason it stopped working, and would look like a server bug.
 *   · **The 401 stays useful.** The endpoint answers an unauthenticated tool call with `401` and a
 *     `WWW-Authenticate: Bearer … resource_metadata="…/.well-known/oauth-protected-resource"`
 *     header (RFC 9728). That header is the discovery chain a capable client needs; it is folded
 *     into the error the client actually reads.
 */

// ---------------------------------------------------------------------------- types

/** Extra keys ride on a JSON-RPC error; `hint` is the one this bridge always writes. */
export interface RpcErrorData {
  hint?: string
  [key: string]: unknown
}

export interface RpcErrorObject {
  code: number
  message: string
  data?: RpcErrorData
}

/** A JSON-RPC 2.0 request, response, or notification — the union the bridge has to survive. */
export interface RpcMessage {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: unknown
  result?: unknown
  error?: RpcErrorObject
}

export interface BridgeOptions {
  /** Origin of the mkdwn deployment, no trailing slash — e.g. `https://mkdwn.sh`. */
  url: string
  token: string | null
  /** Overrides the injected fetch; the tests drive the whole state machine with this. */
  fetchImpl?: typeof fetch
  /** Ceiling on one upstream round trip. Publishing a 5 MiB document is the long case. */
  timeoutMs?: number
}

export interface Bridge {
  /**
   * Forward one parsed message. `null` means *write nothing to stdout* — the notification case.
   * Never throws: every upstream failure arrives as a JSON-RPC error response.
   */
  (message: RpcMessage): Promise<RpcMessage | null>
  /** The protocol version currently in force, learned from `initialize`. */
  protocolVersion(): string
}

// ---------------------------------------------------------------------------- constants

/** Declared to the endpoint on every request. It refuses anything else with a 400. */
export const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const
const DEFAULT_PROTOCOL = '2025-06-18'

/**
 * The largest frame accepted off stdin, and the largest body sent upstream.
 *
 * 8 MiB, against a 5 MiB document ceiling: a `publish_document` call carries the markdown plus
 * JSON string escaping plus the envelope, so the wire is meaningfully bigger than the file, and a
 * cap that sat at 5 MiB would reject documents the service would happily accept. Over the cap the
 * bridge answers instead of buffering, because the alternative is an out-of-memory kill inside the
 * client's process group.
 */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024

/** JSON-RPC error codes. -327xx/-326xx are reserved by the spec; -320xx is ours. */
const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INTERNAL_ERROR = -32603
const UPSTREAM_ERROR = -32000
const UPSTREAM_UNANSWERED = -32001
const UPSTREAM_UNAUTHORIZED = -32002
const FRAME_TOO_LARGE = -32003

const REQUEST_TIMEOUT_MS = Number(process.env.MKDWN_MCP_TIMEOUT_MS ?? 120_000)

// ---------------------------------------------------------------------------- bridge

export function createBridge(options: BridgeOptions): Bridge {
  const doFetch = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS
  const endpoint = `${options.url.replace(/\/+$/, '')}/mcp`
  let protocol = DEFAULT_PROTOCOL

  const call = async (message: RpcMessage): Promise<RpcMessage | null> => {
    const expectingReply = message.id !== undefined && message.id !== null
    // A notification must never produce output, whatever the endpoint says back.
    if (!message.method && !expectingReply) return null

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': USER_AGENT,
      // Sent only when we know it: the endpoint 400s an unsupported version rather than negotiating,
      // and a bridge that lied about the version it was speaking would be refused on the first call.
      ...(protocol ? { 'mcp-protocol-version': protocol } : {}),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    }

    let response: Response
    try {
      response = await doFetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (cause) {
      if (!expectingReply) return null
      return rpcError(message.id ?? null, UPSTREAM_ERROR, describeFailure(cause), `Check the endpoint is reachable: ${endpoint}. Try \`mkdwn doctor --json\`.`)
    }

    // 202 (or any empty body) is the endpoint's "notification received". No stdout line.
    const text = await response.text().catch(() => '')
    if (!expectingReply) return null

    if (text.trim() === '') {
      return rpcError(
        message.id ?? null,
        UPSTREAM_UNANSWERED,
        `${endpoint} answered ${response.status} with an empty body, so the request has no result.`,
        response.status === 401 || response.status === 403 ? 'Run `mkdwn login` — the endpoint needs a bearer token for this tool.' : undefined,
      )
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      // A Cloudflare error page, a proxy's 502 HTML, a truncated stream. The status is the fact;
      // the body is quoted only so far as it helps, because the caller is an agent's context window.
      return rpcError(
        message.id ?? null,
        UPSTREAM_ERROR,
        `${endpoint} returned HTTP ${response.status} and a body that is not JSON-RPC: ${preview(text)}`,
        'The endpoint is a stateless POST returning one JSON object. A page here means something in front of mkdwn answered, not mkdwn.',
      )
    }

    const relayed = asRpcMessage(parsed)
    if (relayed === null) {
      // Valid JSON, wrong shape: an HTTP-shaped error envelope from the edge rather than JSON-RPC.
      if (response.status === 401 || response.status === 403) {
        const challenge = response.headers.get('www-authenticate')
        return rpcError(
          message.id ?? null,
          UPSTREAM_UNAUTHORIZED,
          `${endpoint} refused the request with HTTP ${response.status}.`,
          challenge ? `Bearer challenge: ${challenge.slice(0, 300)}` : 'Run `mkdwn login`, or pass --token mkdwn_live_… .',
        )
      }
      return rpcError(message.id ?? null, UPSTREAM_ERROR, `${endpoint} returned HTTP ${response.status} and an unexpected JSON shape: ${preview(text)}`)
    }

    // The endpoint answers an unauthorized tool call with a JSON-RPC error *and* a 401. Keep its
    // message (it names the scope, which is the repairable half) and attach the challenge.
    if ((response.status === 401 || response.status === 403) && relayed.error) {
      const challenge = response.headers.get('www-authenticate')
      if (challenge) {
        // `data` is whatever the endpoint chose to put there; a JSON array in that slot would spread
        // into `{0: …, 1: …}`, so the merge keeps objects only.
        const carried = relayed.error.data
        relayed.error.data = { ...(carried && !Array.isArray(carried) ? carried : {}), wwwAuthenticate: challenge.slice(0, 300) }
      }
    }

    return { ...relayed, jsonrpc: '2.0', id: message.id ?? (relayed.id ?? null) }
  }

  const forward = async (message: RpcMessage): Promise<RpcMessage | null> => {
    // `initialize` is the only method with a side effect on the bridge itself: it decides which
    // version every later request claims to speak. Take the client's offer when we can speak it,
    // because the endpoint echoes the version it agreed to and a mismatch shows up as a 400 three
    // calls later, attributed to whatever tool happened to be running.
    if (message.method === 'initialize') {
      const params = message.params as { protocolVersion?: unknown } | undefined
      const offered = typeof params?.protocolVersion === 'string' ? params.protocolVersion : undefined
      if (offered && (PROTOCOLS as readonly string[]).includes(offered)) protocol = offered
    }
    return call(message)
  }

  return Object.assign(forward, { protocolVersion: () => protocol })
}

// ---------------------------------------------------------------------------- stdio loop

/**
 * Read JSON-RPC from `input`, write JSON-RPC to `output`, until stdin ends.
 *
 * Requests are dispatched as they arrive and responses are written through one queue, so a slow
 * `publish_document` does not hold up the `usage` call that came after it, while no two answers can
 * still interleave byte-for-byte. Ordering on the wire is not promised and must not be: JSON-RPC ids
 * are the correlation mechanism, and a client that relied on arrival order would be relying on one
 * TCP connection's behaviour through a bridge that makes no such promise.
 */
export async function serveStdio(bridge: Bridge, input: Readable, output: NodeJS.WritableStream): Promise<number> {
  const lines = createInterface({ input, crlfDelay: Infinity })
  let writing = Promise.resolve()
  // Every request handed off, kept because stdin is drained long before the upstream answers. A
  // client that writes two requests and closes its write half — which is exactly what a piped
  // `printf … | mkdwn mcp` does — would otherwise see this function return with nothing written,
  // and every answer would land after the process had exited.
  const inFlight: Promise<void>[] = []
  let stdoutBroken = false

  const send = (message: RpcMessage | null): void => {
    if (message === null || stdoutBroken) return
    const frame = `${JSON.stringify(message)}\n`
    // One chain for all writes: two answers that finish out of order still cannot interleave bytes.
    writing = writing.then(
      () =>
        new Promise<void>((resolveWrite) => {
          output.write(frame, (error?: Error | null) => {
            if (error) {
              // EPIPE here means the client closed the pipe, which is how a stdio client shuts its
              // server down. Report it on stderr and stop writing; throwing would have the dispatcher
              // print its own error envelope onto the protocol channel.
              stdoutBroken = true
              note(`stdout closed: ${error.message} — no further frames will be written`)
            }
            resolveWrite()
          })
        }),
    )
  }

  for await (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    if (Buffer.byteLength(trimmed) > MAX_FRAME_BYTES) {
      send(errorForOversize(trimmed))
      continue
    }
    inFlight.push(
      dispatch(trimmed, bridge)
        .then(send)
        .catch((error: unknown) => {
          // `dispatch` is written not to throw. If a future bridge does, the client gets an error
          // frame naming it rather than a request that is never answered.
          send(rpcError(null, INTERNAL_ERROR, `mkdwn mcp could not answer a request: ${error instanceof Error ? error.message : String(error)}`))
        }),
    )
  }

  await Promise.allSettled(inFlight)
  await writing
  return 0
}

/** One line of stdin in, one message (or none) out. Never throws. */
export async function dispatch(line: string, bridge: Bridge): Promise<RpcMessage | null> {
  let message: unknown
  try {
    message = JSON.parse(line)
  } catch (cause) {
    // No id is recoverable from malformed JSON, so `null` is the only honest id. The spec agrees.
    return rpcError(null, PARSE_ERROR, `stdin is not JSON: ${(cause as Error).message}`, 'One JSON-RPC object per line, no pretty-printing, no log prefix.')
  }

  if (Array.isArray(message)) {
    // Batched requests were dropped from the 2025-03-26 spec onward, and mkdwn's endpoint never
    // accepted them. Refusing here says so at the layer that knows, instead of forwarding an array
    // the endpoint answers with a 400 whose wording is about a missing method.
    return rpcError(null, INVALID_REQUEST, 'Batched JSON-RPC is not supported by mkdwn’s MCP endpoint.', 'Send one request per line; the ids let clients pipeline them.')
  }

  const parsed = asRpcMessage(message)
  if (parsed === null) return rpcError(null, INVALID_REQUEST, 'Expected a JSON-RPC 2.0 object.', 'A message needs "jsonrpc":"2.0" and either a "method" or an "id".')

  if (parsed.jsonrpc !== undefined && parsed.jsonrpc !== '2.0') {
    return rpcError(parsed.id ?? null, INVALID_REQUEST, `Unsupported jsonrpc version "${String(parsed.jsonrpc)}".`, 'The stdio transport speaks JSON-RPC 2.0.')
  }

  // A response arriving on stdin is nonsense for a server, but the endpoint is the authority on
  // whether it wants it — and passing it through costs nothing and keeps the bridge honest.
  if (!parsed.method) {
    if (parsed.id === undefined || parsed.id === null) {
      return rpcError(null, INVALID_REQUEST, 'Neither a request nor a notification: no "method" and no "id".')
    }
    return rpcError(parsed.id, METHOD_NOT_FOUND, `mkdwn mcp cannot receive a response on stdin ("${String(parsed.id)}").`, 'This bridge only forwards requests to the endpoint.')
  }

  return bridge(parsed)
}

/**
 * The error for a frame over the cap. `id` is extracted by hand, because a frame too large to buffer
 * is also often too large to `JSON.parse` twice and the caller still needs their correlation id.
 */
function errorForOversize(line: string): RpcMessage {
  const match = /"id"\s*:\s*(?:"((?:[^"\\]|\\.)*)"|(-?\d+))/.exec(line.slice(0, 64 * 1024))
  const id = match?.[1] ?? (match?.[2] !== undefined ? Number(match[2]) : null)
  return rpcError(
    id,
    FRAME_TOO_LARGE,
    `That message is ${(Buffer.byteLength(line) / 1024 / 1024).toFixed(1)} MiB; the bridge caps a frame at ${(MAX_FRAME_BYTES / 1024 / 1024) | 0} MiB.`,
    'The document limit is 5 MiB and the JSON envelope is larger than the file. Push the file with the CLI instead: `mkdwn push <file>` reads it from disk, not through a message.',
  )
}

// ---------------------------------------------------------------------------- config output

/**
 * The two client snippets, printed by `mkdwn mcp config` so the answer to "how do I wire this up"
 * is a command rather than a documentation page someone updated in March.
 */
export function mcpConfig(url: string, command = 'mkdwn'): Record<string, unknown> {
  const remote = { type: 'http', url: `${url}/mcp` }
  return {
    // The stdio form is the default because it is the one that needs no secret in the config file:
    // the bridge reads the same credential `mkdwn login` stored (env, then OS keychain, then file).
    // The http form is the one a remote-MCP client wants, and it authenticates through the RFC 9728
    // chain the endpoint advertises.
    preferred: 'stdio',
    mcpServers: { mkdwn: { command, args: ['mcp'], ...(url === 'https://mkdwn.sh' ? {} : { env: { MKDWN_URL: url } }) } },
    alternative: { mcpServers: { mkdwn: remote } },
    note: 'The stdio form needs `mkdwn` on the client’s PATH and a stored credential (`mkdwn login`). The http form takes a bearer token and works from any machine.',
  }
}

// ---------------------------------------------------------------------------- helpers

function rpcError(id: string | number | null, code: number, message: string, hint?: string): RpcMessage {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(hint ? { data: { hint } } : {}) },
  }
}

/** The wire form of a JSON-RPC message, before any field is trusted. */
interface WireMessage {
  jsonrpc?: unknown
  id?: unknown
  method?: unknown
  params?: unknown
  result?: unknown
  error?: { code?: unknown; message?: unknown; data?: unknown }
}

/**
 * Narrow a parsed JSON value to a JSON-RPC message, field by field.
 *
 * Nothing here uses a generic "is it an object?" helper: the per-field `typeof` checks below *are*
 * the validation, and the one assertion they need is the `as WireMessage` on a value that came out of
 * `JSON.parse` and is therefore known to be JSON. Checking each field is also what makes an edge proxy
 * answering `{"error":{"message":"oops"}}` — no numeric code, which is not a JSON-RPC error — fall
 * through to the "unexpected JSON shape" branch instead of being relayed as if it were protocol.
 */
function asRpcMessage(value: unknown): RpcMessage | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const wire = value as WireMessage
  const out: RpcMessage = {}
  if (typeof wire.jsonrpc === 'string') out.jsonrpc = wire.jsonrpc
  if (typeof wire.id === 'string' || typeof wire.id === 'number' || wire.id === null) out.id = wire.id
  if (typeof wire.method === 'string') out.method = wire.method
  if ('params' in wire) out.params = wire.params
  if ('result' in wire) out.result = wire.result
  if (typeof wire.error?.code === 'number' && typeof wire.error.message === 'string') {
    out.error = { code: wire.error.code, message: wire.error.message, ...('data' in wire.error ? { data: wire.error.data as RpcErrorData | undefined } : {}) }
  }
  // No method, no error, no result: a JSON object that is not a JSON-RPC message at all.
  return out.method === undefined && out.error === undefined && out.result === undefined ? null : out
}

/**
 * The failure `fetch` throws is `TypeError: fetch failed`, and the useful part sits two levels down:
 * a syscall `code` (`ECONNREFUSED`, `ENOTFOUND`, a certificate failure) or, on the timeout path, a
 * `TimeoutError` off the AbortSignal. Reporting the outer message alone tells a caller "fetch failed",
 * which is the sentence they could have written themselves.
 */
function describeFailure(cause: unknown): string {
  const outer = cause instanceof Error ? cause : undefined
  const inner = outer?.cause instanceof Error ? (outer.cause as Error & { code?: unknown }) : undefined
  const syscall = typeof inner?.code === 'string' ? inner.code : undefined
  if (inner?.name === 'TimeoutError' || inner?.name === 'AbortError') return 'The mkdwn MCP endpoint did not answer before the bridge gave up.'
  return `Could not reach the mkdwn MCP endpoint: ${syscall ?? inner?.message ?? outer?.message ?? String(cause)}`
}

/** Enough of a bad body to debug from, without dumping an HTML page into an agent's context. */
function preview(text: string, limit = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

// ---------------------------------------------------------------------------- command

/**
 * `mkdwn mcp [config] [--url <origin>]`.
 *
 * Returns the process exit code. A clean stdin close is success, not an error — that is how a client
 * shuts a stdio server down.
 */
export async function mcp(
  url: string,
  token: string | null,
  action: string | undefined,
  options: { json?: boolean } = {},
): Promise<number> {
  if (action === 'config') {
    process.stdout.write(`${JSON.stringify(mcpConfig(url), null, options.json ? 0 : 2)}\n`)
    return 0
  }
  if (action !== undefined) {
    process.stderr.write(`unknown mcp subcommand "${action}"\n  mkdwn mcp            serve the endpoint over stdio\n  mkdwn mcp config     print the client configuration\n`)
    return 3
  }

  // A terminal with no stdin is not a client. Without this the command looks hung, which is the
  // first thing a person typing it will conclude, and the second will be that mkdwn is broken.
  if (process.stdin.isTTY) {
    process.stderr.write(
      `${style.warn('mkdwn mcp')} reads JSON-RPC on stdin and writes JSON-RPC on stdout; it is not meant to be typed at a shell.\n` +
        `  put this in your client's configuration:\n${JSON.stringify(mcpConfig(url).mcpServers, null, 2)}\n` +
        `  or run \`mkdwn mcp config\` for both forms.\n`,
    )
    return 3
  }

  note(`mkdwn mcp → ${url}/mcp (${token ? 'credential found' : 'no credential: only anonymous tools will work'})`)
  const bridge = createBridge({ url, token })
  return serveStdio(bridge, process.stdin, process.stdout)
}
