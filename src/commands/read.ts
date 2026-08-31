import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { unifiedDiff } from '@mkdwn/core'
import { CliError, EXIT } from '../exit.js'
import { emit, left, style, table, wantJson, type Note } from '../output.js'
import type { Client } from '../client.js'

/**
 * Reading your own corpus. Public reads never need the CLI — that is what the link is for —
 * so everything here is authenticated and about *your* documents.
 */

interface DocRow {
  id: string
  title: string
  doc_type: string
  visibility: string
  words: number
  read_min: number
  v: number
  has_read_paths: boolean
  created_at: number
  updated_at: number
  expires_at: number
  seconds_left: number
  url: string
}

interface ListReply {
  docs: DocRow[]
  count: number
  query?: string
  /** `<updated_at>:<id>` today, and opaque by intent: a client passes it back, it does not parse it. */
  next_cursor?: string | number | null
}

interface MetaReply {
  id: string
  title: string
  v: number
  links?: { self: string; md: string; json: string }
  versions: Array<{ v: number; created_at: number; words: number; summary: string | null }>
  read_paths?: Array<{ minutes: number; kind: string; sections: unknown[] }>
  toc?: Array<{ anchor: string; title: string; level: number; estimate_min: number }>
  stats?: { words: number; read_min: number; skim_min: number }
}

export async function ls(client: Client, options: { query?: string; type?: string; limit?: string; before?: string; json?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  const reply = await client.call<ListReply>({
    path: '/v1/docs',
    query: {
      ...(options.query ? { q: options.query } : {}),
      ...(options.type ? { type: options.type } : {}),
      ...(options.limit ? { limit: options.limit } : {}),
      ...(options.before ? { before: options.before } : {}),
    },
  })
  const docs = reply.data.docs ?? []
  emit(docs, {
    json,
    warnings: [] as Note[],
    /*
     * Paging has to be drivable from machine output. The endpoint returns `{docs, count,
     * next_cursor}`; the CLI emitted only `docs`, and the `more: mkdwn ls --before <cursor>` line that
     * carries the value is printed in human mode — so a caller on `--json` could never continue a
     * listing it had started, which is what `--before` is *for* (read.ts:94 records that this hint once
     * named a flag that did not exist). It goes in `meta`, not `data`: `data` is the rows, and
     * "data is an array of rows" is an asserted contract that reshaping to an object would break.
     */
    ...(reply.data.next_cursor ? { meta: { next_cursor: reply.data.next_cursor } } : {}),
    human: () => {
      if (!docs.length) {
        process.stdout.write(options.query ? `nothing matched "${options.query}"\n` : 'no documents yet — mkdwn push file.md\n')
        return
      }
      process.stdout.write(
        `${table(
          docs.map((doc) => ({
            id: doc.id,
            title: doc.title.length > 44 ? `${doc.title.slice(0, 43)}…` : doc.title,
            type: doc.doc_type,
            vis: doc.visibility.slice(0, 4),
            v: `v${doc.v}`,
            words: String(doc.words),
            min: doc.read_min.toFixed(1),
            paths: doc.has_read_paths ? 'yes' : '-',
            left: left(doc.seconds_left),
          })),
          ['id', 'title', 'type', 'vis', 'v', 'words', 'min', 'paths', 'left'],
        )}\n`,
      )
      process.stdout.write(style.dim(`${docs.length} document(s)${options.query ? ` matching "${options.query}"` : ''} · the oldest is the first to be evicted\n`))
    },
  })

  /*
   * The hint used to print `mkdwn ls --before <cursor>` for a flag that did not exist, so the only
   * documented way to continue a listing exited 3 with `unknown_flag`. Either the sentence is true or
   * the flag exists; the flag exists now, and the cursor it echoes is the composite one the endpoint
   * emits (docs/api: `next_cursor` carries the tie-break that makes paging total).
   */
  if (reply.data.next_cursor && !json) process.stdout.write(style.dim(`  more: mkdwn ls --before ${reply.data.next_cursor}\n`))
  return EXIT.OK
}

export async function view(client: Client, id: string, options: { v?: string; meta?: boolean; json?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  if (options.meta) {
    const meta = await client.call<MetaReply>({ path: `/v1/docs/${encodeURIComponent(id)}` })
    return emit(meta.data, {
      json,
      human: () => {
        const doc = meta.data
        process.stdout.write(`${style.bold(doc.title)}  ${style.dim(`${doc.id} · latest v${doc.v}`)}\n`)
        for (const version of doc.versions.slice().reverse().slice(0, 10)) {
          const when = new Date(version.created_at * 1000).toISOString().slice(0, 16).replace('T', ' ')
          process.stdout.write(`  ${`v${version.v}`.padStart(3)}  ${when}  ${String(version.words).padStart(5)} words  ${version.summary ?? ''}\n`)
        }
        if (doc.read_paths?.length) {
          process.stdout.write(style.dim(`  read paths: ${doc.read_paths.map((p) => `${p.minutes}min (${p.kind}, ${p.sections.length} steps)`).join(', ')}\n`))
        }
      },
    })
  }
  const text = await source(client, id, options.v)
  if (json) process.stdout.write(`${JSON.stringify({ ok: true, data: { id, source: text }, error: null, warnings: [], meta: { version: 1 } })}\n`)
  else process.stdout.write(text.endsWith('\n') ? text : `${text}\n`)
  return EXIT.OK
}

export async function open(client: Client, id: string, options: { print?: boolean; json?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  const meta = await client.call<MetaReply>({ path: `/v1/docs/${encodeURIComponent(id)}` })
  const url = meta.data.links?.self ?? `${client.url}/d/${meta.data.id}`
  const tty = process.stdout.isTTY === true
  if (tty && !options.print) await spawnOpen(url)
  return emit({ id: meta.data.id, url, opened: tty && !options.print }, {
    json,
    human: () => {
      process.stdout.write(`${url}\n`)
      if (!tty) process.stdout.write(style.dim('  (not opened: stdout is not a terminal; use --print to silence this)\n'))
    },
  })
}

export async function diff(client: Client, id: string, options: { from?: string; to?: string; json?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  const meta = await client.call<MetaReply>({ path: `/v1/docs/${encodeURIComponent(id)}` })
  const to = Number(options.to ?? meta.data.v)
  const from = Number(options.from ?? to - 1)
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 1 || to <= from) {
    throw new CliError(
      EXIT.INVALID,
      'bad_version_pair',
      `Need 1 <= from < to; got --from ${options.from ?? '(auto)'} --to ${options.to ?? meta.data.v}.`,
      `Versions kept: ${meta.data.versions.map((v) => `v${v.v}`).join(', ')}`,
    )
  }
  const before = await source(client, id, String(from))
  const after = await source(client, id, String(to))
  const patch = unifiedDiff(before, after, { from: `${id}/v${from}`, to: `${id}/v${to}` })
  const changed = patch.split('\n').filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---)/.test(line))

  if (json) {
    // The stored block diff is the machine-facing view; the patch is for humans.
    const blocks = await client.call<unknown>({ path: `/d/${encodeURIComponent(id)}/diff`, query: { from, to } }).catch(() => null)
    return emit({ id, from, to, added: changed.filter((l) => l.startsWith('+')).length, removed: changed.filter((l) => l.startsWith('-')).length, unified: patch, blocks: blocks?.data ?? null }, {
      json,
      human: () => process.stdout.write(patch),
    })
  }
  process.stdout.write(patch.endsWith('\n') ? patch : `${patch}\n`)
  return EXIT.OK
}

/**
 * `mkdwn paths <id> --suggest` prints the skeleton core measured from the document, so the
 * agent edits something true instead of inventing anchors. `mkdwn paths <id> paths.json`
 * stores them: the server re-checks every minute against the document and refuses a lie.
 */
export async function paths(client: Client, id: string, options: { suggest?: boolean; file?: string; json?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  const stored = await client.call<{ read_paths: Array<{ minutes: number }>; suggested?: unknown[] }>({ path: `/v1/docs/${encodeURIComponent(id)}/paths` })

  if (options.suggest || !options.file) {
    // Always JSON: this output is for editing or piping, never for reading.
    process.stdout.write(`${JSON.stringify({ ok: true, data: { id, stored: stored.data.read_paths, suggested: stored.data.suggested ?? [] }, error: null, warnings: [], meta: { version: 1 } })}\n`)
    if (!json && !stored.data.suggested?.length) process.stderr.write(style.dim('  no suggestion available; the document may have too few sections\n'))
    return EXIT.OK
  }

  const uploaded = JSON.parse(await readFile(options.file, 'utf8')) as unknown
  const current = await source(client, id, undefined)
  // Storing paths is a metadata write: identical bytes plus read_paths updates the paths
  // in place, and the answer says so. `unchanged: true` here means "no new version".
  const reply = await client.call<{ id: string; v: number; unchanged: boolean; read_paths: Array<{ minutes: number }>; warnings: Note[] }>({
    method: 'PUT',
    path: `/v1/docs/${encodeURIComponent(id)}`,
    body: { markdown: current, read_paths: uploaded, changes: 'read paths updated' },
  })
  return emit({ ...reply.data, file: options.file }, {
    json,
    warnings: reply.warnings,
    human: () => process.stdout.write(`${style.good('paths stored')}  v${reply.data.v}  ${reply.data.read_paths.map((p) => `${p.minutes}min`).join(', ') || 'none'}\n`),
  })
}

export async function source(client: Client, id: string, v: string | undefined): Promise<string> {
  const reply = await client.call<string>({ path: `/v1/docs/${encodeURIComponent(id)}/source`, query: v ? { v } : {} })
  return typeof reply.data === 'string' ? reply.data : String(reply.data ?? '')
}

/**
 * Take the corpus back off the server, in one command.
 *
 * `docs/infra.md` §8 lists this under the backup row and §12 under the exit plan, and `mkdwn export`
 * has never existed: the honest reading of that table was "compose `ls --json` with `view` in a shell",
 * which is not a thing to write into a runbook you expect to be read during a shutdown. A service that
 * deletes your documents on a timer owes you the way out.
 *
 * Paging is the cursor `ls` advertises: `next_cursor` is `<updated_at>:<id>`, and it is only offered
 * when a page came back full. The `id` half is not decoration — `updated_at` has second resolution and a
 * batch of pushes shares it, so a timestamp-only cursor silently swallowed every sibling of the boundary
 * row. Measured, not suspected: eight documents at `limit=2` came back as four files and a `null` cursor.
 * The page size is overridable because the quota is 200 documents and publishing a hundred more to reach
 * a two-page branch is not a proportionate test; with a small page the suite walks the real loop over the
 * corpus it already owns.
 *
 * Deliberately small: write files, refuse to overwrite without `--force`, print a manifest. No
 * incremental mode, no `restore` command — pushing the files back is `mkdwn push`, and version history
 * does not travel with them. That is stated in the output rather than implied by a friendly verb.
 *
 * And it never says "done" when it is not: `complete` means the server stopped offering a cursor, and a
 * document that failed to download is a non-zero exit, because the characteristic failure of a backup
 * tool is a silent omission — 100 files in the folder and 200 in the account, with nothing to tell you.
 */
export async function exportAll(client: Client, dir: string | undefined, options: { json?: boolean; force?: boolean; type?: string }): Promise<number> {
  if (!dir) {
    throw new CliError(
      EXIT.INVALID,
      'need_a_directory',
      '`mkdwn export` wants somewhere to put the files: mkdwn export ./corpus',
      'The directory must exist; nothing is written outside it. Add --force to overwrite files already there.',
    )
  }
  if (!existsSync(dir)) {
    throw new CliError(EXIT.INVALID, 'no_such_directory', `\`${dir}\` does not exist.`, 'mkdir -p it first — this command will not create directories around your files.')
  }
  const json = wantJson(options.json)
  const written: Array<{ id: string; file: string; title: string; doc_type: string; v: number; bytes: number }> = []
  const skipped: string[] = []
  const failed: Array<{ id: string; title: string; error: string }> = []
  let cursor = ''
  const seen = new Set<string>()
  const pageSize = Math.min(100, Math.max(1, Number(process.env.MKDWN_EXPORT_PAGE) || 100))
  // `null` until proved otherwise: the walk is complete when the server stops handing out a cursor.
  let complete: boolean | null = null
  let pages = 0

  for (let page = 0; page < 100; page++) {
    pages = page + 1
    const reply = await client.call<ListReply>({
      path: '/v1/docs',
      query: { limit: String(pageSize), ...(cursor ? { before: cursor } : {}), ...(options.type ? { type: options.type } : {}) },
    })
    const docs = reply.data.docs ?? []
    for (const doc of docs) {
      const file = `${doc.id}-${slug(doc.title)}.md`
      const target = join(dir, file)
      if (existsSync(target) && !options.force) {
        skipped.push(file)
        continue
      }
      try {
        const text = await source(client, doc.id, undefined)
        await writeFile(target, text.endsWith('\n') ? text : `${text}\n`, 'utf8')
        written.push({ id: doc.id, file, title: doc.title, doc_type: doc.doc_type, v: doc.v, bytes: Buffer.byteLength(text) })
      } catch (error) {
        // One unreadable document must not cost you the other 199. The failure is reported in the
        // manifest and the exit code, because a partial backup that says "done" is the worst output
        // this command can produce.
        failed.push({ id: doc.id, title: doc.title, error: error instanceof CliError ? error.message : String(error) })
      }
    }
    const next = reply.data.next_cursor
    if (!docs.length || next == null) {
      complete = true
      break
    }
    if (seen.has(String(next))) {
      // The cursor stopped advancing. Either the server is ignoring `before` or two documents share an
      // `updated_at` at the page boundary; both mean the walk is over — and neither may be reported as
      // a finished backup, which is the whole reason this flag exists.
      complete = false
      break
    }
    seen.add(String(next))
    cursor = String(next)
  }
  if (complete === null) complete = false // ran out of pages while the server still had rows

  const manifest = {
    exported_at: new Date().toISOString(),
    base: client.url,
    count: written.length,
    skipped,
    failed,
    pages,
    complete,
    docs: written,
  }
  await writeFile(join(dir, '.mkdwn-export.json'), `${JSON.stringify(manifest, null, 1)}\n`, 'utf8')
  /*
   * The envelope carries the reason as a note and the exit code carries the consequence. Exit 1 is the
   * CLI's "network, retry safe" code, which is exactly the remedy: an incomplete walk is fixed by
   * running it again, and returning 0 would be a claim about coverage the command cannot make.
   */
  const notes: Note[] = []
  if (!complete) notes.push({ code: 'export_incomplete', severity: 'warn', message: `the listing still offered a cursor after ${pages} page(s); ${written.length + skipped.length} of the corpus may be on disk`, hint: 'Re-run with --force. If it repeats, the page boundary is colliding on `updated_at` — narrow it with --type.' })
  for (const f of failed) notes.push({ code: 'export_source_unreadable', severity: 'warn', message: `${f.id} ${f.title}: ${f.error}`, hint: 'The version may be older than the last 20 kept; `mkdwn view <id> --meta` lists what survives.' })
  const code = emit(manifest, {
    json,
    warnings: notes,
    human: () => {
      process.stdout.write(`${style.good(`${written.length} document(s) written`)} to ${dir}/ · manifest at ${dir}/.mkdwn-export.json\n`)
      if (skipped.length) process.stdout.write(style.dim(`  ${skipped.length} left alone (existing files; --force overwrites)\n`))
      for (const f of failed) process.stdout.write(style.bad(`  ${f.id} ${f.title}: ${f.error}\n`))
      if (!complete) process.stdout.write(style.bad(`  INCOMPLETE after ${pages} page(s): the listing still had a cursor. Re-run with --force.\n`))
      process.stdout.write(style.dim('  restoring is `mkdwn push <file>`; version history does not travel with the files\n'))
    },
  })
  return complete && !failed.length ? code : EXIT.NETWORK
}

/** The id leads the filename, so a title that repeats across documents cannot collide. */
function slug(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return cleaned || 'untitled'
}

async function spawnOpen(url: string): Promise<void> {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open'
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
  await new Promise<void>((done) => {
    try {
      const child = spawn(command, args, { stdio: 'ignore', detached: true })
      child.on('error', () => done())
      child.unref()
      setTimeout(done, 300)
    } catch {
      // No opener on this box. The URL is printed regardless, which is the contract.
      done()
    }
  })
}
