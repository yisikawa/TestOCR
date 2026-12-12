import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { downloadFile, listFolderPaths, listPdfs, listSubfolders, normalizeDrivePath, normalizeSearch, verifyDownload } from "../src/drive.js";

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

  it("lists immediate subfolders with full paths, sorted", async () => {
    const calls: string[][] = [];
    const config = loadConfig({ M0_GDRIVE_REMOTE: "gdrive:" });
    const folders = await listSubfolders(config, async (_cmd, args) => {
      calls.push(args);
      return {
        stdout: JSON.stringify([
          { Name: "b", Path: "b", IsDir: true },
          { Name: "a", Path: "a", IsDir: true },
          { Name: "x.pdf", Path: "x.pdf", IsDir: false },
        ]),
        stderr: "",
      };
    }, "Doc/2024books");
    expect(folders).toEqual([
      { name: "a", path: "Doc/2024books/a" },
      { name: "b", path: "Doc/2024books/b" },
    ]);
    expect(calls[0]).toEqual(["lsjson", "gdrive:Doc/2024books", "--dirs-only", "--max-depth", "1"]);
  });

  it("lists root subfolders without a prefix", async () => {
    const calls: string[][] = [];
    const config = loadConfig({ M0_GDRIVE_REMOTE: "gdrive:" });
    const folders = await listSubfolders(config, async (_cmd, args) => {
      calls.push(args);
      return { stdout: JSON.stringify([{ Name: "Doc", Path: "Doc", IsDir: true }]), stderr: "" };
    }, "");
    expect(folders).toEqual([{ name: "Doc", path: "Doc" }]);
    expect(calls[0]).toEqual(["lsjson", "gdrive:", "--dirs-only", "--max-depth", "1"]);
  });

  it("lists every folder recursively in one call", async () => {
  const calls: string[][] = [];
  const config = loadConfig({ M0_GDRIVE_REMOTE: "gdrive:" });
  const paths = await listFolderPaths(config, async (_cmd, args) => {
    calls.push(args);
    return {
      stdout: JSON.stringify([
        { Name: "Doc", Path: "Doc", IsDir: true },
        { Name: "2024books", Path: "Doc/2024books", IsDir: true },
        { Name: "x.pdf", Path: "Doc/x.pdf", IsDir: false },
      ]),
      stderr: "",
    };
  });
  expect(paths).toEqual(["Doc", "Doc/2024books"]);
  expect(calls[0]).toEqual(["lsjson", "gdrive:", "--dirs-only", "--recursive"]);
});

it("normalizes paths and rejects traversal", () => {
    expect(normalizeDrivePath("/Doc//2024books/")).toBe("Doc/2024books");
    expect(normalizeDrivePath("./Doc/./a")).toBe("Doc/a");
    expect(() => normalizeDrivePath("Doc/../secret")).toThrow(/invalid folder path/);
  });

  it("lists PDFs under an overridden root and the whole remote", async () => {
    const calls: string[][] = [];
    const config = loadConfig({ M0_GDRIVE_REMOTE: "gdrive:", M0_GDRIVE_ROOT: "Books" });
    const runner = async (_cmd: string, args: string[]) => {
      calls.push(args);
      return { stdout: JSON.stringify([{ Path: "a.pdf", Name: "a.pdf", Size: 1, ModTime: "t", Hashes: {} }]), stderr: "" };
    };
    const scoped = await listPdfs(config, runner, "Doc/2024books");
    expect(scoped[0]?.path).toBe("Doc/2024books/a.pdf");
    const whole = await listPdfs(config, runner, "");
    expect(whole[0]?.path).toBe("a.pdf");
    expect(calls[0]).toEqual(["lsjson", "gdrive:Doc/2024books", "--recursive", "--files-only", "--include", "*.pdf", "--hash"]);
    expect(calls[1]).toEqual(["lsjson", "gdrive:", "--recursive", "--files-only", "--include", "*.pdf", "--hash"]);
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
