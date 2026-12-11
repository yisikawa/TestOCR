import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import {
  analyzeFingerprint, audioFingerprint, ocrFingerprint, renderFingerprint, shortFingerprint, textFingerprint,
} from "../src/fingerprint.js";

const config = loadConfig({ M0_AUDIO_CHANNELS: "1", M0_TTS_TEXT_SPLIT_METHOD: "cut5" });

describe("fingerprint", () => {
  it("is deterministic", () => {
    const input = { sourceSha256: "a".repeat(64), writingDirection: "auto" as const, spreadThreshold: 1.15, lang: "ja" };
    expect(analyzeFingerprint(input)).toBe(analyzeFingerprint(input));
    expect(analyzeFingerprint(input)).toHaveLength(64);
  });

  it("changes when analysis inputs change", () => {
    const base = { sourceSha256: "a".repeat(64), writingDirection: "auto" as const, spreadThreshold: 1.15, lang: "ja" };
    expect(analyzeFingerprint({ ...base, writingDirection: "horizontal" })).not.toBe(analyzeFingerprint(base));
    expect(analyzeFingerprint({ ...base, spreadThreshold: 1.2 })).not.toBe(analyzeFingerprint(base));
    expect(analyzeFingerprint({ ...base, lang: "en" })).not.toBe(analyzeFingerprint(base));
    expect(analyzeFingerprint({ ...base, sourceSha256: "b".repeat(64) })).not.toBe(analyzeFingerprint(base));
  });

  it("changes render fingerprints with direction, spread, dpi, and quality", () => {
    const base = { sourceSha256: "a".repeat(64), writingDirection: "vertical" as const, isSpread: true, ocrDpi: 300, ocrJpegQuality: 90 };
    expect(renderFingerprint(base)).toBe(renderFingerprint(base));
    expect(renderFingerprint({ ...base, writingDirection: "horizontal" })).not.toBe(renderFingerprint(base));
    expect(renderFingerprint({ ...base, isSpread: false })).not.toBe(renderFingerprint(base));
    expect(renderFingerprint({ ...base, ocrDpi: 200 })).not.toBe(renderFingerprint(base));
    expect(renderFingerprint({ ...base, ocrJpegQuality: 80 })).not.toBe(renderFingerprint(base));
  });

  it("changes OCR fingerprints with model and digest", () => {
    const base = ocrFingerprint("render", config, "digest-a");
    expect(ocrFingerprint("render", config, "digest-a")).toBe(base);
    expect(ocrFingerprint("render", config, "digest-b")).not.toBe(base);
    expect(ocrFingerprint("other", config, "digest-a")).not.toBe(base);
    expect(ocrFingerprint("render", loadConfig({ M0_OCR_MODEL: "glm-ocr:q8_0" }), "digest-a")).not.toBe(base);
  });

  it("hashes OCR text content, not just inputs", () => {
    expect(textFingerprint(["あ", "い"], "ja")).toBe(textFingerprint(["あ", "い"], "ja"));
    expect(textFingerprint(["あ", "い"], "ja")).not.toBe(textFingerprint(["あ", "う"], "ja"));
    expect(textFingerprint(["あ", "い"], "ja")).not.toBe(textFingerprint(["あ", "い"], "en"));
    expect(textFingerprint(["あい"], "ja")).not.toBe(textFingerprint(["あ", "い"], "ja"));
  });

  it("changes audio fingerprints with timing and encoding inputs", () => {
    const base = audioFingerprint("text", "profile", config);
    expect(audioFingerprint("text", "profile", config)).toBe(base);
    expect(audioFingerprint("text2", "profile", config)).not.toBe(base);
    expect(audioFingerprint("text", "profile2", config)).not.toBe(base);
    expect(audioFingerprint("text", "profile", loadConfig({ M0_SENTENCE_PAUSE_MS: "200" }))).not.toBe(base);
    expect(audioFingerprint("text", "profile", loadConfig({ M0_AUDIO_BITRATE: "128k" }))).not.toBe(base);
    expect(audioFingerprint("text", "profile", loadConfig({ M0_AUDIO_CHANNELS: "2" }))).not.toBe(base);
  });

  it("returns an eight-character short fingerprint", () => {
    expect(shortFingerprint("a".repeat(64))).toBe("a".repeat(8));
  });
});
