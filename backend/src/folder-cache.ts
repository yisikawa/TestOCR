import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { DriveFolder } from "./drive.js";

export interface FolderCacheEntry {
  updatedAt: number;
  folders: DriveFolder[];
}

export interface FolderCache {
  folders: Record<string, FolderCacheEntry>;
}

export const FOLDER_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export async function loadFolderCache(file: string): Promise<FolderCache | null> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<FolderCache>;
    if (typeof parsed.folders !== "object" || parsed.folders === null) return null;
    return { folders: parsed.folders as Record<string, FolderCacheEntry> };
  } catch {
    return null;
  }
}

export async function saveFolderCache(file: string, cache: FolderCache): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(cache), "utf8");
}

export function isFolderCacheFresh(entry: FolderCacheEntry, now = Date.now()): boolean {
  return now - entry.updatedAt < FOLDER_CACHE_TTL_MS;
}
