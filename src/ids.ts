/** User-supplied ids are allowed to be the cosmetic form the CLI prints. */
export function cleanId(value: string): string {
  const first = (value ?? '').trim().split(/[#?]/)[0]!.split('/')[0]!.split('-')[0]!.toLowerCase()
  return first
}

export const DOC_ID = /^[2-9a-z]{8}$/

export function looksLikeId(value: string): boolean {
  return DOC_ID.test(cleanId(value))
}

/** Turn `/Users/me/x.md` into `~/x.md` for messages a human reads. */
export function tilde(path: string): string {
  const home = process.env.HOME ?? ''
  return home && path.startsWith(home) ? `~${path.slice(home.length)}` : path
}
