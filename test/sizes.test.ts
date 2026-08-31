import { describe, expect, it } from 'vitest'
import { bytes, exactBytes } from '../src/output.js'

/*
 * Two refusals that were unactionable, both found by the CLI harness publishing a file exactly one byte
 * over the cap (docs/build.md §55 traces the report back to `check:cli`).
 *
 *   is 5.0 MiB; the limit is 5 MB.
 *   is 5.0 MiB; the limit is 5.0 MiB.
 *
 * Rounding is fine on a quota line, where the reader wants an order of magnitude. On a *limit* it destroys
 * the only fact the message exists to convey — by how much am I over — and the reader is by construction
 * someone who sized their document to the number in the docs. The limit side was wrong twice over: `bytes`
 * chose MiB for the value and the string hardcoded "MB", two units for one number.
 */
describe('a size refusal states arithmetic, not rounding', () => {
  const LIMIT = 5 * 1024 * 1024

  it('renders exact, grouped bytes', () => {
    expect(exactBytes(LIMIT)).toBe('5,242,880')
    expect(exactBytes(LIMIT + 1)).toBe('5,242,881')
    expect(exactBytes(0)).toBe('0')
    // No unit in the function: the caller's sentence carries "bytes", so it can never disagree with itself.
    expect(exactBytes(LIMIT)).not.toMatch(/[KMG]i?B/)
  })

  it('keeps a one-byte overrun visible instead of rounding it away', () => {
    // The whole point. Under the old message both sides of this compared equal.
    expect(exactBytes(LIMIT + 1)).not.toBe(exactBytes(LIMIT))
    const over = `is ${exactBytes(LIMIT + 1)} bytes; the limit is ${exactBytes(LIMIT)} bytes.`
    expect(over).toContain('5,242,881')
    expect(over).toContain('5,242,880')
    // And it must still read as prose, not as two numbers that happen to differ in the last digit.
    expect(Number(over.match(/([\d,]+) bytes/g)![0].replace(/\D/g, ''))).toBeGreaterThan(LIMIT)
  })

  it('does not disturb the human-facing form the quota line still uses', () => {
    // `bytes()` is used by the quota summary and the reader's size line. Those want "5.0 MiB", and a
    // refusal message is not a reason to make a dashboard column harder to scan.
    expect(bytes(LIMIT)).toBe('5.0 MiB')
    expect(bytes(1024)).toBe('1.0 KiB')
    expect(bytes(3 * 1024 * 1024 + 1)).toMatch(/MiB/)
  })
})
