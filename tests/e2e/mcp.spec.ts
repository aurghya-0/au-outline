import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

test("Settings shows copyable MCP config per agent client", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "MCP server", exact: true }).click();
  const snippet = dialog.getByTestId("mcp-snippet");
  await expect(snippet).toContainText("Claude Code");
  await expect(snippet).toContainText("claude mcp add --scope user au-outline");
  await expect(snippet).toContainText('"command": "au-outline-mcp"');
  await dialog.getByLabel("MCP client").selectOption("codex");
  await expect(snippet).toContainText("OpenAI Codex");
  await expect(snippet).toContainText("[mcp_servers.au-outline]");
  await expect(snippet).toContainText("codex mcp add au-outline -- au-outline-mcp");
  await expect(dialog.getByRole("button", { name: "Copy MCP config" })).toBeVisible();
});

test("MCP writes are opt-in and the toggle persists in settings", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Settings" }).click();
  let dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "MCP server", exact: true }).click();
  const checkbox = dialog.getByLabel("Allow MCP writes");
  await expect(checkbox).not.toBeChecked();
  await expect(dialog.getByTestId("mcp-bridge-status")).toContainText("desktop app");
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("au-outline:settings") ?? "")).toContain(
    '"mcpAllowWrites":true',
  );
  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  await page.reload();
  await page.getByRole("button", { name: "Settings" }).click();
  dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "MCP server", exact: true }).click();
  await expect(dialog.getByLabel("Allow MCP writes")).toBeChecked();
});
