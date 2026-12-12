# フロントエンド メニュー・本選択 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** プレイヤーにハンバーガーメニュー・Google Drive 検索・本選択を追加し、本ごとの再生位置と表示設定を保持する。

**Architecture:** React 19 + Vite + Tailwind のフロントエンドをシェル / プレイヤー / メニュー / ライブラリに分割する。Fastify バックエンドに Drive 検索と本選択の API を追加し、選択時にカレント本のコンテキストを差し替える。設計は `docs/superpowers/specs/2026-12-12-frontend-menu-and-library-design.md` を正とする。

**Tech Stack:** React 19, Vite 8, TypeScript 7, Tailwind CSS 4, Fastify 5, Vitest 5（フロント） / Vitest 3（バックエンド）, rclone

## Global Constraints

- 既存の `frontend/src/player.ts` の純ロジックと 17 件のテストは変更しない（追加のみ可）
- ルーター・状態管理ライブラリ・スリープタイマー・MediaSession の前後トラックは追加しない
- 既存の MediaSession（play / pause / 15秒シーク）は維持する
- localStorage キーは `m0:speed` / `m0:progress:<slug>` / `m0:settings` / `m0:book`、旧 `m0` は初回に移行して削除
- 表示設定は `textSize: "sm"|"md"|"lg"`、`imageHeight: 50|60|70`、`showText: boolean`、`autoAdvance: boolean`
- UI はダークテーマ、操作要素は 44px 以上、`pb-[env(safe-area-inset-bottom)]` を使う
- フロントエンドの変更後は `cd frontend && npm run build`（`tsc --noEmit` + `vite build`）を通す
- バックエンドは `frontend/dist` を配信する。`start.bat` はビルドを自動実行する
- バックエンドの検索・選択 API は設計書 §6 の提案。決定済み仕様と差分があれば、**実装前に設計書を更新**してから合わせる
- 各タスクの最後にテストを実行し、コミットする（メッセージ末尾に `Co-Authored-By: Claude Code <noreply@anthropic.com>`）

---

### Task 1: 設定・進捗の保存モジュール

**Files:**
- Create: `frontend/src/lib/storage.ts`
- Test: `frontend/tests/storage.test.ts`
- Create: `frontend/src/hooks/useSettings.ts`

**Interfaces:**
- Produces:
  - `type TextSize = "sm" | "md" | "lg"`
  - `interface AppSettings { textSize: TextSize; imageHeight: 50 | 60 | 70; showText: boolean; autoAdvance: boolean }`
  - `const DEFAULT_SETTINGS: AppSettings`
  - `function loadSettings(storage?: StorageLike): AppSettings`
  - `function saveSettings(settings: AppSettings, storage?: StorageLike): void`
  - `interface Progress { page: number; position: number }`
  - `function loadProgress(slug: string, storage?: StorageLike): Progress | null`
  - `function saveProgress(slug: string, progress: Progress, storage?: StorageLike): void`
  - `function takeLegacyProgress(storage?: StorageLike): Progress | null`
  - `function useSettings(): [AppSettings, (patch: Partial<AppSettings>) => void]`

- [ ] **Step 1: Write the failing tests**

`frontend/tests/storage.test.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run tests/storage.test.ts`
Expected: FAIL because `src/lib/storage.js` cannot be resolved.

- [ ] **Step 3: Implement storage and the settings hook**

`frontend/src/lib/storage.ts`:

```ts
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
```

`frontend/src/hooks/useSettings.ts`:

```ts
import { useCallback, useState } from "react";
import { loadSettings, saveSettings, type AppSettings } from "../lib/storage";

export function useSettings(): [AppSettings, (patch: Partial<AppSettings>) => void] {
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const update = useCallback((patch: Partial<AppSettings>) => {
    setSettings((previous) => {
      const next = { ...previous, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);
  return [settings, update];
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && npx vitest run tests/storage.test.ts`
Expected: 6 tests pass.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/storage.ts frontend/src/hooks/useSettings.ts frontend/tests/storage.test.ts
git commit -m "feat(frontend): add settings and per-book progress storage" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: API クライアント

**Files:**
- Create: `frontend/src/lib/api.ts`
- Test: `frontend/tests/api.test.ts`
- Modify: `frontend/src/player.ts`（`BookInfo` に `slug?: string` を追加）

**Interfaces:**
- Produces:
  - `class ApiError extends Error { status: number }`
  - `interface BookInfo { slug?: string; title: string; totalPages: number }`（`player.ts` に移動/拡張）
  - `interface DriveFile { path: string; name: string; size: number; modifiedAt: string }`
  - `function fetchBook(): Promise<BookInfo>`
  - `function preparePage(pageNo: number): Promise<PlayerPage>`
  - `function searchDrive(query: string): Promise<DriveFile[]>`
  - `function selectBook(path: string): Promise<BookInfo>`

- [ ] **Step 1: Write the failing tests**

`frontend/tests/api.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, fetchBook, searchDrive, selectBook } from "../src/lib/api";

function mockFetch(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  }));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("api", () => {
  it("fetches the current book", async () => {
    vi.stubGlobal("fetch", mockFetch(200, { slug: "b1", title: "本", totalPages: 10 }));
    await expect(fetchBook()).resolves.toEqual({ slug: "b1", title: "本", totalPages: 10 });
  });

  it("encodes the search query", async () => {
    const fetchMock = mockFetch(200, { files: [] });
    vi.stubGlobal("fetch", fetchMock);
    await searchDrive("吾輩 は 猫");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/drive/search?q=%E5%90%BE%E8%BC%A9%20%E3%81%AF%20%E7%8C%AB",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("posts the selected path", async () => {
    const fetchMock = mockFetch(200, { slug: "b2", title: "本2", totalPages: 5 });
    vi.stubGlobal("fetch", fetchMock);
    await expect(selectBook("Books/本2.pdf")).resolves.toMatchObject({ slug: "b2" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/books/select",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ path: "Books/本2.pdf" }),
      }),
    );
  });

  it("maps error responses to ApiError", async () => {
    vi.stubGlobal("fetch", mockFetch(404, { error: "file not found" }));
    await expect(selectBook("missing.pdf")).rejects.toMatchObject({ status: 404, message: "file not found" });
    await expect(selectBook("missing.pdf")).rejects.toBeInstanceOf(ApiError);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run tests/api.test.ts`
Expected: FAIL because `src/lib/api.js` cannot be resolved.

- [ ] **Step 3: Implement the API client**

`frontend/src/lib/api.ts`:

```ts
import type { BookInfo, PlayerPage } from "../player";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

export interface DriveFile {
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
}

async function request<T>(url: string, init: RequestInit, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      try {
        const body = (await response.json()) as { error?: string; message?: string };
        message = body.message || body.error || message;
      } catch {
        // non-JSON error body
      }
      throw new ApiError(message, response.status);
    }
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new ApiError("タイムアウトしました", 0);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function fetchBook(): Promise<BookInfo> {
  return request<BookInfo>("/api/book", { method: "GET" }, 30_000);
}

export function preparePage(pageNo: number): Promise<PlayerPage> {
  return request<PlayerPage>(
    `/api/pages/${pageNo}/prepare`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    300_000,
  );
}

export async function searchDrive(query: string): Promise<DriveFile[]> {
  const body = await request<{ files: DriveFile[] }>(
    `/api/drive/search?q=${encodeURIComponent(query)}`,
    { method: "GET" },
    60_000,
  );
  return Array.isArray(body.files) ? body.files : [];
}

export function selectBook(path: string): Promise<BookInfo> {
  return request<BookInfo>(
    "/api/books/select",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    },
    180_000,
  );
}
```

`frontend/src/player.ts` の `BookInfo` を次に置き換える:

```ts
export interface BookInfo {
  slug?: string;
  title: string;
  totalPages: number;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && npx vitest run tests/api.test.ts tests/player.test.ts`
Expected: 4 + 17 tests pass.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/api.ts frontend/tests/api.test.ts frontend/src/player.ts
git commit -m "feat(frontend): add typed API client" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: プレイヤーのフック・画面分割

**Files:**
- Create: `frontend/src/components/icons.tsx`
- Create: `frontend/src/components/PlayerScreen.tsx`
- Create: `frontend/src/hooks/usePlayer.ts`
- Modify: `frontend/src/App.tsx`
- Test: 既存 `frontend/tests/player.test.ts` を維持

**Interfaces:**
- Consumes: Task 1 の `AppSettings` / `Progress` / `loadProgress` / `saveProgress` / `loadSettings`、Task 2 の `preparePage` / `fetchBook`
- Produces:
  - `usePlayer(book: BookInfo | null, options: { autoAdvance: boolean }): PlayerController`
  - `interface PlayerController { current, loadedPage, sentences, images, shownPart, sentenceText, preparing, playing, error, progress, canPrev, canNext, currentImage, pageInput, setPageInput, speed, setSpeed, togglePlay, step, submitPage, retry, save, audioRef }`
  - `PlayerScreen(props: { book: BookInfo; onOpenMenu: () => void; controller: PlayerController }): JSX.Element`

- [ ] **Step 1: Move icons**

現在 `App.tsx` にある `PlayIcon` / `PauseIcon` / `PrevIcon` / `NextIcon` を `frontend/src/components/icons.tsx` にそのまま移し、`export` する。`App.tsx` からは import する。

- [ ] **Step 2: Extract usePlayer**

`App.tsx` の次の状態と関数を `frontend/src/hooks/usePlayer.ts` に移す。

- 状態: `totalPages`, `current`, `loadedPage`, `sentences`, `images`, `shownPart`, `sentenceText`, `preparing`, `playing`, `error`, `imageError`, `speed`, `pageInput`
- ref: `audioRef`, `tokenRef`, `totalPagesRef`, `loadedPageRef`, `preparingRef`, `speedRef`, `lastRequestRef`, `lastSavedSecondRef`
- 関数: `save`, `prepareAndPlay`, `togglePlay`, `step`, `submitPage`, `retry`, `handleTimeUpdate`
- effect: 速度保存、MediaSession、pagehide、初期 prepare

変更点:
- `fetch` を `api.preparePage` / `api.fetchBook` に置き換える
- `localStorage` の `m0` / `m0:speed` を `loadProgress(book.slug)` / `saveProgress(book.slug, ...)` / `loadSettings` に置き換える（Task 1）
- `book` が変わるたびに初期 prepare をやり直す（`useEffect` の依存に `book` を入れ、`slug` ごとの ref で管理）
- `autoAdvance` が false のとき、`onEnded` で次ページへ進まない
- MediaSession の `play` / `pause` / `seekbackward` / `seekforward` は維持する

フックの骨格:

```ts
export function usePlayer(book: BookInfo | null, options: { autoAdvance: boolean }) {
  // moved state and refs from App.tsx
  useEffect(() => {
    if (!book) return;
    const saved = loadProgress(book.slug ?? "current") ?? { page: 1, position: 0 };
    void prepareAndPlay(saved.page, saved.position, true);
  }, [book?.slug]);
  // ...
  return { current, loadedPage, sentences, images, shownPart, sentenceText, preparing, playing, error,
    progress, canPrev, canNext, currentImage, pageInput, setPageInput, speed, setSpeed, togglePlay, step, submitPage, retry, save, audioRef };
}
```

- [ ] **Step 3: Extract PlayerScreen**

`App.tsx` の return（プレイヤー部分）を `frontend/src/components/PlayerScreen.tsx` に移す。`PlayerScreen` は `controller` を受け取り、タイトル・進捗・画像・文・操作列・audio を描画する。ヘッダー右上にメニューボタン（`aria-label="メニュー"`、☰ の SVG）を置き、`onOpenMenu` を呼ぶ。

- [ ] **Step 4: App をシェルにする**

`App.tsx` は次のみを持つ。

```tsx
const [book, setBook] = useState<BookInfo | null>(null);
const [error, setError] = useState<string | null>(null);
const [settings, updateSettings] = useSettings();
const controller = usePlayer(book, { autoAdvance: settings.autoAdvance });
useEffect(() => { fetchBook().then(setBook).catch((e) => setError(String(e))); }, []);
return (
  <main>
    {book ? <PlayerScreen book={book} controller={controller} onOpenMenu={() => {}} /> : <p>{error ?? "読み込み中…"}</p>}
  </main>
);
```

このタスクではメニューはまだ開かない（`onOpenMenu` は空関数）。`PlayerScreen` のメニューボタンは表示だけする。

- [ ] **Step 5: Verify**

Run: `cd frontend && npm test && npm run build`
Expected: 27 tests pass（17 + 4 + 6）, build succeeds.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/App.tsx frontend/src/components frontend/src/hooks
git commit -m "refactor(frontend): split the player into a hook and screen" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: 設定フックとメニュー

**Files:**
- Create: `frontend/src/components/MenuDrawer.tsx`
- Modify: `frontend/src/App.tsx`, `frontend/src/components/PlayerScreen.tsx`, `frontend/src/hooks/usePlayer.ts`
- Install dev deps: `@testing-library/react`, `@testing-library/user-event`, `jsdom`
- Test: `frontend/tests/menu.test.tsx`

**Interfaces:**
- `MenuDrawer(props: { open: boolean; settings: AppSettings; onChange: (patch: Partial<AppSettings>) => void; book: BookInfo | null; current: number; totalPages: number; onSelectBook: () => void; onClose: () => void })`

- [ ] **Step 1: Install test dependencies**

```bash
cd frontend
npm install -D @testing-library/react @testing-library/user-event jsdom
```

- [ ] **Step 2: Write the failing test**

`frontend/tests/menu.test.tsx`:

```tsx
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MenuDrawer } from "../src/components/MenuDrawer";
import { DEFAULT_SETTINGS } from "../src/lib/storage";

afterEach(cleanup);

describe("MenuDrawer", () => {
  it("changes settings", () => {
    const onChange = vi.fn();
    render(
      <MenuDrawer open settings={DEFAULT_SETTINGS} onChange={onChange} book={{ title: "本", totalPages: 10 }} current={3} totalPages={10} onSelectBook={() => {}} onClose={() => {}} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "文字サイズ 大" }));
    expect(onChange).toHaveBeenCalledWith({ textSize: "lg" });
    fireEvent.click(screen.getByRole("switch", { name: "自動次ページ送り" }));
    expect(onChange).toHaveBeenCalledWith({ autoAdvance: false });
  });

  it("shows book information and closes", () => {
    const onClose = vi.fn();
    render(
      <MenuDrawer open settings={DEFAULT_SETTINGS} onChange={() => {}} book={{ slug: "b1", title: "本", totalPages: 10 }} current={3} totalPages={10} onSelectBook={() => {}} onClose={onClose} />,
    );
    expect(screen.getByText("本")).toBeTruthy();
    expect(screen.getByText("Page 3 / 10")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(onClose).toHaveBeenCalled();
  });
});
```

- [ ] **Step 3: Implement MenuDrawer**

- `open` が false なら `null`
- 背景オーバーレイ（`aria-hidden`、クリックで `onClose`）、シートは `role="dialog"` `aria-modal="true"` `aria-label="メニュー"`
- 項目:
  - `本を選ぶ` ボタン → `onSelectBook`
  - 表示: 文字サイズ（小/中/大）、画像の高さ（50/60/70vh）、テキスト表示（switch）
  - 自動次ページ送り（switch）
  - この本の情報: `book.title`、`Page ${current} / ${totalPages}`、`book.slug`（ある場合）
  - `閉じる`
- 文字サイズのボタンには `aria-label="文字サイズ 小|中|大"`
- 自動送りの switch は `role="switch"` と `aria-checked`、`aria-label="自動次ページ送り"`
- Esc キーで閉じる（`useEffect` で keydown）

- [ ] **Step 4: Wire settings**

- `App.tsx`: `const [settings, updateSettings] = useSettings();` と `menuOpen` を追加し、`onOpenMenu` で開く
- `PlayerScreen`:
  - 文のサイズ: `settings.textSize` に応じて `text-sm` / `text-base` / `text-lg`
  - 画像の高さ: `style={{ maxHeight: `${settings.imageHeight}vh` }}`
  - `settings.showText === false` のとき文を描画しない
- `usePlayer`: `options.autoAdvance` を `onEnded` に反映する（false なら自動送りしない）

- [ ] **Step 5: Run tests and build**

Run: `cd frontend && npm test && npm run build`
Expected: menu tests pass, existing tests pass, build succeeds.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/MenuDrawer.tsx frontend/src/App.tsx frontend/src/components/PlayerScreen.tsx frontend/src/hooks/usePlayer.ts frontend/tests/menu.test.tsx frontend/package.json frontend/package-lock.json
git commit -m "feat(frontend): add the settings menu" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: ライブラリ（Drive 検索・結果・選択）

**Files:**
- Create: `frontend/src/lib/format.ts`
- Create: `frontend/src/components/LibraryScreen.tsx`
- Test: `frontend/tests/format.test.ts`, `frontend/tests/library.test.tsx`

**Interfaces:**
- `function formatBytes(size: number): string`
- `function formatDate(iso: string): string`
- `LibraryScreen(props: { onSelect: (book: BookInfo) => void; onBack: () => void; currentSlug?: string })`

- [ ] **Step 1: Write the failing format tests**

```ts
import { describe, expect, it } from "vitest";
import { formatBytes, formatDate } from "../src/lib/format";

describe("format", () => {
  it("formats bytes", () => {
    expect(formatBytes(500)).toBe("500 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(12 * 1024 * 1024)).toBe("12.0 MB");
  });

  it("formats dates for ja-JP", () => {
    expect(formatDate("2026-12-10T12:34:56Z")).toMatch(/2026/);
  });
});
```

- [ ] **Step 2: Implement format.ts**

`formatBytes`: B / KB / MB、小数1桁。`formatDate`: `new Date(iso).toLocaleDateString("ja-JP")`（無効値は `""`）。

- [ ] **Step 3: Write the failing library test**

`frontend/tests/library.test.tsx`（`@vitest-environment jsdom`）:

```tsx
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LibraryScreen } from "../src/components/LibraryScreen";

vi.mock("../src/lib/api", () => ({
  searchDrive: vi.fn(async () => [
    { path: "Books/本.pdf", name: "本.pdf", size: 2048, modifiedAt: "2026-12-10T12:34:56Z" },
  ]),
  selectBook: vi.fn(async () => ({ slug: "b1", title: "本", totalPages: 10 })),
}));

afterEach(cleanup);

describe("LibraryScreen", () => {
  it("searches and selects a book", async () => {
    const onSelect = vi.fn();
    render(<LibraryScreen onSelect={onSelect} onBack={() => {}} />);
    fireEvent.change(screen.getByLabelText("検索"), { target: { value: "本" } });
    fireEvent.click(screen.getByRole("button", { name: "検索" }));
    expect(await screen.findByText("本.pdf")).toBeTruthy();
    fireEvent.click(screen.getByText("本.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "この本を選ぶ" }));
    await waitFor(() => expect(onSelect).toHaveBeenCalled());
  });
});
```

- [ ] **Step 4: Implement LibraryScreen**

- 戻るボタン（`onBack`）、見出し「本を選ぶ」、検索入力（`aria-label="検索"`）と検索ボタン
- 検索は Enter またはボタン。300ms デバウンスは入力時のみ（テストはボタン）
- 状態: `idle | loading | error | results`。結果行はボタンで、ファイル名・サイズ・更新日
- 行を選ぶと確認ダイアログ（`role="dialog"`）を表示し、「この本を選ぶ」で `selectBook(path)`
- 実行中はボタンを無効化し「準備中…」。成功で `onSelect(book)`、失敗はエラーと「再試行」
- 現在の本（`currentSlug`）には「再生中」を表示
- 0件は「見つかりません」

- [ ] **Step 5: Run tests and build**

Run: `cd frontend && npm test && npm run build`
Expected: format 2件 + library 1件 + 既存テストが通り、build 成功。

- [ ] **Step 6: Commit**

```bash
git add frontend/src/lib/format.ts frontend/src/components/LibraryScreen.tsx frontend/tests/format.test.ts frontend/tests/library.test.tsx
git commit -m "feat(frontend): add Drive search and book selection UI" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: App シェルと本の切り替え

**Files:**
- Modify: `frontend/src/App.tsx`, `frontend/src/components/LibraryScreen.tsx`
- Test: `frontend/tests/app.test.tsx`

**Interfaces:**
- Consumes: `MenuDrawer`, `LibraryScreen`, `usePlayer`, `useSettings`, `fetchBook`, `takeLegacyProgress`, `saveProgress`, `loadProgress`

- [ ] **Step 1: Implement the shell**

`App.tsx`:

```tsx
const [book, setBook] = useState<BookInfo | null>(null);
const [view, setView] = useState<"player" | "library">("player");
const [menuOpen, setMenuOpen] = useState(false);
const [error, setError] = useState<string | null>(null);
const [settings, updateSettings] = useSettings();
const controller = usePlayer(book, { autoAdvance: settings.autoAdvance });

useEffect(() => {
  fetchBook().then((info) => {
    if (info.slug) {
      const legacy = takeLegacyProgress();
      if (legacy && !loadProgress(info.slug)) saveProgress(info.slug, legacy);
    }
    setBook(info);
  }).catch((e) => setError(String(e)));
}, []);

const onSelect = (info: BookInfo) => {
  setBook(info);
  setView("player");
};
```

- `PlayerScreen` と `LibraryScreen` は常にマウントしたままにし、`view` に応じて `hidden` クラスで非表示にする（audio 再生と検索状態を維持するため）
- `LibraryScreen` に `visible` prop を追加し、表示されたときに検索欄へフォーカスする（Task 5 の `autoFocus` は初回マウント時のみのため）
- 本の切り替え時は `usePlayer` が `book.slug` の変化を検知し、その本の保存位置から初期 prepare をやり直す
- `MenuDrawer` の `onSelectBook` で `setMenuOpen(false); setView("library")`
- `onOpenMenu` で `setMenuOpen(true)`
- エラー時はメッセージと「再試行」

- [ ] **Step 2: Write a smoke test**

`frontend/tests/app.test.tsx`（jsdom）で `vi.mock("../src/lib/api", ...)` し、`fetchBook` が `{slug:"b1",title:"本",totalPages:10}` を返す状態でタイトルとメニューボタンが表示されることを確認する。`usePlayer` は初期 prepare を呼ぶため、`preparePage` のモックも返す（`sentences: []`, `images: []`, `audioUrl: "/audio/1.mp3"`）。

- [ ] **Step 3: Run tests and build**

Run: `cd frontend && npm test && npm run build`
Expected: 全テスト成功、build 成功。

- [ ] **Step 4: Commit**

```bash
git add frontend/src/App.tsx frontend/src/components/LibraryScreen.tsx frontend/tests/app.test.tsx
git commit -m "feat(frontend): wire the menu and library into the app shell" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: バックエンド検索・本選択 API

**Files:**
- Modify: `backend/src/server.ts`, `backend/src/cli.ts`, `backend/tests/server.test.ts`
- Modify: `frontend/src/lib/api.ts`, `frontend/src/components/LibraryScreen.tsx`, `frontend/tests/library.test.tsx`
- Test: `backend/tests/server.test.ts`

**Interfaces:**
- `interface BookSummary { slug: string; title: string; totalPages: number; path?: string }`
- `interface DriveSearchFile { path: string; name: string; size: number; modifiedAt: string; slug: string }`
- `BuildServerOptions`:
  - `getBook: () => BookSummary`
  - `getAudioDir: () => string`
  - `searchDrive?: (query: string) => Promise<DriveSearchFile[]>`
  - `selectBook?: (path: string) => Promise<BookSummary | null>`
  - `resolvePageImage`, `preparePage`, `frontendRoot`, `https` は維持

- [ ] **Step 1: Refactor server options**

`title` / `totalPages` / `audioDir` を関数に置き換える。ルートは毎回 `options.getBook()` / `options.getAudioDir()` を読む。

```ts
export interface BuildServerOptions {
  getBook: () => BookSummary;
  getAudioDir: () => string;
  resolvePageImage: (pageNo: number, part: number) => string | null;
  preparePage: (pageNo: number) => Promise<PlayerPage>;
  searchDrive?: (query: string) => Promise<DriveSearchFile[]>;
  selectBook?: (path: string) => Promise<BookSummary | null>;
  frontendRoot?: string;
  https?: { key: string; cert: string };
}
```

`BookSchema` に `slug` を追加:

```ts
const BookSchema = Type.Object({ slug: Type.String(), title: Type.String(), totalPages: Type.Number() });
```

- [ ] **Step 2: Add routes**

```ts
app.get("/api/book", { schema: { response: { 200: BookSchema } } }, async () => options.getBook());

app.get("/api/drive/search", async (request, reply) => {
  if (!options.searchDrive) return reply.code(404).send({ error: "not found" });
  const { q } = request.query as { q?: string };
  try {
    return { files: await options.searchDrive(q ?? "") };
  } catch (error) {
    return reply.code(500).send({ error: error instanceof Error ? error.message : "search failed" });
  }
});

app.post("/api/books/select", async (request, reply) => {
  if (!options.selectBook) return reply.code(404).send({ error: "not found" });
  const { path } = request.body as { path?: string };
  if (!path) return reply.code(400).send({ error: "path is required" });
  try {
    const book = await options.selectBook(path);
    if (!book) return reply.code(404).send({ error: "file not found" });
    return book;
  } catch (error) {
    return reply.code(500).send({ error: error instanceof Error ? error.message : "select failed" });
  }
});
```

`prepare` のページ範囲と画像ルートは `options.getBook().totalPages` を使う。音声ルートは `options.getAudioDir()` を使う。

- [ ] **Step 3: Current book context in cmdServe**

`cmdServe` を次の構造にする。

```ts
interface CurrentBook { slug: string; dir: string; info: PdfInfo; state: TextState }
let current: CurrentBook = {
  slug,
  dir: bookDir(config, slug),
  info: await ensurePagesInfo(config, bookDir(config, slug), lang),
  state: await loadTextState(bookDir(config, slug), info),
};
```

- `prepare(pageNo)` は先頭で `const { dir, info } = current; let state = current.state;` とし、`ensureTextPage` の結果を `current.state = state` に戻す
- `resolvePageImage` と `sentenceCountsByPart` は `current.dir` / `current.info` を読む
- `getBook: () => ({ slug: current.slug, title: current.state.title, totalPages: current.info.pageCount })`
- `getAudioDir: () => join(current.dir, "audio")`

`searchDrive`:

```ts
async function searchDrive(query: string): Promise<DriveSearchFile[]> {
  const files = await listPdfs(config, defaultRunner);
  const normalized = normalizeSearch(query);
  return files
    .filter((file) => !normalized || normalizeSearch(file.path).includes(normalized))
    .slice(0, 50)
    .map((file) => ({ path: file.path, name: file.name, size: file.size, modifiedAt: file.mtime, slug: slugForFile(file) }));
}
```

`selectBook`（キューに載せて prepare と直列化する）:

```ts
async function selectBook(path: string): Promise<BookSummary | null> {
  const run = queue.then(async () => {
    const files = await listPdfs(config, defaultRunner);
    const file = files.find((item) => item.path === path);
    if (!file) return null;
    const nextSlug = slugForFile(file);
    const nextDir = bookDir(config, nextSlug);
    const dest = join(nextDir, "source.pdf");
    await downloadFile(config, file, dest, defaultRunner);
    verifyDownload(dest, file);
    await mkdir(nextDir, { recursive: true });
    await writeFile(join(nextDir, "drive.json"), JSON.stringify(file, null, 2));
    const nextInfo = await ensurePagesInfo(config, nextDir, lang);
    const nextState = await loadTextState(nextDir, nextInfo);
    current = { slug: nextSlug, dir: nextDir, info: nextInfo, state: nextState };
    return { slug: current.slug, title: current.state.title, totalPages: current.info.pageCount };
  });
  queue = run.then(() => undefined, () => undefined);
  return run;
}
```

`slugForFile`:

```ts
function slugForFile(file: DriveFile): string {
  const base = file.name
    .replace(/\.pdf$/i, "")
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "book";
  const hash = createHash("sha1").update(file.path).digest("hex").slice(0, 8);
  return `${base}-${hash}`;
}
```

必要な import を追加する: `mkdir`, `writeFile`（未 import なら）, `normalizeSearch`, `createHash`, `DriveFile`, `PdfInfo`, `TextState`。

- [ ] **Step 4: Frontend contract for slug and the 50-item cap**

- `frontend/src/lib/api.ts`: add `slug?: string` to `DriveFile`; add `path?: string` to `BookInfo` (in `player.ts`).
- `frontend/src/App.tsx` / `frontend/src/components/LibraryScreen.tsx`: pass `currentPath={book?.path}` and mark the current book when `file.path === currentPath` OR `file.slug === currentSlug` (fallback name base otherwise); disable selecting the current book (aria-disabled/disabled, shows 再生中); show the narrowing notice at `files.length >= 50`.
- `frontend/tests/library.test.tsx`: cover slug-based marking, the disabled current-book row, and the `>= 50` notice.

- [ ] **Step 5: Update server tests**

`backend/tests/server.test.ts` を新しいオプションに合わせ、次を追加する。

- `let book = { slug: "b1", title: "吾輩は猫である", totalPages: 10 }`
- `getBook: () => book`, `getAudioDir: () => audioDir`
- `searchDrive: async (q) => [{ path: "Books/本.pdf", name: "本.pdf", size: 10, modifiedAt: "2026-12-10T00:00:00Z" }].filter(...)`
- `selectBook: async (path) => { if (path !== "Books/本.pdf") return null; book = { slug: "b2", title: "本2", totalPages: 5 }; return book; }`
- `GET /api/drive/search?q=本` が 200 と files（各要素に `slug`）を返す
- `POST /api/books/select {"path":"Books/本.pdf"}` が 200 と b2 を返し、その後 `GET /api/book` が b2 になる
- 不正 body は 400、未知の path は 404

- [ ] **Step 6: Run frontend and backend tests**

Run:
```bash
cd frontend && npm test && npm run build
cd ../backend && npm test && npx tsc --noEmit
```
Expected: フロントの全テスト成功とビルド成功、バックエンドの全テスト成功、tsc クリーン。

- [ ] **Step 7: Commit**

```bash
git add frontend/src/lib/api.ts frontend/src/components/LibraryScreen.tsx frontend/tests/library.test.tsx backend/src/server.ts backend/src/cli.ts backend/tests/server.test.ts
git commit -m "feat(backend): add Drive search and book selection APIs" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8: 統合検証とドキュメント更新

**Files:**
- Modify: `docs/superpowers/design-overview.md`, `README.md`
- Modify: `docs/superpowers/specs/2026-12-12-frontend-menu-and-library-design.md`（状態を「実装済み」に）

- [ ] **Step 1: Run all checks**

```bash
cd frontend && npm test && npm run build
cd ../backend && npm test && npx tsc --noEmit
```

Expected: frontend 54+ tests、backend 79+ tests、すべて成功。

- [ ] **Step 2: Live check**

`start.bat`（またはテスト用ポートの `serve`）で起動し、次を確認する。

- `/api/book` が `{slug,title,totalPages,path}` を返す（path は drive.json 由来）
- `/api/drive/search?q=` が rclone の結果を返し、各要素に `slug` が付く
- 検索結果で現在の本が `path` 一致で「再生中」になり、選択できない
- 別の本を選ぶと `/api/book` が切り替わり、ページ範囲・音声ディレクトリも新本になる
- メニュー開閉、表示設定・自動送りの保存、本ごとの再生位置、旧 `m0` 移行
- スマホ実機の確認はユーザーに委ね、結果を待つ

- [ ] **Step 3: Update documents**

- 設計書の状態を「実装済み（日付）」に変更（Wake Lock はフォローアップとして明記）
- 設計書 §8.4 の「再生を停止して本を切り替えます」を現行本は選択不可に更新
- `design-overview.md` §5 に `/api/book` の `slug`/`path` と検索/選択 API、§6 にメニュー/検索の実装を追記
- `design-overview.md` §11 の残作業を完了に更新
- README に本選択の使い方と API 形状を追記
- 未決事項 F1/F2/F3/F4/F6 を実装内容で更新し、F5（Wake Lock）は未実装のフォローアップと明記

- [ ] **Step 4: Commit**

```bash
git add docs README.md
git commit -m "docs: mark the frontend menu and library as implemented" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## Self-Review

- **Spec coverage:** 設計書 §2 の対象（メニュー、検索、結果、選択、本ごとの位置、表示設定、自動送り、本の情報）は Task 1–7 で実装する。非対象（スリープタイマー、MediaSession 前後トラック、認証、DB、ジョブ、SW）は計画に含めない
- **Placeholder scan:** 各タスクにファイル・関数・テスト・コマンド・期待結果を記載した。App の分割は現在の `App.tsx` の移動として具体的に指定した
- **Type consistency:** `BookInfo` は Task 2 で `slug?` を追加し、Task 3 以降で同じ型を使う。`AppSettings` / `Progress` / `DriveFile` / `BookSummary` の名称を統一した
