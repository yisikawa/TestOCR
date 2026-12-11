# ローカル OCR（glm-ocr 直接ライン）実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** GCP Document AI とテキスト整形ステップを廃止し、PDF ページ画像を Ollama の glm-ocr で文字起こしして、そのテキストを直接 GPT-SoVITS で読み上げるラインを `spikes/m0` に実装する。

**Architecture:** 既存の CLI パイプライン（`fetch → analyze → ocr → text → tts / serve`）を維持し、OCR エンジンだけを `GlmOcrEngine` に置換する。`analyze` は組方向（縦書き/横書き）を判定して `pages.json` に保存し、`ocr` は全ページを対象にページ（part）単位でキャッシュする。`text` は OCR テキストを決定的に段落・文分割するだけで、LLM 整形は行わない。

**Tech Stack:** Node.js 24 / TypeScript 5 / MuPDF.js / Fastify 5 / TypeBox / Vitest / Ollama（glm-ocr）/ GPT-SoVITS

**設計書:** `docs/superpowers/specs/2026-12-11-drive-book-tts-local-ocr-design.md`

## Global Constraints

- OCR リクエストは固定形: `POST {M0_OLLAMA_ENDPOINT}/api/generate`、`prompt: "Text Recognition:"`、`images: [base64]`、`stream: false`、`options: { num_ctx: M0_OCR_NUM_CTX, temperature: 0 }`
- `M0_OCR_NUM_CTX` の既定値は `16384`
- OCR は並列 1。ページ昇順 × part 順で逐次実行する
- 見開き分割順は言語ではなく組方向で決める: 縦書き = 右→左、横書き = 左→右
- part 0 は読み順の先頭（縦書きは右、横書きは左）
- OCR キャッシュの有効条件: ファイルが存在し、`engine === "glm-ocr"`、かつ `--force` なし
- モデル変更時は `--force` で再 OCR（キャッシュはモデル名を持たない）
- LLM によるテキスト整形は行わない
- コマンド体系は不変: `fetch → analyze → ocr → text → tts / serve`
- ドキュメント（設計書・計画）とコードのコミットはユーザー確認のうえ行う

---

## Task 1: 組方向の判定を PDF 解析に追加する

**Files:**
- Modify: `spikes/m0/src/config.ts`
- Modify: `spikes/m0/src/pdf.ts`
- Modify: `spikes/m0/src/cli.ts`（`cmdAnalyze` に lang を渡す）
- Test: `spikes/m0/tests/pdf.test.ts`
- Test: `spikes/m0/tests/config.test.ts`

**Interfaces:**
- Consumes: 既存の `analyzePdf(path, config?)`
- Produces:
  - `export type WritingDirection = "vertical" | "horizontal"`（`config.ts`）
  - `export type WritingDirectionSetting = WritingDirection | "auto"`（`config.ts`）
  - `M0Config.writingDirection: WritingDirectionSetting`（`M0_WRITING_DIRECTION`、既定 `"auto"`）
  - `PdfInfo.writingDirection: WritingDirection`
  - `analyzePdf(path: string, config?: M0Config, fallbackLanguage = "ja"): Promise<PdfInfo>`
  - `export function decideWritingDirection(verticalChars: number, horizontalChars: number, fallback: WritingDirection): WritingDirection`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/pdf.test.ts` の先頭の import を次のように変更する。

```ts
import { loadConfig } from "../src/config.js";
import { analyzePdf, decideWritingDirection, renderPageJpeg, renderSpreadHalves } from "../src/pdf.js";
```

`makeTextPdf` を、100 文字を超える横書きテキストを描くよう変更する。

```ts
async function makeTextPdf(path: string, size: [number, number] = [595, 842]) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage(size);
  const text = "This is a text layer page with enough characters for detection. ".repeat(4);
  page.drawText(text, { x: 72, y: 760, size: 9, maxWidth: size[0] - 144, lineHeight: 12 });
  writeFileSync(path, await pdf.save());
}
```

`describe("pdf", ...)` の末尾に次のテストを追加する。

```ts
  it("detects horizontal writing from a horizontal text layer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-pdf-"));
    const path = join(dir, "horizontal.pdf");
    await makeTextPdf(path);
    const info = await analyzePdf(path);
    expect(info.writingDirection).toBe("horizontal");
  });

  it("falls back to the language default when there is no text layer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-pdf-"));
    const path = join(dir, "image.pdf");
    await makeImagePdf(path);
    expect((await analyzePdf(path, undefined, "ja")).writingDirection).toBe("vertical");
    expect((await analyzePdf(path, undefined, "en")).writingDirection).toBe("horizontal");
  });

  it("honors an explicit writing direction", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-pdf-"));
    const path = join(dir, "override.pdf");
    await makeTextPdf(path);
    const info = await analyzePdf(path, loadConfig({ M0_WRITING_DIRECTION: "vertical" }));
    expect(info.writingDirection).toBe("vertical");
  });

  it("classifies writing direction from character counts", () => {
    expect(decideWritingDirection(120, 10, "horizontal")).toBe("vertical");
    expect(decideWritingDirection(10, 120, "vertical")).toBe("horizontal");
    expect(decideWritingDirection(1, 1, "vertical")).toBe("vertical");
    expect(decideWritingDirection(1, 1, "horizontal")).toBe("horizontal");
  });
```

`spikes/m0/tests/config.test.ts` に次を追加する（既存の `it` の後に追加）。

```ts
  it("defaults the writing direction to auto", () => {
    expect(loadConfig({}).writingDirection).toBe("auto");
  });

  it("reads and validates the writing direction", () => {
    expect(loadConfig({ M0_WRITING_DIRECTION: "vertical" }).writingDirection).toBe("vertical");
    expect(loadConfig({ M0_WRITING_DIRECTION: "horizontal" }).writingDirection).toBe("horizontal");
    expect(() => loadConfig({ M0_WRITING_DIRECTION: "sideways" })).toThrow();
  });
```

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/pdf.test.ts tests/config.test.ts`

Expected: FAIL（`decideWritingDirection` が存在しない、`writingDirection` が `undefined`、`M0_WRITING_DIRECTION` が無視される）

- [ ] **Step 3: config.ts に設定を追加する**

`spikes/m0/src/config.ts` の `M0Config` に次を追加する（`textLayerMinChars` の近く）。

```ts
export type WritingDirection = "vertical" | "horizontal";
export type WritingDirectionSetting = WritingDirection | "auto";

export interface M0Config {
  // ... 既存フィールド ...
  textLayerMinChars: number;
  writingDirection: WritingDirectionSetting;
  ollamaEndpoint: string;
  // ... 既存フィールド ...
}
```

`numberEnv` の近くに次の関数を追加する。

```ts
function writingDirectionEnv(value: string | undefined): WritingDirectionSetting {
  if (value === undefined || value.trim() === "" || value === "auto") return "auto";
  if (value === "vertical" || value === "horizontal") return value;
  throw new Error(`invalid writing direction: ${value}`);
}
```

`loadConfig` の返り値に次を追加する。

```ts
    writingDirection: writingDirectionEnv(env.M0_WRITING_DIRECTION),
```

- [ ] **Step 4: pdf.ts に判定ロジックを追加する**

`spikes/m0/src/pdf.ts` の import を変更する。

```ts
import type { M0Config, WritingDirection } from "./config.js";
```

`PdfInfo` に `writingDirection` を追加する。

```ts
export interface PdfInfo {
  path: string;
  title: string;
  pageCount: number;
  toc: Array<{ level: number; title: string; page: number }>;
  writingDirection: WritingDirection;
  pages: PdfPageInfo[];
}
```

`textStats` の後に次の関数を追加する。

```ts
export function decideWritingDirection(
  verticalChars: number,
  horizontalChars: number,
  fallback: WritingDirection,
): WritingDirection {
  if (verticalChars + horizontalChars < 100) return fallback;
  return verticalChars > horizontalChars ? "vertical" : "horizontal";
}

function countWritingModes(page: mupdf.Page): { verticalChars: number; horizontalChars: number } {
  const stext = page.toStructuredText("preserve-images");
  try {
    const json = JSON.parse(stext.asJSON()) as {
      blocks?: Array<{ lines?: Array<{ wmode?: number; text?: string }> }>;
    };
    let verticalChars = 0;
    let horizontalChars = 0;
    for (const block of json.blocks ?? []) {
      for (const line of block.lines ?? []) {
        const chars = [...(line.text ?? "")].filter((char) => !/\s/.test(char)).length;
        if (line.wmode === 1) verticalChars += chars;
        else horizontalChars += chars;
      }
    }
    return { verticalChars, horizontalChars };
  } finally {
    stext.destroy();
  }
}
```

`analyzePdf` のシグネチャと先頭を変更する。

```ts
export async function analyzePdf(path: string, config?: M0Config, fallbackLanguage = "ja"): Promise<PdfInfo> {
  const doc = openPdf(path);
  try {
    const pageCount = doc.countPages();
    let writingDirection: WritingDirection;
    if (config?.writingDirection === "vertical" || config?.writingDirection === "horizontal") {
      writingDirection = config.writingDirection;
    } else {
      let verticalChars = 0;
      let horizontalChars = 0;
      let sampled = 0;
      for (let index = 0; index < pageCount && sampled < 10; index += 1) {
        const counts = await withPdfPage(doc, index, (page) => countWritingModes(page));
        if (counts.verticalChars + counts.horizontalChars === 0) continue;
        verticalChars += counts.verticalChars;
        horizontalChars += counts.horizontalChars;
        sampled += 1;
      }
      writingDirection = decideWritingDirection(
        verticalChars,
        horizontalChars,
        fallbackLanguage === "ja" ? "vertical" : "horizontal",
      );
    }
    const pages: PdfPageInfo[] = [];
    // ... 既存の pages ループはそのまま ...
    return {
      path, title: basename(path, ".pdf"), pageCount,
      toc: flattenOutline(outline),
      writingDirection,
      pages,
    };
    // ... 既存の finally ...
```

- [ ] **Step 5: cli.ts で lang を analyze に渡す**

`cmdAnalyze` のシグネチャと本体を変更する。

```ts
async function cmdAnalyze(config: M0Config, slug: string, lang: string): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await analyzePdf(join(dir, "source.pdf"), config, lang);
  const drivePath = join(dir, "drive.json");
  if (existsSync(drivePath)) {
    const drive = await readJson<{ name: string }>(drivePath);
    info.title = drive.name.replace(/\.pdf$/i, "");
  }
  await writeFile(join(dir, "pages.json"), JSON.stringify(info, null, 2));
  console.log(`pages=${info.pageCount} needsOcr=${info.pages.filter((page) => page.needsOcr).length} toc=${info.toc.length} direction=${info.writingDirection} title=${info.title}`);
```
（`needsOcr` の表示は Task 5 で削除する。この時点では残ってよい）

`main` の `analyze` 呼び出しを変更する。

```ts
    case "analyze": await cmdAnalyze(config, slug, values.lang); return;
```

- [ ] **Step 6: テストが通ることを確認する**

Run: `cd spikes/m0 && npx vitest run tests/pdf.test.ts tests/config.test.ts`

Expected: PASS（4 件 + 既存テスト）

- [ ] **Step 7: コミット**

```bash
git add spikes/m0/src/config.ts spikes/m0/src/pdf.ts spikes/m0/src/cli.ts spikes/m0/tests/pdf.test.ts spikes/m0/tests/config.test.ts
git commit -m "feat(m0-ts): detect writing direction during PDF analysis"
```

---

## Task 2: GlmOcrEngine を追加する（既存エンジンは維持）

**Files:**
- Modify: `spikes/m0/src/ocr.ts`
- Modify: `spikes/m0/src/config.ts`
- Test: `spikes/m0/tests/ocr.test.ts`
- Test: `spikes/m0/tests/config.test.ts`

**Interfaces:**
- Consumes: 既存の `OcrEngine` / `OcrResult` / `saveOcrResult` / `loadOcrResult`
- Produces:
  - `export interface GlmOcrOptions { endpoint: string; model?: string; numCtx?: number; timeoutMs?: number; sleeper?: (ms: number) => Promise<void>; fetchImpl?: typeof fetch }`
  - `export class GlmOcrEngine implements OcrEngine { name = "glm-ocr"; recognize(imagePath: string): Promise<OcrResult> }`
  - `M0Config.ocrModel: string`（`M0_OCR_MODEL`、既定 `"glm-ocr"`）
  - `M0Config.ocrNumCtx: number`（`M0_OCR_NUM_CTX`、既定 `16384`）
  - `M0Config.ocrTimeoutMs: number`（`M0_OCR_TIMEOUT_MS`、既定 `300000`）

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/ocr.test.ts` を次の内容に置き換える（Document AI のテストは Task 5 で削除するため、ここでは残したまま追加する）。

```ts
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
```

`spikes/m0/tests/config.test.ts` の `describe` 内に追加する。

```ts
  it("defaults glm-ocr settings", () => {
    const config = loadConfig({});
    expect(config.ocrModel).toBe("glm-ocr");
    expect(config.ocrNumCtx).toBe(16384);
    expect(config.ocrTimeoutMs).toBe(300_000);
  });

  it("reads glm-ocr env overrides", () => {
    const config = loadConfig({
      M0_OCR_MODEL: "glm-ocr:q8_0",
      M0_OCR_NUM_CTX: "8192",
      M0_OCR_TIMEOUT_MS: "120000",
    });
    expect(config.ocrModel).toBe("glm-ocr:q8_0");
    expect(config.ocrNumCtx).toBe(8192);
    expect(config.ocrTimeoutMs).toBe(120_000);
  });
```

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/ocr.test.ts tests/config.test.ts`

Expected: FAIL（`GlmOcrEngine` が存在しない、`ocrModel` が `undefined`）

- [ ] **Step 3: config.ts に OCR 設定を追加する**

`M0Config` に追加する。

```ts
  ocrModel: string;
  ocrNumCtx: number;
  ocrTimeoutMs: number;
```

`loadConfig` の返り値に追加する（`ollamaEndpoint` の近く）。

```ts
    ocrModel: env.M0_OCR_MODEL ?? "glm-ocr",
    ocrNumCtx: numberEnv(env.M0_OCR_NUM_CTX, 16384),
    ocrTimeoutMs: numberEnv(env.M0_OCR_TIMEOUT_MS, 300_000),
```

- [ ] **Step 4: ocr.ts に GlmOcrEngine を追加する**

`spikes/m0/src/ocr.ts` の末尾（`loadOcrResult` の後）に追加する。

```ts
export interface GlmOcrOptions {
  endpoint: string;
  model?: string;
  numCtx?: number;
  timeoutMs?: number;
  sleeper?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
}

const GLM_OCR_PROMPT = "Text Recognition:";

export class GlmOcrEngine implements OcrEngine {
  name = "glm-ocr";
  private readonly endpoint: string;
  private readonly model: string;
  private readonly numCtx: number;
  private readonly timeoutMs: number;
  private readonly sleeper: (ms: number) => Promise<void>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GlmOcrOptions) {
    this.endpoint = options.endpoint.replace(/\/+$/, "");
    this.model = options.model ?? "glm-ocr";
    this.numCtx = options.numCtx ?? 16384;
    this.timeoutMs = options.timeoutMs ?? 300_000;
    this.sleeper = options.sleeper ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async recognize(imagePath: string): Promise<OcrResult> {
    const content = readFileSync(imagePath).toString("base64");
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await this.fetchImpl(`${this.endpoint}/api/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: this.model,
            prompt: GLM_OCR_PROMPT,
            images: [content],
            stream: false,
            options: { num_ctx: this.numCtx, temperature: 0 },
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!response.ok) {
          let detail = "";
          try { detail = (await response.text()).trim().slice(0, 200); } catch { detail = ""; }
          throw new Error(`ollama request failed: HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
        }
        const payload = (await response.json()) as { response?: unknown };
        if (typeof payload.response !== "string") throw new Error('ollama response is missing a "response" string');
        return { text: payload.response.trim(), blocks: [], detectedLanguages: [], engine: this.name, imageWidth: 0, imageHeight: 0 };
      } catch (error) {
        lastError = error;
        if (attempt < 2) await this.sleeper(1000 * 2 ** attempt);
      }
    }
    throw new Error(`glm-ocr failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }
}
```

- [ ] **Step 5: テストが通ることを確認する**

Run: `cd spikes/m0 && npx vitest run tests/ocr.test.ts tests/config.test.ts`

Expected: PASS（6 件 + 既存 + 追加分）

- [ ] **Step 6: コミット**

```bash
git add spikes/m0/src/ocr.ts spikes/m0/src/config.ts spikes/m0/tests/ocr.test.ts spikes/m0/tests/config.test.ts
git commit -m "feat(m0-ts): add glm-ocr engine for local page OCR"
```

---

## Task 3: CLI を glm-ocr パイプラインに切り替える

**Files:**
- Modify: `spikes/m0/src/text.ts`（`TextState` / `upsertTextPage` を移動）
- Modify: `spikes/m0/src/llm.ts`（移動した定義を削除）
- Modify: `spikes/m0/src/cli.ts`
- Test: `spikes/m0/tests/cli.test.ts`

**Interfaces:**
- Consumes: `GlmOcrEngine`, `PdfInfo.writingDirection`, `loadOcrResult`, `saveOcrResult`, `buildSentences`, `detectLanguage`
- Produces:
  - `export interface TextState { title: string; totalPages: number; pages: TextPage[] }`（`text.ts`）
  - `export function upsertTextPage(state: TextState, page: TextPage): TextState`（`text.ts`）
  - `export async function ensurePageOcr(config: M0Config, dir: string, info: PdfInfo, pageNo: number, force: boolean, engine?: OcrEngine): Promise<void>`（`cli.ts`）
  - `export function buildTextPageFromOcr(dir: string, info: PdfInfo, pageNo: number, fallbackLanguage: string): TextPage`（`cli.ts`）

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/cli.test.ts` を次の内容に置き換える。

```ts
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { buildTextPageFromOcr, ensurePageOcr, parsePages } from "../src/cli.js";
import { loadConfig } from "../src/config.js";
import { FakeOcrEngine, loadOcrResult, saveOcrResult } from "../src/ocr.js";
import { analyzePdf, type PdfInfo } from "../src/pdf.js";

async function makeImagePdf(path: string): Promise<void> {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z0GQAAAAASUVORK5CYII=", "base64");
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const image = await pdf.embedPng(png);
  page.drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
  writeFileSync(path, await pdf.save());
}

class CountingFakeEngine extends FakeOcrEngine {
  calls = 0;
  override async recognize(...args: Parameters<FakeOcrEngine["recognize"]>) {
    this.calls += 1;
    return super.recognize(...args);
  }
}

describe("parsePages", () => {
  it("parses ranges and lists", () => {
    expect(parsePages("1-3,5")).toEqual([1, 2, 3, 5]);
    expect(() => parsePages("3-1")).toThrow();
    expect(() => parsePages("0")).toThrow();
  });
});

describe("ensurePageOcr", () => {
  it("caches OCR results per part and honors force", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-ocr-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const info = await analyzePdf(path, loadConfig({ M0_OCR_DPI: "72" }));
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const engine = new CountingFakeEngine("テスト本文");

    await ensurePageOcr(config, dir, info, 1, false, engine);
    const out = join(dir, "ocr", "p0001_0.json.gz");
    expect(existsSync(out)).toBe(true);
    expect(engine.calls).toBe(1);
    expect(loadOcrResult(out)).toMatchObject({ text: "テスト本文", engine: "fake" });

    await ensurePageOcr(config, dir, info, 1, false, engine);
    expect(engine.calls).toBe(1);

    await ensurePageOcr(config, dir, info, 1, true, engine);
    expect(engine.calls).toBe(2);
  });
});

describe("buildTextPageFromOcr", () => {
  it("joins parts in reading order and splits sentences", () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-text-"));
    saveOcrResult({ text: "右ページ一文。右ページ二文。", blocks: [], detectedLanguages: [], engine: "glm-ocr", imageWidth: 1, imageHeight: 1 }, join(dir, "ocr", "p0001_0.json.gz"));
    saveOcrResult({ text: "左ページ一文。", blocks: [], detectedLanguages: [], engine: "glm-ocr", imageWidth: 1, imageHeight: 1 }, join(dir, "ocr", "p0001_1.json.gz"));
    const info: PdfInfo = {
      path: join(dir, "source.pdf"),
      title: "t",
      pageCount: 1,
      writingDirection: "vertical",
      toc: [],
      pages: [{ pageNo: 1, width: 100, height: 100, isSpread: true }],
    };
    const page = buildTextPageFromOcr(dir, info, 1, "ja");
    expect(page.text).toBe("右ページ一文。右ページ二文。\n\n左ページ一文。");
    expect(page.sentences.map((sentence) => sentence.text)).toEqual(["右ページ一文。", "右ページ二文。", "左ページ一文。"]);
  });
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts`

Expected: FAIL（`ensurePageOcr` / `buildTextPageFromOcr` が存在しない）

- [ ] **Step 3: TextState と upsertTextPage を text.ts へ移動する**

`spikes/m0/src/text.ts` の末尾に追加する。

```ts
export interface TextState {
  title: string;
  totalPages: number;
  pages: TextPage[];
}

export function upsertTextPage(state: TextState, page: TextPage): TextState {
  const pages = state.pages.filter((item) => item.pageNo !== page.pageNo);
  pages.push(page);
  pages.sort((a, b) => a.pageNo - b.pageNo);
  return { ...state, pages };
}
```

`spikes/m0/src/llm.ts` から `TextState` と `upsertTextPage` の定義を削除する（`FormattedPage` など他の定義は残す）。

- [ ] **Step 4: cli.ts を新しいパイプラインへ切り替える**

import を次のように変更する（該当行のみ）。

```ts
import { DocumentAiEngine, loadOcrResult, saveOcrResult, type OcrEngine } from "./ocr.js";
```
を
```ts
import { GlmOcrEngine, loadOcrResult, saveOcrResult, type OcrEngine } from "./ocr.js";
```
に変更する。

```ts
import { detectLanguage, type PageContent, type TextPage } from "./text.js";
```
を
```ts
import { buildSentences, detectLanguage, upsertTextPage, type TextPage, type TextState } from "./text.js";
```
に変更する。

```ts
import { buildPagesFromFormattedPages, formatPagesWithOllama, listOllamaModels, upsertTextPage, type TextState } from "./llm.js";
```
の行を削除する。

`pageContents` / `loadPageContents` / `formatOnePage` を次のコードに置き換える。

```ts
export async function ensurePageOcr(
  config: M0Config,
  dir: string,
  info: PdfInfo,
  pageNo: number,
  force: boolean,
  engine: OcrEngine = new GlmOcrEngine({
    endpoint: config.ollamaEndpoint,
    model: config.ocrModel,
    numCtx: config.ocrNumCtx,
    timeoutMs: config.ocrTimeoutMs,
  }),
): Promise<void> {
  const page = info.pages.find((item) => item.pageNo === pageNo);
  if (!page) throw new Error(`page not found in pages.json: ${pageNo}`);
  const partCount = page.isSpread ? 2 : 1;
  const missing = Array.from({ length: partCount }, (_, part) => part).filter((part) => {
    const out = join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`);
    if (!existsSync(out) || force) return true;
    return loadOcrResult(out).engine !== engine.name;
  });
  if (missing.length === 0) return;
  const images: RenderedImage[] = page.isSpread
    ? await renderSpreadHalves(
        join(dir, "source.pdf"), pageNo, join(dir, "tmp"),
        config.ocrDpi,
        info.writingDirection === "horizontal" ? "left-to-right" : "right-to-left",
        config.ocrJpegQuality,
      )
    : [await renderPageJpeg(join(dir, "source.pdf"), pageNo, join(dir, "tmp", `p${pad(pageNo)}.jpg`), config.ocrDpi, config.ocrJpegQuality)];
  for (const part of missing) {
    const out = join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`);
    const result = await engine.recognize(images[part]!.path);
    saveOcrResult({ ...result, imageWidth: images[part]!.width, imageHeight: images[part]!.height }, out);
    console.log(`ocr p${pageNo} part=${part} chars=${result.text.length}`);
  }
}

export function buildTextPageFromOcr(dir: string, info: PdfInfo, pageNo: number, fallbackLanguage: string): TextPage {
  const page = info.pages.find((item) => item.pageNo === pageNo);
  if (!page) throw new Error(`page not found in pages.json: ${pageNo}`);
  const parts = [0, 1].filter((part) => existsSync(join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`)));
  const texts = parts
    .map((part) => loadOcrResult(join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`)).text.trim())
    .filter(Boolean);
  const text = texts.join("\n\n");
  const language = pageLanguage(text, fallbackLanguage);
  return { pageNo, text, sentences: buildSentences(text, language) };
}

async function textPageFor(config: M0Config, dir: string, info: PdfInfo, pageNo: number, fallbackLanguage: string): Promise<TextPage> {
  await ensurePageOcr(config, dir, info, pageNo, false);
  const page = buildTextPageFromOcr(dir, info, pageNo, fallbackLanguage);
  if (!page.text.trim()) throw new Error(`page ${pageNo} has no readable text`);
  return page;
}
```

`cmdOcr` を次のように変更する。

```ts
async function cmdOcr(config: M0Config, slug: string, pagesText: string | undefined, force: boolean): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await readJson<PdfInfo>(join(dir, "pages.json"));
  const selected = pagesText ? parsePages(pagesText) : info.pages.map((page) => page.pageNo);
  const engine = new GlmOcrEngine({
    endpoint: config.ollamaEndpoint,
    model: config.ocrModel,
    numCtx: config.ocrNumCtx,
    timeoutMs: config.ocrTimeoutMs,
  });
  for (const pageNo of selected) {
    await ensurePageOcr(config, dir, info, pageNo, force, engine);
  }
}
```
`main` の `ocr` 呼び出しを次に変更する。

```ts
    case "ocr": await cmdOcr(config, slug, values.pages, values.force); return;
```

`cmdText` を次のように変更する。

```ts
async function cmdText(config: M0Config, slug: string, pageNo: number, lang: string): Promise<void> {
  if (!Number.isInteger(pageNo) || pageNo <= 0) throw new Error(`invalid page: ${pageNo}`);
  const dir = bookDir(config, slug);
  const info = await readJson<PdfInfo>(join(dir, "pages.json"));
  if (pageNo > info.pageCount) throw new Error(`page out of range: ${pageNo} (total ${info.pageCount})`);
  const state = await loadTextState(dir, info);
  const page = await textPageFor(config, dir, info, pageNo, lang);
  await saveTextState(dir, upsertTextPage(state, page));
  console.log(`title=${info.title} page=${page.pageNo} chars=${page.text.length} sentences=${page.sentences.length}`);
}
```

`cmdServe` の `prepare` 内の `formatOnePage(...)` 呼び出しを次に変更する（設定まわりの配線は Task 4 まで残す）。

```ts
      page = await textPageFor(runtimeConfig, dir, info, pageNo, lang);
```

- [ ] **Step 5: テストが通ることを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts tests/pdf.test.ts`

Expected: PASS

- [ ] **Step 6: 型チェック**

Run: `cd spikes/m0 && npm run build`

Expected: この時点では `llm.ts` / `settings.ts` がまだ存在するため PASS すること。失敗する場合は未使用 import や `pageContents` の残骸を確認する。

- [ ] **Step 7: コミット**

```bash
git add spikes/m0/src/cli.ts spikes/m0/src/text.ts spikes/m0/src/llm.ts spikes/m0/tests/cli.test.ts
git commit -m "feat(m0-ts): run pages through glm-ocr and split text without LLM"
```

---

## Task 4: 設定 UI / API を削除する

**Files:**
- Modify: `spikes/m0/src/server.ts`
- Modify: `spikes/m0/src/player/index.html`
- Modify: `spikes/m0/src/cli.ts`（serve の設定配線を削除）
- Delete: `spikes/m0/src/settings.ts`
- Delete: `spikes/m0/src/llm.ts`
- Delete: `spikes/m0/tests/settings.test.ts`
- Delete: `spikes/m0/tests/llm.test.ts`
- Test: `spikes/m0/tests/server.test.ts`

**Interfaces:**
- Consumes: `buildServer(options)`（`settings` オプションを失う）
- Produces: `BuildServerOptions { audioDir; title; totalPages; preparePage }`

- [ ] **Step 1: テストを変更する**

`spikes/m0/tests/server.test.ts` から 2 つ目の `it("lists models and saves the selected Ollama model", ...)` を削除する。1 つ目の `buildServer({...})` 呼び出しから `settings: {...}` ブロック（`getOllamaModel` / `setOllamaModel` / `listOllamaModels`）を削除する。`let model = "qwen2.5:14b";` も削除する。

1 つ目のテストに次を追加する。

```ts
    expect((await app.inject({ method: "GET", url: "/api/settings" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/models" })).statusCode).toBe(404);
```

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/server.test.ts`

Expected: FAIL（現状は `/api/settings` と `/api/models` が 200 を返す）

- [ ] **Step 3: server.ts から設定 API を削除する**

削除する定義:
- `const SettingsSchema = ...`
- `const ModelsSchema = ...`
- `export interface ServerSettings { ... }`
- `BuildServerOptions` の `settings: ServerSettings;`
- `app.get("/api/settings", ...)` と `app.post("/api/settings", ...)` のルート
- `app.get("/api/models", ...)` のルート

`ErrorSchema` は `/api/pages/:page/prepare` で引き続き使われるため残す。

- [ ] **Step 4: プレイヤーからハンバーガーメニューを削除する**

`spikes/m0/src/player/index.html` から次を削除する:
- CSS: `.overlay`、`.drawer`、`.drawer-head`、`.drawer h2`、`.drawer label`、`.drawer select`、`.hint`、`#modelStatus` の各ルール（22〜28 行目相当）
- `<button id="menuButton" ...>☰</button>`
- `<div id="menuOverlay" ...></div>` と `<aside id="menu" ...>...</aside>` のブロック全体（46〜56 行目相当）
- スクリプト冒頭の要素参照から `menuButton`、`menu`、`menuOverlay`、`menuClose`、`modelSelect`、`modelStatus` を削除
- `let currentModel = "", menuLoading = false, menuSaving = false;` の行
- `async function openMenu() {...}` と `async function closeMenu() {...}` の関数全体
- `menuButton.onclick`、`menuClose.onclick`、`menuOverlay.onclick`、`document.addEventListener("keydown", ...)` の 4 行

削除後のスクリプト冒頭は次のようになる。

```js
    const audio = document.getElementById("audio"), title = document.getElementById("title"), progress = document.getElementById("progress"),
      sentence = document.getElementById("sentence"), pageInput = document.getElementById("pageInput"),
      prevButton = document.getElementById("prev"), nextButton = document.getElementById("next");
    let book = null, totalPages = 0, current = 1, loadedPage = 1, currentSentences = [], lastSavedSecond = -1, prepareToken = 0, preparing = false;
```

- [ ] **Step 5: cli.ts の serve から設定配線を削除する**

`loadSettings, saveSettings` の import を削除する。

`cmdServe` の先頭を次のように変更する。

```ts
async function cmdServe(config: M0Config, slug: string, port: number, lang: string): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await readJson<PdfInfo>(join(dir, "pages.json"));
  let state = await loadTextState(dir, info);
  let profile: VoiceProfile | undefined;
  let engine: GptSovitsEngine | undefined;
  let queue: Promise<unknown> = Promise.resolve();
```

`prepare` 内の `textPageFor(runtimeConfig, ...)` を `textPageFor(config, ...)` に変更する。

`buildServer` 呼び出しから `settings: {...}` ブロックを削除する。

ログ行から `ollamaModel=${runtimeConfig.ollamaModel}` を削除する。

- [ ] **Step 6: ファイルを削除する**

```bash
rm spikes/m0/src/settings.ts spikes/m0/src/llm.ts spikes/m0/tests/settings.test.ts spikes/m0/tests/llm.test.ts
```

- [ ] **Step 7: テストが通ることを確認する**

Run: `cd spikes/m0 && npx vitest run tests/server.test.ts tests/cli.test.ts`

Expected: PASS

Run: `cd spikes/m0 && npm run build`

Expected: PASS

- [ ] **Step 8: コミット**

```bash
git add spikes/m0/src/server.ts spikes/m0/src/player/index.html spikes/m0/src/cli.ts spikes/m0/src/settings.ts spikes/m0/src/llm.ts spikes/m0/tests/server.test.ts spikes/m0/tests/settings.test.ts spikes/m0/tests/llm.test.ts
git commit -m "refactor(m0-ts): remove Ollama formatting settings UI and API"
```

---

## Task 5: 旧 OCR / テキスト層依存を削除して仕上げる

**Files:**
- Modify: `spikes/m0/src/ocr.ts`
- Modify: `spikes/m0/src/pdf.ts`
- Modify: `spikes/m0/src/text.ts`
- Modify: `spikes/m0/src/config.ts`
- Modify: `spikes/m0/src/doctor.ts`
- Modify: `spikes/m0/src/cli.ts`
- Modify: `spikes/m0/package.json`（npm uninstall で自動更新）
- Modify: `spikes/m0/.env.example`
- Modify: `spikes/m0/README.md`
- Test: `spikes/m0/tests/ocr.test.ts`
- Test: `spikes/m0/tests/pdf.test.ts`
- Test: `spikes/m0/tests/config.test.ts`
- Test: `spikes/m0/tests/doctor.test.ts`
- Test: `spikes/m0/tests/cli.test.ts`

**Interfaces:**
- Produces:
  - `export interface OcrResult { text: string; engine: string; imageWidth: number; imageHeight: number }`
  - `export interface OcrEngine { name: string; recognize(imagePath: string): Promise<OcrResult> }`
  - `export interface PdfPageInfo { pageNo: number; width: number; height: number; isSpread: boolean }`
  - `PageContent` は削除（`text.ts`）

- [ ] **Step 1: テストを新しい型に合わせる**

`spikes/m0/tests/ocr.test.ts`:
- `parseDocument` の import と `document` 定数と `it("parses Document AI blocks", ...)` を削除
- `FakeOcrEngine` の呼び出しを `new FakeOcrEngine("テスト").recognize(path)` に変更

`spikes/m0/tests/pdf.test.ts`:
- `it("detects a text layer", ...)` と `it("detects an image-only page", ...)` を削除
- 組方向テスト（Task 1 で追加）と spread テストは維持

`spikes/m0/tests/config.test.ts`:
- `expect(config.ollamaModel).toBe("qwen2.5:14b")` と `expect(config.ollamaTimeoutMs).toBe(300_000)` を削除
- env overrides テストから `M0_OLLAMA_MODEL`、`M0_OLLAMA_TIMEOUT_MS`、`GOOGLE_APPLICATION_CREDENTIALS` と対応する期待値を削除
- Task 1 / Task 2 で追加したテストは維持

`spikes/m0/tests/cli.test.ts`:
- `saveOcrResult` に渡すオブジェクトから `blocks: []` と `detectedLanguages: []` を削除する

`spikes/m0/tests/doctor.test.ts` を次の内容に置き換える。

```ts
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { runDoctor } from "../src/doctor.js";

describe("runDoctor", () => {
  it("reports tools and the OCR model", async () => {
    const config = loadConfig({ M0_OCR_MODEL: "glm-ocr" });
    const checks = await runDoctor(
      config,
      async (cmd) => {
        if (cmd === "rclone") return { stdout: "rclone v1.73.1", stderr: "" };
        throw new Error(`${cmd} not found`);
      },
      async (input) => {
        if (String(input).endsWith("/api/tags")) {
          return { ok: true, status: 200, json: async () => ({ models: [{ name: "glm-ocr:latest" }, { name: "qwen2.5:14b" }] }) } as Response;
        }
        return { ok: false, status: 503 } as Response;
      },
    );
    expect(checks.find((check) => check.name === "rclone")?.ok).toBe(true);
    expect(checks.find((check) => check.name === "ffmpeg")?.ok).toBe(false);
    expect(checks.find((check) => check.name === "ollama")?.ok).toBe(true);
    expect(checks.find((check) => check.name === "ocr-model")?.ok).toBe(true);
    expect(checks.find((check) => check.name === "ocr-model")?.detail).toContain("glm-ocr");
    expect(checks.find((check) => check.name === "gpt-sovits")?.ok).toBe(false);
  });
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/ocr.test.ts tests/pdf.test.ts tests/config.test.ts tests/doctor.test.ts`

Expected: FAIL（`parseDocument` はまだ存在するがテストから消えるため、`doctor` の `ollama` / `ocr-model` 未実装で失敗）

- [ ] **Step 3: ocr.ts を簡素化する**

- `import { DocumentProcessorServiceClient } from "@google-cloud/documentai";` を削除
- `OcrBlock` インターフェースを削除
- `OcrResult` を次のように変更する。

```ts
export interface OcrResult {
  text: string;
  engine: string;
  imageWidth: number;
  imageHeight: number;
}
```

- `OcrEngine` を次のように変更する。

```ts
export interface OcrEngine {
  name: string;
  recognize(imagePath: string): Promise<OcrResult>;
}
```

- `anchorText`、`parseDocument`、`DocumentAiEngine` を削除
- `FakeOcrEngine` を次のように変更する。

```ts
export class FakeOcrEngine implements OcrEngine {
  name = "fake";
  constructor(private readonly text: string) {}
  async recognize(_imagePath: string): Promise<OcrResult> {
    return { text: this.text, engine: this.name, imageWidth: 0, imageHeight: 0 };
  }
}
```

- `GlmOcrEngine.recognize` の戻り値を次のように変更する。

```ts
        return { text: payload.response.trim(), engine: this.name, imageWidth: 0, imageHeight: 0 };
```

- [ ] **Step 4: pdf.ts からテキスト層統計を削除する**

- `PdfPageInfo` を次のように変更する。

```ts
export interface PdfPageInfo {
  pageNo: number;
  width: number;
  height: number;
  isSpread: boolean;
}
```

- `textStats`、`pageJson`、`BlockJson` を削除する
- `analyzePdf` の pages ループを次に置き換える。

```ts
    const pages: PdfPageInfo[] = [];
    for (let index = 0; index < pageCount; index += 1) {
      const bounds = await withPdfPage(doc, index, (page) => {
        const box = page.getBounds();
        return { width: box[2] - box[0], height: box[3] - box[1] };
      });
      pages.push({
        pageNo: index + 1,
        width: bounds.width,
        height: bounds.height,
        isSpread: bounds.height > 0 && bounds.width / bounds.height > (config?.spreadThreshold ?? 1.15),
      });
    }
```

- `countWritingModes` / `decideWritingDirection` / 組方向判定は維持する

- [ ] **Step 5: text.ts から PageContent を削除する**

`PageContent` インターフェースを削除する。`Sentence`、`TextPage`、`TextState`、`upsertTextPage`、文分割関数は維持する。

- [ ] **Step 6: config.ts から旧設定を削除する**

`M0Config` から `docaiProject`、`docaiLocation`、`docaiProcessorId`、`googleCredentials`、`textLayerMinChars`、`ollamaModel`、`ollamaTimeoutMs` を削除する。`loadConfig` の対応する行も削除する。

- [ ] **Step 7: cli.ts から残骸を削除する**

- `cmdAnalyze` の出力行を次に変更する。

```ts
  console.log(`pages=${info.pageCount} spreads=${info.pages.filter((page) => page.isSpread).length} toc=${info.toc.length} direction=${info.writingDirection} title=${info.title}`);
```

- `PageContent` / `fromOcr` への参照が残っていないことを確認する

- [ ] **Step 8: doctor.ts を更新する**

`runDoctor` から `credentials` と `documentai` のチェックを削除し、`gpt-sovits` チェックの前に次を追加する。

```ts
  try {
    const response = await fetchImpl(`${config.ollamaEndpoint.replace(/\/+$/, "")}/api/tags`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = (await response.json()) as { models?: Array<{ name?: string }> };
    const names = (payload.models ?? [])
      .map((model) => model.name)
      .filter((name): name is string => typeof name === "string");
    checks.push({ name: "ollama", ok: true, detail: `${names.length} model(s)` });
    const hasModel = names.some((name) => name === config.ocrModel || name.startsWith(`${config.ocrModel}:`));
    checks.push({ name: "ocr-model", ok: hasModel, detail: hasModel ? config.ocrModel : `${config.ocrModel} not found` });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    checks.push({ name: "ollama", ok: false, detail });
    checks.push({ name: "ocr-model", ok: false, detail: config.ocrModel });
  }
```

- [ ] **Step 9: .env.example を書き換える**

`spikes/m0/.env.example` を次の内容にする。

```text
# spikes/m0 で `Copy-Item .env.example .env` して使用します。
# パスは spikes/m0 からの相対パスです。実データはリポジトリ直下の data/ に置きます。
M0_DATA_DIR=../../data/m0
M0_GDRIVE_REMOTE=gdrive:
M0_GDRIVE_ROOT=Books
# ページ画像の OCR はローカルの Ollama（glm-ocr）で行います。
M0_OLLAMA_ENDPOINT=http://127.0.0.1:11434
M0_OCR_MODEL=glm-ocr
M0_OCR_NUM_CTX=16384
M0_OCR_TIMEOUT_MS=300000
# auto | vertical | horizontal。見開きの分割順を決める組方向です。
M0_WRITING_DIRECTION=auto
M0_GPT_SOVITS_ENDPOINT=http://127.0.0.1:9880
M0_GPT_SOVITS_MODEL_VERSION=v2
M0_GPT_SOVITS_REFERENCE_WAV=../../data/voices/ref_ja.wav
M0_GPT_SOVITS_REFERENCE_TEXT=こんにちは。私の声でアシスタントです。今日も元気に頑張りましょう。
M0_GPT_SOVITS_PROMPT_LANG=ja
M0_GPT_SOVITS_SPEED=1.0
M0_OCR_DPI=300
M0_OCR_JPEG_QUALITY=90
M0_AUDIO_BITRATE=96k
M0_AUDIO_SAMPLE_RATE=24000
```

- [ ] **Step 10: README を更新する**

`spikes/m0/README.md` から、削除した機能の記述を更新する。次のコマンドで該当箇所を確認する。

Run: `cd spikes/m0 && grep -n "api/settings\|api/models\|ハンバーガー\|llm\.ts\|Document AI\|DOCAI\|needsOcr\|ollamaModel" README.md`

編集方針:
- `/api/settings`・`/api/models`・設定メニューの記述を削除する
- `src/llm.ts` の説明を削除し、`src/ocr.ts` の `GlmOcrEngine`（Ollama）と `src/text.ts` の文分割を説明する
- GCP / Document AI のセットアップ手順を削除し、Ollama の `glm-ocr` 導入（`ollama pull glm-ocr`）に置き換える
- 環境変数の一覧を `.env.example` に合わせる（`M0_OCR_MODEL` / `M0_OCR_NUM_CTX` / `M0_OCR_TIMEOUT_MS` / `M0_WRITING_DIRECTION` を追加、`M0_DOCAI_*` / `M0_OLLAMA_MODEL` / `M0_OLLAMA_TIMEOUT_MS` / `M0_TEXT_LAYER_MIN_CHARS` を削除）
- コマンド例は現行のまま（`fetch → analyze → ocr → text → tts / serve`）

- [ ] **Step 11: Document AI 依存を削除する**

Run: `cd spikes/m0 && npm uninstall @google-cloud/documentai`

Expected: `package.json` と `package-lock.json` から依存が消える。

- [ ] **Step 12: 全テストとビルドを確認する**

Run: `cd spikes/m0 && npm test`

Expected: PASS（既存の tts/drive/db/text 等を含む全テスト）

Run: `cd spikes/m0 && npm run build`

Expected: PASS（`tsc --noEmit` がエラーなし）

- [ ] **Step 13: 実本 9 ページ目で確認する**

前提: Ollama が起動し `glm-ocr` が導入済み。`.env` が `spikes/m0/.env` に存在する。

Run: `cd spikes/m0 && npm run dev -- doctor`

Expected: `[OK] ollama` と `[OK] ocr-model` を含む

Run: `cd spikes/m0 && npm run dev -- analyze --slug ai-agent-book --lang ja`

Expected: `direction=vertical`（この本は縦書き）を含む出力。`data/m0/ai-agent-book/pages.json` に `writingDirection: "vertical"` が入る

Run: `cd spikes/m0 && npm run dev -- ocr --slug ai-agent-book --pages 9`

Expected: `ocr p9 part=0 chars=...` と `ocr p9 part=1 chars=...`。`data/m0/ai-agent-book/ocr/p0009_0.json.gz` と `p0009_1.json.gz` が作られる

Run: `cd spikes/m0 && npm run dev -- text --slug ai-agent-book --page 9`

Expected: `page=9 chars=<> sentences=<>`。`data/m0/ai-agent-book/text.json` の page 9 に、見出し「新人不要、AIエージェントが研修なしで即戦力になる」を含むテキストが入る。目視で `data/m0/ai-agent-book/tmp/model-compare/glm-ocr.textrec.md` と同等の内容であること（軽微な OCR 誤字は許容）

Run: `cd spikes/m0 && npm run dev -- serve --slug ai-agent-book --port 8000`

Expected: `listening on http://127.0.0.1:8000 ...`。ブラウザで 9 ページ目を開くと音声が生成・再生される。プレイヤーにハンバーガーメニューが存在しないこと

GPT-SoVITS が起動していない場合は serve の再生確認をスキップし、未検証として報告する（audio/timings の生成は GPT-SoVITS に依存する）。

- [ ] **Step 14: コミット**

```bash
git add spikes/m0/src spikes/m0/tests spikes/m0/package.json spikes/m0/package-lock.json spikes/m0/.env.example spikes/m0/README.md
git commit -m "refactor(m0-ts): drop Document AI and text-layer OCR fallback"
```

---

## セルフレビュー結果

- 仕様カバレッジ: D1（Task 2/3/5）、D2（Task 3/5）、D3（Task 3）、D4（Task 1/3）、D5（Task 4）、D6（Task 3）、D7（Task 2）、データ形式（Task 1/3/5）、エラー処理（Task 2/3）、テスト（各 Task）、移行（Task 5）
- プレースホルダなし
- 型名・シグネチャはタスク間で統一（`ensurePageOcr` / `buildTextPageFromOcr` / `textPageFor` / `writingDirection`）
