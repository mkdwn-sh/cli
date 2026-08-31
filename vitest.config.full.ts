import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/**
 * The full suite, including the tests that execute the writing contract.
 *
 * Needs the real `@mkdwn/core`, resolved in the same order as `scripts/bundle.mjs`: `$MKDWN_CORE`,
 * then a sibling `../mkdwn-core` checkout, then whatever `node_modules/@mkdwn/core` an
 * `npm i --no-save <tarball>` put down. No alias is installed when none of those exist: without
 * the implementation these tests fail at import rather than quietly passing against a stub, which
 * is the property that made this split safe to do at all.
 */
const candidates = [process.env.MKDWN_CORE, resolve('..', 'mkdwn-core'), resolve('node_modules', '@mkdwn', 'core')]
  .filter(Boolean)
  .map((dir) => resolve(dir as string))
const core = candidates.find((dir) => existsSync(resolve(dir, 'dist/index.js')))

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'test-with-core/**/*.test.ts'],
    environment: 'node',
    pool: 'forks',
    testTimeout: 20000,
    reporters: ['default'],
  },
  resolve: core ? { alias: { '@mkdwn/core': resolve(core, 'dist/index.js') } } : {},
})
