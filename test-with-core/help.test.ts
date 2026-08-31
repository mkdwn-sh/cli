import { describe, expect, it } from 'vitest'
import { COMMANDS } from '../src/commands/meta.js'
import { helpText, parse, USAGE_WRAP, type Parsed } from '../src/main.js'

/*
 * Two defects this file exists for, both invisible to the suite that covers everything else:
 *
 *   · `mkdwn <command> --help` printed the *command list* for all twenty commands. `--help` is swallowed
 *     into `flags.help`, which left `rest[0]` empty, and `help()` read `rest[0]` as the topic. Every
 *     "run `mkdwn push --help`" hint in the product pointed at a screen that could not answer the question.
 *   · `export` was absent from `COMMANDS`, so its help, its hint, its completion and its `agent-context`
 *     entry were all missing simultaneously — while `mkdwn export` itself worked fine.
 *
 * The reason nothing caught either: `main.ts` ran `main(process.argv)` at import time, so a test could not
 * import anything without the CLI executing and calling `process.exit()` (vitest blames the importing file).
 * Hence no CLI unit tests, hence no test that swept command × help-form. So the assertions below are the
 * cross-product, and they go through `helpText` — the pure renderer — rather than `parse`: an earlier
 * version of this file asserted on `parse` output and survived reverting the routing fix, because the bug
 * lived one level above the parser.
 */

const cmd = (...argv: string[]): Parsed => parse(argv)

/** Snapshot of the default render, taken before any test perturbs `process.stdout`. */
const HELP_PUSH = helpText(cmd('help', 'push'))

describe('every command can describe itself', () => {
  const words = COMMANDS.map(([usage]) => usage.split(' ')[0]!)

  // Dispatch (main.ts) and help (meta.ts) are separate sources of truth. This is the seam they drift at.
  const DISPATCH = [
    'login', 'whoami', 'logout', 'push', 'check', 'ls', 'view', 'export', 'open', 'diff',
    'paths', 'share', 'rm', 'usage', 'docs', 'agent-context', 'templates', 'doctor', 'skill', 'mcp', 'version',
  ]

  it('lists exactly one usage row per command', () => {
    expect(new Set(words).size).toBe(words.length)
    expect(words.slice().sort()).toEqual(DISPATCH.slice().sort())
  })

  it.each(DISPATCH)('`mkdwn %s --help` and `mkdwn help %s` print the same screen', (command) => {
    const dashed = helpText(cmd(command, '--help'))
    const sub = helpText(cmd('help', command))
    expect(dashed, '`--help` fell through to the command list').toBeTruthy()
    expect(dashed).toBe(sub)
    expect(dashed).toContain(`mkdwn ${COMMANDS.find(([u]) => u.split(' ')[0] === command)![0]}`)
    // Never the list, whatever else it contains.
    expect(dashed).not.toContain('write. review. gone.')
  })

  it('prints the list only when no command was named', () => {
    const list = helpText(cmd('--help'))
    expect(list).toContain('write. review. gone.')
    expect(helpText(cmd())).toBe(list)
  })

  it('leaves an unknown topic for the caller to refuse', () => {
    // undefined is the contract: `help()` decides "help topic" vs "command" so the refusal names the
    // right thing. `mkdwn nonsense --help` must not be reported as a bad *help topic*.
    expect(helpText(cmd('help', 'nonsense'))).toBeUndefined()
    expect(helpText(cmd('nonsense', '--help'))).toBeUndefined()
  })

  it('hints a spelling that actually resolves', () => {
    // A hint is a string the user runs verbatim, so it is behaviour, not copy. Both hint sites once
    // suggested `mkdwn <command> --help`, which printed the list.
    const hint = (() => {
      try {
        parse(['push', 'x.md', '--type'])
        return ''
      } catch (error) {
        return (error as { hint?: string }).hint ?? ''
      }
    })()
    expect(hint).toBe('mkdwn help push')
    expect(helpText(cmd('help', 'push'))).toContain('mkdwn push')
  })

  it('folds a long usage on a space, never inside a flag', () => {
    // `mkdwn agent-context` hands these strings to machines, and a terminal used to break them mid-flag.
    for (const [usage] of COMMANDS) {
      const rendered = helpText(cmd('help', usage.split(' ')[0]!)) ?? ''
      const first = rendered.split('\n')[0]!
      expect(first, `usage should start with the command: ${usage}`).toMatch(/^mkdwn [a-z-]/)
      // Every flag bracket on line 1 is closed, i.e. nothing was split in half.
      expect((first.match(/\[/g) ?? []).length, `split flag in: ${first}`).toBe((first.match(/\]/g) ?? []).length)
    }
    expect(Math.max(...COMMANDS.map(([u]) => u.length))).toBeLessThanOrEqual(USAGE_WRAP)
  })

  it('renders the same screen whatever the terminal it is piped through', () => {
    // The bug this guards: `wrapUsage` used to read `process.stdout.columns`, so the capability text an
    // agent read was a function of the pipe it arrived through. Setting the env the way a non-tty does is
    // the cheap version of the test; the strong version is that the number never appears at all.
    const columns = process.stdout.columns
    try {
      Object.defineProperty(process.stdout, 'columns', { value: 40, configurable: true })
      expect(helpText(cmd('help', 'push'))).toBe(HELP_PUSH)
    } finally {
      Object.defineProperty(process.stdout, 'columns', { value: columns, configurable: true })
    }
    // The wrap bound applies to the *usage* lines only. The footer ("JSON: --json forces the envelope…")
    // is a fixed string at 93 chars: it is prose, not syntax, and wrapping a contract sentence to satisfy a
    // layout assertion would make the message worse to read in exchange for a greener number.
    for (const line of (helpText(cmd('help', 'push')) ?? '').split('\n').slice(0, 2)) {
      expect(line.length, `usage line over the wrap width: ${line}`).toBeLessThanOrEqual(USAGE_WRAP)
    }
  })
})

describe('`-` reaches the commands that read stdin', () => {
  /*
   * `cat doc.md | mkdwn push -` is what the CLI's own `no_file` hint tells a user to run, and it was
   * refused with `unknown_flag`: the argument loop treats every leading dash as an option, so `readStdin()`,
   * the `(stdin)` label, and `targetFor`'s stdin branch were all dead code waiting for a word that could
   * never arrive. Asserted at the parser because that is the layer that decided; the end-to-end pipe is
   * covered in `scripts/check-cli.mjs`, which is the only place a real fd 0 exists.
   */
  it('keeps `-` an argument on both verbs that document it', () => {
    expect(parse(['push', '-']).rest).toEqual(['-'])
    expect(parse(['check', '-']).rest).toEqual(['-'])
  })

  it('lets `-` sit beside flags and other files without reordering', () => {
    const parsed = parse(['push', 'a.md', '-', '--type', 'spec', 'b.md'])
    expect(parsed.rest).toEqual(['a.md', '-', 'b.md'])
    expect(parsed.flags.type).toBe('spec')
  })

  it('does not turn every leading dash into an argument', () => {
    // The narrow fix must stay narrow: these are options or bad ids, not stdin.
    expect(parse(['rm', '-y', 'abcdef12']).flags.yes).toBe(true)
    expect(() => parse(['view', '-'])).not.toThrow() // parse accepts it; requireId refuses it downstream
    expect(() => parse(['push', 'x.md', '-nope'])).toThrow(/Unknown option/)
  })
})
