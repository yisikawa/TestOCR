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

export async function listPdfs(config: M0Config, runner: Runner): Promise<DriveFile[]> {
  const root = config.gdriveRoot.replace(/^\/+|\/+$/g, "");
  const target = root ? `${config.gdriveRemote.replace(/:$/, "")}:${root}` : config.gdriveRemote;
  const result = await runner("rclone", ["lsjson", target, "--recursive", "--files-only", "--include", "*.pdf", "--hash"]);
  const files = parseLsjson(result.stdout);
  return root ? files.map((file) => ({ ...file, path: `${root}/${file.path}` })) : files;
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
