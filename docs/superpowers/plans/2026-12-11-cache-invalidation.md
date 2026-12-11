# キャッシュ自動無効化 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 派生キャッシュ（OCR・ページ画像・`text.json`・音声/timings・`tts_cache`・ブラウザ）にフィンガープリントを記録し、入力や内容の変化を検出したら自動で削除・再生成する。

**Architecture:** `fingerprint.ts` に段階ごとの純粋関数を置く。成果物には fp を併記（OCR/`text.json`/timings は JSON 内、画像はサイドカー）。`prepare` は早期returnを廃止し、画像→OCR→テキスト→音声の順で毎回検証する。起動時に解析 fp を検証して必要なら再解析し、パターン限定の GC を行う。URL には `?v=<fp先頭8桁>` を付ける。

**Tech Stack:** Node.js 24 / TypeScript 5 / Fastify 5 / MuPDF.js / GPT-SoVITS / Vitest

**設計書:** `docs/superpowers/specs/2026-12-11-cache-invalidation-design.md`

## Global Constraints

- fp は `sha256(JSON.stringify(入力))` の hex。URL 用は先頭8桁
- バージョン定数: `ANALYZE_VERSION=1`, `RENDER_VERSION=1`, `OCR_PROMPT_VERSION=1`, `TEXT_VERSION=1`, `TTS_VERSION=1`
- `textFp` は **OCR テキストの内容**をハッシュする（入力だけではない）。同一入力の再OCRでも出力変化を検知する
- `prepare` は早期returnを置かず、毎回 画像 → OCR → テキスト → 音声 の順で検証する
- fp 不一致・欠落・破損は「削除して再生成」。削除失敗は警告に留め処理を継続する
- ファイル名は固定: 見開き `tmp/p####_right.jpg` / `p####_left.jpg`（読み順は `writingDirection`）、非見開き `tmp/p####.jpg`、OCR `ocr/p####_{part}.json.gz`
- 画像サイドカー: `tmp/p####.meta.json` = `{ "fingerprint": "<renderFp>", "files": [{ "name": "...", "width": 0, "height": 0 }] }`
- `text.json` / `timings` への追加は任意フィールドのみ（後方互換）
- 画像・音声 URL には `?v=<fp先頭8桁>` を付ける（Fastify はクエリを無視）
- GC はページ成果物のパターンに限定し、`tmp/model-compare/`・`audio/chapter_0.*`・`_silence_*.wav`・`*_concat.txt`・`tts_cache/*.asm.wav` のうち現行キーに一致するものを保護する
- Ollama ダイジェストは `GET /api/tags` から取得。取得失敗時は `"unavailable"` として警告し、キャッシュ済みページの再生を継続する
- TDD で実装する。各タスクの最後に `npm test` と `npx tsc --noEmit` を通す
- コードのコミットはタスクごとにユーザー確認のうえ行う。コミットメッセージ末尾に `Co-Authored-By: Claude Code <noreply@anthropic.com>`

---

## File Structure

**新規:**
- `spikes/m0/src/fingerprint.ts` — 段階別 fp とバージョン定数
- `spikes/m0/tests/fingerprint.test.ts` — fp の決定性・感度

**変更:**
- `spikes/m0/src/config.ts` — `audioChannels` / `ttsTextSplitMethod`
- `spikes/m0/src/pdf.ts` — `PdfInfo` の解析 fp フィールド
- `spikes/m0/src/ocr.ts` — `OcrResult.fingerprint`、モデルダイジェスト取得
- `spikes/m0/src/text.ts` — `TextPage.fingerprint`
- `spikes/m0/src/tts.ts` — `PageTimings` export、`fingerprint` オプション、設定の反映
- `spikes/m0/src/cli.ts` — `ensurePagesInfo` / `ensurePageImages` / `ensurePageOcr` / `ensureTextPage` / `prepare` / `gcCaches`
- `spikes/m0/tests/cli.test.ts`, `tests/config.test.ts`, `tests/ocr.test.ts`, `tests/tts.test.ts`
- `spikes/m0/README.md`

---

## Task 1: フィンガープリント基盤と TTS 設定

**Files:**
- Create: `spikes/m0/src/fingerprint.ts`
- Create: `spikes/m0/tests/fingerprint.test.ts`
- Modify: `spikes/m0/src/config.ts`
- Modify: `spikes/m0/tests/config.test.ts`

**Interfaces:**
- Produces:
  - `export function analyzeFingerprint(input: AnalyzeFingerprintInput): string`
  - `export function renderFingerprint(input: RenderFingerprintInput): string`
  - `export function ocrFingerprint(renderFp: string, config: M0Config, modelDigest: string): string`
  - `export function textFingerprint(partTexts: string[], language: string): string`
  - `export function audioFingerprint(textFp: string, profileHash: string, config: M0Config): string`
  - `export function shortFingerprint(fp: string): string`
  - `export function sha256File(path: string): string`
  - `M0Config.audioChannels: number`, `M0Config.ttsTextSplitMethod: string`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/config.test.ts` の末尾（最後の `});` の前）に追加:

```ts
  it("defaults audio channels and TTS split method", () => {
    const config = loadConfig({});
    expect(config.audioChannels).toBe(1);
    expect(config.ttsTextSplitMethod).toBe("cut5");
  });

  it("reads audio channel and TTS split method overrides", () => {
    const config = loadConfig({ M0_AUDIO_CHANNELS: "2", M0_TTS_TEXT_SPLIT_METHOD: "cut3" });
    expect(config.audioChannels).toBe(2);
    expect(config.ttsTextSplitMethod).toBe("cut3");
  });

  it("rejects invalid audio channels", () => {
    expect(() => loadConfig({ M0_AUDIO_CHANNELS: "3" })).toThrow();
  });
```

`spikes/m0/tests/fingerprint.test.ts` を新規作成:

```ts
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import {
  analyzeFingerprint, audioFingerprint, ocrFingerprint, renderFingerprint, shortFingerprint, textFingerprint,
} from "../src/fingerprint.js";

const config = loadConfig({ M0_AUDIO_CHANNELS: "1", M0_TTS_TEXT_SPLIT_METHOD: "cut5" });

describe("fingerprint", () => {
  it("is deterministic", () => {
    const input = { sourceSha256: "a".repeat(64), writingDirection: "auto" as const, spreadThreshold: 1.15, lang: "ja" };
    expect(analyzeFingerprint(input)).toBe(analyzeFingerprint(input));
    expect(analyzeFingerprint(input)).toHaveLength(64);
  });

  it("changes when analysis inputs change", () => {
    const base = { sourceSha256: "a".repeat(64), writingDirection: "auto" as const, spreadThreshold: 1.15, lang: "ja" };
    expect(analyzeFingerprint({ ...base, writingDirection: "horizontal" })).not.toBe(analyzeFingerprint(base));
    expect(analyzeFingerprint({ ...base, spreadThreshold: 1.2 })).not.toBe(analyzeFingerprint(base));
    expect(analyzeFingerprint({ ...base, lang: "en" })).not.toBe(analyzeFingerprint(base));
    expect(analyzeFingerprint({ ...base, sourceSha256: "b".repeat(64) })).not.toBe(analyzeFingerprint(base));
  });

  it("changes render fingerprints with direction, spread, dpi, and quality", () => {
    const base = { sourceSha256: "a".repeat(64), writingDirection: "vertical" as const, isSpread: true, ocrDpi: 300, ocrJpegQuality: 90 };
    expect(renderFingerprint(base)).toBe(renderFingerprint(base));
    expect(renderFingerprint({ ...base, writingDirection: "horizontal" })).not.toBe(renderFingerprint(base));
    expect(renderFingerprint({ ...base, isSpread: false })).not.toBe(renderFingerprint(base));
    expect(renderFingerprint({ ...base, ocrDpi: 200 })).not.toBe(renderFingerprint(base));
    expect(renderFingerprint({ ...base, ocrJpegQuality: 80 })).not.toBe(renderFingerprint(base));
  });

  it("changes OCR fingerprints with model and digest", () => {
    const base = ocrFingerprint("render", config, "digest-a");
    expect(ocrFingerprint("render", config, "digest-a")).toBe(base);
    expect(ocrFingerprint("render", config, "digest-b")).not.toBe(base);
    expect(ocrFingerprint("other", config, "digest-a")).not.toBe(base);
    expect(ocrFingerprint("render", loadConfig({ M0_OCR_MODEL: "glm-ocr:q8_0" }), "digest-a")).not.toBe(base);
  });

  it("hashes OCR text content, not just inputs", () => {
    expect(textFingerprint(["あ", "い"], "ja")).toBe(textFingerprint(["あ", "い"], "ja"));
    expect(textFingerprint(["あ", "い"], "ja")).not.toBe(textFingerprint(["あ", "う"], "ja"));
    expect(textFingerprint(["あ", "い"], "ja")).not.toBe(textFingerprint(["あ", "い"], "en"));
    expect(textFingerprint(["あい"], "ja")).not.toBe(textFingerprint(["あ", "い"], "ja"));
  });

  it("changes audio fingerprints with timing and encoding inputs", () => {
    const base = audioFingerprint("text", "profile", config);
    expect(audioFingerprint("text", "profile", config)).toBe(base);
    expect(audioFingerprint("text2", "profile", config)).not.toBe(base);
    expect(audioFingerprint("text", "profile2", config)).not.toBe(base);
    expect(audioFingerprint("text", "profile", loadConfig({ M0_SENTENCE_PAUSE_MS: "200" }))).not.toBe(base);
    expect(audioFingerprint("text", "profile", loadConfig({ M0_AUDIO_BITRATE: "128k" }))).not.toBe(base);
    expect(audioFingerprint("text", "profile", loadConfig({ M0_AUDIO_CHANNELS: "2" }))).not.toBe(base);
  });

  it("returns an eight-character short fingerprint", () => {
    expect(shortFingerprint("a".repeat(64))).toBe("a".repeat(8));
  });
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/fingerprint.test.ts tests/config.test.ts`
Expected: FAIL（`fingerprint.ts` が無い、`audioChannels` / `ttsTextSplitMethod` が無い）

- [ ] **Step 3: 実装する**

`spikes/m0/src/fingerprint.ts` を新規作成:

```ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { M0Config, WritingDirection, WritingDirectionSetting } from "./config.js";

export const ANALYZE_VERSION = 1;
export const RENDER_VERSION = 1;
export const OCR_PROMPT_VERSION = 1;
export const TEXT_VERSION = 1;
export const TTS_VERSION = 1;

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export interface AnalyzeFingerprintInput {
  sourceSha256: string;
  writingDirection: WritingDirectionSetting;
  spreadThreshold: number;
  lang: string;
}

export function analyzeFingerprint(input: AnalyzeFingerprintInput): string {
  return hash({ version: ANALYZE_VERSION, ...input });
}

export interface RenderFingerprintInput {
  sourceSha256: string;
  writingDirection: WritingDirection;
  isSpread: boolean;
  ocrDpi: number;
  ocrJpegQuality: number;
}

export function renderFingerprint(input: RenderFingerprintInput): string {
  return hash({ version: RENDER_VERSION, ...input });
}

export function ocrFingerprint(renderFp: string, config: M0Config, modelDigest: string): string {
  return hash({
    version: OCR_PROMPT_VERSION,
    renderFp,
    model: config.ocrModel,
    modelDigest,
    numCtx: config.ocrNumCtx,
  });
}

export function textFingerprint(partTexts: string[], language: string): string {
  return hash({
    version: TEXT_VERSION,
    parts: partTexts.map((text) => createHash("sha256").update(text).digest("hex")),
    language,
  });
}

export function audioFingerprint(textFp: string, profileHash: string, config: M0Config): string {
  return hash({
    version: TTS_VERSION,
    textFp,
    profileHash,
    sentencePauseMs: config.sentencePauseMs,
    paragraphPauseMs: config.paragraphPauseMs,
    audioBitrate: config.audioBitrate,
    audioSampleRate: config.audioSampleRate,
    audioChannels: config.audioChannels,
    ttsTextSplitMethod: config.ttsTextSplitMethod,
  });
}

export function shortFingerprint(fp: string): string {
  return fp.slice(0, 8);
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
```

`spikes/m0/src/config.ts` の `M0Config` に追加（`audioSampleRate` の後）:

```ts
  audioChannels: number;
  ttsTextSplitMethod: string;
```

`spikes/m0/src/config.ts` に `audioChannelsEnv` を追加（`writingDirectionEnv` の後）:

```ts
function audioChannelsEnv(value: string | undefined): number {
  const channels = numberEnv(value, 1);
  if (channels !== 1 && channels !== 2) throw new Error(`invalid audio channels: ${value}`);
  return channels;
}
```

`loadConfig` の `audioSampleRate` の後に追加:

```ts
    audioChannels: audioChannelsEnv(env.M0_AUDIO_CHANNELS),
    ttsTextSplitMethod: env.M0_TTS_TEXT_SPLIT_METHOD ?? "cut5",
```

- [ ] **Step 4: テストが通ることを確認する**

Run: `cd spikes/m0 && npx vitest run tests/fingerprint.test.ts tests/config.test.ts && npx tsc --noEmit`
Expected: PASS、`tsc` エラーなし

- [ ] **Step 5: コミット**

```bash
git add spikes/m0/src/fingerprint.ts spikes/m0/src/config.ts spikes/m0/tests/fingerprint.test.ts spikes/m0/tests/config.test.ts
git commit -m "feat(m0-ts): add cache fingerprints and TTS output settings"
```

---

## Task 2: 解析フィンガープリントと ensurePagesInfo

**Files:**
- Modify: `spikes/m0/src/pdf.ts`
- Modify: `spikes/m0/src/cli.ts`
- Test: `spikes/m0/tests/cli.test.ts`

**Interfaces:**
- Consumes: Task 1 の `analyzeFingerprint` / `ANALYZE_VERSION` / `sha256File`
- Produces:
  - `PdfInfo.sourceSha256?: string`, `analyzeVersion?: number`, `analysisFingerprint?: string`
  - `export async function ensurePagesInfo(config: M0Config, dir: string, lang: string): Promise<PdfInfo>`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/cli.test.ts` の import を更新:

```ts
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
```

```ts
import { buildTextPageFromOcr, ensurePageImages, ensurePageOcr, ensurePagesInfo, ocrPages, parsePages, sentenceCountsByPart } from "../src/cli.js";
```

末尾に追加:

```ts
describe("ensurePagesInfo", () => {
  it("saves analysis fingerprints and re-analyzes when settings change", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-pages-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const infoPath = join(dir, "pages.json");
    writeFileSync(infoPath, JSON.stringify(await analyzePdf(path, config)));

    const first = await ensurePagesInfo(config, dir, "ja");
    expect(first.sourceSha256).toHaveLength(64);
    expect(first.analyzeVersion).toBe(1);
    expect(first.analysisFingerprint).toHaveLength(64);
    const saved = JSON.parse(readFileSync(infoPath, "utf8")) as { analysisFingerprint?: string };
    expect(saved.analysisFingerprint).toBe(first.analysisFingerprint);

    const before = statSync(infoPath).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await ensurePagesInfo(config, dir, "ja");
    expect(second.analysisFingerprint).toBe(first.analysisFingerprint);
    expect(statSync(infoPath).mtimeMs).toBe(before);

    const changed = await ensurePagesInfo(loadConfig({ M0_OCR_DPI: "72", M0_WRITING_DIRECTION: "horizontal" }), dir, "ja");
    expect(changed.analysisFingerprint).not.toBe(first.analysisFingerprint);
    expect(changed.writingDirection).toBe("horizontal");
  });
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts`
Expected: FAIL（`ensurePagesInfo` が存在しない）

- [ ] **Step 3: 実装する**

`spikes/m0/src/pdf.ts` の `PdfInfo` に追加:

```ts
  sourceSha256?: string;
  analyzeVersion?: number;
  analysisFingerprint?: string;
```

`spikes/m0/src/cli.ts` の import に追加:

```ts
import { ANALYZE_VERSION, analyzeFingerprint, sha256File } from "./fingerprint.js";
```

`spikes/m0/src/cli.ts` の `buildTextPageFromOcr` の前に追加:

```ts
export async function ensurePagesInfo(config: M0Config, dir: string, lang: string): Promise<PdfInfo> {
  const pagesPath = join(dir, "pages.json");
  if (!existsSync(pagesPath)) throw new Error(`pages.json not found: ${pagesPath}`);
  const sourcePath = join(dir, "source.pdf");
  if (!existsSync(sourcePath)) throw new Error(`source.pdf not found: ${sourcePath}`);
  const info = await readJson<PdfInfo>(pagesPath);
  const sourceSha256 = sha256File(sourcePath);
  const expected = analyzeFingerprint({
    sourceSha256,
    writingDirection: config.writingDirection,
    spreadThreshold: config.spreadThreshold,
    lang,
  });
  if (info.analysisFingerprint === expected && info.sourceSha256 === sourceSha256) return info;
  const analyzed = await analyzePdf(sourcePath, config, lang);
  analyzed.sourceSha256 = sourceSha256;
  analyzed.analyzeVersion = ANALYZE_VERSION;
  analyzed.analysisFingerprint = expected;
  const drivePath = join(dir, "drive.json");
  if (existsSync(drivePath)) {
    const drive = await readJson<{ name: string }>(drivePath);
    analyzed.title = drive.name.replace(/\.pdf$/i, "");
  }
  await writeFile(pagesPath, JSON.stringify(analyzed, null, 2));
  console.log(`re-analyzed pages.json: direction=${analyzed.writingDirection} pages=${analyzed.pageCount}`);
  return analyzed;
}
```

`cmdAnalyze` の `writeFile` の前に追加:

```ts
  const sourceSha256 = sha256File(join(dir, "source.pdf"));
  info.sourceSha256 = sourceSha256;
  info.analyzeVersion = ANALYZE_VERSION;
  info.analysisFingerprint = analyzeFingerprint({
    sourceSha256,
    writingDirection: config.writingDirection,
    spreadThreshold: config.spreadThreshold,
    lang,
  });
```

`cmdServe` の先頭を変更:

```ts
  const info = await ensurePagesInfo(config, dir, lang);
```

`cmdOcr` を変更（`lang` を受け取る）:

```ts
async function cmdOcr(config: M0Config, slug: string, pagesText: string | undefined, force: boolean, lang: string): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await ensurePagesInfo(config, dir, lang);
  const selected = pagesText ? parsePages(pagesText) : info.pages.map((page) => page.pageNo);
  const { failed } = await ocrPages(config, dir, info, selected, force);
  if (failed > 0) process.exitCode = 1;
}
```

`cmdText` の先頭を変更:

```ts
  const info = await ensurePagesInfo(config, dir, lang);
```

`cmdTts` を変更（`lang` を受け取る）:

```ts
async function cmdTts(config: M0Config, slug: string, pageNo: number, lang: string): Promise<void> {
  if (!Number.isInteger(pageNo) || pageNo <= 0) throw new Error(`invalid page: ${pageNo}`);
  const dir = bookDir(config, slug);
  await ensurePagesInfo(config, dir, lang);
```

`main` の呼び出しを変更:

```ts
    case "ocr": await cmdOcr(config, slug, values.pages, values.force, values.lang); return;
    case "tts": await cmdTts(config, slug, Number(values.page), values.lang); return;
```

- [ ] **Step 4: テストとビルドが通ることを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts && npx tsc --noEmit`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add spikes/m0/src/pdf.ts spikes/m0/src/cli.ts spikes/m0/tests/cli.test.ts
git commit -m "feat(m0-ts): fingerprint page analysis and re-analyze on input changes"
```

---

## Task 3: 画像サイドカーと OCR 検証

**Files:**
- Modify: `spikes/m0/src/ocr.ts`
- Modify: `spikes/m0/src/cli.ts`
- Test: `spikes/m0/tests/cli.test.ts`, `spikes/m0/tests/ocr.test.ts`

**Interfaces:**
- Consumes: Task 1 の `renderFingerprint` / `ocrFingerprint` / `shortFingerprint`
- Produces:
  - `OcrResult.fingerprint?: string`
  - `export async function fetchOllamaModelDigest(config: M0Config, fetchImpl?: typeof fetch): Promise<string>`
  - `ImageMeta` サイドカー `tmp/p####.meta.json`
  - `ensurePageOcr(config, dir, info, pageNo, force, engine?, modelDigest?)`
  - `ocrPages(config, dir, info, pageNos, force, engine?, modelDigest?)`
  - `prepareImages` の URL に `?v=`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/ocr.test.ts` に追加:

```ts
import { fetchOllamaModelDigest } from "../src/ocr.js";
import { loadConfig } from "../src/config.js";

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
  await expect(fetchOllamaModelDigest(config, fakeFetch)).resolves.toBe("unavailable");
});
```

`spikes/m0/tests/cli.test.ts` の既存 `ensurePageOcr` 呼び出しに、最後の引数として `"test-digest"` を追加する（例: `ensurePageOcr(config, dir, info, 1, false, undefined, "test-digest")` / `ensurePageOcr(config, dir, info, 1, false, new FakeOcrEngine("x"), "test-digest")`）。`ocrPages` の呼び出しにも `"test-digest"` を追加する。

既存の `ensurePageImages` / `ensurePageOcr` テストでは、`analyzePdf` の戻り値に `info.sourceSha256 = "a".repeat(64);` を設定する（未設定だと `renderFpFor` がエラーになる）。

`spikes/m0/tests/cli.test.ts` に追加:

```ts
describe("image sidecars and OCR fingerprints", () => {
  it("re-renders images when the sidecar fingerprint changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-sidecar-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const info = await analyzePdf(path, config);
    info.sourceSha256 = "a".repeat(64);
    const first = await ensurePageImages(config, dir, info, 1);
    expect(existsSync(join(dir, "tmp", "p0001.meta.json"))).toBe(true);
    const before = statSync(first[0]!).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await ensurePageImages(config, dir, info, 1);
    expect(statSync(first[0]!).mtimeMs).toBe(before);
    const changed = await ensurePageImages(loadConfig({ M0_OCR_DPI: "150" }), dir, info, 1);
    expect(statSync(changed[0]!).mtimeMs).not.toBe(before);
  });

  it("re-OCRs when the fingerprint mismatches and adds ?v to prepare image URLs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-ocrfp-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const info = await analyzePdf(path, config);
    info.sourceSha256 = "a".repeat(64);
    const engine = new FakeOcrEngine("本文。");
    await ensurePageOcr(config, dir, info, 1, false, engine, "digest-a");
    const afterFirst = statSync(join(dir, "ocr", "p0001_0.json.gz")).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await ensurePageOcr(config, dir, info, 1, false, engine, "digest-a");
    expect(statSync(join(dir, "ocr", "p0001_0.json.gz")).mtimeMs).toBe(afterFirst);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await ensurePageOcr(config, dir, info, 1, false, engine, "digest-b");
    expect(statSync(join(dir, "ocr", "p0001_0.json.gz")).mtimeMs).not.toBe(afterFirst);
    const images = await prepareImages(config, dir, info, 1);
    expect(images[0]!.url).toContain("?v=");
  });

  it("reuses OCR caches when the ollama digest is unavailable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-ocravail-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const info = await analyzePdf(path, config);
    info.sourceSha256 = "a".repeat(64);
    const engine = new FakeOcrEngine("本文。");
    await ensurePageOcr(config, dir, info, 1, false, engine, "digest-a");
    const before = statSync(join(dir, "ocr", "p0001_0.json.gz")).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await ensurePageOcr(config, dir, info, 1, false, engine, "unavailable");
    expect(statSync(join(dir, "ocr", "p0001_0.json.gz")).mtimeMs).toBe(before);
  });
});
```

`prepareImages` を import に追加する。

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts tests/ocr.test.ts`
Expected: FAIL（`fetchOllamaModelDigest` / `fingerprint` / サイドカーが無い）

- [ ] **Step 3: 実装する**

`spikes/m0/src/ocr.ts` の `OcrResult` に追加:

```ts
  fingerprint?: string;
```

`spikes/m0/src/ocr.ts` の末尾に追加:

```ts
export async function fetchOllamaModelDigest(config: M0Config, fetchImpl: typeof fetch = fetch): Promise<string> {
  try {
    const response = await fetchImpl(`${config.ollamaEndpoint.replace(/\/+$/, "")}/api/tags`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as { models?: Array<{ name?: string; model?: string; digest?: string }> };
    const found = body.models?.find((item) => {
      const names = [item.name, item.model];
      return names.some((name) => name === config.ocrModel || name === `${config.ocrModel}:latest`);
    });
    if (!found?.digest) throw new Error(`model not found: ${config.ocrModel}`);
    return found.digest;
  } catch (error) {
    console.warn(`ollama model digest unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return "unavailable";
  }
}
```

`spikes/m0/src/cli.ts` の import を変更:

```ts
import { basename, join } from "node:path";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { fetchOllamaModelDigest, GlmOcrEngine, loadOcrResult, saveOcrResult, type OcrEngine } from "./ocr.js";
import { ocrFingerprint, renderFingerprint, shortFingerprint, textFingerprint } from "./fingerprint.js";
```

`spikes/m0/src/cli.ts` の `imagePathsForPage` の後に追加:

```ts
interface ImageMetaFile { name: string; width: number; height: number }
interface ImageMeta { fingerprint: string; files: ImageMetaFile[] }

function imageMetaPath(dir: string, pageNo: number): string {
  return join(dir, "tmp", `p${pad(pageNo)}.meta.json`);
}

function readImageMeta(path: string): ImageMeta | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as ImageMeta;
  } catch {
    return null;
  }
}

function renderFpFor(config: M0Config, info: PdfInfo, pageNo: number): string {
  const page = info.pages.find((item) => item.pageNo === pageNo);
  if (!page) throw new Error(`page not found in pages.json: ${pageNo}`);
  if (!info.sourceSha256) throw new Error("pages.json is missing sourceSha256; run analyze again");
  return renderFingerprint({
    sourceSha256: info.sourceSha256,
    writingDirection: info.writingDirection,
    isSpread: page.isSpread,
    ocrDpi: config.ocrDpi,
    ocrJpegQuality: config.ocrJpegQuality,
  });
}

function ocrFpFor(config: M0Config, info: PdfInfo, pageNo: number, modelDigest: string): string {
  return ocrFingerprint(renderFpFor(config, info, pageNo), config, modelDigest);
}

async function renderPageImages(config: M0Config, dir: string, info: PdfInfo, pageNo: number): Promise<RenderedImage[]> {
  const paths = imagePathsForPage(dir, info, pageNo);
  if (!paths) throw new Error(`page not found in pages.json: ${pageNo}`);
  if (paths.length === 1) {
    return [await renderPageJpeg(join(dir, "source.pdf"), pageNo, paths[0]!, config.ocrDpi, config.ocrJpegQuality)];
  }
  return renderSpreadHalves(
    join(dir, "source.pdf"), pageNo, join(dir, "tmp"), config.ocrDpi,
    info.writingDirection === "horizontal" ? "left-to-right" : "right-to-left",
    config.ocrJpegQuality,
  );
}
```

`ensurePageImages` を次の実装に置き換える:

```ts
export async function ensurePageImages(
  config: M0Config,
  dir: string,
  info: PdfInfo,
  pageNo: number,
): Promise<string[]> {
  const paths = imagePathsForPage(dir, info, pageNo);
  if (!paths) throw new Error(`page not found in pages.json: ${pageNo}`);
  const fp = renderFpFor(config, info, pageNo);
  const names = paths.map((path) => basename(path));
  const meta = readImageMeta(imageMetaPath(dir, pageNo));
  const valid = meta?.fingerprint === fp
    && Array.isArray(meta.files)
    && meta.files.length === names.length
    && names.every((name) => meta.files.some((file) => file.name === name))
    && paths.every((path) => existsSync(path));
  if (valid) return paths;
  for (const path of paths) await unlink(path).catch(() => undefined);
  await unlink(imageMetaPath(dir, pageNo)).catch(() => undefined);
  const rendered = await renderPageImages(config, dir, info, pageNo);
  const files = rendered.map((image) => ({ name: basename(image.path), width: image.width, height: image.height }));
  await writeFile(imageMetaPath(dir, pageNo), JSON.stringify({ fingerprint: fp, files }, null, 2));
  return rendered.map((image) => image.path);
}
```

`ensurePageOcr` を次の実装に置き換える:

```ts
export async function ensurePageOcr(
  config: M0Config,
  dir: string,
  info: PdfInfo,
  pageNo: number,
  force: boolean,
  engine: OcrEngine = GlmOcrEngine.fromConfig(config),
  modelDigest?: string,
): Promise<void> {
  const page = info.pages.find((item) => item.pageNo === pageNo);
  if (!page) throw new Error(`page not found in pages.json: ${pageNo}`);
  const digest = modelDigest ?? (await fetchOllamaModelDigest(config));
  const fp = digest === "unavailable" ? null : ocrFpFor(config, info, pageNo, digest);
  const partCount = page.isSpread ? 2 : 1;
  const missing = Array.from({ length: partCount }, (_, part) => part).filter((part) => {
    const out = join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`);
    if (!existsSync(out) || force) return true;
    try {
      const cached = loadOcrResult(out);
      return cached.engine !== engine.name || (fp !== null && cached.fingerprint !== fp);
    } catch {
      return true;
    }
  });
  if (missing.length === 0) return;
  await ensurePageImages(config, dir, info, pageNo);
  const imagePaths = imagePathsForPage(dir, info, pageNo)!;
  const meta = readImageMeta(imageMetaPath(dir, pageNo));
  for (const part of missing) {
    const out = join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`);
    const name = basename(imagePaths[part]!);
    const dims = meta?.files.find((file) => file.name === name);
    const result = await engine.recognize(imagePaths[part]!);
    saveOcrResult({
      ...result,
      imageWidth: dims?.width ?? result.imageWidth,
      imageHeight: dims?.height ?? result.imageHeight,
      fingerprint: fp ?? undefined,
    }, out);
    console.log(`ocr p${pageNo} part=${part} chars=${result.text.length}`);
  }
}
```

`ocrPages` を変更:

```ts
export async function ocrPages(
  config: M0Config,
  dir: string,
  info: PdfInfo,
  pageNos: number[],
  force: boolean,
  engine: OcrEngine = GlmOcrEngine.fromConfig(config),
  modelDigest?: string,
): Promise<{ failed: number }> {
  let failed = 0;
  for (const pageNo of pageNos) {
    try {
      await ensurePageOcr(config, dir, info, pageNo, force, engine, modelDigest);
    } catch (error) {
      failed += 1;
      console.error(`ocr p${pageNo} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { failed };
}
```

`prepareImages` の URL を変更:

```ts
  try {
    const imagePaths = await ensurePageImages(config, dir, info, pageNo);
    const version = shortFingerprint(renderFpFor(config, info, pageNo));
    return imagePaths.map((_path, part) => ({ part, url: `/api/pages/${pageNo}/image/${part}?v=${version}` }));
  } catch (error) {
```

`cmdOcr` でダイジェストを1回取得して渡す:

```ts
  const digest = await fetchOllamaModelDigest(config);
  const { failed } = await ocrPages(config, dir, info, selected, force, undefined, digest);
```

- [ ] **Step 4: テストとビルドが通ることを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts tests/ocr.test.ts && npx tsc --noEmit`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add spikes/m0/src/ocr.ts spikes/m0/src/cli.ts spikes/m0/tests/cli.test.ts spikes/m0/tests/ocr.test.ts
git commit -m "feat(m0-ts): validate page images and OCR caches by fingerprint"
```

---

## Task 4: テキスト検証と音声フィンガープリント

**Files:**
- Modify: `spikes/m0/src/text.ts`
- Modify: `spikes/m0/src/tts.ts`
- Modify: `spikes/m0/src/cli.ts`
- Test: `spikes/m0/tests/cli.test.ts`, `spikes/m0/tests/tts.test.ts`

**Interfaces:**
- Consumes: Task 3 の `ensurePageOcr`
- Produces:
  - `TextPage.fingerprint?: string`
  - `export interface PageTimings { chapterIdx: number; sentences: ChapterTiming[]; durationMs: number; fingerprint?: string }`（`tts.ts`）
  - `SynthesizeChapterOptions.fingerprint: string`
  - `export async function ensureTextPage(config, dir, info, state, pageNo, fallbackLanguage, engine?, modelDigest?): Promise<TextState>`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/cli.test.ts` に追加:

```ts
describe("ensureTextPage", () => {
  it("rebuilds text and deletes audio when OCR text changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-text-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const info = await analyzePdf(path, config);
    info.sourceSha256 = "a".repeat(64);
    mkdirSync(join(dir, "audio"), { recursive: true });
    mkdirSync(join(dir, "timings"), { recursive: true });
    writeFileSync(join(dir, "audio", "chapter_1.mp3"), Buffer.from("old"));
    writeFileSync(join(dir, "timings", "chapter_1.json"), "{}");
    const state = { title: info.title, totalPages: info.pageCount, pages: [] };
    const engine = new FakeOcrEngine("一つ目。二つ目。");
    await ensurePageOcr(config, dir, info, 1, false, engine, "digest-a");
    const first = await ensureTextPage(config, dir, info, state, 1, "ja", engine, "digest-a");
    expect(first.pages[0]!.fingerprint).toBeTruthy();
    expect(existsSync(join(dir, "audio", "chapter_1.mp3"))).toBe(false);
    expect(existsSync(join(dir, "timings", "chapter_1.json"))).toBe(false);
    const reuse = await ensureTextPage(config, dir, info, first, 1, "ja", engine, "digest-a");
    expect(reuse.pages[0]!.fingerprint).toBe(first.pages[0]!.fingerprint);
  });
});
```

`ensureTextPage` を import に追加する。

`spikes/m0/tests/tts.test.ts` の `synthesizeChapter` 呼び出しに `fingerprint: "test-fp"` を追加し、timings の検証に追加:

```ts
expect(timings.fingerprint).toBe("test-fp");
```

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts tests/tts.test.ts`
Expected: FAIL（`ensureTextPage` が無い、`fingerprint` が無い）

- [ ] **Step 3: 実装する**

`spikes/m0/src/text.ts` の `TextPage` に追加:

```ts
  fingerprint?: string;
```

`spikes/m0/src/tts.ts` に追加（`ChapterTiming` の後）:

```ts
export interface PageTimings {
  chapterIdx: number;
  sentences: ChapterTiming[];
  durationMs: number;
  fingerprint?: string;
}
```

`SynthesizeChapterOptions` に追加:

```ts
  fingerprint: string;
```

`sentenceCacheKey` を変更:

```ts
export function sentenceCacheKey(profileHash: string, text: string, config: M0Config): string {
  return createHash("sha256").update(`gpt_sovits|${profileHash}|${config.audioSampleRate}|${config.audioChannels}|${text}`).digest("hex");
}
```

`synthesizeChapter` 内の呼び出しを変更:

```ts
    const key = sentenceCacheKey(profile.hash, sentence.ttsText, config);
```

`tts.ts` のリクエスト本文を変更:

```ts
      text_split_method: this.config.ttsTextSplitMethod, batch_size: 1, media_type: "wav", streaming_mode: false, speed_factor: profile.speed, parallel_infer: true,
```

`tts.ts` の ffmpeg 呼び出しを変更:

```ts
  await execFileAsync("ffmpeg", ["-y", "-i", sourcePath, "-ar", String(config.audioSampleRate), "-ac", String(config.audioChannels), "-c:a", "pcm_s16le", "-f", "wav", targetPath], { windowsHide: true });
```

```ts
  await execFileAsync("ffmpeg", ["-y", "-i", wavPath, "-ar", String(config.audioSampleRate), "-ac", String(config.audioChannels), "-b:a", config.audioBitrate, mp3Path], { windowsHide: true });
```

```ts
  await execFileAsync("ffmpeg", ["-y", "-f", "lavfi", "-i", `anullsrc=r=${config.audioSampleRate}:cl=${config.audioChannels === 2 ? "stereo" : "mono"}`, "-t", (durationMs / 1000).toFixed(3), "-c:a", "pcm_s16le", "-f", "wav", path], { windowsHide: true });
```

```ts
  await execFileAsync("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", listPath, "-ar", String(config.audioSampleRate), "-ac", String(config.audioChannels), "-b:a", config.audioBitrate, audioPath], { windowsHide: true });
```

timings 書き込みを変更:

```ts
  const payload: PageTimings = { chapterIdx: options.chapterIdx, sentences: timings, durationMs, fingerprint: options.fingerprint };
```

`spikes/m0/src/cli.ts` からローカルの `PageTimings` を削除し、import に追加:

```ts
import { audioFingerprint, buildVoiceProfile, GptSovitsEngine, synthesizeChapter, type PageTimings, type VoiceProfile } from "./tts.js";
```

`spikes/m0/src/cli.ts` に追加（`buildTextPageFromOcr` の後）:

```ts
function textFpFor(dir: string, info: PdfInfo, pageNo: number, fallbackLanguage: string): string {
  const page = info.pages.find((item) => item.pageNo === pageNo);
  if (!page) throw new Error(`page not found in pages.json: ${pageNo}`);
  const partCount = page.isSpread ? 2 : 1;
  const texts: string[] = [];
  for (let part = 0; part < partCount; part += 1) {
    texts.push(loadOcrResult(join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`)).text.trim());
  }
  return textFingerprint(texts, pageLanguage(texts.join("\n\n"), fallbackLanguage));
}

export async function ensureTextPage(
  config: M0Config,
  dir: string,
  info: PdfInfo,
  state: TextState,
  pageNo: number,
  fallbackLanguage: string,
  engine?: OcrEngine,
  modelDigest?: string,
): Promise<TextState> {
  await ensurePageOcr(config, dir, info, pageNo, false, engine, modelDigest);
  const built = buildTextPageFromOcr(dir, info, pageNo, fallbackLanguage);
  if (!built.text.trim()) throw new Error(`page ${pageNo} has no readable text`);
  const expected = textFpFor(dir, info, pageNo, fallbackLanguage);
  const existing = state.pages.find((item) => item.pageNo === pageNo);
  if (existing?.fingerprint === expected) return state;
  const page: TextPage = { ...built, fingerprint: expected };
  const next = upsertTextPage(state, page);
  await saveTextState(dir, next);
  await unlink(join(dir, "audio", `chapter_${pageNo}.mp3`)).catch(() => undefined);
  await unlink(join(dir, "timings", `chapter_${pageNo}.json`)).catch(() => undefined);
  return next;
}
```

`textPageFor` を削除する。

`cmdText` を変更:

```ts
async function cmdText(config: M0Config, slug: string, pageNo: number, lang: string): Promise<void> {
  if (!Number.isInteger(pageNo) || pageNo <= 0) throw new Error(`invalid page: ${pageNo}`);
  const dir = bookDir(config, slug);
  const info = await ensurePagesInfo(config, dir, lang);
  if (pageNo > info.pageCount) throw new Error(`page out of range: ${pageNo} (total ${info.pageCount})`);
  let state = await loadTextState(dir, info);
  state = await ensureTextPage(config, dir, info, state, pageNo, lang);
  const page = state.pages.find((item) => item.pageNo === pageNo)!;
  console.log(`title=${info.title} page=${page.pageNo} chars=${page.text.length} sentences=${page.sentences.length}`);
}
```

`cmdTts` を変更:

```ts
async function cmdTts(config: M0Config, slug: string, pageNo: number, lang: string): Promise<void> {
  if (!Number.isInteger(pageNo) || pageNo <= 0) throw new Error(`invalid page: ${pageNo}`);
  const dir = bookDir(config, slug);
  const info = await ensurePagesInfo(config, dir, lang);
  let state = await loadTextState(dir, info);
  state = await ensureTextPage(config, dir, info, state, pageNo, lang);
  const page = state.pages.find((item) => item.pageNo === pageNo)!;
  const profile = buildVoiceProfile(config);
  const engine = new GptSovitsEngine(config);
  const result = await synthesizeChapter({
    chapterIdx: pageNo,
    sentences: page.sentences,
    config,
    profile,
    engine,
    cacheDir: join(dir, "tts_cache"),
    audioDir: join(dir, "audio"),
    timingsDir: join(dir, "timings"),
    fingerprint: audioFingerprint(page.fingerprint!, profile.hash, config),
  });
  console.log(`audio=${result.audioPath} durationMs=${result.durationMs} sentences=${page.sentences.length}`);
}
```

- [ ] **Step 4: テストとビルドが通ることを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts tests/tts.test.ts && npx tsc --noEmit`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add spikes/m0/src/text.ts spikes/m0/src/tts.ts spikes/m0/src/cli.ts spikes/m0/tests/cli.test.ts spikes/m0/tests/tts.test.ts
git commit -m "feat(m0-ts): validate text and audio caches by fingerprint"
```

---

## Task 5: prepare の再構成と URL 版数

**Files:**
- Modify: `spikes/m0/src/cli.ts`
- Test: `spikes/m0/tests/cli.test.ts`

**Interfaces:**
- Consumes: Task 4 の `ensureTextPage` / `audioFingerprint`
- Produces:
  - `export function audioUrlFor(pageNo: number, fingerprint: string): string`
  - `prepare` の検証順序（画像→OCR→テキスト→音声）と `?v=` 付き音声 URL

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/cli.test.ts` に追加:

```ts
it("builds a versioned audio URL", () => {
  expect(audioUrlFor(9, "a".repeat(64))).toBe("/audio/9.mp3?v=aaaaaaaa");
});
```

`audioUrlFor` を import に追加する。

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts`
Expected: FAIL（`audioUrlFor` が無い）

- [ ] **Step 3: 実装する**

`spikes/m0/src/cli.ts` に追加（`assignSentenceParts` の後）:

```ts
export function audioUrlFor(pageNo: number, fingerprint: string): string {
  return `/audio/${pageNo}.mp3?v=${shortFingerprint(fingerprint)}`;
}
```

`cmdServe` の `prepare` を次の実装に置き換える:

```ts
  async function prepare(pageNo: number): Promise<PlayerPage> {
    if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > info.pageCount) throw new Error(`page out of range: ${pageNo}`);
    const images = await prepareImages(config, dir, info, pageNo);
    state = await ensureTextPage(config, dir, info, state, pageNo, lang);
    const page = state.pages.find((item) => item.pageNo === pageNo);
    if (!page?.fingerprint) throw new Error(`page ${pageNo} has no text fingerprint`);
    profile ??= buildVoiceProfile(config);
    const audioFp = audioFingerprint(page.fingerprint, profile.hash, config);
    const audioPath = join(dir, "audio", `chapter_${pageNo}.mp3`);
    const timingsPath = join(dir, "timings", `chapter_${pageNo}.json`);
    let timings: PageTimings | null = null;
    if (existsSync(audioPath) && existsSync(timingsPath)) {
      try {
        const cached = await readJson<PageTimings>(timingsPath);
        if (cached.fingerprint === audioFp) timings = cached;
      } catch {
        timings = null;
      }
    }
    if (!timings) {
      await unlink(audioPath).catch(() => undefined);
      await unlink(timingsPath).catch(() => undefined);
      engine ??= new GptSovitsEngine(config);
      const result = await synthesizeChapter({
        chapterIdx: pageNo,
        sentences: page.sentences,
        config,
        profile,
        engine,
        cacheDir: join(dir, "tts_cache"),
        audioDir: join(dir, "audio"),
        timingsDir: join(dir, "timings"),
        fingerprint: audioFp,
      });
      timings = result.timings;
    }
    const counts = sentenceCountsByPart(dir, info, pageNo, lang);
    return {
      pageNo,
      audioUrl: audioUrlFor(pageNo, audioFp),
      durationMs: timings.durationMs,
      sentences: assignSentenceParts(timings.sentences, counts),
      images,
    };
  }
```

`cmdServe` 内の `let profile: VoiceProfile | undefined;` と `let engine: GptSovitsEngine | undefined;` はそのまま使う。

- [ ] **Step 4: テストとビルドが通ることを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts && npx tsc --noEmit`
Expected: PASS

- [ ] **Step 5: コミット**

```bash
git add spikes/m0/src/cli.ts spikes/m0/tests/cli.test.ts
git commit -m "feat(m0-ts): validate all caches on every prepare and version URLs"
```

---

## Task 6: 起動時 GC、README、実機確認

**Files:**
- Modify: `spikes/m0/src/cli.ts`
- Modify: `spikes/m0/README.md`
- Test: `spikes/m0/tests/cli.test.ts`

**Interfaces:**
- Consumes: Task 2-5 の `ensurePagesInfo` / `renderFpFor` / `ocrFpFor` / `sentenceCacheKey`
- Produces:
  - `export async function gcCaches(config: M0Config, dir: string, info: PdfInfo, state: TextState): Promise<void>`
  - `cmdServe` 起動時の GC 呼び出し

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/cli.test.ts` に追加:

```ts
describe("gcCaches", () => {
  it("removes stale page artifacts but protects non-page files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-gc-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const info = await analyzePdf(path, config);
    info.sourceSha256 = "a".repeat(64);
    mkdirSync(join(dir, "tmp", "model-compare"), { recursive: true });
    writeFileSync(join(dir, "tmp", "model-compare", "compare.jpg"), "keep");
    writeFileSync(join(dir, "tmp", "p0001.jpg"), "stale");
    writeFileSync(join(dir, "tmp", "p9999.jpg"), "orphan");
    mkdirSync(join(dir, "audio"), { recursive: true });
    writeFileSync(join(dir, "audio", "chapter_0.mp3"), "keep");
    writeFileSync(join(dir, "audio", "chapter_99.mp3"), "orphan");
    writeFileSync(join(dir, "audio", "_silence_120.wav"), "keep");
    const state = { title: info.title, totalPages: info.pageCount, pages: [] };
    await gcCaches(config, dir, info, state);
    expect(existsSync(join(dir, "tmp", "p0001.jpg"))).toBe(false);
    expect(existsSync(join(dir, "tmp", "p9999.jpg"))).toBe(false);
    expect(existsSync(join(dir, "tmp", "model-compare", "compare.jpg"))).toBe(true);
    expect(existsSync(join(dir, "audio", "chapter_0.mp3"))).toBe(true);
    expect(existsSync(join(dir, "audio", "chapter_99.mp3"))).toBe(false);
    expect(existsSync(join(dir, "audio", "_silence_120.wav"))).toBe(true);
  });
});
```

`gcCaches` を import に追加する。

- [ ] **Step 2: テストが失敗することを確認する**

Run: `cd spikes/m0 && npx vitest run tests/cli.test.ts`
Expected: FAIL（`gcCaches` が無い）

- [ ] **Step 3: 実装する**

`spikes/m0/src/cli.ts` の import に追加:

```ts
import { readdir } from "node:fs/promises";
import { sentenceCacheKey } from "./tts.js";
```

`spikes/m0/src/cli.ts` に追加（`ensureTextPage` の後）:

```ts
export async function gcCaches(config: M0Config, dir: string, info: PdfInfo, state: TextState): Promise<void> {
  const remove = (path: string) => unlink(path).catch(() => undefined);
  try {
    const tmpDir = join(dir, "tmp");
    if (existsSync(tmpDir)) {
      const entries = await readdir(tmpDir);
      const pages = new Set<number>();
      for (const entry of entries) {
        const match = /^p(\d{4})(?:_(right|left))?\.jpg$/.exec(entry) ?? /^p(\d{4})\.meta\.json$/.exec(entry);
        if (match) pages.add(Number(match[1]));
      }
      for (const pageNo of pages) {
        const page = info.pages.find((item) => item.pageNo === pageNo);
        const expected = page ? imagePathsForPage(dir, info, pageNo)!.map((path) => basename(path)) : [];
        let valid = Boolean(page) && expected.length > 0;
        if (valid) {
          const meta = readImageMeta(imageMetaPath(dir, pageNo));
          const fp = renderFpFor(config, info, pageNo);
          valid = meta?.fingerprint === fp
            && Array.isArray(meta.files)
            && meta.files.length === expected.length
            && expected.every((name) => meta!.files.some((file) => file.name === name));
        }
        if (!valid) {
          for (const entry of entries) {
            const imageMatch = /^p(\d{4})(?:_(right|left))?\.jpg$/.exec(entry);
            if (imageMatch && Number(imageMatch[1]) === pageNo) await remove(join(tmpDir, entry));
          }
          await remove(imageMetaPath(dir, pageNo));
          continue;
        }
        for (const entry of entries) {
          const imageMatch = /^p(\d{4})(?:_(right|left))?\.jpg$/.exec(entry);
          if (imageMatch && Number(imageMatch[1]) === pageNo && !expected.includes(entry)) await remove(join(tmpDir, entry));
        }
      }
    }

    const ocrDir = join(dir, "ocr");
    if (existsSync(ocrDir)) {
      const digest = await fetchOllamaModelDigest(config);
      if (digest !== "unavailable") {
        for (const entry of await readdir(ocrDir)) {
          const match = /^p(\d{4})_(\d)\.json\.gz$/.exec(entry);
          if (!match) continue;
          const pageNo = Number(match[1]);
          const part = Number(match[2]);
          const page = info.pages.find((item) => item.pageNo === pageNo);
          const partCount = page ? (page.isSpread ? 2 : 1) : 0;
          let valid = Boolean(page) && part < partCount;
          if (valid) {
            try {
              valid = loadOcrResult(join(ocrDir, entry)).fingerprint === ocrFpFor(config, info, pageNo, digest);
            } catch {
              valid = false;
            }
          }
          if (!valid) await remove(join(ocrDir, entry));
        }
      }
    }

    const cacheDir = join(dir, "tts_cache");
    if (existsSync(cacheDir)) {
      try {
        const profile = buildVoiceProfile(config);
        const keys = new Set<string>();
        for (const page of state.pages) {
          for (const sentence of page.sentences) keys.add(sentenceCacheKey(profile.hash, sentence.ttsText, config));
        }
        for (const entry of await readdir(cacheDir)) {
          const match = /^([0-9a-f]{64})\.(mp3|asm\.wav)$/.exec(entry);
          if (match && !keys.has(match[1]!)) await remove(join(cacheDir, entry));
        }
      } catch (error) {
        console.warn(`tts_cache gc skipped: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const audioDir = join(dir, "audio");
    if (existsSync(audioDir)) {
      for (const entry of await readdir(audioDir)) {
        const match = /^chapter_(\d+)\.mp3$/.exec(entry);
        if (match && Number(match[1]) > info.pageCount) await remove(join(audioDir, entry));
      }
    }
    const timingsDir = join(dir, "timings");
    if (existsSync(timingsDir)) {
      for (const entry of await readdir(timingsDir)) {
        const match = /^chapter_(\d+)\.json$/.exec(entry);
        if (match && Number(match[1]) > info.pageCount) await remove(join(timingsDir, entry));
      }
    }
  } catch (error) {
    console.warn(`cache gc failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
```

`cmdServe` の `await app.listen(...)` の前に追加:

```ts
  await gcCaches(config, dir, info, state);
```

- [ ] **Step 4: README を更新する**

`spikes/m0/README.md` のキャッシュ説明に追記:

- 入力を変えると OCR・画像・テキスト・音声が自動で削除・再生成される
- `--force` は fp を無視した強制再生成
- バージョン定数（解析・描画・プロンプト・文分割・TTS）を上げる必要がある変更
- 画像・音声 URL の `?v=` とブラウザキャッシュ
- Ollama 停止時はダイジェスト `"unavailable"` でキャッシュ再生を継続

- [ ] **Step 5: テストとビルドが通ることを確認する**

Run: `cd spikes/m0 && npm test && npm run build`
Expected: PASS（全テスト）、`tsc` エラーなし

- [ ] **Step 6: 実機確認**

`start.bat` で起動し、ページ9とページ1を `prepare` する。

```powershell
curl.exe -sk -X POST -H "Content-Type: application/json" -d "{}" https://127.0.0.1:3001/api/pages/9/prepare
curl.exe -sk -X POST -H "Content-Type: application/json" -d "{}" https://127.0.0.1:3001/api/pages/1/prepare
```

確認項目:

- `timings/chapter_9.json` に `fingerprint` があり、`audioUrl` が `/audio/9.mp3?v=...`
- `images[].url` が `/api/pages/9/image/0?v=...`
- ページ1の OCR キャッシュが `engine:"glm-ocr"` になり、`text.json` のページ1に `fingerprint` が付く
- `data/m0/ai-agent-book/ocr/p0001_0.json.gz` に `fingerprint` がある
- ページ9で画像切替（右→左）が維持される

- [ ] **Step 7: コミット**

```bash
git add spikes/m0/src/cli.ts spikes/m0/tests/cli.test.ts spikes/m0/README.md
git commit -m "feat(m0-ts): garbage-collect stale caches on startup"
```

---

## Self-Review

- 仕様カバレッジ: fp 定義（Task 1）、解析再実行（Task 2）、画像/OCR（Task 3）、テキスト/音声（Task 4）、prepare 順序と URL（Task 5）、GC/移行/実機（Task 6）
- プレースホルダなし
- 型名・シグネチャは設計書と一致（`ensurePagesInfo` / `ensureTextPage` / `gcCaches` / `audioUrlFor` / `audioChannels` / `ttsTextSplitMethod`）
- 既存テストの `ensurePageOcr` / `ocrPages` 呼び出しに `"test-digest"` を追加する点を明記済み
