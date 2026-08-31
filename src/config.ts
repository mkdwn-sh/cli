import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { note } from './output.js'

/**
 * Where the CLI keeps its secrets and its local state.
 *
 * Precedence (docs/design.md §11.2): `MKDWN_TOKEN` beats the OS keychain, which beats a
 * `0600` file. The file fallback is documented and announced on stderr — a silent downgrade
 * from "keychain" to "plaintext" is exactly the kind of thing an agent cannot notice later.
 */

export const SERVICE = 'mkdwn.sh'

export interface Credential {
  url: string
  token: string
  login?: string
  saved_at?: string
}

export interface Settings {
  url: string
  token: string | null
  tokenSource: string
  json: boolean
}

export function defaultUrl(): string {
  return (process.env.MKDWN_URL ?? 'https://mkdwn.sh').replace(/\/+$/, '')
}

export function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config')
  return join(base, 'mkdwn')
}

function credentialFile(): string {
  return join(configDir(), 'credentials.json')
}

/** The device-flow state (device_code + expiry), which is not a secret but is transient. */
function pendingFile(): string {
  return join(configDir(), 'pending.json')
}

// ------------------------------------------------------------------------ keychain probe

type Ring = 'darwin' | 'linux' | null

function ring(): Ring {
  if (process.platform === 'darwin') return 'darwin'
  // libsecret's CLI is the only portable way in on Linux; absent it, the file is the answer.
  return process.env.XDG_DATA_DIRS || process.platform === 'linux' ? 'linux' : null
}

function run(command: string, args: string[], stdin?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolveRun) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += String(chunk)))
    child.stderr.on('data', (chunk) => (stderr += String(chunk)))
    child.on('error', () => resolveRun({ code: -1, stdout: '', stderr: 'unavailable' }))
    child.on('close', (code) => resolveRun({ code: code ?? -1, stdout, stderr }))
    if (stdin === undefined) child.stdin.end()
    else {
      child.stdin.end(stdin)
    }
  })
}

async function ringRead(kind: Ring, account: string): Promise<string | null> {
  if (kind === 'darwin') {
    const out = await run('security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w'])
    return out.code === 0 ? out.stdout.trim() : null
  }
  if (kind === 'linux') {
    const out = await run('secret-tool', ['lookup', 'service', SERVICE, 'account', account])
    return out.code === 0 && out.stdout.trim() ? out.stdout.trim() : null
  }
  return null
}

async function ringWrite(kind: Ring, account: string, secret: string): Promise<boolean> {
  if (kind === 'darwin') {
    // `add-generic-password -U` replaces an existing item; there is no separate upsert.
    const out = await run('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', account, '-w', secret])
    return out.code === 0
  }
  if (kind === 'linux') {
    const out = await run('secret-tool', ['store', '--label', `${SERVICE} ${account}`, 'service', SERVICE, 'account', account], secret)
    return out.code === 0
  }
  return false
}

async function ringErase(kind: Ring, account: string): Promise<void> {
  if (kind === 'darwin') await run('security', ['delete-generic-password', '-s', SERVICE, '-a', account])
  else if (kind === 'linux') await run('secret-tool', ['clear', 'service', SERVICE, 'account', account])
}

// ------------------------------------------------------------------------------ storage

const accountFor = (url: string): string => new URL(url).host

export async function loadCredential(url: string): Promise<Credential | null> {
  const fromEnv = process.env.MKDWN_TOKEN?.trim()
  if (fromEnv) return { url, token: fromEnv, login: undefined, saved_at: undefined }

  const kind = ring()
  const account = accountFor(url)
  if (kind) {
    const secret = await ringRead(kind, account)
    if (secret) return { url, token: secret }
  }
  const store = await readStore()
  const saved = store[account]
  if (saved?.token) {
    if (!kind) note(`token read from ${credentialFile()} (no OS keychain reachable here)`)
    return { url, token: saved.token, login: saved.login, saved_at: saved.saved_at }
  }
  return null
}

/** Returns the source actually used, so `whoami` can be honest about it. */
export async function saveCredential(credential: Credential): Promise<string> {
  if (process.env.MKDWN_TOKEN) {
    note('MKDWN_TOKEN is set: the token was not written to disk, and the env value wins')
    return 'environment'
  }
  const account = accountFor(credential.url)
  const kind = ring()
  if (kind && (await ringWrite(kind, account, credential.token))) {
    await forgetFileEntry(account)
    return kind === 'darwin' ? 'keychain' : 'keyring'
  }
  const path = credentialFile()
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const store = await readStore()
  store[account] = { token: credential.token, login: credential.login, saved_at: new Date().toISOString() }
  // Write-then-rename: a crash must not leave a half-written credential file.
  const temp = `${path}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 })
  await rename(temp, path)
  const info = await stat(path)
  if ((info.mode & 0o077) !== 0) await writeFile(path, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 })
  if (kind) note('OS keychain rejected the write; stored in the credential file instead')
  return 'file'
}

export async function clearCredential(url: string): Promise<void> {
  const account = accountFor(url)
  const kind = ring()
  if (kind) await ringErase(kind, account)
  await forgetFileEntry(account)
}

type Store = Record<string, { token: string; login?: string; saved_at?: string }>

async function readStore(): Promise<Store> {
  try {
    const raw = await readFile(credentialFile(), 'utf8')
    const parsed = JSON.parse(raw) as Store
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

async function forgetFileEntry(account: string): Promise<void> {
  const store = await readStore()
  if (!store[account]) return
  delete store[account]
  try {
    const path = credentialFile()
    await writeFile(path, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 })
    await unlink(`${path}.old`).catch(() => undefined)
  } catch {
    // Nothing to clean if the file could not be rewritten; the keychain copy is gone.
  }
}

export async function savePending(value: unknown): Promise<void> {
  const path = pendingFile()
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(path, JSON.stringify(value), { mode: 0o600 })
}

export async function readPending(): Promise<Record<string, string> | null> {
  try {
    return JSON.parse(await readFile(pendingFile(), 'utf8')) as Record<string, string>
  } catch {
    return null
  }
}

export async function clearPending(): Promise<void> {
  await unlink(pendingFile()).catch(() => undefined)
}

// ------------------------------------------------------------------- local id mapping

export interface MappingEntry {
  id: string
  v: number
  url: string
  sha256: string
  updated_at: number
}

/**
 * `.mkdwn.json` beside the file is what makes "push the same file again" mean "new version
 * of the same document". Without it, the iterate-with-an-agent loop mints a new URL every
 * time, which is the failure that would make the whole tool useless in practice.
 */
export async function readMapping(file: string): Promise<MappingEntry | null> {
  const directory = dirname(resolve(file))
  const key = relative(directory, resolve(file)).replace(/\\/g, '/')
  for (const start of [directory, process.cwd()]) {
    const path = join(start, '.mkdwn.json')
    try {
      const raw = JSON.parse(await readFile(path, 'utf8')) as { docs?: Record<string, MappingEntry> }
      const entry = raw.docs?.[key] ?? raw.docs?.[resolve(file)]
      if (entry?.id) return entry
    } catch {
      // no mapping here; keep walking
    }
  }
  return null
}

export async function writeMapping(file: string, entry: MappingEntry): Promise<void> {
  const directory = dirname(resolve(file))
  const path = join(directory, '.mkdwn.json')
  const key = relative(directory, resolve(file)).replace(/\\/g, '/')
  let raw: { docs?: Record<string, MappingEntry> } = {}
  try {
    raw = JSON.parse(await readFile(path, 'utf8')) as typeof raw
  } catch {
    raw = {}
  }
  raw.docs = { ...(raw.docs ?? {}), [key]: entry }
  await writeFile(path, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 })
}
