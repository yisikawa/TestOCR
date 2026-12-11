# Spec-to-spec consistency audit: Drive book TTS design documents

> **注（2026-12-11 整理後）:** 本書が参照する設計書・計画の一部は同日の整理で削除された（内容は Git 履歴に残る）。

- Audit date: 2026-12-11
- Scope: `docs/superpowers/specs/` (six documents)
- Mode: read-only; no source, config, or git state was modified
- Evidence: every cited line number comes from the current file contents. `2026-12-10-m0-results.md` is treated as context, not as a requirement source.

Document keys used below:

| Key | File |
|---|---|
| V1 | `2026-12-10-drive-book-tts-design.md` |
| V2 | `2026-12-10-drive-book-tts-gpt-sovits-ts-design.md` |
| M0R | `2026-12-10-m0-results.md` |
| LOC | `2026-12-11-drive-book-tts-local-ocr-design.md` |
| PID | `2026-12-11-page-image-display-design.md` |
| CINV | `2026-12-11-cache-invalidation-design.md` |

Summary of document status as written:

- V1 declares itself superseded by V2 (`V1:3`) but still carries the status "確定（2026-12-10 承認）" (`V1:6`).
- V2 declares that it replaces V1 (`V2:5`) and is still labelled a draft awaiting user review (`V2:4`), while its section 15 records approved directions (`V2:1298`) and section 18 records approvals (`V2:1369`).
- LOC is approved and reports implementation/verification complete (`LOC:4`), and explicitly replaces V2 sections 7.2, 7.3, 7.4 and related settings/tests/errors (`LOC:6`).
- PID is approved (`PID:3`) and targets the `spikes/m0` player/server/OCR rendering (`PID:5`).
- CINV is approved (`CINV:3`) and targets `spikes/m0` caches (`CINV:5`); per the task framing it is not yet implemented.
- M0R says the original M0 is incomplete (`M0R:11`, `M0R:126-133`).

The central structural problem is that V2 is the product-level design of record, while all three 2026-12-11 documents are scoped to `spikes/m0` and yet change contracts that V2 owns (OCR provider, text processing, data paths, API, player model, cache policy). V2 is not marked as partially superseded, and LOC's own scope statement is inconsistent with the product-level sections it replaces.

---

## 1. Findings

### Critical

#### C-01. OCR provider: Google Document AI vs local glm-ocr

- **Concept:** external dependencies, OCR pipeline, configuration, privacy.
- **Docs:**
  - V2 makes Document AI the default and the only cloud OCR: `V2:11`, `V2:124`, `V2:392-406`, `V2:1303`.
  - V2 requires GCP project/billing/IAM and `GOOGLE_APPLICATION_CREDENTIALS`: `V2:397`, `V2:930-932`.
  - LOC abolishes GCP Document AI and replaces it with Ollama `glm-ocr`: `LOC:13`, `LOC:44`, `LOC:58`, `LOC:98-112`.
  - LOC removes the `@google-cloud/documentai` package and the `M0_DOCAI_*` / `GOOGLE_APPLICATION_CREDENTIALS` environment variables: `LOC:188-193`, `LOC:295-297`.
  - LOC explicitly makes "GCP Document AI / NDLOCR / Tesseract adapter maintenance" a non-goal: `LOC:306`.
- **What conflicts:** Two mutually exclusive OCR backends. V2 requires GCP provisioning and a service-account key; LOC deletes the package, credentials, and setup. V2 also requires retry/rate-limit/cost handling specific to Document AI (`V2:400-406`), while LOC defines an Ollama `/api/generate` request with different timeout, prompt, and response semantics (`LOC:98-112`, `LOC:253-267`). An implementer who follows V2 builds a system that LOC says must not exist.
- **Governing doc:** LOC is later, approved, and reports implementation/verification complete. It should govern the OCR backend. V2 needs an explicit "partially superseded" marker in its header and in sections 7.3, 9, 11.2, and 7.12.
- **Remediation:** State in V2 that Document AI is retired and glm-ocr is the current OCR; or, if Document AI must remain a product option, say so explicitly and keep both contracts in one place. Remove the GCP setup from the current path and mark M0R's GCP instructions as historical.

#### C-02. Spread-half order: language-based vs writing-direction-based

- **Concept:** writing direction, spread semantics, OCR ordering.
- **Docs:**
  - V2: split when width/height exceeds 1.15; Japanese books are processed right page then left page, English books left then right; splitting can be disabled by a setting: `V2:365-368`, `V2:1011`.
  - LOC: order is determined by the book's writing direction, not its language: vertical is right-to-left, horizontal is left-to-right; auto detection samples `wmode`; `M0_WRITING_DIRECTION` can override; fallback is `ja` -> vertical: `LOC:16`, `LOC:47`, `LOC:121-124`, `LOC:146`, `LOC:262`.
  - LOC explicitly records the correction "Japanese can be horizontal and then left-to-right; judge by writing direction, not language": `LOC:330`.
- **What conflicts:** For a Japanese horizontal book, V2 says right-to-left (because Japanese), while LOC says left-to-right (because horizontal). For an English vertical book, V2 says left-to-right, LOC says right-to-left. The two rules produce different `part 0` images, different OCR cache contents, and different image switching during playback. V2 also retains a `spread_split` disable setting (`V2:1011`), while LOC says a split-disable setting is only a possible future addition (`LOC:316`).
- **Governing doc:** LOC. Its correction is explicit and later (`LOC:330`).
- **Remediation:** Replace V2 section 7.2's language rule with the writing-direction rule, or mark that paragraph as superseded. Define what `part 0` means physically and in reading order in both docs.

#### C-03. Text-layer detection vs "OCR every page"

- **Concept:** pipeline stage, OCR cost, page analysis, configuration.
- **Docs:**
  - V2 detects text layers and skips OCR when a page has 40 or more characters, unless replacement characters/control characters are frequent or image coverage is high: `V2:357-361`; `text_layer_min_chars=40` at `V2:1012`.
  - V2's cost estimate relies on "pages with a text layer are not OCR'd": `V2:1115`.
  - LOC abolishes `needsOcr` and OCRs every page: `LOC:14`, `LOC:45`, `LOC:119`, `LOC:176`, `LOC:295`.
- **What conflicts:** Whether a page is sent to OCR, and therefore the processing time and the OCR-cache contents, differ for every text-layer page. LOC's rationale is that embedded text layers were observed to be wrong (`LOC:23`, `LOC:35`), so reusing them would feed wrong text to TTS.
- **Governing doc:** LOC for the current/local line.
- **Remediation:** Mark V2 section 7.2's text-layer logic and `text_layer_min_chars` as superseded. Update V2's cost/performance section so it no longer promises text-layer savings. If the product wants a text-layer fast path, it must be re-specified, not inherited silently.

#### C-04. Scope: `spikes/m0` documents vs the product design

- **Concept:** document scope, supersession, implementation authority.
- **Docs:**
  - LOC's target is `spikes/m0` (`LOC:5`), but its replacement target is product-level V2 sections 7.2, 7.3, 7.4 and related settings/tests/errors (`LOC:6`), and it abolishes GCP Document AI as a design decision (`LOC:44`).
  - LOC also deletes product-facing surfaces in the spike: `/api/settings`, `/api/models`, the settings drawer, and the model selector (`LOC:164-166`), and fixes the OCR model in `.env` (`LOC:17`, `LOC:48`).
  - PID and CINV are also scoped to `spikes/m0` (`PID:5`, `CINV:5`), but they define API/data contracts (`PID:23-43`, `PID:81-84`, `CINV:61-108`).
  - V2 remains the product design, with chapter-level TTS, a settings drawer, and GCP OCR (`V2:3-14`, `V2:649-667`, `V2:819-841`, `V2:1303`).
- **What conflicts:** It is not possible to tell whether the 12-11 decisions are (a) M0-only implementation choices that will be discarded for the MVP, or (b) the new product direction. The same ambiguity applies to the page-level player, the removal of the settings UI, and the OCR provider. An implementer of the MVP cannot know whether to follow V2 or the 12-11 docs.
- **Governing doc:** Needs a decision.
- **Remediation:** Add an explicit scope statement to LOC, PID, and CINV: "These decisions replace the corresponding product sections" or "These are M0-only." Add a forward pointer in V2: "Sections 7.2-7.4 and the OCR/settings parts of sections 7.8-7.9, 9, and 10 are superseded for the current line; the MVP scope is pending." If the 12-11 line is the product direction, promote it into a v3 overview rather than leaving it in spike-scoped documents.

#### C-05. Content unit: chapter-level vs page-level player and API

- **Concept:** pipeline stage, data model, HTTP API, player behavior.
- **Docs:**
  - V2 is chapter-centric: `chapters` table with `idx`, `start_page`, `end_page` (`V2:649-667`); chapter TTS endpoints (`V2:780-783`); chapter audio/timings paths (`V2:542-543`, `V2:587-588`); player chapter navigation (`V2:815`).
  - LOC is page-centric: `text --page N`, `tts --page N`, and `preparePage` per page (`LOC:156-158`); per-page audio/timings `audio/chapter_<pageNo>.mp3` and `timings/chapter_<pageNo>.json` (`LOC:244`).
  - PID is page-centric: `POST /api/pages/:page/prepare`, per-page `audioUrl`, per-page images, page navigation (`PID:23-43`, `PID:102-105`).
  - CINV is page-centric: `prepare(pageNo)`, `timings/chapter_N.json`, `/audio/N.mp3` (`CINV:74-93`).
- **What conflicts:** The unit of text, audio, timing, progress, and playback differs. V2's chapter TTS is generated on demand per chapter and can span pages; the 12-11 line generates one MP3 per page and advances page by page. The word `chapter` is used for both the content chapter and the page-numbered audio file (`chapter_<pageNo>`), which makes the conflict easy to miss.
- **Governing doc:** Needs a decision. If the page model is the new product direction, V2's `chapters` table, chapter endpoints, and chapter player must be rewritten or marked superseded. If the page model is M0-only, LOC/PID/CINV must say that and V2 remains authoritative for the MVP.
- **Remediation:** Decide the MVP content unit before implementation continues. Record the decision in one overview document and update the data model, API, and player sections accordingly. Do not leave `chapter_<pageNo>` as the only naming for a page-level artifact.

#### C-06. Cache invalidation: engine check plus `--force` vs automatic fingerprint invalidation

- **Concept:** cache reuse / invalidation policy.
- **Docs:**
  - LOC defines cache validity as "file exists and `engine === "glm-ocr"`"; changing `M0_OCR_MODEL` requires `--force`; the cache "does not hold the model name": `LOC:18`, `LOC:49`, `LOC:147`, `LOC:246-251`.
  - LOC migration repeats that existing OCR caches are re-OCR'd on engine mismatch and that model changes need `--force`: `LOC:297`.
  - CINV replaces existence/engine-only validation with fingerprints: `ocrFp` includes `renderFp`, `ocrModel`, `ocrNumCtx`, and `OCR_PROMPT_VERSION`; a mismatch deletes and regenerates: `CINV:23-24`, `CINV:50-52`, `CINV:74-93`, `CINV:145-152`.
- **What conflicts:** Under LOC, a model change is a manual `--force` operation and an existing glm-ocr cache is reused even if the model changed. Under CINV, the model change is detected automatically and the stale cache is deleted. An implementer following LOC's section 5.5 would add a manual step that CINV says is unnecessary, and would miss automatic invalidation.
- **Governing doc:** CINV (later, specifically about invalidation) should govern, but LOC must be amended.
- **Remediation:** Replace LOC section 5.5 and its migration note with the fingerprint rule, or add "superseded by cache-invalidation design" and keep `--force` only as an explicit override. State that `ocrModel` is part of `ocrFp` even though the raw cache does not store the model name as a field.

#### C-07. Page-image reuse and migration: existence-based vs fingerprint-based

- **Concept:** page images, cache reuse, migration.
- **Docs:**
  - PID says images are rendered only if they do not exist and are reused otherwise (`PID:18`); migration says no additional reprocessing is needed (`PID:139`).
  - LOC's `ensurePageImages` skips existing files (`LOC:62-64`); the direction/order and renderer version are not part of the existence check.
  - CINV computes `renderFp` from `RENDER_VERSION`, `sourceSha256`, `writingDirection`, `isSpread`, `ocrDpi`, and `ocrJpegQuality`; a mismatch deletes and redraws (`CINV:23-24`, `CINV:50-52`, `CINV:76-83`); it explicitly replaces "redraw only if both halves are missing" with fingerprint validation (`CINV:144`); migration says existing artifacts are regenerated once because they lack fingerprints (`CINV:205-207`).
- **What conflicts:** PID/LOC reuse any existing image, so a stale image produced by the old renderer, the old DPI, or the wrong spread order survives. CINV deletes it. PID also says no migration is needed, while CINV says a one-time regeneration is required.
- **Governing doc:** CINV for cache behavior and migration; PID for the display feature itself.
- **Remediation:** Mark PID P4 and section 8 as superseded by CINV. Update PID's prepare response example to show `?v=` URLs (`CINV:91-93`).

#### C-08. Raw OCR JSON durability: "never auto-delete" vs automatic deletion/GC

- **Concept:** cache policy, data retention, error/migration policy.
- **Docs:**
  - V1 says OCR raw JSON is never automatically deleted and is removed only when the book is deleted: `V1:608`, `V1:861`.
  - V2 repeats "元 PDF、OCR JSON、章テキストは自動削除しない。本の削除時のみまとめて削除する": `V2:757`.
  - V2's rationale is to avoid re-OCR and re-billing when chapter splitting is redone: `V1:333`, `V1:877`, `V2:389`, `V2:405`.
  - CINV deletes OCR gzip files on fingerprint mismatch and during startup GC: `CINV:82`, `CINV:104`, `CINV:169`.
- **What conflicts:** V2 treats OCR JSON as durable user data; CINV treats it as a disposable derived cache. The two policies cannot both be true. With glm-ocr the cost of re-OCR is local time rather than money, but the behavior is still user-visible (a previously processed page can be re-OCR'd and changed).
- **Governing doc:** Needs a decision.
- **Remediation:** Define two classes: (a) the latest raw OCR for a completed book (retained until the book is deleted) and (b) stale OCR invalidated by an input change (deleted and regenerated). If CINV's model is adopted, revise V2's absolute "never auto-delete" statement and explain the retention guarantee.

#### C-09. Privacy and external transmission: Google OCR vs fully local OCR

- **Concept:** external dependencies, privacy, security.
- **Docs:**
  - V2 says page images are sent to Google Document AI for OCR (`V2:235`, `V2:911`) and that the send destination/content must be documented in the README and settings (`V2:911`).
  - LOC makes OCR local through Ollama/glm-ocr (`LOC:13`, `LOC:44`, `LOC:58`); the trust-boundary section of V2 is not updated.
  - V2's claim "TTS text and reference audio are not sent externally" remains true, but its OCR claim is no longer true under LOC.
- **What conflicts:** A user-facing privacy statement says page images leave the PC; the current OCR design says they do not. Following V2 would produce an unnecessary GCP dependency and an incorrect privacy disclosure.
- **Governing doc:** LOC for OCR transmission; V2 for the overall trust boundary, which must be updated.
- **Remediation:** Rewrite V2 section 5.3 and the OCR bullet in section 7.11: "OCR is local; no page images leave the PC. If Document AI is reintroduced as an option, its transmission must be disclosed separately." Remove the README/settings disclosure requirement for Google OCR or scope it to the optional backend.

### Important

#### I-01. V2 OCR result model and OCR-dependent features are orphaned

- **Concept:** data formats, OCR output, layout/ruby/chapter detection.
- **Docs:**
  - V2's `OcrResult` contains `text`, `blocks[]` with bbox/confidence/direction/font_size, `detected_languages[]`, and `engine`: `V2:379-386`.
  - V2 uses blocks/coordinates for reading-order correction: `V2:415-422`; font size for heading detection: `V2:450`; block geometry for ruby heuristics: `V2:424-429`.
  - LOC's `OcrResult` is only `text`, `engine`, `imageWidth`, `imageHeight`: `LOC:72-79`; it drops blocks and uses glm-ocr's reading order as-is: `LOC:308`.
  - LOC makes ruby/header/page-number removal a non-goal: `LOC:304`.
- **What conflicts:** Features that depend on blocks, coordinates, confidence, and font size cannot be implemented from the glm-ocr result. LOC explicitly drops ruby/header removal but does not explicitly say which V2 layout/heading features are dropped. V2 still presents them as current.
- **Governing doc:** LOC for the current OCR contract; V2 sections 7.3-7.4 need a supersession marker.
- **Remediation:** List every V2 OCR-dependent feature and mark it "kept", "dropped", or "needs re-specification". If chapter heading detection is TOC-only (`LOC:307`), remove the font-size heuristic from the current design.

#### I-02. Text normalization, URL removal, TOC skipping, and user dictionary are orphaned

- **Concept:** text processing, TTS text generation, configuration.
- **Docs:**
  - V2 requires NFKC normalization, page/header/ruby removal, URL removal (setting), whitespace normalization, and user dictionary application: `V2:473-478`; `skip_toc_tts=true` at `V2:1017`; user dictionary at `V2:1050`.
  - LOC says OCR text is passed directly to sentence splitting/TTS, with no Ollama formatting (`LOC:15`, `LOC:46`, `LOC:156`); `ttsText` in the example is identical to `text` (`LOC:235`).
  - LOC's non-goals include ruby/header/page-number removal (`LOC:304`) but do not mention NFKC, URL removal, TOC skipping, or the user dictionary.
- **What conflicts:** V2 requires a text-normalization stage and a user dictionary; LOC's "direct" flow does not carry them. It is unclear whether they are dropped, deferred, or still expected inside `buildSentences`.
- **Governing doc:** Needs a decision; LOC governs the M0 flow, V2 governs the product feature set.
- **Remediation:** State explicitly which text transformations survive. If the user dictionary survives, show where it applies in the per-page flow and keep the config key. If TOC skipping survives, define it for the page model (there is no chapter TOC skip in a page-by-page player).

#### I-03. NDLOCR and Tesseract adapters are dropped but V2 still requires them

- **Concept:** external dependencies, OCR adapters, milestones.
- **Docs:**
  - V2 keeps NDLOCR/Tesseract as CLI adapters and lists production adapters in M2: `V2:408-413`, `V2:1257`.
  - LOC's non-goals say GCP Document AI, NDLOCR, and Tesseract adapter maintenance are out of scope: `LOC:306`.
  - LOC keeps only the `OcrEngine` interface for future engines: `LOC:19`, `LOC:50`.
- **What conflicts:** V2 promises a supported adapter set and a milestone deliverable that LOC drops. The `OcrEngine` interface is retained, but the concrete adapters are not.
- **Governing doc:** LOC for the current line; V2 for the product roadmap needs a decision.
- **Remediation:** Mark the adapter deliverables as deferred/removed in V2, or state that LOC's non-goal is M0-only. Keep the interface contract and a fake implementation for tests.

#### I-04. Settings surface and config keys are superseded but not reconciled

- **Concept:** configuration, environment variables, defaults, player settings UI.
- **Docs:**
  - V2 keeps `ocr_engine` (documentai/ndlocr/tesseract): `V2:1008`; `text_layer_min_chars`: `V2:1012`; `spread_split`: `V2:1011`; `force_ocr`: `V2:1013`; `remove_ruby`, `remove_furigana_parens`, `remove_headers_footers`, `skip_toc_tts`: `V2:1014-1017`; `chapter_fallback_chars_ja/en`: `V2:1018-1019`; `user_dictionary`: `V2:1050`.
  - V2's settings drawer exposes OCR engine, DPI, spread split, force OCR, ruby/header/TOC removal: `V2:825`, `V2:1062`; the `/api/settings` and `/api/models` endpoints are specified at `V2:790-793`.
  - LOC deletes the settings drawer, model selector, `/api/settings`, `/api/models`, `SettingsSchema`, `ModelsSchema`, and the `buildServer` settings option: `LOC:164-166`; it fixes the OCR model in `.env`: `LOC:17`, `LOC:48`; OCR engine switching is a non-goal: `LOC:305`.
  - LOC's config table deletes `docaiProject`, `docaiLocation`, `docaiProcessorId`, `googleCredentials`, `textLayerMinChars`, and the formatting `ollamaModel`/`ollamaTimeoutMs`: `LOC:170-180`; it adds `ocrModel`, `writingDirection`, `ocrNumCtx`, `ocrTimeoutMs`: `LOC:174-178`.
- **What conflicts:** Some V2 keys are explicitly deleted, some are silently orphaned, and some are deleted only in the spike. The product settings UI still exposes settings that no longer have a backend. `spread_split` and the chapter fallback keys have no LOC replacement, while `remove_*` and `skip_toc_tts` conflict with LOC's non-goals.
- **Governing doc:** LOC for the current M0 config; V2 for the product config needs a decision.
- **Remediation:** Publish one config table with a status per key: current / removed / M0-only / product-only. Explicitly delete `ocr_engine`, `text_layer_min_chars`, `force_ocr`, `remove_ruby`, `remove_furigana_parens`, `remove_headers_footers`, `skip_toc_tts`, `chapter_fallback_chars_*`, and `user_dictionary` if they are no longer implemented, or re-specify them. Align the settings drawer with the surviving keys.

#### I-05. `text.json` / timings "format unchanged" vs fingerprint extension

- **Concept:** data formats, cache metadata, migration.
- **Docs:**
  - PID P3 says the mapping is computed from OCR cache and `text.json` / `timings` are not changed (`PID:17`); the non-goal list repeats "text.json / timings の形式変更" (`PID:134`); migration says no additional reprocessing (`PID:139`).
  - CINV adds optional `fingerprint` fields to `TextPage` and `PageTimings`: `CINV:66-67`, `CINV:135-140`; it also says existing `text.json` and timings without fingerprints are regenerated once (`CINV:205`).
- **What conflicts:** "No format change / no migration" versus "optional field added / one-time regeneration". The extension is backward-compatible in shape, but the statements are not compatible as written: an implementer following PID would not add the field or plan the regeneration.
- **Governing doc:** CINV (later) governs the cache design; PID governs the image display and part mapping.
- **Remediation:** Change PID to: "The part mapping does not require a schema change; the cache design later adds optional `fingerprint` fields to `text.json` and `timings`." Add a cross-link from PID P3 to CINV section 4.1/5.2.

#### I-06. Page-level API contract is absent from the design of record

- **Concept:** HTTP API, routes, response fields.
- **Docs:**
  - PID defines `POST /api/pages/:page/prepare` and `GET /api/pages/:page/image/:part`: `PID:23-43`, `PID:81-84`.
  - LOC refers to the existing prepare API and `preparePage` per page: `LOC:158`, `LOC:166`.
  - CINV defines the prepare sequence and URL forms `/api/pages/N/image/P?v=...` and `/audio/N.mp3?v=...`: `CINV:74-93`.
  - V2's API table has no page prepare, page image, or `/api/book` route; it defines chapter endpoints instead: `V2:765-794`.
- **What conflicts:** The page API is a first-class contract in the three 12-11 docs but does not exist in V2. There is no route definition for the image endpoint in V2, no `images` response field, and no page-level preparation job.
- **Governing doc:** Needs a decision: either add the page API to the product design or explicitly scope it to M0.
- **Remediation:** Add a route table to the consolidated overview covering `/api/pages/:page/prepare`, `/api/pages/:page/image/:part`, `/api/book`, and `/audio/:page.mp3`, including auth, response fields, caching headers, and 400/404/500 behavior. Link PID and CINV to it.

#### I-07. Overloaded and undefined terms

- **Concept:** terminology: `part`, `chapter`, `direction`, `cache`, `engine`, `state`.
- **Docs and meanings:**
  - `part`: V1/V2 define it only as the spread-half index 0/1 (`V1:526`, `V2:637-638`). LOC defines `part 0` as the first in reading order (vertical = right, horizontal = left): `LOC:210-212`. PID repeats reading order and extends it to non-spread pages (`PID:41-43`). V2 never says whether `part` is physical left/right or reading-order index.
  - `chapter`: a content chapter in V2 (`V2:649-667`, `V2:441-456`), but `chapter_<pageNo>` is a page-numbered audio/timing file in LOC (`LOC:244`) and CINV (`CINV:67`); M0R also uses `tts --chapter 0` (`M0R:176`) while LOC uses `tts --page N` (`LOC:157`).
  - `direction`: block direction in V2's OCR result (`V2:383`), page layout `horizontal/vertical/unknown` in `book_pages` (`V2:643`), and book-level `writingDirection` in LOC (`LOC:117`) and CINV (`CINV:50`).
  - `cache`: V1/V2 use it for TTS sentence/audio caches (`V1:604-609`, `V2:753-759`); LOC uses it for OCR gzip (`LOC:246-251`); CINV uses it for all derived artifacts plus browser cache (`CINV:9`).
  - `engine`: V2 has a selectable OCR engine (`V2:1008`) and a fixed TTS engine (`V2:1020`); LOC's `engine` is the fixed cache-compatibility string `"glm-ocr"` (`LOC:75`, `LOC:248`).
  - Type names: `TextState` (`CINV:66`), `TextPage` (`CINV:135`), `PageContent` (`LOC:128`), `PageTimings` (`CINV:140`), `PlayerPage` (`PID:85`). They overlap without a defined mapping.
- **What conflicts:** The same words refer to different data and behavior, which makes the chapter/page, part-order, and cache-retention conflicts easy to misread as compatible.
- **Governing doc:** Needs a glossary; no single doc currently defines the terms.
- **Remediation:** Add a glossary to the consolidated overview with one definition per term and the file/type/API field that uses it. Rename page-level audio/timing files away from `chapter_` if the page model is adopted.

#### I-08. Empty OCR result behavior differs

- **Concept:** error handling, page/text inclusion.
- **Docs:**
  - V2: "OCR result empty -> record the page as empty; do not create an empty chapter": `V2:1086`.
  - LOC: empty response is normal and cached, but the page is not added to `text.json`; if all parts are empty, `preparePage` returns "no text to read" and the player shows an error and can advance: `LOC:160`, `LOC:274`, `LOC:278`.
- **What conflicts:** V2 records an empty page and relies on chapter splitting not to create an empty chapter; LOC omits the page from `text.json` and treats an all-empty page as an error at prepare time. This changes what the player sees and whether the page is navigable.
- **Governing doc:** LOC for the page model. If V2's chapter model remains, the two need separate rules.
- **Remediation:** Make one rule: an OCR-empty page is either a first-class empty page or an error. Update the other doc.

#### I-09. Auth and security requirements are orphaned in the 12-11 docs

- **Concept:** authentication, security, API access.
- **Docs:**
  - V2 requires a password login, signed session cookie, origin checks, rate limiting, and authenticated audio responses: `V2:763`, `V2:797-799`, `V2:900-914`.
  - LOC, PID, and CINV never mention auth; they define open prepare/image/audio routes: `PID:23-43`, `PID:81-84`, `CINV:74-93`.
  - M0R's live smoke calls `/health`, `/api/chapters`, and `/audio/0.mp3` without a login: `M0R:238-241`.
- **What conflicts:** The product design requires VPN plus session-cookie auth for audio; the current spike docs do not carry that requirement and describe routes as if unauthenticated. There is no statement that auth is deferred to M1 (unlike the PWA manifest/service worker, which M0R explicitly defers at `M0R:201`).
- **Governing doc:** V2 for the product security requirement; LOC/PID/CINV must state that auth is M0-deferred or retain the requirement.
- **Remediation:** Add an explicit "M0 has no app auth; only VPN/localhost" note to the spike docs, or add the auth requirement to the prepare/image/audio routes. Do not leave a private-book server implicitly open.

#### I-10. Deployment TLS: Caddy internal CA vs mkcert leaf certificate

- **Concept:** external dependencies, deployment, HTTPS.
- **Docs:**
  - V1 and V2 specify Caddy with `tls internal` and installing the Caddy local root CA on the iPhone: `V1:753-757`, `V2:933`, `V2:947-950`.
  - M0R says the actual setup uses an existing mkcert leaf certificate from `smart_speaker_ts`, and explicitly says "Caddy's internal CA and an additional root-certificate profile are not used": `M0R:68-75`, `M0R:245-248`.
  - LOC's "maintained" list includes deployment (`LOC:7`), so V2's deployment section remains nominally current.
- **What conflicts:** Two different certificate/trust models. Following V2 produces a different iPhone trust setup than the one M0R records. This is not just an M0 detail: it changes what the user installs and trusts.
- **Governing doc:** Needs a decision. M0R is a results doc, not a requirement, so it cannot silently override V2; but V2 has not been updated to the actual mkcert setup.
- **Remediation:** Choose mkcert or Caddy internal CA, document the certificate paths and iPhone trust steps in one place, and update V2 section 7.12 and the V1 history note. The firewall port also needs to match (see M-04).

#### I-11. Cache fingerprints omit TTS inputs exposed by V2

- **Concept:** cache invalidation, configuration defaults.
- **Docs:**
  - V2 exposes `tts_text_split_method=cut5` (`V2:1027`), `audio_bitrate` (`V2:1033`), `audio_sample_rate` (`V2:1034`), and `audio_channels=1` (`V2:1035`).
  - CINV's `audioFp` includes `textFp`, `VoiceProfile.hash`, `sentencePauseMs`, `paragraphPauseMs`, `audioBitrate`, `audioSampleRate`, and `TTS_VERSION`: `CINV:53`.
  - `VoiceProfile` includes speed (`V2:679-680`), so speed is covered.
- **What conflicts:** Changing `audio_channels` or `tts_text_split_method` can change the synthesized audio, but neither is in `audioFp`; an existing timings file would be reused. `tts_text_split_method` is a GPT-SoVITS request parameter (`V2:1027`, request example `V2:513`), so it is an output-affecting input, not a cosmetic setting.
- **Governing doc:** CINV for the fingerprint definition; V2 for the config keys.
- **Remediation:** Add `audioChannels` and `ttsTextSplitMethod` (and any other output-affecting TTS request field) to `audioFp`. If a key is deliberately excluded, document why.

#### I-12. Migration gaps across the old and new lines

- **Concept:** migration, data formats, settings.
- **Docs and gaps:**
  - LOC's migration section covers only `.env` keys and OCR caches (`LOC:293-299`). It does not mention `pages.json` files that predate `writingDirection` (`LOC:117-124`, example at `LOC:204`) or old glm-ocr caches created with the old language-based spread order. LOC's cache validity is engine-only, so those caches remain valid (`LOC:246-251`).
  - CINV covers `pages.json` (`sourceSha256`/`analyzeVersion` re-analysis) and stale artifacts with missing fingerprints (`CINV:97-101`, `CINV:205-207`), but it is not implemented yet.
  - V2 does not describe a migration from Document AI/edge-tts-era data or from the chapter model to the page model; its Drizzle/Alembic migration tables (`V2:750`, `V2:1364`) cover schema, not artifact invalidation.
- **What conflicts:** Existing `pages.json` without `writingDirection`, old spread-order OCR caches, and product DB/settings rows have no stated migration in the doc that introduces the change. LOC's "command system is unchanged" (`LOC:298`) does not imply the artifacts are current.
- **Governing doc:** CINV defines the mechanism, but LOC must state the one-time steps for artifacts that predate the fingerprint design.
- **Remediation:** Add a migration table to the consolidated overview: `pages.json` (re-analyze if `analyzeVersion`/`sourceSha256` missing), OCR gzip (fingerprint mismatch -> re-OCR), page images (sidecar missing -> re-render), `text.json` (fingerprint mismatch -> rebuild), timings/audio (fingerprint mismatch -> re-synthesize), `tts_cache` (orphan GC), settings/DB (explicit drop/rename list). Include the expected one-time cost for page 9 (the docs already cite about 5 seconds OCR plus several minutes TTS at `CINV:205`).

#### I-13. Missing cross-references

- **Concept:** document dependencies and contracts.
- **Docs:**
  - PID depends on LOC's `engine === "glm-ocr"` cache contract, `buildSentences`, `part`, `writingDirection`, and the prepare flow (`PID:23`, `PID:41-50`, `PID:62-73`), but does not link to LOC anywhere.
  - CINV depends on LOC's and PID's artifacts and type names: `pages.json`, OCR gzip, `text.json`, timings, page images, `ensurePageOcr`, `VoiceProfile.hash`, `sentenceCacheKey` (`CINV:61-68`, `CINV:110-141`), but links to neither LOC nor PID.
  - V2 has no forward pointer to LOC and still presents the superseded OCR/text sections as current (`V2:392-479`).
- **What conflicts:** The later documents are the only place where the contracts are defined, but a reader of PID/CINV cannot discover LOC's definitions from them, and a reader of V2 cannot discover that its sections were replaced.
- **Governing doc:** None; this is a documentation-structure defect.
- **Remediation:** Add a "Dependencies / supersedes" header to PID and CINV that links LOC and V2 sections. Add a "Partially superseded" banner to V2. Add a single overview page that all four link to.

### Minor

#### M-01. V2 internal OCR cache path inconsistency

- **Concept:** OCR cache data format.
- **Docs:** V2 section 7.3 says `ocr/<page>.json.gz` (`V2:389`), while section 7.7's file layout says `ocr/<page_no>_<part>.json.gz` (`V2:586`). With spread halves, the first form cannot distinguish two parts.
- **Governing doc:** LOC/PID (`ocr/p####_{part}.json.gz`, `LOC:210-212`, `PID:48`) should govern. Fix V2 section 7.3 or mark it superseded.

#### M-02. Timing field naming: `start_ms`/`end_ms` vs `startMs`/`endMs`

- **Concept:** timings JSON and prepare response fields.
- **Docs:** V2 describes `start_ms` / `end_ms` (`V2:549-550`); PID's prepare response uses `startMs` / `endMs` (`PID:31-32`); CINV refers to `timings.sentences` without a field list (`CINV:67`).
- **What conflicts:** The docs do not say whether the file uses snake_case and the API maps to camelCase, or whether the file itself uses camelCase. PID treats `timings.sentences` as directly assignable (`PID:91`).
- **Governing doc:** Needs a decision; pick one JSON convention per layer and state the mapping.

#### M-03. Page-image storage location: `data/books/.../pages` vs `tmp/`

- **Concept:** file layout.
- **Docs:** V2 stores page images under `data/books/<id>/pages/<page_no>.jpg` for M0 quality checking and deletes them after OCR in M1 (`V2:585`); LOC/PID/CINV use `tmp/p####_right.jpg`, `tmp/p####_left.jpg`, `tmp/p####.jpg` (`LOC:62-64`, `PID:62-63`, `CINV:64`).
- **What conflicts:** The page-image display feature deliberately keeps images after OCR for display (`PID:18`), so V2's "delete after OCR" plan is obsolete, and the directory differs.
- **Governing doc:** PID/CINV for the display feature; V2's file layout needs an update.

#### M-04. Ports: 8000 vs 8001 and 443 vs 3001

- **Concept:** deployment, Caddy/Fastify configuration.
- **Docs:** V2 binds Fastify to `127.0.0.1:8000` and Caddy proxies to it (`V2:200`, `V2:938`, `V2:941`); M0R uses `serve --port 8001` because 8000 is occupied, Caddy proxies to 8001, and HTTPS is on 3001 (`M0R:48`, `M0R:202`, `M0R:246-248`). V2's firewall discussion uses 443 (`V2:902`).
- **What conflicts:** The environment of record and the design of record use different ports. An implementer following V2 will collide with the existing `Manager` process documented in M0R (`M0R:202`).
- **Governing doc:** Needs a decision: document the port allocation as environment-specific, or update V2 to 8001/3001.

#### M-05. M0 status and acceptance criteria are stale/inconsistent

- **Concept:** milestones, status, acceptance criteria.
- **Docs:** M0R says M0 is incomplete and lists Document AI-based acceptance criteria (`M0R:11`, `M0R:126-133`); V2's M0 section requires Document AI and a MuPDF.js/TypeScript vertical slice (`V2:1177-1204`); LOC says implementation and verification are complete (`LOC:4`, `LOC:329`).
- **What conflicts:** There are now two "M0" definitions: the original V2/M0R criteria and the local-OCR line that LOC declares complete. The docs do not say whether the original M0 criteria are abandoned, partially met, or superseded.
- **Governing doc:** Needs a status reconciliation. Keep one authoritative milestone table.

#### M-06. `OcrEngine` "interface maintained" claim vs changed signature

- **Concept:** OCR adapter contract.
- **Docs:** LOC says the `OcrEngine` interface is maintained (`LOC:19`, `LOC:50`), but V2's signature is `recognize(image, pageRef, languageHint)` with a block-based result (`V2:380-386`), while LOC's signature is `recognize(imagePath)` with a text-only result (`LOC:80-83`, `LOC:72-79`).
- **What conflicts:** The name is kept, but the contract is not. Existing fakes or adapters written to V2's interface will not compile.
- **Governing doc:** LOC's explicit interface definition. Reword "maintained" to "the abstraction is retained; the method signature and result shape are simplified."

#### M-07. Retry-count wording: "2 retries" vs "initial + 2 = 3 attempts"

- **Concept:** error handling, retry policy.
- **Docs:** V1/V2 say "retry up to 2 times" for OCR (`V1:334`, `V2:390`); LOC says "initial + 2 retries (3 total)" (`LOC:109`, `LOC:267`); V2's TTS config `tts_retry_attempts=3` includes the initial attempt (`V2:1029`).
- **What conflicts:** If "2 retries" means 2 total attempts, it conflicts with LOC's 3; if it means 2 additional attempts, they agree. The docs never define the counting convention.
- **Governing doc:** Define "attempts including initial" once and apply it to OCR and TTS.

#### M-08. M0R still documents the retired Document AI setup

- **Concept:** external dependencies, setup instructions.
- **Docs:** M0R's "next steps" includes GCP login, Document AI API enablement, service-account creation, and `M0_DOCAI_*` variables (`M0R:147-158`); LOC deletes those variables and the package (`LOC:193`, `LOC:295`).
- **What conflicts:** M0R is context, not requirements, but its "next steps" read as current instructions. A reader could provision GCP unnecessarily.
- **Governing doc:** LOC for the current OCR setup. Add a historical note to M0R or mark the GCP section as obsolete.

#### M-09. PID prepare response example and cache-header rationale are stale

- **Concept:** HTTP response fields, browser caching.
- **Docs:** PID's prepare example returns `/audio/9.mp3` and `/api/pages/9/image/0` without a version query (`PID:28-37`); CINV adds `?v=<fp first 8>` to both (`CINV:27`, `CINV:91-93`). CINV's rationale says "keep `Cache-Control: max-age=3600`" (`CINV:27`), while V2 sets audio to `max-age=31536000, immutable` (`V2:797`).
- **What conflicts:** The example is out of date after CINV, and the cache-header rationale mentions only the image max-age, not the audio max-age.
- **Governing doc:** CINV for the URL form; PID for the response shape. Update the example and the rationale.

#### M-10. V2 draft status and V1 confirmed status are stale

- **Concept:** document status and approval.
- **Docs:** V2 is labelled "draft (user review pending)" (`V2:4`), while section 15 records approved directions and section 18 records approvals (`V2:1298`, `V2:1369`); V1 is labelled "confirmed (2026-12-10 approved)" (`V1:6`) under a superseded banner (`V1:3`).
- **What conflicts:** The status lines do not communicate the actual authority of the documents. V2 says its wording is still pending user review, but later approved specs treat its sections as the base. V1 says "confirmed" even though it is superseded.
- **Governing doc:** Update the status lines: V1 "superseded"; V2 "partially superseded; product baseline with pending sections" or "approved as direction, not final text".

#### M-11. V2 stores one `voice_profile_hash` per chapter while retaining multiple voice files

- **Concept:** TTS data model.
- **Docs:** V2's `chapters` table has a single `voice_profile_hash` (`V2:662`); section 7.5 says changing voice/model/speed generates a separate file and the new voice takes priority (`V2:544`), and cache eviction deletes old audio (`V2:755-756`).
- **What conflicts:** The table can reference only the latest voice profile, while old audio/timings files remain until eviction. There is no mapping from a chapter to all voice files. This is an internal V2 ambiguity, not a cross-doc conflict.
- **Governing doc:** V2. Add an explicit "current voice profile" field and either a voice-file listing or a documented orphan policy.

---

## 2. Concept matrix summary

Legend: `current` = presented as current in that doc; `superseded` = doc itself or a later doc says replaced; `n/a` = not covered; `spike` = implemented/described for `spikes/m0`; `decision` = needs a decision.

| Concept | V1 | V2 | M0R | LOC | PID | CINV | Finding IDs |
|---|---|---|---|---|---|---|---|
| Pipeline / CLI | import job; OCR -> text -> chapter split; on-demand chapter TTS (`V1:162-172`, `V1:702`) | same, job types and job events (`V2:874-898`) | spike CLI: `fetch`, `analyze`, `ocr`, `text`, `tts`, `serve`, `doctor` (`M0R:166-177`) | `analyze`/`ocr`/`text --page`/`tts --page`/`serve`/`doctor` (`LOC:132-160`, `LOC:182-186`) | page prepare (`PID:23`) | `prepare(pageNo)` (`CINV:74-93`) | C-04, C-05, I-06 |
| Config / env | snake_case config.toml, Document AI, edge-tts (`V1:805-840`) | same key style, GPT-SoVITS, `tts_concurrency=1`, `audio_bitrate=96k` (`V2:1002-1050`) | `M0_*` env; Document AI and GPT-SoVITS (`M0R:112`, `M0R:158`) | `M0_OCR_MODEL`, `M0_OCR_NUM_CTX`, `M0_OCR_TIMEOUT_MS`, `M0_WRITING_DIRECTION`; GCP keys deleted (`LOC:168-180`, `LOC:295-297`) | uses `M0Config` (`PID:58`) | version constants, no env additions (`CINV:34-44`, `CINV:115-118`) | C-01, C-06, I-04, I-11 |
| `pages.json` | not defined | not the spike format | `pages.json` exists (`M0R:174`) | `{path,title,pageCount,writingDirection,toc,pages[]}` (`LOC:197-208`) | reads `page.isSpread` (`PID:47`) | adds `sourceSha256?`, `analyzeVersion?` (`CINV:61-63`, `CINV:97-101`) | I-12 |
| `text.json` | not defined | not defined | written by `text` (`M0R:175`) | `{title,totalPages,pages:[{pageNo,text,sentences[]}]}` (`LOC:224-240`) | says format unchanged (`PID:17`, `PID:134`) | adds `fingerprint?` per page (`CINV:66`, `CINV:135-140`) | C-05, I-05 |
| Timings / audio paths | `audio/<chapter_idx>/<voice>.mp3`, `timings/<chapter_idx>/<voice>.json` (`V1:463-464`) | `audio/<chapter_idx>/<voice_profile_hash>.mp3`, `timings/<chapter_idx>/<voice_profile_hash>.json` (`V2:542-543`, `V2:556-557`) | live audio `chapter_0.mp3` (`M0R:230-241`) | `audio/chapter_<pageNo>.mp3`, `timings/chapter_<pageNo>.json` (`LOC:244`) | `audioUrl: /audio/9.mp3`, `startMs/endMs` (`PID:28-32`) | `timings/chapter_N.json`, `/audio/N.mp3?v=` (`CINV:67`, `CINV:87-93`) | C-05, I-05, I-07, M-02 |
| OCR cache | `ocr/<page>.json.gz`, blocks, never auto-delete (`V1:333`, `V1:608`) | `ocr/<page_no>_<part>.json.gz`, blocks, never auto-delete (`V2:389`, `V2:586`, `V2:757`) | Document AI cache tested (`M0R:43`) | `ocr/p####_{part}.json.gz`, `{text,engine,imageWidth,imageHeight}`, engine check (`LOC:210-222`, `LOC:246-251`) | reads `ocr/p####_{part}.json.gz`, requires `engine === "glm-ocr"` (`PID:48`) | adds `fingerprint?`; deletes on mismatch/GC (`CINV:65`, `CINV:82`, `CINV:104`) | C-06, C-08, I-01, M-01 |
| Page images / sidecars | not defined | `data/books/<id>/pages/<page_no>.jpg`, deleted after OCR in M1 (`V2:585`) | not defined | `tmp/p####_right.jpg`, `tmp/p####_left.jpg`, `tmp/p####.jpg` (`LOC:62-64`) | same tmp images, `images[]` in prepare, `GET /api/pages/:page/image/:part` (`PID:34-38`, `PID:62-63`, `PID:81-84`) | `tmp/p####.meta.json` `{fingerprint, files}`, `?v=` (`CINV:64`, `CINV:76-83`, `CINV:91`) | C-07, M-03, M-09 |
| DB / metadata | SQLite: drive_files, books, book_pages, chapters, jobs, progress, tts_cache, settings (`V1:489-609`) | adds normalized columns, voice_profiles, job_events, job payload/settings/voice hash, chapters.voice_profile_hash (`V2:595-751`) | SQLite tests (`M0R:42-43`) | no DB changes described; M0 is file-based per page (`LOC:197-251`) | no DB changes | `TextPage`/`PageTimings` optional fields (`CINV:135-140`) | C-05, I-01, I-12, M-11 |
| HTTP API | chapter/audio/timings/progress/SSE/settings (`V1:615-648`) | adds retry/beacon/cache purge, settings semantics (`V2:765-805`) | live `/health`, `/api/chapters`, `/audio/:page`, `/` (`M0R:238-241`) | deletes `/api/settings` and `/api/models`; keeps prepare/audio/sentence sync (`LOC:162-166`) | adds `/api/pages/:page/prepare` and image route; page player (`PID:23-43`, `PID:81-105`) | keeps routes, adds `?v=` (`CINV:91-93`, `CINV:156`) | C-05, C-09, I-06, I-09 |
| Player / layout | chapter player, text highlight, no page image (`V1:664-692`) | chapter player, settings drawer, text highlight (`V2:807-872`) | page-level player on 8001/3001 (`M0R:234-248`) | prepare per page, sentence sync, page navigation (`LOC:158`, `LOC:162-166`) | image large (~55vh) plus small current sentence, half-page switching (`PID:16-19`, `PID:94-105`) | no layout change; URL versioning (`CINV:27`) | C-05, I-06, M-09 |
| Cache reuse / invalidation | TTS cache, LRU 10/20 GB, OCR JSON durable (`V1:604-609`) | voice-profile cache, LRU 10/20 GB, OCR JSON durable (`V2:536-545`, `V2:753-759`) | not specified | engine check, model change via `--force` (`LOC:246-251`) | reuse if image exists (`PID:18`, `PID:139`) | fingerprint all artifacts, delete/regenerate, startup GC, `?v=` (`CINV:23-28`, `CINV:74-108`) | C-06, C-07, C-08, I-11, I-12 |
| Writing direction / spread | aspect ratio > 1.15; Japanese right->left, English left->right (`V1:310-313`) | same, `spread_split=auto` (`V2:365-368`, `V2:1011`) | `needsOcr=1`; chapter fix; no direction recorded (`M0R:33`) | writingDirection vertical/horizontal; vertical right->left, horizontal left->right; wmode auto; override (`LOC:16`, `LOC:47`, `LOC:117-124`) | `part 0` = reading-order first; non-spread = one image (`PID:41-43`) | `writingDirection` is a `renderFp` input (`CINV:50`, `CINV:55`) | C-02, C-05, I-07 |
| Error handling | Document AI/edge-tts errors, page retry, restart recovery (`V1:847-866`) | adds GPT-SoVITS/MuPDF/retry/beacon errors (`V2:1079-1107`) | live smoke only (`M0R:209-254`) | Ollama errors, empty response, old cache, all-parts-empty (`LOC:269-278`) | image failure -> `images: []`; 404 -> hide (`PID:107-115`) | fp missing/corrupt -> regenerate; analyze failure -> exit (`CINV:167-175`) | C-08, I-08, M-05, M-07 |
| Migration | none (first design) | none from V1, schemas via Drizzle (`V2:750`) | M0 handoff notes (`M0R:199-207`) | env + OCR cache migration (`LOC:293-299`) | says no reprocessing needed (`PID:139`) | one-time regeneration of all artifacts (`CINV:203-208`) | C-07, I-05, I-12 |
| External deps | rclone, PyMuPDF, Document AI/NDLOCR/Tesseract, edge-tts/Google TTS, Caddy, ffmpeg (`V1:20-28`) | rclone, MuPDF.js, Document AI, GPT-SoVITS, Caddy, ffmpeg (`V2:20-30`, `V2:916-926`) | rclone, mupdf, Document AI, GPT-SoVITS, Caddy/mkcert, ffmpeg (`M0R:15-31`, `M0R:62-75`) | rclone, MuPDF.js, Ollama/glm-ocr, GPT-SoVITS, ffmpeg; GCP removed (`LOC:13`, `LOC:188-193`, `LOC:299`) | none new (uses page images) | none new | C-01, C-09, I-03, I-10 |
| Scope / status | superseded by V2 (`V1:3`) | product baseline, labelled draft (`V2:4`), replaces V1 (`V2:5`) | context; M0 incomplete (`M0R:11`) | spike-scoped (`LOC:5`) but replaces V2 sections (`LOC:6`); implementation complete (`LOC:4`) | spike-scoped (`PID:5`); approved (`PID:3`) | spike-scoped (`CINV:5`); approved (`CINV:3`); not implemented | C-04, C-05, M-05, M-10 |

Matrix conclusions:

- The documents agree on the high-level goal (Drive PDF -> OCR -> sentence/audio -> PWA playback), on rclone/GPT-SoVITS/ffmpeg, and on the 120 ms/400 ms pause defaults.
- They do not agree on the OCR backend, text/layout processing, content unit, page-image/cache behavior, settings surface, or deployment TLS.
- The 55vh image layout has no competing value; only PID specifies it (`PID:16-18`, `PID:98`). There is no `55vh` conflict to resolve.
- The largest risk is not a single stale sentence; it is the missing statement of which document governs the MVP. Every critical finding below the first two is amplified by that scope ambiguity.

---

## 3. Recommended remediation

1. **Add supersession/status headers.**
   - V2: add "Partially superseded 2026-12-11: OCR/text/PDF sections 7.2-7.4, related config/error rows, and the settings/API surface are superseded by the local-OCR design; the page-level player/data contract is superseded by the page-image and cache-invalidation designs. MVP scope pending."
   - LOC: add "M0 implementation of the new OCR line; decisions D1-D7 are intended to replace V2 7.2-7.4. Whether this is the MVP direction is a separate decision."
   - PID: add "Cache reuse/migration behavior in P4 and section 8 is superseded by the cache-invalidation design."
   - V1: change the status line from "confirmed" to "superseded/historical".
   - V2: resolve the "draft/user review pending" line against the recorded approvals.

2. **Write one consolidated current-overview document (v3)** and make it the entry point. It should contain:
   - a decision on the content unit (page-level vs chapter-level);
   - the current pipeline and CLI commands, including `fetch`, `analyze`, `ocr`, `text`, `tts`, `serve`, and `doctor`;
   - one config table with current/removed/M0-only/product-only status;
   - one data-format section covering `pages.json`, `text.json`, OCR cache, image sidecars, timings, audio, and DB metadata;
   - one API table covering page prepare/image, book, audio, auth, caching, and error shapes;
   - one cache-fingerprint section covering every output-affecting input;
   - one glossary for `part`, `chapter`, `direction`, `cache`, `engine`, and `state`;
   - one migration table per artifact.

3. **Make the open decisions explicitly.** At minimum:
   - Is the MVP page-level or chapter-level? If page-level, V2's `chapters` table, chapter TTS API, and chapter player must be replaced.
   - Is glm-ocr the product OCR, or only the M0 OCR? If product, retire Document AI from V2 and M0R's current instructions.
   - Is raw OCR JSON durable user data or a disposable derived cache? Choose one retention guarantee.
   - Is the settings UI/API retained, and with which keys? If the model is fixed in `.env`, remove the engine selector and `/api/settings` from the product design.
   - Is deployment mkcert or Caddy internal CA? Pick one and document the iPhone trust steps.
   - Is app auth required for the prepare/image/audio routes in M0, or explicitly deferred?

4. **Update the specific contradictions in place.**
   - LOC 5.5 and 9: replace "model change requires `--force`" with fingerprint-based automatic invalidation (CINV), and state that `ocrModel` is an `ocrFp` input.
   - PID P3/P4 and section 8: acknowledge the optional `fingerprint` fields and the one-time regeneration; do not claim "no migration needed."
   - CINV: add `audioChannels` and `ttsTextSplitMethod` to `audioFp`; state the raw-OCR retention policy; link to LOC and PID; resolve `chapter_N` vs page naming.
   - V2: update or mark sections 7.2, 7.3, 7.4, 7.8, 7.9, 9, 10, 11.2, and 12.2. Remove the GCP setup and Document AI cost/budget promises from the current path.
   - V2: reconcile the `book_pages.ocr_confidence`, `layout`, `chapters` table, and settings drawer with the new OCR/result/page model.
   - M0R: add a historical note that the Document AI provisioning steps are obsolete after the local-OCR redesign, and reconcile the M0 status with LOC's "implementation complete."

5. **Add cross-references in both directions.**
   - V2 -> LOC/PID/CINV (supersession banner).
   - LOC -> PID/CINV for the page-image and cache layers.
   - PID -> LOC for `glm-ocr` cache semantics and `buildSentences`; CINV for fingerprints.
   - CINV -> LOC/PID for artifact paths and type names.
   - M0R -> the current overview rather than the old V2 section 12.2.

6. **Normalize naming and conventions.**
   - Pick `startMs`/`endMs` or `start_ms`/`end_ms` per layer, and document the mapping.
   - Rename `chapter_<pageNo>` if the content unit is a page; or keep it and define `chapter` as "playback unit" in the glossary.
   - Define `part` as physical half or reading-order index, once, in the overview.
   - Use one name for the book writing direction (`writingDirection`) and distinguish it from OCR block direction and page layout.

7. **Add a migration/verification checklist.** Include the old `pages.json` (missing `writingDirection`), old spread-order OCR caches, old renderer images, old `text.json`/timings/audio, `tts_cache` orphans, and settings/env removals. State the expected one-time cost and the acceptance check (for example, page 9 image switching remains right-to-left after regeneration).

---

## Appendix: evidence notes

- All line citations are from the current files, not from an earlier revision.
- V1 is included for history and for concepts that V2 carries forward. Where V1 and V2 differ, V2 governs because V1 declares itself superseded (`V1:3`, `V2:5`).
- M0R is treated as a results/context document. Its statements about the original M0's incompleteness (`M0R:11`) are not treated as requirements, but its observed environment differences (mkcert, port 8001/3001, Document AI not provisioned) are evidence for the deployment and scope findings.
- No source code was used to override a document. Where the documents are silent or contradictory, the finding says "needs a decision" rather than inferring an implementation.
