import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    globals: true,
    include: ["tests/**/*.test.ts"],
    // HOME is redirected to a temp dir so no test touches the real config;
    // `unstubGlobals` lets `stubFetch` replace `fetch` per test file.
    setupFiles: ["./tests/setup.ts"],
    unstubGlobals: true,
    clearMocks: true,
    restoreMocks: true,
    fsModuleCache: true,
  },
});
