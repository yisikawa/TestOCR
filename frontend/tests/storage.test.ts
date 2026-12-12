import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  loadProgress,
  loadSettings,
  saveProgress,
  saveSettings,
  takeLegacyProgress,
} from "../src/lib/storage";

class MemoryStorage {
  private data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
}

describe("settings", () => {
  it("returns defaults when nothing is stored", () => {
    expect(loadSettings(new MemoryStorage())).toEqual(DEFAULT_SETTINGS);
  });

  it("merges partial stored settings", () => {
    const storage = new MemoryStorage();
    storage.setItem("m0:settings", JSON.stringify({ textSize: "lg", autoAdvance: false }));
    expect(loadSettings(storage)).toEqual({ ...DEFAULT_SETTINGS, textSize: "lg", autoAdvance: false });
  });

  it("ignores broken JSON", () => {
    const storage = new MemoryStorage();
    storage.setItem("m0:settings", "{broken");
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
  });

  it("saves settings", () => {
    const storage = new MemoryStorage();
    saveSettings({ ...DEFAULT_SETTINGS, showText: false }, storage);
    expect(loadSettings(storage).showText).toBe(false);
  });
});

describe("progress", () => {
  it("saves and loads per-book progress", () => {
    const storage = new MemoryStorage();
    saveProgress("book-a", { page: 9, position: 12.5 }, storage);
    expect(loadProgress("book-a", storage)).toEqual({ page: 9, position: 12.5 });
    expect(loadProgress("book-b", storage)).toBeNull();
  });

  it("migrates and removes the legacy m0 key", () => {
    const storage = new MemoryStorage();
    storage.setItem("m0", JSON.stringify({ page: 3, position: 4 }));
    expect(takeLegacyProgress(storage)).toEqual({ page: 3, position: 4 });
    expect(storage.getItem("m0")).toBeNull();
    expect(takeLegacyProgress(storage)).toBeNull();
  });
});
