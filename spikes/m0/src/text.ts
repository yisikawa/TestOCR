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

const KANA_RE = /[぀-ヿ]/;
const LATIN_RE = /[A-Za-z]/;
const CJK_RE = /[㐀-鿿々〆ヵヶ]/;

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
  return text.normalize("NFKC").replace(/https?:\/\/\S+|www\.\S+/g, "").replace(/[ \t　]+/g, " ").replace(/\n{2,}/g, "\n").trim();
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

export function chapterToDict(chapter: Chapter): Record<string, unknown> {
  return {
    idx: chapter.idx, title: chapter.title, startPage: chapter.startPage, endPage: chapter.endPage, text: chapter.text,
    sentences: chapter.sentences.map((sentence) => ({ text: sentence.text, ttsText: sentence.ttsText, language: sentence.language, paragraphIndex: sentence.paragraphIndex })),
  };
}
