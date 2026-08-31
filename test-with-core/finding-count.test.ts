/*
 * A blocking rule is one finding, even when it arrives from two lists.
 *
 * `mkdwn check` reported `data.errors` twice the number of rules a document actually broke — the
 * shipped proposal template came back with 6 for the three rules it violated, and `error.errors[]`
 * listed each one twice, so an agent iterating the list spent a turn "fixing" a line it had already
 * fixed. The cause is not a stray concat. `lint()` answers with every finding it made in
 * `LintResult.warnings`, and the blocking subset *again* in `LintResult.errors`; `prepareDocument`
 * then puts `lint.errors + paths.errors` in `Prepared.errors`. Any caller that joins
 * `Prepared.errors` with `Prepared.lint.warnings` — which is exactly how a refusal envelope gets
 * both the blockers and the advisories — double-counts every blocker by construction.
 *
 * So the count is asserted against the rule, not against a literal: the deduped list holds one entry
 * per distinct (code, line, message), and its blocking half holds the same set of blocking codes the
 * pipeline reported. The "the raw join is longer than the deduped one" assertion is the load-bearing
 * one. Without it the test would pass on a document that happens to contain no overlap, which is how
 * this survived as long as it did. (docs/build.md §45)
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The pair this file exists for: core's `prepareDocument` and the CLI's `dedupeNotes`. It used to
// sit in core's test directory reaching sideways into the CLI, which was a lie about where the
// contract lives — the defect was that two lists got joined without saying which one owns the count.
// Here both halves are reachable: core through the alias `npm run test:full` installs, the CLI
// through its own source. The fixture is copied rather than referenced (`fixtures/bad-doc.md`),
// because a released CLI is bundled from a tarball that ships no test data, and a premise assertion
// that silently skips is worth nothing.
import { prepareDocument } from '@mkdwn/core'
import { dedupeNotes } from '../src/output.js'

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const key = (note: { code: string; line?: number; message: string }) => `${note.code}\u0000${note.line ?? ''}\u0000${note.message}`
const distinct = (notes: readonly { code: string; line?: number; message: string }[]) => new Set(notes.map(key)).size

describe('a finding counted once', () => {
  it('is the same finding in every list it appears in', async () => {
    const prepared = await prepareDocument(fixture('bad-doc.md'), { docType: 'proposal' })
    // The premise, checked rather than assumed: the two lists the CLI joins overlap on every blocker.
    expect(prepared.errors.length).toBeGreaterThan(1)
    for (const blocking of prepared.errors) {
      expect(prepared.lint.warnings.map(key), `${blocking.code} should also be in lint.warnings`).toContain(key(blocking))
    }

    const raw = [...prepared.errors, ...prepared.lint.warnings]
    const deduped = dedupeNotes(raw)

    expect(raw.length, 'this fixture must contain the overlap the defect was made of').toBeGreaterThan(deduped.length)
    expect(deduped.length, 'one entry per distinct finding').toBe(distinct(raw))

    const blocking = deduped.filter((note) => note.severity === 'error')
    expect(blocking.length, 'the reported count must equal the distinct-rule count').toBe(distinct(prepared.errors))
    expect(blocking.map((note) => note.code).sort()).toEqual([...prepared.errors.map((note) => note.code)].sort())
  })

  it('keeps two findings that share a rule but not a line', () => {
    const notes = [
      { code: 'link_unresolved', severity: 'error', message: 'Link on line 7 points at "#".', line: 7 },
      { code: 'link_unresolved', severity: 'error', message: 'Link on line 9 points at "".', line: 9 },
      { code: 'link_unresolved', severity: 'error', message: 'Link on line 7 points at "#".', line: 7 },
    ] as const
    expect(dedupeNotes([...notes])).toHaveLength(2)
  })

  it('survives the server echoing the findings the CLI already has', async () => {
    // `push` joins its own lint with the server's echo of the same linter run: two sources, one copy
    // of each answer, or every warning on a published document prints twice.
    const prepared = await prepareDocument(fixture('render-corpus.md'), { docType: 'design-doc' })
    const local = [
      ...prepared.lint.warnings,
      ...prepared.frontmatterWarnings.map((message) => ({ code: 'frontmatter', severity: 'warn' as const, message })),
    ]
    expect(local.length).toBeGreaterThan(0)
    const merged = dedupeNotes([...local, ...local])
    expect(merged.length).toBe(local.length)
    expect(distinct(merged)).toBe(merged.length)
  })
})
