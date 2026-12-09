import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['node_modules', 'dist'],
    environment: 'node',
    // The release workflow runs `npm test` inside each package, where THIS config governs (the root config only governs a run from the root).
    // 5 s, vitest's default, failed `accepts until: "executed"` on a GitHub runner: it waits on two real polls. The same 60 s as the root
    // (remeasured 2026-12-08: a receipt built twelve ways took 18.4-20.6 s on 4 Linux CPUs, and timed out at 20 s).
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
