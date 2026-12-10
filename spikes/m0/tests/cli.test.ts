import { describe, expect, it } from "vitest";
import { parsePages } from "../src/cli.js";

describe("parsePages", () => {
  it("parses ranges and lists", () => {
    expect(parsePages("1-3,5")).toEqual([1, 2, 3, 5]);
    expect(() => parsePages("3-1")).toThrow();
    expect(() => parsePages("0")).toThrow();
  });
});
