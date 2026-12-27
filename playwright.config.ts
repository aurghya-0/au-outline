import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  // All sync tests share one local fake-R2 server, so run files serially.
  workers: 1,
  use: { baseURL: "http://localhost:4173", acceptDownloads: true },
  webServer: [
    {
      command: "pnpm vite --port 4173 --strictPort",
      url: "http://localhost:4173",
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "node --import tsx scripts/sync-test-server.ts",
      url: "http://127.0.0.1:8787/health",
      reuseExistingServer: !process.env.CI,
    },
  ],
});
