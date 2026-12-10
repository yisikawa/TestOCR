import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";

describe("server", () => {
  it("serves book info, prepares pages, and streams range audio", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-server-"));
    const audioDir = join(dir, "audio");
    mkdirSync(audioDir, { recursive: true });
    writeFileSync(join(audioDir, "chapter_1.mp3"), Buffer.alloc(5000, 1));
    const prepared: number[] = [];
    let model = "qwen2.5:14b";
    const app = buildServer({
      audioDir,
      title: "吾輩は猫である",
      totalPages: 10,
      preparePage: async (pageNo) => {
        prepared.push(pageNo);
        return { pageNo, audioUrl: `/audio/${pageNo}.mp3`, durationMs: 1000, sentences: [{ text: "一文目。", startMs: 0, endMs: 1000 }] };
      },
      settings: {
        getOllamaModel: () => model,
        setOllamaModel: (next) => { model = next; },
        listOllamaModels: async () => [model],
      },
    });
    await app.ready();
    expect((await app.inject({ method: "GET", url: "/health" })).json()).toEqual({ status: "ok" });
    expect((await app.inject({ method: "GET", url: "/api/book" })).json()).toEqual({ title: "吾輩は猫である", totalPages: 10 });
    const prepare = await app.inject({ method: "POST", url: "/api/pages/1/prepare", headers: { "content-type": "application/json" }, payload: {} });
    expect(prepare.statusCode).toBe(200);
    expect(prepare.json()).toEqual({ pageNo: 1, audioUrl: "/audio/1.mp3", durationMs: 1000, sentences: [{ text: "一文目。", startMs: 0, endMs: 1000 }] });
    expect(prepared).toEqual([1]);
    expect((await app.inject({ method: "POST", url: "/api/pages/abc/prepare", headers: { "content-type": "application/json" }, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/pages/0/prepare", headers: { "content-type": "application/json" }, payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/pages/11/prepare", headers: { "content-type": "application/json" }, payload: {} })).statusCode).toBe(404);
    expect(prepared).toEqual([1]);
    expect((await app.inject({ method: "GET", url: "/api/chapters" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/openapi.json" })).statusCode).toBe(200);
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
    await app.close();
  });

  it("lists models and saves the selected Ollama model", async () => {
    const models = ["llama3.1:8b", "qwen2.5:14b"];
    let model = "qwen2.5:14b";
    let listFails = false;
    const app = buildServer({
      audioDir: join(mkdtempSync(join(tmpdir(), "m0-server-settings-")), "audio"),
      title: "本",
      totalPages: 1,
      preparePage: async (pageNo) => ({ pageNo, audioUrl: `/audio/${pageNo}.mp3`, durationMs: 1, sentences: [] }),
      settings: {
        getOllamaModel: () => model,
        setOllamaModel: (next) => { model = next; },
        listOllamaModels: async () => {
          if (listFails) throw new Error("ollama down");
          return models;
        },
      },
    });
    await app.ready();

    expect((await app.inject({ method: "GET", url: "/api/settings" })).json()).toEqual({ ollamaModel: "qwen2.5:14b" });
    expect((await app.inject({ method: "GET", url: "/api/models" })).json()).toEqual({ models });
    const saved = await app.inject({ method: "POST", url: "/api/settings", headers: { "content-type": "application/json" }, payload: { ollamaModel: "llama3.1:8b" } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ ollamaModel: "llama3.1:8b" });
    expect(model).toBe("llama3.1:8b");
    expect((await app.inject({ method: "POST", url: "/api/settings", headers: { "content-type": "application/json" }, payload: { ollamaModel: "   " } })).statusCode).toBe(400);
    expect(model).toBe("llama3.1:8b");

    listFails = true;
    expect((await app.inject({ method: "GET", url: "/api/models" })).statusCode).toBe(502);
    await app.close();
  });
});
