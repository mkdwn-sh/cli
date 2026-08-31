import { spawn } from 'node:child_process'
import { CliError, EXIT } from '../exit.js'
import { emit, style, wantJson, type Note } from '../output.js'
import { clearCredential, defaultUrl, saveCredential } from '../config.js'
import { Client } from '../client.js'

/**
 * Sign-in. mkdwn is its own authorization server, so the CLI never opens a provider page
 * and never handles a password: it asks us for a code, a human approves it in a browser,
 * and we hand back a bearer token (RFC 8628, docs/design.md §3.2).
 */

interface DeviceCode {
  device_code: string
  user_code: string
  verification_uri: string
  verification_uri_complete: string
  expires_in: number
  interval: number
}

interface TokenReply {
  token: string
  token_type: string
  scopes: string[]
  expires_in: number | null
}

interface Me {
  id: string
  login: string
  provider: string
  scopes: string[]
  docs: number
  bytes: number
}

export interface LoginOptions {
  noBrowser?: boolean
  token?: string
  url?: string
  json?: boolean
}

export async function login(client: Client, options: LoginOptions): Promise<number> {
  const json = wantJson(options.json)

  if (options.token) {
    const probe = new Client(client.url, options.token, 'mkdwn-cli/token')
    const me = await probe.call<Me>({ path: '/v1/me', anonymous: true }).catch(() => null)
    if (!me) {
      throw new CliError(
        EXIT.AUTH,
        'token_rejected',
        'That token was refused by the server.',
        `Check it against ${client.url}/settings/tokens; tokens are shown once. Nothing you had stored was touched.`,
      )
    }
    const saved = await saveCredential({ url: client.url, token: options.token, login: me.data.login })
    return emit(
      { ok: true, login: me.data.login, stored_in: saved, url: client.url },
      { json, warnings: [], human: () => process.stdout.write(`${style.good('signed in')} as @${me.data.login} (token stored in ${saved})\n`) },
    )
  }

  const grant = await client.call<DeviceCode>({ path: '/v1/device/code', method: 'POST', anonymous: true })
  const code = grant.data

  // Two lines the human actually reads, on stderr, even in JSON mode.
  process.stderr.write(`\n  Your one-time code:  ${style.bold(code.user_code)}\n  Open:              ${style.link(code.verification_uri)}\n\n`)
  if (!options.noBrowser && process.stdout.isTTY) await openBrowser(code.verification_uri_complete)
  else process.stderr.write(`  (no browser opened; paste the URL yourself)\n\n`)

  // Agents parse this. Emitting it as the first JSON line makes `login` usable in a
  // pipeline: read the pending event, surface the URL, keep reading for the result.
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ ok: true, data: { stage: 'pending', ...code }, error: null, warnings: [], meta: { version: 1 } })}\n`,
    )
  }

  let interval = Math.max(2, code.interval)
  const deadline = Date.now() + code.expires_in * 1000
  while (Date.now() < deadline) {
    await sleep(interval * 1000)
    const attempt = await poll(client, code.device_code)
    if (attempt.ok) {
      const saved = await saveCredential({ url: client.url, token: attempt.data.token })
      const me = await new Client(client.url, attempt.data.token, 'mkdwn-cli').call<Me>({ path: '/v1/me', anonymous: true }).catch(() => null)
      process.stderr.write(`  ${style.good('welcome.')} token stored in ${saved}\n`)
      return emit(
        { stage: 'token', login: me?.data.login ?? null, stored_in: saved, scopes: attempt.data.scopes, url: client.url },
        {
          json,
          warnings: [] as Note[],
          human: () =>
            process.stdout.write(
              `Signed in as @${me?.data.login ?? 'unknown'} at ${client.url}. ${me?.data.docs ?? 0} documents, ${((me?.data.bytes ?? 0) / 1_048_576).toFixed(1)} MB used.\n`,
            ),
        },
      )
    }
    // Two codes from the token endpoint mean "not yet", not "failed" (RFC 8628 §3.5).
    if (attempt.code === 'authorization_pending') continue
    if (attempt.code === 'slow_down') {
      interval = Math.min(60, interval + Number(attempt.retryAfter ?? 5))
      continue
    }
    if (attempt.code === 'access_denied') {
      throw new CliError(EXIT.AUTH, 'access_denied', 'The login was denied in the browser.', 'Run `mkdwn login` again when you are at a browser.')
    }
    if (attempt.code === 'expired_token') {
      throw new CliError(EXIT.AUTH, 'expired_token', 'The code expired before anybody approved it.', 'Codes last ten minutes. Run `mkdwn login` again.')
    }
    throw new CliError(EXIT.AUTH, attempt.code, attempt.detail, attempt.hint)
  }
  throw new CliError(EXIT.AUTH, 'expired_token', 'Nobody approved the device in ten minutes.', 'Run `mkdwn login`, then open the printed URL within the minute.')
}

type PollOutcome = { ok: true; data: TokenReply } | { ok: false; code: string; detail: string; hint?: string; retryAfter?: number }

/** The token endpoint answers 400 while a human has not clicked; that is not an error. */
async function poll(client: Client, deviceCode: string): Promise<PollOutcome> {
  try {
    const reply = await client.call<TokenReply>({
      path: '/v1/device/token',
      // Deliberately without the stored token: the grant is single-use, and a credential
      // sitting in the keyring must not let a second device redeem it.
      private: true,
      method: 'POST',
      anonymous: true,
      form: { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: deviceCode },
    })
    return { ok: true, data: reply.data }
  } catch (error) {
    if (error instanceof CliError) {
      const problem = error.detail as { retry_after?: number } | null
      return {
        ok: false,
        code: error.code,
        detail: error.message,
        ...(error.hint ? { hint: error.hint } : {}),
        ...(problem?.retry_after ? { retryAfter: problem.retry_after } : {}),
      }
    }
    throw error
  }
}

export async function whoami(client: Client, options: { json?: boolean; url?: string }): Promise<number> {
  const json = wantJson(options.json)
  const me = await client.call<Me & { avatar_url: string | null; created_at: number }>({ path: '/v1/me' })
  const usage = await client.call<{ docs: number; bytes: number; docs_left: number; bytes_left: number }>({ path: '/v1/usage' }).catch(() => null)
  const source = process.env.MKDWN_TOKEN ? 'MKDWN_TOKEN (environment)' : `stored token for ${new URL(client.url).host}`
  return emit(
    { ...me.data, url: client.url, token_from: source, usage: usage?.data ?? null },
    {
      json,
      human: () =>
        process.stdout.write(
          `@${me.data.login}  (${me.data.provider})  ${me.data.scopes.join(', ')}\n` +
            `  server  ${client.url}\n` +
            `  token   ${source}\n` +
            `  used    ${me.data.docs} documents, ${(me.data.bytes / 1_048_576).toFixed(1)} MB` +
            (usage?.data ? ` — ${usage.data.docs_left} left` : '') +
            '\n',
        ),
    },
  )
}

export async function logout(client: Client, options: { json?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  await clearCredential(client.url)
  return emit({ logged_out: true, url: client.url }, {
    json,
    human: () => process.stdout.write('Removed the stored token. Minted tokens stay valid until revoked at /settings/tokens.\n'),
  })
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

/** Best effort, silent failure: the URL is printed either way. */
async function openBrowser(url: string): Promise<void> {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open'
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
  await new Promise<void>((done) => {
    try {
      const child = spawn(command, args, { stdio: 'ignore', detached: true })
      child.on('error', () => done())
      child.unref()
      setTimeout(done, 400)
    } catch {
      done()
    }
  })
}
