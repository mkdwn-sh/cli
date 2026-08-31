import { EXIT, type ExitCode } from './exit.js'

/**
 * Output discipline (docs/design.md §11.2): data on stdout, diagnostics on stderr, JSON by
 * default when nobody is watching. An agent piping `mkdwn ls` into `jq` must never have to
 * strip a spinner, and a human must not get a JSON wall.
 */

export interface Envelope<T> {
  ok: boolean
  data: T | null
  error: Problem | null
  warnings: Note[]
  meta: { version: number; server?: string } & Record<string, unknown>
}

export interface Problem {
  type?: string
  title?: string
  status: number
  detail: string
  code: string
  hint?: string
  errors?: Note[]
  retry_after?: number
}

export interface Note {
  code: string
  severity: 'error' | 'warn'
  message: string
  line?: number
  found?: number
  expected?: number
  hint?: string
}

const tty = process.stdout.isTTY === true && process.env.TERM !== 'dumb'
const colorOn = tty && process.env.NO_COLOR === undefined && process.env.MKDWN_NO_COLOR === undefined

/** `--json` is opt-in on a TTY, automatic when stdout is a pipe. */
export function wantJson(flag: boolean | undefined): boolean {
  if (flag === true) return true
  if (flag === false) return false
  if (process.env.MKDWN_JSON) return true
  if (process.env.NO_COLOR) return true
  return !tty
}

export const style = {
  dim: (text: string): string => (colorOn ? `\u001b[2m${text}\u001b[22m` : text),
  bold: (text: string): string => (colorOn ? `\u001b[1m${text}\u001b[22m` : text),
  warn: (text: string): string => (colorOn ? `\u001b[33m${text}\u001b[39m` : text),
  bad: (text: string): string => (colorOn ? `\u001b[31m${text}\u001b[39m` : text),
  good: (text: string): string => (colorOn ? `\u001b[32m${text}\u001b[39m` : text),
  link: (text: string): string => (colorOn ? `\u001b[4m${text}\u001b[24m` : text),
}

/** Data on stdout, diagnostics on stderr; returns the exit code so callers stay one line. */
export function emit<T>(
  data: T,
  options: { json: boolean; human: () => void; warnings?: Note[]; meta?: Record<string, string | number | null> },
): number {
  if (options.json) {
    const envelope: Envelope<T> = {
      ok: true,
      data,
      error: null,
      warnings: options.warnings ?? [],
      meta: { version: 1, ...(options.meta ?? {}) },
    }
    process.stdout.write(`${JSON.stringify(envelope)}\n`)
  } else {
    options.human()
    for (const warning of options.warnings ?? []) {
      process.stderr.write(`${style.warn(`warn ${warning.code}`)}${warning.line ? `:${warning.line}` : ''} — ${warning.hint ?? warning.message}\n`)
    }
  }
  return 0
}

/**
 * The failure envelope, printed exactly once. `errors` is the per-rule list: dropping it
 * here would leave an agent with "1 rule blocks this" and no way to find out which one
 * without opening the file and guessing.
 */
export function fail(error: Problem | { status?: number; code: string; detail: string; hint?: string }, json: boolean, errors: Note[] = []): void {
  const envelope: Envelope<null> = {
    ok: false,
    data: null,
    error: {
      /*
       * `status` is an HTTP status, and a local refusal (`need_a_directory`, `missing_id`, a linter
       * error) has none. It used to be written as `0`, which a machine reads as a fact about a
       * response rather than as "unknown" — so the field is present only when something actually
       * answered: the server's own status, forwarded by the error handler.
       */
      ...(error.status ? { status: error.status } : {}),
      detail: error.detail,
      code: error.code,
      ...(error.hint ? { hint: error.hint } : {}),
      ...(errors.length ? { errors } : {}),
    } as Problem,
    warnings: errors.filter((note) => note.severity === 'warn'),
    meta: { version: 1 },
  }
  if (json) {
    process.stdout.write(`${JSON.stringify(envelope)}\n`)
    return
  }
  process.stderr.write(`${style.bad(error.code)} — ${error.detail}\n`)
  if ('hint' in error && error.hint) process.stderr.write(`  ${style.dim(error.hint)}\n`)
  for (const note of errors) {
    process.stderr.write(`  ${note.severity === 'error' ? style.bad('error') : style.warn('warn ')} ${note.code}${note.line ? `:${note.line}` : ''} — ${note.hint ?? note.message}\n`)
  }
}

/**
 * Every finding about one document, in the order an author should read them: blockers first, then
 * everything else, with a finding counted once.
 *
 * This exists because `lint()` answers with *all* its findings in `warnings` and the blocking
 * subset again in `errors`, and `prepareDocument` adds the read-path findings on top of that. A
 * caller that joins those lists — which is what every refusal envelope in this CLI does — therefore
 * reported each blocking rule twice: `mkdwn check` said `data.errors: 6` for the three rules in the
 * shipped proposal template, and an agent iterating `error.errors[]` spent a turn "fixing" a line it
 * had already fixed. The key is (code, line, message) rather than the code alone because two
 * `link_unresolved` findings on two lines really are two findings.
 *
 * Same input, same count, wherever it is called from: the alternative was three hand-rolled joins
 * that each drifted. (docs/build.md §45)
 */
export function dedupeNotes(notes: Note[]): Note[] {
  const seen = new Set<string>()
  return notes.filter((note) => {
    const key = `${note.code}\u0000${note.line ?? ''}\u0000${note.message}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Progress goes to stderr, always, even in JSON mode. `--quiet` is the mute button. */
export function note(message: string): void {
  if (process.env.MKDWN_QUIET) return
  process.stderr.write(`${style.dim(message)}\n`)
}

export function die(exit: ExitCode, code: string, message: string, hint?: string, json = false): never {
  fail({ code, detail: message, hint }, json)
  process.exit(exit)
}

/** Seconds to wait before retry n, with full jitter so a fleet does not resync. */
export function backoffMs(attempt: number, retryAfter?: number): number {
  if (retryAfter && retryAfter > 0) return Math.min(30_000, retryAfter * 1000)
  const base = Math.min(4000, 250 * 2 ** attempt)
  return Math.round(base / 2 + Math.random() * (base / 2))
}

export function table(rows: Array<Record<string, string | number | null | undefined>>, columns: string[]): string {
  if (!rows.length) return ''
  const widths: Record<string, number> = {}
  for (const column of columns) {
    widths[column] = Math.max(column.length, ...rows.map((row) => String(row[column] ?? '').length))
  }
  const header = columns.map((column) => style.dim(column.padEnd(widths[column] ?? column.length))).join('  ')
  return [header, ...rows.map((row) => columns.map((column) => String(row[column] ?? '').padEnd(widths[column] ?? column.length)).join('  '))].join('\n')
}

/** `12m`, `3h 12m`, `6d 3h` — the same shape the reader page shows. */
export function left(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  const d = Math.floor(safe / 86400)
  const h = Math.floor((safe % 86400) / 3600)
  const m = Math.floor((safe % 3600) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

/**
 * Exact, thousands-separated bytes, for a refusal that has to be actionable.
 *
 * `bytes()` rounds to one decimal, which is right for a quota line and wrong for a limit: a document
 * one byte over 5 MiB was refused with "is 5.0 MiB; the limit is 5 MB", and the author had no way to
 * tell how much to cut (or whether the check was simply broken). The people who meet this message are
 * the ones who sized their file to the stated cap, so the message must show the arithmetic.
 */
export function exactBytes(size: number): string {
  return size.toLocaleString('en-US')
}

export function bytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`
  return `${(size / 1024 / 1024).toFixed(1)} MiB`
}
