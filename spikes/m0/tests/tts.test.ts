import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildVoiceProfile, GptSovitsEngine, sentenceCacheKey, synthesizeChapter, type TtsEngine, type VoiceProfile } from "../src/tts.js";

function makeWav(durationMs: number, sampleRate = 24000): Buffer {
  const dataSize = Math.round((sampleRate * durationMs) / 1000) * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0); buffer.writeUInt32LE(36 + dataSize, 4); buffer.write("WAVE", 8);
  buffer.write("fmt ", 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24); buffer.writeUInt32LE(sampleRate * 2, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36); buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

describe("tts", () => {
  it("builds a stable voice profile hash", () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-tts-"));
    const wav = join(dir, "ref.wav");
    writeFileSync(wav, makeWav(1000));
    const env = { M0_GPT_SOVITS_REFERENCE_WAV: wav, M0_GPT_SOVITS_REFERENCE_TEXT: "参照音声です。", M0_GPT_SOVITS_PROMPT_LANG: "ja", M0_GPT_SOVITS_SPEED: "1.0" };
    const config = loadConfig(env);
    const profile = buildVoiceProfile(config);
    expect(profile.hash).toHaveLength(64);
    expect(profile.referenceSha256).toBe(createHash("sha256").update(makeWav(1000)).digest("hex"));
    const key = sentenceCacheKey(profile.hash, "本文", config);
    expect(key).toHaveLength(64);
    expect(sentenceCacheKey(profile.hash, "本文", loadConfig({ ...env, M0_AUDIO_SAMPLE_RATE: "48000" }))).not.toBe(key);
    expect(sentenceCacheKey(profile.hash, "本文", loadConfig({ ...env, M0_AUDIO_CHANNELS: "2" }))).not.toBe(key);
    expect(sentenceCacheKey(profile.hash, "本文", loadConfig({ ...env, M0_TTS_TEXT_SPLIT_METHOD: "cut0" }))).not.toBe(key);
  });

  it("synthesizes a chapter with a fake engine", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-chapter-"));
    const ref = join(dir, "ref.wav");
    writeFileSync(ref, makeWav(1000));
    const config = loadConfig({ M0_GPT_SOVITS_REFERENCE_WAV: ref, M0_GPT_SOVITS_REFERENCE_TEXT: "参照" });
    const profile = buildVoiceProfile(config);
    const engine: TtsEngine = { name: "fake", async synthesize(_text, _lang, _profile, out) { writeFileSync(out, makeWav(300)); } };
    const result = await synthesizeChapter({
      chapterIdx: 0,
      sentences: [{ text: "一文目。", ttsText: "一文目。", language: "ja", paragraphIndex: 0 }, { text: "二文目。", ttsText: "二文目。", language: "ja", paragraphIndex: 0 }],
      config, profile, engine,
      cacheDir: join(dir, "cache"), audioDir: join(dir, "audio"), timingsDir: join(dir, "timings"),
      fingerprint: "test-fp",
    });
    expect(result.audioPath).toMatch(/chapter_0\.mp3$/);
    expect(result.timings.fingerprint).toBe("test-fp");
    expect(result.timings.sentences).toHaveLength(2);
    expect(result.timings.sentences[1]!.startMs).toBeGreaterThan(0);
    expect(result.timings.sentences[0]!.endMs).toBe(300);
    expect(result.timings.sentences[1]!.startMs - result.timings.sentences[0]!.endMs).toBe(120);
    expect(result.timings.sentences[1]!.endMs).toBeLessThanOrEqual(result.durationMs);
    expect(result.timings.sentences[0]!.startMs).toBeLessThan(result.timings.sentences[0]!.endMs);
    expect(result.timings.sentences[0]!.endMs).toBeLessThanOrEqual(result.timings.sentences[1]!.startMs);
    expect(result.timings.sentences[1]!.startMs).toBeLessThan(result.timings.sentences[1]!.endMs);
    expect(result.timings.durationMs).toBeGreaterThanOrEqual(720);
  });

  it("creates format-specific silence files across audio formats", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-chapter-silence-"));
    const ref = join(dir, "ref.wav");
    writeFileSync(ref, makeWav(1000));
    const engine: TtsEngine = { name: "fake", async synthesize(_text, _lang, _profile, out) { writeFileSync(out, makeWav(300)); } };
    const sentences = [
      { text: "一文目。", ttsText: "一文目。", language: "ja", paragraphIndex: 0 },
      { text: "二文目。", ttsText: "二文目。", language: "ja", paragraphIndex: 0 },
    ];
    const env = { M0_GPT_SOVITS_REFERENCE_WAV: ref, M0_GPT_SOVITS_REFERENCE_TEXT: "参照" };
    const options = { sentences, engine, cacheDir: join(dir, "cache"), audioDir: join(dir, "audio"), timingsDir: join(dir, "timings") };
    const mono = loadConfig({ ...env, M0_AUDIO_CHANNELS: "1" });
    await synthesizeChapter({ ...options, chapterIdx: 1, config: mono, profile: buildVoiceProfile(mono), fingerprint: "fp-mono" });
    const stereo = loadConfig({ ...env, M0_AUDIO_CHANNELS: "2" });
    await synthesizeChapter({ ...options, chapterIdx: 2, config: stereo, profile: buildVoiceProfile(stereo), fingerprint: "fp-stereo" });
    expect(existsSync(join(dir, "audio", "_silence_120_24000_1.wav"))).toBe(true);
    expect(existsSync(join(dir, "audio", "_silence_120_24000_2.wav"))).toBe(true);
  });

  it("sends an absolute ref_audio_path to GPT-SoVITS", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-gsv-"));
    const ref = join(dir, "ref.wav");
    writeFileSync(ref, makeWav(1000));
    const config = loadConfig({ M0_GPT_SOVITS_REFERENCE_WAV: ref, M0_GPT_SOVITS_REFERENCE_TEXT: "参照" });
    const profile: VoiceProfile = { ...buildVoiceProfile(config), referenceWav: "./relative/ref.wav" };
    let requestBody: { ref_audio_path?: unknown } | undefined;
    const fetchImpl: typeof fetch = async (_input, init) => {
      requestBody = JSON.parse(String(init?.body)) as { ref_audio_path?: unknown };
      return new Response(new Uint8Array(makeWav(300)), { status: 200 });
    };
    const engine = new GptSovitsEngine(config, fetchImpl);
    await engine.synthesize("本文", "ja", profile, join(dir, "out.wav"));
    expect(requestBody).toBeDefined();
    const refAudioPath = requestBody!.ref_audio_path;
    expect(typeof refAudioPath).toBe("string");
    expect(isAbsolute(refAudioPath as string)).toBe(true);
    expect(refAudioPath).toBe(resolve("./relative/ref.wav"));
    expect(profile.referenceWav).toBe("./relative/ref.wav");
  });
});
