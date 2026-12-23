import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // This suite is process-heavy: most tests spawn external tools (`where`, fakes, objdump).
    // The 5s default is too tight when workers run in parallel on a loaded machine.
    testTimeout: 15_000,
    coverage: {
      // Only the project's own sources: the vendored rea/ engine (10k files) and the scripts
      // are not under test and were drowning the report at 0%.
      include: ["src/**/*"],
      reporter: ["text", "json", "html"]
    }
  }
});
