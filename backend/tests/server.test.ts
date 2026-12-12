import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildServer, type BookSummary, type DriveSearchFile } from "../src/server.js";

function writeFrontend(frontendDir: string): void {
  mkdirSync(frontendDir, { recursive: true });
  writeFileSync(
    join(frontendDir, "index.html"),
    '<!doctype html><html><head><link rel="manifest" href="/manifest.json"></head><body>player</body></html>',
  );
  writeFileSync(join(frontendDir, "manifest.json"), JSON.stringify({ name: "M0 Player" }));
}

describe("server", () => {
  it("serves book info, prepares pages, streams range audio, and serves page images", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-server-"));
    const audioDir = join(dir, "audio");
    const secondAudioDir = join(dir, "audio2");
    const imageDir = join(dir, "pages");
    mkdirSync(audioDir, { recursive: true });
    mkdirSync(secondAudioDir, { recursive: true });
    mkdirSync(imageDir, { recursive: true });
    writeFileSync(join(audioDir, "chapter_1.mp3"), Buffer.alloc(5000, 1));
    writeFileSync(join(secondAudioDir, "chapter_1.mp3"), Buffer.alloc(3000, 2));
    const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    writeFileSync(join(imageDir, "p1_0.jpg"), imageBytes);
    const frontendDir = join(dir, "frontend");
    writeFrontend(frontendDir);

    let book: BookSummary = { slug: "b1", path: "Books/既存.pdf", title: "吾輩は猫である", totalPages: 10 };
    let activeAudioDir = audioDir;
    const driveFiles: DriveSearchFile[] = [
      { path: "Books/本.pdf", name: "本.pdf", size: 10, modifiedAt: "2026-12-10T00:00:00Z", slug: "本-0123abcd" },
    ];
    const prepared: Array<{ page: number; prefetch?: boolean }> = [];
    const app = buildServer({
      getBook: () => book,
      getAudioDir: () => activeAudioDir,
      frontendRoot: frontendDir,
      resolvePageImage: (pageNo, part) => {
        if (pageNo === 1 && part === 0) return join(imageDir, "p1_0.jpg");
        if (pageNo === 2 && part === 0) return join(imageDir, "missing.jpg");
        return null;
      },
      preparePage: async (pageNo, prefetch) => {
        prepared.push({ page: pageNo, prefetch });
        return {
          pageNo,
          audioUrl: `/audio/${pageNo}.mp3`,
          durationMs: 1000,
          sentences: [{ text: "一文目。", startMs: 0, endMs: 1000, part: 0 }],
          images: [{ part: 0, url: `/api/pages/${pageNo}/image/0` }],
        };
      },
      searchDrive: async (query) => driveFiles.filter((file) => !query || file.name.includes(query)),
      selectBook: async (path) => {
        if (path !== "Books/本.pdf") return null;
        activeAudioDir = secondAudioDir;
        book = { slug: "b2", path, title: "本2", totalPages: 5 };
        return book;
      },
    });
    await app.ready();
    expect((await app.inject({ method: "GET", url: "/health" })).json()).toEqual({ status: "ok" });
    expect((await app.inject({ method: "GET", url: "/api/book" })).json()).toEqual({ slug: "b1", path: "Books/既存.pdf", title: "吾輩は猫である", totalPages: 10 });
    const prepare = await app.inject({ method: "POST", url: "/api/pages/1/prepare", headers: { "content-type": "application/json" }, payload: {} });
    expect(prepare.statusCode).toBe(200);
    expect(prepare.json()).toEqual({
      pageNo: 1,
      audioUrl: "/audio/1.mp3",
      durationMs: 1000,
      sentences: [{ text: "一文目。", startMs: 0, endMs: 1000, part: 0 }],
      images: [{ part: 0, url: "/api/pages/1/image/0" }],
    });
    expect(prepared).toEqual([{ page: 1, prefetch: false }]);
    const prefetch = await app.inject({ method: "POST", url: "/api/pages/2/prepare", headers: { "content-type": "application/json" }, payload: { prefetch: true } });
    expect(prefetch.statusCode).toBe(200);
    expect(prepared).toEqual([{ page: 1, prefetch: false }, { page: 2, prefetch: true }]);
    expect((await app.inject({ method: "POST", url: "/api/pages/abc/prepare", headers: { "content-type": "application/json" }, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/pages/0/prepare", headers: { "content-type": "application/json" }, payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/pages/11/prepare", headers: { "content-type": "application/json" }, payload: {} })).statusCode).toBe(404);
    expect(prepared).toEqual([{ page: 1, prefetch: false }, { page: 2, prefetch: true }]);
    expect((await app.inject({ method: "GET", url: "/api/chapters" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/settings" })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/settings", headers: { "content-type": "application/json" }, payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/models" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/openapi.json" })).statusCode).toBe(200);

    const image = await app.inject({ method: "GET", url: "/api/pages/1/image/0" });
    expect(image.statusCode).toBe(200);
    expect(image.headers["content-type"]).toContain("image/jpeg");
    expect(image.headers["cache-control"]).toBe("private, max-age=3600");
    expect(Buffer.compare(image.rawPayload, imageBytes)).toBe(0);
    expect((await app.inject({ method: "GET", url: "/api/pages/1/image/1" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/pages/1/image/2" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/pages/11/image/0" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/pages/abc/image/0" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/pages/2/image/0" })).statusCode).toBe(404);

    const range = await app.inject({ method: "GET", url: "/audio/1.mp3", headers: { range: "bytes=0-99" } });
    expect(range.statusCode).toBe(206);
    expect(range.rawPayload.length).toBe(100);
    const suffix = await app.inject({ method: "GET", url: "/audio/1.mp3", headers: { range: "bytes=-100" } });
    expect(suffix.statusCode).toBe(206);
    expect(suffix.headers["content-range"]).toBe("bytes 4900-4999/5000");
    expect(suffix.rawPayload.length).toBe(100);
    const emptySuffix = await app.inject({ method: "GET", url: "/audio/1.mp3", headers: { range: "bytes=-" } });
    expect(emptySuffix.statusCode).toBe(416);
    expect((await app.inject({ method: "GET", url: "/audio/abc.mp3" })).statusCode).toBe(404);
    const index = await app.inject({ method: "GET", url: "/" });
    expect(index.statusCode).toBe(200);
    expect(index.headers["content-type"]).toContain("text/html");
    expect(index.body).toContain("manifest.json");
    const manifest = await app.inject({ method: "GET", url: "/manifest.json" });
    expect(manifest.statusCode).toBe(200);
    expect(manifest.headers["content-type"]).toContain("application/json");

    const search = await app.inject({ method: "GET", url: "/api/drive/search?q=本" });
    expect(search.statusCode).toBe(200);
    expect(search.json()).toEqual({ files: driveFiles });
    expect((await app.inject({ method: "GET", url: "/api/drive/search?q=存在しない" })).json()).toEqual({ files: [] });
    expect((await app.inject({ method: "POST", url: "/api/books/select", headers: { "content-type": "application/json" }, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/books/select", headers: { "content-type": "application/json" }, payload: { path: "Books/別.pdf" } })).statusCode).toBe(404);
    const select = await app.inject({ method: "POST", url: "/api/books/select", headers: { "content-type": "application/json" }, payload: { path: "Books/本.pdf" } });
    expect(select.statusCode).toBe(200);
    expect(select.json()).toEqual({ slug: "b2", path: "Books/本.pdf", title: "本2", totalPages: 5 });
    expect((await app.inject({ method: "GET", url: "/api/book" })).json()).toEqual({ slug: "b2", path: "Books/本.pdf", title: "本2", totalPages: 5 });

    // The routes read the current book and audio directory on every request.
    expect((await app.inject({ method: "POST", url: "/api/pages/6/prepare", headers: { "content-type": "application/json" }, payload: {} })).statusCode).toBe(404);
    expect(prepared).toEqual([{ page: 1, prefetch: false }, { page: 2, prefetch: true }]);
    const switched = await app.inject({ method: "GET", url: "/audio/1.mp3", headers: { range: "bytes=-10" } });
    expect(switched.statusCode).toBe(206);
    expect(switched.headers["content-range"]).toBe("bytes 2990-2999/3000");
    await app.close();
  });

  it("returns 404 for search and selection when the handlers are not configured", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-server-optional-"));
    const frontendDir = join(dir, "frontend");
    writeFrontend(frontendDir);
    const app = buildServer({
      getBook: () => ({ slug: "b1", title: "本", totalPages: 1 }),
      getAudioDir: () => join(dir, "audio"),
      frontendRoot: frontendDir,
      resolvePageImage: () => null,
      preparePage: async (pageNo) => ({ pageNo, audioUrl: "", durationMs: 0, sentences: [], images: [] }),
    });
    await app.ready();
    expect((await app.inject({ method: "GET", url: "/api/drive/search?q=本" })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/books/select", headers: { "content-type": "application/json" }, payload: { path: "Books/本.pdf" } })).statusCode).toBe(404);
    await app.close();
  });

  it("treats a repeated q parameter as an empty search instead of failing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-server-search-"));
    const frontendDir = join(dir, "frontend");
    writeFrontend(frontendDir);
    const app = buildServer({
      getBook: () => ({ slug: "b1", title: "本", totalPages: 1 }),
      getAudioDir: () => join(dir, "audio"),
      frontendRoot: frontendDir,
      resolvePageImage: () => null,
      preparePage: async (pageNo) => ({ pageNo, audioUrl: "", durationMs: 0, sentences: [], images: [] }),
      searchDrive: async (query) => {
        // normalizeSearch in production throws for non-string input; the route
        // must coerce a repeated ?q=a&q=b (parsed as an array) to "".
        if (typeof query !== "string") throw new TypeError("query.normalize is not a function");
        return query ? [{ path: "Books/本.pdf", name: "本.pdf", size: 10, modifiedAt: "2026-12-10T00:00:00Z", slug: "本-0123abcd" }] : [];
      },
    });
    await app.ready();
    const repeated = await app.inject({ method: "GET", url: "/api/drive/search?q=a&q=b" });
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json()).toEqual({ files: [] });
    await app.close();
  });

  it("maps a superseded prepare to 409", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-server-superseded-"));
    const frontendDir = join(dir, "frontend");
    writeFrontend(frontendDir);
    const app = buildServer({
      getBook: () => ({ slug: "b1", title: "本", totalPages: 5 }),
      getAudioDir: () => join(dir, "audio"),
      frontendRoot: frontendDir,
      resolvePageImage: () => null,
      preparePage: async (pageNo) => {
        if (pageNo === 2) {
          const error = new Error("superseded");
          error.name = "SupersededError";
          throw error;
        }
        return { pageNo, audioUrl: "", durationMs: 0, sentences: [], images: [] };
      },
      searchDrive: async () => [],
    });
    await app.ready();
    const superseded = await app.inject({ method: "POST", url: "/api/pages/2/prepare", headers: { "content-type": "application/json" }, payload: {} });
    expect(superseded.statusCode).toBe(409);
    expect(superseded.json()).toEqual({ error: "superseded" });
    const ok = await app.inject({ method: "POST", url: "/api/pages/1/prepare", headers: { "content-type": "application/json" }, payload: {} });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });

  it("lists drive folders and rejects traversal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-server-folders-"));
    const frontendDir = join(dir, "frontend");
    writeFrontend(frontendDir);
    const folderCalls: Array<{ path: string; refresh?: boolean }> = [];
    const app = buildServer({
      getBook: () => ({ slug: "b1", title: "本", totalPages: 1 }),
      getAudioDir: () => join(dir, "audio"),
      frontendRoot: frontendDir,
      resolvePageImage: () => null,
      preparePage: async (pageNo) => ({ pageNo, audioUrl: "", durationMs: 0, sentences: [], images: [] }),
      listDriveFolders: async (path, refresh) => {
        folderCalls.push({ path, refresh });
        return {
          path,
          parent: path === "" ? null : "",
          folders: [{ name: "Doc", path: "Doc" }],
        };
      },
      searchDrive: async () => [],
    });
    await app.ready();
    const root = await app.inject({ method: "GET", url: "/api/drive/folders" });
    expect(root.statusCode).toBe(200);
    expect(root.json()).toEqual({ path: "", parent: null, folders: [{ name: "Doc", path: "Doc" }] });
    const nested = await app.inject({ method: "GET", url: "/api/drive/folders?path=Doc" });
    expect(nested.json()).toMatchObject({ path: "Doc" });
    const refreshed = await app.inject({ method: "GET", url: "/api/drive/folders?refresh=1" });
    expect(refreshed.statusCode).toBe(200);
    expect(folderCalls.at(-1)).toEqual({ path: "", refresh: true });
    const repeated = await app.inject({ method: "GET", url: "/api/drive/folders?refresh=1&refresh=0" });
    expect(repeated.statusCode).toBe(200);
    expect(folderCalls.at(-1)).toEqual({ path: "", refresh: false });
    const bad = await app.inject({ method: "GET", url: "/api/drive/folders?path=Doc/../x" });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });

  it("passes the folder to search and treats an array folder as absent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-server-search-folder-"));
    const frontendDir = join(dir, "frontend");
    writeFrontend(frontendDir);
    const calls: Array<{ query: string; folder?: string }> = [];
    const app = buildServer({
      getBook: () => ({ slug: "b1", title: "本", totalPages: 1 }),
      getAudioDir: () => join(dir, "audio"),
      frontendRoot: frontendDir,
      resolvePageImage: () => null,
      preparePage: async (pageNo) => ({ pageNo, audioUrl: "", durationMs: 0, sentences: [], images: [] }),
      searchDrive: async (query, folder) => {
        calls.push({ query, folder });
        return [];
      },
    });
    await app.ready();
    await app.inject({ method: "GET", url: "/api/drive/search?q=ai&folder=Doc%2F2024books" });
    await app.inject({ method: "GET", url: "/api/drive/search?q=ai&folder=a&folder=b" });
    expect(calls[0]).toEqual({ query: "ai", folder: "Doc/2024books" });
    expect(calls[1]).toEqual({ query: "ai", folder: undefined });
    await app.close();
  });
});
