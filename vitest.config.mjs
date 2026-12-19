import { defineConfig } from 'vitest/config';
// Integration tests share one running stack, so files run one after another.
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], fileParallelism: false, testTimeout: 180_000, hookTimeout: 120_000 } });
