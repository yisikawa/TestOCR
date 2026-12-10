import { describe, expect, it } from "vitest";
import { buildSentences, detectLanguage, splitLongSentence, splitSentencesEn, splitSentencesJa } from "../src/text.js";

describe("text", () => {
  it("splits Japanese and English sentences", () => {
    expect(splitSentencesJa("彼は「本当？」と言った。次だ。")).toEqual(["彼は「本当？」", "と言った。", "次だ。"]);
    expect(splitSentencesEn('Mr. Smith went home. He said, "Hello." Then left.')).toEqual(["Mr. Smith went home.", 'He said, "Hello."', "Then left."]);
  });

  it("detects languages", () => {
    expect(detectLanguage("これは日本語です。")).toBe("ja");
    expect(detectLanguage("Hello world")).toBe("en");
    expect(detectLanguage("日本語 English")).toBe("ja");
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

  it("splits long sentences on commas before hard-capping", () => {
    const ja = `${"あ".repeat(200)}、${"い".repeat(200)}。`;
    const chunks = splitLongSentence(ja, "ja");
    expect(chunks).toEqual(["あ".repeat(200) + "、", "い".repeat(200) + "。"]);
  });

  it("builds sentences with language and paragraph index", () => {
    const sentences = buildSentences("日本語の文です。二文目。\n\nEnglish sentence. Another one.", "ja");
    expect(sentences.map((sentence) => [sentence.language, sentence.paragraphIndex])).toEqual([["ja", 0], ["ja", 0], ["en", 1], ["en", 1]]);
    expect(sentences[0]?.ttsText).toBe("日本語の文です。");
  });

  it("skips punctuation-only TTS chunks", () => {
    const sentences = buildSentences("。\n\nあ。", "ja");
    expect(sentences).toHaveLength(1);
    expect(sentences[0]?.ttsText).toBe("あ。");
  });
});
