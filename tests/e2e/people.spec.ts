import { expect, test } from "./fixtures";
import {
  loginViaApi,
  openApp,
  outlineLines,
  startEmptyOutline,
} from "./helpers";

test("people directory creates private profiles, inserts mentions, renames and unlinks them", async ({
  page,
}) => {
  await openApp(page);
  await page.getByLabel("Outline title").fill("People notes");
  await page.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(page);

  await page.getByRole("button", { name: "People", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "People" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Add person" }).click();
  await dialog.getByLabel("Name").fill("Alice");
  await dialog.getByLabel("Email").fill("alice@example.com");
  await dialog.getByLabel("Phone").fill("+1 555 0100");
  await dialog.getByLabel("Designation").fill("Product lead");
  await dialog.getByLabel("Relation").fill("Client");
  await dialog.getByLabel("Notes").fill("Met at launch");
  await dialog.getByRole("button", { name: "Create person" }).click();
  await expect(dialog.locator(".people-list")).toContainText("Alice");
  await dialog.getByRole("button", { name: "Close People" }).click();
  await expect(dialog).toBeHidden();

  const textarea = page.locator("textarea.row-textarea");
  await textarea.fill("Call @");
  const listbox = page.getByRole("listbox", { name: "People" });
  await expect(listbox).toBeVisible();
  await page.keyboard.type("Alic");
  await expect(listbox).toContainText("Alice");
  await page.keyboard.press("Enter");
  await expect(textarea).toHaveValue(/@\[Alice\]\(au-person:p_[A-Za-z0-9_-]+\)/);
  const rawDraft = await textarea.inputValue();
  expect(rawDraft).not.toContain("alice@example.com");
  expect(rawDraft).not.toContain("+1 555 0100");
  await page.keyboard.press("Enter");
  await expect.poll(() => outlineLines(page)).toContain("Call @Alice");

  const chip = page.locator(".mention-ref", { hasText: "@Alice" });
  await expect(chip).toBeVisible();
  await chip.click();
  const card = page.getByRole("dialog", { name: "Person profile" });
  await expect(card).toContainText("Alice");
  await expect(card).toContainText("alice@example.com");
  await expect(card).toContainText("+1 555 0100");
  await expect(card).toContainText("Product lead");
  await expect(card).toContainText("Met at launch");
  await card.getByRole("button", { name: "Edit in People" }).click();
  const people = page.getByRole("dialog", { name: "People" });
  await expect(people.getByLabel("Name")).toHaveValue("Alice");

  // Rename updates the mention in the live outline and the directory chip.
  await people.getByLabel("Name").fill("Alicia");
  await people.getByRole("button", { name: "Save", exact: true }).click();
  await expect(people.locator(".people-list")).toContainText("Alicia");
  await people.getByRole("button", { name: "Close People" }).click();
  await expect(page.locator(".mention-ref", { hasText: "@Alicia" })).toBeVisible();
  await expect.poll(() => page.locator('[data-testid="outline-row"]').first().innerText()).toContain("@Alicia");

  // Normal search finds the displayed mention name.
  await page.keyboard.press("Control+f");
  await page.getByLabel("Search outline").fill("Alicia");
  await expect(page.getByText(/1 match/)).toBeVisible();
  await page.keyboard.press("Escape");

  // Reload keeps the profile and mention, and deleting retains the last visible name.
  await page.reload();
  await page.getByLabel("Outline title").waitFor({ timeout: 15_000 });
  await expect(page.locator("textarea.row-textarea")).toHaveValue(/@\[Alicia\]\(au-person:p_/);
  await page.locator('[data-testid="outline-row"]').nth(1).click();
  await expect(page.locator(".mention-ref", { hasText: "@Alicia" })).toBeVisible();
  await page.getByRole("button", { name: "People", exact: true }).click();
  const afterReload = page.getByRole("dialog", { name: "People" });
  await afterReload.locator(".people-list-item", { hasText: "Alicia" }).click();
  await expect(afterReload.getByLabel("Email")).toHaveValue("alice@example.com");
  await afterReload.getByRole("button", { name: "Close People" }).click();
  await page.getByRole("button", { name: "People", exact: true }).click();
  const peopleAgain = page.getByRole("dialog", { name: "People" });
  await peopleAgain.locator(".people-list-item", { hasText: "Alicia" }).click();
  await peopleAgain.getByRole("button", { name: "Delete person" }).click();
  await peopleAgain.locator(".people-delete-confirm").getByRole("button", { name: "Delete person" }).click();
  await expect(peopleAgain.locator(".people-list-item", { hasText: "Alicia" })).toHaveCount(0);
  await peopleAgain.getByRole("button", { name: "Close People" }).click();

  await expect(page.locator(".mention-ref")).toHaveCount(0);
  const rawLine = await page.locator('[data-testid="outline-row"]').first().innerText();
  expect(rawLine).toContain("@Alicia");
  expect(rawLine).not.toContain("au-person:");

  // Re-open the row: the stored CRDT text is plain unlinked text, not contact details.
  await page.locator('[data-testid="outline-row"]').first().click();
  await expect(page.locator("textarea.row-textarea")).toHaveValue("Call @Alicia");
});

test("people sync between devices and remain hidden from outline resources", async ({
  browser,
  page,
}) => {
  await openApp(page);
  await page.getByLabel("Outline title").fill("Shared directory test");
  await page.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(page);
  await page.getByRole("button", { name: "People", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "People" });
  await dialog.getByRole("button", { name: "Add person" }).click();
  await dialog.getByLabel("Name").fill("Bob");
  await dialog.getByLabel("Email").fill("bob@example.com");
  await dialog.getByRole("button", { name: "Create person" }).click();
  await expect(dialog.locator(".people-list")).toContainText("Bob");
  await dialog.getByRole("button", { name: "Close People" }).click();

  await expect
    .poll(async () => {
      const res = await page.request.get("/api/outlines");
      const json = (await res.json()) as { outlines: Array<{ id: string }> };
      return json.outlines.some((outline) => outline.id.startsWith("people"));
    })
    .toBe(false);
  await expect
    .poll(async () => {
      const res = await page.request.get("/api/people/changes?since=0");
      return res.ok();
    })
    .toBe(true);

  const ctx = await browser.newContext();
  const second = await ctx.newPage();
  await loginViaApi(second);
  await second.goto("/");
  await second.getByLabel("Outline title").waitFor({ timeout: 15_000 });
  await second.getByRole("button", { name: "People", exact: true }).click();
  const secondPeople = second.getByRole("dialog", { name: "People" });
  await expect(secondPeople.locator(".people-list")).toContainText("Bob", { timeout: 15_000 });
  await expect(secondPeople.getByLabel("Search people")).toBeVisible();
  await secondPeople.getByLabel("Search people").fill("bob@example.com");
  await expect(secondPeople.locator(".people-list")).toContainText("Bob");
  await secondPeople.getByRole("button", { name: "Close People" }).click();
  await ctx.close();
});

test("mentions work in the node page title and open the profile", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "People", exact: true }).click();
  const directory = page.getByRole("dialog", { name: "People" });
  await directory.getByRole("button", { name: "Add person" }).click();
  await directory.getByLabel("Name").fill("Carol");
  await directory.getByLabel("Designation").fill("Engineer");
  await directory.getByRole("button", { name: "Create person" }).click();
  await directory.getByRole("button", { name: "Close People" }).click();
  await startEmptyOutline(page);
  await page.keyboard.type("Project");
  await page.getByRole("button", { name: "Open node page" }).click();
  const title = page.getByLabel("Page title");
  await expect(title).toBeVisible();
  await title.fill("Owner @");
  const listbox = page.getByRole("listbox", { name: "People" });
  await expect(listbox).toBeVisible();
  await page.keyboard.type("Car");
  await page.keyboard.press("Enter");
  await expect(title).toHaveValue(/@\[Carol\]\(au-person:p_[A-Za-z0-9_-]+\)/);
  await title.press("Tab");
  const chip = page.locator(".node-page-title-display .mention-ref", { hasText: "@Carol" });
  await expect(chip).toBeVisible();
  await chip.click();
  const card = page.getByRole("dialog", { name: "Person profile" });
  await expect(card).toContainText("Carol");
  await expect(card).toContainText("Engineer");
});

test("@ picker creates a new person when there is no match", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  const textarea = page.locator("textarea.row-textarea");
  await textarea.fill("Ask @Dana");
  const listbox = page.getByRole("listbox", { name: "People" });
  await expect(listbox).toBeVisible();
  await expect(listbox).toContainText("Create “Dana”");
  await page.keyboard.press("Enter");
  await expect(textarea).toHaveValue(/@\[Dana\]\(au-person:p_[A-Za-z0-9_-]+\)/);
  await page.keyboard.press("Enter");
  const chip = page.locator(".mention-ref", { hasText: "@Dana" });
  await expect(chip).toBeVisible();
  await chip.click();
  const card = page.getByRole("dialog", { name: "Person profile" });
  await expect(card).toContainText("Dana");
  await card.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "People", exact: true }).click();
  const directory = page.getByRole("dialog", { name: "People" });
  await expect(directory.locator(".people-list")).toContainText("Dana");
  await directory.getByRole("button", { name: "Close People" }).click();
});

test("mobile header More menu opens the People directory", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  const header = page.locator(".web-header");
  await header.getByRole("button", { name: "More actions" }).click();
  await page.locator(".web-mobile-more-menu").getByRole("button", { name: "People", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "People" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Search people")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
