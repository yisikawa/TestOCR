import type { DriveFile } from "./api";

// Mirrors the backend's slug base (`slugForFile` in cli.ts): the file name
// without ".pdf", non-letter/number runs replaced by "-", trimmed and capped.
export function slugBase(name: string): string {
  const base = name
    .replace(/\.pdf$/i, "")
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "book";
}

export function isCurrentFile(file: DriveFile, currentSlug?: string, currentPath?: string): boolean {
  if (currentPath && file.path === currentPath) return true;
  if (!currentSlug) return false;
  if (file.slug) return file.slug === currentSlug;
  const base = slugBase(file.name);
  return currentSlug === base || currentSlug.startsWith(`${base}-`);
}
