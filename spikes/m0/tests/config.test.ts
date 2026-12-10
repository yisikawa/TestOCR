import { describe, expect, it } from "vitest";
import { bookDir, loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("sets defaults", () => {
    const config = loadConfig({});
    expect(config.dataDir).toBe("data/m0");
    expect(config.ocrDpi).toBe(300);
    expect(config.gptSovitsEndpoint).toBe("http://127.0.0.1:9880");
  });

  it("reads env overrides", () => {
    const config = loadConfig({
      M0_OCR_DPI: "200",
      M0_GPT_SOVITS_ENDPOINT: "http://127.0.0.1:9999",
      GOOGLE_APPLICATION_CREDENTIALS: "data/m0/sa.json",
    });
    expect(config.ocrDpi).toBe(200);
    expect(config.gptSovitsEndpoint).toBe("http://127.0.0.1:9999");
    expect(config.googleCredentials).toBe("data/m0/sa.json");
  });

  it("builds a book dir", () => {
    expect(bookDir(loadConfig({ M0_DATA_DIR: "tmp/m0" }), "wagahai")).toBe("tmp/m0/wagahai");
  });
});
