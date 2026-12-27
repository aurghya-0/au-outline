import { describe, expect, it } from "vitest";
import { newId } from "./id";

describe("newId", () => {
  it("generates a UUIDv7 with the millisecond timestamp prefix", () => {
    const now = 1700000000000;
    const id = newId(now);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(id.slice(0, 8)).toBe(now.toString(16).padStart(12, "0").slice(0, 8));
  });

  it("sorts ids generated later after earlier ones within the same millisecond bucket", () => {
    const a = newId(1700000000000);
    const b = newId(1700000000001);
    expect(a < b).toBe(true);
  });

  it("does not collide", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => newId()));
    expect(ids.size).toBe(1000);
  });
});
