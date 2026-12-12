import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { combineSignals } from "./abort.js";
import type { M0Config } from "./config.js";

export interface OcrResult {
  text: string;
  engine: string;
  imageWidth: number;
  imageHeight: number;
  fingerprint?: string;
}

export interface OcrEngine {
  name: string;
  recognize(imagePath: string, signal?: AbortSignal): Promise<OcrResult>;
}

export class FakeOcrEngine implements OcrEngine {
  name = "fake";
  constructor(private readonly text: string) {}
  async recognize(_imagePath: string, _signal?: AbortSignal): Promise<OcrResult> {
    return { text: this.text, engine: this.name, imageWidth: 0, imageHeight: 0 };
  }
}

export function saveOcrResult(result: OcrResult, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, gzipSync(Buffer.from(JSON.stringify(result), "utf8")));
}

export function loadOcrResult(path: string): OcrResult {
  return JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as OcrResult;
}

export interface GlmOcrOptions {
  endpoint: string;
  model?: string;
  numCtx?: number;
  timeoutMs?: number;
  sleeper?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
}

const GLM_OCR_PROMPT = "Text Recognition:";

export class GlmOcrEngine implements OcrEngine {
  name = "glm-ocr";
  private readonly endpoint: string;
  private readonly model: string;
  private readonly numCtx: number;
  private readonly timeoutMs: number;
  private readonly sleeper: (ms: number) => Promise<void>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GlmOcrOptions) {
    this.endpoint = options.endpoint.replace(/\/+$/, "");
    this.model = options.model ?? "glm-ocr";
    this.numCtx = options.numCtx ?? 16384;
    this.timeoutMs = options.timeoutMs ?? 300_000;
    this.sleeper = options.sleeper ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  static fromConfig(config: M0Config): GlmOcrEngine {
    return new GlmOcrEngine({
      endpoint: config.ollamaEndpoint,
      model: config.ocrModel,
      numCtx: config.ocrNumCtx,
      timeoutMs: config.ocrTimeoutMs,
    });
  }

  async recognize(imagePath: string, signal?: AbortSignal): Promise<OcrResult> {
    const content = readFileSync(imagePath).toString("base64");
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      signal?.throwIfAborted();
      try {
        const response = await this.fetchImpl(`${this.endpoint}/api/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: this.model,
            prompt: GLM_OCR_PROMPT,
            images: [content],
            stream: false,
            options: { num_ctx: this.numCtx, temperature: 0 },
          }),
          signal: combineSignals(this.timeoutMs, signal),
        });
        if (!response.ok) {
          let detail = "";
          try { detail = (await response.text()).trim().slice(0, 200); } catch { detail = ""; }
          throw new Error(`ollama request failed: HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
        }
        const payload = (await response.json()) as { response?: unknown };
        if (typeof payload.response !== "string") throw new Error('ollama response is missing a "response" string');
        return { text: payload.response.trim(), engine: this.name, imageWidth: 0, imageHeight: 0 };
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        lastError = error;
        if (attempt < 2) await this.sleeper(1000 * 2 ** attempt);
      }
    }
    throw new Error(`glm-ocr failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }
}

export async function fetchOllamaModelDigest(config: M0Config, fetchImpl: typeof fetch = fetch): Promise<string> {
  try {
    const response = await fetchImpl(`${config.ollamaEndpoint.replace(/\/+$/, "")}/api/tags`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as { models?: Array<{ name?: string; model?: string; digest?: string }> };
    const found = body.models?.find((item) => {
      const names = [item.name, item.model];
      return names.some((name) => name === config.ocrModel || name === `${config.ocrModel}:latest`);
    });
    if (!found?.digest) throw new Error(`model not found: ${config.ocrModel}`);
    return found.digest;
  } catch (error) {
    console.warn(`ollama model digest unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return "unavailable";
  }
}
