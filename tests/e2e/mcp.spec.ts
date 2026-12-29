import { expect, test } from "./fixtures";
import { openApp, openSettings } from "./helpers";

test("web Settings exposes the online MCP server section", async ({ page }) => {
  await openApp(page);
  const dialog = await openSettings(page);
  for (const label of ["Account", "Appearance", "Encryption", "MCP server", "Maintenance"]) {
    await expect(dialog.getByRole("button", { name: label, exact: true })).toBeVisible();
  }
  await dialog.getByRole("button", { name: "MCP server", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "MCP server" })).toBeVisible();
  await expect(dialog.getByLabel("Allow MCP writes")).toBeVisible();
  await expect(dialog.getByTestId("mcp-online-status")).toContainText("/api/mcp");
  await expect(dialog.getByTestId("mcp-snippet")).toContainText("/api/mcp");
  await expect(dialog.getByTestId("mcp-sidecar-path")).toHaveCount(0);
  await expect(dialog.getByTestId("mcp-bridge-status")).toHaveCount(0);
});

test("web Settings creates and shows an online MCP token", async ({ page }) => {
  await openApp(page);
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "MCP server", exact: true }).click();
  await dialog.getByLabel("MCP token name").fill("Test agent");
  await dialog.getByRole("button", { name: "Create MCP token" }).click();
  await expect(dialog.getByTestId("mcp-token-value")).toContainText("aum_");
  await expect(dialog.getByTestId("mcp-snippet")).toContainText("Bearer aum_");
  await expect(dialog.getByText("Test agent")).toBeVisible();
});
