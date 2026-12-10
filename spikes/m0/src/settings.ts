import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";

export interface M0Settings {
  ollamaModel: string;
}

export async function loadSettings(path: string, fallbackModel: string): Promise<M0Settings> {
  if (!existsSync(path)) return { ollamaModel: fallbackModel };
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as unknown;
    if (typeof raw === "object" && raw !== null) {
      const model = (raw as Record<string, unknown>).ollamaModel;
      if (typeof model === "string" && model.trim()) return { ollamaModel: model.trim() };
    }
  } catch {
    // A damaged settings file must not prevent the player from starting.
  }
  return { ollamaModel: fallbackModel };
}

export async function saveSettings(path: string, settings: M0Settings): Promise<void> {
  await writeFile(path, JSON.stringify({ ollamaModel: settings.ollamaModel }, null, 2));
}
