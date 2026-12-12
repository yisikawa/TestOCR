import "dotenv/config";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { bookDir, loadConfig, type M0Config } from "./config.js";
import { defaultRunner, runDoctor } from "./doctor.js";
import { downloadFile, listPdfs, listSubfolders, normalizeDrivePath, normalizeSearch, verifyDownload, type DriveFile, type DriveFolder } from "./drive.js";
import { isFolderCacheFresh, loadFolderCache, saveFolderCache, type FolderCache } from "./folder-cache.js";
import { ANALYZE_VERSION, analyzeFingerprint, audioFingerprint, ocrFingerprint, renderFingerprint, sha256File, shortFingerprint, textFingerprint } from "./fingerprint.js";
import { analyzePdf, renderPageJpeg, renderSpreadHalves, type PdfInfo, type RenderedImage } from "./pdf.js";
import { fetchOllamaModelDigest, GlmOcrEngine, loadOcrResult, saveOcrResult, type OcrEngine } from "./ocr.js";
import { buildSentences, detectLanguage, upsertTextPage, type TextPage, type TextState } from "./text.js";
import { buildVoiceProfile, GptSovitsEngine, sentenceCacheKey, synthesizeChapter, type PageTimings, type VoiceProfile } from "./tts.js";
import { buildServer, defaultFrontendRoot, type BookSummary, type DriveSearchFile, type PlayerImage, type PlayerPage } from "./server.js";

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

async function readDrivePath(dir: string): Promise<string | undefined> {
  const drivePath = join(dir, "drive.json");
  if (!existsSync(drivePath)) return undefined;
  try {
    const drive = await readJson<{ path?: unknown }>(drivePath);
    return typeof drive.path === "string" ? drive.path : undefined;
  } catch {
    // A missing or corrupt drive.json must not prevent serving the book.
    return undefined;
  }
}
function pad(pageNo: number): string { return String(pageNo).padStart(4, "0"); }

export async function ensurePageOcr(
  config: M0Config,
  dir: string,
  info: PdfInfo,
  pageNo: number,
  force: boolean,
  engine: OcrEngine = GlmOcrEngine.fromConfig(config),
  modelDigest?: string,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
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
    signal?.throwIfAborted();
    const out = join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`);
    const name = basename(imagePaths[part]!);
    const dims = meta?.files.find((file) => file.name === name);
    const result = await engine.recognize(imagePaths[part]!, signal);
    saveOcrResult({
      ...result,
      imageWidth: dims?.width ?? result.imageWidth,
      imageHeight: dims?.height ?? result.imageHeight,
      fingerprint: fp ?? undefined,
    }, out);
    console.log(`ocr p${pageNo} part=${part} chars=${result.text.length}`);
  }
}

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

export function buildTextPageFromOcr(dir: string, info: PdfInfo, pageNo: number, fallbackLanguage: string): TextPage {
  const page = info.pages.find((item) => item.pageNo === pageNo);
  if (!page) throw new Error(`page not found in pages.json: ${pageNo}`);
  const parts = Array.from({ length: page.isSpread ? 2 : 1 }, (_, part) => part)
    .filter((part) => existsSync(join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`)));
  const texts = parts
    .map((part) => loadOcrResult(join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`)).text.trim())
    .filter(Boolean);
  const text = texts.join("\n\n");
  const language = pageLanguage(text, fallbackLanguage);
  return { pageNo, text, sentences: buildSentences(text, language) };
}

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
  signal?: AbortSignal,
): Promise<TextState> {
  await ensurePageOcr(config, dir, info, pageNo, false, engine, modelDigest, signal);
  signal?.throwIfAborted();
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

export function imagePathsForPage(dir: string, info: PdfInfo, pageNo: number): string[] | null {
  const page = info.pages.find((item) => item.pageNo === pageNo);
  if (!page) return null;
  if (!page.isSpread) return [join(dir, "tmp", `p${pad(pageNo)}.jpg`)];
  const first = info.writingDirection === "horizontal" ? "left" : "right";
  const second = first === "left" ? "right" : "left";
  return [join(dir, "tmp", `p${pad(pageNo)}_${first}.jpg`), join(dir, "tmp", `p${pad(pageNo)}_${second}.jpg`)];
}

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
  try {
    await writeFile(imageMetaPath(dir, pageNo), JSON.stringify({ fingerprint: fp, files }, null, 2));
  } catch (error) {
    console.warn(`page ${pageNo}: image sidecar write failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return rendered.map((image) => image.path);
}

export async function prepareImages(
  config: M0Config,
  dir: string,
  info: PdfInfo,
  pageNo: number,
): Promise<PlayerImage[]> {
  try {
    const imagePaths = await ensurePageImages(config, dir, info, pageNo);
    const version = shortFingerprint(renderFpFor(config, info, pageNo));
    return imagePaths.map((_path, part) => ({ part, url: `/api/pages/${pageNo}/image/${part}?v=${version}` }));
  } catch (error) {
    console.warn(`page ${pageNo}: image render failed: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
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

export function audioUrlFor(pageNo: number, fingerprint: string): string {
  return `/audio/${pageNo}.mp3?v=${shortFingerprint(fingerprint)}`;
}

function resolvePageImage(dir: string, info: PdfInfo, pageNo: number, part: number): string | null {
  const paths = imagePathsForPage(dir, info, pageNo);
  if (!paths || !Number.isInteger(part) || part < 0 || part >= paths.length) return null;
  return paths[part]!;
}

export async function loadTextState(dir: string, info: PdfInfo): Promise<TextState> {
  const path = join(dir, "text.json");
  if (!existsSync(path)) return { title: info.title, totalPages: info.pageCount, pages: [] };
  const state = await readJson<Partial<TextState>>(path);
  return {
    // pages.json is the source of truth for the book metadata: a replaced PDF
    // may change the page count even though text.json still holds cached pages.
    title: info.title,
    totalPages: info.pageCount,
    pages: Array.isArray(state.pages) ? state.pages : [],
  };
}

async function saveTextState(dir: string, state: TextState): Promise<void> {
  await writeFile(join(dir, "text.json"), JSON.stringify(state, null, 2));
}

function pageLanguage(text: string, fallback: string): string {
  const language = detectLanguage(text);
  return language === "unknown" ? fallback : language;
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

async function analyzeBook(config: M0Config, dir: string, lang: string): Promise<PdfInfo> {
  const sourcePath = join(dir, "source.pdf");
  const info = await analyzePdf(sourcePath, config, lang);
  const drivePath = join(dir, "drive.json");
  if (existsSync(drivePath)) {
    const drive = await readJson<{ name: string }>(drivePath);
    info.title = drive.name.replace(/\.pdf$/i, "");
  }
  const sourceSha256 = sha256File(sourcePath);
  info.sourceSha256 = sourceSha256;
  info.analyzeVersion = ANALYZE_VERSION;
  info.analysisFingerprint = analyzeFingerprint({
    sourceSha256,
    writingDirection: config.writingDirection,
    spreadThreshold: config.spreadThreshold,
    lang,
  });
  await writeFile(join(dir, "pages.json"), JSON.stringify(info, null, 2));
  return info;
}

async function cmdAnalyze(config: M0Config, slug: string, lang: string): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await analyzeBook(config, dir, lang);
  console.log(`pages=${info.pageCount} spreads=${info.pages.filter((page) => page.isSpread).length} toc=${info.toc.length} direction=${info.writingDirection} title=${info.title}`);
}

async function cmdOcr(config: M0Config, slug: string, pagesText: string | undefined, force: boolean, lang: string): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await ensurePagesInfo(config, dir, lang);
  const selected = pagesText ? parsePages(pagesText) : info.pages.map((page) => page.pageNo);
  const digest = await fetchOllamaModelDigest(config);
  const { failed } = await ocrPages(config, dir, info, selected, force, undefined, digest);
  if (failed > 0) process.exitCode = 1;
}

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

interface CurrentBook { slug: string; path?: string; dir: string; info: PdfInfo; state: TextState }

function slugForFile(file: DriveFile): string {
  const base = file.name
    .replace(/\.pdf$/i, "")
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "book";
  const hash = createHash("sha1").update(file.path).digest("hex").slice(0, 8);
  return `${base}-${hash}`;
}

async function cmdServe(config: M0Config, slug: string, port: number, lang: string): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await ensurePagesInfo(config, dir, lang);
  let current: CurrentBook = { slug, path: await readDrivePath(dir), dir, info, state: await loadTextState(dir, info) };
  let profile: VoiceProfile | undefined;
  let engine: GptSovitsEngine | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  async function prepare(pageNo: number, prefetch: boolean, requestedAt: number, signal: AbortSignal): Promise<PlayerPage> {
    const { dir, info } = current;
    let state = current.state;
    if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > info.pageCount) throw new Error(`page out of range: ${pageNo}`);
    signal.throwIfAborted();
    const queueWaitMs = Date.now() - requestedAt;
    const imagesStart = Date.now();
    const images = await prepareImages(config, dir, info, pageNo);
    const imagesMs = Date.now() - imagesStart;
    signal.throwIfAborted();
    const textStart = Date.now();
    state = await ensureTextPage(config, dir, info, state, pageNo, lang, undefined, undefined, signal);
    const textMs = Date.now() - textStart;
    signal.throwIfAborted();
    current.state = state;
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
    const audioCached = timings !== null;
    let ttsMs = 0;
    if (!timings) {
      signal.throwIfAborted();
      await unlink(audioPath).catch(() => undefined);
      await unlink(timingsPath).catch(() => undefined);
      engine ??= new GptSovitsEngine(config);
      const ttsStart = Date.now();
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
        signal,
      });
      ttsMs = Date.now() - ttsStart;
      timings = result.timings;
    }
    signal.throwIfAborted();
    console.log(JSON.stringify({
      event: "prepare",
      pageNo,
      prefetch,
      queueWaitMs,
      imagesMs,
      textMs,
      ttsMs,
      audioCached,
      totalMs: Date.now() - requestedAt,
    }));
    const counts = sentenceCountsByPart(dir, info, pageNo, lang);
    return {
      pageNo,
      audioUrl: audioUrlFor(pageNo, audioFp),
      durationMs: timings.durationMs,
      sentences: assignSentenceParts(timings.sentences, counts),
      images,
    };
  }

  const inFlight = new Map<number, Promise<PlayerPage>>();
  let requestSeq = 0;
  let lastUserSeq = 0;
  let latestUser: { page: number; seq: number } | null = null;
  let active: { page: number; prefetch: boolean; controller: AbortController } | null = null;

  function supersededError(): Error {
    const error = new Error("superseded");
    error.name = "SupersededError";
    return error;
  }

  function preparePage(pageNo: number, prefetch = false): Promise<PlayerPage> {
    const existing = inFlight.get(pageNo);
    if (existing) {
      if (!prefetch) {
        // Promote an in-flight prefetch for the same page instead of starting
        // a duplicate job (and make sure its completion clears the user slot).
        latestUser = { page: pageNo, seq: ++requestSeq };
        lastUserSeq = requestSeq;
        if (active?.page === pageNo) active.prefetch = false;
      }
      return existing;
    }

    const seq = ++requestSeq;
    if (!prefetch) {
      latestUser = { page: pageNo, seq };
      lastUserSeq = seq;
      // The newest user page wins: stop whatever is being prepared now so the
      // queue can move on to the requested page instead of finishing old work.
      active?.controller.abort(supersededError());
    }

    const requestedAt = Date.now();
    const controller = new AbortController();
    const start = async () => {
      if (!prefetch && latestUser?.seq !== seq) throw supersededError();
      if (prefetch && (latestUser !== null || lastUserSeq > seq)) throw supersededError();
      active = { page: pageNo, prefetch, controller };
      try {
        return await prepare(pageNo, prefetch, requestedAt, controller.signal);
      } finally {
        if (active?.controller === controller) active = null;
        if (latestUser?.page === pageNo) latestUser = null;
      }
    };
    const run = queue.then(start, start);
    inFlight.set(pageNo, run);
    const cleanup = () => {
      if (inFlight.get(pageNo) === run) inFlight.delete(pageNo);
    };
    run.then(cleanup, cleanup);
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async function searchDrive(query: string, folder?: string): Promise<DriveSearchFile[]> {
    const files = await listPdfs(config, defaultRunner, folder);
    const normalized = normalizeSearch(query);
    return files
      .filter((file) => !normalized || normalizeSearch(file.path).includes(normalized))
      .slice(0, 50)
      .map((file) => ({ path: file.path, name: file.name, size: file.size, modifiedAt: file.mtime, slug: slugForFile(file) }));
  }

  const folderCacheFile = join(config.dataDir, "drive-folders.json");
  let folderCache: FolderCache | null | undefined;
  const folderScans = new Map<string, Promise<DriveFolder[]>>();

  async function fetchSubfolders(path: string): Promise<DriveFolder[]> {
    const existing = folderScans.get(path);
    if (existing) return existing;
    const scan = listSubfolders(config, defaultRunner, path);
    folderScans.set(path, scan);
    try {
      return await scan;
    } finally {
      folderScans.delete(path);
    }
  }

  async function listFolders(path: string, refresh = false): Promise<{ path: string; parent: string | null; folders: DriveFolder[] }> {
    const normalized = normalizeDrivePath(path);
    if (folderCache === undefined) folderCache = await loadFolderCache(folderCacheFile);
    const previous = folderCache;
    // A refresh starts from an empty tree for this process, so the current
    // level is fetched again and deeper levels refill on demand.
    if (refresh) folderCache = { folders: {} };

    const entry = folderCache?.folders[normalized];
    let folders: DriveFolder[] | null = !refresh && entry && isFolderCacheFresh(entry) ? entry.folders : null;
    if (folders === null) {
      try {
        folders = await fetchSubfolders(normalized);
        folderCache ??= { folders: {} };
        folderCache.folders[normalized] = { updatedAt: Date.now(), folders };
        await saveFolderCache(folderCacheFile, folderCache);
      } catch (error) {
        // Serve a saved level if a refresh fails; only fail when there is none.
        const fallback = previous?.folders[normalized];
        if (!fallback) {
          folderCache = previous;
          throw error;
        }
        folderCache = previous;
        folders = fallback.folders;
      }
    }
    const parent = normalized === "" ? null : normalized.includes("/") ? normalized.slice(0, normalized.lastIndexOf("/")) : "";
    return { path: normalized, parent, folders };
  }

  async function selectBook(path: string): Promise<BookSummary | null> {
    // Selecting a book supersedes any page work: stop the running prepare and
    // make older queued jobs (including prefetches) skip themselves.
    active?.controller.abort(supersededError());
    latestUser = null;
    lastUserSeq = ++requestSeq;
    const requestedAt = Date.now();
    const run = queue.then(async () => {
      const queueWaitMs = Date.now() - requestedAt;
      const normalizedPath = normalizeDrivePath(path);
      const slash = normalizedPath.lastIndexOf("/");
      const dir = slash === -1 ? "" : normalizedPath.slice(0, slash);
      const listStart = Date.now();
      const files = await listPdfs(config, defaultRunner, dir);
      const listMs = Date.now() - listStart;
      const file = files.find((item) => item.path === normalizedPath);
      if (!file) return null;
      const nextSlug = slugForFile(file);
      const nextDir = bookDir(config, nextSlug);
      const dest = join(nextDir, "source.pdf");
      const downloadStart = Date.now();
      await downloadFile(config, file, dest, defaultRunner);
      const downloadMs = Date.now() - downloadStart;
      const verifyStart = Date.now();
      verifyDownload(dest, file);
      const verifyMs = Date.now() - verifyStart;
      await mkdir(nextDir, { recursive: true });
      await writeFile(join(nextDir, "drive.json"), JSON.stringify(file, null, 2));
      // ensurePagesInfo validates an existing analysis only; a newly fetched
      // book has no pages.json yet, so analyze it here (same as `analyze`).
      const analyzeStart = Date.now();
      const pagesPath = join(nextDir, "pages.json");
      const nextInfo = existsSync(pagesPath)
        ? await ensurePagesInfo(config, nextDir, lang)
        : await analyzeBook(config, nextDir, lang);
      const analyzeMs = Date.now() - analyzeStart;
      const textStart = Date.now();
      const nextState = await loadTextState(nextDir, nextInfo);
      const textMs = Date.now() - textStart;
      current = { slug: nextSlug, path: file.path, dir: nextDir, info: nextInfo, state: nextState };
      console.log(JSON.stringify({
        event: "select",
        path: file.path,
        slug: current.slug,
        queueWaitMs,
        listMs,
        downloadMs,
        verifyMs,
        analyzeMs,
        textMs,
        totalMs: Date.now() - requestedAt,
      }));
      return { slug: current.slug, path: current.path, title: current.state.title, totalPages: current.info.pageCount };
    });
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  let https: { key: string; cert: string } | undefined;
  if (config.tlsCertPath || config.tlsKeyPath) {
    if (!config.tlsCertPath || !config.tlsKeyPath) throw new Error("M0_TLS_CERT と M0_TLS_KEY は両方設定してください");
    if (!existsSync(config.tlsCertPath)) throw new Error(`TLS 証明書が見つかりません: ${config.tlsCertPath}`);
    if (!existsSync(config.tlsKeyPath)) throw new Error(`TLS 秘密鍵が見つかりません: ${config.tlsKeyPath}`);
    https = { key: readFileSync(config.tlsKeyPath, "utf8"), cert: readFileSync(config.tlsCertPath, "utf8") };
  }
  const host = https ? config.serveHost : "127.0.0.1";
  const frontendRoot = defaultFrontendRoot();
  if (!existsSync(frontendRoot)) throw new Error("frontend/dist が見つかりません。frontend で npm run build を実行してください");
  const app = buildServer({
    getBook: () => ({ slug: current.slug, path: current.path, title: current.state.title, totalPages: current.info.pageCount }),
    getAudioDir: () => join(current.dir, "audio"),
    resolvePageImage: (pageNo, part) => resolvePageImage(current.dir, current.info, pageNo, part),
    preparePage,
    searchDrive,
    listDriveFolders: listFolders,
    selectBook,
    frontendRoot,
    https,
  });
  await gcCaches(config, current.dir, current.info, current.state);
  await app.listen({ host, port });
  console.log(`listening on ${https ? "https" : "http"}://${host}:${port} title=${current.state.title} totalPages=${current.info.pageCount}`);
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
    case "analyze": await cmdAnalyze(config, slug, values.lang); return;
    case "ocr": await cmdOcr(config, slug, values.pages, values.force, values.lang); return;
    case "text": await cmdText(config, slug, Number(values.page), values.lang); return;
    case "tts": await cmdTts(config, slug, Number(values.page), values.lang); return;
    case "serve": await cmdServe(config, slug, Number(values.port), values.lang); return;
    default: throw new Error(`unknown command: ${command ?? "(none)"}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
