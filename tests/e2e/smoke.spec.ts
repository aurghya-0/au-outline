import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

test("shell renders, creates the first outline and reports startup stages", async ({ page }) => {
  await openApp(page);
  await expect(page.getByRole("heading", { name: "au-outline" })).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Outlines" })).toContainText("My outline");
  await expect(page.locator(".outline-empty")).toContainText("Empty outline");
  await expect(page.getByRole("status")).toContainText("Saved locally");
  await expect
    .poll(() => page.evaluate(() => window.__startupMarks?.map((m) => m.stage) ?? []))
    .toEqual(["webview_boot", "react_mounted", "interactive", "outline_ready"]);
});

test("theme switch overrides a dark system preference and persists", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openApp(page);
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", "dark");

  await page.getByRole("button", { name: "Switch to light mode" }).click();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(page.getByRole("button", { name: "Switch to dark mode" })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe("rgb(244, 240, 230)");

  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe("rgb(244, 240, 230)");

  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe("rgb(23, 22, 20)");
});

test("four palettes combine with light/dark mode, sidebar and Settings, and persist", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openApp(page);
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-palette", "red");
  await expect(html).toHaveAttribute("data-theme", "light");

  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Appearance" }).click();
  await expect(dialog.getByRole("heading", { name: "Appearance" })).toBeVisible();

  const palettes = {
    blue: { label: "Blue", light: "rgb(237, 242, 245)", dark: "rgb(17, 24, 30)" },
    grey: { label: "Grey", light: "rgb(242, 241, 238)", dark: "rgb(22, 22, 21)" },
    red: { label: "Red", light: "rgb(244, 240, 230)", dark: "rgb(23, 22, 20)" },
    purple: { label: "Purple", light: "rgb(243, 239, 245)", dark: "rgb(21, 17, 24)" },
  } as const;

  for (const [id, palette] of Object.entries(palettes) as Array<
    [keyof typeof palettes, (typeof palettes)[keyof typeof palettes]]
  >) {
    await dialog.getByRole("button", { name: `${palette.label} palette` }).click();
    await expect(html).toHaveAttribute("data-palette", id);
    await dialog.getByRole("button", { name: "Light mode" }).click();
    await expect(html).toHaveAttribute("data-theme", "light");
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe(palette.light);
    await dialog.getByRole("button", { name: "Dark mode" }).click();
    await expect(html).toHaveAttribute("data-theme", "dark");
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe(palette.dark);
  }

  await dialog.getByRole("button", { name: "Back" }).click();
  const sidebar = page.getByRole("complementary", { name: "Outlines" });
  await sidebar.getByRole("button", { name: "Use blue palette" }).click();
  await expect(html).toHaveAttribute("data-palette", "blue");
  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(html).toHaveAttribute("data-palette", "blue");
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe(palettes.blue.dark);
});
