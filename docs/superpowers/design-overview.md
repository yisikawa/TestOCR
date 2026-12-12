# M0 現行設計 全体像（design overview）

- 日付: 2026-12-11
- 状態: **現行システムの唯一の正（single source of truth）**
- 対象: `backend/`（TypeScript バックエンド）と `frontend/`（プレイヤー）の実装、およびその設計判断

## 0. この文書の使い方

- **現行の挙動・設定・データ形式・API・用語はこの文書を正とする。** 本書以外に残す設計書はキャッシュ自動無効化の設計書のみで、過去の設計書は Git 履歴に残る。
- 設計変更を行うときは、**先にこの文書の該当節を更新**する。実行計画は設計の正ではなく、完了後は Git 履歴に残す。
- 未決事項（§10）は「未決」と明記し、現行実装がどちらに寄っているかを併記する。決定したらこの文書を更新する。

## 1. 目的とスコープ

Google Drive の PDF をローカルに取得し、ローカル OCR でテキスト化し、GPT-SoVITS でページ単位の音声を生成して、スマホのプレイヤーで聴く。ページ半分の画像を再生中に表示する。

現行スコープは `backend/`（Fastify・パイプライン）と `frontend/`（React + Vite プレイヤー）の構成。2026-12-12 の決定で M1（認証・DB・ジョブキュー・React UI 等を備えた本番アプリへの作り直し）は不要とし、バックエンド仕様は決定済みとして扱う。フロントエンドのメニュー・Drive のフォルダ閲覧・検索・本選択は 2026-12-12 に実装済み。残るのはスマホ実機確認と、Wake Lock・音声エラー時の再試行のフォローアップ（§11）。

## 2. 全体像

```text
Google Drive
  └─ fetch (rclone) → data/m0/<slug>/source.pdf, drive.json
       └─ analyze → pages.json（ページ・見開き・書字方向・TOC）
            └─ ocr (glm-ocr / Ollama) → ocr/p####_{part}.json.gz
                 └─ text → text.json（ページごとの文）
                      └─ tts (GPT-SoVITS) → audio/chapter_<pageNo>.mp3, timings/chapter_<pageNo>.json
                           └─ serve (Fastify HTTPS 0.0.0.0:3001) → iPhone プレイヤー
```

Fastify が mkcert 証明書（`M0_TLS_CERT` / `M0_TLS_KEY`）で直接 HTTPS 配信する（Caddy は廃止）。公開 URL は `https://192.168.111.11:3001/`。

### CLI コマンド

| コマンド | 役割 |
|---|---|
| `fetch --slug <slug> <drivePath>` | Drive から PDF を取得し `source.pdf` / `drive.json` を保存 |
| `analyze --slug <slug> [--lang ja]` | PDF を解析し `pages.json` を出力（方向・見開き・TOC） |
| `ocr --slug <slug> [--pages 1-10] [--force]` | ページ画像を glm-ocr に渡し OCR キャッシュを生成。引数なしは全ページ |
| `text --slug <slug> --page N [--lang ja]` | 対象ページを OCR（必要時）→ 文分割 → `text.json` 更新 |
| `tts --slug <slug> --page N` | 対象ページの文を音声合成し mp3 / timings を生成 |
| `serve --slug <slug> --port 8001 [--lang ja]` | プレイヤーと API を起動。`prepare` はページ単位で遅延生成 |
| `doctor` | rclone / ffmpeg / Ollama / モデル / GPT-SoVITS の前提確認 |

## 3. 設定（現行 `M0Config`）

`backend/src/config.ts` の全フィールド。すべて環境変数で上書き可能。

| フィールド | 環境変数 | 既定値 |
|---|---|---|
| `dataDir` | `M0_DATA_DIR` | `data/m0` |
| `gdriveRemote` | `M0_GDRIVE_REMOTE` | `gdrive:` |
| `gdriveRoot` | `M0_GDRIVE_ROOT` | `Books` |
| `ocrDpi` | `M0_OCR_DPI` | `300` |
| `ocrJpegQuality` | `M0_OCR_JPEG_QUALITY` | `90` |
| `spreadThreshold` | `M0_SPREAD_THRESHOLD` | `1.15` |
| `writingDirection` | `M0_WRITING_DIRECTION` | `auto`（`auto` / `vertical` / `horizontal`） |
| `ollamaEndpoint` | `M0_OLLAMA_ENDPOINT` | `http://127.0.0.1:11434` |
| `ocrModel` | `M0_OCR_MODEL` | `glm-ocr` |
| `ocrNumCtx` | `M0_OCR_NUM_CTX` | `16384` |
| `ocrTimeoutMs` | `M0_OCR_TIMEOUT_MS` | `300000` |
| `gptSovitsEndpoint` | `M0_GPT_SOVITS_ENDPOINT` | `http://127.0.0.1:9880` |
| `gptSovitsModelVersion` | `M0_GPT_SOVITS_MODEL_VERSION` | `v2` |
| `gptSovitsReferenceWav` | `M0_GPT_SOVITS_REFERENCE_WAV` | `./data/m0/voices/ref_ja.wav` |
| `gptSovitsReferenceText` | `M0_GPT_SOVITS_REFERENCE_TEXT` | `""` |
| `gptSovitsPromptLang` | `M0_GPT_SOVITS_PROMPT_LANG` | `ja` |
| `gptSovitsSpeed` | `M0_GPT_SOVITS_SPEED` | `1.0` |
| `gptSovitsTimeoutMs` | `M0_GPT_SOVITS_TIMEOUT_MS` | `120000` |
| `sentencePauseMs` | `M0_SENTENCE_PAUSE_MS` | `120` |
| `paragraphPauseMs` | `M0_PARAGRAPH_PAUSE_MS` | `400` |
| `audioBitrate` | `M0_AUDIO_BITRATE` | `96k` |
| `audioSampleRate` | `M0_AUDIO_SAMPLE_RATE` | `24000` |
| `audioChannels` | `M0_AUDIO_CHANNELS` | `1`（1 または 2） |
| `ttsTextSplitMethod` | `M0_TTS_TEXT_SPLIT_METHOD` | `cut5` |

**削除済み（現行に存在しない）**: `M0_DOCAI_*`、`GOOGLE_APPLICATION_CREDENTIALS`、`textLayerMinChars`（旧 `M0_TEXT_LAYER_MIN_CHARS`）、LLM 整形用 `ollamaModel` / `ollamaTimeoutMs`。
**追加設定（2026-12-11）**: `M0_TLS_CERT` / `M0_TLS_KEY`（mkcert 証明書。両方設定時は HTTPS、未設定時は従来どおり HTTP 127.0.0.1:8001）、`M0_SERVE_HOST`（HTTPS 時のバインド先。既定 `0.0.0.0`）。
**旧 v2（Git 履歴）の製品設定（未実装）**: `ocr_engine`、`spread_split`、`force_ocr`、`remove_ruby`、`remove_furigana_parens`、`remove_headers_footers`、`skip_toc_tts`、`chapter_fallback_chars_*`、`user_dictionary`、`tts_retry_attempts`（3 固定）、キャッシュ容量・ディスク・ジョブ履歴系。`audio_channels` / `tts_text_split_method` は 2026-12-12 に現行設定（`M0_AUDIO_CHANNELS` / `M0_TTS_TEXT_SPLIT_METHOD`）として実装済み。

## 4. データ形式（現行）

### 4.1 `pages.json`

```json
{
  "path": "data/m0/ai-agent-book/source.pdf",
  "title": "その仕事AIエージェントがやっておきました",
  "pageCount": 91,
  "writingDirection": "vertical",
  "toc": [],
  "pages": [
    { "pageNo": 9, "width": 1718, "height": 2472, "isSpread": true }
  ]
}
```

- `writingDirection` は `analyze` 時に解決済みの実効値（`auto` は保存されない）
- `path` は環境依存（Windows ではバックスラッシュ）。キャッシュ同一性には未使用
- 実装済み（2026-12-12）: `sourceSha256?` / `analyzeVersion?` / `analysisFingerprint?`（§7.2）

### 4.2 OCR キャッシュ `ocr/p####_{part}.json.gz`

gzip 圧縮した JSON。

```json
{ "text": "…", "engine": "glm-ocr", "imageWidth": 1718, "imageHeight": 2472 }
```

- `part` は読み順の半分インデックス（非見開きは 0 のみ）
- 旧 Document AI キャッシュ（`engine: "documentai"`、`blocks` 等）が実データに残存していたが、CINV 実装後の初回アクセスで自動的に再生成される（page 1）
- 実装済み（2026-12-12）: `fingerprint?`（=`ocrFp`、§7.2）

### 4.3 `text.json`

```json
{
  "title": "…",
  "totalPages": 91,
  "pages": [
    { "pageNo": 9, "text": "…", "sentences": [ { "text": "…", "ttsText": "…", "startMs": 0, "endMs": 5620, "language": "ja" } ] }
  ]
}
```

- 文の区切りは `buildSentences`（縦書き日本語 / 横書き英語の2系統）。言語判定は段落単位
- 実装済み（2026-12-12）: ページ単位 `fingerprint?`（=`textFp`、§7.2）

### 4.4 `timings/chapter_<pageNo>.json`

```json
{ "chapterIdx": 9, "durationMs": 173520, "sentences": [ { "text": "…", "startMs": 0, "endMs": 5620 } ] }
```

- `chapter_` は**ページ番号**の音声単位。コンテンツ上の「章」ではない（§8 用語）
- 実装済み（2026-12-12）: `fingerprint?`（=`audioFp`、§7.2）

### 4.5 その他のパス

| パス | 内容 |
|---|---|
| `audio/chapter_<pageNo>.mp3` | ページ音声（Range 配信） |
| `audio/_silence_<pause>_<rate>_<ch>.wav` | 文間・段落間の無音 WAV（音声形式ごとに別ファイル。GC は削除しない） |
| `tts_cache/<key>.mp3`, `<key>.asm.wav` | 文単位 TTS キャッシュ。`key = SHA-256("gpt_sovits|" + VoiceProfile.hash + "|" + audioSampleRate + "|" + audioChannels + "|" + ttsTextSplitMethod + "|" + TTS_VERSION + "|" + ttsText)` |
| `tmp/p####.jpg` | 非見開きページ画像 |
| `tmp/p####_right.jpg` / `_left.jpg` | 見開き半分画像（読み順は `writingDirection` で解決） |
| `tmp/model-compare/` | 過去のモデル比較用。ページ成果物ではない |
| `settings.json` | 削除済み設定機能の残骸（`{"ollamaModel":"…"}`）。現行コードは読まない |

## 5. HTTP API（現行）

Fastify が mkcert 証明書で `0.0.0.0:3001` を直接 HTTPS 配信する（Caddy は廃止）。TLS 環境変数が未設定の場合は HTTP `127.0.0.1:8001` で起動する。公開 URL は `https://192.168.111.11:3001/`。

| メソッド/パス | 役割 |
|---|---|
| `GET /health` | `{"status":"ok"}` |
| `GET /api/book` | `{slug, title, totalPages, path?}`。`path` は `drive.json` の Drive パス（ない場合は省略） |
| `GET /api/drive/folders?path=` | 指定フォルダ直下のサブフォルダを `{path, parent, folders:[{name,path}]}` で返す。`path` 未指定・空文字は Drive ルート（`path:""`、`parent:null`、ルート直下の `folders`）。パスは `/` 区切りに正規化し、`..` セグメントは 400。フォルダツリーは初回に Drive 全体を走査して `data/m0/drive-folders.json` に保存し（有効期限7日）、`refresh=1` で再走査する。rclone 失敗は 500 |
| `GET /api/drive/search?q=&folder=` | 指定フォルダ以下の PDF を rclone で列挙し、パス（ファイル名を含む）の部分一致で絞る。`folder` 省略時は `M0_GDRIVE_ROOT` 配下、空文字は Drive 全体、`..` セグメントは 400。`{files:[{path,name,size,modifiedAt,slug}]}`、最大50件。0件は `{"files":[]}`、rclone 失敗は 500 |
| `POST /api/books/select` | `{path}` を受け、指定パスの親フォルダのみを rclone で列挙して完全一致を検証し、取得・検証・`drive.json` 保存・解析まで同期実行して現在の本を切り替え、`{slug,path,title,totalPages}` を返す。`M0_GDRIVE_ROOT` 外のパスも選択できる。パス欠落 400、未発見 404、失敗 500 |
| `POST /api/pages/:page/prepare` | ページの画像・音声・文を遅延生成して返す |
| `GET /api/pages/:page/image/:part` | ページ半分 JPEG（`part` 0/1、404 あり、`Cache-Control: private, max-age=3600`） |
| `GET /audio/:page.mp3` | ページ音声（Range 対応、`Cache-Control: private, max-age=31536000, immutable`） |
| `GET /api/openapi.json` | OpenAPI ドキュメント |
| `GET /` | プレイヤー HTML（`frontend/` を静的配信） |

`/api/book` の `slug` は `serve --slug` または `POST /api/books/select` の slug。検索結果の `slug` は `slugForFile`（ファイル名の基底 + パスの SHA-1 先頭8桁）で計算する。Library は `path` 一致（なければ slug 一致）で現在の本を「再生中」として無効化する。

`prepare` 応答:

```json
{
  "pageNo": 9,
  "audioUrl": "/audio/9.mp3?v=9e30997e",
  "durationMs": 173520,
  "sentences": [ { "text": "…", "startMs": 0, "endMs": 5620, "part": 0 } ],
  "images": [ { "part": 0, "url": "/api/pages/9/image/0?v=c2ae7ab2" } ]
}
```

- `sentences[].part` は任意。OCR キャッシュが揃い、文数合計が timings と一致する場合のみ付与
- `images` は常に配列。描画失敗時は `[]`
- **認証はない**（§10 の未決事項）

## 6. プレイヤー（React + Vite）

- 実装: React 19 + Vite + TypeScript + Tailwind CSS。`frontend/src/App.tsx`（シェル。本・画面・メニュー・設定）、`components/PlayerScreen.tsx`（表示）、`components/MenuDrawer.tsx`、`components/LibraryScreen.tsx`、`hooks/usePlayer.ts`（prepare・音声・半ページ移動・保存）、`hooks/useSettings.ts`、`lib/api.ts`・`lib/storage.ts`・`lib/format.ts`、`player.ts`（半ページ・文表示の純ロジック）。`npm run build` で `frontend/dist` を生成し、Fastify が静的配信する（`server.ts` の `frontendRoot`、既定 `frontend/dist`）。開発時は `npm run dev` の Vite から `/api`・`/audio`・`/health` を 3001 にプロキシ
- メニュー・Drive 検索・本選択は実装済み（2026-12-12）。設計: `specs/2026-12-12-frontend-menu-and-library-design.md`
- 画面: ルーターは使わず `view: "player" | "library"` で切り替える。Player と Library は両方マウントしたまま `hidden` で表示を切り替え、音声要素と検索状態を維持する
- メニュー: ハンバーガーボタン（☰）でボトムシートを開く。項目は「本を選ぶ」、表示設定（文字サイズ 小/中/大、画像の高さ 50/60/70vh、テキスト表示 ON/OFF）、自動次ページ送り ON/OFF、「この本の情報」（タイトル・ページ・slug）、閉じる。背景タップと Esc で閉じ、フォーカストラップ・`role="dialog"`・`aria-modal="true"` を持つ
- 本選択: メニューの「本を選ぶ」で Library を開く。検索フォルダ（初期は Drive ルート）をたどって対象を決め、検索語を入力すると 300ms デバウンスで `GET /api/drive/search?q=&folder=` を呼び、現在のフォルダ以下の結果（ファイル名・サイズ・更新日）を表示する。現在の本は「再生中」表示で選択不可。別の本を選ぶと確認ダイアログが出て、`POST /api/books/select` の実行中は「準備中…」、成功で Player に戻りその本の保存位置から再生する。検索結果は最大50件で、50件時は絞り込みを促す
- フォルダ閲覧: Library は `GET /api/drive/folders?path=` で現在のフォルダ直下のサブフォルダを取得し、タップで下へ、「上へ」で親へ移動する。現在のパスは「検索フォルダ: Drive / Doc / 2024books」のように表示する。フォルダ移動時は検索語・結果・エラーをクリアする。取得中は「フォルダを読み込み中…」、失敗時はエラーと「再試行」、0件は「サブフォルダはありません」を表示し、取得に失敗しても現在のフォルダで検索できる。フォルダツリーはサーバーに保存され（有効期限7日）、「更新」で再取得する
- レイアウト: ヘッダーは左に ☰ メニュー、中央にタイトル（小さめ、折り返し可）、右に `Page N / totalPages`（半ページは `（1/2）` を併記）→ ページ画像（既定 `max-height: 70vh`、設定で 50/60/70）→ 現在文（設定で文字サイズ・表示 ON/OFF）→ 操作列
- 操作: チャプタースキップアイコン（前へ・次へ）/ 再生・一時停止アイコン / 速度（0.75・1.0・1.25・1.5）/ ページ番号（3桁入力）
- 前へ / 次へ は半ページ（`sentences[].part`）単位: 同一ページ内で次の半ページへシークし、端では前後ページへ移動（前ページへ戻るときは最後の半ページから再生）。`part` が付かないページではページ単位。進捗表示に `（1/2）` を併記
- ±15秒の画面ボタンはない。MediaSession の `seekbackward` / `seekforward`（15秒）は残存
- 画像: `prepare` 応答の `images` を全件先読みし、現在文の `part` が変わったときだけ差し替え。読み込み失敗時は画像を隠して音声・テキストを継続
- 再生位置: 本ごとに `localStorage` キー `m0:progress:<slug>` へ `{page, position}` を保存。10秒ごと・一時停止時・`pagehide` 時。旧キー `m0` は slug 判明時に `m0:progress:<slug>` へ自動移行して削除。表示・再生設定は `m0:settings`、速度は `m0:speed` に保存
- ページ終了で次ページへ自動送り（設定で ON/OFF、既定 ON）。準備失敗時はエラーと「再試行」を表示
- Wake Lock（画面スリープ防止）と、音声エラー時のメッセージ表示・再試行（音声要素の `error` 監視）は未実装。フォローアップとする
- PWA: `frontend/public/manifest.json`（`display: standalone`）と `apple-mobile-web-app-*` meta。サービスワーカー・オフライン再生は未実装
- 注: 旧 v2（Git 履歴）のプレイヤー要件（0.5〜3.0倍、±15秒ボタン等）とは異なる

## 7. キャッシュと無効化

### 7.1 旧挙動（自動無効化の実装前）

2026-12-11 時点の旧挙動。現行は §7.2。

| 成果物 | 再利用条件 | 無効化手段 |
|---|---|---|
| OCR | ファイル存在 ＋ `engine === "glm-ocr"` | `--force` のみ（モデル・プロンプト変更は自動検知しない） |
| ページ画像 | ファイル存在（半分が欠けると両方再描画） | 手動削除 |
| `text.json` | ページ存在（`prepare` は早期returnで OCR を検証しない） | 手動削除・`text` コマンド |
| 音声/timings | ファイル存在 | 手動削除 |
| `tts_cache` | 文単位キー | なし（孤児が残る） |
| ブラウザ | 画像 1時間、音声 immutable | URL 固定のため再生成が反映されないことがある |

**実装前の実害**: `prepare` は text/audio/timings が揃うと OCR を検証せず返すため、page 1 の旧 Document AI テキスト・音声がそのまま配信されていた（CINV 実装により解消済み）。

### 7.2 キャッシュ自動無効化（実装済み、2026-12-12）

設計: [`specs/2026-12-11-cache-invalidation-design.md`](specs/2026-12-11-cache-invalidation-design.md)。2026-12-11 の監査指摘8項目は設計へ反映済み。

- 解析入力（PDF・方向設定・見開き閾値・言語）の `analyzeFp` を `pages.json` に保存し、不一致で再解析
- `prepare` の早期returnを廃止し、画像→OCR→テキスト→音声の順で毎回検証
- テキスト検証・再構築・音声削除は `ensureTextPage` に集約
- `synthesizeChapter` が `audioFp` を受け取り timings に書き込む
- `PageTimings` を `tts.ts` に移して export
- `audioChannels` / `ttsTextSplitMethod` を設定化し、`audioFp` と `sentenceCacheKey` に含める
- GC はページ成果物のパターンに限定（`model-compare/`・`chapter_0`・`_silence_*`・concat を保護）
- Ollama のモデルダイジェストを `ocrFp` に含める（取得できない場合は OCR GC をスキップ）
- `textFp` は OCR の入力ではなく **OCR テキストの内容**をハッシュする（同一入力の再OCRでも出力変化を検知）
- `loadTextState` は `text.json` の `title` / `totalPages` ではなく `pages.json` の値を使い、PDF 差し替え後のページ数変更を反映する
- `serve` は起動時に GC を実行し、無効なキャッシュを自動で削除・再生成する

## 8. 用語集

| 用語 | 定義 |
|---|---|
| `part` | 見開きの半分インデックス。**0 が読み順の先頭**（縦書き=右、横書き=左）。非見開きは 0 のみ |
| 書き方向（writing direction） | 本の組方向。`PdfInfo.writingDirection` は `vertical` / `horizontal` の解決済み実効値。OCR のブロック方向やページlayoutとは別概念 |
| chapter（コンテンツ） | 本の章。現行 M0 には章モデル・章APIは存在しない（旧 v2・Git 履歴のみ） |
| `chapter_<pageNo>` | **ページ**番号に対応する音声・timings のファイル名。コンテンツ上の章ではない |
| `engine` | OCR キャッシュ互換性の識別子。現行は `"glm-ocr"` 固定。TTS は `gpt_sovits` |
| `state` / `TextState` | `text.json` を読み込んだメモリ上の状態。`pages: TextPage[]` |
| `fingerprint` | キャッシュ検証キー。入力の SHA-256。`pages.json`・OCR・`text.json`・timings に記録される |
| `part 0/1` の画像 | `tmp/p####_right.jpg` / `_left.jpg`（見開き）、`tmp/p####.jpg`（非見開き）に対応 |

## 9. 設計文書マップ

| 文書 | 役割 | 状態 |
|---|---|---|
| **本文書（design-overview）** | 現行システムの唯一の正 | 現行 |
| `specs/2026-12-11-cache-invalidation-design.md` | キャッシュ自動無効化の設計 | **実装済み（2026-12-12）**。§7.2 と実装が対応 |
| `specs/2026-12-12-frontend-menu-and-library-design.md` | メニュー・Drive 検索・本選択の設計 | **実装済み（2026-12-12）**。フォローアップ: Wake Lock、音声エラー時の再試行 |
| `specs/2026-12-12-library-folder-hierarchy-design.md` | Library のフォルダ階層ナビゲーションとプレイヤーヘッダー配置の設計 | **実装済み（2026-12-12）**。§5・§6 と実装が対応 |
| `audits/2026-12-11-*.md` | 2026-12-11 の整合性監査 | 監査記録 |

2026-12-11 の整理で、旧設計書（v1・v2・M0R・ローカルOCR・ページ画像表示）と完了済み計画は削除した。内容は Git 履歴と本文書に集約している。

**優先規則**: 現行挙動は本文書 → 実装コードの順で確認する。矛盾があれば本文書を更新する。

## 10. 未決事項

| ID | 論点 | 現行の実装 | 選択肢 | 推奨 |
|---|---|---|---|---|
| D1 | 製品のコンテンツ単位 | ページ単位（`prepare`/`chapter_<pageNo>`） | ページ単位 / 章単位（旧 v2・Git 履歴） | ページ単位を正式採用し、章は将来の上位概念として再設計 |
| D2 | glm-ocr の位置づけ | ローカル OCR の主力 | 製品採用 / M0 限定 | 製品採用（ローカル・実績あり） |
| D3 | OCR 生データの保持 | 派生キャッシュとして扱う | 保持保証 / 破棄可能 | 破棄可能（fingerprint 不一致で削除） |
| D4 | LAN 公開の認証 | 認証なし（Fastify HTTPS で LAN 公開） | 現行維持 / 認証を追加 | 現行どおり「LAN 信頼」と明記。認証は必要になった時点で別途設計 |
| D5 | TLS / 公開経路 | mkcert + Fastify 直接 HTTPS（LAN 3001） | **決定・実装済み（2026-12-11）: Caddy を廃止** | — |
| D6 | 旧 Document AI キャッシュの扱い | CINV により初回アクセス時に自動無効化 | 自動無効化 / 手動削除 | 自動無効化（実装済み 2026-12-12） |

## 11. 既知の残課題

- `settings.json` の残骸（現行コードは読まない）
- 旧命名の `_silence_<pause>.wav` は新命名（`_silence_<pause>_<rate>_<ch>.wav`）に移行したため未使用のまま残る（微小なディスクリーク）
- 2026-12-12: M1（認証・DB・ジョブキュー・React UI 等を備えた本番アプリへの作り直し）は不要と決定。リポジトリは `backend/` / `frontend/` に整理済みで、バックエンド仕様は決定済み。フロントエンドの残作業だった次項目は実装済み（設計: `specs/2026-12-12-frontend-menu-and-library-design.md`）:
  - ハンバーガーメニューの項目
  - Google Drive の検索・結果表示
  - 対象本の選択（本ごとの再生位置を含む）
- 2026-12-12: Library のフォルダ階層ナビゲーション（Drive ルートからのフォルダ移動・検索フォルダの指定）と、プレイヤーヘッダーの配置変更（メニュー左上・ページ表示右）を実装した（設計: `specs/2026-12-12-library-folder-hierarchy-design.md`）
- **未実装のフォローアップ**: Screen Wake Lock（画面スリープ防止）、音声エラー時のメッセージ表示・再試行（文領域のメッセージと再生ボタンによる再試行。音声要素の `error` 監視）
- **スマホ実機確認（iPhone Safari / ホーム画面、フォルダ移動・本の選択を含む）はユーザー確認待ち**。自動テストとビルドは 2026-12-12 に成功している

## 12. 変更時のチェックリスト

設計・実装を変更するときは、計画作成前に次を確認する。

1. **本文書の該当節を更新したか**（設定・データ形式・API・プレイヤー・キャッシュ・用語・未決事項）
2. **置き換える設計書に状態ヘッダーを付けたか**（superseded / partially superseded + 本文書へのリンク）
3. **設定キーの追加・削除を §3 に反映したか**（現行/削除/製品未実装の区別）
4. **データ形式の変更を §4 に反映したか**（後方互換・移行手順を含む）
5. **API の変更を §5 に反映したか**（エラー形・ヘッダー・認証の有無を含む）
6. **用語の追加・変更を §8 に反映したか**
7. **未決事項に関わる変更なら §10 を更新したか**
8. **既存キャッシュ・既存データの移行を §11 と設計書に書いたか**
9. **フロントエンドを変更したときは `cd frontend && npm run build` を実行し、`frontend/dist` の配信を確認したか**
