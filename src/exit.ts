/**
 * Exit codes (docs/design.md §11.2). The number is the machine-readable half of the
 * contract; the JSON envelope carries the rest. Stable: additive changes only.
 */
export const EXIT = {
  OK: 0,
  NETWORK: 1,
  AUTH: 2,
  /** Your document or your arguments. The body names the rule and the fix. */
  INVALID: 3,
  /** A human is required. Re-run with --yes once you are sure. */
  CONFIRM: 4,
  GONE: 5,
} as const

export type ExitCode = (typeof EXIT)[keyof typeof EXIT]

/** Status → exit code, in one place so `mkdwn` and any future client agree. */
export function exitForStatus(status: number, code: string | undefined): ExitCode {
  if (status === 401 || status === 403) return EXIT.AUTH
  if (status === 404 || status === 410) return EXIT.GONE
  if (status === 429) return EXIT.NETWORK
  if (status >= 500) return EXIT.NETWORK
  if (code === 'quota_exceeded' || code === 'payload_too_large') return EXIT.INVALID
  return EXIT.INVALID
}

/** A failure that already knows its exit code, so the dispatcher never re-derives it. */
export class CliError extends Error {
  constructor(
    readonly exit: ExitCode,
    readonly code: string,
    message: string,
    readonly hint?: string,
    readonly detail: unknown = null,
  ) {
    super(message)
    this.name = 'CliError'
  }
}

/**
 * A refusal whose machine envelope is already on stdout.
 *
 * `push` writes a refusal envelope itself, because the findings it carries (`error.errors[]`, one entry per
 * broken rule with a code, line, and fix) are richer than the generic `CliError` envelope can express — the
 * `CliError.detail` channel is structurally ambiguous between a bare note list and an embedded server
 * Problem, and a lint refusal is neither. But a command that has written the envelope must not then throw a
 * `CliError` either: the dispatcher would write a second JSON document, and the pair is not valid JSON —
 * `JSON.parse` dies with "unexpected character after JSON", which reads as a corrupt server rather than a
 * refused document. This type exists to carry the exit code across that gap.
 */
export class RefusalReported extends Error {
  constructor(readonly exit: ExitCode = EXIT.INVALID) {
    super('refusal already written')
    this.name = 'RefusalReported'
  }
}
