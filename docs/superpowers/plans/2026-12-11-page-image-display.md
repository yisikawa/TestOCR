# 読み上げ中のページ半分表示 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 再生中の文が属するページ半分の画像をプレイヤーに大きく表示し、音声の進行に合わせて右→左（横書きは左→右）に切り替える。

**Architecture:** `prepare` 応答に画像 URL と各文の `part` を追加する。part 対応は OCR キャッシュの各 part を独立に文分割した件数から算出し、`text.json` / `timings` は変更しない。画像は `prepare` 時に無ければ描画し、サーバーの新ルートで配信する。プレイヤーは現在文の `part` が変わったときだけ画像を差し替える。

**Tech Stack:** Node.js 24 / TypeScript 5 / MuPDF.js / Fastify 5 / TypeBox / Vitest

**設計書:** `docs/superpowers/specs/2026-12-11-page-image-display-design.md`

## Global Constraints

- `part 0` は読み順の先頭（縦書き = 右、横書き = 左）。非見開きは part 0 の1枚のみ
- 文→part の対応は、全 part の OCR キャッシュが存在し `engine === "glm-ocr"` で、各 part の文数合計が `timings.sentences.length` と一致する場合のみ付与する。それ以外は `part` を付けない
- `prepare` 応答の `images` は常に配列（画像なしは空配列）。`sentences[].part` は任意
- 画像は `prepare` 時に存在しなければ描画し、存在すれば再利用する。ファイル名は見開き `tmp/p####_right.jpg` / `p####_left.jpg`、非見開き `tmp/p####.jpg`
- 画像ルート: `GET /api/pages/:page/image/:part`。`page` は 1..totalPages、`part` は 0 または 1。不正・存在しない場合は 404。成功時 `Content-Type: image/jpeg`、`Cache-Control: private, max-age=3600`
- プレイヤーは画像を大きく（`max-height: 55vh`）表示し、現在文は下部に小さく表示する。画像 URL は全件先読みし、読み込み失敗時は画像を隠して音声・テキストを継続する
- `text.json` / `timings` の形式は変更しない
- コードのコミットはタスクごとにユーザー確認のうえ行う。コミットメッセージ末尾に `Co-Authored-By: Claude Code <noreply@anthropic.com>`

---

## Task 1: ページ画像の描画と part 文数の算出

**Files:**
- Modify: `spikes/m0/src/cli.ts`
- Test: `spikes/m0/tests/cli.test.ts`

**Interfaces:**
- Consumes: 既存の `renderPageJpeg` / `renderSpreadHalves` / `loadOcrResult` / `buildSentences` / `pageLanguage`
- Produces:
  - `export async function ensurePageImages(config: M0Config, dir: string, info: PdfInfo, pageNo: number): Promise<string[]>` — part 順のファイルパス
  - `export function sentenceCountsByPart(dir: string, info: PdfInfo, pageNo: number, fallbackLanguage: string): number[] | null`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/cli.test.ts` の import を変更する。

```ts
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
```

```ts
import { buildTextPageFromOcr, ensurePageImages, ensurePageOcr, ocrPages, parsePages, sentenceCountsByPart } from "../src/cli.js";
```
（`assignSentenceParts` は Task 2 で追加するため、この時点では import から除いてよい）

`makeImagePdf` をサイズ指定できるように変更する。

```ts
async function makeImagePdf(path: string, pageCount = 1, size: [number, number] = [595, 842]): Promise<void> {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z0GQAAAAASUVORK5CYII=", "base64");
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(png);
  for (let index = 0; index < pageCount; index += 1) {
    const page = pdf.addPage(size);
    page.drawImage(image, { x: 0, y: 0, width: size[0], height: size[1] });
  }
  writeFileSync(path, await pdf.save());
}
```

ファイル末尾に次のテストを追加する。

```ts
describe("ensurePageImages", () => {
  it("renders one image for a single page and reuses it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-img-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const info = await analyzePdf(path, config);
    const first = await ensurePageImages(config, dir, info, 1);
    expect(first).toHaveLength(1);
    expect(existsSync(first[0]!)).toBe(true);
    const before = statSync(first[0]!).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await ensurePageImages(config, dir, info, 1);
    expect(second).toEqual(first);
    expect(statSync(first[0]!).mtimeMs).toBe(before);
  });

  it("renders right-to-left halves for a vertical spread", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-img-spread-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path, 1, [842, 595]);
    const config = loadConfig({ M0_OCR_DPI: "72", M0_WRITING_DIRECTION: "vertical" });
    const info = await analyzePdf(path, config);
    expect(info.pages[0]?.isSpread).toBe(true);
    const images = await ensurePageImages(config, dir, info, 1);
    expect(images).toHaveLength(2);
    expect(images[0]).toContain("_right.jpg");
    expect(images[1]).toContain("_left.jpg");
    expect(images.every((image) => existsSync(image))).toBe(true);
  });

  it("renders left-to-right halves for a horizontal spread", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-img-horizontal-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path, 1, [842, 595]);
    const config = loadConfig({ M0_OCR_DPI: "72", M0_WRITING_DIRECTION: "horizontal" });
    const info = await analyzePdf(path, config);
    const images = await ensurePageImages(config, dir, info, 1);
    expect(images[0]).toContain("_left.jpg");
    expect(images[1]).toContain("_right.jpg");
  });
});

describe("sentenceCountsByPart", () => {
  it("counts sentences per part for a spread", () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-counts-"));
    saveOcrResult({ text: "右一文。右二文。", engine: "glm-ocr", imageWidth: 1, imageHeight: 1 }, join(dir, "ocr", "p0001_0.json.gz"));
    saveOcrResult({ text: "左一文。", engine: "glm-ocr", imageWidth: 1, imageHeight: 1 }, join(dir, "ocr", "p0001_1.json.gz"));
    const info: PdfInfo = {
      path: join(dir, "source.pdf"),
      title: "t",
      pageCount: 1,
      writingDirection: "vertical",
      toc: [],
      pages: [{ pageNo: 1, width: 100, height: 100, isSpread: true }],
    };
    expect(sentenceCountsByPart(dir, info, 1, "ja")).toEqual([2, 1]);
    expect(buildTextPageFromOcr(dir, info, 1, "ja").sentences).toHaveLength(3);
  });

  it("returns null for a non-glm-ocr cache or a missing part", () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-counts-null-"));
    saveOcrResult({ text: "旧エンジン。", engine: "documentai", imageWidth: 1, imageHeight: 1 }, join(dir, "ocr", "p0001_0.json.gz"));
    saveOcrResult({ text: "左。", engine: "glm-ocr", imageWidth: 1, imageHeight: 1 }, join(dir, "ocr", "p0001_1.json.gz"));
    const info: PdfInfo = {
      path: join(dir, "source.pdf"),
      title: "t",
      pageCount: 1,
      writingDirection: "vertical",
      toc: [],
      pages: [{ pageNo: 1, width: 100, height: 100, isSpread: true }],
    };
    expect(sentenceCountsByPart(dir, info, 1, "ja")).toBeNull();

    const emptyDir = mkdtempSync(join(tmpdir(), "m0-cli-counts-missing-"));
    expect(sentenceCountsByPart(emptyDir, info, 1, "ja")).toBeNull();
  });
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts`

Expected: FAIL（`ensurePageImages` / `sentenceCountsByPart` が存在しない）

- [ ] **Step 3: 実装する**

`spikes/m0/src/cli.ts` の `buildTextPageFromOcr` の後に追加する。

```ts
export async function ensurePageImages(
  config: M0Config,
  dir: string,
  info: PdfInfo,
  pageNo: number,
): Promise<string[]> {
  const page = info.pages.find((item) => item.pageNo === pageNo);
  if (!page) throw new Error(`page not found in pages.json: ${pageNo}`);
  const tmp = join(dir, "tmp");
  if (!page.isSpread) {
    const out = join(tmp, `p${pad(pageNo)}.jpg`);
    if (!existsSync(out)) {
      await renderPageJpeg(join(dir, "source.pdf"), pageNo, out, config.ocrDpi, config.ocrJpegQuality);
    }
    return [out];
  }
  const first = info.writingDirection === "horizontal" ? "left" : "right";
  const second = first === "left" ? "right" : "left";
  const paths = [
    join(tmp, `p${pad(pageNo)}_${first}.jpg`),
    join(tmp, `p${pad(pageNo)}_${second}.jpg`),
  ];
  if (!paths.every((path) => existsSync(path))) {
    await renderSpreadHalves(
      join(dir, "source.pdf"),
      pageNo,
      tmp,
      config.ocrDpi,
      info.writingDirection === "horizontal" ? "left-to-right" : "right-to-left",
      config.ocrJpegQuality,
    );
  }
  return paths;
}

export function sentenceCountsByPart(
  dir: string,
  info: PdfInfo,
  pageNo: number,
  fallbackLanguage: string,
): number[] | null {
  const page = info.pages.find((item) => item.pageNo === pageNo);
  if (!page) return null;
  const partCount = page.isSpread ? 2 : 1;
  const counts: number[] = [];
  for (let part = 0; part < partCount; part += 1) {
    const path = join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`);
    if (!existsSync(path)) return null;
    let result;
    try {
      result = loadOcrResult(path);
    } catch {
      return null;
    }
    if (result.engine !== "glm-ocr") return null;
    const text = result.text.trim();
    counts.push(text ? buildSentences(text, pageLanguage(text, fallbackLanguage)).length : 0);
  }
  return counts;
}
```

- [ ] **Step 4: テストが通ることを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts`

Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add spikes/m0/src/cli.ts spikes/m0/tests/cli.test.ts
git commit -m "feat(m0-ts): render page images for the player"
```

---

## Task 2: prepare 応答と画像配信ルート

**Files:**
- Modify: `spikes/m0/src/server.ts`
- Modify: `spikes/m0/src/cli.ts`
- Test: `spikes/m0/tests/server.test.ts`
- Test: `spikes/m0/tests/cli.test.ts`

**Interfaces:**
- Consumes: Task 1 の `ensurePageImages` / `sentenceCountsByPart`
- Produces:
  - `export interface PlayerImage { part: number; url: string }`
  - `PlayerSentence.part?: number`、`PlayerPage.images: PlayerImage[]`
  - `BuildServerOptions.resolvePageImage: (pageNo: number, part: number) => string | null`
  - `export function assignSentenceParts(sentences: Array<{ text: string; startMs: number; endMs: number }>, counts: number[] | null): Array<{ text: string; startMs: number; endMs: number; part?: number }>`（`cli.ts`）
  - ルート `GET /api/pages/:page/image/:part`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/cli.test.ts` の import に `assignSentenceParts` を追加し、末尾にテストを追加する。

```ts
describe("assignSentenceParts", () => {
  const sentences = [
    { text: "一。", startMs: 0, endMs: 10 },
    { text: "二。", startMs: 10, endMs: 20 },
    { text: "三。", startMs: 20, endMs: 30 },
  ];

  it("assigns parts when counts match", () => {
    expect(assignSentenceParts(sentences, [2, 1]).map((sentence) => sentence.part)).toEqual([0, 0, 1]);
  });

  it("omits parts when counts do not match", () => {
    expect(assignSentenceParts(sentences, [1, 1]).every((sentence) => sentence.part === undefined)).toBe(true);
  });

  it("omits parts when counts are null", () => {
    expect(assignSentenceParts(sentences, null).every((sentence) => sentence.part === undefined)).toBe(true);
  });
});
```

`spikes/m0/tests/server.test.ts` を次の内容に置き換える。

```ts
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
    const prepared: number[] = [];
    const app = buildServer({
      audioDir,
      title: "吾輩は猫である",
      totalPages: 10,
      resolvePageImage: (pageNo, part) => (pageNo === 1 && part === 0 ? join(imageDir, "p1_0.jpg") : null),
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
    expect(Buffer.compare(image.rawPayload, imageBytes)).toBe(0);
    expect((await app.inject({ method: "GET", url: "/api/pages/1/image/1" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/pages/1/image/2" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/pages/11/image/0" })).statusCode).toBe(404);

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
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/server.test.ts tests/cli.test.ts`

Expected: FAIL（`resolvePageImage` が型に無い、画像ルートが404、`assignSentenceParts` が存在しない）

- [ ] **Step 3: server.ts を変更する**

型を変更する。

```ts
export interface PlayerSentence { text: string; startMs: number; endMs: number; part?: number }
export interface PlayerImage { part: number; url: string }
export interface PlayerPage {
  pageNo: number;
  audioUrl: string;
  durationMs: number;
  sentences: PlayerSentence[];
  images: PlayerImage[];
}
```

スキーマを変更する。

```ts
const SentenceSchema = Type.Object({
  text: Type.String(), startMs: Type.Number(), endMs: Type.Number(), part: Type.Optional(Type.Number()),
});
const ImageSchema = Type.Object({ part: Type.Number(), url: Type.String() });
const PageSchema = Type.Object({
  pageNo: Type.Number(), audioUrl: Type.String(), durationMs: Type.Number(),
  sentences: Type.Array(SentenceSchema), images: Type.Array(ImageSchema),
});
```

`BuildServerOptions` に追加する。

```ts
  resolvePageImage: (pageNo: number, part: number) => string | null;
```

`app.post("/api/pages/:page/prepare", ...)` の後に画像ルートを追加する。

```ts
    app.get("/api/pages/:page/image/:part", async (request, reply) => {
      const { page, part } = request.params as { page: string; part: string };
      if (!/^\d+$/.test(page) || !/^[01]$/.test(part)) return reply.code(404).send({ error: "image not found" });
      const pageNo = Number(page);
      if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > options.totalPages) {
        return reply.code(404).send({ error: "image not found" });
      }
      const path = options.resolvePageImage(pageNo, Number(part));
      if (!path) return reply.code(404).send({ error: "image not found" });
      try {
        statSync(path);
      } catch {
        return reply.code(404).send({ error: "image not found" });
      }
      return reply
        .headers({ "Cache-Control": "private, max-age=3600", "Content-Type": "image/jpeg" })
        .send(createReadStream(path));
    });
```

- [ ] **Step 4: cli.ts を変更する**

`buildTextPageFromOcr` の後に `assignSentenceParts` と `resolvePageImage` を追加する。

```ts
export function assignSentenceParts(
  sentences: Array<{ text: string; startMs: number; endMs: number }>,
  counts: number[] | null,
): Array<{ text: string; startMs: number; endMs: number; part?: number }> {
  const total = counts?.reduce((sum, count) => sum + count, 0) ?? -1;
  if (!counts || total !== sentences.length) return sentences.map((sentence) => ({ ...sentence }));
  const parts: number[] = [];
  for (const [part, count] of counts.entries()) {
    for (let index = 0; index < count; index += 1) parts.push(part);
  }
  return sentences.map((sentence, index) => ({ ...sentence, part: parts[index] }));
}

function resolvePageImage(dir: string, info: PdfInfo, pageNo: number, part: number): string | null {
  const page = info.pages.find((item) => item.pageNo === pageNo);
  if (!page) return null;
  if (page.isSpread) {
    if (part !== 0 && part !== 1) return null;
    const first = info.writingDirection === "horizontal" ? "left" : "right";
    const second = first === "left" ? "right" : "left";
    return join(dir, "tmp", `p${pad(pageNo)}_${part === 0 ? first : second}.jpg`);
  }
  return part === 0 ? join(dir, "tmp", `p${pad(pageNo)}.jpg`) : null;
}
```

`cmdServe` の `prepare` を変更する。冒頭で画像を用意し、各 return に `images` と `sentences` の part を付与する。

```ts
  async function prepare(pageNo: number): Promise<PlayerPage> {
    if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > info.pageCount) throw new Error(`page out of range: ${pageNo}`);
    const imagePaths = await ensurePageImages(config, dir, info, pageNo);
    const images = imagePaths.map((_path, part) => ({ part, url: `/api/pages/${pageNo}/image/${part}` }));
    const audioPath = join(dir, "audio", `chapter_${pageNo}.mp3`);
    const timingsPath = join(dir, "timings", `chapter_${pageNo}.json`);
    let page = state.pages.find((item) => item.pageNo === pageNo);
    if (page && existsSync(audioPath) && existsSync(timingsPath)) {
      const timings = await readJson<PageTimings>(timingsPath);
      const counts = sentenceCountsByPart(dir, info, pageNo, lang);
      return {
        pageNo, audioUrl: `/audio/${pageNo}.mp3`, durationMs: timings.durationMs,
        sentences: assignSentenceParts(timings.sentences, counts), images,
      };
    }
    if (!page) {
      page = await textPageFor(config, dir, info, pageNo, lang);
      state = upsertTextPage(state, page);
      await saveTextState(dir, state);
    }
    const counts = sentenceCountsByPart(dir, info, pageNo, lang);
    if (!existsSync(audioPath) || !existsSync(timingsPath)) {
      profile ??= buildVoiceProfile(config);
      engine ??= new GptSovitsEngine(config);
      await synthesizeChapter({
        chapterIdx: pageNo, sentences: page.sentences, config, profile, engine,
        cacheDir: join(dir, "tts_cache"), audioDir: join(dir, "audio"), timingsDir: join(dir, "timings"),
      });
    }
    const timings = await readJson<PageTimings>(timingsPath);
    return {
      pageNo, audioUrl: `/audio/${pageNo}.mp3`, durationMs: timings.durationMs,
      sentences: assignSentenceParts(timings.sentences, counts), images,
    };
  }
```

`buildServer` 呼び出しに resolver を追加する。

```ts
  const app = buildServer({
    audioDir: join(dir, "audio"),
    title: state.title,
    totalPages: state.totalPages,
    resolvePageImage: (pageNo, part) => resolvePageImage(dir, info, pageNo, part),
    preparePage,
  });
```

- [ ] **Step 5: テストとビルドが通ることを確認する**

Run: `cd spikes/m0 && npx vitest run tests/server.test.ts tests/cli.test.ts`

Expected: PASS

Run: `cd spikes/m0 && npm run build`

Expected: PASS

- [ ] **Step 6: コミット**

```bash
git add spikes/m0/src/server.ts spikes/m0/src/cli.ts spikes/m0/tests/server.test.ts spikes/m0/tests/cli.test.ts
git commit -m "feat(m0-ts): expose page images and sentence parts in prepare"
```

---

## Task 3: プレイヤー表示と README

**Files:**
- Modify: `spikes/m0/src/player/index.html`
- Modify: `spikes/m0/README.md`

**Interfaces:**
- Consumes: Task 2 の `images` / `sentences[].part` / 画像ルート

- [ ] **Step 1: プレイヤーのHTMLとCSSを変更する**

`<p id="progress"></p>` の後に画像要素を追加する。

```html
  <img id="pageImage" alt="ページ" hidden>
```

CSS の `#sentence` 行を次に置き換える。

```css
    #pageImage { display: block; width: 100%; max-height: 55vh; object-fit: contain; margin: .5rem 0; border-radius: .5rem; background: #0b1220; }
    #pageImage[hidden] { display: none !important; }
    #sentence { min-height: 2.4em; margin: .5rem 0; padding: .6rem; border-radius: .5rem; background: #1f2937; line-height: 1.5; font-size: .95rem; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
```

- [ ] **Step 2: プレイヤーのスクリプトを変更する**

要素参照に `pageImage` を追加する。

```js
    const audio = document.getElementById("audio"), title = document.getElementById("title"), progress = document.getElementById("progress"),
      sentence = document.getElementById("sentence"), pageInput = document.getElementById("pageInput"),
      pageImage = document.getElementById("pageImage"),
      prevButton = document.getElementById("prev"), nextButton = document.getElementById("next");
```

状態変数を追加する。

```js
    let book = null, totalPages = 0, current = 1, loadedPage = 1, currentSentences = [], lastSavedSecond = -1, prepareToken = 0, preparing = false;
    let currentImages = [], shownPart = -1;
```

`displayText` の前に画像切替関数を追加する。

```js
    function setPageImage(part) {
      const image = currentImages.find((candidate) => candidate.part === part) ?? currentImages[0];
      if (!image) {
        pageImage.hidden = true;
        pageImage.removeAttribute("src");
        shownPart = -1;
        return;
      }
      if (shownPart !== image.part) {
        shownPart = image.part;
        pageImage.src = image.url;
      }
      pageImage.hidden = false;
    }
```

`prepare` 成功時（`currentSentences = ...` の後）に画像を設定する。

```js
        currentSentences = prepared.sentences || [];
        currentImages = Array.isArray(prepared.images) ? prepared.images : [];
        shownPart = -1;
        for (const image of currentImages) { const preload = new Image(); preload.src = image.url; }
        if (currentImages.length > 0) {
          setPageImage(currentSentences[0]?.part ?? currentImages[0].part);
        } else {
          pageImage.hidden = true;
          pageImage.removeAttribute("src");
        }
```

`timeupdate` の文表示を次に変更する。

```js
      const item = currentSentences.find((candidate) => ms >= candidate.startMs && ms < candidate.endMs);
      if (item) {
        sentence.textContent = displayText(item.text);
        if (typeof item.part === "number" && item.part !== shownPart) setPageImage(item.part);
      }
```

`pageImage` のエラーハンドラを追加する（他のイベント登録の近く）。

```js
    pageImage.onerror = () => { pageImage.hidden = true; };
```

- [ ] **Step 3: README を更新する**

`spikes/m0/README.md` の「音声とプレイヤー」節を更新する。

- `POST /api/pages/<pageNo>/prepare` の説明に次を追加する。
  - `images` — ページ半分の画像 URL（`part` 0/1。非見開きは1件）
  - `sentences[].part` — その文を読み上げている半分（算出できない場合は省略）
- API 一覧に次を追加する。
  ```text
  GET /api/pages/<pageNo>/image/<part> — ページ半分の JPEG（part は 0 または 1）
  ```
- プレイヤーの説明に「ページ画像を大きく表示し、読み上げ中の半分に切り替わる」を追記する。

- [ ] **Step 4: テストとビルドを確認する**

Run: `cd spikes/m0 && npm test`

Expected: PASS

Run: `cd spikes/m0 && npm run build`

Expected: PASS

- [ ] **Step 5: 実機で prepare 応答と画像を確認する**

別ポートでサーバーを起動し、既存の8001を邪魔しない。

```powershell
cd spikes/m0
Start-Process -FilePath "npx.cmd" -ArgumentList "tsx","src/cli.ts","serve","--slug","ai-agent-book","--port","8002" -WindowStyle Hidden
curl.exe -s -f --retry 30 --retry-delay 1 --retry-connrefused http://127.0.0.1:8002/health
curl.exe -s -X POST -H "Content-Type: application/json" -d "{}" http://127.0.0.1:8002/api/pages/9/prepare > tmp/prepare-9.json
node -e "const p=require('./tmp/prepare-9.json'); console.log(JSON.stringify(p.images)); console.log(p.sentences.map(s=>s.part).join(','))"
curl.exe -s -o NUL -w "%{http_code}`n" http://127.0.0.1:8002/api/pages/9/image/0
curl.exe -s -o NUL -w "%{http_code}`n" http://127.0.0.1:8002/api/pages/9/image/1
curl.exe -s -o NUL -w "%{http_code}`n" http://127.0.0.1:8002/api/pages/9/image/2
```
Expected: `images` が2件（part 0/1）、`part` 列が `0...0,1...1`、画像0/1が200、画像2が404。

確認後、一時サーバーを停止する。

```powershell
Get-NetTCPConnection -LocalPort 8002 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
```

- [ ] **Step 6: コミット**

```bash
git add spikes/m0/src/player/index.html spikes/m0/README.md
git commit -m "feat(m0-ts): show the active page half while playing"
```

---

## 実機確認メモ（実装後・コントローラ向け）

- 常駐中の 8001 サーバーは旧コードのまま。反映には 8001 のプロセスを再起動する（`start.bat` またはウィンドウの再起動）
- 9ページ目は glm-ocr キャッシュ（part 0/1）と新しい text.json があるため、part 切替が確認できる
- 古いページは glm-ocr キャッシュが無い場合、`part` なしで先頭画像のみ表示される
- 旧バージョンで作成された `tmp/p*.jpg` は `renderSpreadHalves` 修正前の画像（右半分の二重描画）の可能性がある。必要なら `data/m0/<slug>/tmp/p*.jpg` を削除して prepare 時に再描画させる（ページ9は修正後に再生成済み）

## セルフレビュー結果

- 仕様カバレッジ: P1（Task 2/3）、P2（Task 3）、P3（Task 1/2）、P4（Task 1/2）、P5（Task 1/2/3）、画像ルート（Task 2）、エラー処理（Task 3）、テスト（各 Task）、移行（Task 3）
- プレースホルダなし
- 型名・シグネチャはタスク間で統一（`ensurePageImages` / `sentenceCountsByPart` / `assignSentenceParts` / `resolvePageImage` / `images` / `part`）
