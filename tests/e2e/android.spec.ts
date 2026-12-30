import { devices, expect, test } from "@playwright/test";

const { userAgent, viewport, hasTouch, isMobile } = devices["Pixel 7"];
test.use({ userAgent, viewport, hasTouch, isMobile });

test("Android settings renders while signed out on the native origin", async ({ page, baseURL }) => {
  // Release builds are served from a plain-http origin that is not a valid sync URL.
  await page.route("http://tauri.localhost/**", async (route) => {
    const url = route.request().url().replace("http://tauri.localhost", baseURL!);
    await route.fulfill({ response: await route.fetch({ url }) });
  });
  await page.addInitScript(() => {
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        unregisterCallback: () => {},
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        invoke: async (cmd: string) =>
          cmd === "outline_open" ? { snapshotB64: null, recordsB64: [] } : null,
      },
    });
  });
  await page.goto("http://tauri.localhost/");
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("button", { name: "Settings" }).click();

  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByRole("heading", { name: "Sync" })).toBeVisible();
  await settings.getByRole("button", { name: "MCP server" }).click();
  await expect(settings.getByText("<sync URL>/api/mcp")).toBeVisible();
});
