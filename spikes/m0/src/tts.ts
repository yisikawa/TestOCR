import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { M0Config } from "./config.js";
import type { Sentence } from "./text.js";

const execFileAsync = promisify(execFile);

export interface VoiceProfile {
  engine: "gpt_sovits";
  modelVersion: string;
  referenceWav: string;
  referenceSha256: string;
  promptText: string;
  promptLang: string;
  speed: number;
  hash: string;
}

export function buildVoiceProfile(config: M0Config): VoiceProfile {
  const referenceSha256 = createHash("sha256").update(readFileSync(config.gptSovitsReferenceWav)).digest("hex");
  const body = { engine: "gpt_sovits" as const, modelVersion: config.gptSovitsModelVersion, referenceSha256, promptText: config.gptSovitsReferenceText, promptLang: config.gptSovitsPromptLang, speed: config.gptSovitsSpeed };
  return { ...body, referenceWav: config.gptSovitsReferenceWav, hash: createHash("sha256").update(JSON.stringify(body)).digest("hex") };
}

export function sentenceCacheKey(profileHash: string, text: string): string {
  return createHash("sha256").update(`gpt_sovits|${profileHash}|${text}`).digest("hex");
}

export interface TtsEngine {
  name: string;
  synthesize(text: string, textLang: string, profile: VoiceProfile, outWavPath: string): Promise<void>;
}

export function validateWav(buffer: Buffer): void {
  if (buffer.length < 12 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") throw new Error("GPT-SoVITS response is not a WAV file");
}

export class GptSovitsEngine implements TtsEngine {
  name = "gpt_sovits";
  constructor(
    private readonly config: M0Config,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly sleeper: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  ) {}

  async synthesize(text: string, textLang: string, profile: VoiceProfile, outWavPath: string): Promise<void> {
    const endpoint = this.config.gptSovitsEndpoint.replace(/\/+$/, "");
    const body = {
      text, text_lang: textLang, ref_audio_path: profile.referenceWav, prompt_text: profile.promptText, prompt_lang: profile.promptLang,
      text_split_method: "cut5", batch_size: 1, media_type: "wav", streaming_mode: false, speed_factor: profile.speed, parallel_infer: true,
    };
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await this.fetchImpl(`${endpoint}/tts`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.config.gptSovitsTimeoutMs),
        });
        if (!response.ok) throw new Error(`GPT-SoVITS returned ${response.status}`);
        const wav = Buffer.from(await response.arrayBuffer());
        validateWav(wav);
        await mkdir(dirname(outWavPath), { recursive: true });
        writeFileSync(outWavPath, wav);
        return;
      } catch (error) {
        lastError = error;
        if (attempt < 2) await this.sleeper(1000 * 2 ** attempt);
      }
    }
    throw new Error(`GPT-SoVITS failed: ${String(lastError)}`);
  }
}

async function probeDurationMs(path: string): Promise<number> {
  const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", path], { encoding: "utf8", windowsHide: true });
  return Math.round(Number(stdout.trim()) * 1000);
}

async function wavToMp3(wavPath: string, mp3Path: string, config: M0Config): Promise<void> {
  await mkdir(dirname(mp3Path), { recursive: true });
  await execFileAsync("ffmpeg", ["-y", "-i", wavPath, "-ar", String(config.audioSampleRate), "-ac", "1", "-b:a", config.audioBitrate, mp3Path], { windowsHide: true });
}

async function makeSilence(path: string, durationMs: number, config: M0Config): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await execFileAsync("ffmpeg", ["-y", "-f", "lavfi", "-i", `anullsrc=r=${config.audioSampleRate}:cl=mono`, "-t", (durationMs / 1000).toFixed(3), "-c:a", "libmp3lame", "-b:a", config.audioBitrate, path], { windowsHide: true });
}

function concatPath(path: string): string {
  return `'${path.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`;
}

export interface SynthesizeChapterOptions {
  chapterIdx: number;
  sentences: Sentence[];
  config: M0Config;
  profile: VoiceProfile;
  engine: TtsEngine;
  cacheDir: string;
  audioDir: string;
  timingsDir: string;
}

export interface ChapterTiming { index: number; text: string; ttsText: string; language: string; startMs: number; endMs: number }

export async function synthesizeChapter(options: SynthesizeChapterOptions) {
  const { sentences, config, profile, engine, cacheDir, audioDir, timingsDir } = options;
  await mkdir(cacheDir, { recursive: true }); await mkdir(audioDir, { recursive: true }); await mkdir(timingsDir, { recursive: true });
  const files: Array<{ path: string; pauseMs: number }> = [];
  for (let index = 0; index < sentences.length; index += 1) {
    const sentence = sentences[index]!;
    const key = sentenceCacheKey(profile.hash, sentence.ttsText);
    const mp3 = join(cacheDir, `${key}.mp3`);
    const wav = join(cacheDir, `${key}.wav`);
    if (!existsSync(mp3)) {
      if (!existsSync(wav)) await engine.synthesize(sentence.ttsText, sentence.language === "en" ? "en" : "ja", profile, wav);
      await wavToMp3(wav, mp3, config);
      await unlink(wav).catch(() => undefined);
    }
    const next = sentences[index + 1];
    const pauseMs = next ? (next.paragraphIndex !== sentence.paragraphIndex ? config.paragraphPauseMs : config.sentencePauseMs) : 0;
    files.push({ path: mp3, pauseMs });
  }
  const sequence: string[] = [];
  for (const file of files) {
    sequence.push(file.path);
    if (file.pauseMs > 0) {
      const silence = join(audioDir, `_silence_${file.pauseMs}.mp3`);
      if (!existsSync(silence)) await makeSilence(silence, file.pauseMs, config);
      sequence.push(silence);
    }
  }
  const listPath = join(audioDir, `chapter_${options.chapterIdx}_concat.txt`);
  writeFileSync(listPath, sequence.map((path) => `file ${concatPath(path)}`).join("\n") + "\n");
  const audioPath = join(audioDir, `chapter_${options.chapterIdx}.mp3`);
  await execFileAsync("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", listPath, "-ar", String(config.audioSampleRate), "-ac", "1", "-b:a", config.audioBitrate, audioPath], { windowsHide: true });
  let cursor = 0;
  const timings: ChapterTiming[] = [];
  for (const file of files) {
    const duration = await probeDurationMs(file.path);
    const sentence = sentences[timings.length]!;
    timings.push({ index: timings.length, text: sentence.text, ttsText: sentence.ttsText, language: sentence.language, startMs: cursor, endMs: cursor + duration });
    cursor += duration;
    if (file.pauseMs > 0) cursor += await probeDurationMs(join(audioDir, `_silence_${file.pauseMs}.mp3`));
  }
  const durationMs = await probeDurationMs(audioPath);
  const timingsPath = join(timingsDir, `chapter_${options.chapterIdx}.json`);
  const payload = { chapterIdx: options.chapterIdx, sentences: timings, durationMs };
  writeFileSync(timingsPath, JSON.stringify(payload, null, 2));
  return { audioPath, timingsPath, durationMs, timings: payload };
}
