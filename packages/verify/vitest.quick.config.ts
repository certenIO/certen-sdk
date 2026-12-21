import { defineConfig, mergeConfig } from 'vitest/config';
import full from './vitest.config.js';

// The quick set: every test file of the full suite, with the big Go-written sweeps cut to one case of each operation and verdict (test/helpers/quick.ts).
// For a push. The full suite (`npm test`) is the one that counts.
export default mergeConfig(full, defineConfig({ test: { env: { CERTEN_VERIFY_QUICK: '1' } } }));
