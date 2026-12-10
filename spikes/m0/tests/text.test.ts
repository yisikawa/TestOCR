import { describe, expect, it } from "vitest";
import { buildChapters, buildSentences, cleanContents, detectChapters, detectLanguage, removeFurigana, splitLongSentence, splitSentencesEn, splitSentencesJa, type PageContent } from "../src/text.js";

describe("text", () => {
  it("removes furigana", () => {
    expect(removeFurigana("吾輩（わがはい）は猫である。")).toBe("吾輩は猫である。");
  });

  it("splits Japanese and English sentences", () => {
    expect(splitSentencesJa("彼は「本当？」と言った。次だ。")).toEqual(["彼は「本当？」", "と言った。", "次だ。"]);
    expect(splitSentencesEn('Mr. Smith went home. He said, "Hello." Then left.')).toEqual(["Mr. Smith went home.", 'He said, "Hello."', "Then left."]);
  });

  it("detects languages", () => {
    expect(detectLanguage("これは日本語です。")).toBe("ja");
    expect(detectLanguage("Hello world")).toBe("en");
    expect(detectLanguage("日本語 English")).toBe("ja");
  });

  it("cleans repeated headers and joins parts", () => {
    const page = (pageNo: number, text: string): PageContent => ({ pageNo, part: 0, text: "", blocks: [{ text: "同じ柱", bbox: [0, 0, 100, 10], confidence: 1 }, { text, bbox: [0, 100, 100, 120], confidence: 1 }], width: 400, height: 1000, fromOcr: true });
    const cleaned = cleanContents([page(1, "本文1"), page(2, "本文2"), page(3, "本文3")]);
    expect(cleaned[1]).toBe("本文1");
    expect(cleaned[2]).toBe("本文2");
  });

  it("detects TOC chapters and builds sentences", () => {
    const chapters = detectChapters(
      [{ level: 1, title: "第一章", page: 1 }, { level: 1, title: "第二章", page: 3 }],
      { 1: "第一章の本文" + "あ".repeat(600), 2: "続き" + "い".repeat(600), 3: "第二章の本文" + "う".repeat(600), 4: "続き2" + "え".repeat(600) }
    );
    expect(chapters.map((chapter) => [chapter.title, chapter.startPage, chapter.endPage])).toEqual([["第一章", 1, 2], ["第二章", 3, 4]]);
    const built = buildChapters([], { 1: "第一章 はじめに\n" + "あ".repeat(1200) + "。二文目です。" }, "ja");
    expect(built[0]?.sentences.length).toBeGreaterThan(0);
  });

  it("hard-caps long sentences without commas", () => {
    const ja = "あ".repeat(689) + "。";
    const jaChunks = splitLongSentence(ja, "ja");
    expect(jaChunks.every((chunk) => chunk.length <= 300)).toBe(true);
    expect(jaChunks.every((chunk) => chunk.length > 0)).toBe(true);
    expect(jaChunks.join("")).toBe(ja);

    const en = "word ".repeat(130);
    const enChunks = splitLongSentence(en, "en");
    expect(enChunks.every((chunk) => chunk.length <= 500)).toBe(true);
    expect(enChunks.every((chunk) => chunk.length > 0)).toBe(true);
  });

  it("dedupes running headings and ignores sentence-like heading candidates", () => {
    const body = "本文".repeat(600);
    const pageTexts = {
      1: `第1章\n${body}`,
      2: `第1章\n${body}`,
      3: `第1章\n${body}`,
      4: `第2章\n${body}`,
      5: `第2章\n${body}`,
      6: `第3章ではこのフレームワークを、基盤とした。\n${body}`,
    };
    const chapters = detectChapters([], pageTexts);
    expect(chapters.map((chapter) => [chapter.title, chapter.startPage])).toEqual([["第1章", 1], ["第2章", 4]]);
    expect(chapters).toHaveLength(2);
    expect(chapters.map((chapter) => chapter.title)).not.toContain("第3章ではこのフレームワークを、基盤とした。");
  });

  it("skips punctuation-only TTS chunks", () => {
    const sentences = buildSentences("。\n\nあ。", "ja");
    expect(sentences).toHaveLength(1);
    expect(sentences[0]?.ttsText).toBe("あ。");
  });
});
