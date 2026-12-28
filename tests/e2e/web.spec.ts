import { expect, test } from "@playwright/test";
import {
  countStoredRecords,
  expectLines,
  openApp,
  readStoredIndex,
  startEmptyOutline,
} from "./helpers";

test("web data persists in IndexedDB without localStorage outline or secret storage", async ({
  page,
}) => {
  await openApp(page);
  await page.getByLabel("Outline title").fill("Indexed note");
  await page.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(page);
  await page.keyboard.type("Stored in IndexedDB");
  await page.getByLabel("Outline title").click();
  await expectLines(page, ["Stored in IndexedDB"]);

  await expect.poll(() => countStoredRecords(page)).toBeGreaterThan(0);
  const index = await readStoredIndex(page);
  expect(index.outlines.some((outline) => outline.title === "Indexed note")).toBe(true);

  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(page.getByLabel("Outline title")).toHaveValue("Indexed note");
  await expectLines(page, ["Stored in IndexedDB"]);

  const localKeys = await page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith("au-outline:")),
  );
  expect(localKeys.filter((key) => key.includes("jounral") || key.includes("journal"))).toEqual([]);
  expect(localKeys).not.toContain("au-outline:token");
  expect(localKeys).not.toContain("au-outline:e2e-key");
  expect(localKeys).not.toContain("au-outline:settings");
  expect(localKeys.some((key) => key.startsWith("au-outline:outline:"))).toBe(false);
});

test("a second tab reports the open-in-another-tab lock and opens after the first closes", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const first = await context.newPage();
  await openApp(first);
  await first.getByLabel("Outline title").fill("Locked outline");
  await first.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(first);
  await first.keyboard.type("locked note");
  await first.getByLabel("Outline title").click();
  await expectLines(first, ["locked note"]);

  const second = await context.newPage();
  await second.goto("/");
  await expect(second.getByText(/open in another tab/).first()).toBeVisible({ timeout: 10_000 });
  await expect(second.getByLabel("Outline title")).toHaveCount(0);

  await first.close();
  await second.reload();
  await second.getByLabel("Outline title").waitFor({ timeout: 10_000 });
  await expect(second.getByLabel("Outline title")).toHaveValue("Locked outline");
  await expectLines(second, ["locked note"]);
  await context.close();
});
