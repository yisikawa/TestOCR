import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { assignSentenceParts, audioUrlFor, buildTextPageFromOcr, ensurePageImages, ensurePageOcr, ensurePagesInfo, ensureTextPage, gcCaches, imagePathsForPage, loadTextState, ocrPages, parsePages, prepareImages, sentenceCountsByPart } from "../src/cli.js";
import { loadConfig } from "../src/config.js";
import { FakeOcrEngine, loadOcrResult, saveOcrResult } from "../src/ocr.js";
import { analyzePdf, type PdfInfo } from "../src/pdf.js";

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

class CountingFakeEngine extends FakeOcrEngine {
  calls = 0;
  override async recognize(...args: Parameters<FakeOcrEngine["recognize"]>) {
    this.calls += 1;
    return super.recognize(...args);
  }
}

class FailFirstEngine extends FakeOcrEngine {
  calls = 0;
  override async recognize(...args: Parameters<FakeOcrEngine["recognize"]>) {
    this.calls += 1;
    if (this.calls === 1) throw new Error("ocr boom");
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
    info.sourceSha256 = "a".repeat(64);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const engine = new CountingFakeEngine("テスト本文");

    await ensurePageOcr(config, dir, info, 1, false, engine, "test-digest");
    const out = join(dir, "ocr", "p0001_0.json.gz");
    expect(existsSync(out)).toBe(true);
    expect(engine.calls).toBe(1);
    expect(loadOcrResult(out)).toMatchObject({ text: "テスト本文", engine: "fake" });

    await ensurePageOcr(config, dir, info, 1, false, engine, "test-digest");
    expect(engine.calls).toBe(1);

    await ensurePageOcr(config, dir, info, 1, true, engine, "test-digest");
    expect(engine.calls).toBe(2);
  });

  it("re-OCRs when a cached result is unreadable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-corrupt-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const info = await analyzePdf(path, config);
    info.sourceSha256 = "a".repeat(64);
    mkdirSync(join(dir, "ocr"), { recursive: true });
    writeFileSync(join(dir, "ocr", "p0001_0.json.gz"), "not a gzip file");
    const engine = new CountingFakeEngine("再取得した本文");

    await ensurePageOcr(config, dir, info, 1, false, engine, "test-digest");

    expect(engine.calls).toBe(1);
    expect(loadOcrResult(join(dir, "ocr", "p0001_0.json.gz")).text).toBe("再取得した本文");
  });
});

describe("ocrPages", () => {
  it("continues after a page failure and reports the failed count", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-batch-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path, 2);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const info = await analyzePdf(path, config);
    info.sourceSha256 = "a".repeat(64);
    expect(info.pageCount).toBe(2);
    const engine = new FailFirstEngine("本文です");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await ocrPages(config, dir, info, [1, 2], false, engine, "test-digest");
      expect(result).toEqual({ failed: 1 });
    } finally {
      errorSpy.mockRestore();
    }
    expect(engine.calls).toBe(2);
    expect(existsSync(join(dir, "ocr", "p0001_0.json.gz"))).toBe(false);
    expect(loadOcrResult(join(dir, "ocr", "p0002_0.json.gz")).text).toBe("本文です");
  });
});

describe("buildTextPageFromOcr", () => {
  it("joins parts in reading order and splits sentences", () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-text-"));
    saveOcrResult({ text: "右ページ一文。右ページ二文。", engine: "glm-ocr", imageWidth: 1, imageHeight: 1 }, join(dir, "ocr", "p0001_0.json.gz"));
    saveOcrResult({ text: "左ページ一文。", engine: "glm-ocr", imageWidth: 1, imageHeight: 1 }, join(dir, "ocr", "p0001_1.json.gz"));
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

  it("ignores a stale part cache on a non-spread page", () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-text-single-"));
    saveOcrResult({ text: "現在の本文です。", engine: "glm-ocr", imageWidth: 1, imageHeight: 1 }, join(dir, "ocr", "p0001_0.json.gz"));
    saveOcrResult({ text: "古い本文です。", engine: "glm-ocr", imageWidth: 1, imageHeight: 1 }, join(dir, "ocr", "p0001_1.json.gz"));
    const info: PdfInfo = {
      path: join(dir, "source.pdf"),
      title: "t",
      pageCount: 1,
      writingDirection: "vertical",
      toc: [],
      pages: [{ pageNo: 1, width: 100, height: 100, isSpread: false }],
    };
    const page = buildTextPageFromOcr(dir, info, 1, "ja");
    expect(page.text).toBe("現在の本文です。");
    expect(page.text).not.toContain("古い");
  });
});

describe("imagePathsForPage", () => {
  it("returns one path for a non-spread page", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-img-paths-single-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const info = await analyzePdf(path, loadConfig({ M0_OCR_DPI: "72" }));
    expect(imagePathsForPage(dir, info, 1)).toEqual([join(dir, "tmp", "p0001.jpg")]);
  });

  it("returns right then left for a vertical spread", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-img-paths-vertical-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path, 1, [842, 595]);
    const info = await analyzePdf(path, loadConfig({ M0_OCR_DPI: "72", M0_WRITING_DIRECTION: "vertical" }));
    expect(info.pages[0]?.isSpread).toBe(true);
    expect(imagePathsForPage(dir, info, 1)).toEqual([
      join(dir, "tmp", "p0001_right.jpg"),
      join(dir, "tmp", "p0001_left.jpg"),
    ]);
  });

  it("returns left then right for a horizontal spread", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-img-paths-horizontal-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path, 1, [842, 595]);
    const info = await analyzePdf(path, loadConfig({ M0_OCR_DPI: "72", M0_WRITING_DIRECTION: "horizontal" }));
    expect(info.pages[0]?.isSpread).toBe(true);
    expect(imagePathsForPage(dir, info, 1)).toEqual([
      join(dir, "tmp", "p0001_left.jpg"),
      join(dir, "tmp", "p0001_right.jpg"),
    ]);
  });

  it("returns null for an unknown page", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-img-paths-missing-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const info = await analyzePdf(path, loadConfig({ M0_OCR_DPI: "72" }));
    expect(imagePathsForPage(dir, info, 2)).toBeNull();
  });
});

describe("ensurePageImages", () => {
  it("renders one image for a single page and reuses it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-img-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const info = await analyzePdf(path, config);
    info.sourceSha256 = "a".repeat(64);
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
    info.sourceSha256 = "a".repeat(64);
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
    info.sourceSha256 = "a".repeat(64);
    const images = await ensurePageImages(config, dir, info, 1);
    expect(images[0]).toContain("_left.jpg");
    expect(images[1]).toContain("_right.jpg");
  });
});

describe("prepareImages", () => {
  it("returns no images when rendering fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-img-fail-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const info = await analyzePdf(path, config);
    info.sourceSha256 = "a".repeat(64);
    unlinkSync(path);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(prepareImages(config, dir, info, 1)).resolves.toEqual([]);
      expect(warnSpy).toHaveBeenCalledOnce();
    } finally {
      warnSpy.mockRestore();
    }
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

describe("audioUrlFor", () => {
  it("builds a versioned audio URL", () => {
    expect(audioUrlFor(9, "a".repeat(64))).toBe("/audio/9.mp3?v=aaaaaaaa");
  });
});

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

  it("invalidates text and audio when a re-OCR changes the text, then reuses unchanged text", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-text-change-"));
    const path = join(dir, "source.pdf");
    await makeImagePdf(path);
    const config = loadConfig({ M0_OCR_DPI: "72" });
    const info = await analyzePdf(path, config);
    info.sourceSha256 = "a".repeat(64);
    const state = { title: info.title, totalPages: info.pageCount, pages: [] };

    const firstEngine = new FakeOcrEngine("一つ目。");
    await ensurePageOcr(config, dir, info, 1, false, firstEngine, "digest-a");
    const first = await ensureTextPage(config, dir, info, state, 1, "ja", firstEngine, "digest-a");
    expect(first.pages[0]!.fingerprint).toBeTruthy();

    mkdirSync(join(dir, "audio"), { recursive: true });
    mkdirSync(join(dir, "timings"), { recursive: true });
    writeFileSync(join(dir, "audio", "chapter_1.mp3"), Buffer.from("old"));
    writeFileSync(join(dir, "timings", "chapter_1.json"), "{}");

    const secondEngine = new FakeOcrEngine("一つ目。二つ目。");
    await ensurePageOcr(config, dir, info, 1, true, secondEngine, "digest-a");
    const changed = await ensureTextPage(config, dir, info, first, 1, "ja", secondEngine, "digest-a");
    expect(changed.pages[0]!.fingerprint).not.toBe(first.pages[0]!.fingerprint);
    expect(existsSync(join(dir, "audio", "chapter_1.mp3"))).toBe(false);
    expect(existsSync(join(dir, "timings", "chapter_1.json"))).toBe(false);

    writeFileSync(join(dir, "audio", "chapter_1.mp3"), Buffer.from("new"));
    writeFileSync(join(dir, "timings", "chapter_1.json"), "{\"fingerprint\":\"stub\"}");
    const reuse = await ensureTextPage(config, dir, info, changed, 1, "ja", secondEngine, "digest-a");
    expect(reuse.pages[0]!.fingerprint).toBe(changed.pages[0]!.fingerprint);
    expect(existsSync(join(dir, "audio", "chapter_1.mp3"))).toBe(true);
    expect(existsSync(join(dir, "timings", "chapter_1.json"))).toBe(true);
  });
});

describe("loadTextState", () => {
  it("uses the current pages.json title and page count while preserving cached pages", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-cli-state-"));
    const page = { pageNo: 1, text: "キャッシュ済み本文。", sentences: [], fingerprint: "f".repeat(64) };
    writeFileSync(join(dir, "text.json"), JSON.stringify({ title: "古いタイトル", totalPages: 120, pages: [page] }));
    const info: PdfInfo = {
      path: join(dir, "source.pdf"),
      title: "新しいタイトル",
      pageCount: 90,
      writingDirection: "vertical",
      toc: [],
      pages: [{ pageNo: 1, width: 100, height: 100, isSpread: false }],
    };
    const state = await loadTextState(dir, info);
    expect(state.title).toBe("新しいタイトル");
    expect(state.totalPages).toBe(90);
    expect(state.pages).toEqual([page]);
  });
});
