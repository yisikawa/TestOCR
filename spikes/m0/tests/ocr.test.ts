import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeOcrEngine, GlmOcrEngine, loadOcrResult, parseDocument, saveOcrResult } from "../src/ocr.js";

const document = {
  text: "第一章 テスト\nこれは本文です。\n",
  pages: [{
    blocks: [
      { layout: { textAnchor: { textSegments: [{ startIndex: 0, endIndex: 7 }] }, confidence: 0.96, boundingPoly: { vertices: [{ x: 10, y: 20 }, { x: 110, y: 20 }, { x: 110, y: 50 }, { x: 10, y: 50 }] } }, detectedLanguages: [{ languageCode: "ja" }] },
      { layout: { textAnchor: { textSegments: [{ startIndex: 8, endIndex: 16 }] }, confidence: 0.91, boundingPoly: { vertices: [{ x: 10, y: 60 }, { x: 210, y: 60 }, { x: 210, y: 90 }, { x: 10, y: 90 }] } }, detectedLanguages: [{ languageCode: "ja" }] },
    ],
  }],
};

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
      requests.push(JSON.parse(raw) as Record<string, unknown>);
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

describe("ocr", () => {
  it("parses Document AI blocks", () => {
    const result = parseDocument(document, "documentai");
    expect(result.blocks).toHaveLength(2);
    expect(result.blocks[0]?.bbox).toEqual([10, 20, 110, 50]);
    expect(result.detectedLanguages).toEqual(["ja"]);
  });

  it("round-trips gzip", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-ocr-"));
    const path = join(dir, "p1.json.gz");
    const result = await new FakeOcrEngine("テスト").recognize(path, "p1");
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
