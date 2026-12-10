import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { analyzePdf, renderPageJpeg, renderSpreadHalves } from "../src/pdf.js";

async function makeTextPdf(path: string, size: [number, number] = [595, 842]) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage(size);
  page.drawText("This is a text layer page with enough characters for detection.", { x: 72, y: 700, size: 14 });
  writeFileSync(path, await pdf.save());
}

async function makeImagePdf(path: string) {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z0GQAAAAASUVORK5CYII=", "base64");
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const image = await pdf.embedPng(png);
  page.drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
  writeFileSync(path, await pdf.save());
}

describe("pdf", () => {
  it("detects a text layer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-pdf-"));
    const path = join(dir, "text.pdf");
    await makeTextPdf(path);
    const page = (await analyzePdf(path)).pages[0];
    expect(page?.charCount).toBeGreaterThanOrEqual(40);
    expect(page?.needsOcr).toBe(false);
  });

  it("detects an image-only page", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-pdf-"));
    const path = join(dir, "image.pdf");
    await makeImagePdf(path);
    const page = (await analyzePdf(path)).pages[0];
    expect(page?.charCount).toBe(0);
    expect(page?.imageCoverage).toBeGreaterThan(0.5);
    expect(page?.needsOcr).toBe(true);
  });

  it("detects a spread and renders halves", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-pdf-"));
    const path = join(dir, "spread.pdf");
    await makeTextPdf(path, [842, 595]);
    const info = await analyzePdf(path);
    expect(info.pages[0]?.isSpread).toBe(true);
    const full = await renderPageJpeg(path, 1, join(dir, "p1.jpg"), 150);
    expect(full.width).toBeGreaterThan(0);
    const halves = await renderSpreadHalves(path, 1, dir, 150, "right-to-left");
    expect(halves).toHaveLength(2);
    expect(halves[0]?.path).toContain("right");
  });
});
