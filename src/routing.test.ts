import { describe, expect, it } from "vitest";
import { nodeHash, outlineHash, parseRoute } from "./routing";

describe("node page hash routes", () => {
  it("round-trips outline and node page hashes", () => {
    expect(parseRoute(outlineHash("outline-1"))).toEqual({ outlineId: "outline-1", nodeId: null });
    expect(parseRoute(nodeHash("outline-1", "node-2"))).toEqual({
      outlineId: "outline-1",
      nodeId: "node-2",
    });
  });

  it("rejects malformed or unrelated hashes", () => {
    expect(parseRoute("")).toBeNull();
    expect(parseRoute("#/")).toBeNull();
    expect(parseRoute("#/outline/")).toBeNull();
    expect(parseRoute("#/outline/a/node/")).toBeNull();
    expect(parseRoute("#/other/a")).toBeNull();
  });
});
