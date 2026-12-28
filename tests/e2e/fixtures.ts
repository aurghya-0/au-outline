import { test as base } from "@playwright/test";
import { resetSyncServer } from "./helpers";

// Each test gets a clean server/user state so authenticated web tests stay isolated.
export const test = base.extend<{ _resetSyncServer: void }>({
  _resetSyncServer: [
    async ({}, use) => {
      await resetSyncServer();
      await use(undefined);
    },
    { auto: true },
  ],
});

export { expect } from "@playwright/test";
