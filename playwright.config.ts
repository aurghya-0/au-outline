import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  // All sync tests share one local Go + Postgres test server, so run files serially.
  workers: 1,
  // Headless shell 1260 cancels blob/data downloads on Windows ARM; full Chromium new-headless works.
  use: { baseURL: "http://localhost:4173", acceptDownloads: true, channel: "chromium" },
  webServer: [
    {
      command: "pnpm vite --port 4173 --strictPort",
      url: "http://localhost:4173",
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "node --import tsx scripts/sync-test-server.ts",
      url: "http://127.0.0.1:8787/api/health",
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
  ],
});
