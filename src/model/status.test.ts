import { describe, expect, it } from "vitest";
import {
  HORIZON_LABELS,
  PROGRESS_LABELS,
  nextHorizonStatus,
  nextProgressStatus,
  parseHorizonStatus,
  parseProgressStatus,
} from "./status";

describe("node status cycles", () => {
  it("cycles progress through TODO, DOING, DONE and back to unset", () => {
    expect(PROGRESS_LABELS).toEqual({ todo: "TODO", doing: "DOING", done: "DONE" });
    expect(nextProgressStatus(null)).toBe("todo");
    expect(nextProgressStatus("todo")).toBe("doing");
    expect(nextProgressStatus("doing")).toBe("done");
    expect(nextProgressStatus("done")).toBeNull();
    expect(parseProgressStatus("doing")).toBe("doing");
    expect(parseProgressStatus("none")).toBeNull();
  });

  it("cycles horizon through NOW, LATER and back to unset", () => {
    expect(HORIZON_LABELS).toEqual({ now: "NOW", later: "LATER" });
    expect(nextHorizonStatus(null)).toBe("now");
    expect(nextHorizonStatus("now")).toBe("later");
    expect(nextHorizonStatus("later")).toBeNull();
    expect(parseHorizonStatus("later")).toBe("later");
    expect(parseHorizonStatus("soon")).toBeNull();
  });
});
