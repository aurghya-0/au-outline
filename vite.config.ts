import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const isTest = !!process.env.VITEST;

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  ...(isTest
    ? {}
    : {
        resolve: {
          alias: [{ find: /^loro-crdt$/, replacement: "loro-crdt/web" }],
        },
      }),
  server: { port: 1420, strictPort: true },
  test: { include: ["src/**/*.test.ts", "sync-worker/**/*.test.ts"], environment: "node" },
});
