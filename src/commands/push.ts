import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { LIMITS, VISIBILITIES, prepareDocument, type DocType, type Prepared, type Visibility } from '@mkdwn/core'
import { CliError, EXIT, RefusalReported } from '../exit.js'
import { bytes as humanBytes, dedupeNotes, emit, exactBytes, fail, style, wantJson, type Note } from '../output.js'
import { readMapping, writeMapping } from '../config.js'
import type { Client } from '../client.js'

/**
 * The two commands the agent loop is built on.
 *
 * `check` runs the *same* code the server runs — `@mkdwn/core` is imported here, not
 * proxied — so the answer needs no network and spends no quota. `push` checks locally
 * before anything leaves the machine: a 422 from the API says the same thing, a round trip
 * later (docs/design.md §7.3).
 */

export interface PublishResult {
  id: string
  url: string
  md_url: string
  json_url: string
  v: number
  created: boolean
  unchanged: boolean
  title: string
  doc_type: DocType
  visibility: Visibility
  words: number
  read_min: number
  skim_min: number
  expires_at: number
  sha256: string
  warnings: Note[]
  read_paths: Array<{ minutes: number }>
  diff?: { from: number; to: number; added: number; removed: number; changed: number; unchanged: number; url: string }
  evicted: Array<{ id: string; reason: string }>
  quota: { docs: number; bytes: number; docs_left: number; bytes_left: number }
}

export interface Preview {
  dry_run: true
  file: string
  id: string
  would_create: boolean
  title: string
  doc_type: DocType
  words: number
  read_min: number
  skim_min: number
  /** Mechanical ASD-STE100 findings per 100 prose words, counted locally by the same core the server runs. */
  style_per_100w: number
  sections: number
  read_paths: number
  bytes: number
  warnings: number
  errors: number
}

export interface PushOptions {
  files: string[]
  title?: string
  type?: string
  as?: string
  visibility?: string
  paths?: string
  changes?: string
  dryRun?: boolean
  json?: boolean
}

export async function push(client: Client, options: PushOptions): Promise<number> {
  const json = wantJson(options.json)
  if (!options.files.length) {
    throw new CliError(EXIT.INVALID, 'no_file', 'No file given.', 'mkdwn push path/to/doc.md — or `cat doc.md | mkdwn push -`')
  }
  // Validated once, here, before a single byte of any request leaves the machine. A mistyped
  // visibility is an argument error, and arguing with the server about it would mean sending the
  // document first. See `visibilityArg`.
  if (options.visibility) options.visibility = visibilityArg(options.visibility)

  /*
   * Two passes, in this order, always. Preparing *every* file before committing *any* of them is what makes
   * a refusal mean "nothing happened": `push good.md huge.md` used to commit `good.md`, then throw on the
   * second file's size, and answer with `data: null` plus an error that named only the refusal. A caller
   * could not tell a clean failure from a half-published batch without running `mkdwn ls`.
   *
   * The server can still refuse the Nth document after N-1 are live, and no amount of local checking fixes
   * that — it is a network of independent writes, not a transaction. What the split does buy is honesty:
   * the loop below stops at the first failure, and because the envelope is only ever written on success,
   * exit 3 now means "this file was refused"; for a local refusal nothing landed, and for a server refusal
   * the names before it in argv are the ones that did. Both are knowable from the command itself.
   */
  const ready: PushTarget[] = []
  for (const file of options.files) ready.push(await preparePush(file, options, json))
  const results: Array<PublishResult | Preview> = []
  for (const target of ready) results.push(await commitPush(client, target, options))

  if (json) {
    // One envelope for N files: `jq -r '.data[].url'` is the whole script.
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        data: results,
        error: null,
        warnings: results.flatMap((r) => ('dry_run' in r ? [] : r.warnings)),
        meta: { version: 1 },
      })}\n`,
    )
    return EXIT.OK
  }
  for (const result of results) {
    if ('dry_run' in result) process.stdout.write(`${style.dim('would push')} ${result.file} → ${result.title} (${result.doc_type}, ${result.words} words, ${result.read_min.toFixed(1)} min, ${result.style_per_100w.toFixed(1)} style flags/100w)\n`)
    else printPush(result)
  }
  return EXIT.OK
}

/*
 * Everything that can still be refused *before* a byte leaves the machine, kept apart from `commitPush`
 * because the two halves have opposite failure properties: this one may throw and the batch is untouched,
 * while the network half cannot be taken back. Interleaving them meant `push a.md huge.md` committed `a.md`
 * and then refused on size — a refusal with a hidden side effect, which is the thing the `visibilityArg`
 * check above exists to prevent (docs/build.md §57).
 */
/*
 * `json` is the already-resolved value, never `options.json`: `wantJson` also answers true when stdout is
 * not a terminal, which is the normal case for an agent, and a refusal that printed prose there would break
 * the one consumer this CLI is written for. The caller derives it once (line 73) and threads it down.
 */
async function preparePush(file: string, options: PushOptions, json: boolean): Promise<PushTarget> {
  const source = file === '-' ? readStdin() : await readDocument(file)
  let pathFile: unknown
  if (options.paths) {
    try {
      pathFile = JSON.parse(await readFile(resolve(options.paths), 'utf8'))
    } catch (error) {
      throw new CliError(
        EXIT.INVALID,
        'bad_read_paths',
        `${options.paths} is not readable JSON: ${error instanceof Error ? error.message : 'parse failed'}`,
        'See `mkdwn docs paths` for the shape, or `mkdwn paths <id> --suggest` for a skeleton.',
      )
    }
  }

  const prepared = await prepareDocument(source, {
    ...(options.type ? { docType: options.type as DocType } : {}),
    ...(options.title ? { title: options.title } : {}),
    ...(options.visibility ? { visibility: options.visibility as Visibility } : {}),
    readPaths: pathFile,
  })

  if (prepared.oversized) {
    throw new CliError(
      EXIT.INVALID,
      'payload_too_large',
      `${display(file)} is ${exactBytes(source.length)} bytes; the limit is ${exactBytes(LIMITS.maxDocBytes)} bytes.`,
      'Split it into a decision document plus a reference document, and link the reference.',
    )
  }

  if (!prepared.ok) {
    // JSON: `reportLocalRefusal` has written the one envelope this process will emit, so throw the sentinel
    // rather than a `CliError` (which would add a second document to the same stdout). Human: report, then
    // `CliError` supplies the exit code and the dispatcher's stderr output.
    if (reportLocalRefusal(file, prepared.errors, [...prepared.lint.warnings, ...frontmatterNotes(prepared)], json)) throw new RefusalReported()
    throw new CliError(EXIT.INVALID, 'validation_failed', `${display(file)} broke ${prepared.errors.length} rule(s)`, 'Each item names a code, a line, and a fix.', prepared.errors)
  }

  return { file, source, prepared, target: await targetFor(file, options), pathFile }
}

/** A document that passed every local rule and knows which server-side document it would version. */
export interface PushTarget {
  file: string
  source: string
  prepared: Prepared
  target: string | null
  pathFile: unknown
}

/* The irreversible half: `file` has already passed every local rule, so the only failures left are the
 * server's and the network's. Takes the `PushTarget` `preparePush` built, never re-derives it. */
async function commitPush(client: Client, ready: PushTarget, options: PushOptions): Promise<PublishResult | Preview> {
  const { file, source, prepared, target, pathFile } = ready
  if (options.dryRun) {
    return {
      dry_run: true,
      file: display(file),
      id: target ?? '(new)',
      would_create: target === null,
      title: prepared.title,
      doc_type: prepared.docType,
      words: prepared.stats.words,
      read_min: prepared.stats.read_min,
      skim_min: prepared.stats.skim_min,
      style_per_100w: prepared.stats.style_flags_per_100w,
      sections: prepared.toc.length,
      read_paths: prepared.paths.paths.length,
      bytes: source.length,
      warnings: prepared.lint.warnings.length,
      errors: 0,
    }
  }

  const body = {
    markdown: prepared.markdown,
    title: prepared.title,
    type: prepared.docType,
    // Omitted unless asked for: the server keeps the current visibility on an update.
    ...(options.visibility ? { visibility: options.visibility } : {}),
    actor: agentName(),
    ...(prepared.status ? { status: prepared.status } : {}),
    ...(prepared.slug ? { slug: prepared.slug } : {}),
    ...(options.changes ? { changes: options.changes } : {}),
    ...(options.paths ? { read_paths: pathFile } : {}),
  }

  /*
   * The key is the hash of the bytes about to be sent, so a retry of *this* push — a dropped
   * connection, a timeout after the server already committed, an agent re-running a command it
   * believes failed — answers with the first push instead of rolling a version. It changes when
   * the content changes, which is what keeps a deliberate second edit from being swallowed by
   * the first answer. Server-side, byte-identical bytes already skip the version roll; this
   * covers the case where the client cannot reproduce its own bytes exactly.
   */
  const key = `sha256:${createHash('sha256').update(prepared.markdown, 'utf8').digest('hex')}`
  const reply = await client.call<PublishResult>({
    ...(target ? { method: 'PUT' as const, path: `/v1/docs/${encodeURIComponent(target)}` } : { method: 'POST' as const, path: '/v1/docs' }),
    body,
    headers: { 'idempotency-key': key },
  })

  const result = reply.data
  if (file !== '-' && result.id) {
    // Recording the mapping is the difference between "iterate on a document" and
    // "accumulate 40 URLs for one document".
    await writeMapping(file, { id: result.id, v: result.v, url: result.url, sha256: result.sha256, updated_at: Math.floor(Date.now() / 1000) })
  }
  // The server re-runs the same linter on the same bytes and echoes the same findings, so this join
  // is the second place a finding could be counted twice; `dedupeNotes` is why it is not.
  result.warnings = dedupeNotes([...prepared.lint.warnings, ...frontmatterNotes(prepared), ...reply.warnings])
  return result
}

/** `--as <id>` wins; otherwise the mapping beside the file. */
async function targetFor(file: string, options: PushOptions): Promise<string | null> {
  if (options.as) return options.as
  if (file === '-') return null
  const mapping = await readMapping(file)
  return mapping?.id ?? null
}

/*
 * The refusal for a document that broke a local rule. Human mode reports on stderr and the caller's
 * `CliError` supplies the exit code; JSON mode writes the failure envelope here and the caller does NOT
 * throw, because the dispatcher would write a second one.
 *
 * This function used to write its own hand-built envelope and *then* let the dispatcher write the
 * `CliError` envelope too, so a machine caller got two concatenated JSON documents on stdout — `JSON.parse`
 * fails on the pair with "unexpected non-whitespace character after JSON at position 1425", which is the
 * most confusing possible shape: the output is right, twice, and unparseable. That was not introduced by
 * the two-pass split; the split put me in front of it, because preparing every file before committing any
 * makes the lint refusal the path every batch push takes.
 *
 * So one envelope per process, written by one component: `fail()` here in JSON mode, `CliError` in human
 * mode. Both carry the same code and status; `fail()` keeps the findings, which is what an agent reads.
 */
function reportLocalRefusal(file: string, errors: Note[], warnings: Note[], json: boolean): boolean {
  const all = dedupeNotes([...errors, ...warnings])
  const blocking = all.filter((note) => note.severity === 'error')
  if (json) {
    // `status` and `code` match what the dispatcher's `CliError` would have produced; the difference is
    // that `fail()` also carries the findings, which is what an agent needs to fix the file.
    fail({ status: 422, code: 'validation_failed', detail: `${blocking.length} rule(s) block publishing ${display(file)}.`, hint: 'Fix every item and re-push. `mkdwn doctor --explain <code>` gives the reason and a before/after.' }, true, all)
    return true
  }
  // The count is the length of the deduped list, never a cap: every finding is printed, because an
  // author who is refused for six rules and shown three cannot fix the file in one pass.
  process.stderr.write(`${style.bad('refused')} ${display(file)} — ${blocking.length} of ${all.length} findings are blocking\n`)
  printNotes(all)
  process.stderr.write(`${style.dim('hint')}  nothing was stored; fix the errors above and re-push\n`)
  return false
}

function printPush(result: PublishResult): void {
  const verb = result.unchanged ? 'unchanged' : result.created ? 'published' : `updated v${result.v}`
  process.stdout.write(`${style.good(verb)}  ${result.title}\n`)
  process.stdout.write(`  ${style.link(result.url)}\n`)
  process.stdout.write(
    style.dim(
      `  ${result.doc_type} · ${result.words} words · ${result.read_min.toFixed(1)} min read, ${result.skim_min.toFixed(1)} min skim · ${result.visibility} · expires in ${Math.ceil(
        (result.expires_at - Date.now() / 1000) / 86_400,
      )}d\n`,
    ),
  )
  if (result.read_paths.length) process.stdout.write(style.dim(`  read paths: ${result.read_paths.map((p) => p.minutes).join(', ')} min\n`))
  if (result.diff) process.stdout.write(style.dim(`  diff v${result.diff.from}→v${result.diff.to}: +${result.diff.added} ~${result.diff.changed} −${result.diff.removed}\n`))
  if (result.evicted.length) {
    process.stderr.write(`${style.warn('evicted to fit quota')} ${result.evicted.map((e) => e.id).join(', ')} ${style.dim('— oldest first; see `mkdwn usage`')}\n`)
  }
  printNotes(result.warnings)
  if (result.unchanged) process.stdout.write(style.dim('  identical bytes: no new version, and the expiry did not move\n'))
  process.stdout.write(style.dim(`  ${humanBytes(result.quota.bytes)} used, ${result.quota.docs_left} document slots left\n`))
}

export function printNotes(notes: Note[]): void {
  for (const note of notes) {
    const mark = note.severity === 'error' ? style.bad('error') : style.warn('warn ')
    const where = note.line ? `:${note.line}` : ''
    const measured = note.found !== undefined && note.expected !== undefined ? ` (found ${note.found}, allowed ${note.expected})` : ''
    process.stderr.write(`  ${mark} ${note.code}${where}${measured} — ${note.hint ?? note.message}\n`)
  }
}

export async function check(options: { files: string[]; type?: string; rules?: string; json?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  const only = options.rules?.split(',').map((code) => code.trim()) ?? null
  const aggregated: Note[] = []
  let refused = 0
  let counted = 0

  for (const file of options.files.length ? options.files : ['-']) {
    const source = file === '-' ? readStdin() : await readDocument(file)
    const prepared = await prepareDocument(source, { ...(options.type ? { docType: options.type as DocType } : {}) })
    counted++
    const notes = dedupeNotes([...prepared.errors, ...prepared.lint.warnings, ...frontmatterNotes(prepared)]).filter((note) => !only || only.includes(note.code))
    aggregated.push(...notes.map((note) => ({ ...note, message: `${display(file)}: ${note.message}` })))
    if (prepared.errors.length) refused++

    if (!json) {
      const verdict = prepared.ok ? style.good('ok    ') : style.bad('refused')
      process.stdout.write(
        `${verdict} ${display(file)}  ${style.dim(
          `${prepared.docType} · ${prepared.stats.words} words · ${prepared.stats.read_min.toFixed(1)} min read, ${prepared.stats.skim_min.toFixed(1)} min skim · ${prepared.stats.style_flags_per_100w.toFixed(1)} style flags/100w · ${prepared.toc.length} sections`,
        )}\n`,
      )
      printNotes(notes)
      if (prepared.ok && !prepared.paths.paths.length && prepared.paths.suggested.length) {
        process.stderr.write(style.dim(`  suggestion: ${prepared.paths.suggested.map((p) => `${p.minutes}min/${p.kind}`).join(', ')} — pass --paths to store one\n`))
      }
    }
  }

  const errors = aggregated.filter((note) => note.severity === 'error')
  if (json) {
    process.stdout.write(
      `${JSON.stringify({
        ok: refused === 0,
        data: { files: counted, errors: errors.length, warnings: aggregated.length - errors.length },
        error: refused
          ? {
              status: 422,
              code: 'validation_failed',
              detail: `${refused} of ${counted} file(s) break a rule`,
              hint: 'Each item names a code, a line, and a fix. `mkdwn doctor --explain <code>` gives the reason.',
              errors,
            }
          : null,
        warnings: aggregated,
        meta: { version: 1 },
      })}\n`,
    )
  } else if (options.files.length > 1) {
    process.stdout.write(`${refused ? style.bad(`${refused} refused`) : style.good('all ok')} of ${counted} file(s)\n`)
  }
  return refused ? EXIT.INVALID : EXIT.OK
}

// --------------------------------------------------------------------------------- util

/**
 * The sentences `prepareDocument` collected about the frontmatter block, as findings.
 *
 * They are not lint rules, and they are not stored in the page metadata either — a reader has no
 * business seeing an author's typo — so nothing printed them until this existed. The one that
 * matters is `visibility: pulbic`, which the pipeline normalizes to private and then says so
 * (docs/build.md §45); the CLI is the channel where "says so" reaches the person who typed it.
 */
function frontmatterNotes(prepared: { frontmatterWarnings: string[] }): Note[] {
  return prepared.frontmatterWarnings.map((message) => ({ code: 'frontmatter', severity: 'warn', message }))
}

/**
 * `--visibility` is a deliberate act in a command line, so a value outside the enum is refused
 * rather than normalized — and refused locally, before the document is sent anywhere.
 *
 * The asymmetry with frontmatter is the point, and it is written down where the normalizer lives
 * (`packages/core/src/document.ts`, `visibilityOf`): frontmatter sits in prose, where a typo on a
 * metadata line is cheap to warn about and expensive to refuse; an argument is the author's own
 * hand on the lever. The direction that used to be dangerous here was not a leak — `visibilityOf`
 * falls back to `private`, which is safe — it was an author typing `pulbic`, seeing exit 0, and
 * believing a document was published that nobody could read. (docs/build.md §45)
 */
function visibilityArg(value: string): Visibility {
  const wanted = value.trim().toLowerCase()
  if (!(VISIBILITIES as readonly string[]).includes(wanted)) {
    throw new CliError(
      EXIT.INVALID,
      'invalid_visibility',
      `--visibility "${value}" is not a visibility.`,
      `Use one of: ${VISIBILITIES.join(', ')}. To change a document that is already stored: mkdwn share <id> <visibility>.`,
    )
  }
  return wanted as Visibility
}

function readStdin(): string {
  // Reached only when the caller passed `-`; a blocking read of fd 0 is the intent.
  try {
    return readFileSync(0, 'utf8')
  } catch (error) {
    throw new CliError(EXIT.INVALID, 'stdin_unreadable', `Cannot read stdin: ${error instanceof Error ? error.message : 'unknown'}`, 'Pipe the document in, or name a file.')
  }
}

async function readDocument(file: string): Promise<string> {
  const path = resolve(file)
  const info = await stat(path).catch(() => null)
  if (!info) throw new CliError(EXIT.INVALID, 'no_such_file', `${display(file)} does not exist.`, 'Pass a path relative to the current directory.')
  // Refuse on the file's size, before reading and before linting: a 60 MB markdown is a
  // mistake, and linting it would be the expensive way to say so.
  if (info.size > LIMITS.maxDocBytes) {
    throw new CliError(
      EXIT.INVALID,
      'payload_too_large',
      `${display(file)} is ${exactBytes(info.size)} bytes; the limit is ${exactBytes(LIMITS.maxDocBytes)} bytes.`,
      'Split it into a decision document plus a reference document, and link the reference.',
    )
  }
  return readFile(path, 'utf8')
}

const display = (file: string): string => (file === '-' ? '(stdin)' : basename(file))

/** Which harness pushed this, when it is willing to say so. Stored on the version row. */
function agentName(): string {
  const hint = process.env.MKDWN_AGENT ?? ''
  return hint ? `agent:${hint.slice(0, 30)}` : 'cli'
}
