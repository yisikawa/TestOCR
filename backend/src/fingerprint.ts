import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { M0Config, WritingDirection, WritingDirectionSetting } from "./config.js";

export const ANALYZE_VERSION = 1;
export const RENDER_VERSION = 1;
export const OCR_PROMPT_VERSION = 1;
export const TEXT_VERSION = 1;
export const TTS_VERSION = 1;

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export interface AnalyzeFingerprintInput {
  sourceSha256: string;
  writingDirection: WritingDirectionSetting;
  spreadThreshold: number;
  lang: string;
}

export function analyzeFingerprint(input: AnalyzeFingerprintInput): string {
  return hash({ version: ANALYZE_VERSION, ...input });
}

export interface RenderFingerprintInput {
  sourceSha256: string;
  writingDirection: WritingDirection;
  isSpread: boolean;
  ocrDpi: number;
  ocrJpegQuality: number;
}

export function renderFingerprint(input: RenderFingerprintInput): string {
  return hash({ version: RENDER_VERSION, ...input });
}

export function ocrFingerprint(renderFp: string, config: M0Config, modelDigest: string): string {
  return hash({
    version: OCR_PROMPT_VERSION,
    renderFp,
    model: config.ocrModel,
    modelDigest,
    numCtx: config.ocrNumCtx,
  });
}

export function textFingerprint(partTexts: string[], language: string): string {
  return hash({
    version: TEXT_VERSION,
    parts: partTexts.map((text) => createHash("sha256").update(text).digest("hex")),
    language,
  });
}

export function audioFingerprint(textFp: string, profileHash: string, config: M0Config): string {
  return hash({
    version: TTS_VERSION,
    textFp,
    profileHash,
    sentencePauseMs: config.sentencePauseMs,
    paragraphPauseMs: config.paragraphPauseMs,
    audioBitrate: config.audioBitrate,
    audioSampleRate: config.audioSampleRate,
    audioChannels: config.audioChannels,
    ttsTextSplitMethod: config.ttsTextSplitMethod,
  });
}

export function shortFingerprint(fp: string): string {
  return fp.slice(0, 8);
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
