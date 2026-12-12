import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FOLDER_CACHE_TTL_MS,
  isFolderCacheFresh,
  loadFolderCache,
  saveFolderCache,
  type FolderCache,
} from "../src/folder-cache.js";

describe("folder cache", () => {
  it("saves and loads folder levels, tolerating missing and corrupt files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-folders-"));
    const file = join(dir, "drive-folders.json");
    expect(await loadFolderCache(file)).toBeNull();

    writeFileSync(file, "not json");
    expect(await loadFolderCache(file)).toBeNull();

    const cache: FolderCache = {
      folders: { "": { updatedAt: 123, folders: [{ name: "Doc", path: "Doc" }] } },
    };
    await saveFolderCache(file, cache);
    expect(await loadFolderCache(file)).toEqual(cache);
  });

  it("expires a cached level after seven days", () => {
    const entry = { updatedAt: 0, folders: [] };
    expect(isFolderCacheFresh(entry, FOLDER_CACHE_TTL_MS - 1)).toBe(true);
    expect(isFolderCacheFresh(entry, FOLDER_CACHE_TTL_MS)).toBe(false);
  });
});
