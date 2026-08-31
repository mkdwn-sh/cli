import { createInterface } from 'node:readline/promises'
import { CliError, EXIT } from '../exit.js'
import { bytes, emit, left, style, wantJson } from '../output.js'
import type { Client } from '../client.js'
import { cleanId } from '../ids.js'

/**
 * Flips and deletions. Both are immediate, and both are the kind of thing a human should
 * have to say twice about when it is not a TTY asking (docs/design.md §11.2, exit 4).
 */

interface Usage {
  docs: number
  bytes: number
  max_docs: number
  max_bytes: number
  docs_left: number
  bytes_left: number
  retention_days: number
  max_doc_bytes: number
  next_eviction: { id: string; size_bytes: number; updated_at: number } | null
}

interface VisibilityReply {
  id: string
  visibility: string
  url: string
  public_url: string | null
  revoked: boolean
  note: string
}

export async function share(client: Client, id: string, target: string, options: { json?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  if (!['public', 'unlisted', 'private'].includes(target)) {
    throw new CliError(EXIT.INVALID, 'bad_visibility', `"${target}" is not a visibility.`, 'mkdwn share <id> public|unlisted|private')
  }
  const reply = await client.call<VisibilityReply>({
    method: 'POST',
    path: `/v1/docs/${encodeURIComponent(cleanId(id))}/visibility`,
    body: { visibility: target },
  })
  return emit(reply.data, {
    json,
    warnings: [],
    human: () => {
      const doc = reply.data
      if (doc.visibility === 'public') {
        process.stdout.write(`${style.good('public')}  ${doc.url}\n`)
        process.stdout.write(style.dim(`  copy on the CDN: ${doc.public_url ?? ''}\n  ${doc.note}\n`))
      } else {
        process.stdout.write(`${style.warn('revoked')}  ${doc.id} is now ${doc.visibility}\n`)
        process.stdout.write(style.dim(`  ${doc.note}\n`))
      }
    },
  })
}

export async function remove(client: Client, id: string, options: { yes?: boolean; json?: boolean; assumeYes?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  const clean = cleanId(id)
  const meta = await client.call<{ title: string; v: number }>({ path: `/v1/docs/${encodeURIComponent(clean)}` })

  if (!options.yes && !options.assumeYes) {
    const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true
    if (!interactive) {
      // Never guess about a delete. Exit 4 says "a human, or --yes".
      throw new CliError(
        EXIT.CONFIRM,
        'confirmation_required',
        `Deleting ${clean} ("${meta.data.title}") needs confirmation.`,
        'Re-run with --yes. Nothing was deleted.',
      )
    }
    const prompt = createInterface({ input: process.stdin, output: process.stdout })
    const answer = await prompt.question(`${style.warn('delete')} ${style.bold(meta.data.title)} (${clean}, v${meta.data.v})? Readers get 410 immediately. [y/N] `)
    prompt.close()
    if (!/^y(es)?$/i.test(answer.trim())) {
      process.stderr.write('not deleted\n')
      return EXIT.OK
    }
  }

  const reply = await client.call<{ id: string; deleted: boolean; note: string }>({ method: 'DELETE', path: `/v1/docs/${encodeURIComponent(clean)}` })
  return emit(reply.data, {
    json,
    human: () => process.stdout.write(`${style.good('deleted')}  ${reply.data.id} — ${reply.data.note}\n`),
  })
}

export async function usage(client: Client, options: { json?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  const reply = await client.call<Usage>({ path: '/v1/usage' })
  const u = reply.data
  return emit(u, {
    json,
    human: () => {
      const pct = (a: number, b: number): string => `${((a / b) * 100).toFixed(1)}%`
      process.stdout.write(
        `documents  ${String(u.docs).padStart(4)} / ${u.max_docs}   ${pct(u.docs, u.max_docs)}\n` +
          `source     ${bytes(u.bytes).padStart(9)} / ${bytes(u.max_bytes)}   ${pct(u.bytes, u.max_bytes)}\n` +
          `per doc    ${bytes(u.max_doc_bytes)} limit\n` +
          `retention  ${u.retention_days} days after the last change, ${u.next_eviction ? '' : 'nothing stored'}\n`,
      )
      if (u.next_eviction) {
        process.stdout.write(
          style.dim(`next out   ${u.next_eviction.id} (${bytes(u.next_eviction.size_bytes)}, ${left(Date.now() / 1000 - u.next_eviction.updated_at)} old) — eviction is oldest-first\n`),
        )
      }
    },
  })
}
