import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";

describe("server", () => {
  it("serves chapters, health, openapi, and range audio", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-server-"));
    const audioDir = join(dir, "audio");
    mkdirSync(audioDir, { recursive: true });
    writeFileSync(join(audioDir, "chapter_0.mp3"), Buffer.alloc(5000, 1));
    const app = buildServer({ audioDir, chapters: [{ idx: 0, title: "第一章", audioUrl: "/audio/0.mp3", durationMs: 1000, sentences: [] }] });
    await app.ready();
    expect((await app.inject({ method: "GET", url: "/health" })).json()).toEqual({ status: "ok" });
    expect((await app.inject({ method: "GET", url: "/api/chapters" })).json()[0].title).toBe("第一章");
    expect((await app.inject({ method: "GET", url: "/api/openapi.json" })).statusCode).toBe(200);
    const range = await app.inject({ method: "GET", url: "/audio/0.mp3", headers: { range: "bytes=0-99" } });
    expect(range.statusCode).toBe(206);
    expect(range.rawPayload.length).toBe(100);
    const suffix = await app.inject({ method: "GET", url: "/audio/0.mp3", headers: { range: "bytes=-100" } });
    expect(suffix.statusCode).toBe(206);
    expect(suffix.headers["content-range"]).toBe("bytes 4900-4999/5000");
    expect(suffix.rawPayload.length).toBe(100);
    const emptySuffix = await app.inject({ method: "GET", url: "/audio/0.mp3", headers: { range: "bytes=-" } });
    expect(emptySuffix.statusCode).toBe(416);
    await app.close();
  });
});
