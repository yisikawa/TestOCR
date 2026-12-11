import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { DocumentProcessorServiceClient } from "@google-cloud/documentai";
import type { M0Config } from "./config.js";

export interface OcrBlock {
  text: string;
  bbox: [number, number, number, number];
  confidence: number;
  language?: string;
}

export interface OcrResult {
  text: string;
  blocks: OcrBlock[];
  detectedLanguages: string[];
  engine: string;
  imageWidth: number;
  imageHeight: number;
}

export interface OcrEngine {
  name: string;
  recognize(imagePath: string, pageRef: string, languageHint?: string): Promise<OcrResult>;
}

function anchorText(anchor: any, fullText: string): string {
  return (anchor?.textSegments ?? []).map((segment: any) => fullText.slice(Number(segment.startIndex), Number(segment.endIndex))).join("");
}

export function parseDocument(document: any, engine: string): OcrResult {
  const blocks: OcrBlock[] = [];
  const languages = new Set<string>();
  for (const page of document.pages ?? []) {
    for (const block of page.blocks ?? []) {
      const text = anchorText(block.layout?.textAnchor, document.text ?? "").trim();
      if (!text) continue;
      const vertices = block.layout?.boundingPoly?.vertices ?? [];
      const xs = vertices.map((vertex: any) => Number(vertex.x ?? 0));
      const ys = vertices.map((vertex: any) => Number(vertex.y ?? 0));
      const langs = (block.detectedLanguages ?? []).map((item: any) => item.languageCode).filter(Boolean);
      langs.forEach((lang: string) => languages.add(lang));
      blocks.push({ text, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], confidence: Number(block.layout?.confidence ?? 0), language: langs[0] });
    }
  }
  return { text: document.text ?? "", blocks, detectedLanguages: [...languages].sort(), engine, imageWidth: 0, imageHeight: 0 };
}

export class FakeOcrEngine implements OcrEngine {
  name = "fake";
  constructor(private readonly text: string) {}
  async recognize(_imagePath: string, _pageRef: string, _languageHint?: string): Promise<OcrResult> {
    return { text: this.text, blocks: [], detectedLanguages: ["ja"], engine: this.name, imageWidth: 0, imageHeight: 0 };
  }
}

export class DocumentAiEngine implements OcrEngine {
  name = "documentai";
  constructor(
    private readonly client: DocumentProcessorServiceClient,
    private readonly processorName: string,
    private readonly sleeper: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  ) {}

  static fromConfig(config: M0Config): DocumentAiEngine {
    if (config.googleCredentials) process.env.GOOGLE_APPLICATION_CREDENTIALS = config.googleCredentials;
    const client = new DocumentProcessorServiceClient({ apiEndpoint: `${config.docaiLocation}-documentai.googleapis.com` });
    const processorName = `projects/${config.docaiProject}/locations/${config.docaiLocation}/processors/${config.docaiProcessorId}`;
    return new DocumentAiEngine(client, processorName);
  }

  async recognize(imagePath: string): Promise<OcrResult> {
    const content = readFileSync(imagePath).toString("base64");
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const [result] = await this.client.processDocument({ name: this.processorName, rawDocument: { content, mimeType: "image/jpeg" } });
        return parseDocument(result.document, this.name);
      } catch (error) {
        lastError = error;
        if (attempt < 2) await this.sleeper(1000 * 2 ** attempt);
      }
    }
    throw new Error(`Document AI failed: ${String(lastError)}`);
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

  async recognize(imagePath: string): Promise<OcrResult> {
    const content = readFileSync(imagePath).toString("base64");
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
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
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!response.ok) {
          let detail = "";
          try { detail = (await response.text()).trim().slice(0, 200); } catch { detail = ""; }
          throw new Error(`ollama request failed: HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
        }
        const payload = (await response.json()) as { response?: unknown };
        if (typeof payload.response !== "string") throw new Error('ollama response is missing a "response" string');
        return { text: payload.response.trim(), blocks: [], detectedLanguages: [], engine: this.name, imageWidth: 0, imageHeight: 0 };
      } catch (error) {
        lastError = error;
        if (attempt < 2) await this.sleeper(1000 * 2 ** attempt);
      }
    }
    throw new Error(`glm-ocr failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }
}
