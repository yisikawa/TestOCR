import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { FakeOcrEngine, GlmOcrEngine, fetchOllamaModelDigest, loadOcrResult, saveOcrResult } from "../src/ocr.js";

interface StubServer {
  url: string;
  requests: Array<Record<string, unknown>>;
  close(): Promise<void>;
}

async function startStub(handler: (requestCount: number, res: import("node:http").ServerResponse) => void): Promise<StubServer> {
  let count = 0;
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      count += 1;
      requests.push({ ...(JSON.parse(raw) as Record<string, unknown>), method: req.method, url: req.url });
      handler(count, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

function imageFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "m0-ocr-image-"));
  const path = join(dir, "page.jpg");
  writeFileSync(path, Buffer.from([1, 2, 3]));
  return path;
}

describe("fetchOllamaModelDigest", () => {
  it("reads the model digest from /api/tags", async () => {
    const config = loadConfig({ M0_OCR_MODEL: "glm-ocr" });
    const fakeFetch = (async () => new Response(JSON.stringify({
      models: [{ name: "glm-ocr:latest", digest: "sha256:abc" }],
    }), { status: 200 })) as typeof fetch;
    await expect(fetchOllamaModelDigest(config, fakeFetch)).resolves.toBe("sha256:abc");
  });

  it("returns unavailable when the digest cannot be read", async () => {
    const config = loadConfig({});
    const fakeFetch = (async () => new Response("no", { status: 500 })) as typeof fetch;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(fetchOllamaModelDigest(config, fakeFetch)).resolves.toBe("unavailable");
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe("ocr", () => {
  it("round-trips gzip", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-ocr-"));
    const path = join(dir, "p1.json.gz");
    const result = await new FakeOcrEngine("テスト").recognize(path);
    saveOcrResult(result, path);
    expect(loadOcrResult(path)).toEqual(result);
  });

  it("sends the glm-ocr request shape and returns trimmed text", async () => {
    const stub = await startStub((_count, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ response: " 新人不要 " }));
    });
    try {
      const engine = new GlmOcrEngine({ endpoint: stub.url, model: "glm-ocr", numCtx: 16384, timeoutMs: 5000, sleeper: async () => {} });
      const result = await engine.recognize(imageFile());
      expect(result.text).toBe("新人不要");
      expect(result.engine).toBe("glm-ocr");
      expect(stub.requests[0]).toMatchObject({
        model: "glm-ocr",
        prompt: "Text Recognition:",
        stream: false,
        options: { num_ctx: 16384, temperature: 0 },
      });
      expect(stub.requests[0]?.images).toEqual([Buffer.from([1, 2, 3]).toString("base64")]);
      expect(stub.requests[0]?.method).toBe("POST");
      expect(stub.requests[0]?.url).toBe("/api/generate");
    } finally {
      await stub.close();
    }
  });

  it("returns an empty string for an empty response", async () => {
    const stub = await startStub((_count, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ response: "" }));
    });
    try {
      const engine = new GlmOcrEngine({ endpoint: stub.url, sleeper: async () => {} });
      expect((await engine.recognize(imageFile())).text).toBe("");
    } finally {
      await stub.close();
    }
  });

  it("retries after a server error", async () => {
    const stub = await startStub((count, res) => {
      if (count === 1) {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("boom");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ response: "ok" }));
    });
    const sleeps: number[] = [];
    try {
      const engine = new GlmOcrEngine({ endpoint: stub.url, sleeper: async (ms) => { sleeps.push(ms); } });
      expect((await engine.recognize(imageFile())).text).toBe("ok");
      expect(stub.requests).toHaveLength(2);
      expect(sleeps).toEqual([1000]);
    } finally {
      await stub.close();
    }
  });

  it("fails after three attempts", async () => {
    const stub = await startStub((_count, res) => {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("down");
    });
    const sleeps: number[] = [];
    try {
      const engine = new GlmOcrEngine({ endpoint: stub.url, sleeper: async (ms) => { sleeps.push(ms); } });
      await expect(engine.recognize(imageFile())).rejects.toThrow("HTTP 503");
      expect(stub.requests).toHaveLength(3);
      expect(sleeps).toEqual([1000, 2000]);
    } finally {
      await stub.close();
    }
  });
});
