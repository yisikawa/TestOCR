import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";

describe("server", () => {
  it("serves book info, prepares pages, streams range audio, and serves page images", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-server-"));
    const audioDir = join(dir, "audio");
    const imageDir = join(dir, "pages");
    mkdirSync(audioDir, { recursive: true });
    mkdirSync(imageDir, { recursive: true });
    writeFileSync(join(audioDir, "chapter_1.mp3"), Buffer.alloc(5000, 1));
    const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    writeFileSync(join(imageDir, "p1_0.jpg"), imageBytes);
    const frontendDir = join(dir, "frontend");
    mkdirSync(frontendDir, { recursive: true });
    writeFileSync(
      join(frontendDir, "index.html"),
      '<!doctype html><html><head><link rel="manifest" href="/manifest.json"></head><body>player</body></html>',
    );
    writeFileSync(join(frontendDir, "manifest.json"), JSON.stringify({ name: "M0 Player" }));
    const prepared: number[] = [];
    const app = buildServer({
      audioDir,
      frontendRoot: frontendDir,
      title: "吾輩は猫である",
      totalPages: 10,
      resolvePageImage: (pageNo, part) => {
        if (pageNo === 1 && part === 0) return join(imageDir, "p1_0.jpg");
        if (pageNo === 2 && part === 0) return join(imageDir, "missing.jpg");
        return null;
      },
      preparePage: async (pageNo) => {
        prepared.push(pageNo);
        return {
          pageNo,
          audioUrl: `/audio/${pageNo}.mp3`,
          durationMs: 1000,
          sentences: [{ text: "一文目。", startMs: 0, endMs: 1000, part: 0 }],
          images: [{ part: 0, url: `/api/pages/${pageNo}/image/0` }],
        };
      },
    });
    await app.ready();
    expect((await app.inject({ method: "GET", url: "/health" })).json()).toEqual({ status: "ok" });
    expect((await app.inject({ method: "GET", url: "/api/book" })).json()).toEqual({ title: "吾輩は猫である", totalPages: 10 });
    const prepare = await app.inject({ method: "POST", url: "/api/pages/1/prepare", headers: { "content-type": "application/json" }, payload: {} });
    expect(prepare.statusCode).toBe(200);
    expect(prepare.json()).toEqual({
      pageNo: 1,
      audioUrl: "/audio/1.mp3",
      durationMs: 1000,
      sentences: [{ text: "一文目。", startMs: 0, endMs: 1000, part: 0 }],
      images: [{ part: 0, url: "/api/pages/1/image/0" }],
    });
    expect(prepared).toEqual([1]);
    expect((await app.inject({ method: "POST", url: "/api/pages/abc/prepare", headers: { "content-type": "application/json" }, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/pages/0/prepare", headers: { "content-type": "application/json" }, payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/pages/11/prepare", headers: { "content-type": "application/json" }, payload: {} })).statusCode).toBe(404);
    expect(prepared).toEqual([1]);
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
    await app.close();
  });
});
