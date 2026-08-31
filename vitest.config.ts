import { defineConfig } from 'vitest/config'

/**
 * The suite that runs with no access to `mkdwn-core`, which is what a public clone has.
 *
 * `test/` holds the parts of the CLI that do not import core: the size/limit refusal arithmetic
 * (`sizes.test.ts`) and the whole MCP stdio bridge (`mcp.test.ts`), whose modules deliberately sit
 * on `client.ts`/`config.ts`/`output.ts` rather than on the pipeline. Everything that runs the
 * writing contract lives in `test-with-core/`, and `npm run test:full` runs it where the
 * implementation is on disk.
 *
 * The split is not convenience. `vendor/mkdwn-core` has types and no runtime, so a core-dependent
 * test executed here would fail at import — the loud outcome that was chosen over a stub that
 * would pass on invented numbers.
 */
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    pool: 'forks',
    testTimeout: 20000,
    reporters: ['default'],
  },
})
