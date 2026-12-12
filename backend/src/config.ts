import { join } from "node:path";

export type WritingDirection = "vertical" | "horizontal";
export type WritingDirectionSetting = WritingDirection | "auto";

export interface M0Config {
  dataDir: string;
  gdriveRemote: string;
  gdriveRoot: string;
  ocrDpi: number;
  ocrJpegQuality: number;
  spreadThreshold: number;
  writingDirection: WritingDirectionSetting;
  tlsCertPath: string;
  tlsKeyPath: string;
  serveHost: string;
  ollamaEndpoint: string;
  ocrModel: string;
  ocrNumCtx: number;
  ocrTimeoutMs: number;
  gptSovitsEndpoint: string;
  gptSovitsModelVersion: string;
  gptSovitsReferenceWav: string;
  gptSovitsReferenceText: string;
  gptSovitsPromptLang: string;
  gptSovitsSpeed: number;
  gptSovitsTimeoutMs: number;
  sentencePauseMs: number;
  paragraphPauseMs: number;
  audioBitrate: string;
  audioSampleRate: number;
  audioChannels: number;
  ttsTextSplitMethod: string;
}

function numberEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`invalid number: ${value}`);
  return parsed;
}

function writingDirectionEnv(value: string | undefined): WritingDirectionSetting {
  const trimmed = value?.trim();
  if (trimmed === undefined || trimmed === "" || trimmed === "auto") return "auto";
  if (trimmed === "vertical" || trimmed === "horizontal") return trimmed;
  throw new Error(`invalid writing direction: ${value}`);
}

function audioChannelsEnv(value: string | undefined): number {
  const channels = numberEnv(value, 1);
  if (channels !== 1 && channels !== 2) throw new Error(`invalid audio channels: ${value}`);
  return channels;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): M0Config {
  return {
    dataDir: env.M0_DATA_DIR ?? "data/m0",
    gdriveRemote: env.M0_GDRIVE_REMOTE ?? "gdrive:",
    gdriveRoot: env.M0_GDRIVE_ROOT ?? "Books",
    ocrDpi: numberEnv(env.M0_OCR_DPI, 300),
    ocrJpegQuality: numberEnv(env.M0_OCR_JPEG_QUALITY, 90),
    spreadThreshold: numberEnv(env.M0_SPREAD_THRESHOLD, 1.15),
    writingDirection: writingDirectionEnv(env.M0_WRITING_DIRECTION),
    tlsCertPath: env.M0_TLS_CERT ?? "",
    tlsKeyPath: env.M0_TLS_KEY ?? "",
    serveHost: env.M0_SERVE_HOST ?? "0.0.0.0",
    ollamaEndpoint: env.M0_OLLAMA_ENDPOINT ?? "http://127.0.0.1:11434",
    ocrModel: env.M0_OCR_MODEL ?? "glm-ocr",
    ocrNumCtx: numberEnv(env.M0_OCR_NUM_CTX, 16384),
    ocrTimeoutMs: numberEnv(env.M0_OCR_TIMEOUT_MS, 300_000),
    gptSovitsEndpoint: env.M0_GPT_SOVITS_ENDPOINT ?? "http://127.0.0.1:9880",
    gptSovitsModelVersion: env.M0_GPT_SOVITS_MODEL_VERSION ?? "v2",
    gptSovitsReferenceWav: env.M0_GPT_SOVITS_REFERENCE_WAV ?? "./data/m0/voices/ref_ja.wav",
    gptSovitsReferenceText: env.M0_GPT_SOVITS_REFERENCE_TEXT ?? "",
    gptSovitsPromptLang: env.M0_GPT_SOVITS_PROMPT_LANG ?? "ja",
    gptSovitsSpeed: numberEnv(env.M0_GPT_SOVITS_SPEED, 1.0),
    gptSovitsTimeoutMs: numberEnv(env.M0_GPT_SOVITS_TIMEOUT_MS, 120_000),
    sentencePauseMs: numberEnv(env.M0_SENTENCE_PAUSE_MS, 120),
    paragraphPauseMs: numberEnv(env.M0_PARAGRAPH_PAUSE_MS, 400),
    audioBitrate: env.M0_AUDIO_BITRATE ?? "96k",
    audioSampleRate: numberEnv(env.M0_AUDIO_SAMPLE_RATE, 24000),
    audioChannels: audioChannelsEnv(env.M0_AUDIO_CHANNELS),
    ttsTextSplitMethod: env.M0_TTS_TEXT_SPLIT_METHOD ?? "cut5",
  };
}

export function bookDir(config: M0Config, slug: string): string {
  return join(config.dataDir, slug).replaceAll("\\", "/");
}
