import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

test("Settings shows copyable MCP config per agent client", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Sync settings" });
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
