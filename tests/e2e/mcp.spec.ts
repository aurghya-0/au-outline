import { expect, test } from "@playwright/test";
import { openApp, openSettings } from "./helpers";

test("web Settings hides the desktop-only MCP server section", async ({ page }) => {
  await openApp(page);
  const dialog = await openSettings(page);
  await expect(dialog.getByRole("button", { name: "MCP server", exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel("Allow MCP writes")).toHaveCount(0);
  for (const label of ["Sync", "Appearance", "Encryption", "Maintenance"]) {
    await expect(dialog.getByRole("button", { name: label, exact: true })).toBeVisible();
  }
});

test("web Settings does not expose MCP bridge controls", async ({ page }) => {
  await openApp(page);
  const dialog = await openSettings(page);
  await expect(dialog.getByTestId("mcp-snippet")).toHaveCount(0);
  await expect(dialog.getByTestId("mcp-sidecar-path")).toHaveCount(0);
  await expect(dialog.getByTestId("mcp-bridge-status")).toHaveCount(0);
});
