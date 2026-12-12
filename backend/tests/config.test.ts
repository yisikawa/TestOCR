import { describe, expect, it } from "vitest";
import { bookDir, loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("sets defaults", () => {
    const config = loadConfig({});
    expect(config.dataDir).toBe("data/m0");
    expect(config.ocrDpi).toBe(300);
    expect(config.ollamaEndpoint).toBe("http://127.0.0.1:11434");
    expect(config.gptSovitsEndpoint).toBe("http://127.0.0.1:9880");
  });

  it("reads env overrides", () => {
    const config = loadConfig({
      M0_OCR_DPI: "200",
      M0_OLLAMA_ENDPOINT: "http://127.0.0.1:11435",
      M0_GPT_SOVITS_ENDPOINT: "http://127.0.0.1:9999",
    });
    expect(config.ocrDpi).toBe(200);
    expect(config.ollamaEndpoint).toBe("http://127.0.0.1:11435");
    expect(config.gptSovitsEndpoint).toBe("http://127.0.0.1:9999");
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
    expect(loadConfig({ M0_WRITING_DIRECTION: " vertical " }).writingDirection).toBe("vertical");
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

  it("defaults TLS to disabled and the serve host to 0.0.0.0", () => {
    const config = loadConfig({});
    expect(config.tlsCertPath).toBe("");
    expect(config.tlsKeyPath).toBe("");
    expect(config.serveHost).toBe("0.0.0.0");
  });

  it("reads TLS env overrides", () => {
    const config = loadConfig({
      M0_TLS_CERT: "D:/certs/server.crt",
      M0_TLS_KEY: "D:/certs/server.key",
      M0_SERVE_HOST: "192.168.111.11",
    });
    expect(config.tlsCertPath).toBe("D:/certs/server.crt");
    expect(config.tlsKeyPath).toBe("D:/certs/server.key");
    expect(config.serveHost).toBe("192.168.111.11");
  });

  it("defaults audio channels and TTS split method", () => {
    const config = loadConfig({});
    expect(config.audioChannels).toBe(1);
    expect(config.ttsTextSplitMethod).toBe("cut5");
  });

  it("reads audio channel and TTS split method overrides", () => {
    const config = loadConfig({ M0_AUDIO_CHANNELS: "2", M0_TTS_TEXT_SPLIT_METHOD: "cut3" });
    expect(config.audioChannels).toBe(2);
    expect(config.ttsTextSplitMethod).toBe("cut3");
  });

  it("rejects invalid audio channels", () => {
    expect(() => loadConfig({ M0_AUDIO_CHANNELS: "3" })).toThrow();
  });
});
