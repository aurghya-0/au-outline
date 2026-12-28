import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { expectLines, openApp, startEmptyOutline } from "./helpers";

const SYNC_URL = "http://127.0.0.1:8787";
const SYNC_TOKEN = "test-token";

test.describe.configure({ timeout: 120_000 });

async function resetServer(): Promise<void> {
  await fetch(`${SYNC_URL}/__reset`, { method: "POST" });
}

async function serverDump(): Promise<string[]> {
  return (await (await fetch(`${SYNC_URL}/__dump`)).json()) as string[];
}

async function configureSync(page: Page, token = SYNC_TOKEN): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByLabel("Sync server URL").fill(SYNC_URL);
  await dialog.getByLabel("Sync token").fill(token);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
}

async function openSettings(
  page: Page,
  section: "Sync" | "Encryption" | "MCP server" | "Maintenance" = "Sync",
) {
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.waitFor();
  if (section !== "Sync") {
    await dialog.getByRole("button", { name: section, exact: true }).click();
  }
  return dialog;
}

test("end-to-end encryption locks, unlocks, survives reload and decrypts on a second device", async ({
  browser,
}) => {
  await resetServer();
  const contextA = await browser.newContext();
  const a = await contextA.newPage();
  await openApp(a);
  await configureSync(a);
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  const before = new Set(await serverDump());

  const dialog = await openSettings(a, "Encryption");
  await dialog.getByLabel("Encryption passphrase").fill("correct horse battery");
  await dialog.getByRole("button", { name: "Enable encryption", exact: true }).click();
  const recoveryCode = (await dialog.getByTestId("recovery-code").textContent({ timeout: 15_000 }))?.trim() ?? "";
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
  const newKeys = after.filter((key) => !before.has(key));
  expect(newKeys.length).toBeGreaterThan(0);
  const blobKeys = newKeys.filter((key) => key.endsWith(".bin"));
  expect(blobKeys.length).toBeGreaterThan(0);
  for (const key of blobKeys) {
    const remoteKey = key.slice("u/default/".length);
    const res = await fetch(`${SYNC_URL}/v1/obj/${remoteKey}`, {
      headers: { Authorization: `Bearer ${SYNC_TOKEN}` },
    });
    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes[4]! & 0x01).toBe(1);
    expect(new TextDecoder().decode(bytes)).not.toContain("private note");
    expect(new TextDecoder().decode(bytes)).not.toContain("Secret");
  }

  // Reload: the keychain fallback keeps the key, so sync stays unlocked.
  await a.reload();
  await a.getByLabel("Outline title").waitFor();
  await expectLines(a, ["A private note"]);
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  // Lock drops the key; sync stops and wrong passphrase is rejected.
  const lockDialog = await openSettings(a, "Encryption");
  await lockDialog.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(lockDialog.getByText("Encryption locked")).toBeVisible();
  await lockDialog.getByRole("button", { name: "Back", exact: true }).click();
  await expect(a.getByTestId("sync-status")).toHaveText(/Sync locked/);
  await a.reload();
  await a.getByLabel("Outline title").waitFor();
  await expect(a.getByTestId("sync-status")).toHaveText(/Sync locked/);

  const unlockDialog = await openSettings(a, "Encryption");
  await unlockDialog.getByLabel("Encryption passphrase").fill("wrong passphrase");
  await unlockDialog.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(unlockDialog.getByRole("alert")).toContainText("wrong passphrase");
  await unlockDialog.getByLabel("Encryption passphrase").fill("correct horse battery");
  await unlockDialog.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(unlockDialog.getByText("Encryption unlocked")).toBeVisible();
  await unlockDialog.getByRole("button", { name: "Back", exact: true }).click();
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  // Second device: import recovery key, then discover and decrypt A's outline.
  const contextB = await browser.newContext();
  const b = await contextB.newPage();
  await openApp(b);
  const dialogB = await openSettings(b);
  await dialogB.getByLabel("Sync server URL").fill(SYNC_URL);
  await dialogB.getByLabel("Sync token").fill(SYNC_TOKEN);
  await dialogB.getByRole("button", { name: "Encryption", exact: true }).click();
  await dialogB.getByLabel("Encryption passphrase").fill("second device passphrase");
  await dialogB.getByLabel("Recovery key").fill(recoveryCode);
  await dialogB.getByRole("button", { name: "Use recovery key", exact: true }).click();
  await expect(dialogB.getByText("Recovery key imported")).toBeVisible({ timeout: 15_000 });
  await dialogB.getByRole("button", { name: "Sync", exact: true }).click();
  await dialogB.getByRole("button", { name: "Save", exact: true }).click();
  await dialogB.waitFor({ state: "hidden" });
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

test("GitHub OAuth device sign-in stores a D1 token and revoke invalidates it", async ({
  browser,
}) => {
  await resetServer();
  const context = await browser.newContext();
  const page = await context.newPage();
  await openApp(page);
  const dialog = await openSettings(page);
  await dialog.getByLabel("Sync server URL").fill(SYNC_URL);
  const popupPromise = context.waitForEvent("page");
  await dialog.getByRole("button", { name: "Sign in with GitHub", exact: true }).click();
  const popup = await popupPromise;
  await expect(popup.getByText("Signed in")).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByText("Signed in; token saved to the keychain")).toBeVisible({
    timeout: 15_000,
  });
  const token = await page.evaluate(() => localStorage.getItem("au-outline:token"));
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  await popup.close();

  await page.getByLabel("Outline title").fill("OAuth outline");
  await page.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(page);
  await page.keyboard.type("Synced via OAuth");
  await page.getByLabel("Outline title").click();
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  await expect.poll(async () => (await serverDump()).some((key) => key.startsWith("u/gh-4242/o/"))).toBe(
    true,
  );

  const revokeDialog = await openSettings(page);
  await revokeDialog.getByRole("button", { name: "Revoke token", exact: true }).click();
  await expect(revokeDialog.getByText("Token revoked")).toBeVisible({ timeout: 10_000 });
  await revokeDialog.getByRole("button", { name: "Back", exact: true }).click();
  expect(await page.evaluate(() => localStorage.getItem("au-outline:token"))).toBeNull();
  await expect(page.getByTestId("sync-status")).toHaveText(/Sync token missing/);
  const list = await fetch(`${SYNC_URL}/v1/list?prefix=o/`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(list.status).toBe(401);
  await context.close();
});

test("background sync catches up idle outlines and updates discovered titles", async ({ browser }) => {
  await resetServer();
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
  await expect
    .poll(async () => {
      const raw = (await a.evaluate(() => localStorage.getItem("au-outline:index"))) ?? "";
      return [...raw.matchAll(/"id":"([^"]+)"/g)].length;
    })
    .toBe(2);
  const index = (await a.evaluate(() => localStorage.getItem("au-outline:index"))) ?? "";
  const ids = [...index.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]!);
  await expect
    .poll(async () => {
      const dump = await serverDump();
      return ids.every((id) => dump.some((key) => key.includes(`/o/${id}/`)));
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

test("restores a locally hidden synced outline and deletes an outline everywhere", async ({
  browser,
}) => {
  await resetServer();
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
  const indexA = JSON.parse((await a.evaluate(() => localStorage.getItem("au-outline:index")))!) as {
    outlines: Array<{ id: string }>;
  };
  const outlineId = indexA.outlines[0]!.id;

  const contextB = await browser.newContext();
  const b = await contextB.newPage();
  await openApp(b);
  await configureSync(b);
  const sidebarB = b.getByRole("complementary", { name: "Outlines" });
  await expect(sidebarB.getByRole("button", { name: /KeepRemote|Synced outline/ }).first()).toBeVisible({
    timeout: 15_000,
  });
  await sidebarB.getByRole("button", { name: /KeepRemote|Synced outline/ }).first().click();
  await expect(b.getByLabel("Outline title")).toHaveValue("KeepRemote", { timeout: 15_000 });
  await b.getByRole("button", { name: "Delete KeepRemote" }).click();
  await b.getByRole("button", { name: "Confirm delete KeepRemote" }).click();
  await expect(sidebarB).not.toContainText("KeepRemote");
  await expect(sidebarB).not.toContainText("Synced outline");

  // Un-hide via Settings restores it from the remote copy.
  let dialogB = await openSettings(b, "Maintenance");
  await expect(dialogB.getByRole("button", { name: `Restore ${outlineId}`, exact: true })).toBeVisible();
  await dialogB.getByRole("button", { name: `Restore ${outlineId}`, exact: true }).click();
  await expect(dialogB.getByText("Remote outline restored")).toBeVisible({ timeout: 10_000 });
  await dialogB.getByRole("button", { name: "Back", exact: true }).click();
  await expect(sidebarB.getByRole("button", { name: /KeepRemote|Synced outline/ }).first()).toBeVisible({
    timeout: 10_000,
  });
  await contextB.close();

  // Delete everywhere removes the remote objects and the local outline.
  let dialogA = await openSettings(a, "Maintenance");
  await dialogA.getByRole("button", { name: "Delete open outline everywhere", exact: true }).click();
  await dialogA.getByRole("button", { name: "Confirm delete open outline everywhere", exact: true }).click();
  await expect(dialogA.getByText(/Deleted \d+ remote objects? and the local outline/)).toBeVisible({
    timeout: 10_000,
  });
  await expect.poll(async () => (await serverDump()).some((key) => key.includes(`/o/${outlineId}/`))).toBe(
    false,
  );
  await expect(dialogA.getByRole("button", { name: `Restore ${outlineId}`, exact: true })).toBeVisible();
  await dialogA.getByRole("button", { name: "Back", exact: true }).click();
  await contextA.close();
});
