import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { bookDir, loadConfig, type M0Config } from "./config.js";
import { defaultRunner, runDoctor } from "./doctor.js";
import { downloadFile, listPdfs, normalizeSearch, verifyDownload } from "./drive.js";
import { analyzePdf, renderPageJpeg, renderSpreadHalves, type PdfInfo, type RenderedImage } from "./pdf.js";
import { DocumentAiEngine, loadOcrResult, saveOcrResult } from "./ocr.js";
import { detectLanguage, type PageContent } from "./text.js";
import { buildPagesFromFormattedPages, formatPagesWithOllama } from "./llm.js";
import { buildVoiceProfile, GptSovitsEngine, synthesizeChapter } from "./tts.js";
import { buildServer, type BookPayload, type PlayerPage } from "./server.js";

export function parsePages(value: string): number[] {
  const pages = new Set<number>();
  for (const part of value.split(",")) {
    if (!part.trim()) continue;
    if (part.includes("-")) {
      const [startText, endText] = part.split("-", 2);
      const start = Number(startText), end = Number(endText);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start <= 0 || end < start) throw new Error(`invalid page range: ${part}`);
      for (let page = start; page <= end; page += 1) pages.add(page);
    } else {
      const page = Number(part);
      if (!Number.isInteger(page) || page <= 0) throw new Error(`invalid page: ${part}`);
      pages.add(page);
    }
  }
  if (pages.size === 0) throw new Error("no pages selected");
  return [...pages].sort((a, b) => a - b);
}

async function readJson<T>(path: string): Promise<T> { return JSON.parse(await readFile(path, "utf8")) as T; }
function pad(pageNo: number): string { return String(pageNo).padStart(4, "0"); }

async function loadPageContents(config: M0Config, slug: string): Promise<PageContent[]> {
  const dir = bookDir(config, slug);
  const info = await readJson<PdfInfo>(join(dir, "pages.json"));
  const contents: PageContent[] = [];
  for (const page of info.pages) {
    const parts = [0, 1].filter((part) => existsSync(join(dir, "ocr", `p${pad(page.pageNo)}_${part}.json.gz`)));
    if (parts.length > 0) {
      for (const part of parts) {
        const result = loadOcrResult(join(dir, "ocr", `p${pad(page.pageNo)}_${part}.json.gz`));
        contents.push({ pageNo: page.pageNo, part, text: result.text, blocks: result.blocks, width: result.imageWidth, height: result.imageHeight, fromOcr: true });
      }
    } else {
      contents.push({ pageNo: page.pageNo, part: 0, text: page.text, blocks: [], width: 0, height: 0, fromOcr: false });
    }
  }
  return contents;
}

async function cmdDoctor(config: M0Config): Promise<void> {
  for (const check of await runDoctor(config)) console.log(`[${check.ok ? "OK" : "NG"}] ${check.name}: ${check.detail}`);
}

async function cmdList(config: M0Config, query: string): Promise<void> {
  const files = await listPdfs(config, defaultRunner);
  const filtered = query ? files.filter((file) => normalizeSearch(file.path).includes(normalizeSearch(query))) : files;
  for (const file of filtered) console.log(`${file.path}\t${file.size}\t${file.mtime}`);
  console.log(`${filtered.length} file(s)`);
}

async function cmdFetch(config: M0Config, drivePath: string, slug: string): Promise<void> {
  const files = await listPdfs(config, defaultRunner);
  const file = files.find((item) => item.path === drivePath);
  if (!file) throw new Error(`not found in Drive list: ${drivePath}`);
  const dir = bookDir(config, slug);
  const dest = join(dir, "source.pdf");
  await downloadFile(config, file, dest, defaultRunner);
  verifyDownload(dest, file);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "drive.json"), JSON.stringify(file, null, 2));
  console.log(`downloaded ${file.path} -> ${dest}`);
}

async function cmdAnalyze(config: M0Config, slug: string): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await analyzePdf(join(dir, "source.pdf"), config);
  await writeFile(join(dir, "pages.json"), JSON.stringify(info, null, 2));
  console.log(`pages=${info.pageCount} needsOcr=${info.pages.filter((page) => page.needsOcr).length} toc=${info.toc.length}`);
}

async function cmdOcr(config: M0Config, slug: string, pagesText: string | undefined, lang: string, force: boolean): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await readJson<PdfInfo>(join(dir, "pages.json"));
  const selected = pagesText ? parsePages(pagesText) : info.pages.filter((page) => page.needsOcr).map((page) => page.pageNo);
  const engine = DocumentAiEngine.fromConfig(config);
  for (const pageNo of selected) {
    const page = info.pages.find((item) => item.pageNo === pageNo);
    if (!page) continue;
    const images: RenderedImage[] = page.isSpread
      ? await renderSpreadHalves(join(dir, "source.pdf"), pageNo, join(dir, "tmp"), config.ocrDpi, lang === "ja" ? "right-to-left" : "left-to-right", config.ocrJpegQuality)
      : [await renderPageJpeg(join(dir, "source.pdf"), pageNo, join(dir, "tmp", `p${pad(pageNo)}.jpg`), config.ocrDpi, config.ocrJpegQuality)];
    for (let part = 0; part < images.length; part += 1) {
      const out = join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`);
      if (existsSync(out) && !force) continue;
      const result = await engine.recognize(images[part]!.path);
      saveOcrResult({ ...result, imageWidth: images[part]!.width, imageHeight: images[part]!.height }, out);
      console.log(`ocr p${pageNo} part=${part} chars=${result.text.length}`);
    }
  }
}

async function cmdText(config: M0Config, slug: string, lang: string): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await readJson<PdfInfo>(join(dir, "pages.json"));
  const formatted = await formatPagesWithOllama(await loadPageContents(config, slug), config);
  const language = lang === "auto" ? detectLanguage(formatted.map((page) => page.text).join("\n")) : lang;
  const pages = buildPagesFromFormattedPages(formatted, language);
  await writeFile(join(dir, "text.json"), JSON.stringify({ title: info.title, language, totalPages: info.pageCount, pages }, null, 2));
  console.log(`title=${info.title} language=${language} pages=${pages.length}/${info.pageCount}`);
  for (const page of pages) console.log(`page=${page.pageNo} chars=${page.text.length} sentences=${page.sentences.length}`);
}

async function cmdTts(config: M0Config, slug: string, pageNo: number): Promise<void> {
  if (!Number.isInteger(pageNo) || pageNo <= 0) throw new Error(`invalid page: ${pageNo}`);
  const dir = bookDir(config, slug);
  const payload = await readJson<{ pages: Array<Record<string, unknown>> }>(join(dir, "text.json"));
  const raw = payload.pages.find((page) => Number(page.pageNo) === pageNo);
  if (!raw) throw new Error(`page not found: ${pageNo}`);
  const sentences = (raw.sentences as Array<{ text: string; ttsText: string; language: string; paragraphIndex: number }>).map((sentence) => ({ ...sentence }));
  const profile = buildVoiceProfile(config);
  const engine = new GptSovitsEngine(config);
  const result = await synthesizeChapter({
    chapterIdx: pageNo, sentences, config, profile, engine,
    cacheDir: join(dir, "tts_cache"), audioDir: join(dir, "audio"), timingsDir: join(dir, "timings"),
  });
  console.log(`audio=${result.audioPath} durationMs=${result.durationMs} sentences=${sentences.length}`);
}

async function cmdServe(config: M0Config, slug: string, port: number): Promise<void> {
  const dir = bookDir(config, slug);
  const payload = await readJson<{ title: string; totalPages: number; pages: Array<Record<string, unknown>> }>(join(dir, "text.json"));
  const pages: PlayerPage[] = [];
  for (const page of payload.pages) {
    const pageNo = Number(page.pageNo);
    if (!Number.isInteger(pageNo)) continue;
    const audioPath = join(dir, "audio", `chapter_${pageNo}.mp3`);
    const timingsPath = join(dir, "timings", `chapter_${pageNo}.json`);
    if (!existsSync(audioPath) || !existsSync(timingsPath)) continue;
    const timings = await readJson<{ sentences: Array<{ text: string; startMs: number; endMs: number }>; durationMs: number }>(timingsPath);
    pages.push({ pageNo, audioUrl: `/audio/${pageNo}.mp3`, durationMs: timings.durationMs, sentences: timings.sentences });
  }
  if (pages.length === 0) throw new Error("no page audio; run tts first");
  pages.sort((a, b) => a.pageNo - b.pageNo);
  const book: BookPayload = { title: payload.title, totalPages: payload.totalPages, pages };
  const app = buildServer({ audioDir: join(dir, "audio"), book });
  await app.listen({ host: "127.0.0.1", port });
  console.log(`listening on http://127.0.0.1:${port} (${pages.length}/${payload.totalPages} pages with audio)`);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      query: { type: "string", default: "" }, path: { type: "string" }, slug: { type: "string" },
      pages: { type: "string" }, lang: { type: "string", default: "ja" }, page: { type: "string", default: "1" },
      port: { type: "string", default: "8000" }, force: { type: "boolean", default: false },
    },
  });
  const command = positionals[0];
  const config = loadConfig();
  const slug = values.slug ?? "";
  switch (command) {
    case "doctor": await cmdDoctor(config); return;
    case "list": await cmdList(config, values.query); return;
    case "fetch": await cmdFetch(config, values.path ?? "", slug); return;
    case "analyze": await cmdAnalyze(config, slug); return;
    case "ocr": await cmdOcr(config, slug, values.pages, values.lang, values.force); return;
    case "text": await cmdText(config, slug, values.lang); return;
    case "tts": await cmdTts(config, slug, Number(values.page)); return;
    case "serve": await cmdServe(config, slug, Number(values.port)); return;
    default: throw new Error(`unknown command: ${command ?? "(none)"}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
