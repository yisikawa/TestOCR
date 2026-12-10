import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeOcrEngine, loadOcrResult, parseDocument, saveOcrResult } from "../src/ocr.js";

const document = {
  text: "第一章 テスト\nこれは本文です。\n",
  pages: [{
    blocks: [
      { layout: { textAnchor: { textSegments: [{ startIndex: 0, endIndex: 7 }] }, confidence: 0.96, boundingPoly: { vertices: [{ x: 10, y: 20 }, { x: 110, y: 20 }, { x: 110, y: 50 }, { x: 10, y: 50 }] } }, detectedLanguages: [{ languageCode: "ja" }] },
      { layout: { textAnchor: { textSegments: [{ startIndex: 8, endIndex: 16 }] }, confidence: 0.91, boundingPoly: { vertices: [{ x: 10, y: 60 }, { x: 210, y: 60 }, { x: 210, y: 90 }, { x: 10, y: 90 }] } }, detectedLanguages: [{ languageCode: "ja" }] },
    ],
  }],
};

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
});
