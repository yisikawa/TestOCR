import { readFileSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname } from "node:path";
import * as mupdf from "mupdf";
import type { M0Config, WritingDirection } from "./config.js";

export interface PdfPageInfo {
  pageNo: number;
  width: number;
  height: number;
  text: string;
  charCount: number;
  replacementRatio: number;
  imageCoverage: number;
  needsOcr: boolean;
  isSpread: boolean;
}

export interface PdfInfo {
  path: string;
  title: string;
  pageCount: number;
  toc: Array<{ level: number; title: string; page: number }>;
  writingDirection: WritingDirection;
  pages: PdfPageInfo[];
}

export interface RenderedImage { path: string; width: number; height: number }

interface BlockJson {
  type?: string;
  bbox?: { x: number; y: number; w: number; h: number };
  lines?: Array<{ text?: string }>;
}

interface OutlineEntry {
  title?: string;
  page?: number;
  down?: OutlineEntry[];
}

function textStats(text: string): { charCount: number; replacementRatio: number } {
  const chars = [...text].filter((char) => !/\s/.test(char));
  if (chars.length === 0) return { charCount: 0, replacementRatio: 0 };
  const bad = chars.filter((char) => char === "�" || (char.codePointAt(0) ?? 0) < 32).length;
  return { charCount: chars.length, replacementRatio: bad / chars.length };
}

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

function pageJson(page: mupdf.Page): { text: string; imageCoverage: number; width: number; height: number } {
  const bounds = page.getBounds();
  const width = bounds[2] - bounds[0];
  const height = bounds[3] - bounds[1];
  const stext = page.toStructuredText("preserve-images");
  try {
    const json = JSON.parse(stext.asJSON()) as { blocks?: BlockJson[] };
    const blocks = json.blocks ?? [];
    const text = blocks.filter((block) => block.type !== "image").flatMap((block) => block.lines ?? []).map((line) => line.text ?? "").join("\n");
    const imageArea = blocks.filter((block) => block.type === "image" && block.bbox).reduce((sum, block) => sum + block.bbox!.w * block.bbox!.h, 0);
    return { text, imageCoverage: width * height > 0 ? Math.min(1, imageArea / (width * height)) : 0, width, height };
  } finally {
    stext.destroy();
  }
}

function flattenOutline(items: OutlineEntry[], level = 1): Array<{ level: number; title: string; page: number }> {
  const result: Array<{ level: number; title: string; page: number }> = [];
  for (const item of items) {
    result.push({ level, title: item.title ?? "", page: Number(item.page ?? 0) + 1 });
    if (item.down && item.down.length > 0) result.push(...flattenOutline(item.down, level + 1));
  }
  return result;
}

function openPdf(path: string): mupdf.Document {
  const doc = mupdf.Document.openDocument(readFileSync(path), "application/pdf");
  try {
    if (doc.needsPassword()) throw new Error(`encrypted PDF: ${path}`);
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}

async function withPdfPage<T>(doc: mupdf.Document, pageIndex: number, fn: (page: mupdf.PDFPage) => T | Promise<T>): Promise<T> {
  const page = doc.loadPage(pageIndex) as mupdf.PDFPage;
  try {
    return await fn(page);
  } finally {
    page.destroy();
  }
}

async function writePixmapJpeg(page: mupdf.PDFPage, outPath: string, dpi: number, quality: number): Promise<RenderedImage> {
  const pixmap = page.toPixmap(mupdf.Matrix.scale(dpi / 72, dpi / 72), mupdf.ColorSpace.DeviceRGB, false);
  try {
    await mkdir(dirname(outPath), { recursive: true });
    writeFileSync(outPath, pixmap.asJPEG(quality));
    return { path: outPath, width: pixmap.getWidth(), height: pixmap.getHeight() };
  } finally {
    pixmap.destroy();
  }
}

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
    for (let index = 0; index < pageCount; index += 1) {
      const info = await withPdfPage(doc, index, (page) => pageJson(page));
      const stats = textStats(info.text);
      const needsOcr = stats.charCount < (config?.textLayerMinChars ?? 40) || stats.replacementRatio > 0.05 || (info.imageCoverage >= 0.5 && stats.charCount < 20);
      pages.push({
        pageNo: index + 1, width: info.width, height: info.height, text: info.text,
        charCount: stats.charCount, replacementRatio: stats.replacementRatio, imageCoverage: info.imageCoverage,
        needsOcr, isSpread: info.height > 0 && info.width / info.height > (config?.spreadThreshold ?? 1.15),
      });
    }
    const outline = (doc.loadOutline() ?? []) as OutlineEntry[];
    return {
      path, title: basename(path, ".pdf"), pageCount,
      toc: flattenOutline(outline),
      writingDirection,
      pages,
    };
  } finally {
    doc.destroy();
  }
}

export async function renderPageJpeg(pdfPath: string, pageNo: number, outPath: string, dpi: number, quality = 90): Promise<RenderedImage> {
  const doc = openPdf(pdfPath);
  try {
    return await withPdfPage(doc, pageNo - 1, (page) => writePixmapJpeg(page, outPath, dpi, quality));
  } finally {
    doc.destroy();
  }
}

export async function renderSpreadHalves(pdfPath: string, pageNo: number, outDir: string, dpi: number, order: "right-to-left" | "left-to-right", quality = 90): Promise<RenderedImage[]> {
  const doc = openPdf(pdfPath);
  try {
    return await withPdfPage(doc, pageNo - 1, async (page) => {
      const bounds = page.getBounds();
      try {
        const mid = (bounds[0] + bounds[2]) / 2;
        const left: mupdf.Rect = [bounds[0], bounds[1], mid, bounds[3]];
        const right: mupdf.Rect = [mid, bounds[1], bounds[2], bounds[3]];
        const halves: Array<[string, mupdf.Rect]> = order === "right-to-left" ? [["right", right], ["left", left]] : [["left", left], ["right", right]];
        const result: RenderedImage[] = [];
        for (const [name, box] of halves) {
          page.setPageBox("CropBox", box);
          const out = `${outDir}/p${String(pageNo).padStart(4, "0")}_${name}.jpg`;
          result.push(await writePixmapJpeg(page, out, dpi, quality));
        }
        return result;
      } finally {
        page.setPageBox("CropBox", bounds);
      }
    });
  } finally {
    doc.destroy();
  }
}
