import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSettings, saveSettings } from "../src/settings.js";

function settingsDir(): string {
  return mkdtempSync(join(tmpdir(), "m0-settings-"));
}

describe("loadSettings", () => {
  it("returns the fallback when the file does not exist", async () => {
    expect(await loadSettings(join(settingsDir(), "settings.json"), "qwen2.5:14b")).toEqual({ ollamaModel: "qwen2.5:14b" });
  });

  it("returns the saved model", async () => {
    const path = join(settingsDir(), "settings.json");
    writeFileSync(path, JSON.stringify({ ollamaModel: "llama3.1:8b" }));
    expect(await loadSettings(path, "qwen2.5:14b")).toEqual({ ollamaModel: "llama3.1:8b" });
  });

  it("falls back for a damaged or empty settings file", async () => {
    const dir = settingsDir();
    writeFileSync(join(dir, "invalid.json"), "{");
    writeFileSync(join(dir, "empty.json"), JSON.stringify({ ollamaModel: "  " }));
    expect(await loadSettings(join(dir, "invalid.json"), "qwen2.5:14b")).toEqual({ ollamaModel: "qwen2.5:14b" });
    expect(await loadSettings(join(dir, "empty.json"), "qwen2.5:14b")).toEqual({ ollamaModel: "qwen2.5:14b" });
  });
});

describe("saveSettings", () => {
  it("round-trips the selected model", async () => {
    const path = join(settingsDir(), "settings.json");
    await saveSettings(path, { ollamaModel: "llama3.1:8b" });
    expect(await loadSettings(path, "qwen2.5:14b")).toEqual({ ollamaModel: "llama3.1:8b" });
  });
});
