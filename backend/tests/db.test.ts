import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { books, openDb } from "../src/db.js";

describe("openDb", () => {
  it("creates the books table and inserts a row", () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-db-"));
    const db = openDb(join(dir, "app.db"));
    db.insert(books).values({ id: "b1", title: "テスト本", createdAt: "2026-12-10T00:00:00Z" }).run();
    expect(db.select().from(books).all()).toEqual([{ id: "b1", title: "テスト本", createdAt: "2026-12-10T00:00:00Z" }]);
  });
});
