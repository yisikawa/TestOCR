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
      pages: [{ pageNo: 1, width: 100, height: 100, text: "", charCount: 0, replacementRatio: 0, imageCoverage: 0, needsOcr: false, isSpread: true }],
    };
    const page = buildTextPageFromOcr(dir, info, 1, "ja");
    expect(page.text).toBe("右ページ一文。右ページ二文。\n\n左ページ一文。");
    expect(page.sentences.map((sentence) => sentence.text)).toEqual(["右ページ一文。", "右ページ二文。", "左ページ一文。"]);
  });
});
