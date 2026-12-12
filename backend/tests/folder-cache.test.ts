import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FOLDER_CACHE_TTL_MS,
  buildFolderTree,
  isFolderCacheFresh,
  loadFolderCache,
  saveFolderCache,
  type FolderCache,
} from "../src/folder-cache.js";

describe("folder cache", () => {
  it("builds immediate-children lists sorted by name, ignoring duplicates", () => {
    const tree = buildFolderTree(["Doc", "Doc/2024books", "Books", "Doc/2024books/2024", "Doc"]);
    expect(tree[""]).toEqual([
      { name: "Books", path: "Books" },
      { name: "Doc", path: "Doc" },
    ]);
    expect(tree.Doc).toEqual([{ name: "2024books", path: "Doc/2024books" }]);
    expect(tree["Doc/2024books"]).toEqual([{ name: "2024", path: "Doc/2024books/2024" }]);
  });

  it("saves and loads the cache, tolerating missing and corrupt files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-folders-"));
    const file = join(dir, "drive-folders.json");
    expect(await loadFolderCache(file)).toBeNull();

    writeFileSync(file, "not json");
    expect(await loadFolderCache(file)).toBeNull();

    const cache: FolderCache = { updatedAt: 123, folders: { "": [{ name: "Doc", path: "Doc" }] } };
    await saveFolderCache(file, cache);
    expect(await loadFolderCache(file)).toEqual(cache);
  });

  it("expires after seven days", () => {
    const cache: FolderCache = { updatedAt: 0, folders: {} };
    expect(isFolderCacheFresh(cache, FOLDER_CACHE_TTL_MS - 1)).toBe(true);
    expect(isFolderCacheFresh(cache, FOLDER_CACHE_TTL_MS)).toBe(false);
  });
});
