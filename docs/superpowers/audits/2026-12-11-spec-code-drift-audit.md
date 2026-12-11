# Spec vs Code Drift Audit — D:\LLMProjects\TestOCR

> **注（2026-12-11 整理後）:** 本書が参照する設計書・計画の一部は同日の整理で削除された（内容は Git 履歴に残る）。

- Date: 2026-12-11
- Mode: read-only audit (no code/git changes)
- Code state: working tree, including uncommitted player changes (`index.html`), untracked `manifest.json`
- Specs read: all five listed in the task (v1, v2 GPT-SoVITS TS, local OCR, page image display, cache invalidation)

Paths below are relative to the repository root `D:\LLMProjects\TestOCR` unless absolute. Code line numbers refer to the working tree; spec line numbers refer to the committed files.

## Scope interpretation

- **v1 `2026-12-10-drive-book-tts-design.md`** is explicitly superseded (v1 line 3). It is not treated as current requirements except as history. Its Python/edge-tts/Document AI choices are intentionally replaced by v2 and the local OCR spec.
- **v2 `2026-12-10-drive-book-tts-gpt-sovits-ts-design.md`** is a draft (v2 line 4) for the full M1 application. The M0 spike (`spikes/m0`) intentionally implements only a vertical slice; missing v2 API/DB/auth/jobs/PWA/player items are reported as "spec not implemented (M1 scope)", not regressions.
- **Local OCR spec `2026-12-11-drive-book-tts-local-ocr-design.md`** says "実装・検証完了" (implemented/verified). It replaces v2 sections 7.2, 7.3, 7.4 and related config/test/error text. Findings against it are the highest-confidence drift.
- **Page image display spec** is approved and its core requirements are implemented.
- **Cache invalidation spec** is approved but explicitly not implemented ("new; not yet implemented"). For it this audit verifies whether each stated assumption holds against the real code/types/data; unimplemented work itself is not counted as a defect.

## Verdict

| Severity | Count |
|---|---|
| Critical | 2 |
| Important | 11 |
| Minor | 27 |
| **Total** | **40** |

Most consequential findings:

1. **LOC-1 (Critical):** `prepare` reuses `text.json`/audio/timings purely by file existence and never re-validates OCR. Old Document AI cache for page 1 is still served with old text/audio, contradicting the local OCR migration claim that old caches are automatically re-OCR'd and manual deletion is unnecessary.
2. **CACHE-1 (Critical):** The cache design's claimed auto-invalidation on writing-direction/spread/lang changes does not hold: `ensurePagesInfo` only re-analyzes on source SHA or `analyzeVersion`, while `renderFp` uses the already-resolved `PdfInfo.writingDirection`/`isSpread`, so config changes are silently ignored.
3. **CACHE-2 (Important):** The cache design's required prepare order (images → OCR → text → audio) is the opposite of the current early-return flow, so design item C4 (delete text/audio on OCR change) cannot run without restructuring `prepare`.
4. **CACHE-4 (Important):** `synthesizeChapter` is the sole writer of timings and has no `textFp`/fingerprint parameter; the design's `timings.fingerprint` cannot be carried by the existing writer.
5. **API-2 (Important):** The v2 auth/security layer is entirely absent while the server is exposed to the LAN through Caddy; the v2 full API/DB/job surface is also unimplemented (M1 scope).

---

## Mapping matrix

Status legend: **OK** implemented as designed; **Drift** implemented with differences; **M1** not implemented (full-app design, spike scope); **Cache** not implemented (cache design); **Superseded** replaced by a newer spec.

| Spec area | Requirement (summary) | Code | Status |
|---|---|---|---|
| v1 all | Python/FastAPI, edge-tts, Document AI, PyMuPDF | none | Superseded (v1 line 3; v2 line 5) |
| v2 7.1 Drive | rclone lsjson/copyto, readonly, UTF-8, normalized search, SHA-256 dedupe, update detection, DriveSource boundary | `drive.ts:16-62`, `cli.ts:241-259` | Drift: no SHA-256 dedupe, no update detection, no DriveSource/LocalFolderSource, no 10-min DB cache (API-15) |
| v2 7.2 PDF | MuPDF analysis, spread split, TOC, encryption password, image coverage | `pdf.ts:7-181` | Superseded by local OCR 4.2; encryption password not carried (code throws, `pdf.ts:70-79`) |
| v2 7.3 OCR | Document AI adapter, retry 2, raw JSON cache | `ocr.ts` | Superseded by local OCR 4.1 (glm-ocr) |
| local OCR 4.1 | `OcrResult{OcrResult.text,engine,imageWidth,imageHeight}`, glm-ocr `/api/generate`, prompt, retries, gzip | `ocr.ts:6-105` | OK |
| local OCR 4.2 | `PdfPageInfo{pageNo,width,height,isSpread}`, `PdfInfo.writingDirection`, analyze shape, direction detection/override, render functions | `pdf.ts:7-181`, `cli.ts:261-271` | OK (the "first 10 pages with text" vs "first 10 pages" sampling nuance was reviewed and is not counted as a finding) |
| local OCR 4.3 | `PageContent{pageNo,part,text,width,height}`, maintain buildSentences, join parts with `\n\n` | `text.ts:8-12`, `cli.ts:95-106` | Drift: `PageContent` does not exist; `TextPage` shape differs (LOC-4) |
| local OCR 4.4 | `analyze/ocr/text/tts/serve` behavior, `ensurePageOcr`, cache validity by engine, empty-page error | `cli.ts:38-398` | Drift: prepare reuse path skips `ensurePageOcr` in one case and never invalidates old OCR (LOC-1); message wording (LOC-3); error record (LOC-2) |
| local OCR 4.5 | Delete settings/models endpoints and hamburger/model UI; keep prepare/audio/sentence/page turning | `server.ts:43-99`, `index.html` | OK |
| local OCR 4.6 | Config adds `ocrModel/ocrNumCtx/ocrTimeoutMs/writingDirection`; removes docai/text-layer/LLM-format keys; keeps data/drive/OCR/audio/GPT-SoVITS settings | `config.ts:6-70`, `.env.example` | OK; default reference-WAV path differs (LOC-7) |
| local OCR 4.7 | Doctor: rclone/ffmpeg/ffprobe/Ollama/model/gpt-sovits | `doctor.ts:20-61` | OK |
| local OCR 4.8 | Delete `llm.ts`, `settings.ts`, their tests, DocumentAI dependency | absent from tree/package.json | OK |
| local OCR 5.1 | `pages.json` example (path/title/pageCount/writingDirection/toc/pages) | `pdf.ts:14-21`, `cli.ts:261-271` | OK; native backslash path (LOC-5) |
| local OCR 5.2 | `ocr/p####_{part}.json.gz` with text/engine/imageWidth/imageHeight | `ocr.ts:26-33`, `cli.ts:67-71` | OK |
| local OCR 5.3 | `text.json {title,totalPages,pages:[{pageNo,text,sentences}]}` with sentence fields | `text.ts:1-12`, `cli.ts:217-230` | OK |
| local OCR 5.4 | `audio/chapter_<page>.mp3`, `timings/chapter_<page>.json`, `tts_cache/` current layout | `tts.ts:136-196`, `cli.ts:304-307` | OK for M0 (local spec keeps current layout; v2 per-voice layout superseded) |
| local OCR 5.5 / 9 | Old `engine:"documentai"` caches auto re-OCR; manual deletion unnecessary | `ensurePageOcr` does check engine (`cli.ts:49-57`) but `prepare` bypasses it (`cli.ts:324-332`) | **Broken in serve path** (LOC-1) |
| local OCR 6 | model/prompt/DPI/quality/spread/order/num_ctx/temp/timeout/retries | `ocr.ts:55-104`, `cli.ts:59-66` | OK |
| local OCR 7 | OCR failure record and continue; empty response; serve error | `cli.ts:75-93`, `cli.ts:205-210` | Drift: no persisted page error (LOC-2); message wording (LOC-3) |
| page image 3 | prepare response `{pageNo,audioUrl,durationMs,sentences[].part,images[]}`; part calculation | `server.ts:8-35`, `cli.ts:145-197`, `cli.ts:319-352` | OK |
| page image 4.1 | `ensurePageImages`, `sentenceCountsByPart`, part-ordered paths, skip existing files | `cli.ts:117-184` | Drift: both halves re-rendered if one missing (IMG-1) |
| page image 4.2 | `resolvePageImage`, image route, headers, part 0/1, 404 | `server.ts:56-73`, `cli.ts:199-203` | OK |
| page image 4.3 | img element, 55vh CSS, initial part 0, preload, timeupdate switching, onerror hide | `index.html:21-23,32,98-109,152-163` | Drift: 70vh (IMG-3); initial part from sentence (IMG-2) |
| page image 5 | Render failure → `images: []`; 404 hides image; part omitted when unknown | `cli.ts:151-157`, `index.html:152` | OK |
| page image 8 | No reprocessing; README updated | `README.md:88-96` | OK |
| v2 7.5 TTS | GPT-SoVITS request, WAV validation, retries, sentence WAV/MP3 cache, concat, pauses, timing, 96k/24k/mono | `tts.ts` | OK except cache-key/file-layout format (API-14), no warm-up (API-13), config keys (API-9) |
| v2 7.6 audio | Range, ETag, immutable cache header, auth | `server.ts:74-99` | Range/immutable OK; no ETag (API-8); no auth (API-2) |
| v2 7.7 data model | drive_files/books/book_pages/chapters/voice_profiles/jobs/job_events/progress/tts_cache/settings + Drizzle migrations | `db.ts:1-18` (one smoke table) | M1 (API-3) |
| v2 7.8 API | auth/drive/books/chapters/jobs/events/settings/beacon/purge/health, error envelope | `server.ts:43-99` only M0 routes | M1 (API-1); error shape (API-7); health path (API-11); M0-only routes (API-16) |
| v2 7.9 player | global audio, Media Session, 0.5–3.0 speed, ±15s, sleep timer, tap seek, span highlight, server progress, next-chapter, offline | `index.html` | Drift/M1: many missing (API-5); ±15 removed (PLAY-1); speed subset (PLAY-2); manifest only (PLAY-4) |
| v2 7.9 PWA | vite-plugin-pwa, SW precache, offline chapter download, storage.persist | none (hand-written manifest only) | M1/M2 (API-6) |
| v2 7.10 jobs | priority queue, resume, retry, job_events, retention | none | M1 (API-4) |
| v2 7.11 auth | password + Argon2, cookie, rate limit, Origin, no secrets to frontend | none | M1 (API-2) |
| v2 7.12 deploy | VPN + Caddy internal TLS on 443, localhost-only Fastify | README Caddy/mkcert LAN 3001, Fastify 127.0.0.1 | Drift (API-10) |
| v2 9 config | full config table | `config.ts` subset | Drift (API-9, LOC-7) |
| v2 10 errors | retries, empty OCR, encrypted PDF, GPT-SoVITS down/OOM, disk, resume | partial | Partial; see findings |
| v2 8 state | book/job state machines | none | M1 (API-3/4) |
| cache design 3-6 | fingerprints, sidecars, prepare order, startup GC | none | Cache; assumption verification below |

---

## Findings

### A. Local OCR spec (stated implemented)

#### LOC-1 — Critical — Stale OCR/text/audio is served because `prepare` bypasses `ensurePageOcr` and never validates cache consistency

- Code: `spikes/m0/src/cli.ts:319-346` (prepare); specifically the early return at `cli.ts:324-332` and the `if (!page)` branch at `cli.ts:333-337` / synth condition at `cli.ts:339-346`; `textPageFor` at `cli.ts:205-210`; `ensurePageOcr` at `cli.ts:38-73`.
- Spec: local OCR spec lines 156-160 (`preparePage` = "text/audio/timings が揃っていれば再利用 → なければ `ensurePageOcr` → 文分割 → TTS"), lines 246-251 (old `engine:"documentai"` caches are automatically re-OCR targets), lines 293-299 ("既存の `ocr/*.json.gz` は `engine` 不一致で自動再 OCR。手動削除は不要").
- Difference:
  1. When a `text.json` page exists but audio/timings are missing, `prepare` does **not** call `ensurePageOcr`; it only synthesizes from the existing text (`cli.ts:333-346`). The spec says anything less than all three artifacts requires `ensurePageOcr` → sentence split → TTS.
  2. When text + audio + timings all exist, `prepare` returns them without checking the OCR cache at all. Consequently an OCR cache with `engine:"documentai"` is never regenerated in the normal `serve` flow, and text/timings can also be stale relative to a re-run `ocr --force`.
  3. When `text.json` is missing but audio/timings exist, it rebuilds text from OCR and then returns the old timings without synthesizing, so text and audio can describe different sentence sets.
- Real data evidence (current tree): `data/m0/ai-agent-book/ocr/p0001_0.json.gz` has `engine:"documentai"` and legacy fields `blocks`/`detectedLanguages`; `text.json` contains page 1; `timings/chapter_1.json` and `audio/chapter_1.mp3` exist. Therefore preparing page 1 serves the old Document AI text/audio, not a glm-ocr regeneration, even though the migration text says old caches are automatically re-OCR'd. (`ocr/p0009_*.json.gz` is glm-ocr, so the same page-1 path is a concrete stale case.)
- Impact: stale OCR text is displayed and spoken, contrary to the design's stated migration and the purpose of the engine check. The cache-invalidation design (C4) is intended to fix this, but it is not implemented.

#### LOC-2 — Minor — OCR page failures are not recorded as page errors

- Code: `cli.ts:75-93` (`ocrPages` catches, prints to console, increments `failed`; `cmdOcr` sets `process.exitCode = 1` at `cli.ts:278`).
- Spec: local OCR spec line 273 ("該当ページをエラー記録して続行。`ocr` は次ページへ").
- Difference: continuation works, but no page-level error record is persisted (no DB/file field). The record exists only in console output/exit code.

#### LOC-3 — Minor — Empty-text error wording differs from spec

- Code: `cli.ts:208` throws `page ${pageNo} has no readable text`.
- Spec: local OCR spec line 160: error should be "ページ N に読み上げるテキストがありません".
- Difference: semantics match (no page added, prepare fails), wording/language does not. The player surfaces the raw message.

#### LOC-4 — Minor — `PageContent` type required by the spec does not exist

- Code: `text.ts:8-12` defines `TextPage{pageNo,text,sentences}`; `cli.ts:95-106` builds it directly from OCR.
- Spec: local OCR spec line 128 defines `PageContent{pageNo,part,text,width,height}` (and line 284 says tests/text.test.ts should be updated for it); no `PageContent` exists anywhere in `src/` or `tests/`.
- Difference: no `part`/`width`/`height` intermediate type; part is re-derived later by `sentenceCountsByPart`. No behavior break observed, but the documented data type is missing.

#### LOC-5 — Minor — `pages.json.path` uses native Windows separators, spec example uses POSIX

- Code: `cli.ts:263` passes `join(dir,"source.pdf")` to `analyzePdf`; `pdf.ts:140` stores it as `PdfInfo.path`; real `data/m0/ai-agent-book/pages.json` contains `"path": "..\\..\\data\\m0\\ai-agent-book\\source.pdf"`.
- Spec: local OCR spec line 201 example `"path": "data/m0/ai-agent-book/source.pdf"`.
- Difference: format mismatch (backslashes). Nothing reads `path` for cache identity today, but the data format does not match the documented example.

#### LOC-6 — Minor — Removed settings feature leaves `settings.json` in book data; migration does not mention it

- Code: no code reads/writes `settings.json` (grep of `src/` finds no reference); local OCR spec 4.5/4.8 deletes `/api/settings` and `settings.ts`.
- Data: `data/m0/ai-agent-book/settings.json` still exists with `{"ollamaModel":"qwen2.5:14b"}`.
- Spec: local OCR spec lines 162-166 (deletions) and 293-299 (migration list) do not mention removing this leftover.
- Difference: stale data artifact. Harmless at runtime but the migration is incomplete and the file documents a deleted feature.

#### LOC-7 — Minor — Default GPT-SoVITS reference WAV path differs from v2

- Code: `config.ts:60` default `./data/m0/voices/ref_ja.wav`.
- Spec: v2 line 1023 default `./data/voices/ref_ja.wav`; `.env.example:15` overrides to `../../data/voices/ref_ja.wav`, which matches the README layout.
- Difference: running without `.env` looks in a different directory than documented; with the shipped `.env.example` the effective path is correct. Format/default mismatch.

### B. Page image display spec

#### IMG-1 — Minor — `ensurePageImages` re-renders both spread halves when only one is missing

- Code: `cli.ts:132-141`: `if (!paths.every((path) => existsSync(path)))` → `renderSpreadHalves(...)`, which rewrites both halves.
- Spec: page image spec line 62: render `tmp/p####_right.jpg`/`tmp/p####_left.jpg` "(順序は `writingDirection`。既存ファイルはスキップ)".
- Difference: a partially cached spread is fully re-rendered instead of skipping the existing half. No correctness issue, but it violates the documented reuse rule and does extra work.

#### IMG-2 — Minor — Initial image is the first sentence's part, not always part 0

- Code: `index.html:104-106` calls `setPageImage(currentSentences[0]?.part ?? currentImages[0].part)`.
- Spec: page image spec line 102: "画像があれば `pageImage.hidden = false` として `part 0` を表示".
- Difference: if the first sentence is assigned `part 1` (e.g., part 0 OCR is empty), the player initially shows part 1 instead of part 0. Normal case (part 0 has text) is identical.

#### IMG-3 — Minor — Uncommitted layout raises image height from spec 55vh to 70vh

- Code: `index.html:21` `max-height: 70vh` (uncommitted change; committed version was 55vh).
- Spec: page image spec line 98: `max-height:55vh`.
- Difference: current behavior intentionally noted by the task; it contradicts the approved layout spec. Cosmetic.

### C. v2 GPT-SoVITS + TypeScript design (M1 full app)

The following are absent in the M0 spike. They are reported as "spec not implemented", with the caveat that the README states the spike is disposable and M1 rebuilds the full app.

#### API-1 — Important — Full v2 API surface is absent

- Code: `server.ts:43-99` implements only `/health`, `/api/openapi.json`, `/api/book`, `POST /api/pages/:page/prepare`, `GET /api/pages/:page/image/:part`, `GET /audio/:page.mp3`.
- Spec: v2 lines 763-805 list `/api/auth/*`, `/api/drive/files`, `/api/books*`, `/api/chapters*`, `/api/jobs*`, `/api/events`, `/api/settings`, `/api/beacon`, `/api/cache/purge`, `/api/health`.
- Difference: all full-app routes except M0 prepare/image/audio are unimplemented. Note the local OCR spec intentionally deletes only `/api/settings` and `/api/models` (lines 162-166), so the rest of v2's API still stands.

#### API-2 — Important — v2 auth/security layer is absent while the server is LAN-exposed

- Code: no auth/session/cookie/rate-limit/Origin code in `server.ts`; Fastify binds `127.0.0.1` (`cli.ts:367`) but README exposes it via Caddy on LAN port 3001 (`README.md:108-146`).
- Spec: v2 lines 900-914 (password + Argon2, signed cookie, HttpOnly/Secure/SameSite, 5 req/min IP limit, Origin validation, audio requires auth, secrets never to frontend).
- Difference: no authentication or authorization at all. For the spike this is a local/LAN tool, but any LAN client with the URL can read books/audio. Also no `@fastify/cookie`, `@fastify/rate-limit`, or Argon2 dependency.

#### API-3 — Important — v2 DB schema, Drizzle migrations, and persisted state are absent

- Code: `db.ts:1-18` creates only a `books(id,title,created_at)` smoke table; no Drizzle migrations, no other tables.
- Spec: v2 lines 570-759 define `drive_files`, `books`, `book_pages`, `chapters`, `voice_profiles`, `jobs`, `job_events`, `progress`, `tts_cache`, `settings`; line 750 requires Drizzle migrations.
- Difference: all M1 persistence is missing; the spike uses `pages.json`, `text.json`, `timings/*.json`, and the filesystem as its state.

#### API-4 — Important — Job queue, persistence, resume, retry, and `job_events` are absent

- Code: no job code; `prepare` serializes only in-process via a promise chain (`cli.ts:317,354-358`).
- Spec: v2 lines 874-898 (single worker priority queue, payload/settings snapshots, restart `running→queued`, retry API, job events, retention).
- Difference: no jobs, no progress persistence, no restart/resume behavior, no SSE.

#### API-5 — Important — v2 player features are mostly missing

- Code: `index.html` has play/pause, prev/next page, speed select, Media Session metadata/play/pause/seek, current-sentence text, auto page advance, localStorage position.
- Spec: v2 lines 843-854: sleep timer, tap seek, `<span>` sentence rendering with current-sentence highlight, auto-scroll toggle, server progress via `PUT /api/books/{id}/progress` every 10 s / pause / visibilitychange, `sendBeacon` on `pagehide`, Media Session previous/next chapter. Player UI (line 815) also requires ±15 s, chapter skip, speed 0.5–3.0.
- Difference: sleep timer, tap seek, span highlighting, server progress/beacon, chapter navigation, and Media Session chapter handlers are absent; progress is localStorage-only (`index.html:66-68,126-137,164`). This is expected M0 scope but is undocumented drift from v2.

#### API-6 — Important — PWA/offline support is absent

- Code: no service worker, no Cache API, no `navigator.storage.persist()`, no chapter download; only the uncommitted hand-written `manifest.json`.
- Spec: v2 lines 856-864: `vite-plugin-pwa`, app-shell precache, manual chapter audio download to Cache API, offline playback, storage persistence; manifest with icons/installability.
- Difference: only a minimal manifest exists (no icons), and there is no offline behavior.

#### API-7 — Important — API error envelope format differs

- Code: `server.ts:27` `ErrorSchema = {error: string}`; responses at `server.ts:51,64,68,76,79,84,90,97` send `{error:"..."}`.
- Spec: v2 line 796: `{ "error": { "code": "...", "message": "..." } }`.
- Difference: string vs nested object. The M0 player tolerates it (`index.html:95` reads `body.message || body.error`), but any v2 client generated from the API contract would break.

#### API-8 — Minor — Audio route has no ETag

- Code: `server.ts:80-82` sets `Accept-Ranges`, `Cache-Control: private,max-age=31536000,immutable`, `Content-Type`, but no `ETag`.
- Spec: v2 line 797 requires `ETag` in addition to `Cache-Control`.
- Difference: conditional revalidation is unavailable; `immutable` makes it mostly irrelevant in practice. Range/suffix handling itself is implemented correctly (`server.ts:81-98`).

#### API-9 — Minor — v2 config keys are missing or hardcoded

- Code: `config.ts:6-29` has 22 fields. Hardcoded: `text_split_method:"cut5"` and retry count 3 (`tts.ts:54,57`); mono output (`tts.ts:104,109,178`); no `audioCacheGb`, `ttsCacheGb`, `minFreeDiskGb`, job-history keys, `ttsRetryAttempts`, `audioChannels`.
- Spec: v2 lines 1027-1043 list `tts_text_split_method`, `tts_retry_attempts`, `audio_channels`, `audio_cache_gb`, `tts_cache_gb`, `min_free_disk_gb`, `job_history_*`, `job_event_max_per_job`, `log_retention_days`.
- Difference: defaults happen to match (`cut5`, 3 attempts, mono), but they are not configurable; cache/disk/job-history settings are unimplemented.

#### API-10 — Minor — Deployment differs from v2 (LAN mkcert 3001 vs VPN + Caddy internal TLS 443)

- Code/docs: `README.md:108-146` uses Caddy with an existing mkcert certificate on LAN `https://192.168.111.11:3001`; Fastify on `127.0.0.1:8001`.
- Spec: v2 lines 945-952: WireGuard VPN, Caddy `tls internal`, HTTPS on 443, Fastify localhost-only.
- Difference: spike uses LAN + mkcert and no auth; local OCR spec says deployment thinking is maintained from v2, so this is a deliberate M0 simplification but still drift.

#### API-11 — Minor — `/health` is a liveness stub, not v2's health check

- Code: `server.ts:44` returns `{status:"ok"}`; tool checks live in `doctor.ts:20-61`.
- Spec: v2 line 794 and 958 require `/api/health` checking DB, rclone, ffmpeg, MuPDF.js, GPT-SoVITS, disk, OCR settings.
- Difference: path and content differ; no aggregate health route.

#### API-12 — Minor — Language/text_lang is per paragraph, not per sentence

- Code: `text.ts:107-110` calls `detectLanguage(paragraph)` once per blank-line paragraph and uses it for all sentence splits and `Sentence.language`; `tts.ts:149` maps `sentence.language === "en" ? "en" : "ja"`.
- Spec: v2 lines 467-472 require script detection per sentence, with `text_lang` per sentence (`en` for fully English sentences, `ja` for Japanese/mixed). Local OCR spec lines 129-130 say `buildSentences`/`detectLanguage`/splitting logic are "現行維持" (maintain current), which effectively blesses the paragraph-level behavior.
- Difference: for a mixed-script paragraph, all sentences get one language and one `text_lang`; v2's per-sentence requirement is not met. This is a spec tension: local OCR 4.3 supersedes v2 7.4 but v2 7.5's `text_lang` wording still stands.

#### API-13 — Minor — No GPT-SoVITS warm-up or synthesis health probe

- Code: `doctor.ts:54-59` only checks `GET /docs`; no warm-up or short synthesis test at startup/job start.
- Spec: v2 lines 500-501: warm up at app start or first TTS job and verify with a short synthesis; line 898 repeats this.
- Difference: first real TTS request pays model-load latency; a server that answers `/docs` but cannot synthesize is not detected until a job fails.

#### API-14 — Minor — v2 TTS cache key and file layout are not used (superseded by local spec 5.4)

- Code: `tts.ts:29-31` `sentenceCacheKey = SHA-256("gpt_sovits|"+profileHash+"|"+text)`; cache files in per-book `tts_cache/<key>.mp3` (+ `.asm.wav`), audio/timings `chapter_<page>.mp3/.json` (`tts.ts:144-147,175-193`; `cli.ts:306,322-323`).
- Spec: v2 lines 538-543 use a different concatenated key including model version/reference SHA/prompt/lang/speed and store `data/tts_cache/<key>.mp3`, `audio/<chapter_idx>/<voice_profile_hash>.mp3`, `timings/.../<voice_profile_hash>.json`. Local OCR spec line 244 says audio/timings/tts_cache are "現行維持".
- Difference: format mismatch with v2; no functional conflict for M0 because the local spec explicitly retains the current layout. Keys are not interchangeable across the two designs.

#### API-15 — Minor — Drive ingestion lacks SHA-256 dedupe, update detection, and the DriveSource boundary

- Code: `drive.ts:40-62` lists/downloads and verifies size + MD5; `cli.ts:248-259` writes `drive.json`. No SHA-256 duplicate check, no comparison against a previously imported source, no `DriveSource`/`LocalFolderSource` interface, no 10-minute DB list cache.
- Spec: v2 lines 343-351 (and v1 291-296): `drive_files` cache TTL 10 min, SHA-256 duplicate detection, source update detection, `DriveSource` interface with `RcloneDriveSource`/`LocalFolderSource`.
- Difference: all of these M1 behaviors are absent; `verifyDownload` only checks the current file against the current listing.

#### API-16 — Minor — M0-only routes have no design-doc basis

- Code: `GET /api/book` (`server.ts:46`) and `GET /audio/:page.mp3` (`server.ts:74-99`) are not in v2's API (v2 lines 763-805) nor in the page image spec (which defines only `prepare` and the image route). They are documented only in `README.md:88-94`.
- Spec: none for these exact routes.
- Difference: "code not specified". The prepare/image routes do have a design basis (page image spec 3/4.2); `/api/book` and the audio URL shape do not. This is acceptable for a throwaway spike but is undocumented behavior relative to the specs.

### D. Cache-invalidation design assumptions

#### CACHE-1 — Critical — Direction/spread/lang config changes do not trigger re-analysis, so the design's claimed auto-invalidation does not hold

- Code/spec:
  - `renderFp` is defined with `writingDirection` (resolved `PdfInfo.writingDirection`) and page `isSpread` (cache spec lines 50-55).
  - `ensurePagesInfo` re-analyzes only when `sourceSha256`/`analyzeVersion` are missing/mismatched or the source hash changed (cache spec lines 95-101). It never compares `M0_WRITING_DIRECTION`, `M0_SPREAD_THRESHOLD`, or the `--lang` fallback used by `analyzePdf`.
  - `analyzePdf` is the only place these settings are resolved (`pdf.ts:101-137`); `pages.json` is read verbatim later (`cli.ts:275,284,313`).
  - The local OCR spec says a direction override is applied at analyze time (lines 121-124) and the risk table says "M0_WRITING_DIRECTION で上書きできる（analyze 実行時に反映）" (line 317).
- Difference/failure: changing `M0_WRITING_DIRECTION` (vertical↔horizontal) or `M0_SPREAD_THRESHOLD` changes how `analyzePdf` would classify pages, but `ensurePagesInfo` will not re-run it. `renderFp` then hashes the stale resolved values, so images/OCR are considered valid and the override silently has no effect. The cache design's motivation explicitly lists "モデル・方向・DPI 変更後に `--force` を忘れると古い OCR/画像が使われる" (cache spec line 14) as a hole to close, but the direction part is not closed. A user following the design can get pages OCR'd/read in the previous direction/order (e.g., a vertical spread's part 0/1 swapped relative to the new horizontal setting).
- This is the strongest assumption failure in the cache design. The fix is either to include the analyze settings (writingDirection setting, spreadThreshold, lang) in `analyzeVersion`/a separate analyze fingerprint and re-analyze on mismatch, or to store them in `pages.json` and compare at startup.

#### CACHE-2 — Important — The design's prepare order contradicts the current early-return flow (C4 cannot run without restructuring)

- Code: `cli.ts:319-352`. `prepareImages` runs first (good), but then the function returns immediately if a text page and audio/timings exist (`cli.ts:324-332`). Only if text is missing does it call `ensurePageOcr`/`textPageFor`.
- Spec: cache design lines 74-93 require: 1 images → 2 OCR (`ensurePageOcr`) → 3 text (`textPageFor`, fingerprint validation, delete audio/timings on mismatch) → 4 audio fp validation → 5 URLs. C4 (lines 24-27) requires `text.json` to be checked against OCR and the page's audio/timings deleted on mismatch.
- Difference: the current early return happens before steps 2-3, so C4's text-vs-OCR check is skipped exactly when it matters (existing text/audio). An implementer cannot simply add fp checks to the existing function; the early return must be moved after OCR/text validation. Same root cause as LOC-1, but this is the cache-design assumption that the flow can be layered on as-is.

#### CACHE-3 — Important — `textPageFor` does not read or reuse `text.json`; the design targets the wrong function

- Code: `cli.ts:205-210` `textPageFor` always calls `ensurePageOcr` and rebuilds `buildTextPageFromOcr`; it never reads `text.json`. `text.json` reuse lives in `prepare` via `state.pages.find` (`cli.ts:324`), and `cmdText` reads/writes it separately (`cli.ts:286-288`).
- Spec: cache design lines 84-87 say `textPageFor` should compare `text.json`'s page fingerprint and rebuild/delete audio on mismatch; line 147 repeats "`textPageFor`: `text.json` 再利用判定を fp 比較に変更".
- Difference: the specified validation/delete behavior cannot be implemented in `textPageFor` as written; it must be added to `prepare` (or `textPageFor` must be given the state and changed to a read-validate-write function). Without this, following the design literally would not fix C4.

#### CACHE-4 — Important — `synthesizeChapter` is the sole timings writer and cannot currently carry a fingerprint

- Code: `tts.ts:123-196` `synthesizeChapter` writes `timings/chapter_N.json` (`tts.ts:192-194`) with `{chapterIdx, sentences, durationMs}`. It is called by `cmdTts` (`cli.ts:304-307`) and by `prepare` (`cli.ts:342-345`). Its options (`SynthesizeChapterOptions`, `tts.ts:123-132`) contain no `textFp`/`audioFp`/fingerprint, and `voiceProfile` is available but `textFp` is not.
- Spec: cache design line 67 says timings JSON carries `fingerprint?: string` (= `audioFp`); line 90 says re-generation writes the fingerprint; line 140 lists `PageTimings` (tts.ts) as the place to add the field.
- Difference: to satisfy the design, `synthesizeChapter` must either accept the fingerprint/textFp as a new option or callers must post-process the timings file. Because both `cmdTts` and `prepare` call it, omitting the parameter in either path produces fp-less timings that the next `prepare` will treat as a mismatch and regenerate. The design does not specify this signature change; the writer cannot carry the fingerprint today.

#### CACHE-5 — Minor — `PageTimings` is defined in `cli.ts`, not `tts.ts`, and is not exported

- Code: `cli.ts:212-215` `interface PageTimings { sentences; durationMs }` (local, unexported). `tts.ts` writes an untyped object at line 193.
- Spec: cache design line 140 says "`PageTimings`（`tts.ts`）".
- Difference: the type location in the design is wrong; adding `fingerprint` requires touching `cli.ts` (and ideally exporting a type from `tts.ts`). Minor implementation detail, but the assumption as written is false.

#### CACHE-6 — Minor — `tts_cache` GC assumption needs a voice profile and ignores non-MP3 artifacts

- Code: `sentenceCacheKey(profileHash, text)` (`tts.ts:29-31`); `VoiceProfile.hash` is computed from the current reference WAV/text/lang/speed (`tts.ts:23-27`). `text.json` sentences store `ttsText` but no profile hash. The cache directory contains `<key>.mp3` and `<key>.asm.wav` (`tts.ts:144-147,151-159`), and silence/concat files are written to `audio/` (`tts.ts:170-176`).
- Spec: cache design line 105 says recompute `sentenceCacheKey` from all `text.json` sentences and delete files not in the set.
- Difference: GC can only use the *current* config's profile; if the reference WAV is missing, `buildVoiceProfile` throws and GC must degrade to a warning (design line 108 says failures are warnings, so this is recoverable). Recomputing keys covers `ttsText`, but the implementation must also handle `.asm.wav` and decide whether old-profile files are orphans by design. The design does not spell this out.

#### CACHE-7 — Minor — `tmp`/`audio` GC assumptions conflict with real non-page artifacts

- Code/data: the book `tmp/` currently contains `p0001.jpg`, spread halves, **and** a `model-compare/` directory; `audio/` contains `chapter_0.mp3`, `chapter_0_concat.txt`, `_silence_120.wav`, `_silence_400.wav`, etc.; `timings/` contains `chapter_0.json`.
- Spec: cache design line 103 deletes `tmp/` files with "ページ数超過・不正ファイル名・renderFp 不一致"; lines 105-106 delete only page-exceeding `audio/`/`timings/`.
- Difference: a naive "invalid filename" sweep could delete `tmp/model-compare/`; `chapter_0` (no page 0) is not page-exceeding and survives forever. GC must be restricted to page-image/audio patterns and explicitly treat non-page artifacts; the design's wording is underspecified.

#### CACHE-8 — Minor — OCR model identity is only the model tag, so re-pulling the same tag does not invalidate OCR

- Code: `config.ts:55` `ocrModel` default `glm-ocr`; `ocr.ts:57` sends `model: this.model`; cache validity is engine name only (`cli.ts:49-57`).
- Spec: cache design lines 50-51 has `ocrFp` include `ocrModel` and `ocrNumCtx`, implying model changes invalidate.
- Difference: if the user updates the underlying model under the same Ollama tag (e.g., `ollama pull glm-ocr` changes the digest), `ocrFp` is unchanged and stale OCR is reused. The design does not include an Ollama digest or model file hash; only renaming the tag triggers invalidation. The local OCR spec's `--force` note (lines 247-250) is the intended workaround.

### E. Uncommitted player changes / code not specified

#### PLAY-1 — Important — ±15 s buttons were removed, but v2 requires ±15 s controls

- Code: `index.html:35` now has only 前へ/再生/次へ. The uncommitted diff removed `#back` and `#forward`. Media Session `seekbackward`/`seekforward` handlers remain (`index.html:149-150`).
- Spec: v2 line 815 player requires ±15 秒; line 847 requires Media Session ±15 秒.
- Difference: there is no on-screen ±15 s control anymore. Lock-screen seek still works via Media Session. This is a functional regression relative to v2 and has no design-doc basis.

#### PLAY-2 — Minor — Speed options narrowed/changed from v2's 0.5–3.0 range

- Code: `index.html:36` offers 0.75 / 1.0 / 1.25 / 1.5 (uncommitted; committed had 0.75 / 1 / 1.5 / 2).
- Spec: v2 line 815 speed 0.5–3.0.
- Difference: the player cannot select below 0.75 or above 1.5. No design-doc basis for the narrowed list.

#### PLAY-3 — Minor — Page input caps entry at 3 digits (999 pages)

- Code: `index.html:37` `type="text" inputmode="numeric" pattern="[0-9]{1,3}" maxlength="3"` (uncommitted; committed was `type="number"` with `max=totalPages`).
- Spec: none (page input is not described in the specs; the player is page-based in the M0 spike).
- Difference: for a PDF with more than 999 pages, the input cannot express the page number (prev/next still work). Undocumented current behavior.

#### PLAY-4 — Minor — PWA meta tags and `manifest.json` were added with no design-doc basis; manifest lacks icons; README says none exists

- Code: `index.html:8-11` adds `apple-mobile-web-app-*` meta and `<link rel="manifest" href="/manifest.json">`; untracked `src/player/manifest.json` has name/short_name/start_url/scope/display/colors but **no icons** and no service worker.
- Spec: v2 lines 856-864 require a `vite-plugin-pwa`-generated manifest/service worker with icons and offline caching; no spec describes this hand-written manifest.
- Difference: "code not specified" plus partial PWA implementation. Without icons, Chromium installability is incomplete; iOS uses the page screenshot/apple meta instead. README line 150 still says "M0 には manifest / service worker はありません".

### F. README drift

#### DOC-1 — Minor — README says M0 has no manifest/service worker, but the working tree has both a manifest and a link

- Code: `index.html:11` links `/manifest.json`; `src/player/manifest.json` exists (untracked); Fastify serves `src/player` statically (`server.ts:40`).
- Spec: none; this is a doc-vs-working-tree contradiction. `README.md:150` says "M0 には manifest / service worker はありません". The service-worker half is still true; the manifest half is false.
- Difference: stale documentation in the working tree; a reader would not know the manifest was added.

#### DOC-2 — Minor — README's "no all-page processing command" is misleading for OCR

- Code: `README.md:61` says "全ページを一括処理するコマンドはありません"; `cmdOcr` processes all pages when `--pages` is omitted (`cli.ts:273-279`).
- Spec: local OCR spec line 155 says `ocr` handles "引数ページ or 全ページ".
- Difference: the README statement is true for the text/TTS pipeline but false for OCR. Minor documentation drift.

---

## Cache-invalidation design assumption verification (explicit)

| Assumption (cache spec) | Verification | Verdict |
|---|---|---|
| `PdfInfo` can hold `sourceSha256?`, `analyzeVersion?` (lines 63, 137) | `PdfInfo` is a plain interface (`pdf.ts:14-21`) written as JSON by `cmdAnalyze`; optional fields can be added. `sha256File`/hash computation is new but trivial. | Holds |
| `OcrResult` can hold `fingerprint?` (line 138) | `OcrResult` is `{text,engine,imageWidth,imageHeight}` (`ocr.ts:6-11`); `saveOcrResult` serializes the whole object (`ocr.ts:26-29`), so an optional field survives gzip JSON. | Holds |
| `TextPage`/`TextState` can hold page `fingerprint?` (lines 66, 139) | `TextPage` is `{pageNo,text,sentences}` (`text.ts:8-12`); `TextState.pages` is `TextPage[]`; `loadTextState` passes pages through (`cli.ts:217-226`). Optional field is backward-compatible. | Holds |
| `PageTimings` is in `tts.ts` and can hold `fingerprint?` (lines 67, 140) | The actual `PageTimings` is a local interface in `cli.ts:212-215` and is not exported; `tts.ts:192-194` writes an untyped payload. The field can be added, but the design's file location is wrong. | Partially holds (see CACHE-5) |
| `ensurePageImages` exists and can be extended with sidecar validation/deletion (lines 80, 144) | Function exists (`cli.ts:117-143`), returns part-ordered paths, and is called only from `prepareImages`. It currently renders both halves when one is missing (IMG-1). | Holds with rework |
| `ensurePageOcr` exists and `missing` can include fp mismatch (lines 81, 145) | Function exists (`cli.ts:38-73`) and already computes `missing` per part from existence/engine/force. Adding fp is natural. However it renders its own images via `renderPageJpeg`/`renderSpreadHalves` (`cli.ts:59-66`) instead of calling `ensurePageImages`; cache design line 82 says "画像を用意（手順1）", requiring a refactor to share the renderer. | Holds with rework |
| `imagePathsForPage` exists and maps part order (lines 80, 198) | Exists (`cli.ts:108-115`); uses `info.writingDirection` and `isSpread`; part 0 = right for vertical, left for horizontal. | Holds |
| `prepare` exists and can add fp validation + `?v` (lines 74-93, 148) | `prepare` exists but is a nested function in `cmdServe` (`cli.ts:319-352`); its early return bypasses OCR/text (CACHE-2). `prepareImages` exists (`cli.ts:145-158`). | Fails as ordered (see CACHE-2) |
| `prepareImages` can append `?v=<renderFp>` (lines 149) | It builds URLs `/api/pages/{page}/image/{part}` (`cli.ts:153`); appending a query is trivial. | Holds |
| `synthesizeChapter` can write `audioFp` into timings (lines 67, 90) | It is the only writer of timings and has no textFp/fingerprint parameter (`tts.ts:123-196`); called from both `cmdTts` and `prepare`. | **Fails as-is** (see CACHE-4) |
| `sentenceCacheKey(profileHash,text)` unchanged (line 68) | Matches `tts.ts:29-31` exactly. text.json stores `ttsText`, which is what the function is called with. | Holds |
| Config fields for fingerprints exist: `ocrDpi`, `ocrJpegQuality`, `ocrModel`, `ocrNumCtx`, `sentencePauseMs`, `paragraphPauseMs`, `audioBitrate`, `audioSampleRate` (lines 50-53) | All present in `config.ts:6-29` / `loadConfig` defaults. `VoiceProfile.hash` exists (`tts.ts:20,26`). | Holds |
| `writingDirection` input is resolved `PdfInfo.writingDirection` (line 55) | Field exists (`pdf.ts:19`), but `ensurePagesInfo` does not re-analyze on config change, so the resolved value can be stale relative to `M0_WRITING_DIRECTION`/`M0_SPREAD_THRESHOLD`/`--lang`. | **Fails for config changes** (see CACHE-1) |
| `ensurePagesInfo` startup flow (lines 95-101) | No function exists yet; `cmdServe`/`cmdOcr`/`cmdText`/`cmdTts` read `pages.json` directly (`cli.ts:275,284,313`). Re-analyze on missing source/version/hash is feasible (`analyzePdf` already accepts config/lang). | Holds as design; not implemented |
| GC `tmp`: page-count/invalid-name/renderFp mismatches (line 103) | Real `tmp/` contains `model-compare/` and page images; GC must be pattern-limited (CACHE-7). | Partially holds |
| GC `ocr`: page-count/part-shape/ocrFp mismatches (line 104) | `ensurePageOcr` only reads expected parts; stale parts are never read, so GC is needed. Real data has an old `documentai` part. | Holds |
| GC `tts_cache`: recompute keys from text.json (line 105) | Requires current `VoiceProfile` (reference WAV read), and cache contains `.asm.wav`; text.json stores `ttsText` (good) but no profile hash. | Partially holds (see CACHE-6) |
| GC `audio`/`timings`: not at startup except page-count exceed (line 106) | Real data has `chapter_0` and concat/silence artifacts that are not page-exceeding; they survive. | Minor gap (CACHE-7) |
| Fastify ignores `?v` (line 157) | Fastify/find-my-way matches path only; `prepare`/image/audio handlers never inspect `request.query`. `?v=` on `/api/pages/9/image/0` and `/audio/9.mp3` is harmless. | Holds |
| `resolvePageImage` unchanged (line 158) | Matches `cli.ts:199-203` and `server.ts:63`. | Holds |
| `--force` means "ignore fp and regenerate all parts" (line 152) | `ensurePageOcr` marks all parts missing when `force` (`cli.ts:49-57`). | Holds |
| Delete failures are warnings, processing continues (lines 169-171) | Current ensure functions have no delete logic; implementable with try/catch. No structural blocker. | Holds as design |
| Re-analysis failure aborts startup (line 172) | `cmdServe` currently aborts on unreadable/missing `pages.json`; re-analysis can throw. | Holds as design |
| Legacy data migration: fp-less artifacts become mismatches once and regenerate (lines 205-207) | Real `pages.json` has no `sourceSha256`/`analyzeVersion`; OCR/text/timings/tmp have no fingerprints/sidecars. Once implemented, they are mismatches by definition. **Except** the LOC-1 prepare path must first stop reusing text/audio without validation, otherwise old Document AI text/audio survives. | Holds for files, fails through current prepare (LOC-1/CACHE-2) |
| Old `tmp/p*.jpg` manual deletion becomes unnecessary (line 207) | After sidecar validation replaces the existence check, fp-less old images are deleted/re-rendered. If the implementation retains the current `existsSync` behavior, this claim is false. | Conditional on implementation |
| README "`--force` needed" text is replaced (line 208) | README lines 77 and 96 currently say `--force`/manual deletion is needed; expected until cache design ships. | Not yet (expected) |

---

## Data-state evidence used in this audit

- `data/m0/ai-agent-book/pages.json`: `writingDirection:"vertical"`, `toc:[]`, **no** `sourceSha256`/`analyzeVersion`; `path` uses Windows backslashes.
- `data/m0/ai-agent-book/ocr/p0009_0.json.gz` / `p0009_1.json.gz`: `engine:"glm-ocr"`, `imageWidth:1718`, `imageHeight:2472`, text matches the design's page-9 case.
- `data/m0/ai-agent-book/ocr/p0001_0.json.gz`: **`engine:"documentai"`** with legacy `blocks`/`detectedLanguages` fields.
- `data/m0/ai-agent-book/text.json`: 18 pages; page 1 exists (old Document AI text); page 9 has 19 sentences; each page object is `{pageNo,text,sentences}` with no `fingerprint`.
- `data/m0/ai-agent-book/timings/chapter_1.json`, `chapter_2.json`, `chapter_9.json`: `{chapterIdx,sentences,durationMs}`, no `fingerprint`; page 9 = 19 sentences, 173520 ms.
- `data/m0/ai-agent-book/audio/chapter_1.mp3` and `chapter_9.mp3` exist; `audio/chapter_0.*`, `_silence_120.wav`, `_silence_400.wav`, `chapter_N_concat.txt` also exist.
- `data/m0/ai-agent-book/tmp/`: `p0001.jpg`, `p0002_left.jpg`/`p0002_right.jpg` … plus a `model-compare/` directory; no `.meta.json` sidecars.
- `data/m0/ai-agent-book/tts_cache/`: 988 files (MP3 + `.asm.wav` pairs), no profile-hash directory layout.
- `data/m0/ai-agent-book/settings.json`: leftover `{"ollamaModel":"qwen2.5:14b"}` from the deleted settings feature.
- `spikes/m0/tmp/prepare-9.json`: actual prepare response with 19 sentences, `part` assignments 0/1, and `images` `/api/pages/9/image/0|1` — confirms the page-image response shape.
- Working-tree player diff confirms: 70vh, speed 0.75/1/1.25/1.5, ±15 buttons removed, page input `maxlength=3` text/numeric, PWA meta/manifest added.

## Notes on requirements intentionally superseded

These were checked and are **not** counted as findings:

- v1's Python backend, edge-tts, Google Cloud TTS fallback, Document AI default, PyMuPDF: replaced by v2 and local OCR.
- v2 Document AI, text-layer `needsOcr` detection, LLM text cleanup, ruby/header removal, and chapter detection: replaced by local OCR 4.1-4.3 and its non-goals (lines 301-308).
- v2 settings drawer / hamburger OCR-model switching / `/api/settings` / `/api/models`: explicitly deleted by local OCR 4.5 (the spike has none).
- v2's per-voice chapter audio paths and cache-key formula: the local OCR spec 5.4 explicitly keeps the current M0 `chapter_<page>.mp3` / `tts_cache/` layout; API-14 is recorded as a format mismatch for cross-design awareness, not a runtime bug.
- v2's "delete page images after OCR" (v2 line 364): superseded by the page-image display design, which requires keeping/reusing `tmp` images for display.
- v2's encrypted-PDF password flow (v2 line 355): the local OCR spec replaces 7.2 without carrying it; current code rejects encrypted PDFs with an error (`pdf.ts:70-79`). If the password flow is still wanted, it is an unlisted M1 item.
- v2's `openapi-typescript`/frontend type generation, React/Vite frontend, full UI screens: not present in the spike (M1 scope; not counted as individual findings).
