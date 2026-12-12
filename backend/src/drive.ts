import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { M0Config } from "./config.js";
import type { Runner } from "./doctor.js";

export interface DriveFile {
  path: string;
  name: string;
  size: number;
  mtime: string;
  md5: string | null;
}

export interface DriveFolder {
  name: string;
  path: string;
}

export function normalizeDrivePath(path: string): string {
  const segments = path
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
  if (segments.some((segment) => segment === "..")) throw new Error("invalid folder path");
  return segments.join("/");
}

export function parseLsjson(payload: string): DriveFile[] {
  return (JSON.parse(payload) as Array<Record<string, unknown>>).map((row) => ({
    path: String(row.Path),
    name: String(row.Name),
    size: Number(row.Size),
    mtime: String(row.ModTime),
    md5: ((row.Hashes as Record<string, string> | undefined)?.MD5) ?? null,
  }));
}

export function normalizeSearch(text: string): string {
  const normalized = text.normalize("NFKC").toLowerCase();
  let result = "";
  for (const char of normalized) {
    const code = char.codePointAt(0) ?? 0;
    result += code >= 0x3041 && code <= 0x3096 ? String.fromCodePoint(code + 0x60) : char;
  }
  return result;
}

function remotePath(config: M0Config, path: string): string {
  return `${config.gdriveRemote.replace(/:$/, "")}:${path.replace(/^\/+/, "")}`;
}

export async function listPdfs(config: M0Config, runner: Runner, rootOverride?: string): Promise<DriveFile[]> {
  const root = rootOverride === undefined
    ? normalizeDrivePath(config.gdriveRoot)
    : normalizeDrivePath(rootOverride);
  const target = remotePath(config, root);
  const result = await runner("rclone", ["lsjson", target, "--recursive", "--files-only", "--include", "*.pdf", "--hash"]);
  const files = parseLsjson(result.stdout);
  return root ? files.map((file) => ({ ...file, path: `${root}/${file.path}` })) : files;
}

export async function listSubfolders(config: M0Config, runner: Runner, path: string): Promise<DriveFolder[]> {
  const normalized = normalizeDrivePath(path);
  const result = await runner("rclone", ["lsjson", remotePath(config, normalized), "--dirs-only", "--max-depth", "1"]);
  const rows = JSON.parse(result.stdout) as Array<Record<string, unknown>>;
  return rows
    .filter((row) => row.IsDir === true)
    .map((row) => {
      const name = String(row.Name);
      return { name, path: normalized ? `${normalized}/${name}` : name };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "ja"));
}

// Lists every folder under the Drive remote in one recursive call, for the
// persistent folder-tree cache used by the Library folder navigation.
export async function listFolderPaths(config: M0Config, runner: Runner): Promise<string[]> {
  const result = await runner("rclone", ["lsjson", remotePath(config, ""), "--dirs-only", "--recursive"]);
  const rows = JSON.parse(result.stdout) as Array<Record<string, unknown>>;
  return rows
    .filter((row) => row.IsDir === true)
    .map((row) => normalizeDrivePath(String(row.Path)))
    .filter((path) => path !== "");
}

export async function downloadFile(config: M0Config, file: DriveFile, dest: string, runner: Runner): Promise<void> {
  await mkdir(dirname(dest), { recursive: true });
  await runner("rclone", ["copyto", remotePath(config, file.path), dest]);
}

export function verifyDownload(path: string, file: DriveFile): void {
  const size = statSync(path).size;
  if (size !== file.size) throw new Error(`size mismatch: expected ${file.size}, got ${size}`);
  if (file.md5) {
    const actual = createHash("md5").update(readFileSync(path)).digest("hex");
    if (actual.toLowerCase() !== file.md5.toLowerCase()) {
      throw new Error(`md5 mismatch: expected ${file.md5}, got ${actual}`);
    }
  }
}
