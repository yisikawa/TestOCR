export type TextSize = "sm" | "md" | "lg";

export interface AppSettings {
  textSize: TextSize;
  imageHeight: 50 | 60 | 70;
  showText: boolean;
  autoAdvance: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  textSize: "md",
  imageHeight: 70,
  showText: true,
  autoAdvance: true,
};

export interface Progress {
  page: number;
  position: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const SETTINGS_KEY = "m0:settings";
const LEGACY_KEY = "m0";

function storageOrDefault(storage?: StorageLike): StorageLike | null {
  if (storage) return storage;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readJson(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function loadSettings(storage?: StorageLike): AppSettings {
  const store = storageOrDefault(storage);
  const parsed = readJson(store?.getItem(SETTINGS_KEY) ?? null);
  if (!parsed || typeof parsed !== "object") return { ...DEFAULT_SETTINGS };
  const value = parsed as Partial<AppSettings>;
  return {
    textSize: value.textSize === "sm" || value.textSize === "lg" ? value.textSize : "md",
    imageHeight: value.imageHeight === 50 || value.imageHeight === 60 ? value.imageHeight : 70,
    showText: typeof value.showText === "boolean" ? value.showText : DEFAULT_SETTINGS.showText,
    autoAdvance: typeof value.autoAdvance === "boolean" ? value.autoAdvance : DEFAULT_SETTINGS.autoAdvance,
  };
}

export function saveSettings(settings: AppSettings, storage?: StorageLike): void {
  const store = storageOrDefault(storage);
  try {
    store?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // localStorage may be unavailable (private mode)
  }
}

export function progressKey(slug: string): string {
  return `m0:progress:${slug}`;
}

export function loadProgress(slug: string, storage?: StorageLike): Progress | null {
  const store = storageOrDefault(storage);
  const parsed = readJson(store?.getItem(progressKey(slug)) ?? null);
  if (!parsed || typeof parsed !== "object") return null;
  const value = parsed as Partial<Progress>;
  if (typeof value.page !== "number" || !Number.isInteger(value.page)) return null;
  return {
    page: Math.max(1, value.page),
    position: typeof value.position === "number" && Number.isFinite(value.position) ? Math.max(0, value.position) : 0,
  };
}

export function saveProgress(slug: string, progress: Progress, storage?: StorageLike): void {
  const store = storageOrDefault(storage);
  try {
    store?.setItem(progressKey(slug), JSON.stringify(progress));
  } catch {
    // ignore storage failures
  }
}

export function takeLegacyProgress(storage?: StorageLike): Progress | null {
  const store = storageOrDefault(storage);
  if (!store) return null;
  const parsed = readJson(store.getItem(LEGACY_KEY));
  try {
    store.removeItem(LEGACY_KEY);
  } catch {
    // ignore
  }
  if (!parsed || typeof parsed !== "object") return null;
  const value = parsed as Partial<Progress>;
  if (typeof value.page !== "number" || !Number.isInteger(value.page)) return null;
  return {
    page: Math.max(1, value.page),
    position: typeof value.position === "number" && Number.isFinite(value.position) ? Math.max(0, value.position) : 0,
  };
}
