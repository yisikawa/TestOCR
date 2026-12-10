import type { OcrBlock } from "./ocr.js";

export interface PageContent {
  pageNo: number;
  part: number;
  text: string;
  blocks: OcrBlock[];
  width: number;
  height: number;
  fromOcr: boolean;
}

export interface Sentence {
  text: string;
  ttsText: string;
  language: string;
  paragraphIndex: number;
}

export interface Chapter {
  idx: number;
  title: string;
  startPage: number;
  endPage: number;
  text: string;
  sentences: Sentence[];
}

const PAGE_NUMBER_RE = /^\s*[-–—]?\s*[0-9０-９ivxlcdmIVXLCDM]+\s*[-–—]?\s*$/;
const FURIGANA_RE = /([\u3400-\u9fff々〆ヵヶ]+)[（(]([ぁ-ゖァ-ヺー]{1,12})[）)]/g;
const KANA_RE = /[\u3040-\u30ff]/;
const LATIN_RE = /[A-Za-z]/;
const CJK_RE = /[\u3400-\u9fff々〆ヵヶ]/;
const KANA_ONLY_RE = /^[ぁ-ゖァ-ヺー、。！？「」『』（）()\s]+$/;

export function normalizeMatch(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
}

export function removeFurigana(text: string): string {
  return text.replace(FURIGANA_RE, (_match, base: string) => base);
}

export function stripPageNumbers(text: string): string {
  return text.split(/\r?\n/).filter((line) => !PAGE_NUMBER_RE.test(line)).join("\n");
}

export function normalizeBody(text: string): string {
  return text.replace(/[ \t\u3000]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function blockHeight(block: OcrBlock): number {
  return Math.max(0, block.bbox[3] - block.bbox[1]);
}

function isKanaOnly(text: string): boolean {
  return KANA_ONLY_RE.test(text.trim());
}

function hasKanji(text: string): boolean {
  return CJK_RE.test(text);
}

function adjacent(ruby: OcrBlock, textBlock: OcrBlock): boolean {
  const overlapX = ruby.bbox[2] > textBlock.bbox[0] && ruby.bbox[0] < textBlock.bbox[2];
  const gap = Math.max(0, textBlock.bbox[1] - ruby.bbox[3], ruby.bbox[1] - textBlock.bbox[3]);
  return overlapX && gap <= Math.max(1, textBlock.bbox[3] - textBlock.bbox[1]) * 0.6;
}

export function dropRubyBlocks(blocks: OcrBlock[]): OcrBlock[] {
  const heights = blocks.filter((block) => blockHeight(block) > 0 && block.text.trim().length >= 5).map(blockHeight).sort((a, b) => a - b);
  if (heights.length < 3) return blocks;
  const median = heights[Math.floor(heights.length / 2)]!;
  return blocks.filter((block) => {
    const isRuby = blockHeight(block) > 0 && blockHeight(block) < median * 0.6 && isKanaOnly(block.text) &&
      blocks.some((other) => other !== block && hasKanji(other.text) && blockHeight(other) >= median * 0.8 && adjacent(block, other));
    return !isRuby;
  });
}

export function findMarginalRepeats(contents: PageContent[], marginRatio = 0.1, repeatRatio = 0.3, minPages = 3): Set<string> {
  const usable = contents.filter((content) => content.blocks.length > 0 && content.height > 0);
  if (usable.length < minPages) return new Set();
  const counts = new Map<string, number>();
  for (const content of usable) {
    const seen = new Set<string>();
    for (const block of content.blocks) {
      const top = block.bbox[3] <= content.height * marginRatio;
      const bottom = block.bbox[1] >= content.height * (1 - marginRatio);
      if (top || bottom) seen.add(normalizeMatch(block.text));
    }
    for (const key of seen) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const threshold = Math.max(2, Math.ceil(usable.length * repeatRatio));
  return new Set([...counts].filter(([, count]) => count >= threshold).map(([key]) => key));
}

export function cleanContents(contents: PageContent[]): Record<number, string> {
  const repeats = findMarginalRepeats(contents);
  const byPage = new Map<number, Array<[number, string]>>();
  for (const content of contents) {
    let blocks = content.blocks.filter((block) => !repeats.has(normalizeMatch(block.text)));
    blocks = dropRubyBlocks(blocks);
    let text = blocks.length > 0 ? blocks.map((block) => block.text.trim()).filter(Boolean).join("\n\n") : content.text;
    text = normalizeBody(removeFurigana(stripPageNumbers(text)));
    const parts = byPage.get(content.pageNo) ?? [];
    parts.push([content.part, text]);
    byPage.set(content.pageNo, parts);
  }
  return Object.fromEntries([...byPage].sort(([a], [b]) => a - b).map(([page, parts]) => [page, parts.sort(([a], [b]) => a - b).map(([, text]) => text).join("\n\n")]));
}

export function detectLanguage(text: string): string {
  if (KANA_RE.test(text)) return "ja";
  if (LATIN_RE.test(text) && !CJK_RE.test(text)) return "en";
  if (CJK_RE.test(text)) return "ja";
  return "unknown";
}

export function splitSentencesJa(text: string): string[] {
  const sentences: string[] = [];
  let buffer = "";
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    buffer += char;
    if ("「『（(【".includes(char)) depth += 1;
    else if ("」』）】)".includes(char)) {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && index > 0 && "。！？!?".includes(text[index - 1]!)) { sentences.push(buffer.trim()); buffer = ""; }
    } else if (depth === 0 && "。！？!?".includes(char)) {
      let next = index + 1;
      while (next < text.length && "」』）】)".includes(text[next]!)) buffer += text[next++];
      sentences.push(buffer.trim());
      buffer = "";
      index = next - 1;
    }
  }
  if (buffer.trim()) sentences.push(buffer.trim());
  return sentences.filter(Boolean);
}

const ABBREVIATIONS = new Set(["Mr.", "Mrs.", "Ms.", "Dr.", "Prof.", "St.", "Jr.", "Sr.", "vs.", "etc.", "e.g.", "i.e."]);

export function splitSentencesEn(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?]+["'”’]?(?=\s|$)/g)) {
    const punctuation = match[0];
    const before = text.slice(start, match.index);
    const token = `${before.trim().split(/\s+/).at(-1) ?? ""}${punctuation}`;
    if (punctuation.startsWith(".") && ABBREVIATIONS.has(token)) continue;
    let next = (match.index ?? 0) + punctuation.length;
    while (next < text.length && /\s/.test(text[next]!)) next += 1;
    const nextChar = text[next] ?? "";
    if (next >= text.length || /[A-Z0-9"'“‘(\[]/.test(nextChar)) {
      const sentence = text.slice(start, (match.index ?? 0) + punctuation.length).trim();
      if (sentence) sentences.push(sentence);
      start = next;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

function hardCapChunk(chunk: string, limit: number, language: string): string[] {
  const chunks: string[] = [];
  let rest = chunk;
  while (rest.length > limit) {
    let splitAt = limit;
    if (language === "en") {
      const space = rest.lastIndexOf(" ", limit);
      if (space > limit / 2) splitAt = space;
    }
    const head = rest.slice(0, splitAt);
    if (head.trim()) chunks.push(head.trim());
    rest = language === "en" ? rest.slice(splitAt).replace(/^ +/, "") : rest.slice(splitAt);
  }
  if (rest.trim()) chunks.push(rest.trim());
  return chunks;
}

export function splitLongSentence(sentence: string, language: string): string[] {
  const limit = language === "en" ? 500 : 300;
  if (sentence.length <= limit) return [sentence];
  const chunks: string[] = [];
  let current = "";
  for (const part of sentence.split(/(?<=[、,])/)) {
    if (current && current.length + part.length > limit) { chunks.push(current); current = part; } else current += part;
  }
  if (current) chunks.push(current);
  return chunks.flatMap((chunk) => hardCapChunk(chunk, limit, language)).map((chunk) => chunk.trim()).filter(Boolean);
}

export function normalizeTtsText(text: string): string {
  return text.normalize("NFKC").replace(/https?:\/\/\S+|www\.\S+/g, "").replace(/[ \t\u3000]+/g, " ").replace(/\n{2,}/g, "\n").trim();
}

function joinPages(pageTexts: Record<number, string>, start: number, end: number): string {
  const parts: string[] = [];
  for (let page = start; page <= end; page += 1) if (pageTexts[page] !== undefined) parts.push(pageTexts[page]!);
  return parts.join("\n\n").trim();
}

function lastPageOf(pageTexts: Record<number, string>): number {
  return Math.max(...Object.keys(pageTexts).map(Number));
}

function toChapters(entries: Array<{ page: number; title: string }>, pageTexts: Record<number, string>): Chapter[] {
  if (entries.length === 0) return [];
  const lastPage = lastPageOf(pageTexts);
  return entries.map((entry, index) => {
    const next = entries[index + 1];
    const end = next ? Math.max(entry.page, next.page - 1) : lastPage;
    return { idx: index, title: entry.title.trim(), startPage: entry.page, endPage: end, text: joinPages(pageTexts, entry.page, end), sentences: [] };
  });
}

function fromToc(toc: Array<{ level: number; title: string; page: number }>, pageTexts: Record<number, string>): Chapter[] {
  const entries = toc.filter((item) => item.page > 0 && item.level === 1);
  const selected = entries.length > 0 ? entries : toc.filter((item) => item.page > 0);
  if (selected.length === 0) return [];
  selected.sort((a, b) => a.page - b.page);
  return toChapters(selected, pageTexts);
}

const HEADING_PATTERNS = [/^第[0-9０-９一二三四五六七八九十百千]+[章節部話].{0,40}$/, /^(序章|終章|プロローグ|エピローグ|あとがき|まえがき).{0,40}$/, /^(Chapter|CHAPTER|Part|PART)\s+[0-9０-９IVXLCDM]+.*$/];
const HEADING_SENTENCE_RE = /[、。,.!?！？]/;
const HEADING_MAX_LENGTH = 30;

function isHeadingCandidate(title: string): boolean {
  if (title.length > HEADING_MAX_LENGTH || HEADING_SENTENCE_RE.test(title)) return false;
  return HEADING_PATTERNS.some((pattern) => pattern.test(title));
}

function fromHeadings(pageTexts: Record<number, string>): Chapter[] {
  const hits: Array<{ page: number; title: string }> = [];
  const seen = new Set<string>();
  for (const page of Object.keys(pageTexts).map(Number).sort((a, b) => a - b)) {
    for (const line of pageTexts[page]!.split(/\r?\n/)) {
      const title = line.trim();
      if (!title || !isHeadingCandidate(title)) continue;
      const key = normalizeMatch(title);
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({ page, title });
      break;
    }
  }
  if (hits.length === 0) return [];
  return toChapters(hits, pageTexts);
}

function byLength(pageTexts: Record<number, string>, fallbackChars: number): Chapter[] {
  const chapters: Chapter[] = [];
  let buffer: string[] = [];
  let start: number | null = null;
  let chars = 0;
  for (const page of Object.keys(pageTexts).map(Number).sort((a, b) => a - b)) {
    if (start === null) start = page;
    buffer.push(pageTexts[page]!);
    chars += pageTexts[page]!.length;
    if (chars >= fallbackChars) {
      chapters.push({ idx: chapters.length, title: `Part ${chapters.length + 1}`, startPage: start, endPage: page, text: buffer.join("\n\n").trim(), sentences: [] });
      buffer = []; start = null; chars = 0;
    }
  }
  if (buffer.length > 0 && start !== null) chapters.push({ idx: chapters.length, title: `Part ${chapters.length + 1}`, startPage: start, endPage: lastPageOf(pageTexts), text: buffer.join("\n\n").trim(), sentences: [] });
  return chapters;
}

function mergeShort(chapters: Chapter[], minChars = 1000): Chapter[] {
  const merged: Chapter[] = [];
  for (const chapter of chapters) {
    if (merged.length > 0 && chapter.text.length < minChars) {
      const previous = merged[merged.length - 1]!;
      previous.endPage = chapter.endPage;
      previous.text = `${previous.text}\n\n${chapter.text}`.trim();
    } else merged.push({ ...chapter });
  }
  return merged.map((chapter, index) => ({ ...chapter, idx: index }));
}

export function detectChapters(toc: Array<{ level: number; title: string; page: number }>, pageTexts: Record<number, string>, fallbackChars = 8000): Chapter[] {
  const tocChapters = fromToc(toc, pageTexts);
  if (tocChapters.length > 0) return mergeShort(tocChapters);
  const headingChapters = fromHeadings(pageTexts);
  if (headingChapters.length > 0) return mergeShort(headingChapters);
  return byLength(pageTexts, fallbackChars);
}

export function buildSentences(text: string, defaultLanguage: string): Sentence[] {
  const sentences: Sentence[] = [];
  text.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean).forEach((paragraph, paragraphIndex) => {
    let language = detectLanguage(paragraph);
    if (language === "unknown") language = defaultLanguage === "mixed" ? "ja" : defaultLanguage;
    const raw = language === "ja" ? splitSentencesJa(paragraph) : splitSentencesEn(paragraph);
    for (const sentence of raw) {
      for (const chunk of splitLongSentence(sentence, language)) {
        const ttsText = normalizeTtsText(chunk);
        if (!/[\p{L}\p{N}]/u.test(ttsText)) continue;
        if (ttsText) sentences.push({ text: chunk, ttsText, language, paragraphIndex });
      }
    }
  });
  return sentences;
}

export function buildChapters(toc: Array<{ level: number; title: string; page: number }>, pageTexts: Record<number, string>, language: string, fallbackChars = 8000): Chapter[] {
  return detectChapters(toc, pageTexts, fallbackChars).map((chapter) => ({ ...chapter, sentences: buildSentences(chapter.text, language) }));
}

export function chapterToDict(chapter: Chapter): Record<string, unknown> {
  return {
    idx: chapter.idx, title: chapter.title, startPage: chapter.startPage, endPage: chapter.endPage, text: chapter.text,
    sentences: chapter.sentences.map((sentence) => ({ text: sentence.text, ttsText: sentence.ttsText, language: sentence.language, paragraphIndex: sentence.paragraphIndex })),
  };
}
