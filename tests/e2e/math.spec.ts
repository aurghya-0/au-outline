import { expect, test } from "@playwright/test";
import { openApp, startEmptyOutline } from "./helpers";

test("renders inline and display TeX math on blurred rows", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Euler $e^{i\\pi}+1=0$ and \\(x^2\\)");
  await page.keyboard.press("Enter");
  await page.keyboard.type("$$\\frac{a}{b}$$");
  await page.getByLabel("Outline title").click(); // blur commits and renders

  await expect(page.locator(".math-inline svg")).toHaveCount(2);
  await expect(page.locator(".math-inline").first()).toHaveAttribute(
    "aria-label",
    "Math: e^{i\\pi}+1=0",
  );

  // Focusing the first row blurs the second, rendering its display math; the
  // focused row stays raw TeX source.
  await page.locator(".row-text").first().dispatchEvent("mousedown", { bubbles: true, button: 0 });
  await expect(page.locator("textarea.row-textarea")).toHaveValue(
    "Euler $e^{i\\pi}+1=0$ and \\(x^2\\)",
  );
  await expect(page.locator(".math-display svg")).toHaveCount(1);
});

test("renders math in a node page title when not editing", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Formula $a^2+b^2=c^2$");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Child");
  await page.keyboard.press("Tab");
  await page.getByRole("button", { name: "Open node page" }).first().click();

  await expect(page.getByLabel("Page title")).toHaveValue("Formula $a^2+b^2=c^2$");
  await page.keyboard.press("Tab"); // blur title to render rich text + math
  await expect(page.locator(".node-page-title-display .math-inline svg")).toHaveCount(1);
  await expect(page.locator(".node-page-title-display")).toContainText("Formula");

  await page.locator(".node-page-title-display").click();
  await expect(page.getByLabel("Page title")).toHaveValue("Formula $a^2+b^2=c^2$");
});
