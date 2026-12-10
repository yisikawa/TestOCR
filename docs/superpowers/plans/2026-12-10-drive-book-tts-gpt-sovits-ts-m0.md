# M0 スパイク実装計画 v2 — GPT-SoVITS + TypeScript

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 横書き日本語の実本 1 冊で「rclone 取得 → MuPDF.js 解析 → Document AI OCR → TypeScript テキスト処理 → GPT-SoVITS 音声化 → Fastify プレイヤー → iPhone 再生」を通し、GPT-SoVITS / MuPDF.js / TypeScript の既定を確定する。

**Architecture:** `spikes/m0/` に使い捨ての TypeScript CLI（Node.js 24 ESM）を置き、`data/m0/<slug>/` の JSON を中間成果物にする。GPT-SoVITS は `api_v2.py`（`127.0.0.1:9880`）の別サービスとして HTTP で呼ぶ。M0 のプレイヤーは Fastify + TypeBox + 素の HTML/JS で、HTTP Range と PWA シェルだけを検証する。本番構成（`backend/` / `frontend/`）は M1 で作る。

**Tech Stack:** Node.js 24 LTS / TypeScript 5 / Fastify 5 / TypeBox / MuPDF.js（`mupdf`）/ `@google-cloud/documentai` / Drizzle ORM + better-sqlite3 / GPT-SoVITS v2 / ffmpeg・ffprobe / rclone / Caddy / Vitest / npm

## Global Constraints

- ホストは Windows 11 Home、GPU は **RTX 3060 12GB**。Node.js 24 LTS、ffmpeg、rclone は導入済み。rclone は `D:\rclone-v1.73.1\rclone.exe` にあり PATH に無いので、PATH 追加かフルパス指定をする。Caddy と Google Cloud SDK は未導入。
- アプリのバックエンドは **TypeScript 一本**。Python は GPT-SoVITS の別サービスと NDLOCR の CLI にのみ使う。アプリコードに Python を入れない。
- TTS は **GPT-SoVITS v2 単独**。edge-tts / Google Cloud TTS / フォールバック TTS は使わない。GPT-SoVITS の停止・OOM はジョブをエラーにし、キャッシュ済みの章は再生できる。
- ホスト GPU は RTX 3060 12GB。GPT-SoVITS v2 の実測は VRAM 約 3.9GB、RTF 0.45（ja）/ 0.49（en）。生成は並列 1。
- 音声は文単位 GPT-SoVITS → MP3 96kbps / 24kHz / mono → 章結合。文間 120ms、段落間 400ms。
- PDF は MuPDF.js（AGPL / 商用）。v1 の PyMuPDF と同じライセンス条件。個人利用の範囲で使う。
- OCR は Google Document AI（Node.js SDK）。月 1,000 ページ無料枠。TTS の本文は外部に送らない。
- M0 のコードは `spikes/m0/` に置く使い捨てコード。M1 で `backend/` / `frontend/` に作り直す。M0 では SQLite を Drizzle のスモークテストにだけ使い、パイプラインの中間成果物は JSON に保存する。
- 実本はユーザーが実行時に指定する。iPhone を主対象に実機検証する。
- 秘密情報（`GOOGLE_APPLICATION_CREDENTIALS`）と `data/` はコミットしない。ログに本文・OCR テキストを書かない。
- 各タスクの最後にコミットする。テストは `spikes/m0` で `npm test`、型検査は `npm run build` を使う。

---

## ファイル構成

```text
TestOCR/
  spikes/m0/
    package.json
    tsconfig.json
    .env.example
    README.md
    src/
      config.ts          # env 読み込み
      db.ts              # Drizzle + better-sqlite3 スモーク
      doctor.ts          # rclone / ffmpeg / GPT-SoVITS / 資格情報の確認
      drive.ts           # rclone 一覧・ダウンロード・検索正規化
      pdf.ts             # MuPDF.js 解析・300 DPI 描画・見開き分割
      ocr.ts             # OcrEngine / Document AI / gzip 保存
      text.ts            # クリーニング・章・文・言語・TTS テキスト
      tts.ts             # GPT-SoVITS クライアント・キャッシュ・章結合
      server.ts          # Fastify プレイヤー（Range / OpenAPI）
      cli.ts             # サブコマンド
      player/index.html  # 最小 PWA プレイヤー
    tests/
      config.test.ts
      db.test.ts
      doctor.test.ts
      drive.test.ts
      pdf.test.ts
      ocr.test.ts
      text.test.ts
      tts.test.ts
      server.test.ts
      cli.test.ts
  data/m0/
    sa.json
    <slug>/
      source.pdf
      pages.json
      ocr/p0001_0.json.gz
      text.json
      tts_cache/<key>.mp3
      audio/chapter_0.mp3
      timings/chapter_0.json
      tmp/p0001.jpg
  Caddyfile
  docs/superpowers/specs/2026-12-10-drive-book-tts-gpt-sovits-ts-design.md
```

- M0 は `spikes/m0` の独立 npm パッケージ。M1 でルートの npm workspaces に移す。
- 中間成果物は JSON。音声は `data/m0/<slug>/` に保存する。
- `data/` は git 管理外。`spikes/m0/.env` も git 管理外。

---

## Task 1: スパイク基盤・設定・SQLite スモーク・doctor

**Files:**
- Create: `spikes/m0/package.json`
- Create: `spikes/m0/tsconfig.json`
- Create: `spikes/m0/.env.example`
- Create: `spikes/m0/README.md`
- Create: `spikes/m0/src/config.ts`
- Create: `spikes/m0/src/db.ts`
- Create: `spikes/m0/src/doctor.ts`
- Test: `spikes/m0/tests/config.test.ts`
- Test: `spikes/m0/tests/db.test.ts`
- Test: `spikes/m0/tests/doctor.test.ts`

**Interfaces:**
- Produces: `M0Config`, `loadConfig(env)`, `bookDir(config, slug)`
- Produces: `books` Drizzle table, `openDb(path)`
- Produces: `Check`, `runDoctor(config, runner?, fetchImpl?)`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/config.test.ts`:

```ts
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
```

`spikes/m0/tests/db.test.ts`:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { books, openDb } from "../src/db.js";

describe("openDb", () => {
  it("creates the books table and inserts a row", () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-db-"));
    const db = openDb(join(dir, "app.db"));
    db.insert(books).values({ id: "b1", title: "テスト本", createdAt: "2026-12-10T00:00:00Z" }).run();
    expect(db.select().from(books).all()).toEqual([{ id: "b1", title: "テスト本", createdAt: "2026-12-10T00:00:00Z" }]);
  });
});
```

`spikes/m0/tests/doctor.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { runDoctor } from "../src/doctor.js";

describe("runDoctor", () => {
  it("reports tools and GPT-SoVITS availability", async () => {
    const config = loadConfig({ M0_DOCAI_PROJECT: "p", M0_DOCAI_LOCATION: "us", M0_DOCAI_PROCESSOR_ID: "x" });
    const checks = await runDoctor(
      config,
      async (cmd) => {
        if (cmd === "rclone") return { stdout: "rclone v1.73.1", stderr: "" };
        throw new Error(`${cmd} not found`);
      },
      async () => ({ ok: false, status: 503 }) as Response
    );
    expect(checks.find((check) => check.name === "rclone")?.ok).toBe(true);
    expect(checks.find((check) => check.name === "ffmpeg")?.ok).toBe(false);
    expect(checks.find((check) => check.name === "gpt-sovits")?.ok).toBe(false);
  });
});
```

- [ ] **Step 2: テストを失敗させる**

Run:

```powershell
cd spikes/m0
npm test
```

Expected: `Cannot find module '../src/config.js'` などで失敗する。

- [ ] **Step 3: 実装する**

`spikes/m0/package.json`:

```json
{
  "name": "m0-spike-ts",
  "private": true,
  "type": "module",
  "engines": { "node": ">=24" },
  "scripts": {
    "dev": "tsx src/cli.ts",
    "build": "tsc --noEmit",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "@fastify/static": "^8.0.0",
    "@fastify/swagger": "^9.0.0",
    "@google-cloud/documentai": "^10.0.0",
    "@sinclair/typebox": "^0.34.0",
    "better-sqlite3": "^12.0.0",
    "dotenv": "^16.4.0",
    "drizzle-orm": "^0.44.0",
    "fastify": "^5.0.0",
    "mupdf": "^1.0.0"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.0",
    "@types/node": "^24.0.0",
    "pdf-lib": "^1.17.0",
    "tsx": "^4.19.0",
    "typescript": "^5.7.0",
    "vitest": "^3.0.0"
  }
}
```

`spikes/m0/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "types": ["node"],
    "rootDir": ".",
    "noEmit": true
  },
  "include": ["src/**/*.ts", "tests/**/*.ts"]
}
```

`spikes/m0/.env.example`:

```dotenv
M0_DATA_DIR=./data/m0
M0_GDRIVE_REMOTE=gdrive:
M0_GDRIVE_ROOT=Books
M0_DOCAI_PROJECT=your-project-id
M0_DOCAI_LOCATION=us
M0_DOCAI_PROCESSOR_ID=your-processor-id
GOOGLE_APPLICATION_CREDENTIALS=./data/m0/sa.json
M0_GPT_SOVITS_ENDPOINT=http://127.0.0.1:9880
M0_GPT_SOVITS_MODEL_VERSION=v2
M0_GPT_SOVITS_REFERENCE_WAV=./data/m0/voices/ref_ja.wav
M0_GPT_SOVITS_REFERENCE_TEXT=こんにちは。私は音声アシスタントです。
M0_GPT_SOVITS_PROMPT_LANG=ja
M0_GPT_SOVITS_SPEED=1.0
M0_OCR_DPI=300
M0_OCR_JPEG_QUALITY=90
M0_AUDIO_BITRATE=96k
M0_AUDIO_SAMPLE_RATE=24000
```

`spikes/m0/src/config.ts`:

```ts
import { resolve } from "node:path";

export interface M0Config {
  dataDir: string;
  gdriveRemote: string;
  gdriveRoot: string;
  docaiProject: string;
  docaiLocation: string;
  docaiProcessorId: string;
  googleCredentials: string | undefined;
  ocrDpi: number;
  ocrJpegQuality: number;
  spreadThreshold: number;
  textLayerMinChars: number;
  gptSovitsEndpoint: string;
  gptSovitsModelVersion: string;
  gptSovitsReferenceWav: string;
  gptSovitsReferenceText: string;
  gptSovitsPromptLang: string;
  gptSovitsSpeed: number;
  gptSovitsTimeoutMs: number;
  sentencePauseMs: number;
  paragraphPauseMs: number;
  audioBitrate: string;
  audioSampleRate: number;
}

function numberEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`invalid number: ${value}`);
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): M0Config {
  return {
    dataDir: env.M0_DATA_DIR ?? "data/m0",
    gdriveRemote: env.M0_GDRIVE_REMOTE ?? "gdrive:",
    gdriveRoot: env.M0_GDRIVE_ROOT ?? "Books",
    docaiProject: env.M0_DOCAI_PROJECT ?? "",
    docaiLocation: env.M0_DOCAI_LOCATION ?? "us",
    docaiProcessorId: env.M0_DOCAI_PROCESSOR_ID ?? "",
    googleCredentials: env.GOOGLE_APPLICATION_CREDENTIALS,
    ocrDpi: numberEnv(env.M0_OCR_DPI, 300),
    ocrJpegQuality: numberEnv(env.M0_OCR_JPEG_QUALITY, 90),
    spreadThreshold: numberEnv(env.M0_SPREAD_THRESHOLD, 1.15),
    textLayerMinChars: numberEnv(env.M0_TEXT_LAYER_MIN_CHARS, 40),
    gptSovitsEndpoint: env.M0_GPT_SOVITS_ENDPOINT ?? "http://127.0.0.1:9880",
    gptSovitsModelVersion: env.M0_GPT_SOVITS_MODEL_VERSION ?? "v2",
    gptSovitsReferenceWav: env.M0_GPT_SOVITS_REFERENCE_WAV ?? "./data/m0/voices/ref_ja.wav",
    gptSovitsReferenceText: env.M0_GPT_SOVITS_REFERENCE_TEXT ?? "",
    gptSovitsPromptLang: env.M0_GPT_SOVITS_PROMPT_LANG ?? "ja",
    gptSovitsSpeed: numberEnv(env.M0_GPT_SOVITS_SPEED, 1.0),
    gptSovitsTimeoutMs: numberEnv(env.M0_GPT_SOVITS_TIMEOUT_MS, 120_000),
    sentencePauseMs: numberEnv(env.M0_SENTENCE_PAUSE_MS, 120),
    paragraphPauseMs: numberEnv(env.M0_PARAGRAPH_PAUSE_MS, 400),
    audioBitrate: env.M0_AUDIO_BITRATE ?? "96k",
    audioSampleRate: numberEnv(env.M0_AUDIO_SAMPLE_RATE, 24000),
  };
}

export function bookDir(config: M0Config, slug: string): string {
  return resolve(config.dataDir, slug);
}
```

`spikes/m0/src/db.ts`:

```ts
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";

export const books = sqliteTable("books", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  createdAt: text("created_at").notNull(),
});

export function openDb(path: string) {
  const sqlite = new Database(path);
  sqlite.pragma("journal_mode = WAL");
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS books (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL)"
  );
  return drizzle(sqlite);
}
```

`spikes/m0/src/doctor.ts`:

```ts
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import type { M0Config } from "./config.js";

const execFileAsync = promisify(execFile);

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export type Runner = (cmd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

export const defaultRunner: Runner = async (cmd, args) => {
  const result = await execFileAsync(cmd, args, { encoding: "utf8", windowsHide: true });
  return { stdout: result.stdout, stderr: result.stderr };
};

export async function runDoctor(
  config: M0Config,
  runner: Runner = defaultRunner,
  fetchImpl: typeof fetch = fetch
): Promise<Check[]> {
  const checks: Check[] = [];
  for (const tool of ["rclone", "ffmpeg", "ffprobe"]) {
    try {
      const result = await runner(tool, ["--version"]);
      checks.push({ name: tool, ok: true, detail: result.stdout.split("\n")[0] ?? "" });
    } catch (error) {
      checks.push({ name: tool, ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }
  checks.push({
    name: "credentials",
    ok: Boolean(config.googleCredentials && existsSync(config.googleCredentials)),
    detail: config.googleCredentials ?? "GOOGLE_APPLICATION_CREDENTIALS is not set",
  });
  checks.push({
    name: "documentai",
    ok: Boolean(config.docaiProject && config.docaiLocation && config.docaiProcessorId),
    detail: `${config.docaiProject || "-"}/${config.docaiLocation || "-"}/${config.docaiProcessorId || "-"}`,
  });
  try {
    const response = await fetchImpl(`${config.gptSovitsEndpoint.replace(/\/+$/, "")}/docs`);
    checks.push({ name: "gpt-sovits", ok: response.ok, detail: `HTTP ${response.status}` });
  } catch (error) {
    checks.push({ name: "gpt-sovits", ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  return checks;
}
```

- [ ] **Step 4: 依存をインストールする**

```powershell
cd spikes/m0
npm install
```

Expected: `node_modules` が作成される。`better-sqlite3` のプリビルドが無い場合は Node 24 の ABI を確認する。

- [ ] **Step 5: テストと型検査を通す**

```powershell
cd spikes/m0
npm test
npm run build
```

Expected: 3 test files passed、型エラーなし。

- [ ] **Step 6: コミット**

```bash
git add spikes/m0/package.json spikes/m0/tsconfig.json spikes/m0/.env.example spikes/m0/README.md spikes/m0/src/config.ts spikes/m0/src/db.ts spikes/m0/src/doctor.ts spikes/m0/tests/config.test.ts spikes/m0/tests/db.test.ts spikes/m0/tests/doctor.test.ts
git commit -m "feat(m0-ts): scaffold TypeScript spike with config, db, and doctor"
```

---

## Task 2: rclone Drive ソース

**Files:**
- Create: `spikes/m0/src/drive.ts`
- Test: `spikes/m0/tests/drive.test.ts`
- Modify: `spikes/m0/README.md`

**Interfaces:**
- Produces: `DriveFile`, `parseLsjson`, `normalizeSearch`, `listPdfs(config, runner)`, `downloadFile(config, file, dest, runner)`, `verifyDownload(path, file)`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/drive.test.ts`:

```ts
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { downloadFile, listPdfs, normalizeSearch, verifyDownload } from "../src/drive.js";

const payload = JSON.stringify([
  { Path: "小説/吾輩は猫である.pdf", Name: "吾輩は猫である.pdf", Size: 3, ModTime: "2026-12-10T00:00:00Z", Hashes: { MD5: "900150983cd24fb0d6963f7d28e17f72" } },
]);

describe("drive", () => {
  it("lists PDFs and prefixes the root", async () => {
    const calls: string[][] = [];
    const config = loadConfig({ M0_GDRIVE_REMOTE: "gdrive:", M0_GDRIVE_ROOT: "Books" });
    const files = await listPdfs(config, async (_cmd, args) => {
      calls.push(args);
      return { stdout: payload, stderr: "" };
    });
    expect(files[0]?.path).toBe("Books/小説/吾輩は猫である.pdf");
    expect(calls[0]).toEqual(["lsjson", "gdrive:Books", "--recursive", "--files-only", "--include", "*.pdf", "--hash"]);
  });

  it("downloads and verifies size and md5", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-drive-"));
    const dest = join(dir, "source.pdf");
    writeFileSync(dest, "abc");
    const md5 = createHash("md5").update("abc").digest("hex");
    verifyDownload(dest, { path: "Books/a.pdf", name: "a.pdf", size: 3, mtime: "t", md5 });
    expect(md5).toBe("900150983cd24fb0d6963f7d28e17f72");
  });

  it("normalizes width, case, and kana", () => {
    expect(normalizeSearch("ＷＡＴＡＳＨＩ")).toBe(normalizeSearch("watashi"));
    expect(normalizeSearch("わがはい")).toBe(normalizeSearch("ワガハイ"));
  });

  it("downloads via copyto", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-dl-"));
    const calls: string[][] = [];
    const config = loadConfig({ M0_GDRIVE_REMOTE: "gdrive:" });
    await downloadFile(config, { path: "Books/a.pdf", name: "a.pdf", size: 0, mtime: "t", md5: null }, join(dir, "a.pdf"), async (_cmd, args) => {
      calls.push(args);
      return { stdout: "", stderr: "" };
    });
    expect(calls[0]).toEqual(["copyto", "gdrive:Books/a.pdf", join(dir, "a.pdf")]);
  });
});
```

- [ ] **Step 2: テストを失敗させる**

```powershell
cd spikes/m0
npm test -- tests/drive.test.ts
```

Expected: `Cannot find module '../src/drive.js'`。

- [ ] **Step 3: 実装する**

`spikes/m0/src/drive.ts`:

```ts
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { M0Config } from "./config.js";
import type { Runner } from "./doctor.js";

export interface DriveFile {
  path: string;
  name: string;
  size: number;
  mtime: string;
  md5: string | null;
}

export function parseLsjson(payload: string): DriveFile[] {
  return (JSON.parse(payload) as Array<Record<string, unknown>>).map((row) => ({
    path: String(row.Path),
    name: String(row.Name),
    size: Number(row.Size),
    mtime: String(row.ModTime),
    md5: ((row.Hashes as Record<string, string> | undefined)?.MD5) ?? null,
  }));
}

export function normalizeSearch(text: string): string {
  const normalized = text.normalize("NFKC").toLowerCase();
  let result = "";
  for (const char of normalized) {
    const code = char.codePointAt(0) ?? 0;
    result += code >= 0x3041 && code <= 0x3096 ? String.fromCodePoint(code + 0x60) : char;
  }
  return result;
}

function remotePath(config: M0Config, path: string): string {
  return `${config.gdriveRemote.replace(/:$/, "")}:${path.replace(/^\/+/, "")}`;
}

export async function listPdfs(config: M0Config, runner: Runner): Promise<DriveFile[]> {
  const root = config.gdriveRoot.replace(/^\/+|\/+$/g, "");
  const target = root ? `${config.gdriveRemote.replace(/:$/, "")}:${root}` : config.gdriveRemote;
  const result = await runner("rclone", ["lsjson", target, "--recursive", "--files-only", "--include", "*.pdf", "--hash"]);
  const files = parseLsjson(result.stdout);
  return root ? files.map((file) => ({ ...file, path: `${root}/${file.path}` })) : files;
}

export async function downloadFile(config: M0Config, file: DriveFile, dest: string, runner: Runner): Promise<void> {
  await mkdir(dirname(dest), { recursive: true });
  await runner("rclone", ["copyto", remotePath(config, file.path), dest]);
}

export function verifyDownload(path: string, file: DriveFile): void {
  const size = statSync(path).size;
  if (size !== file.size) throw new Error(`size mismatch: expected ${file.size}, got ${size}`);
  if (file.md5) {
    const actual = createHash("md5").update(readFileSync(path)).digest("hex");
    if (actual.toLowerCase() !== file.md5.toLowerCase()) {
      throw new Error(`md5 mismatch: expected ${file.md5}, got ${actual}`);
    }
  }
}
```

- [ ] **Step 4: テストを通す**

```powershell
cd spikes/m0
npm test -- tests/drive.test.ts
npm run build
```

Expected: 4 tests passed。

- [ ] **Step 5: rclone の実疎通を確認する**

```powershell
$env:Path += ";D:\rclone-v1.73.1"
rclone listremotes
rclone lsd gdrive:Books
```

Expected: `gdrive:` と `Books` が表示される。未設定なら `rclone config` で `gdrive`（`scope = drive.readonly`）を作る。

- [ ] **Step 6: コミット**

```bash
git add spikes/m0/src/drive.ts spikes/m0/tests/drive.test.ts spikes/m0/README.md
git commit -m "feat(m0-ts): add rclone drive source"
```

---

## Task 3: MuPDF.js による PDF 解析・描画

**Files:**
- Create: `spikes/m0/src/pdf.ts`
- Test: `spikes/m0/tests/pdf.test.ts`

**Interfaces:**
- Produces: `PdfPageInfo`, `PdfInfo`, `RenderedImage`, `analyzePdf(path, config)`, `renderPageJpeg(...)`, `renderSpreadHalves(...)`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/pdf.test.ts`:

```ts
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { analyzePdf, renderPageJpeg, renderSpreadHalves } from "../src/pdf.js";

async function makeTextPdf(path: string, size: [number, number] = [595, 842]) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage(size);
  page.drawText("This is a text layer page with enough characters for detection.", { x: 72, y: 700, size: 14 });
  writeFileSync(path, await pdf.save());
}

async function makeImagePdf(path: string) {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z0GQAAAAASUVORK5CYII=", "base64");
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const image = await pdf.embedPng(png);
  page.drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
  writeFileSync(path, await pdf.save());
}

describe("pdf", () => {
  it("detects a text layer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-pdf-"));
    const path = join(dir, "text.pdf");
    await makeTextPdf(path);
    const page = (await analyzePdf(path)).pages[0];
    expect(page?.charCount).toBeGreaterThanOrEqual(40);
    expect(page?.needsOcr).toBe(false);
  });

  it("detects an image-only page", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-pdf-"));
    const path = join(dir, "image.pdf");
    await makeImagePdf(path);
    const page = (await analyzePdf(path)).pages[0];
    expect(page?.charCount).toBe(0);
    expect(page?.imageCoverage).toBeGreaterThan(0.5);
    expect(page?.needsOcr).toBe(true);
  });

  it("detects a spread and renders halves", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-pdf-"));
    const path = join(dir, "spread.pdf");
    await makeTextPdf(path, [842, 595]);
    const info = await analyzePdf(path);
    expect(info.pages[0]?.isSpread).toBe(true);
    const full = await renderPageJpeg(path, 1, join(dir, "p1.jpg"), 150);
    expect(full.width).toBeGreaterThan(0);
    const halves = await renderSpreadHalves(path, 1, dir, 150, "right-to-left");
    expect(halves).toHaveLength(2);
    expect(halves[0]?.path).toContain("right");
  });
});
```

- [ ] **Step 2: テストを失敗させる**

```powershell
cd spikes/m0
npm test -- tests/pdf.test.ts
```

Expected: `Cannot find module '../src/pdf.js'`。

- [ ] **Step 3: 実装する**

`spikes/m0/src/pdf.ts`:

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname } from "node:path";
import * as mupdf from "mupdf";
import type { M0Config } from "./config.js";

export interface PdfPageInfo {
  pageNo: number;
  width: number;
  height: number;
  text: string;
  charCount: number;
  replacementRatio: number;
  imageCoverage: number;
  needsOcr: boolean;
  isSpread: boolean;
}

export interface PdfInfo {
  path: string;
  title: string;
  pageCount: number;
  toc: Array<{ level: number; title: string; page: number }>;
  pages: PdfPageInfo[];
}

export interface RenderedImage { path: string; width: number; height: number }

interface BlockJson {
  type?: string;
  bbox?: { x: number; y: number; w: number; h: number };
  lines?: Array<{ text?: string }>;
}

function textStats(text: string): { charCount: number; replacementRatio: number } {
  const chars = [...text].filter((char) => !/\s/.test(char));
  if (chars.length === 0) return { charCount: 0, replacementRatio: 0 };
  const bad = chars.filter((char) => char === "\uFFFD" || (char.codePointAt(0) ?? 0) < 32).length;
  return { charCount: chars.length, replacementRatio: bad / chars.length };
}

function pageJson(page: mupdf.Page): { text: string; imageCoverage: number; width: number; height: number } {
  const bounds = page.getBounds();
  const width = bounds[2] - bounds[0];
  const height = bounds[3] - bounds[1];
  const stext = page.toStructuredText("preserve-images");
  try {
    const json = JSON.parse(stext.asJSON()) as { blocks?: BlockJson[] };
    const blocks = json.blocks ?? [];
    const text = blocks.filter((block) => block.type !== "image").flatMap((block) => block.lines ?? []).map((line) => line.text ?? "").join("\n");
    const imageArea = blocks.filter((block) => block.type === "image" && block.bbox).reduce((sum, block) => sum + block.bbox!.w * block.bbox!.h, 0);
    return { text, imageCoverage: width * height > 0 ? Math.min(1, imageArea / (width * height)) : 0, width, height };
  } finally {
    stext.destroy();
  }
}

export async function analyzePdf(path: string, config?: M0Config): Promise<PdfInfo> {
  const doc = mupdf.Document.openDocument(readFileSync(path), "application/pdf");
  try {
    if (doc.needsPassword()) throw new Error(`encrypted PDF: ${path}`);
    const pageCount = doc.countPages();
    const pages: PdfPageInfo[] = [];
    for (let index = 0; index < pageCount; index += 1) {
      const page = doc.loadPage(index);
      try {
        const info = pageJson(page);
        const stats = textStats(info.text);
        const needsOcr = stats.charCount < (config?.textLayerMinChars ?? 40) || stats.replacementRatio > 0.05 || (info.imageCoverage >= 0.5 && stats.charCount < 20);
        pages.push({
          pageNo: index + 1, width: info.width, height: info.height, text: info.text,
          charCount: stats.charCount, replacementRatio: stats.replacementRatio, imageCoverage: info.imageCoverage,
          needsOcr, isSpread: info.height > 0 && info.width / info.height > (config?.spreadThreshold ?? 1.15),
        });
      } finally {
        page.destroy();
      }
    }
    const outline = doc.loadOutline() ?? [];
    return {
      path, title: basename(path, ".pdf"), pageCount,
      toc: outline.map((item: { title: string; page: number; level: number }) => ({
        level: item.level ?? 1, title: item.title, page: Number(item.page ?? 0) + 1,
      })),
      pages,
    };
  } finally {
    doc.destroy();
  }
}

export async function renderPageJpeg(pdfPath: string, pageNo: number, outPath: string, dpi: number, quality = 90): Promise<RenderedImage> {
  const doc = mupdf.Document.openDocument(readFileSync(pdfPath), "application/pdf");
  try {
    if (doc.needsPassword()) throw new Error(`encrypted PDF: ${pdfPath}`);
    const page = doc.loadPage(pageNo - 1);
    try {
      const pixmap = page.toPixmap(mupdf.Matrix.scale(dpi / 72, dpi / 72), mupdf.ColorSpace.DeviceRGB, false);
      try {
        await mkdir(dirname(outPath), { recursive: true });
        writeFileSync(outPath, pixmap.asJPEG(quality));
        return { path: outPath, width: pixmap.getWidth(), height: pixmap.getHeight() };
      } finally {
        pixmap.destroy();
      }
    } finally {
      page.destroy();
    }
  } finally {
    doc.destroy();
  }
}

export async function renderSpreadHalves(pdfPath: string, pageNo: number, outDir: string, dpi: number, order: "right-to-left" | "left-to-right", quality = 90): Promise<RenderedImage[]> {
  const doc = mupdf.Document.openDocument(readFileSync(pdfPath), "application/pdf");
  try {
    if (doc.needsPassword()) throw new Error(`encrypted PDF: ${pdfPath}`);
    const page = doc.loadPage(pageNo - 1);
    try {
      const bounds = page.getBounds();
      const mid = (bounds[0] + bounds[2]) / 2;
      const left = [bounds[0], bounds[1], mid, bounds[3]] as const;
      const right = [mid, bounds[1], bounds[2], bounds[3]] as const;
      const halves = order === "right-to-left" ? [["right", right], ["left", left]] : [["left", left], ["right", right]];
      const result: RenderedImage[] = [];
      for (const [name, box] of halves) {
        page.setPageBox("CropBox", box as [number, number, number, number]);
        const pixmap = page.toPixmap(mupdf.Matrix.scale(dpi / 72, dpi / 72), mupdf.ColorSpace.DeviceRGB, false);
        try {
          const out = `${outDir}/p${String(pageNo).padStart(4, "0")}_${name}.jpg`;
          await mkdir(outDir, { recursive: true });
          writeFileSync(out, pixmap.asJPEG(quality));
          result.push({ path: out, width: pixmap.getWidth(), height: pixmap.getHeight() });
        } finally {
          pixmap.destroy();
        }
      }
      page.setPageBox("CropBox", bounds as [number, number, number, number]);
      return result;
    } finally {
      page.destroy();
    }
  } finally {
    doc.destroy();
  }
}
```

- [ ] **Step 4: テストを通す**

```powershell
cd spikes/m0
npm test -- tests/pdf.test.ts
npm run build
```

Expected: 3 tests passed。`toStructuredText` のオプションや `setPageBox` の引数は MuPDF.js のバージョン差があるため、失敗した場合は M0 の実測で確定し、README に記録する。

- [ ] **Step 5: コミット**

```bash
git add spikes/m0/src/pdf.ts spikes/m0/tests/pdf.test.ts
git commit -m "feat(m0-ts): analyze and render PDF pages with MuPDF.js"
```

---

## Task 4: Document AI OCR アダプタ

**Files:**
- Create: `spikes/m0/src/ocr.ts`
- Test: `spikes/m0/tests/ocr.test.ts`

**Interfaces:**
- Produces: `OcrBlock`, `OcrResult`, `OcrEngine`, `DocumentAiEngine`, `FakeOcrEngine`, `parseDocument`, `saveOcrResult`, `loadOcrResult`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/ocr.test.ts`:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeOcrEngine, loadOcrResult, parseDocument, saveOcrResult } from "../src/ocr.js";

const document = {
  text: "第一章 テスト\nこれは本文です。\n",
  pages: [{
    blocks: [
      { layout: { textAnchor: { textSegments: [{ startIndex: 0, endIndex: 7 }] }, confidence: 0.96, boundingPoly: { vertices: [{ x: 10, y: 20 }, { x: 110, y: 20 }, { x: 110, y: 50 }, { x: 10, y: 50 }] } }, detectedLanguages: [{ languageCode: "ja" }] },
      { layout: { textAnchor: { textSegments: [{ startIndex: 8, endIndex: 16 }] }, confidence: 0.91, boundingPoly: { vertices: [{ x: 10, y: 60 }, { x: 210, y: 60 }, { x: 210, y: 90 }, { x: 10, y: 90 }] } }, detectedLanguages: [{ languageCode: "ja" }] },
    ],
  }],
};

describe("ocr", () => {
  it("parses Document AI blocks", () => {
    const result = parseDocument(document, "documentai");
    expect(result.blocks).toHaveLength(2);
    expect(result.blocks[0]?.bbox).toEqual([10, 20, 110, 50]);
    expect(result.detectedLanguages).toEqual(["ja"]);
  });

  it("round-trips gzip", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-ocr-"));
    const path = join(dir, "p1.json.gz");
    const result = await new FakeOcrEngine("テスト").recognize(path, "p1");
    saveOcrResult(result, path);
    expect(loadOcrResult(path)).toEqual(result);
  });
});
```

- [ ] **Step 2: テストを失敗させる**

```powershell
cd spikes/m0
npm test -- tests/ocr.test.ts
```

Expected: `Cannot find module '../src/ocr.js'`。

- [ ] **Step 3: 実装する**

`spikes/m0/src/ocr.ts`:

```ts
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
  async recognize(): Promise<OcrResult> {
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
```

- [ ] **Step 4: テストを通す**

```powershell
cd spikes/m0
npm test -- tests/ocr.test.ts
npm run build
```

Expected: 2 tests passed。

- [ ] **Step 5: GCP / Document AI を準備する**

```powershell
$PROJECT_ID = "m0-ocr-yisikawa-2026"
gcloud auth login
gcloud config set project $PROJECT_ID
gcloud services enable documentai.googleapis.com
gcloud iam service-accounts create m0-ocr --display-name="M0 OCR"
gcloud projects add-iam-policy-binding $PROJECT_ID --member="serviceAccount:m0-ocr@$PROJECT_ID.iam.gserviceaccount.com" --role="roles/documentai.apiUser"
New-Item -ItemType Directory -Force data\m0 | Out-Null
gcloud iam service-accounts keys create data/m0/sa.json --iam-account="m0-ocr@$PROJECT_ID.iam.gserviceaccount.com"
```

GCP コンソールで Document AI の「Enterprise Document OCR」（または Document OCR）プロセッサを作成し、Processor ID を `.env` に設定する。`M0_DOCAI_PROJECT` / `M0_DOCAI_LOCATION` / `M0_DOCAI_PROCESSOR_ID` / `GOOGLE_APPLICATION_CREDENTIALS` を設定する。

- [ ] **Step 6: コミット**

```bash
git add spikes/m0/src/ocr.ts spikes/m0/tests/ocr.test.ts
git commit -m "feat(m0-ts): add Document AI OCR adapter"
```

---

## Task 5: テキストクリーニング・章・文・言語

**Files:**
- Create: `spikes/m0/src/text.ts`
- Test: `spikes/m0/tests/text.test.ts`

**Interfaces:**
- Produces: `PageContent`, `Sentence`, `Chapter`, `cleanContents`, `detectChapters`, `buildChapters`, `chapterToDict`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/text.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { buildChapters, cleanContents, detectChapters, detectLanguage, removeFurigana, splitSentencesEn, splitSentencesJa, type PageContent } from "../src/text.js";

describe("text", () => {
  it("removes furigana", () => {
    expect(removeFurigana("吾輩（わがはい）は猫である。")).toBe("吾輩は猫である。");
  });

  it("splits Japanese and English sentences", () => {
    expect(splitSentencesJa("彼は「本当？」と言った。次だ。")).toEqual(["彼は「本当？」", "と言った。", "次だ。"]);
    expect(splitSentencesEn('Mr. Smith went home. He said, "Hello." Then left.')).toEqual(["Mr. Smith went home.", 'He said, "Hello."', "Then left."]);
  });

  it("detects languages", () => {
    expect(detectLanguage("これは日本語です。")).toBe("ja");
    expect(detectLanguage("Hello world")).toBe("en");
    expect(detectLanguage("日本語 English")).toBe("ja");
  });

  it("cleans repeated headers and joins parts", () => {
    const page = (pageNo: number, text: string): PageContent => ({ pageNo, part: 0, text: "", blocks: [{ text: "同じ柱", bbox: [0, 0, 100, 10], confidence: 1 }, { text, bbox: [0, 100, 100, 120], confidence: 1 }], width: 400, height: 1000, fromOcr: true });
    const cleaned = cleanContents([page(1, "本文1"), page(2, "本文2"), page(3, "本文3")]);
    expect(cleaned[1]).toBe("本文1");
    expect(cleaned[2]).toBe("本文2");
  });

  it("detects TOC chapters and builds sentences", () => {
    const chapters = detectChapters(
      [{ level: 1, title: "第一章", page: 1 }, { level: 1, title: "第二章", page: 3 }],
      { 1: "第一章の本文" + "あ".repeat(600), 2: "続き" + "い".repeat(600), 3: "第二章の本文" + "う".repeat(600), 4: "続き2" + "え".repeat(600) }
    );
    expect(chapters.map((chapter) => [chapter.title, chapter.startPage, chapter.endPage])).toEqual([["第一章", 1, 2], ["第二章", 3, 4]]);
    const built = buildChapters([], { 1: "第一章 はじめに\n" + "あ".repeat(1200) + "。二文目です。" }, "ja");
    expect(built[0]?.sentences.length).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: テストを失敗させる**

```powershell
cd spikes/m0
npm test -- tests/text.test.ts
```

Expected: `Cannot find module '../src/text.js'`。

- [ ] **Step 3: 実装する**

`spikes/m0/src/text.ts`:

```ts
import type { OcrBlock } from "./ocr.js";

export interface PageContent {
  pageNo: number;
  part: number;
  text: string;
  blocks: OcrBlock[];
  width: number;
  height: number;
  fromOcr: boolean;
}

export interface Sentence {
  text: string;
  ttsText: string;
  language: string;
  paragraphIndex: number;
}

export interface Chapter {
  idx: number;
  title: string;
  startPage: number;
  endPage: number;
  text: string;
  sentences: Sentence[];
}

const PAGE_NUMBER_RE = /^\s*[-–—]?\s*[0-9０-９ivxlcdmIVXLCDM]+\s*[-–—]?\s*$/;
const FURIGANA_RE = /([\u3400-\u9fff々〆ヵヶ]+)[（(]([ぁ-ゖァ-ヺー]{1,12})[）)]/g;
const KANA_RE = /[\u3040-\u30ff]/;
const LATIN_RE = /[A-Za-z]/;
const CJK_RE = /[\u3400-\u9fff々〆ヵヶ]/;
const KANA_ONLY_RE = /^[ぁ-ゖァ-ヺー、。！？「」『』（）()\s]+$/;

export function normalizeMatch(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
}

export function removeFurigana(text: string): string {
  return text.replace(FURIGANA_RE, (_match, base: string) => base);
}

export function stripPageNumbers(text: string): string {
  return text.split(/\r?\n/).filter((line) => !PAGE_NUMBER_RE.test(line)).join("\n");
}

export function normalizeBody(text: string): string {
  return text.replace(/[ \t\u3000]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function blockHeight(block: OcrBlock): number {
  return Math.max(0, block.bbox[3] - block.bbox[1]);
}

function isKanaOnly(text: string): boolean {
  return KANA_ONLY_RE.test(text.trim());
}

function hasKanji(text: string): boolean {
  return CJK_RE.test(text);
}

function adjacent(ruby: OcrBlock, textBlock: OcrBlock): boolean {
  const overlapX = ruby.bbox[2] > textBlock.bbox[0] && ruby.bbox[0] < textBlock.bbox[2];
  const gap = Math.max(0, textBlock.bbox[1] - ruby.bbox[3], ruby.bbox[1] - textBlock.bbox[3]);
  return overlapX && gap <= Math.max(1, textBlock.bbox[3] - textBlock.bbox[1]) * 0.6;
}

export function dropRubyBlocks(blocks: OcrBlock[]): OcrBlock[] {
  const heights = blocks.filter((block) => blockHeight(block) > 0 && block.text.trim().length >= 5).map(blockHeight).sort((a, b) => a - b);
  if (heights.length < 3) return blocks;
  const median = heights[Math.floor(heights.length / 2)]!;
  return blocks.filter((block) => {
    const isRuby = blockHeight(block) > 0 && blockHeight(block) < median * 0.6 && isKanaOnly(block.text) &&
      blocks.some((other) => other !== block && hasKanji(other.text) && blockHeight(other) >= median * 0.8 && adjacent(block, other));
    return !isRuby;
  });
}

export function findMarginalRepeats(contents: PageContent[], marginRatio = 0.1, repeatRatio = 0.3, minPages = 3): Set<string> {
  const usable = contents.filter((content) => content.blocks.length > 0 && content.height > 0);
  if (usable.length < minPages) return new Set();
  const counts = new Map<string, number>();
  for (const content of usable) {
    const seen = new Set<string>();
    for (const block of content.blocks) {
      const top = block.bbox[3] <= content.height * marginRatio;
      const bottom = block.bbox[1] >= content.height * (1 - marginRatio);
      if (top || bottom) seen.add(normalizeMatch(block.text));
    }
    for (const key of seen) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const threshold = Math.max(2, Math.ceil(usable.length * repeatRatio));
  return new Set([...counts].filter(([, count]) => count >= threshold).map(([key]) => key));
}

export function cleanContents(contents: PageContent[]): Record<number, string> {
  const repeats = findMarginalRepeats(contents);
  const byPage = new Map<number, Array<[number, string]>>();
  for (const content of contents) {
    let blocks = content.blocks.filter((block) => !repeats.has(normalizeMatch(block.text)));
    blocks = dropRubyBlocks(blocks);
    let text = blocks.length > 0 ? blocks.map((block) => block.text.trim()).filter(Boolean).join("\n\n") : content.text;
    text = normalizeBody(removeFurigana(stripPageNumbers(text)));
    const parts = byPage.get(content.pageNo) ?? [];
    parts.push([content.part, text]);
    byPage.set(content.pageNo, parts);
  }
  return Object.fromEntries([...byPage].sort(([a], [b]) => a - b).map(([page, parts]) => [page, parts.sort(([a], [b]) => a - b).map(([, text]) => text).join("\n\n")]));
}

export function detectLanguage(text: string): string {
  if (KANA_RE.test(text)) return "ja";
  if (LATIN_RE.test(text) && !CJK_RE.test(text)) return "en";
  if (CJK_RE.test(text)) return "ja";
  return "unknown";
}

export function splitSentencesJa(text: string): string[] {
  const sentences: string[] = [];
  let buffer = "";
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    buffer += char;
    if ("「『（(【".includes(char)) depth += 1;
    else if ("」』）】".includes(char)) {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && index > 0 && "。！？!?".includes(text[index - 1]!)) { sentences.push(buffer.trim()); buffer = ""; }
    } else if (depth === 0 && "。！？!?".includes(char)) {
      let next = index + 1;
      while (next < text.length && "」』）】".includes(text[next]!)) buffer += text[next++];
      sentences.push(buffer.trim());
      buffer = "";
      index = next - 1;
    }
  }
  if (buffer.trim()) sentences.push(buffer.trim());
  return sentences.filter(Boolean);
}

const ABBREVIATIONS = new Set(["Mr.", "Mrs.", "Ms.", "Dr.", "Prof.", "St.", "Jr.", "Sr.", "vs.", "etc.", "e.g.", "i.e."]);

export function splitSentencesEn(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?]+["'”’]?(?=\s|$)/g)) {
    const punctuation = match[0];
    const before = text.slice(start, match.index);
    const token = `${before.trim().split(/\s+/).at(-1) ?? ""}${punctuation}`;
    if (punctuation.startsWith(".") && ABBREVIATIONS.has(token)) continue;
    let next = (match.index ?? 0) + punctuation.length;
    while (next < text.length && /\s/.test(text[next]!)) next += 1;
    const nextChar = text[next] ?? "";
    if (next >= text.length || /[A-Z0-9"'“‘(\[]/.test(nextChar)) {
      const sentence = text.slice(start, (match.index ?? 0) + punctuation.length).trim();
      if (sentence) sentences.push(sentence);
      start = next;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

export function splitLongSentence(sentence: string, language: string): string[] {
  const limit = language === "en" ? 500 : 300;
  if (sentence.length <= limit) return [sentence];
  const chunks: string[] = [];
  let current = "";
  for (const part of sentence.split(/(?<=[、,])/)) {
    if (current && current.length + part.length > limit) { chunks.push(current); current = part; } else current += part;
  }
  if (current) chunks.push(current);
  return chunks.map((chunk) => chunk.trim()).filter(Boolean);
}

export function normalizeTtsText(text: string): string {
  return text.normalize("NFKC").replace(/https?:\/\/\S+|www\.\S+/g, "").replace(/[ \t\u3000]+/g, " ").replace(/\n{2,}/g, "\n").trim();
}

function joinPages(pageTexts: Record<number, string>, start: number, end: number): string {
  const parts: string[] = [];
  for (let page = start; page <= end; page += 1) if (pageTexts[page] !== undefined) parts.push(pageTexts[page]!);
  return parts.join("\n\n").trim();
}

function fromToc(toc: Array<{ level: number; title: string; page: number }>, pageTexts: Record<number, string>): Chapter[] {
  const entries = toc.filter((item) => item.page > 0 && item.level === 1);
  const selected = entries.length > 0 ? entries : toc.filter((item) => item.page > 0);
  if (selected.length === 0) return [];
  selected.sort((a, b) => a.page - b.page);
  const lastPage = Math.max(...Object.keys(pageTexts).map(Number));
  return selected.map((entry, index) => {
    const next = selected[index + 1];
    const end = next ? Math.max(entry.page, next.page - 1) : lastPage;
    return { idx: index, title: entry.title.trim(), startPage: entry.page, endPage: end, text: joinPages(pageTexts, entry.page, end), sentences: [] };
  });
}

const HEADING_PATTERNS = [/^第[0-9０-９一二三四五六七八九十百千]+[章節部話].{0,40}$/, /^(序章|終章|プロローグ|エピローグ|あとがき|まえがき).{0,40}$/, /^(Chapter|CHAPTER|Part|PART)\s+[0-9０-９IVXLCDM]+.*$/];

function fromHeadings(pageTexts: Record<number, string>): Chapter[] {
  const hits: Array<{ page: number; title: string }> = [];
  for (const page of Object.keys(pageTexts).map(Number).sort((a, b) => a - b)) {
    for (const line of pageTexts[page]!.split(/\r?\n/)) {
      const title = line.trim();
      if (title && HEADING_PATTERNS.some((pattern) => pattern.test(title))) { hits.push({ page, title }); break; }
    }
  }
  if (hits.length === 0) return [];
  const lastPage = Math.max(...Object.keys(pageTexts).map(Number));
  return hits.map((hit, index) => {
    const next = hits[index + 1];
    const end = next ? Math.max(hit.page, next.page - 1) : lastPage;
    return { idx: index, title: hit.title, startPage: hit.page, endPage: end, text: joinPages(pageTexts, hit.page, end), sentences: [] };
  });
}

function byLength(pageTexts: Record<number, string>, fallbackChars: number): Chapter[] {
  const chapters: Chapter[] = [];
  let buffer: string[] = [];
  let start: number | null = null;
  let chars = 0;
  for (const page of Object.keys(pageTexts).map(Number).sort((a, b) => a - b)) {
    if (start === null) start = page;
    buffer.push(pageTexts[page]!);
    chars += pageTexts[page]!.length;
    if (chars >= fallbackChars) {
      chapters.push({ idx: chapters.length, title: `Part ${chapters.length + 1}`, startPage: start, endPage: page, text: buffer.join("\n\n").trim(), sentences: [] });
      buffer = []; start = null; chars = 0;
    }
  }
  if (buffer.length > 0 && start !== null) chapters.push({ idx: chapters.length, title: `Part ${chapters.length + 1}`, startPage: start, endPage: Math.max(...Object.keys(pageTexts).map(Number)), text: buffer.join("\n\n").trim(), sentences: [] });
  return chapters;
}

function mergeShort(chapters: Chapter[], minChars = 1000): Chapter[] {
  const merged: Chapter[] = [];
  for (const chapter of chapters) {
    if (merged.length > 0 && chapter.text.length < minChars) {
      const previous = merged[merged.length - 1]!;
      previous.endPage = chapter.endPage;
      previous.text = `${previous.text}\n\n${chapter.text}`.trim();
    } else merged.push({ ...chapter });
  }
  return merged.map((chapter, index) => ({ ...chapter, idx: index }));
}

export function detectChapters(toc: Array<{ level: number; title: string; page: number }>, pageTexts: Record<number, string>, fallbackChars = 8000): Chapter[] {
  const tocChapters = fromToc(toc, pageTexts);
  if (tocChapters.length > 0) return mergeShort(tocChapters);
  const headingChapters = fromHeadings(pageTexts);
  if (headingChapters.length > 0) return mergeShort(headingChapters);
  return byLength(pageTexts, fallbackChars);
}

export function buildSentences(text: string, defaultLanguage: string): Sentence[] {
  const sentences: Sentence[] = [];
  text.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean).forEach((paragraph, paragraphIndex) => {
    let language = detectLanguage(paragraph);
    if (language === "unknown") language = defaultLanguage === "mixed" ? "ja" : defaultLanguage;
    const raw = language === "ja" ? splitSentencesJa(paragraph) : splitSentencesEn(paragraph);
    for (const sentence of raw) {
      for (const chunk of splitLongSentence(sentence, language)) {
        const ttsText = normalizeTtsText(chunk);
        if (ttsText) sentences.push({ text: chunk, ttsText, language, paragraphIndex });
      }
    }
  });
  return sentences;
}

export function buildChapters(toc: Array<{ level: number; title: string; page: number }>, pageTexts: Record<number, string>, language: string, fallbackChars = 8000): Chapter[] {
  return detectChapters(toc, pageTexts, fallbackChars).map((chapter) => ({ ...chapter, sentences: buildSentences(chapter.text, language) }));
}

export function chapterToDict(chapter: Chapter): Record<string, unknown> {
  return {
    idx: chapter.idx, title: chapter.title, startPage: chapter.startPage, endPage: chapter.endPage, text: chapter.text,
    sentences: chapter.sentences.map((sentence) => ({ text: sentence.text, ttsText: sentence.ttsText, language: sentence.language, paragraphIndex: sentence.paragraphIndex })),
  };
}
```

- [ ] **Step 4: テストを通す**

```powershell
cd spikes/m0
npm test -- tests/text.test.ts
npm run build
```

Expected: 5 tests passed。

- [ ] **Step 5: コミット**

```bash
git add spikes/m0/src/text.ts spikes/m0/tests/text.test.ts
git commit -m "feat(m0-ts): port text cleanup and chapter/sentence splitting"
```

---

## Task 6: GPT-SoVITS クライアント・声プロファイル・章音声

**Files:**
- Create: `spikes/m0/src/tts.ts`
- Test: `spikes/m0/tests/tts.test.ts`

**Interfaces:**
- Produces: `VoiceProfile`, `buildVoiceProfile(config)`, `sentenceCacheKey(profileHash, text)`, `TtsEngine`, `GptSovitsEngine`, `synthesizeChapter(...)`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/tts.test.ts`:

```ts
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildVoiceProfile, sentenceCacheKey, synthesizeChapter, type TtsEngine } from "../src/tts.js";

function makeWav(durationMs: number, sampleRate = 24000): Buffer {
  const dataSize = Math.round((sampleRate * durationMs) / 1000) * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0); buffer.writeUInt32LE(36 + dataSize, 4); buffer.write("WAVE", 8);
  buffer.write("fmt ", 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24); buffer.writeUInt32LE(sampleRate * 2, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36); buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

describe("tts", () => {
  it("builds a stable voice profile hash", () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-tts-"));
    const wav = join(dir, "ref.wav");
    writeFileSync(wav, makeWav(1000));
    const config = loadConfig({ M0_GPT_SOVITS_REFERENCE_WAV: wav, M0_GPT_SOVITS_REFERENCE_TEXT: "参照音声です。", M0_GPT_SOVITS_PROMPT_LANG: "ja", M0_GPT_SOVITS_SPEED: "1.0" });
    const profile = buildVoiceProfile(config);
    expect(profile.hash).toHaveLength(64);
    expect(profile.referenceSha256).toBe(createHash("sha256").update(makeWav(1000)).digest("hex"));
    expect(sentenceCacheKey(profile.hash, "本文")).toHaveLength(64);
  });

  it("synthesizes a chapter with a fake engine", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-chapter-"));
    const ref = join(dir, "ref.wav");
    writeFileSync(ref, makeWav(1000));
    const config = loadConfig({ M0_GPT_SOVITS_REFERENCE_WAV: ref, M0_GPT_SOVITS_REFERENCE_TEXT: "参照" });
    const profile = buildVoiceProfile(config);
    const engine: TtsEngine = { name: "fake", async synthesize(_text, _lang, _profile, out) { writeFileSync(out, makeWav(300)); } };
    const result = await synthesizeChapter({
      chapterIdx: 0,
      sentences: [{ text: "一文目。", ttsText: "一文目。", language: "ja", paragraphIndex: 0 }, { text: "二文目。", ttsText: "二文目。", language: "ja", paragraphIndex: 0 }],
      config, profile, engine,
      cacheDir: join(dir, "cache"), audioDir: join(dir, "audio"), timingsDir: join(dir, "timings"),
    });
    expect(result.audioPath).toMatch(/chapter_0\.mp3$/);
    expect(result.timings.sentences).toHaveLength(2);
    expect(result.timings.sentences[1]!.startMs).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: テストを失敗させる**

```powershell
cd spikes/m0
npm test -- tests/tts.test.ts
```

Expected: `Cannot find module '../src/tts.js'`。

- [ ] **Step 3: 実装する**

`spikes/m0/src/tts.ts`:

```ts
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { M0Config } from "./config.js";
import type { Sentence } from "./text.js";

const execFileAsync = promisify(execFile);

export interface VoiceProfile {
  engine: "gpt_sovits";
  modelVersion: string;
  referenceWav: string;
  referenceSha256: string;
  promptText: string;
  promptLang: string;
  speed: number;
  hash: string;
}

export function buildVoiceProfile(config: M0Config): VoiceProfile {
  const referenceSha256 = createHash("sha256").update(readFileSync(config.gptSovitsReferenceWav)).digest("hex");
  const body = { engine: "gpt_sovits" as const, modelVersion: config.gptSovitsModelVersion, referenceSha256, promptText: config.gptSovitsReferenceText, promptLang: config.gptSovitsPromptLang, speed: config.gptSovitsSpeed };
  return { ...body, referenceWav: config.gptSovitsReferenceWav, hash: createHash("sha256").update(JSON.stringify(body)).digest("hex") };
}

export function sentenceCacheKey(profileHash: string, text: string): string {
  return createHash("sha256").update(`gpt_sovits|${profileHash}|${text}`).digest("hex");
}

export interface TtsEngine {
  name: string;
  synthesize(text: string, textLang: string, profile: VoiceProfile, outWavPath: string): Promise<void>;
}

export function validateWav(buffer: Buffer): void {
  if (buffer.length < 12 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") throw new Error("GPT-SoVITS response is not a WAV file");
}

export class GptSovitsEngine implements TtsEngine {
  name = "gpt_sovits";
  constructor(
    private readonly config: M0Config,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly sleeper: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  ) {}

  async synthesize(text: string, textLang: string, profile: VoiceProfile, outWavPath: string): Promise<void> {
    const endpoint = this.config.gptSovitsEndpoint.replace(/\/+$/, "");
    const body = {
      text, text_lang: textLang, ref_audio_path: profile.referenceWav, prompt_text: profile.promptText, prompt_lang: profile.promptLang,
      text_split_method: "cut5", batch_size: 1, media_type: "wav", streaming_mode: false, speed_factor: profile.speed, parallel_infer: true,
    };
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await this.fetchImpl(`${endpoint}/tts`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.config.gptSovitsTimeoutMs),
        });
        if (!response.ok) throw new Error(`GPT-SoVITS returned ${response.status}`);
        const wav = Buffer.from(await response.arrayBuffer());
        validateWav(wav);
        await mkdir(dirname(outWavPath), { recursive: true });
        writeFileSync(outWavPath, wav);
        return;
      } catch (error) {
        lastError = error;
        if (attempt < 2) await this.sleeper(1000 * 2 ** attempt);
      }
    }
    throw new Error(`GPT-SoVITS failed: ${String(lastError)}`);
  }
}

async function probeDurationMs(path: string): Promise<number> {
  const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", path], { encoding: "utf8", windowsHide: true });
  return Math.round(Number(stdout.trim()) * 1000);
}

async function wavToMp3(wavPath: string, mp3Path: string, config: M0Config): Promise<void> {
  await mkdir(dirname(mp3Path), { recursive: true });
  await execFileAsync("ffmpeg", ["-y", "-i", wavPath, "-ar", String(config.audioSampleRate), "-ac", "1", "-b:a", config.audioBitrate, mp3Path], { windowsHide: true });
}

async function makeSilence(path: string, durationMs: number, config: M0Config): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await execFileAsync("ffmpeg", ["-y", "-f", "lavfi", "-i", `anullsrc=r=${config.audioSampleRate}:cl=mono`, "-t", (durationMs / 1000).toFixed(3), "-c:a", "libmp3lame", "-b:a", config.audioBitrate, path], { windowsHide: true });
}

function concatPath(path: string): string {
  return `'${path.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`;
}

export interface SynthesizeChapterOptions {
  chapterIdx: number;
  sentences: Sentence[];
  config: M0Config;
  profile: VoiceProfile;
  engine: TtsEngine;
  cacheDir: string;
  audioDir: string;
  timingsDir: string;
}

export interface ChapterTiming { index: number; text: string; ttsText: string; language: string; startMs: number; endMs: number }

export async function synthesizeChapter(options: SynthesizeChapterOptions) {
  const { sentences, config, profile, engine, cacheDir, audioDir, timingsDir } = options;
  await mkdir(cacheDir, { recursive: true }); await mkdir(audioDir, { recursive: true }); await mkdir(timingsDir, { recursive: true });
  const files: Array<{ path: string; pauseMs: number }> = [];
  for (let index = 0; index < sentences.length; index += 1) {
    const sentence = sentences[index]!;
    const key = sentenceCacheKey(profile.hash, sentence.ttsText);
    const mp3 = join(cacheDir, `${key}.mp3`);
    const wav = join(cacheDir, `${key}.wav`);
    if (!existsSync(mp3)) {
      if (!existsSync(wav)) await engine.synthesize(sentence.ttsText, sentence.language === "en" ? "en" : "ja", profile, wav);
      await wavToMp3(wav, mp3, config);
      await unlink(wav).catch(() => undefined);
    }
    const next = sentences[index + 1];
    const pauseMs = next ? (next.paragraphIndex !== sentence.paragraphIndex ? config.paragraphPauseMs : config.sentencePauseMs) : 0;
    files.push({ path: mp3, pauseMs });
  }
  const sequence: string[] = [];
  for (const file of files) {
    sequence.push(file.path);
    if (file.pauseMs > 0) {
      const silence = join(audioDir, `_silence_${file.pauseMs}.mp3`);
      if (!existsSync(silence)) await makeSilence(silence, file.pauseMs, config);
      sequence.push(silence);
    }
  }
  const listPath = join(audioDir, `chapter_${options.chapterIdx}_concat.txt`);
  writeFileSync(listPath, sequence.map((path) => `file ${concatPath(path)}`).join("\n") + "\n");
  const audioPath = join(audioDir, `chapter_${options.chapterIdx}.mp3`);
  await execFileAsync("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", listPath, "-ar", String(config.audioSampleRate), "-ac", "1", "-b:a", config.audioBitrate, audioPath], { windowsHide: true });
  let cursor = 0;
  const timings: ChapterTiming[] = [];
  for (const file of files) {
    const duration = await probeDurationMs(file.path);
    const sentence = sentences[timings.length]!;
    timings.push({ index: timings.length, text: sentence.text, ttsText: sentence.ttsText, language: sentence.language, startMs: cursor, endMs: cursor + duration });
    cursor += duration;
    if (file.pauseMs > 0) cursor += await probeDurationMs(join(audioDir, `_silence_${file.pauseMs}.mp3`));
  }
  const durationMs = await probeDurationMs(audioPath);
  const timingsPath = join(timingsDir, `chapter_${options.chapterIdx}.json`);
  const payload = { chapterIdx: options.chapterIdx, sentences: timings, durationMs };
  writeFileSync(timingsPath, JSON.stringify(payload, null, 2));
  return { audioPath, timingsPath, durationMs, timings: payload };
}
```

- [ ] **Step 4: テストを通す**

```powershell
cd spikes/m0
npm test -- tests/tts.test.ts
npm run build
```

Expected: 2 tests passed。

- [ ] **Step 5: GPT-SoVITS を起動して疎通する**

`smart_speaker_ts` の `scripts/start-gpt-sovits.bat` を参考に `api_v2.py` を `127.0.0.1:9880` で起動する。参照音声を `data/m0/voices/ref_ja.wav` にコピーし、`.env` を設定する。`npx tsx src/cli.ts doctor` で `gpt-sovits` が OK になることを確認する。

- [ ] **Step 6: コミット**

```bash
git add spikes/m0/src/tts.ts spikes/m0/tests/tts.test.ts
git commit -m "feat(m0-ts): add GPT-SoVITS client, voice profile, and chapter audio"
```

---

## Task 7: Fastify プレイヤー（Range / OpenAPI / PWA）

**Files:**
- Create: `spikes/m0/src/server.ts`
- Create: `spikes/m0/src/player/index.html`
- Test: `spikes/m0/tests/server.test.ts`

**Interfaces:**
- Produces: `PlayerChapter`, `buildServer(options)`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/server.test.ts`:

```ts
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";

describe("server", () => {
  it("serves chapters, health, openapi, and range audio", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m0-server-"));
    const audioDir = join(dir, "audio");
    mkdirSync(audioDir, { recursive: true });
    writeFileSync(join(audioDir, "chapter_0.mp3"), Buffer.alloc(5000, 1));
    const app = buildServer({ audioDir, chapters: [{ idx: 0, title: "第一章", audioUrl: "/audio/0.mp3", durationMs: 1000, sentences: [] }] });
    await app.ready();
    expect((await app.inject({ method: "GET", url: "/health" })).json()).toEqual({ status: "ok" });
    expect((await app.inject({ method: "GET", url: "/api/chapters" })).json()[0].title).toBe("第一章");
    expect((await app.inject({ method: "GET", url: "/api/openapi.json" })).statusCode).toBe(200);
    const range = await app.inject({ method: "GET", url: "/audio/0.mp3", headers: { range: "bytes=0-99" } });
    expect(range.statusCode).toBe(206);
    expect(range.rawPayload.length).toBe(100);
    await app.close();
  });
});
```

`writeFileSync(join(audioDir, ...))` の前に `mkdirSync(audioDir, { recursive: true })` を入れる。

- [ ] **Step 2: テストを失敗させる**

```powershell
cd spikes/m0
npm test -- tests/server.test.ts
```

Expected: `Cannot find module '../src/server.js'`。

- [ ] **Step 3: 実装する**

`spikes/m0/src/server.ts`:

```ts
import { createReadStream, statSync } from "node:fs";
import { join } from "node:path";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import { Type } from "@sinclair/typebox";

export interface PlayerSentence { text: string; startMs: number; endMs: number }
export interface PlayerChapter { idx: number; title: string; audioUrl: string; durationMs: number; sentences: PlayerSentence[] }

const ChapterSchema = Type.Object({
  idx: Type.Number(), title: Type.String(), audioUrl: Type.String(), durationMs: Type.Number(),
  sentences: Type.Array(Type.Object({ text: Type.String(), startMs: Type.Number(), endMs: Type.Number() })),
});

export function buildServer(options: { audioDir: string; chapters: PlayerChapter[] }) {
  const app = Fastify({ logger: false });
  void app.register(swagger, { openapi: { info: { title: "M0 Player", version: "0.0.1" } } });
  void app.register(fastifyStatic, { root: join(import.meta.dirname, "player"), prefix: "/" });
  app.get("/health", async () => ({ status: "ok" }));
  app.get("/api/openapi.json", async () => app.swagger());
  app.get("/api/chapters", { schema: { response: { 200: Type.Array(ChapterSchema) } } }, async () => options.chapters);
  app.get("/audio/:idx.mp3", async (request, reply) => {
    const { idx } = request.params as { idx: string };
    const path = join(options.audioDir, `chapter_${idx}.mp3`);
    let size: number;
    try { size = statSync(path).size; } catch { return reply.code(404).send({ error: "audio not found" }); }
    const headers = { "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=31536000, immutable", "Content-Type": "audio/mpeg" };
    const range = request.headers.range;
    if (!range) return reply.headers(headers).send(createReadStream(path));
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) return reply.code(416).headers({ ...headers, "Content-Range": `bytes */${size}` }).send();
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start >= size || start > end) return reply.code(416).headers({ ...headers, "Content-Range": `bytes */${size}` }).send();
    return reply.code(206).headers({ ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) }).send(createReadStream(path, { start, end }));
  });
  return app;
}
```

`spikes/m0/src/player/index.html` は最小プレイヤー（章一覧、再生 / 一時停止、±15 秒、速度、Media Session、localStorage の続きから再生）を実装する。M0 では動作検証を優先する。

```html
<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#111827">
  <title>M0 Player</title>
  <style>body{margin:0;padding:1rem;background:#111827;color:#f9fafb;font-family:sans-serif}button,select{min-height:44px;margin:.25rem}li{padding:.5rem;cursor:pointer}li.current{background:#374151}</style>
</head>
<body>
  <h1 id="title">読み込み中…</h1>
  <div>
    <button id="play">再生</button><button id="back">−15秒</button><button id="forward">＋15秒</button>
    <select id="speed"><option value="0.75">0.75x</option><option value="1" selected>1.0x</option><option value="1.5">1.5x</option><option value="2">2.0x</option></select>
  </div>
  <ol id="chapters"></ol><audio id="audio" preload="metadata" playsinline></audio>
  <script>
    const audio = document.getElementById("audio"), title = document.getElementById("title"), list = document.getElementById("chapters");
    let chapters = [], current = 0;
    const save = () => localStorage.setItem("m0", JSON.stringify({ current, position: audio.currentTime }));
    async function load() {
      chapters = await (await fetch("/api/chapters")).json();
      const saved = JSON.parse(localStorage.getItem("m0") || "null");
      current = saved?.current ?? 0; render(); playChapter(current, saved?.position ?? 0);
    }
    function render() {
      list.innerHTML = "";
      chapters.forEach((chapter, index) => {
        const item = document.createElement("li");
        item.textContent = chapter.title; item.className = index === current ? "current" : "";
        item.onclick = () => playChapter(index, 0, true); list.appendChild(item);
      });
    }
    function playChapter(index, position = 0, autoplay = false) {
      current = index; const chapter = chapters[index]; if (!chapter) return;
      title.textContent = chapter.title; audio.src = chapter.audioUrl;
      audio.onloadedmetadata = () => {
        audio.currentTime = Math.min(position, audio.duration || position);
        if (autoplay) audio.play();
        if ("mediaSession" in navigator) {
          navigator.mediaSession.metadata = new MediaMetadata({ title: chapter.title, artist: "M0", album: "M0 Player" });
          navigator.mediaSession.setActionHandler("play", () => audio.play());
          navigator.mediaSession.setActionHandler("pause", () => audio.pause());
          navigator.mediaSession.setActionHandler("seekbackward", () => { audio.currentTime = Math.max(0, audio.currentTime - 15); });
          navigator.mediaSession.setActionHandler("seekforward", () => { audio.currentTime += 15; });
        }
      };
      render();
    }
    document.getElementById("play").onclick = () => audio.paused ? audio.play() : audio.pause();
    document.getElementById("back").onclick = () => { audio.currentTime = Math.max(0, audio.currentTime - 15); };
    document.getElementById("forward").onclick = () => { audio.currentTime += 15; };
    document.getElementById("speed").onchange = (event) => { audio.playbackRate = Number(event.target.value); };
    audio.addEventListener("pause", save);
    audio.addEventListener("timeupdate", () => { if (Math.floor(audio.currentTime) % 10 === 0) save(); });
    window.addEventListener("pagehide", save);
    audio.addEventListener("ended", () => playChapter(current + 1, 0, true));
    load().catch((error) => { title.textContent = String(error); });
  </script>
</body>
</html>
```

- [ ] **Step 4: テストを通す**

```powershell
cd spikes/m0
npm test -- tests/server.test.ts
npm run build
```

Expected: 1 test passed。

- [ ] **Step 5: コミット**

```bash
git add spikes/m0/src/server.ts spikes/m0/src/player/index.html spikes/m0/tests/server.test.ts
git commit -m "feat(m0-ts): add Fastify range player with OpenAPI"
```

---

## Task 8: CLI パイプライン

**Files:**
- Create: `spikes/m0/src/cli.ts`
- Test: `spikes/m0/tests/cli.test.ts`
- Modify: `spikes/m0/README.md`

**Interfaces:**
- Produces: `parsePages(value)`, subcommands `doctor`, `list`, `fetch`, `analyze`, `ocr`, `text`, `tts`, `serve`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/cli.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { parsePages } from "../src/cli.js";

describe("parsePages", () => {
  it("parses ranges and lists", () => {
    expect(parsePages("1-3,5")).toEqual([1, 2, 3, 5]);
    expect(() => parsePages("3-1")).toThrow();
    expect(() => parsePages("0")).toThrow();
  });
});
```

- [ ] **Step 2: テストを失敗させる**

```powershell
cd spikes/m0
npm test -- tests/cli.test.ts
```

Expected: `Cannot find module '../src/cli.js'`。

- [ ] **Step 3: 実装する**

`spikes/m0/src/cli.ts`:

```ts
import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { bookDir, loadConfig, type M0Config } from "./config.js";
import { defaultRunner, runDoctor } from "./doctor.js";
import { downloadFile, listPdfs, normalizeSearch, verifyDownload } from "./drive.js";
import { analyzePdf, renderPageJpeg, renderSpreadHalves, type PdfInfo, type RenderedImage } from "./pdf.js";
import { DocumentAiEngine, loadOcrResult, saveOcrResult } from "./ocr.js";
import { buildChapters, chapterToDict, cleanContents, detectLanguage, type Chapter, type PageContent } from "./text.js";
import { buildVoiceProfile, GptSovitsEngine, synthesizeChapter } from "./tts.js";
import { buildServer, type PlayerChapter } from "./server.js";

export function parsePages(value: string): number[] {
  const pages = new Set<number>();
  for (const part of value.split(",")) {
    if (!part.trim()) continue;
    if (part.includes("-")) {
      const [startText, endText] = part.split("-", 2);
      const start = Number(startText), end = Number(endText);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start <= 0 || end < start) throw new Error(`invalid page range: ${part}`);
      for (let page = start; page <= end; page += 1) pages.add(page);
    } else {
      const page = Number(part);
      if (!Number.isInteger(page) || page <= 0) throw new Error(`invalid page: ${part}`);
      pages.add(page);
    }
  }
  if (pages.size === 0) throw new Error("no pages selected");
  return [...pages].sort((a, b) => a - b);
}

async function readJson<T>(path: string): Promise<T> { return JSON.parse(await readFile(path, "utf8")) as T; }
function pad(pageNo: number): string { return String(pageNo).padStart(4, "0"); }

async function loadPageContents(config: M0Config, slug: string): Promise<PageContent[]> {
  const dir = bookDir(config, slug);
  const info = await readJson<PdfInfo>(join(dir, "pages.json"));
  const contents: PageContent[] = [];
  for (const page of info.pages) {
    const parts = [0, 1].filter((part) => existsSync(join(dir, "ocr", `p${pad(page.pageNo)}_${part}.json.gz`)));
    if (parts.length > 0) {
      for (const part of parts) {
        const result = loadOcrResult(join(dir, "ocr", `p${pad(page.pageNo)}_${part}.json.gz`));
        contents.push({ pageNo: page.pageNo, part, text: result.text, blocks: result.blocks, width: result.imageWidth, height: result.imageHeight, fromOcr: true });
      }
    } else {
      contents.push({ pageNo: page.pageNo, part: 0, text: page.text, blocks: [], width: 0, height: 0, fromOcr: false });
    }
  }
  return contents;
}

async function cmdDoctor(config: M0Config): Promise<void> {
  for (const check of await runDoctor(config)) console.log(`[${check.ok ? "OK" : "NG"}] ${check.name}: ${check.detail}`);
}

async function cmdList(config: M0Config, query: string): Promise<void> {
  const files = await listPdfs(config, defaultRunner);
  const filtered = query ? files.filter((file) => normalizeSearch(file.path).includes(normalizeSearch(query))) : files;
  for (const file of filtered) console.log(`${file.path}\t${file.size}\t${file.mtime}`);
  console.log(`${filtered.length} file(s)`);
}

async function cmdFetch(config: M0Config, drivePath: string, slug: string): Promise<void> {
  const files = await listPdfs(config, defaultRunner);
  const file = files.find((item) => item.path === drivePath);
  if (!file) throw new Error(`not found in Drive list: ${drivePath}`);
  const dir = bookDir(config, slug);
  const dest = join(dir, "source.pdf");
  await downloadFile(config, file, dest, defaultRunner);
  verifyDownload(dest, file);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "drive.json"), JSON.stringify(file, null, 2));
  console.log(`downloaded ${file.path} -> ${dest}`);
}

async function cmdAnalyze(config: M0Config, slug: string): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await analyzePdf(join(dir, "source.pdf"), config);
  await writeFile(join(dir, "pages.json"), JSON.stringify(info, null, 2));
  console.log(`pages=${info.pageCount} needsOcr=${info.pages.filter((page) => page.needsOcr).length} toc=${info.toc.length}`);
}

async function cmdOcr(config: M0Config, slug: string, pagesText: string | undefined, lang: string, force: boolean): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await readJson<PdfInfo>(join(dir, "pages.json"));
  const selected = pagesText ? parsePages(pagesText) : info.pages.filter((page) => page.needsOcr).map((page) => page.pageNo);
  const engine = DocumentAiEngine.fromConfig(config);
  for (const pageNo of selected) {
    const page = info.pages.find((item) => item.pageNo === pageNo);
    if (!page) continue;
    const images: RenderedImage[] = page.isSpread
      ? await renderSpreadHalves(join(dir, "source.pdf"), pageNo, join(dir, "tmp"), config.ocrDpi, lang === "ja" ? "right-to-left" : "left-to-right", config.ocrJpegQuality)
      : [await renderPageJpeg(join(dir, "source.pdf"), pageNo, join(dir, "tmp", `p${pad(pageNo)}.jpg`), config.ocrDpi, config.ocrJpegQuality)];
    for (let part = 0; part < images.length; part += 1) {
      const out = join(dir, "ocr", `p${pad(pageNo)}_${part}.json.gz`);
      if (existsSync(out) && !force) continue;
      const result = await engine.recognize(images[part]!.path);
      saveOcrResult({ ...result, imageWidth: images[part]!.width, imageHeight: images[part]!.height }, out);
      console.log(`ocr p${pageNo} part=${part} chars=${result.text.length}`);
    }
  }
}

async function cmdText(config: M0Config, slug: string, lang: string): Promise<void> {
  const dir = bookDir(config, slug);
  const info = await readJson<PdfInfo>(join(dir, "pages.json"));
  const pageTexts = cleanContents(await loadPageContents(config, slug));
  const language = lang === "auto" ? detectLanguage(Object.values(pageTexts).join("\n")) : lang;
  const chapters = buildChapters(info.toc, pageTexts, language);
  await writeFile(join(dir, "text.json"), JSON.stringify({ slug, language, chapters: chapters.map(chapterToDict) }, null, 2));
  console.log(`language=${language} chapters=${chapters.length}`);
  for (const chapter of chapters) console.log(`[${chapter.idx}] ${chapter.title} pages=${chapter.startPage}-${chapter.endPage} chars=${chapter.text.length} sentences=${chapter.sentences.length}`);
}

async function cmdTts(config: M0Config, slug: string, chapterIdx: number): Promise<void> {
  const dir = bookDir(config, slug);
  const payload = await readJson<{ chapters: Array<Record<string, unknown>> }>(join(dir, "text.json"));
  const raw = payload.chapters.find((chapter) => Number(chapter.idx) === chapterIdx);
  if (!raw) throw new Error(`chapter not found: ${chapterIdx}`);
  const sentences = (raw.sentences as Array<{ text: string; ttsText: string; language: string; paragraphIndex: number }>).map((sentence) => ({ ...sentence }));
  const profile = buildVoiceProfile(config);
  const engine = new GptSovitsEngine(config);
  const result = await synthesizeChapter({
    chapterIdx, sentences, config, profile, engine,
    cacheDir: join(dir, "tts_cache"), audioDir: join(dir, "audio"), timingsDir: join(dir, "timings"),
  });
  console.log(`audio=${result.audioPath} durationMs=${result.durationMs} sentences=${sentences.length}`);
}

async function cmdServe(config: M0Config, slug: string, port: number): Promise<void> {
  const dir = bookDir(config, slug);
  const payload = await readJson<{ chapters: Array<Record<string, unknown>> }>(join(dir, "text.json"));
  const chapters: PlayerChapter[] = [];
  for (const chapter of payload.chapters) {
    const idx = Number(chapter.idx);
    const audioPath = join(dir, "audio", `chapter_${idx}.mp3`);
    if (!existsSync(audioPath)) continue;
    const timings = await readJson<{ sentences: Array<{ text: string; startMs: number; endMs: number }>; durationMs: number }>(join(dir, "timings", `chapter_${idx}.json`));
    chapters.push({ idx, title: String(chapter.title), audioUrl: `/audio/${idx}.mp3`, durationMs: timings.durationMs, sentences: timings.sentences });
  }
  if (chapters.length === 0) throw new Error("no chapter audio; run tts first");
  const app = buildServer({ audioDir: join(dir, "audio"), chapters });
  await app.listen({ host: "127.0.0.1", port });
  console.log(`listening on http://127.0.0.1:${port}`);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      query: { type: "string", default: "" }, path: { type: "string" }, slug: { type: "string" },
      pages: { type: "string" }, lang: { type: "string", default: "ja" }, chapter: { type: "string", default: "0" },
      port: { type: "string", default: "8000" }, force: { type: "boolean", default: false },
    },
  });
  const command = positionals[0];
  const config = loadConfig();
  const slug = values.slug ?? "";
  switch (command) {
    case "doctor": await cmdDoctor(config); return;
    case "list": await cmdList(config, values.query); return;
    case "fetch": await cmdFetch(config, values.path ?? "", slug); return;
    case "analyze": await cmdAnalyze(config, slug); return;
    case "ocr": await cmdOcr(config, slug, values.pages, values.lang, values.force); return;
    case "text": await cmdText(config, slug, values.lang); return;
    case "tts": await cmdTts(config, slug, Number(values.chapter)); return;
    case "serve": await cmdServe(config, slug, Number(values.port)); return;
    default: throw new Error(`unknown command: ${command ?? "(none)"}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
```

- [ ] **Step 4: テストと型検査を通す**

```powershell
cd spikes/m0
npm test
npm run build
```

Expected: すべてのテストが通り、型エラーなし。

- [ ] **Step 5: README にワークフローを追記する**

`spikes/m0/README.md`:

```markdown
## M0 ワークフロー

```powershell
cd spikes/m0
npx tsx src/cli.ts doctor
npx tsx src/cli.ts list --query "本のタイトル"
npx tsx src/cli.ts fetch --path "Books/本.pdf" --slug m0-book
npx tsx src/cli.ts analyze --slug m0-book
npx tsx src/cli.ts ocr --slug m0-book --pages 1-20 --lang ja --force
npx tsx src/cli.ts text --slug m0-book --lang ja
npx tsx src/cli.ts tts --slug m0-book --chapter 0
npx tsx src/cli.ts serve --slug m0-book --port 8000
```
```

- [ ] **Step 6: コミット**

```bash
git add spikes/m0/src/cli.ts spikes/m0/tests/cli.test.ts spikes/m0/README.md
git commit -m "feat(m0-ts): add end-to-end CLI pipeline"
```

---

## Task 9: Caddy / iPhone / 実本 M0 実行と結果

**Files:**
- Create: `Caddyfile`
- Modify: `spikes/m0/README.md`
- Create: `docs/superpowers/specs/2026-12-10-m0-results.md`

- [ ] **Step 1: Caddy をインストールする**

```powershell
winget install --id CaddyServer.Caddy -e
caddy version
```

Expected: `v2.x.x`。

- [ ] **Step 2: Caddyfile を作成する**

`Caddyfile`:

```text
{$M0_HOST} {
    tls internal
    encode zstd gzip
    reverse_proxy 127.0.0.1:8000
}
```

`M0_HOST` は `https://<WireGuard-IP>`（例: `https://10.8.0.2`）。

- [ ] **Step 3: ファイアウォールを設定する**

管理者 PowerShell:

```powershell
$WG_SUBNET = "10.8.0.0/24"
New-NetFirewallRule -DisplayName "M0 Caddy HTTPS" -Direction Inbound -Protocol TCP -LocalPort 443 -RemoteAddress $WG_SUBNET -Action Allow -Profile Any
```

- [ ] **Step 4: プレイヤーと Caddy を起動する**

PowerShell 1:

```powershell
cd spikes/m0
npx tsx src/cli.ts serve --slug m0-book --port 8000
```

PowerShell 2（管理者）:

```powershell
$env:M0_HOST = "https://10.8.0.2"
caddy run --config Caddyfile --adapter caddyfile
```

Expected: `https://10.8.0.2/health` が `{"status":"ok"}`。

- [ ] **Step 5: iPhone に Caddy のルート CA をインストールする**

1. `%APPDATA%\Caddy\pki\authorities\local\root.crt` を AirDrop / メールで iPhone に送る。
2. 設定 → 一般 → VPN とデバイス管理 → ダウンロード済みプロファイル → インストール。
3. 設定 → 一般 → 情報 → 証明書信頼設定 → 「Caddy Local Authority」をオン。
4. Safari で `https://10.8.0.2/` を開き、ホーム画面に追加する。

- [ ] **Step 6: 実本で M0 を実行する**

ユーザーが指定した実本の Drive パスを使う。

```powershell
cd spikes/m0
npx tsx src/cli.ts fetch --path "<実本の Drive パス>" --slug m0-book
npx tsx src/cli.ts analyze --slug m0-book
npx tsx src/cli.ts ocr --slug m0-book --pages 1-20 --lang ja --force
npx tsx src/cli.ts text --slug m0-book --lang ja
npx tsx src/cli.ts tts --slug m0-book --chapter 0
npx tsx src/cli.ts serve --slug m0-book --port 8000
```

記録する指標:

- MuPDF.js の 100〜300 ページ処理時間とメモリ
- Document AI の処理ページ数・時間
- GPT-SoVITS の RTF / VRAM / 初声 / 章音声長
- iPhone の画面ロック中 5 分再生、Media Session、続きから再生
- ルビ・柱・混在文の聴感評価

- [ ] **Step 7: M0 結果レポートを作成する**

`docs/superpowers/specs/2026-12-10-m0-results.md` に、実測値・合否・GPT-SoVITS / MuPDF.js / TypeScript の既定を記録する。M0 の合格基準は設計書 §12.2 に従う。

- [ ] **Step 8: コミット**

```bash
git add Caddyfile spikes/m0/README.md docs/superpowers/specs/2026-12-10-m0-results.md
git commit -m "docs(m0-ts): record real-book validation and deployment steps"
```

---

## M0 の完了条件

- [ ] 実本 1 冊で rclone 取得 → MuPDF.js 解析 → Document AI OCR → テキスト処理 → GPT-SoVITS → 章音声 → iPhone 再生が通る。
- [ ] MuPDF.js が 300 DPI 描画・構造化テキスト・TOC・画像ブロック・見開き分割・暗号化判定を実本で満たす。
- [ ] GPT-SoVITS の RTF が 1.0 未満、VRAM が 12GB に収まり、章の待ち時間が許容範囲。
- [ ] iPhone で 5 分以上、画面ロック中も連続再生できる。
- [ ] TypeScript のテスト・型検査が通り、Fastify の OpenAPI が生成できる。
- [ ] M0 結果レポートに GPT-SoVITS / MuPDF.js / TypeScript の既定が記録されている。

## この計画の後（M1）

M0 の結果を受けて、次の M1 計画を作成する。設計 v2 の以下を含める。

- Fastify + TypeBox + Drizzle の本番バックエンド、認証、OpenAPI 型生成
- MuPDF.js 取り込み、Document AI OCR、テキスト処理、GPT-SoVITS TTS、ジョブ / SSE
- ハンバーガーメニューの設定ドロワーと「閉じるときに一括保存」、`sendBeacon` の終了時保存
- `job_events`、ジョブ履歴の保持期間、`error` / `canceled` の再開（`POST /api/jobs/{id}/retry`）
- `drive_files` / `books` の正規化列とインデックス
- React + Vite PWA プレイヤー、オフライン保存（M2）
