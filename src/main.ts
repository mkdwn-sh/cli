#!/usr/bin/env node
import { CliError, EXIT, RefusalReported, type ExitCode } from './exit.js'
import { fail, note, style, wantJson, type Note } from './output.js'
import { Client } from './client.js'
import { defaultUrl, loadCredential } from './config.js'
import { login, logout, whoami } from './commands/auth.js'
import { check, push } from './commands/push.js'
import { diff, exportAll, ls, open, paths, view } from './commands/read.js'
import { remove, share, usage } from './commands/admin.js'
import { COMMANDS, agentContext, docs, doctor, skill, templates, version } from './commands/meta.js'
import { mcp } from './commands/mcp.js'
import { USER_AGENT } from './version.js'

/**
 * mkdwn — the mutation surface. Humans read in a browser; everything that changes state
 * happens here, in a shape an agent can drive without a human in the loop
 * (docs/design.md §11).
 *
 * Argument handling is deliberately small and explicit: no subcommand nesting, no config
 * file precedence maze, and every flag has a JSON field it maps to.
 */

const NAME = 'mkdwn'

export interface Flags {
  json?: boolean
  type?: string
  title?: string
  as?: string
  visibility?: string
  paths?: string
  changes?: string
  query?: string
  limit?: string
  rules?: string
  format?: string
  from?: string
  to?: string
  v?: string
  explain?: string
  agent?: string
  token?: string
  url?: string
  yes?: boolean
  dryRun?: boolean
  suggest?: boolean
  meta?: boolean
  print?: boolean
  remote?: boolean
  /** `export --force`: overwrite files the last export left behind. */
  force?: boolean
  /** A `next_cursor` from a previous `ls`; the listing continues where that page ended. */
  before?: string
  noBrowser?: boolean
  help?: boolean
}

export interface Parsed {
  command: string
  rest: string[]
  flags: Flags
}

export function parse(argv: string[]): Parsed {
  const named = argv[0] && !argv[0].startsWith('-') ? argv[0] : undefined
  // `--help` beside a command means *that command's* help; on its own it means the list. The ternary
  // used to collapse both branches to 'help' and then drop the topic on the floor: `mkdwn push --help`
  // printed the overview and every `mkdwn <command> --help` in the product lied. All 19 were broken.
  const command = named ?? 'help'
  const flags: Flags = {}
  const rest: string[] = []
  // The word that named the command is never an argument to it. `help` is the exception worth
  // spelling out: when it is typed, the next word is the topic (`mkdwn help push`), and when it is
  // inferred from a leading `--help`, every word is still an argument (`mkdwn --help push` asks for
  // push's block). Before this, `help` typed at the front stayed in `rest`, so the topic the help
  // command read was always the literal word `help` and every per-command block was unreachable.
  const words = argv.slice(argv[0] === command ? 1 : 0)

  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    /*
     * `-` names stdin. It starts with a dash but is not an option. Both commands that document it (`push`,
     * `check`) had the reader end already written — `readStdin()`, the `(stdin)` label in `display()`, the
     * `file === '-'` branch in `targetFor` — and none of it was reachable, because this loop handed `-` to
     * the option switch and answered `unknown_flag`. The CLI's own `no_file` hint advertises
     * `cat doc.md | mkdwn push -`, so the product had been printing instructions for a command it refused;
     * verified fixed on both verbs, in both envelope and human mode.
     *
     * Bare `-` is the only exception. `-y`/`-h` keep their flag meanings, `--` is untouched, and an id that
     * merely begins with a dash is still refused by `requireId` — which is a different question, because
     * stdin has meaning for a document body and none for an id.
     */
    if (!word.startsWith('-') || word === '-') {
      rest.push(word)
      continue
    }
    const next = (): string | undefined => {
      const value = words[++i]
      if (value === undefined || value.startsWith('--')) {
        // `mkdwn <command> --help` was the hint, and it printed the *list* for every command in the
        // product — a hint that sends you somewhere unhelpful is worse than no hint, because you follow
        // it. `mkdwn help <command>` is the form that resolves the topic (line 63).
        throw new CliError(EXIT.INVALID, 'missing_value', `${word} needs a value.`, `mkdwn help ${command}`)
      }
      return value
    }
    switch (word) {
      case '--json': flags.json = true; break
      case '--no-json': flags.json = false; break
      case '--type': case '--doc-type': flags.type = next(); break
      case '--title': flags.title = next(); break
      case '--as': case '--id': flags.as = next(); break
      case '--visibility': flags.visibility = next(); break
      case '--paths': flags.paths = next(); break
      case '--changes': case '--message': flags.changes = next(); break
      case '--query': case '--search': flags.query = next(); break
      case '--limit': flags.limit = next(); break
      case '--rules': flags.rules = next(); break
      case '--format': flags.format = next(); break
      case '--from': flags.from = next(); break
      case '--to': flags.to = next(); break
      case '--v': case '--version-number': flags.v = next(); break
      case '--explain': flags.explain = next(); break
      case '--agent': flags.agent = next(); break
      case '--token': flags.token = next(); break
      case '--url': flags.url = next(); break
      case '--yes': case '-y': flags.yes = true; break
      case '--dry-run': flags.dryRun = true; break
      case '--suggest': flags.suggest = true; break
      case '--meta': flags.meta = true; break
      case '--print': flags.print = true; break
      case '--remote': flags.remote = true; break
      case '--force': flags.force = true; break
      case '--before': flags.before = next(); break
      case '--no-browser': flags.noBrowser = true; break
      case '--help': case '-h': flags.help = true; break
      case '--quiet': process.env.MKDWN_QUIET = '1'; break
      default:
        throw new CliError(EXIT.INVALID, 'unknown_flag', `Unknown option "${word}".`, helpFor(command) ?? 'Run `mkdwn --help`.')
    }
  }
  return { command, rest, flags }
}

async function main(argv: string[]): Promise<number> {
  const parsed = parse(argv)
  const { command, rest, flags } = parsed
  const json = wantJson(flags.json)

  if (flags.help || command === 'help') return help(parsed, json)

  const url = (flags.url ?? defaultUrl()).replace(/\/+$/, '')
  const credential = await loadCredential(url).catch(() => null)
  const client = new Client(url, flags.token ?? credential?.token ?? null, USER_AGENT)

  switch (command) {
    case 'login':
      return login(client, { ...(flags.noBrowser ? { noBrowser: true } : {}), ...(flags.token ? { token: flags.token } : {}), ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'whoami':
      return whoami(client, { ...(flags.json !== undefined ? { json: flags.json } : {}), url })
    case 'logout':
      return logout(client, { ...(flags.json !== undefined ? { json: flags.json } : {}) })

    case 'push':
      return push(client, {
        files: rest,
        ...(flags.type ? { type: flags.type } : {}),
        ...(flags.title ? { title: flags.title } : {}),
        ...(flags.as ? { as: flags.as } : {}),
        ...(flags.visibility ? { visibility: flags.visibility } : {}),
        ...(flags.paths ? { paths: flags.paths } : {}),
        ...(flags.changes ? { changes: flags.changes } : {}),
        ...(flags.dryRun ? { dryRun: true } : {}),
        ...(flags.json !== undefined ? { json: flags.json } : {}),
      })
    case 'check':
      return check({
        files: rest,
        ...(flags.type ? { type: flags.type } : {}),
        ...(flags.rules ? { rules: flags.rules } : {}),
        ...(flags.format === 'json' ? { json: true } : flags.json !== undefined ? { json: flags.json } : {}),
      })

    case 'ls':
    case 'list':
      return ls(client, {
        ...(flags.query ? { query: flags.query } : {}),
        ...(flags.type ? { type: flags.type } : {}),
        ...(flags.limit ? { limit: flags.limit } : {}),
        ...(flags.before ? { before: flags.before } : {}),
        ...(flags.json !== undefined ? { json: flags.json } : {}),
      })
    case 'view':
      requireId(rest[0], command)
      return view(client, rest[0]!, { ...(flags.v ? { v: flags.v } : {}), ...(flags.meta ? { meta: true } : {}), ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'open':
      requireId(rest[0], command)
      return open(client, rest[0]!, { ...(flags.print ? { print: true } : {}), ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'diff':
      requireId(rest[0], command)
      return diff(client, rest[0]!, { ...(flags.from ? { from: flags.from } : {}), ...(flags.to ? { to: flags.to } : {}), ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'paths':
      requireId(rest[0], command)
      return paths(client, rest[0]!, { ...(flags.suggest ? { suggest: true } : {}), ...(rest[1] ? { file: rest[1] } : {}), ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'export':
      // No `requireId`: the whole point is that you do not have to know your own ids to leave.
      return exportAll(client, rest[0], {
        ...(flags.force ? { force: true } : {}),
        ...(flags.type ? { type: flags.type } : {}),
        ...(flags.json !== undefined ? { json: flags.json } : {}),
      })

    case 'share':
    case 'publish':
      requireId(rest[0], command)
      return share(client, rest[0]!, rest[1] ?? (command === 'publish' ? 'public' : ''), { ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'unshare': {
      requireId(rest[0], command)
      return share(client, rest[0]!, 'private', { ...(flags.json !== undefined ? { json: flags.json } : {}) })
    }
    case 'rm':
    case 'delete':
      requireId(rest[0], command)
      return remove(client, rest[0]!, { ...(flags.yes ? { yes: true } : {}), ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'usage':
      return usage(client, { ...(flags.json !== undefined ? { json: flags.json } : {}) })

    case 'docs':
      return docs(client, rest[0], { ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'agent-context':
      return agentContext(client, { ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'templates':
    case 'new':
      return templates(client, rest[0], { ...(flags.remote ? { remote: true } : {}), ...(flags.title ? { title: flags.title } : {}), ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'skill':
      return skill(client, rest[0], { ...(flags.agent ? { agent: flags.agent } : {}), ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'doctor':
      return doctor(client, { ...(flags.explain ? { explain: flags.explain } : {}), ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'version':
      return version(client, { ...(flags.json !== undefined ? { json: flags.json } : {}) })
    case 'mcp':
      // stdout belongs to the MCP client from here on: no envelope, no human prose, no `--json`.
      return mcp(url, flags.token ?? credential?.token ?? null, rest[0], { ...(flags.json !== undefined ? { json: true } : {}) })

    case 'help':
      return help(parsed, json)
    default:
      // A typo'd verb is an argument error, not a request for the manual. This branch used to write
      // the command list to stdout and return 0, which is indistinguishable from success to the
      // agent that made the typo — the one consumer this CLI is written for (§11.2).
      return unknownWord(command, 'command', json)
  }
}

function requireId(value: string | undefined, command: string): void {
  if (!value || value.startsWith('-')) {
    throw new CliError(EXIT.INVALID, 'missing_id', `${command} needs a document id.`, 'Find it with `mkdwn ls`, or use the id printed by the last push.')
  }
}

export function helpText(parsed: Parsed): string | undefined {
  const { command, rest, flags } = parsed
  const topic = command === 'help' ? rest[0] : flags.help ? command : undefined
  if (topic === undefined) return commandList()
  const line = COMMANDS.find(([usage]) => usage.split(' ')[0] === topic)
  if (!line) return undefined
  /*
   * Two properties this file cannot get wrong, because nothing here reads the terminal and nothing else
   * prints them: `mkdwn agent-context` hands the usage string to machines as its capability list, and a
   * usage folded mid-flag (`--dry-r`) is neither valid nor copy-pasteable for a human. So the wrap happens
   * here at a fixed width and the topic's own usage is returned whole, with the fixed footer.
   *
   * `mkdwn <command> --help` used to print the *list* for all twenty commands: `--help` is swallowed into
   * `flags.help`, which left `rest[0]` empty, and `help()` read `rest[0]` as the topic. That is why the
   * topic is derived from `command` when `flags.help` is set — the two spellings are the same question.
   */
  return `${wrapUsage(`mkdwn ${line[0]}`)}\n  ${line[1]}\n\n` + `JSON: --json forces the envelope, which is also the default when stdout is not a terminal.\n` + `Exits: 0 ok · 1 network · 2 auth · 3 your document or arguments · 4 needs --yes · 5 not found or gone\n`
}

function help(parsed: Parsed, json: boolean): number {
  const text = helpText(parsed)
  if (text === undefined) {
    // `mkdwn help <nonsense>` refuses as a help topic; `mkdwn nonsense --help` refuses as a command.
    const topic = parsed.command === 'help' ? parsed.rest[0] : parsed.command
    return unknownWord(topic as string, parsed.command === 'help' ? 'help topic' : 'command', json)
  }
  process.stdout.write(text)
  return EXIT.OK
}

/**
 * A word this CLI does not know, in the one place it is answered. It is a refusal and not a
 * greeting: the exit code is INVALID, the envelope goes through `fail` like every other failure so
 * a piped caller parses it, and the command list — the useful half of the old behaviour — follows on
 * stderr, where a human looks and a `jq` consumer does not read it as data (§11.2).
 */
function unknownWord(word: string, kind: 'command' | 'help topic', json: boolean): number {
  const near = nearCommands(word)
  fail(
    {
      code: kind === 'command' ? 'unknown_command' : 'unknown_topic',
      detail: `unknown ${kind} "${word}"${near.length ? ` — did you mean ${near.join(' or ')}?` : ''}`,
      hint: `mkdwn help prints the command list; mkdwn help <${kind === 'command' ? 'command' : 'topic'}> prints one block.`,
    },
    json,
  )
  process.stderr.write(commandList())
  return EXIT.INVALID
}

/**
 * Stem matching, the same trick `mkdwn doctor --explain` uses for a mistyped rule code. `pushtable`
 * is `push` with its argument glued on, which is what a slip at the shell actually looks like; an
 * edit distance would be a second opinion nobody asked for and a table nobody maintains.
 */
function nearCommands(word: string): string[] {
  const stem = word.slice(0, 3)
  return COMMANDS.map(([usage]) => usage.split(' ')[0] ?? '').filter((name) => name !== '' && (name.startsWith(stem) || word.startsWith(name)))
}

function commandList(): string {
  return (
    `${style.bold('mkdwn')} — write. review. gone.\n\n` +
      `  mkdwn <command> [arguments] [flags]\n\n` +
      /*
       * padEnd never truncates, and one row now spells its flags out instead of saying `[flags]`, because
       * `mkdwn agent-context` hands this table to a machine as its capability list and a placeholder is not
       * a capability. Rather than widen every row's column for one long entry, an over-long usage takes its
       * summary on an indented second line and the rest keep their alignment. 40 is measured against the
       * other nineteen rows (longest 36), not picked; the flag list itself is the contract, this is only
       * its column.
       */
      COMMANDS.map(([usage, summary]) =>
        usage.length > 40
          ? `  ${usage}\n  ${' '.repeat(4)}${style.dim(summary)}`
          : `  ${usage.padEnd(42)} ${style.dim(summary)}`,
      ).join('\n') +
      `\n\n  flags  ${style.dim('--json --yes --dry-run --quiet --url <origin> --type <type> --as <id>')}\n` +
      `  exits  ${style.dim('0 ok · 1 network · 2 auth · 3 your document or arguments · 4 needs --yes · 5 not found or gone')}\n` +
      `  docs   ${style.dim('https://mkdwn.sh/agent-context.md')}\n\n`
  )
}

/** Fold a usage string on spaces at the terminal width, indented so no flag is ever split. */
/**
 * Fixed width, on purpose. This used to read `process.stdout.columns`, so `mkdwn push --help | tee`
 * folded at 100 while the same command on a terminal folded at 80 — the capability text an agent reads
 * was a function of the pipe it arrived through, and untestable without faking a tty. Terminal width is
 * a property of the *display*, not of the command's contract, and this string is contract.
 */
export const USAGE_WRAP = 80

function wrapUsage(usage: string, width = USAGE_WRAP): string {
  if (usage.length <= width) return usage
  const words = usage.split(' ')
  const indent = ' '.repeat(6)
  const out: string[] = []
  let line = ''
  for (const word of words) {
    if (line && (line + ' ' + word).length > width) {
      out.push(line)
      line = indent + word
    } else {
      line = line ? line + ' ' + word : word
    }
  }
  if (line) out.push(line)
  return out.join('\n')
}

/**
 * The hint must name a spelling that prints the thing being hinted at. `mkdwn push --help` used to print
 * the *list* for every one of the twenty commands — `--help` is swallowed into `flags.help`, leaving
 * `rest[0]` empty — so this string redirected users to a screen that could not answer their question, and
 * the hint at line 89 did the same. Both spellings resolve correctly now; this stays on `mkdwn help
 * <command>` because it is unambiguous about which form is guaranteed, and bare to match line 89 (a
 * backtick here would render as markup in the terminal).
 */
function helpFor(command: string): string | undefined {
  return COMMANDS.some(([usage]) => usage.split(' ')[0] === command) ? `mkdwn help ${command}` : undefined
}

/*
 * The entrypoint: one place where an error becomes an exit code and a line of output.
 *
 * Guarded, so `import { parse } from '../src/main.js'` in a test does not execute the CLI. Unguarded, the
 * module ran `main([])` at import time and called `process.exit()` inside a `.then()`, which vitest reports
 * as an unhandled rejection blamed on the importing test file. That single line is why this CLI had no unit
 * tests: with no way to import the parser, nothing checked that each command's help was reachable, which is
 * how `--help` printed the wrong screen for all twenty commands and `export` went missing from the table
 * without a single test going red. `import.meta.main` rather than an argv comparison: it resolves realpath,
 * so a shebang-installed or symlinked binary still counts as main.
 */
if (import.meta.main) main(process.argv.slice(2))
  .then((code) => process.exit(code as ExitCode))
  .catch((error: unknown) => {
    const json = wantJson(undefined)
    // A refusal whose envelope is already written: the exit code is the only thing left to do. Handling this
    // before `CliError` matters — `RefusalReported` extends `Error`, not `CliError`, so the fall-through
    // below would otherwise report our own control flow as a `cli_internal_error` bug.
    if (error instanceof RefusalReported) process.exit(error.exit)
    if (error instanceof CliError) {
      // `detail` is whatever the server (or the local linter) attached: a Problem with an
      // errors[] list, or the list itself. Both must reach the caller's stdout.
      const attached = error.detail as { errors?: Note[]; status?: number } | Note[] | null
      const notes = Array.isArray(attached) ? attached : (attached?.errors ?? [])
      // The HTTP status is forwarded when the server reported one, and omitted when the failure is
      // local (`need_a_directory` has no HTTP analogue). It used to print `status: 0` in both cases,
      // which is not an unknown status — it is a claim that the response was a 0.
      const reported = Array.isArray(attached) ? undefined : attached?.status
      fail({ ...(reported ? { status: reported } : {}), code: error.code, detail: error.message, ...(error.hint ? { hint: error.hint } : {}) }, json, notes)
      process.exit(error.exit)
    }
    // Anything else is our bug. Say so, and keep the stack out of the agent's context.
    const detail = error instanceof Error ? error.message : String(error)
    note(style.dim(error instanceof Error ? (error.stack ?? '').split('\n').slice(0, 3).join('\n') : ''))
    fail({ code: 'cli_internal_error', detail, hint: 'Re-run with MKDWN_QUIET unset to see the stack, and file it at /abuse with that output.' }, json)
    process.exit(EXIT.NETWORK)
  })
