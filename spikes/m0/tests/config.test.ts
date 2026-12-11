import { describe, expect, it } from "vitest";
import { bookDir, loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("sets defaults", () => {
    const config = loadConfig({});
    expect(config.dataDir).toBe("data/m0");
    expect(config.ocrDpi).toBe(300);
    expect(config.ollamaEndpoint).toBe("http://127.0.0.1:11434");
    expect(config.ollamaModel).toBe("qwen2.5:14b");
    expect(config.ollamaTimeoutMs).toBe(300_000);
    expect(config.gptSovitsEndpoint).toBe("http://127.0.0.1:9880");
  });

  it("reads env overrides", () => {
    const config = loadConfig({
      M0_OCR_DPI: "200",
      M0_OLLAMA_ENDPOINT: "http://127.0.0.1:11435",
      M0_OLLAMA_MODEL: "qwen2.5:14b",
      M0_OLLAMA_TIMEOUT_MS: "60000",
      M0_GPT_SOVITS_ENDPOINT: "http://127.0.0.1:9999",
      GOOGLE_APPLICATION_CREDENTIALS: "data/m0/sa.json",
    });
    expect(config.ocrDpi).toBe(200);
    expect(config.ollamaEndpoint).toBe("http://127.0.0.1:11435");
    expect(config.ollamaModel).toBe("qwen2.5:14b");
    expect(config.ollamaTimeoutMs).toBe(60_000);
    expect(config.gptSovitsEndpoint).toBe("http://127.0.0.1:9999");
    expect(config.googleCredentials).toBe("data/m0/sa.json");
  });

  it("builds a book dir", () => {
    expect(bookDir(loadConfig({ M0_DATA_DIR: "tmp/m0" }), "wagahai")).toBe("tmp/m0/wagahai");
  });

  it("defaults the writing direction to auto", () => {
    expect(loadConfig({}).writingDirection).toBe("auto");
  });

  it("reads and validates the writing direction", () => {
    expect(loadConfig({ M0_WRITING_DIRECTION: "vertical" }).writingDirection).toBe("vertical");
    expect(loadConfig({ M0_WRITING_DIRECTION: "horizontal" }).writingDirection).toBe("horizontal");
    expect(() => loadConfig({ M0_WRITING_DIRECTION: "sideways" })).toThrow();
  });

  it("defaults glm-ocr settings", () => {
    const config = loadConfig({});
    expect(config.ocrModel).toBe("glm-ocr");
    expect(config.ocrNumCtx).toBe(16384);
    expect(config.ocrTimeoutMs).toBe(300_000);
  });

  it("reads glm-ocr env overrides", () => {
    const config = loadConfig({
      M0_OCR_MODEL: "glm-ocr:q8_0",
      M0_OCR_NUM_CTX: "8192",
      M0_OCR_TIMEOUT_MS: "120000",
    });
    expect(config.ocrModel).toBe("glm-ocr:q8_0");
    expect(config.ocrNumCtx).toBe(8192);
    expect(config.ocrTimeoutMs).toBe(120_000);
  });
});
