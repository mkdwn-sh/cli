import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DOC_TYPES, DOC_TYPE_SPECS, LIMITS, RULES, RULES_BY_CODE, SCOPES, templateFor, type DocType } from '@mkdwn/core'
import { EXIT } from '../exit.js'
import { emit, fail, style, wantJson } from '../output.js'
import { configDir, defaultUrl, loadCredential } from '../config.js'
import { tilde } from '../ids.js'
import { CLI_VERSION, CORE_BUILD } from '../version.js'
import type { Client } from '../client.js'

/**
 * The self-describing half of the CLI. Everything here is deliberately answerable offline
 * from `@mkdwn/core` — the same data the server enforces — and says so when it could not
 * reach the server, because a stale CLI must never silently disagree with production
 * (docs/design.md §12: the substance is served, the tool is a pointer).
 */

/** The command list doubles as help text and as the capability dump for skill builders. */
export const COMMANDS: Array<[string, string]> = [
  ['login [--no-browser] [--token T]', 'device flow; prints a code and a URL'],
  ['whoami [--json]', 'identity, scopes, quota'],
  ['logout', 'forget the stored token'],
  ['push <file.md>… [flags] [--type T] [--dry-run]', 'create or version a document; `push --help` for every flag'],
  ['check <file.md>… [--format json]', 'lint locally, no network, no quota'],
  ['ls [--query Q] [--type T]', 'list or search your documents'],
  ['view <id> [--v N] [--meta]', 'stored source, or version history'],
  ['export <dir> [--type T] [--force]', 'write every document you own back to disk, plus a manifest'],
  ['open <id> [--print]', 'print the reader URL, open it on a desktop'],
  ['diff <id> [--from N --to M]', 'unified diff of two stored versions'],
  ['paths <id> [--suggest | <file.json>]', 'draft or store guided read paths'],
  ['share <id> public|unlisted|private', 'visibility flip, effective immediately'],
  ['rm <id> [--yes]', 'delete now; readers get 410'],
  ['usage [--json]', 'quota, headroom, next eviction'],
  ['docs [rules|paths|types|spec]', 'server-authoritative guidance'],
  ['agent-context', 'compact contract dump for skill builders'],
  ['templates <type> [--remote]', 'print a type skeleton'],
  ['doctor [--explain <code>]', 'environment report, or one rule in full'],
  ['skill install [--agent claude-code|codex|cursor|pi|auto]', 'write the authoring skill for your harness'],
  ['mcp [config] [--url U]', 'serve the hosted MCP endpoint over stdio, for clients that cannot do remote HTTP'],
  ['version', 'CLI, contract, and core versions'],
]

export async function version(client: Client, options: { json?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  const remote = await client.call<{ version: string; rules: number }>({ path: '/v1/spec', anonymous: true }).catch(() => null)
  return emit(
    {
      cli: CLI_VERSION,
      protocol: 1,
      core: CORE_RULES,
      core_build: CORE_BUILD,
      doc_types: DOC_TYPES.length,
      server: remote?.data ? { url: client.url, version: remote.data.version, rules: remote.data.rules } : { url: client.url, version: null },
    },
    {
      json,
      human: () =>
        process.stdout.write(
          `mkdwn ${CLI_VERSION}  (contract v1, ${RULES.length} rules${CORE_BUILD ? `, core ${CORE_BUILD}` : ''})\n` +
            (remote?.data ? `server  ${remote.data.version} at ${client.url}\n` : `server  ${style.dim(`unreachable at ${client.url}`)}\n`),
        ),
    },
  )
}

/*
 * The rule count is a fact about the code this CLI was built with. The *version* is not derived
 * here: `src/version.ts` reads it from the package manifest, and `CORE_BUILD` is injected by the
 * release bundler from the `mkdwn-core` manifest it inlined. Both are printed by `mkdwn version`,
 * which is the command someone runs when the two stops of a release disagree about a document.
 */
const CORE_RULES = RULES.length

export async function docs(client: Client, topic: string | undefined, options: { json?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  const name = topic ?? 'rules'
  const route = ROUTES[name]
  if (!route) {
    process.stderr.write(`unknown topic "${name}"\n  topics: ${Object.keys(ROUTES).join(', ')}\n`)
    return EXIT.INVALID
  }
  const reply = await client.call<unknown>({ path: route.path, anonymous: true }).catch(() => null)
  if (reply) {
    if (typeof reply.data === 'string') process.stdout.write(reply.data)
    else process.stdout.write(`${JSON.stringify(reply.data, null, 2)}\n`)
    return EXIT.OK
  }
  // The compiled-in copy is the same data this binary lints with, so an offline
  // `mkdwn docs rules` stays useful — and it says where it came from.
  if (route.offline) {
    process.stderr.write(style.dim(`${client.url} unreachable; printing the copy compiled into this binary\n`))
    process.stdout.write(`${JSON.stringify(offline[route.offline], null, 2)}\n`)
    return EXIT.OK
  }
  process.stderr.write(`${style.bad('unreachable')} ${client.url}${route.path}\n`)
  return EXIT.NETWORK
}

const ROUTES: Record<string, { path: string; offline?: keyof typeof offline }> = {
  rules: { path: '/rules.json', offline: 'rules' },
  types: { path: '/templates', offline: 'types' },
  paths: { path: '/read-paths.json', offline: 'paths' },
  spec: { path: '/v1/spec' },
  context: { path: '/agent-context.md' },
  llms: { path: '/llms.txt' },
}

const offline = {
  rules: { version: 1, source: 'compiled into the CLI', limits: LIMITS, rules: RULES },
  types: { templates: DOC_TYPES.map((type) => ({ type, summary: DOC_TYPE_SPECS[type].summary, required: DOC_TYPE_SPECS[type].requiredSections })) },
  paths: {
    schema: {
      read_paths: [
        {
          minutes: 3,
          kind: 'fast',
          audience: 'reviewer who has not seen this before',
          sections: [{ anchor: 'tldr', action: 'read', why: 'the conclusion' }],
        },
      ],
    },
    rules: 'up to 3 paths; minutes increase; every anchor must exist in the document; minutes are re-measured against the document and a path that costs more than it claims is refused',
  },
}

export async function agentContext(client: Client, _options: { json?: boolean }): Promise<number> {
  // Always JSON: the consumer of this output is a skill file, not a person.
  const spec = await client.call<{ limits: Record<string, unknown> }>({ path: '/v1/spec', anonymous: true }).catch(() => null)
  return emit(
    {
      name: 'mkdwn',
      tagline: 'write. review. gone.',
      docs: `${defaultUrl()}/agent-context.md`,
      cli: COMMANDS.map(([usage, summary]) => `mkdwn ${usage} — ${summary}`),
      envelope: '{ok,data,error,warnings,meta}; error is RFC 9457 with code, detail, hint, errors[]',
      exit_codes: { 0: 'ok', 1: 'network, retry safe', 2: 'auth: login or re-token', 3: 'your document or arguments', 4: 'confirmation required, pass --yes', 5: 'not found or gone (410)' },
      doc_types: DOC_TYPES.map((type) => ({ type, word_budget: DOC_TYPE_SPECS[type].wordBudget, required: DOC_TYPE_SPECS[type].requiredSections })),
      hard_rules: RULES.filter((rule) => rule.severity === 'error').map((rule) => rule.code),
      limits: spec?.data?.limits ?? LIMITS,
      scopes: [...SCOPES],
      push_is_idempotent: 'identical bytes create no new version; content changes version it',
    },
    { json: true, human: () => undefined },
  )
}

export async function templates(client: Client, type: string | undefined, options: { remote?: boolean; json?: boolean; title?: string }): Promise<number> {
  if (!type) {
    process.stderr.write('which type? one of: ' + DOC_TYPES.join(', ') + '\n')
    return EXIT.INVALID
  }
  if (options.remote) {
    const reply = await client.call<string>({ path: `/templates/${encodeURIComponent(type)}`, anonymous: true }).catch(() => null)
    if (reply && typeof reply.data === 'string') {
      process.stdout.write(reply.data)
      return EXIT.OK
    }
    process.stderr.write(style.dim('server did not return a template; printing the local copy\n'))
  }
  if (!(DOC_TYPES as readonly string[]).includes(type)) {
    process.stderr.write(`unknown type "${type}"; one of: ${DOC_TYPES.join(', ')}\n`)
    return EXIT.INVALID
  }
  // The same generator the server serves at /templates/<type>.md: one source, no drift.
  process.stdout.write(templateFor(type as DocType, options.title))
  return EXIT.OK
}

/**
 * `mkdwn doctor` answers two different questions:
 *  - `--explain <code>`: the rule, why it exists, and a before/after. Offline, instant.
 *  - bare: is this machine able to publish, and where does it keep its secret.
 */
export async function doctor(client: Client, options: { explain?: string; json?: boolean }): Promise<number> {
  const json = wantJson(options.json)

  if (options.explain) {
    const rule = RULES_BY_CODE[options.explain]
    if (!rule) {
      const near = RULES.filter((r) => r.code.includes(options.explain!.slice(0, 4))).map((r) => r.code)
      process.stderr.write(`no rule "${options.explain}".${near.length ? ` Did you mean: ${near.join(', ')}?` : ''}\n`)
      return EXIT.INVALID
    }
    return emit(rule, {
      json,
      human: () => {
        process.stdout.write(`${style.bold(rule.code)}  [${rule.severity}]\n  ${rule.message}\n\n`)
        process.stdout.write(`${style.dim('why')}  ${rule.why}\n`)
        process.stdout.write(`${style.dim('fix')}  ${rule.fix}\n`)
        if (rule.before) process.stdout.write(`\n  ${style.bad('before')}\n    ${rule.before.split('\n').join('\n    ')}\n`)
        if (rule.after) process.stdout.write(`  ${style.good('after')}\n    ${rule.after.split('\n').join('\n    ')}\n`)
        if (rule.types?.length) process.stdout.write(`\n  ${style.dim(`applies to: ${rule.types.join(', ')}`)}\n`)
        // Nominative citation, so the argument about a finding can be settled against a document
        // neither of us wrote. Rules with no parent in the standard print nothing, and that
        // absence is the honest answer to "on what authority?".
        if (rule.ste) {
          process.stdout.write(
            `\n  ${style.dim(`ASD-STE100 Issue 9: rule ${rule.ste}`)} — ${style.dim('see /rules.json for the citation on every rule')}\n`,
          )
        }
      },
    })
  }

  const credential = await loadCredential(client.url).catch(() => null)
  const spec = await client.call<{ rules: number }>({ path: '/v1/spec', anonymous: true }).catch(() => null)
  const checks = [
    { name: 'server', ok: Boolean(spec), detail: spec ? `${client.url} answered (${spec.data.rules} rules)` : `${client.url} unreachable; set MKDWN_URL` },
    { name: 'token', ok: Boolean(credential), detail: credential ? (process.env.MKDWN_TOKEN ? 'read from MKDWN_TOKEN' : `stored for ${client.url}`) : 'none; run mkdwn login' },
    { name: 'rules in step', ok: spec ? spec.data.rules === RULES.length : true, detail: spec ? `binary ${RULES.length}, server ${spec.data.rules}${spec.data.rules === RULES.length ? '' : ' — update the CLI'}` : `binary ${RULES.length}` },
    { name: 'config dir', ok: true, detail: tilde(configDir()) },
    { name: 'offline check', ok: true, detail: 'mkdwn check works with no network and no token' },
  ]
  const bad = checks.filter((check) => !check.ok)
  return emit({ ok: bad.length === 0, checks }, {
    json,
    human: () => {
      for (const check of checks) process.stdout.write(`${check.ok ? style.good(' ok ') : style.bad('fail')} ${check.name.padEnd(15)} ${check.detail}\n`)
      if (bad.length) process.stdout.write(`\n${bad.length} thing(s) need attention.\n`)
    },
  })
}

/** Skill install: Layer 1 of the compliance plan, pointed at Layer 2. */
export async function skill(client: Client, action: string | undefined, options: { agent?: string; json?: boolean }): Promise<number> {
  const json = wantJson(options.json)
  if (action !== 'install') {
    process.stderr.write(`usage: mkdwn skill install [--agent ${Object.keys(skillDirsTable()).join('|')}|auto]\n`)
    return EXIT.INVALID
  }
  const agent = options.agent ?? 'auto'
  /*
   * A name we do not know used to be indistinguishable from a correct one: `candidates[agent] ?? []`
   * returned an empty list, the command wrote zero files, and the reply was `{"ok":true,"written":[]}`
   * at **exit 0**. Not a soft failure — a false claim of success, delivered to the one caller least able
   * to doubt it, because `--json` is the default whenever stdout is not a terminal. And the documented
   * value was itself the broken one: the usage line printed `claude-code` while the table keyed it
   * `claude`, so a person who trusted the help text installed nothing and was told it worked.
   */
  if (agent !== 'auto' && !resolveAgent(agent)) {
    fail(
      {
        code: 'unknown_agent',
        detail: `unknown agent "${agent}" — known: ${Object.keys(skillDirsTable()).join(', ')}, auto`,
        hint: 'mkdwn skill install writes into an existing harness directory; it creates none.',
      },
      json,
    )
    return EXIT.INVALID
  }
  const body = await client.call<string>({ path: '/skill.md', anonymous: true }).catch(() => null)
  if (!body || typeof body.data !== 'string') {
    process.stderr.write(`${style.bad('unreachable')} ${client.url}/skill.md — the skill is served by the site on purpose, so it can be fixed centrally.\n`)
    return EXIT.NETWORK
  }
  const targets = skillDirs(agent)
  const written: string[] = []
  for (const directory of targets) {
    const path = join(directory, 'mkdwn', 'SKILL.md')
    await mkdir(join(directory, 'mkdwn'), { recursive: true })
    await writeFile(path, body.data, 'utf8')
    written.push(path)
  }
  /*
   * A warning, not only a sentence. `emit()` runs its human closure only in non-JSON mode, and JSON is the
   * default when stdout is not a terminal — so the caller most likely to have no harness directory is an
   * agent, and the old code told it nothing whatsoever: `ok:true`, `written:[]`, `warnings:[]`. The
   * instruction now rides in the envelope where a machine can act on it, and it names the ORIGIN rather
   * than the `/skill.md` path: with discovery live, the installer discards the root candidate for any
   * scoped URL, so the path form answers "No matching skills". Measured against skills@1.5.23;
   * `docs/build.md` §87 carries the transcript and the two lines of installer source that explain it.
   */
  const noneInstalled = written.length
    ? []
    : [
        {
          code: 'no_agent_directory',
          severity: 'warn' as const,
          message: `no harness skill directory exists under ${process.env.HOME ?? '(no $HOME)'}; nothing was written`,
          hint: `install it for every supported agent with: npx skills add ${client.url}`,
        },
      ]
  return emit({ written, agents: targets }, {
    json,
    warnings: noneInstalled,
    human: () => {
      for (const path of written) process.stdout.write(`${style.good('installed')} ${tilde(path)}\n`)
      if (!written.length) process.stdout.write(`no known agent directory here; install it for every supported agent with\n  npx skills add ${client.url}\nor save the body of ${client.url}/skill.md into your harness's skill directory yourself\n`)
    },
  })
}

/*
 * Four harnesses, keyed by the value `--agent` accepts. `claude-code` is canonical because it is what this
 * command has always advertised and what the Skills CLI calls it; `claude` stays accepted so an existing
 * script does not break. The table is a function, not a module-level const: a const would evaluate
 * `process.env.HOME` at import time, so a test (or a `HOME=` prefix) that moved HOME after the module was
 * loaded would change nothing while looking like it had.
 *
 * It stays four deep deliberately. Fanning one file across the 77 products the Skills CLI supports is the
 * open installer's job — it knows each product's directory conventions and is maintained by their vendors,
 * not by us. Duplicating that registry here would be a second thing to be wrong about every time a harness
 * moves its config path.
 */
function skillDirsTable(): Record<string, string[]> {
  const home = process.env.HOME ?? ''
  return {
    'claude-code': [`${home}/.claude/skills`],
    codex: [`${home}/.codex/skills`, `${home}/.agents/skills`],
    cursor: [`${home}/.cursor/rules`],
    pi: [`${home}/.omp/skills`],
  }
}

/** Aliases: only spellings already published somewhere, never a guess. */
const SKILL_ALIASES: Record<string, string> = { claude: 'claude-code' }

function resolveAgent(agent: string): string[] | null {
  const table = skillDirsTable()
  const key = table[agent] ? agent : SKILL_ALIASES[agent]
  return key && table[key] ? table[key] : null
}

/** Only directories that already exist: creating a harness's config dir is not our call. */
function skillDirs(agent: string): string[] {
  const wanted = agent === 'auto' ? Object.values(skillDirsTable()).flat() : (resolveAgent(agent) ?? [])
  return wanted.filter((directory) => existsSync(directory))
}
