import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    // 20 s, not vitest's 5 s default — the CI lane needs a budget that shared-runner noise cannot
    // cross. Measured at e85b3b258: one whole-package run on a loaded machine (load avg 214) reddened
    // 7 of 110 files with `Test timed out in 5000ms` (merchant-onboarding/page, AdminDashboard,
    // contest-locality, leaderboard-links, crypto/deposits, trading/fund/fund-wire, navigation-funnel),
    // and those same 7 files / 44 tests passed in isolation minutes later at the same commit — with the
    // slowest single test at 1892 ms warm. A 5 s ceiling is only 2.6x the warm cost, so it buys false
    // reds rather than catching real ones. Load-bearing, proven three ways: a throwaway 7 s test
    // reddens at the default, passes with this line, and reddens again after the file is restored
    // byte-identically (sha256 ca654a0b44b3).
    testTimeout: 20000,
    setupFiles: ['./vitest.setup.ts'],
    environmentOptions: {
      jsdom: { url: 'http://localhost:3001/' },
    },
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
})
