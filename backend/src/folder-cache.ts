import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { normalizeDrivePath, type DriveFolder } from "./drive.js";

export interface FolderCache {
  updatedAt: number;
  folders: Record<string, DriveFolder[]>;
}

export const FOLDER_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Turns a flat list of Drive folder paths into immediate-children lists:
// "Doc/2024books" appears under "Doc", "Doc" under the root key "".
export function buildFolderTree(paths: string[]): Record<string, DriveFolder[]> {
  const tree: Record<string, DriveFolder[]> = { "": [] };
  const seen = new Set<string>();
  for (const raw of paths) {
    const path = normalizeDrivePath(raw);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const slash = path.lastIndexOf("/");
    const parent = slash === -1 ? "" : path.slice(0, slash);
    const name = slash === -1 ? path : path.slice(slash + 1);
    (tree[parent] ??= []).push({ name, path });
  }
  for (const children of Object.values(tree)) {
    children.sort((a, b) => a.name.localeCompare(b.name, "ja"));
  }
  return tree;
}

export async function loadFolderCache(file: string): Promise<FolderCache | null> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<FolderCache>;
    if (typeof parsed.updatedAt !== "number" || typeof parsed.folders !== "object" || parsed.folders === null) {
      return null;
    }
    return { updatedAt: parsed.updatedAt, folders: parsed.folders as Record<string, DriveFolder[]> };
  } catch {
    return null;
  }
}

export async function saveFolderCache(file: string, cache: FolderCache): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(cache), "utf8");
}

export function isFolderCacheFresh(cache: FolderCache, now = Date.now()): boolean {
  return now - cache.updatedAt < FOLDER_CACHE_TTL_MS;
}
