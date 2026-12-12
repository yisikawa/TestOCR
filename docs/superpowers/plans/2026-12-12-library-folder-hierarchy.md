# Library フォルダ階層ナビゲーション実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Library 画面で Drive のフォルダを階層でたどって検索フォルダを指定できるようにし、プレイヤーのメニューを左上・ページ表示を右側へ移す。

**Architecture:** バックエンドに「直下フォルダ一覧」API と検索の `folder` パラメータを追加し、本選択は親フォルダのみを走査する。フロントエンドは Library 画面上部にフォルダナビゲーション（現在パス・上へ・サブフォルダ一覧）を置き、その下の検索窓で選択中フォルダ以下を検索する。

**Tech Stack:** Fastify 5 + TypeScript、React 19 + Vite + TypeScript、Tailwind CSS 4、Vitest + Testing Library。

## Global Constraints

- 追加ライブラリは導入しない。
- Drive パスは `/` 区切り。前後スラッシュ除去、連続スラッシュ縮約、`.` セグメント除去、`..` はエラー（`invalid folder path`）。
- `path=""` / `folder=""` は Drive 全体（`gdrive:` ルート）を意味する。
- API 応答: folders は `{path, parent, folders:[{name, path}]}`、search は従来の `{files:[...]}`（最大 50 件）。
- 既存 localStorage キー（`m0:speed`、`m0:progress:<slug>`、`m0:settings`、旧 `m0`）を変更しない。フォルダ選択は永続化しない。
- UI 文言は本計画の文字列をそのまま使う。
- フロントエンドのテスト・ビルドは PowerShell から実行する（Git Bash の小文字 `d:` cwd では Vitest 5 が壊れる）。
- `.env`、`data/`、`backend/scripts/` はコミットしない。
- コミットメッセージ末尾: `Co-Authored-By: Claude Code <noreply@anthropic.com>`

---

### Task 1: バックエンドのフォルダ一覧・フォルダ指定検索・選択検証

**Files:**
- Modify: `backend/src/drive.ts`
- Modify: `backend/src/cli.ts`
- Modify: `backend/src/server.ts`
- Test: `backend/tests/drive.test.ts`
- Test: `backend/tests/server.test.ts`

**Interfaces:**
- Consumes: 既存 `listPdfs(config, runner)`、`remotePath`、`parseLsjson`
- Produces:
  - `normalizeDrivePath(path: string): string`（`..` で `Error("invalid folder path")`）
  - `DriveFolder { name: string; path: string }`
  - `listPdfs(config, runner, rootOverride?: string)`（`undefined` は設定ルート、`""` は Drive 全体）
  - `listSubfolders(config, runner, path: string): Promise<DriveFolder[]>`
  - `GET /api/drive/folders?path=` → `{path, parent, folders}`
  - `GET /api/drive/search?q=&folder=`（`folder` は省略可）
  - `BuildServerOptions.listDriveFolders?: (path: string) => Promise<DriveFolderListing>`

- [ ] **Step 1: drive.ts に正規化・サブフォルダ一覧・ルート上書きを追加**

`backend/src/drive.ts`:

```ts
export interface DriveFolder {
  name: string;
  path: string;
}

export function normalizeDrivePath(path: string): string {
  const segments = path
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
  if (segments.some((segment) => segment === "..")) throw new Error("invalid folder path");
  return segments.join("/");
}

export async function listPdfs(config: M0Config, runner: Runner, rootOverride?: string): Promise<DriveFile[]> {
  const root = rootOverride === undefined
    ? normalizeDrivePath(config.gdriveRoot)
    : normalizeDrivePath(rootOverride);
  const target = remotePath(config, root);
  const result = await runner("rclone", ["lsjson", target, "--recursive", "--files-only", "--include", "*.pdf", "--hash"]);
  const files = parseLsjson(result.stdout);
  return root ? files.map((file) => ({ ...file, path: `${root}/${file.path}` })) : files;
}

export async function listSubfolders(config: M0Config, runner: Runner, path: string): Promise<DriveFolder[]> {
  const normalized = normalizeDrivePath(path);
  const result = await runner("rclone", ["lsjson", remotePath(config, normalized), "--dirs-only", "--max-depth", "1"]);
  const rows = JSON.parse(result.stdout) as Array<Record<string, unknown>>;
  return rows
    .filter((row) => row.IsDir === true)
    .map((row) => {
      const name = String(row.Name);
      return { name, path: normalized ? `${normalized}/${name}` : name };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "ja"));
}
```

`remotePath(config, "")` は `gdrive:` になること（既存実装のまま）。

- [ ] **Step 2: cli.ts の searchDrive / listFolders / selectBook を変更**

`backend/src/cli.ts` の import に `listSubfolders`、`normalizeDrivePath`、`type DriveFolder` を追加し、既存の `searchDrive` / `selectBook` を次の形にする（`config`・`defaultRunner`・`queue`・`lang` は既存のスコープ変数）。

```ts
async function searchDrive(query: string, folder?: string): Promise<DriveSearchFile[]> {
  const files = await listPdfs(config, defaultRunner, folder);
  const normalized = normalizeSearch(query);
  return files
    .filter((file) => !normalized || normalizeSearch(file.path).includes(normalized))
    .slice(0, 50)
    .map((file) => ({ path: file.path, name: file.name, size: file.size, modifiedAt: file.mtime, slug: slugForFile(file) }));
}

async function listFolders(path: string): Promise<{ path: string; parent: string | null; folders: DriveFolder[] }> {
  const normalized = normalizeDrivePath(path);
  const folders = await listSubfolders(config, defaultRunner, normalized);
  const parent = normalized === "" ? null : normalized.includes("/") ? normalized.slice(0, normalized.lastIndexOf("/")) : "";
  return { path: normalized, parent, folders };
}

async function selectBook(path: string): Promise<BookSummary | null> {
  const run = queue.then(async () => {
    const normalizedPath = normalizeDrivePath(path);
    const slash = normalizedPath.lastIndexOf("/");
    const dir = slash === -1 ? "" : normalizedPath.slice(0, slash);
    const files = await listPdfs(config, defaultRunner, dir);
    const file = files.find((item) => item.path === normalizedPath);
    if (!file) return null;
    const nextSlug = slugForFile(file);
    const nextDir = bookDir(config, nextSlug);
    const dest = join(nextDir, "source.pdf");
    await downloadFile(config, file, dest, defaultRunner);
    verifyDownload(dest, file);
    await mkdir(nextDir, { recursive: true });
    await writeFile(join(nextDir, "drive.json"), JSON.stringify(file, null, 2));
    const pagesPath = join(nextDir, "pages.json");
    const nextInfo = existsSync(pagesPath)
      ? await ensurePagesInfo(config, nextDir, lang)
      : await analyzeBook(config, nextDir, lang);
    const nextState = await loadTextState(nextDir, nextInfo);
    current = { slug: nextSlug, path: file.path, dir: nextDir, info: nextInfo, state: nextState };
    return { slug: current.slug, path: current.path, title: current.state.title, totalPages: current.info.pageCount };
  });
  queue = run.then(() => undefined, () => undefined);
  return run;
}
```

`searchDrive` は `folder` が `undefined` なら設定ルート、`""` なら Drive 全体になる。`BuildServerOptions` に `listDriveFolders: listFolders` を追加する。

- [ ] **Step 3: server.ts に folders ルートと folder パラメータを追加**

`backend/src/server.ts` の import に `normalizeDrivePath` を追加し、型とオプションを拡張する。

```ts
export interface DriveFolderEntry { name: string; path: string }
export interface DriveFolderListing { path: string; parent: string | null; folders: DriveFolderEntry[] }

export interface BuildServerOptions {
  // 既存のフィールドはそのまま
  searchDrive?: (query: string, folder?: string) => Promise<DriveSearchFile[]>;
  listDriveFolders?: (path: string) => Promise<DriveFolderListing>;
  // selectBook など既存はそのまま
}
```

`app.after(() => { ... })` 内の検索ルートを次に置き換え、folders ルートをその前に追加する。

```ts
app.get("/api/drive/folders", async (request, reply) => {
  if (!options.listDriveFolders) return reply.code(404).send({ error: "not found" });
  const { path } = request.query as { path?: unknown };
  const folderPath = typeof path === "string" ? path : "";
  try {
    normalizeDrivePath(folderPath);
  } catch {
    return reply.code(400).send({ error: "invalid folder" });
  }
  try {
    return await options.listDriveFolders(folderPath);
  } catch (error) {
    return reply.code(500).send({ error: error instanceof Error ? error.message : "folders failed" });
  }
});
app.get("/api/drive/search", async (request, reply) => {
  if (!options.searchDrive) return reply.code(404).send({ error: "not found" });
  const { q, folder } = request.query as { q?: unknown; folder?: unknown };
  const query = typeof q === "string" ? q : "";
  let folderPath: string | undefined;
  if (typeof folder === "string") {
    try {
      normalizeDrivePath(folder);
    } catch {
      return reply.code(400).send({ error: "invalid folder" });
    }
    folderPath = folder;
  }
  try {
    return { files: await options.searchDrive(query, folderPath) };
  } catch (error) {
    return reply.code(500).send({ error: error instanceof Error ? error.message : "search failed" });
  }
});
```

- [ ] **Step 4: drive のテストを追加**

`backend/tests/drive.test.ts` に追加（import に `listSubfolders`, `normalizeDrivePath` を追加）:

```ts
it("lists immediate subfolders with full paths, sorted", async () => {
  const calls: string[][] = [];
  const config = loadConfig({ M0_GDRIVE_REMOTE: "gdrive:" });
  const folders = await listSubfolders(config, async (_cmd, args) => {
    calls.push(args);
    return {
      stdout: JSON.stringify([
        { Name: "b", Path: "b", IsDir: true },
        { Name: "a", Path: "a", IsDir: true },
        { Name: "x.pdf", Path: "x.pdf", IsDir: false },
      ]),
      stderr: "",
    };
  }, "Doc/2024books");
  expect(folders).toEqual([
    { name: "a", path: "Doc/2024books/a" },
    { name: "b", path: "Doc/2024books/b" },
  ]);
  expect(calls[0]).toEqual(["lsjson", "gdrive:Doc/2024books", "--dirs-only", "--max-depth", "1"]);
});

it("lists root subfolders without a prefix", async () => {
  const calls: string[][] = [];
  const config = loadConfig({ M0_GDRIVE_REMOTE: "gdrive:" });
  const folders = await listSubfolders(config, async (_cmd, args) => {
    calls.push(args);
    return { stdout: JSON.stringify([{ Name: "Doc", Path: "Doc", IsDir: true }]), stderr: "" };
  }, "");
  expect(folders).toEqual([{ name: "Doc", path: "Doc" }]);
  expect(calls[0]).toEqual(["lsjson", "gdrive:", "--dirs-only", "--max-depth", "1"]);
});

it("normalizes paths and rejects traversal", () => {
  expect(normalizeDrivePath("/Doc//2024books/")).toBe("Doc/2024books");
  expect(normalizeDrivePath("./Doc/./a")).toBe("Doc/a");
  expect(() => normalizeDrivePath("Doc/../secret")).toThrow(/invalid folder path/);
});

it("lists PDFs under an overridden root and the whole remote", async () => {
  const calls: string[][] = [];
  const config = loadConfig({ M0_GDRIVE_REMOTE: "gdrive:", M0_GDRIVE_ROOT: "Books" });
  const runner = async (_cmd: string, args: string[]) => {
    calls.push(args);
    return { stdout: JSON.stringify([{ Path: "a.pdf", Name: "a.pdf", Size: 1, ModTime: "t", Hashes: {} }]), stderr: "" };
  };
  const scoped = await listPdfs(config, runner, "Doc/2024books");
  expect(scoped[0]?.path).toBe("Doc/2024books/a.pdf");
  const whole = await listPdfs(config, runner, "");
  expect(whole[0]?.path).toBe("a.pdf");
  expect(calls[0]).toEqual(["lsjson", "gdrive:Doc/2024books", "--recursive", "--files-only", "--include", "*.pdf", "--hash"]);
  expect(calls[1]).toEqual(["lsjson", "gdrive:", "--recursive", "--files-only", "--include", "*.pdf", "--hash"]);
});
```

- [ ] **Step 5: server のテストを追加**

`backend/tests/server.test.ts` の既存の検索テストの形に合わせて追加（fake の searchDrive を `(query, folder) => ...` に、`listDriveFolders` を追加）:

```ts
it("lists drive folders and rejects traversal", async () => {
  const app = buildServer({
    // 既存の必須オプション
    listDriveFolders: async (path) => ({
      path,
      parent: path === "" ? null : "",
      folders: [{ name: "Doc", path: "Doc" }],
    }),
    searchDrive: async () => [],
  });
  const root = await app.inject({ method: "GET", url: "/api/drive/folders" });
  expect(root.statusCode).toBe(200);
  expect(root.json()).toEqual({ path: "", parent: null, folders: [{ name: "Doc", path: "Doc" }] });
  const nested = await app.inject({ method: "GET", url: "/api/drive/folders?path=Doc" });
  expect(nested.json()).toMatchObject({ path: "Doc" });
  const bad = await app.inject({ method: "GET", url: "/api/drive/folders?path=Doc/../x" });
  expect(bad.statusCode).toBe(400);
});

it("passes the folder to search and treats an array folder as absent", async () => {
  const calls: Array<{ query: string; folder?: string }> = [];
  const app = buildServer({
    // 既存の必須オプション
    searchDrive: async (query, folder) => {
      calls.push({ query, folder });
      return [];
    },
  });
  await app.inject({ method: "GET", url: "/api/drive/search?q=ai&folder=Doc%2F2024books" });
  await app.inject({ method: "GET", url: "/api/drive/search?q=ai&folder=a&folder=b" });
  expect(calls[0]).toEqual({ query: "ai", folder: "Doc/2024books" });
  expect(calls[1]).toEqual({ query: "ai", folder: undefined });
});
```

- [ ] **Step 6: テストと型チェック（PowerShell）**

Run: `cd D:\LLMProjects\TestOCR\backend; npm test; npx tsc --noEmit`
Expected: 既存 + 追加テストがすべて PASS、tsc エラーなし。

- [ ] **Step 7: コミット**

```bash
git add backend/src/drive.ts backend/src/cli.ts backend/src/server.ts backend/tests/drive.test.ts backend/tests/server.test.ts
git commit -m "feat(backend): add drive folder listing and folder-scoped search"
```

---

### Task 2: フロントエンド API クライアントと Library の階層ナビゲーション

**Files:**
- Modify: `frontend/src/lib/api.ts`
- Modify: `frontend/src/components/LibraryScreen.tsx`
- Test: `frontend/tests/api.test.ts`
- Test: `frontend/tests/library.test.tsx`

**Interfaces:**
- Consumes: Task 1 の `GET /api/drive/folders`、`GET /api/drive/search?folder=`
- Produces:
  - `DriveFolder { name: string; path: string }`
  - `DriveFolderListing { path: string; parent: string | null; folders: DriveFolder[] }`
  - `fetchDriveFolders(path: string): Promise<DriveFolderListing>`
  - `searchDrive(query: string, folder?: string): Promise<DriveFile[]>`

- [ ] **Step 1: api.ts を拡張**

```ts
export interface DriveFolder { name: string; path: string }
export interface DriveFolderListing { path: string; parent: string | null; folders: DriveFolder[] }

export function fetchDriveFolders(path: string): Promise<DriveFolderListing> {
  const suffix = path ? `?path=${encodeURIComponent(path)}` : "";
  return request<DriveFolderListing>(`/api/drive/folders${suffix}`, { method: "GET" }, 30_000);
}

export async function searchDrive(query: string, folder?: string): Promise<DriveFile[]> {
  const params = new URLSearchParams({ q: query });
  if (folder !== undefined) params.set("folder", folder);
  const body = await request<{ files: DriveFile[] }>(
    `/api/drive/search?${params.toString()}`,
    { method: "GET" },
    60_000,
  );
  return Array.isArray(body.files) ? body.files : [];
}
```

`URLSearchParams` は `folder=` を生成し、サーバーは空文字を Drive 全体として扱う。

- [ ] **Step 2: LibraryScreen にフォルダ状態と取得を追加**

state/ref（既存のものに追加）:

```ts
const [folderPath, setFolderPath] = useState("");
const [folderParent, setFolderParent] = useState<string | null>(null);
const [subfolders, setSubfolders] = useState<DriveFolder[]>([]);
const [foldersStatus, setFoldersStatus] = useState<"loading" | "ready" | "error">("loading");
const [foldersError, setFoldersError] = useState<string | null>(null);
const folderIdRef = useRef(0);
const foldersLoadedRef = useRef(false);

const loadFolders = useCallback(async (path: string) => {
  const id = ++folderIdRef.current;
  setFoldersStatus("loading");
  setFoldersError(null);
  try {
    const listing = await fetchDriveFolders(path);
    if (id !== folderIdRef.current) return;
    setFolderPath(listing.path);
    setFolderParent(listing.parent);
    setSubfolders(listing.folders);
    setFoldersStatus("ready");
  } catch (error) {
    if (id !== folderIdRef.current) return;
    setFoldersError(errorMessage(error));
    setFoldersStatus("error");
  }
}, []);

useEffect(() => {
  if (!visible || foldersLoadedRef.current) return;
  foldersLoadedRef.current = true;
  void loadFolders("");
}, [visible, loadFolders]);
```

フォルダ移動:

```ts
const goToFolder = (path: string) => {
  cancelDebounce();
  searchIdRef.current += 1;
  setQuery("");
  setFiles([]);
  setTruncated(false);
  setSearchError(null);
  setStatus("idle");
  void loadFolders(path);
};
const goUp = () => {
  if (folderParent === null) return;
  goToFolder(folderParent);
};
```

`runSearch` の検索呼び出しを `searchDrive(trimmed, folderPath)` に変更する。

- [ ] **Step 3: フォルダ UI を検索フォームの上に追加**

ヘッダーの直後、`<form role="search">` の前に置く。文言は固定。

```tsx
<section aria-label="検索フォルダ" className="flex flex-col gap-2">
  <div className="flex items-center gap-2">
    <button
      type="button"
      onClick={goUp}
      disabled={folderParent === null || foldersStatus === "loading"}
      className="min-h-11 min-w-16 rounded-lg bg-slate-800 px-4 font-medium text-slate-100 transition active:bg-slate-700 disabled:opacity-50"
    >
      上へ
    </button>
    <p className="min-w-0 flex-1 truncate text-sm text-slate-300">
      検索フォルダ: Drive{folderPath ? ` / ${folderPath.split("/").join(" / ")}` : ""}
    </p>
  </div>
  {foldersStatus === "loading" ? (
    <p role="status" className="text-sm text-slate-400">フォルダを読み込み中…</p>
  ) : null}
  {foldersStatus === "error" ? (
    <div role="alert" className="rounded-lg bg-slate-900 p-3 text-sm text-red-300">
      <p>フォルダの取得に失敗しました: {foldersError}</p>
      <button
        type="button"
        onClick={() => void loadFolders(folderPath)}
        className="mt-2 min-h-11 rounded-lg bg-slate-700 px-4 font-medium text-slate-50 transition active:bg-slate-600"
      >
        再試行
      </button>
    </div>
  ) : null}
  {foldersStatus === "ready" && subfolders.length === 0 ? (
    <p className="text-sm text-slate-400">サブフォルダはありません</p>
  ) : null}
  {subfolders.length > 0 ? (
    <ul aria-label="サブフォルダ" className="flex flex-col gap-2">
      {subfolders.map((folder) => (
        <li key={folder.path}>
          <button
            type="button"
            onClick={() => goToFolder(folder.path)}
            className="flex min-h-11 w-full items-center gap-3 rounded-lg bg-slate-900 px-3 py-2 text-left text-sm text-slate-100 transition active:bg-slate-800"
          >
            <span className="min-w-0 flex-1 truncate">{folder.name}</span>
            <span aria-hidden="true" className="text-slate-400">›</span>
          </button>
        </li>
      ))}
    </ul>
  ) : null}
  <p className="text-sm text-slate-400">このフォルダ以下を検索します</p>
</section>
```

- [ ] **Step 4: 既存テストのモックを更新し、新規テストを追加**

`frontend/tests/library.test.tsx` と `frontend/tests/app.test.tsx` の `vi.mock("../src/lib/api", ...)` に `fetchDriveFolders` を追加する。既定は `{ path: "", parent: null, folders: [] }` を返す。

追加テスト（library.test.tsx）:

1. 初期表示で `fetchDriveFolders("")` が呼ばれ、「検索フォルダ: Drive」と表示される。
2. ルートに `Doc` を返し、`Doc` をタップすると `fetchDriveFolders("Doc")` が呼ばれ、`検索フォルダ: Drive / Doc` と `上へ` が有効になる。
3. `Doc` → `2024books` と移動した後、`上へ` で `fetchDriveFolders("Doc")` が呼ばれる。
4. 検索語と結果がある状態でフォルダを移動すると、検索窓が空になり結果が消える。
5. 検索実行時に `searchDrive("本", "Doc/2024books")` が呼ばれる。
6. フォルダ取得失敗で `フォルダの取得に失敗しました` と `再試行` が表示され、再試行で再取得する。

`api.test.ts` に追加:

```ts
it("fetches folders with an encoded path", async () => {
  // fetch をモックし、URL が /api/drive/folders?path=Doc%2F2024books であること
});
it("passes folder to search", async () => {
  // URL が /api/drive/search?q=...&folder=Doc%2F2024books であること
});
```

- [ ] **Step 5: テストとビルド（PowerShell）**

Run: `cd D:\LLMProjects\TestOCR\frontend; npm test; npm run build`
Expected: すべて PASS、build 成功。

- [ ] **Step 6: コミット**

```bash
git add frontend/src/lib/api.ts frontend/src/components/LibraryScreen.tsx frontend/tests/api.test.ts frontend/tests/library.test.tsx frontend/tests/app.test.tsx
git commit -m "feat(frontend): browse drive folders in the library"
```

---

### Task 3: プレイヤーヘッダー配置（メニュー左上・ページ表示右側）

**Files:**
- Modify: `frontend/src/components/PlayerScreen.tsx`
- Test: `frontend/tests/player-screen.test.tsx`（新規）

**Interfaces:**
- Consumes: `PlayerScreenProps`（既存）
- Produces: なし（表示のみ）

- [ ] **Step 1: ヘッダーを組み替える**

`PlayerScreen.tsx` の `<header>` を次に置き換える。

```tsx
<header className="flex items-start gap-2">
  <button
    type="button"
    onClick={onOpenMenu}
    className={iconButtonClass}
    aria-label="メニュー"
    title="メニュー"
  >
    <MenuIcon />
  </button>
  <div className="min-w-0 flex-1">
    <h1 className="text-base font-medium leading-snug [overflow-wrap:anywhere]">{book.title}</h1>
  </div>
  <p className="shrink-0 pt-2 text-right text-sm text-slate-400">{controller.progress}</p>
</header>
```

- [ ] **Step 2: 配置のテストを追加**

`frontend/tests/player-screen.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PlayerScreen } from "../src/components/PlayerScreen";
import { DEFAULT_SETTINGS } from "../src/lib/storage";
import type { PlayerController } from "../src/hooks/usePlayer";

const controller = {
  progress: "Page 1 / 9 (1/2)",
  playing: false,
  canPrev: false,
  canNext: true,
  currentImage: null,
  imageError: false,
  sentenceText: "",
  error: null,
  speed: 1,
  pageInput: "1",
  audioRef: { current: null },
  togglePlay: () => {},
  step: () => {},
  setSpeed: () => {},
  setPageInput: () => {},
  submitPage: () => {},
  retry: () => {},
  setImageError: () => {},
} as unknown as PlayerController;

describe("PlayerScreen header", () => {
  it("puts the menu first and the page progress last", () => {
    render(
      <PlayerScreen
        book={{ title: "テスト本", totalPages: 9 }}
        onOpenMenu={() => {}}
        controller={controller}
        settings={DEFAULT_SETTINGS}
      />,
    );
    const menu = screen.getByRole("button", { name: "メニュー" });
    const title = screen.getByRole("heading", { name: "テスト本" });
    const progress = screen.getByText("Page 1 / 9 (1/2)");
    expect(menu.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(title.compareDocumentPosition(progress) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
```

- [ ] **Step 3: テストとビルド（PowerShell）**

Run: `cd D:\LLMProjects\TestOCR\frontend; npm test; npm run build`
Expected: すべて PASS、build 成功。

- [ ] **Step 4: コミット**

```bash
git add frontend/src/components/PlayerScreen.tsx frontend/tests/player-screen.test.tsx
git commit -m "feat(frontend): move the menu button left and the page counter right"
```

---

### Task 4: ドキュメント更新と最終確認

**Files:**
- Modify: `README.md`
- Modify: `docs/superpowers/design-overview.md`
- Modify: `docs/superpowers/specs/2026-12-12-frontend-menu-and-library-design.md`
- Modify: `docs/superpowers/specs/2026-12-12-library-folder-hierarchy-design.md`（状態・実装メモ）

- [ ] **Step 1: README の API 表と使い方を更新**

- `GET /api/drive/folders?path=` を追加（応答 `{path, parent, folders}`）
- 検索の `folder` パラメータ、ルート外の本も選択できることを追記
- 使い方: フォルダをたどって指定し、その下を検索する手順に更新
- プレイヤーのメニュー位置・ページ表示位置の記述を更新

- [ ] **Step 2: design-overview と既存 spec を更新**

- 画面構成図のヘッダーを `[☰] タイトル … Page` に変更
- Library のフォルダ階層ナビゲーションを追記
- 既存 spec の Library 画面節に、フォルダ指定が追加された旨を追記

- [ ] **Step 3: 全体テスト（PowerShell）**

Run: `cd D:\LLMProjects\TestOCR\frontend; npm test; npm run build`
Run: `cd D:\LLMProjects\TestOCR\backend; npm test; npx tsc --noEmit`
Expected: すべて PASS。

- [ ] **Step 4: コミット**

```bash
git add README.md docs/superpowers/design-overview.md docs/superpowers/specs/2026-12-12-frontend-menu-and-library-design.md docs/superpowers/specs/2026-12-12-library-folder-hierarchy-design.md
git commit -m "docs: document the library folder hierarchy and player header"
```
