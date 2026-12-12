import { describe, expect, it } from "vitest";
import { isCurrentFile, slugBase } from "../src/lib/drive-files";

describe("drive files", () => {
  it("derives the backend slug base", () => {
    expect(slugBase("吾輩は猫である.pdf")).toBe("吾輩は猫である");
    expect(slugBase("a b/c.pdf")).toBe("a-b-c");
    expect(slugBase(".pdf")).toBe("book");
  });

  it("matches the current book by path first", () => {
    const file = { path: "Doc/a.pdf", name: "a.pdf", size: 1, modifiedAt: "t", slug: "a-1234" };
    expect(isCurrentFile(file, "other", "Doc/a.pdf")).toBe(true);
  });

  it("falls back to the server slug or the name base", () => {
    expect(isCurrentFile({ path: "Doc/a.pdf", name: "a.pdf", size: 1, modifiedAt: "t", slug: "a-1234" }, "a-1234")).toBe(true);
    expect(isCurrentFile({ path: "Doc/a.pdf", name: "a.pdf", size: 1, modifiedAt: "t" }, "a")).toBe(true);
    expect(isCurrentFile({ path: "Doc/a.pdf", name: "a.pdf", size: 1, modifiedAt: "t" }, "a-9999")).toBe(true);
    expect(isCurrentFile({ path: "Doc/a.pdf", name: "a.pdf", size: 1, modifiedAt: "t" }, "b-9999")).toBe(false);
  });
});
