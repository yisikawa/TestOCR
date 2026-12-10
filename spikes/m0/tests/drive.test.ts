import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { downloadFile, listPdfs, normalizeSearch, verifyDownload } from "../src/drive.js";

const payload = JSON.stringify([
  { Path: "小説/吾輩は猫である.pdf", Name: "吾輩は猫である.pdf", Size: 3, ModTime: "2026-12-10T00:00:00Z", Hashes: { MD5: "900150983cd24fb0d6963f7d28e17f72" } },
]);

describe("drive", () => {
  it("lists PDFs and prefixes the root", async () => {
    const calls: string[][] = [];
    const config = loadConfig({ M0_GDRIVE_REMOTE: "gdrive:", M0_GDRIVE_ROOT: "Books" });
    const files = await listPdfs(config, async (_cmd, args) => {
      calls.push(args);
      return { stdout: payload, stderr: "" };
    });
    expect(files[0]?.path).toBe("Books/小説/吾輩は猫である.pdf");
    expect(calls[0]).toEqual(["lsjson", "gdrive:Books", "--recursive", "--files-only", "--include", "*.pdf", "--hash"]);
  });

  it("downloads and verifies size and md5", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-drive-"));
    const dest = join(dir, "source.pdf");
    writeFileSync(dest, "abc");
    const md5 = createHash("md5").update("abc").digest("hex");
    verifyDownload(dest, { path: "Books/a.pdf", name: "a.pdf", size: 3, mtime: "t", md5 });
    const file = { path: "Books/a.pdf", name: "a.pdf", size: 3, mtime: "t", md5 };
    expect(() => verifyDownload(dest, file)).not.toThrow();
    expect(() => verifyDownload(dest, { ...file, size: 4 })).toThrow(/size mismatch/);
    expect(() => verifyDownload(dest, { ...file, md5: "0".repeat(32) })).toThrow(/md5 mismatch/);
    expect(md5).toBe("900150983cd24fb0d6963f7d28e17f72");
  });

  it("normalizes width, case, and kana", () => {
    expect(normalizeSearch("ＷＡＴＡＳＨＩ")).toBe(normalizeSearch("watashi"));
    expect(normalizeSearch("わがはい")).toBe(normalizeSearch("ワガハイ"));
  });

  it("downloads via copyto", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-dl-"));
    const calls: string[][] = [];
    const config = loadConfig({ M0_GDRIVE_REMOTE: "gdrive:" });
    await downloadFile(config, { path: "Books/a.pdf", name: "a.pdf", size: 0, mtime: "t", md5: null }, join(dir, "a.pdf"), async (_cmd, args) => {
      calls.push(args);
      return { stdout: "", stderr: "" };
    });
    expect(calls[0]).toEqual(["copyto", "gdrive:Books/a.pdf", join(dir, "a.pdf")]);
  });
});
