import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { combineSignals } from "./abort.js";
import type { M0Config } from "./config.js";
import { TTS_VERSION } from "./fingerprint.js";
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

export function sentenceCacheKey(profileHash: string, text: string, config: M0Config): string {
  return createHash("sha256").update(`gpt_sovits|${profileHash}|${config.audioSampleRate}|${config.audioChannels}|${config.ttsTextSplitMethod}|${TTS_VERSION}|${text}`).digest("hex");
}

export interface TtsEngine {
  name: string;
  synthesize(text: string, textLang: string, profile: VoiceProfile, outWavPath: string, signal?: AbortSignal): Promise<void>;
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

  async synthesize(text: string, textLang: string, profile: VoiceProfile, outWavPath: string, signal?: AbortSignal): Promise<void> {
    const endpoint = this.config.gptSovitsEndpoint.replace(/\/+$/, "");
    const body = {
      text, text_lang: textLang, ref_audio_path: resolve(profile.referenceWav), prompt_text: profile.promptText, prompt_lang: profile.promptLang,
      text_split_method: this.config.ttsTextSplitMethod, batch_size: 1, media_type: "wav", streaming_mode: false, speed_factor: profile.speed, parallel_infer: true,
    };
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      signal?.throwIfAborted();
      try {
        const response = await this.fetchImpl(`${endpoint}/tts`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
          signal: combineSignals(this.config.gptSovitsTimeoutMs, signal),
        });
        if (!response.ok) throw new Error(`GPT-SoVITS returned ${response.status}`);
        const wav = Buffer.from(await response.arrayBuffer());
        validateWav(wav);
        signal?.throwIfAborted();
        await mkdir(dirname(outWavPath), { recursive: true });
        writeFileSync(outWavPath, wav);
        return;
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        lastError = error;
        if (attempt < 2) await this.sleeper(1000 * 2 ** attempt);
      }
    }
    throw new Error(`GPT-SoVITS failed: ${String(lastError)}`);
  }
}

async function probeChapterDurationMs(path: string): Promise<number> {
  const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", path], { encoding: "utf8", windowsHide: true });
  const seconds = Number(stdout.trim());
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error(`ffprobe returned an invalid duration for ${path}: ${JSON.stringify(stdout.trim())}`);
  return Math.round(seconds * 1000);
}

async function probeWavDurationMs(path: string): Promise<number> {
  const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate,duration_ts", "-of", "json", path], { encoding: "utf8", windowsHide: true });
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(`ffprobe returned invalid JSON for ${path}: ${JSON.stringify(stdout.trim())}`);
  }
  const stream = (parsed as { streams?: Array<{ sample_rate?: unknown; duration_ts?: unknown }> }).streams?.[0];
  const sampleRate = Number(stream?.sample_rate);
  const durationTs = Number(stream?.duration_ts);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || !Number.isFinite(durationTs) || durationTs < 0) {
    throw new Error(`ffprobe could not determine an exact WAV duration for ${path}`);
  }
  return Math.round((durationTs / sampleRate) * 1000);
}

async function normalizeWav(sourcePath: string, targetPath: string, config: M0Config): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true });
  await execFileAsync("ffmpeg", ["-y", "-i", sourcePath, "-ar", String(config.audioSampleRate), "-ac", String(config.audioChannels), "-c:a", "pcm_s16le", "-f", "wav", targetPath], { windowsHide: true });
}

async function wavToMp3(wavPath: string, mp3Path: string, config: M0Config): Promise<void> {
  await mkdir(dirname(mp3Path), { recursive: true });
  await execFileAsync("ffmpeg", ["-y", "-i", wavPath, "-ar", String(config.audioSampleRate), "-ac", String(config.audioChannels), "-b:a", config.audioBitrate, mp3Path], { windowsHide: true });
}

async function makeSilenceWav(path: string, durationMs: number, config: M0Config): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await execFileAsync("ffmpeg", ["-y", "-f", "lavfi", "-i", `anullsrc=r=${config.audioSampleRate}:cl=${config.audioChannels === 2 ? "stereo" : "mono"}`, "-t", (durationMs / 1000).toFixed(3), "-c:a", "pcm_s16le", "-f", "wav", path], { windowsHide: true });
}

function concatPath(path: string): string {
  // ffmpeg resolves entries in a concat list relative to the list file's directory,
  // so the list must contain absolute paths when the cache/audio dirs are relative.
  return `'${resolve(path).replace(/\\/g, "/").replace(/'/g, "'\\''")}'`;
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
  fingerprint: string;
  signal?: AbortSignal;
}

export interface ChapterTiming { index: number; text: string; ttsText: string; language: string; startMs: number; endMs: number }

export interface PageTimings {
  chapterIdx: number;
  sentences: ChapterTiming[];
  durationMs: number;
  fingerprint?: string;
}

export async function synthesizeChapter(options: SynthesizeChapterOptions) {
  const { sentences, config, profile, engine, cacheDir, audioDir, timingsDir } = options;
  if (sentences.length === 0) throw new Error("cannot synthesize a chapter with no sentences");
  await mkdir(cacheDir, { recursive: true }); await mkdir(audioDir, { recursive: true }); await mkdir(timingsDir, { recursive: true });
  const files: Array<{ path: string; durationMs: number; pauseMs: number }> = [];
  for (let index = 0; index < sentences.length; index += 1) {
    options.signal?.throwIfAborted();
    const sentence = sentences[index]!;
    const key = sentenceCacheKey(profile.hash, sentence.ttsText, config);
    const mp3 = join(cacheDir, `${key}.mp3`);
    const rawWav = join(cacheDir, `${key}.wav`);
    const assemblyWav = join(cacheDir, `${key}.asm.wav`);
    if (!existsSync(assemblyWav)) {
      if (!existsSync(mp3)) {
        if (!existsSync(rawWav)) await engine.synthesize(sentence.ttsText, sentence.language === "en" ? "en" : "ja", profile, rawWav, options.signal);
        // Normalize to the chapter's PCM format so assembly and timings share a sample-accurate source.
        await normalizeWav(rawWav, assemblyWav, config);
      } else {
        // Old cache with only an MP3: decode it to a normalized WAV. This fallback
        // may include MP3 encoder delay/padding; caches built from now on keep the
        // synthesized WAV's exact sample count instead.
        await normalizeWav(mp3, assemblyWav, config);
      }
    }
    if (!existsSync(mp3)) await wavToMp3(assemblyWav, mp3, config);
    // The raw GPT-SoVITS WAV is no longer needed once the normalized assembly WAV exists.
    await unlink(rawWav).catch(() => undefined);
    const next = sentences[index + 1];
    const pauseMs = next ? (next.paragraphIndex !== sentence.paragraphIndex ? config.paragraphPauseMs : config.sentencePauseMs) : 0;
    files.push({ path: assemblyWav, durationMs: await probeWavDurationMs(assemblyWav), pauseMs });
  }
  const sequence: string[] = [];
  for (const file of files) {
    sequence.push(file.path);
    if (file.pauseMs > 0) {
      const silence = join(audioDir, `_silence_${file.pauseMs}_${config.audioSampleRate}_${config.audioChannels}.wav`);
      if (!existsSync(silence)) await makeSilenceWav(silence, file.pauseMs, config);
      sequence.push(silence);
    }
  }
  const listPath = join(audioDir, `chapter_${options.chapterIdx}_concat.txt`);
  writeFileSync(listPath, sequence.map((path) => `file ${concatPath(path)}`).join("\n") + "\n");
  const audioPath = join(audioDir, `chapter_${options.chapterIdx}.mp3`);
  await execFileAsync("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", listPath, "-ar", String(config.audioSampleRate), "-ac", String(config.audioChannels), "-b:a", config.audioBitrate, audioPath], { windowsHide: true });
  let cursor = 0;
  const timings: ChapterTiming[] = [];
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index]!;
    const sentence = sentences[index]!;
    const startMs = cursor;
    const endMs = startMs + file.durationMs;
    timings.push({ index, text: sentence.text, ttsText: sentence.ttsText, language: sentence.language, startMs, endMs });
    cursor = endMs + file.pauseMs;
  }
  const probedChapterDurationMs = await probeChapterDurationMs(audioPath);
  const lastSentenceEndMs = timings[timings.length - 1]!.endMs;
  const durationMs = Math.max(probedChapterDurationMs, lastSentenceEndMs);
  const timingsPath = join(timingsDir, `chapter_${options.chapterIdx}.json`);
  const payload: PageTimings = { chapterIdx: options.chapterIdx, sentences: timings, durationMs, fingerprint: options.fingerprint };
  writeFileSync(timingsPath, JSON.stringify(payload, null, 2));
  return { audioPath, timingsPath, durationMs, timings: payload };
}
