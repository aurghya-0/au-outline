import { describe, expect, it } from "vitest";
import { browserMarks, invoke } from "./ipc";

describe("invoke browser fallback", () => {
  it("records startup marks when Tauri is absent", async () => {
    const rustMs = await invoke<number>("startup_mark", {
      stage: "webview_boot",
      frontendMs: 12.5,
    });
    expect(typeof rustMs).toBe("number");
    expect(browserMarks.at(-1)).toEqual({
      stage: "webview_boot",
      rustMs,
      frontendMs: 12.5,
    });
  });

  it("rejects unknown commands", async () => {
    await expect(invoke("nope")).rejects.toThrow(
      'unknown command "nope"',
    );
  });
});
