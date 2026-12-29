import { expect, test } from "./fixtures";
import { openApp, startEmptyOutline } from "./helpers";

test("shell renders, creates the first outline and reports startup stages", async ({ page }) => {
  await openApp(page);
  await expect(page.getByRole("heading", { name: "au-outline" })).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Outlines" })).toContainText("My outline");
  await expect(page.locator(".outline-empty")).toContainText("Empty outline");
  await expect(page.getByTestId("sync-status")).toBeVisible();
  await expect(page.getByText("Saved locally")).toHaveCount(0);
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
    .toBe("rgb(246, 246, 247)");

  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe("rgb(246, 246, 247)");

  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe("rgb(14, 15, 18)");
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
    blue: { label: "Blue", light: "rgb(246, 246, 247)", dark: "rgb(14, 15, 18)" },
    grey: { label: "Grey", light: "rgb(246, 246, 247)", dark: "rgb(14, 15, 18)" },
    red: { label: "Red", light: "rgb(246, 246, 247)", dark: "rgb(14, 15, 18)" },
    purple: { label: "Purple", light: "rgb(246, 246, 247)", dark: "rgb(14, 15, 18)" },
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

test("writing font options switch serif, sans and monospace and persist", async ({ page }) => {
  await openApp(page);
  const html = page.locator("html");
  await startEmptyOutline(page);
  await page.keyboard.type("Font sample");
  await page.getByLabel("Outline title").click();
  await expect(html).toHaveAttribute("data-font", "serif");
  const rowFont = () =>
    page.locator(".row-text, .row-edit").first().evaluate((el) => getComputedStyle(el).fontFamily);
  await expect.poll(rowFont).toContain("Sitka Text");

  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Appearance" }).click();
  await expect(dialog.getByRole("button", { name: "Serif writing font" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await dialog.getByRole("button", { name: "Sans writing font" }).click();
  await expect(html).toHaveAttribute("data-font", "sans");
  await dialog.getByRole("button", { name: "Monospace writing font" }).click();
  await expect(html).toHaveAttribute("data-font", "mono");
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect.poll(rowFont).toContain("Cascadia Mono");

  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(html).toHaveAttribute("data-font", "mono");
  await expect.poll(rowFont).toContain("Cascadia Mono");
});
