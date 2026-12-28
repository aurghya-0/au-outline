import { expect, test } from "./fixtures";
import {
  SYNC_API,
  configureSync,
  expectLines,
  openApp,
  openSettings,
  readStoredIndex,
  resetSyncServer,
  serverDump,
  startEmptyOutline,
} from "./helpers";

test.describe.configure({ timeout: 120_000 });

test("end-to-end encryption locks on web reload, unlocks, and decrypts on a second device", async ({
  browser,
}) => {
  await resetSyncServer();
  const contextA = await browser.newContext();
  const a = await contextA.newPage();
  await openApp(a);
  await configureSync(a);
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  const before = await serverDump();
  const beforeShas = new Set([
    ...before.updates.map((item) => item.sha256),
    ...before.snapshots.map((item) => item.sha256),
  ]);

  const dialog = await openSettings(a);
  await dialog.getByRole("button", { name: "Encryption", exact: true }).click();
  await dialog.getByLabel("Encryption passphrase").fill("correct horse battery");
  await dialog.getByRole("button", { name: "Enable encryption", exact: true }).click();
  const recoveryCode =
    (await dialog.getByTestId("recovery-code").textContent({ timeout: 15_000 }))?.trim() ?? "";
  expect(recoveryCode).toMatch(/^aur1:/);
  await expect(dialog.getByText("Encryption enabled")).toBeVisible();
  await dialog.getByRole("button", { name: "Back", exact: true }).click();

  await a.getByLabel("Outline title").fill("Secret");
  await a.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(a);
  await a.keyboard.type("A private note");
  await a.getByLabel("Outline title").click();
  await a.getByRole("button", { name: "Sync now" }).click();
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  const after = await serverDump();
  const newItems = [...after.updates, ...after.snapshots].filter(
    (item) => !beforeShas.has(item.sha256),
  );
  expect(newItems.length).toBeGreaterThan(0);
  for (const item of newItems) {
    const encoded = after.blobs[item.sha256];
    expect(encoded).toBeTruthy();
    const bytes = new Uint8Array(Buffer.from(encoded!, "base64"));
    expect(bytes[4]! & 0x01).toBe(1);
    expect(new TextDecoder().decode(bytes)).not.toContain("private note");
    expect(new TextDecoder().decode(bytes)).not.toContain("Secret");
  }

  // Web is memory-only for the E2E key: reload keeps local data but locks sync.
  await a.reload();
  await a.getByLabel("Outline title").waitFor();
  await expectLines(a, ["A private note"]);
  await expect(a.getByTestId("sync-status")).toHaveText(/Sync locked/);

  const lockDialog = await openSettings(a);
  await lockDialog.getByRole("button", { name: "Encryption", exact: true }).click();
  await lockDialog.getByLabel("Encryption passphrase").fill("wrong passphrase");
  await lockDialog.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(lockDialog.getByRole("alert")).toContainText("wrong passphrase");
  await lockDialog.getByLabel("Encryption passphrase").fill("correct horse battery");
  await lockDialog.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(lockDialog.getByText("Encryption unlocked")).toBeVisible();
  await lockDialog.getByRole("button", { name: "Back", exact: true }).click();
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  const lockAgain = await openSettings(a);
  await lockAgain.getByRole("button", { name: "Encryption", exact: true }).click();
  await lockAgain.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(lockAgain.getByText("Encryption locked")).toBeVisible();
  await lockAgain.getByRole("button", { name: "Back", exact: true }).click();
  await expect(a.getByTestId("sync-status")).toHaveText(/Sync locked/);
  const unlockAgain = await openSettings(a);
  await unlockAgain.getByRole("button", { name: "Encryption", exact: true }).click();
  await unlockAgain.getByLabel("Encryption passphrase").fill("correct horse battery");
  await unlockAgain.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(unlockAgain.getByText("Encryption unlocked")).toBeVisible();
  await unlockAgain.getByRole("button", { name: "Back", exact: true }).click();
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  // Second device: sign in, import recovery key, discover and decrypt A's outline.
  const contextB = await browser.newContext();
  const b = await contextB.newPage();
  await openApp(b);
  const dialogB = await openSettings(b);
  await dialogB.getByRole("button", { name: "Encryption", exact: true }).click();
  await dialogB.getByLabel("Encryption passphrase").fill("second device passphrase");
  await dialogB.getByLabel("Recovery key").fill(recoveryCode);
  await dialogB.getByRole("button", { name: "Use recovery key", exact: true }).click();
  await expect(dialogB.getByText("Recovery key imported")).toBeVisible({ timeout: 15_000 });
  await dialogB.getByRole("button", { name: "Back", exact: true }).click();
  const sidebarB = b.getByRole("complementary", { name: "Outlines" });
  await expect(sidebarB.getByRole("button", { name: /Secret|Synced outline/ }).first()).toBeVisible({
    timeout: 15_000,
  });
  await sidebarB.getByRole("button", { name: /Secret|Synced outline/ }).first().click();
  await expectLines(b, ["A private note"]);
  await expect(b.getByLabel("Outline title")).toHaveValue("Secret", { timeout: 15_000 });
  await contextA.close();
  await contextB.close();
});

test("web login uses an HttpOnly cookie; device tokens work until revoked", async ({
  browser,
}) => {
  await resetSyncServer();
  const context = await browser.newContext();
  const page = await context.newPage();
  await openApp(page);
  const dialog = await openSettings(page);
  const cookies = await context.cookies();
  const session = cookies.find((cookie) => cookie.name === "au_session");
  expect(session?.httpOnly).toBe(true);
  expect(session?.sameSite).toBe("Lax");
  expect(await page.evaluate(() => localStorage.getItem("au-outline:token"))).toBeNull();

  await dialog.getByLabel("Device name").fill("Laptop");
  await dialog.getByRole("button", { name: "Create device token", exact: true }).click();
  const token = (await dialog.getByTestId("device-token").textContent())?.trim() ?? "";
  expect(token).toMatch(/^auo_/);
  const authorized = await fetch(`${SYNC_API}/api/outlines`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(authorized.status).toBe(200);

  await dialog.getByRole("button", { name: "Revoke Laptop", exact: true }).click();
  await expect(dialog.getByText("Device revoked")).toBeVisible();
  const revoked = await fetch(`${SYNC_API}/api/outlines`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(revoked.status).toBe(401);

  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByLabel("Outline title").fill("Cookie outline");
  await page.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(page);
  await page.keyboard.type("Synced with cookie");
  await page.getByLabel("Outline title").click();
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  const dump = await serverDump();
  expect(dump.outlines.some((outline) => outline.id && outline.deletedAt === null)).toBe(true);

  const signOutDialog = await openSettings(page);
  await signOutDialog.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.locator(".home-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel("Outline title")).toHaveCount(0);
  expect((await context.cookies()).find((cookie) => cookie.name === "au_session")).toBeUndefined();
  await page.reload();
  await expect(page.locator(".home-page")).toBeVisible();
  await expect(page.getByLabel("Outline title")).toHaveCount(0);
  await context.close();
});

test("background sync catches up idle outlines and updates discovered titles", async ({ browser }) => {
  await resetSyncServer();
  const contextA = await browser.newContext();
  const a = await contextA.newPage();
  await openApp(a);
  await a.getByLabel("Outline title").fill("First");
  await a.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(a);
  await a.keyboard.type("One body");
  await a.getByLabel("Outline title").click();
  await configureSync(a);
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  await a.getByRole("button", { name: "+ New outline" }).click();
  await a.getByLabel("Outline title").fill("Second");
  await a.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(a);
  await a.keyboard.type("Two body");
  // Switch back before the 2 s active-outline push debounce fires: Second is idle.
  const sidebarA = a.getByRole("complementary", { name: "Outlines" });
  await sidebarA.getByRole("button", { name: "First", exact: true }).click();
  await a.getByRole("button", { name: "Sync now" }).click();
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  const index = await readStoredIndex(a);
  expect(index.outlines).toHaveLength(2);
  const ids = index.outlines.map((outline) => outline.id);
  await expect
    .poll(async () => {
      const dump = await serverDump();
      return ids.every((id) => dump.updates.some((update) => update.outlineId === id));
    })
    .toBe(true);

  const contextB = await browser.newContext();
  const b = await contextB.newPage();
  await openApp(b);
  await configureSync(b);
  const sidebarB = b.getByRole("complementary", { name: "Outlines" });
  await expect(sidebarB.getByRole("button", { name: "Second", exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(sidebarB.getByRole("button", { name: "First", exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await sidebarB.getByRole("button", { name: "Second", exact: true }).click();
  await expectLines(b, ["Two body"]);
  await contextA.close();
  await contextB.close();
});

test("deleting an outline locally or on the server removes it on other devices", async ({
  browser,
}) => {
  await resetSyncServer();
  const contextA = await browser.newContext();
  const a = await contextA.newPage();
  await openApp(a);
  await a.getByLabel("Outline title").fill("KeepRemote");
  await a.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(a);
  await a.keyboard.type("Shared body");
  await a.getByLabel("Outline title").click();
  await configureSync(a);
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  const outlineId = (await readStoredIndex(a)).outlines[0]!.id;

  const contextB = await browser.newContext();
  const b = await contextB.newPage();
  await openApp(b);
  await configureSync(b);
  const sidebarA = a.getByRole("complementary", { name: "Outlines" });
  const sidebarB = b.getByRole("complementary", { name: "Outlines" });
  await expect(sidebarB.getByRole("button", { name: /KeepRemote|Synced outline/ }).first()).toBeVisible({
    timeout: 15_000,
  });
  await sidebarB.getByRole("button", { name: /KeepRemote|Synced outline/ }).first().click();
  await expect(b.getByLabel("Outline title")).toHaveValue("KeepRemote", { timeout: 15_000 });

  // Local delete on B deletes the server outline; A’s live sync removes its open copy.
  await b.getByRole("button", { name: "Delete KeepRemote" }).click();
  await b.getByRole("button", { name: "Confirm delete KeepRemote" }).click();
  await expect(sidebarB).not.toContainText("KeepRemote");
  await expect
    .poll(async () => {
      const dump = await serverDump();
      const outline = dump.outlines.find((item) => item.id === outlineId);
      return outline?.deletedAt !== null && outline?.deletedAt !== undefined;
    })
    .toBe(true);
  await expect(sidebarA).not.toContainText("KeepRemote", { timeout: 15_000 });

  // Server-side delete of an active outline on A also removes B’s open copy.
  await a.getByRole("button", { name: "+ New outline" }).click();
  const titleA = a.getByLabel("Outline title");
  await expect(titleA).toHaveValue("Untitled outline");
  await titleA.fill("DirectDelete");
  await titleA.press("Enter");
  await startEmptyOutline(a);
  await a.keyboard.type("Server delete body");
  await a.getByLabel("Outline title").click();
  await a.getByRole("button", { name: "Sync now" }).click();
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  const directId = (await readStoredIndex(a)).outlines.find((o) => o.title === "DirectDelete")!.id;

  await b.getByRole("button", { name: "Sync now" }).click();
  await expect(
    sidebarB.getByRole("button", { name: /DirectDelete|Synced outline/ }).first(),
  ).toBeVisible({ timeout: 15_000 });
  await sidebarB.getByRole("button", { name: /DirectDelete|Synced outline/ }).first().click();
  await expectLines(b, ["Server delete body"]);

  const status = await a.evaluate(
    async (id) => (await fetch(`/api/outlines/${id}`, { method: "DELETE" })).status,
    directId,
  );
  expect(status).toBe(200);
  await expect
    .poll(async () => {
      const dump = await serverDump();
      const outline = dump.outlines.find((item) => item.id === directId);
      return outline?.deletedAt !== null && outline?.deletedAt !== undefined;
    })
    .toBe(true);
  await expect(sidebarA).not.toContainText("DirectDelete", { timeout: 15_000 });
  await expect(sidebarB).not.toContainText("DirectDelete", { timeout: 15_000 });
  await expect(sidebarB).not.toContainText("Synced outline", { timeout: 15_000 });
  await contextA.close();
  await contextB.close();
});
