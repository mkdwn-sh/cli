import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { Writable } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'

import { createBridge, dispatch, mcpConfig, serveStdio, type Bridge, type RpcMessage } from '../src/commands/mcp.js'

/*
 * The bridge is a proxy, so the only interesting assertions are about the things a proxy can get
 * wrong without noticing. Three defects this file exists for:
 *
 *   · stdout is a protocol channel. One diagnostic line written there and the client's parser dies
 *     on the first read, attributed to mkdwn. So every test asserts the *exact* frames out, and
 *     `serveStdio` is driven end to end over real bytes, not just the pure dispatcher.
 *   · A notification must produce no output at all. Emitting the endpoint's empty `202` as a blank
 *     line looks like a truncated message to a client; swallowing it forever looks like a hang to
 *     the caller that sent an `id`. Those are different bugs with the same symptom, and the bridge
 *     has to tell them apart by whether `id` was present.
 *   · Version negotiation is state. `initialize` decides what every later request claims to speak,
 *     so a bridge that kept sending its default after agreeing to something else is refused three
 *     calls in, by an error message naming whatever tool happened to be running.
 *
 * The upstream side is a real `node:http` server for the end-to-end case — fetch on the wire,
 * headers observed as the endpoint would see them — and an injected `fetchImpl` where a specific
 * failure has to be manufactured (an HTML 502 from something in front of mkdwn, a refused socket).
 */

const url = 'http://127.0.0.1:9'
const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test' } } }

// --------------------------------------------------------------------- the dispatcher alone

describe('a line of stdin becomes exactly one frame, or none', () => {
  const echoBridge = (seen: RpcMessage[]): Promise<Bridge> => {
    const bridge = Object.assign(
      async (message: RpcMessage) => {
        seen.push(message)
        return message.method === 'notifications/initialized' ? null : { jsonrpc: '2.0' as const, id: message.id ?? null, result: { ok: true } }
      },
      { protocolVersion: () => '2025-06-18' },
    )
    return Promise.resolve(bridge)
  }

  it('refuses malformed JSON without inventing an id', async () => {
    const seen: RpcMessage[] = []
    const out = await dispatch('{not json', await echoBridge(seen))
    expect(out?.error?.code).toBe(-32700)
    expect(out?.id).toBeNull()
    expect(seen).toHaveLength(0)
  })

  it('refuses a batch rather than forwarding something the endpoint will not answer', async () => {
    const out = await dispatch('[{"jsonrpc":"2.0","id":1,"method":"tools/list"}]', await echoBridge([]))
    expect(out?.error?.code).toBe(-32600)
    expect(String(out?.error?.message)).toMatch(/Batch/i)
  })

  it('passes a notification through and writes nothing', async () => {
    const seen: RpcMessage[] = []
    const out = await dispatch(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), await echoBridge(seen))
    expect(seen.map((m) => m.method)).toEqual(['notifications/initialized'])
    expect(out).toBeNull()
  })

  it('does not accept a response on stdin, even though it came from a client that reads the docs loosely', async () => {
    const out = await dispatch(JSON.stringify({ jsonrpc: '2.0', id: 7, result: 'surprise' }), await echoBridge([]))
    expect(out?.error?.code).toBe(-32601)
    expect(out?.id).toBe(7)
  })

  it('refuses a message with neither method nor id', async () => {
    expect((await dispatch(JSON.stringify({ jsonrpc: '2.0', id: null }), await echoBridge([])))?.error?.code).toBe(-32600)
  })
})

// --------------------------------------------------------------------- the upstream contract

interface Upstream {
  requests: Array<{ headers: Record<string, string | string | undefined>; body: RpcMessage }>
  bridge: ReturnType<typeof createBridge>
}

function upstream(reply: (request: RpcMessage, n: number) => Response): Upstream {
  const requests: Upstream['requests'] = []
  const bridge = createBridge({
    url,
    token: 'mkdwn_live_test',
    fetchImpl: (async (input, init) => {
      const body = JSON.parse(String((init as RequestInit).body)) as RpcMessage
      requests.push({ headers: { ...(init as RequestInit).headers as Record<string, string> }, body })
      return reply(body, requests.length)
    }) as typeof fetch,
  })
  return { requests, bridge }
}

const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init })

describe('what the endpoint sees', () => {
  it('posts one JSON-RPC message per call, authenticated', async () => {
    const { requests, bridge } = upstream(() => json({ jsonrpc: '2.0', id: 1, result: { tools: [] } }))
    await bridge({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(requests).toHaveLength(1)
    expect(requests[0]!.body.method).toBe('tools/list')
    expect(requests[0]!.headers.authorization).toBe('Bearer mkdwn_live_test')
    expect(requests[0]!.headers['content-type']).toBe('application/json')
  })

  it('sends no Origin, because the endpoint reads one as a rebinding attempt', async () => {
    const { requests, bridge } = upstream(() => json({ jsonrpc: '2.0', id: 1, result: {} }))
    await bridge({ jsonrpc: '2.0', id: 1, method: 'ping' })
    expect(requests[0]!.headers.origin).toBeUndefined()
  })

  it('speaks the version the client offered, from then on', async () => {
    const { requests, bridge } = upstream((body) =>
      json(body.method === 'initialize' ? { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'mkdwn' } } } : { jsonrpc: '2.0', id: body.id, result: {} }),
    )
    await bridge({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } } as RpcMessage)
    await bridge({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    expect(requests[1]!.headers['mcp-protocol-version']).toBe('2025-03-26')
    expect(bridge.protocolVersion()).toBe('2025-03-26')
  })

  it('keeps an unsupported offer at the default rather than claiming a version it cannot speak', async () => {
    const { requests, bridge } = upstream(() => json({ jsonrpc: '2.0', id: 1, result: {} }))
    await bridge({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } } as RpcMessage)
    expect(requests[0]!.headers['mcp-protocol-version']).toBe('2025-06-18')
  })

  it('carries the bearer challenge through a 401, and keeps the endpoint’s own message', async () => {
    const { bridge } = upstream(() =>
      json(
        { jsonrpc: '2.0', id: 3, error: { code: -32001, message: 'insufficient_scope: docs:write is required for publish_document', data: { scope: 'docs:write' } } },
        { status: 401, headers: { 'www-authenticate': 'Bearer realm="mkdwn", resource_metadata="http://127.0.0.1:9/.well-known/oauth-protected-resource"' } },
      ),
    )
    const out = await bridge({ jsonrpc: '2.0', id: 3, method: 'tools/call' })
    expect(out?.error?.message).toMatch(/docs:write/)
    expect(out?.error?.data).toMatchObject({ scope: 'docs:write', wwwAuthenticate: expect.stringContaining('resource_metadata') })
  })

  it('turns an unanswered request into an error, so no client waits for a reply that is never coming', async () => {
    const { bridge } = upstream(() => new Response('', { status: 202 }))
    const out = await bridge({ jsonrpc: '2.0', id: 9, method: 'ping' })
    expect(out?.error?.code).toBe(-32001)
    expect(out?.id).toBe(9)
  })

  it('names the real failure when something in front of mkdwn answers instead', async () => {
    const { bridge } = upstream(() => new Response('<!doctype html><html><body>502 Bad Gateway</body></html>', { status: 502, headers: { 'content-type': 'text/html' } }))
    const out = await bridge({ jsonrpc: '2.0', id: 4, method: 'tools/call' })
    expect(out?.error?.code).toBe(-32000)
    expect(String(out?.error?.message)).toContain('502')
    expect(String(out?.error?.message)).toContain('not JSON-RPC')
  })

  it('reports a refused socket as a connection failure, not as an empty result', async () => {
    const bridge = createBridge({
      url,
      token: null,
      fetchImpl: (async () => {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9'), { code: 'ECONNREFUSED' }) })
      }) as typeof fetch,
    })
    const out = await bridge({ jsonrpc: '2.0', id: 5, method: 'tools/list' })
    expect(out?.error?.code).toBe(-32000)
    expect(String(out?.error?.message)).toContain('ECONNREFUSED')
    expect(String(out?.error?.message)).not.toContain('fetch failed')
  })

  it('sends no authorization header when there is no credential, which is what the anonymous tool needs', async () => {
    const requests: Array<Record<string, string>> = []
    const bridge = createBridge({
      url,
      token: null,
      fetchImpl: (async (_input, init) => {
        requests.push((init as RequestInit).headers as Record<string, string>)
        return json({ jsonrpc: '2.0', id: 1, result: {} })
      }) as typeof fetch,
    })
    await bridge({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_document' } })
    expect(requests[0]!.authorization).toBeUndefined()
  })
})

// --------------------------------------------------------------------- the loop, over bytes

let server: ReturnType<typeof createServer> | undefined
afterEach(() => {
  server?.close()
  server = undefined
})

class Frames extends Writable {
  readonly lines: string[] = []
  private buffer = ''
  override _write(chunk: Buffer, _encoding: string, done: (error?: Error | null) => void): void {
    this.buffer += chunk.toString('utf8')
    let at = this.buffer.indexOf('\n')
    while (at !== -1) {
      this.lines.push(this.buffer.slice(0, at))
      this.buffer = this.buffer.slice(at + 1)
      at = this.buffer.indexOf('\n')
    }
    done()
  }
  get trailing(): string {
    return this.buffer
  }
}

describe('serveStdio', () => {
  it('answers each request once, in one frame, with nothing else on the stream', async () => {
    const seen: string[] = []
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => (body += chunk))
      req.on('end', () => {
        const message = JSON.parse(body) as RpcMessage
        seen.push(message.method ?? '?')
        if (message.method === 'notifications/initialized') {
          res.writeHead(202).end()
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { method: message.method } }))
      })
    })
    await new Promise<void>((resolveListen) => server!.listen(0, '127.0.0.1', resolveListen))
    const port = (server.address() as AddressInfo).port

    const input = Readable.from(
      [
        `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })}\n`,
        `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
        `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`,
        '\n',
        `${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'usage' })}\n`,
      ].join(''),
    )
    const output = new Frames()
    const code = await serveStdio(createBridge({ url: `http://127.0.0.1:${port}`, token: null }), input, output)

    expect(code).toBe(0)
    // The notification is absent, the blank line is absent, and each id appears exactly once.
    expect(output.lines.map((line) => JSON.parse(line) as RpcMessage).map((frame) => frame.id)).toEqual([1, 2, 3])
    expect(output.trailing).toBe('')
    expect(seen).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'usage'])
    for (const line of output.lines) expect(line).toMatch(/^\{.*\}$/)
  })

  it('keeps two frames from interleaving when the slow request arrives first', async () => {
    const gate: Array<() => void> = []
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => (body += chunk))
      req.on('end', () => {
        const message = JSON.parse(body) as RpcMessage
        const finish = () => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { big: 'x'.repeat(64 * 1024) } }))
        if (message.id === 1) gate.push(finish)
        else finish()
      })
    })
    await new Promise<void>((resolveListen) => server!.listen(0, '127.0.0.1', resolveListen))
    const port = (server.address() as AddressInfo).port

    const output = new Frames()
    const running = serveStdio(
      createBridge({ url: `http://127.0.0.1:${port}`, token: null }),
      Readable.from([`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call' })}\n`, `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`].join('')),
      output,
    )
    await new Promise((resolveSettle) => setTimeout(resolveSettle, 50))
    gate.shift()!()
    await running

    const ids = output.lines.map((line) => (JSON.parse(line) as RpcMessage).id)
    // The second request answered first and was still written whole: ids, not halves, in either order.
    expect([...ids].sort()).toEqual([1, 2])
    for (const line of output.lines) expect(() => JSON.parse(line)).not.toThrow()
  })
})

// --------------------------------------------------------------------- the config it prints

describe('mcpConfig', () => {
  it('prefers stdio, so the token never lands in a client’s config file', () => {
    const config = mcpConfig('https://mkdwn.sh') as { preferred: string; mcpServers: { mkdwn: Record<string, unknown> }; alternative: { mcpServers: { mkdwn: Record<string, unknown> } } }
    expect(config.preferred).toBe('stdio')
    expect(config.mcpServers.mkdwn).toEqual({ command: 'mkdwn', args: ['mcp'] })
    expect(config.alternative.mcpServers.mkdwn).toEqual({ type: 'http', url: 'https://mkdwn.sh/mcp' })
  })

  it('carries a non-default origin as MKDWN_URL rather than baking it into argv', () => {
    const config = mcpConfig('http://127.0.0.1:8787') as { mcpServers: { mkdwn: { env?: Record<string, string> } } }
    expect(config.mcpServers.mkdwn.env).toEqual({ MKDWN_URL: 'http://127.0.0.1:8787' })
  })
})
