# M0 現行設計 全体像（design overview）

- 日付: 2026-12-11
- 状態: **現行システムの唯一の正（single source of truth）**
- 対象: `spikes/m0`（TypeScript スパイク）の実装と、その設計判断

## 0. この文書の使い方

- **現行の挙動・設定・データ形式・API・用語はこの文書を正とする。** 本書以外に残す設計書はキャッシュ自動無効化の計画のみで、過去の設計書は Git 履歴に残る。
- 設計変更を行うときは、**先にこの文書の該当節を更新**する。実行計画は設計の正ではなく、完了後は Git 履歴に残す。
- 未決事項（§10）は「未決」と明記し、現行実装がどちらに寄っているかを併記する。決定したらこの文書を更新する。

## 1. 目的とスコープ

Google Drive の PDF をローカルに取得し、ローカル OCR でテキスト化し、GPT-SoVITS でページ単位の音声を生成して、スマホのプレイヤーで聴く。ページ半分の画像を再生中に表示する。

現行スコープは `spikes/m0` のスパイク。製品全体（認証・DB・ジョブ・章単位UI等）の構想は旧 v2（Git 履歴）にあり、**現行実装には存在しない**（§11）。

## 2. 全体像

```text
Google Drive
  └─ fetch (rclone) → data/m0/<slug>/source.pdf, drive.json
       └─ analyze → pages.json（ページ・見開き・書字方向・TOC）
            └─ ocr (glm-ocr / Ollama) → ocr/p####_{part}.json.gz
                 └─ text → text.json（ページごとの文）
                      └─ tts (GPT-SoVITS) → audio/chapter_<pageNo>.mp3, timings/chapter_<pageNo>.json
                           └─ serve (Fastify 127.0.0.1:8001)
                                └─ Caddy HTTPS :3001 → iPhone プレイヤー
```

> **計画中（未実装）:** Caddy を廃止し、Fastify が mkcert 証明書（`M0_TLS_CERT` / `M0_TLS_KEY`）で `0.0.0.0:3001` を直接 HTTPS 配信する。公開 URL は `https://192.168.111.11:3001/` のまま変えない。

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

`spikes/m0/src/config.ts` の全フィールド。すべて環境変数で上書き可能。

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

**削除済み（現行に存在しない）**: `M0_DOCAI_*`、`GOOGLE_APPLICATION_CREDENTIALS`、`textLayerMinChars`（旧 `M0_TEXT_LAYER_MIN_CHARS`）、LLM 整形用 `ollamaModel` / `ollamaTimeoutMs`。
**計画中（未実装）の追加設定**: `M0_TLS_CERT` / `M0_TLS_KEY`（mkcert 証明書。両方設定時は HTTPS、未設定時は従来どおり HTTP 127.0.0.1:8001）、`M0_SERVE_HOST`（HTTPS 時のバインド先。既定 `0.0.0.0`）。
**旧 v2（Git 履歴）の製品設定（未実装）**: `ocr_engine`、`spread_split`、`force_ocr`、`remove_ruby`、`remove_furigana_parens`、`remove_headers_footers`、`skip_toc_tts`、`chapter_fallback_chars_*`、`user_dictionary`、`audio_channels`、`tts_text_split_method`（`cut5` 固定）、`tts_retry_attempts`（3 固定）、キャッシュ容量・ディスク・ジョブ履歴系。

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
- 計画中: `sourceSha256?` / `analyzeVersion?`（§7.2）

### 4.2 OCR キャッシュ `ocr/p####_{part}.json.gz`

gzip 圧縮した JSON。

```json
{ "text": "…", "engine": "glm-ocr", "imageWidth": 1718, "imageHeight": 2472 }
```

- `part` は読み順の半分インデックス（非見開きは 0 のみ）
- 旧 Document AI キャッシュ（`engine: "documentai"`、`blocks` 等）が実データに残存（page 1）
- 計画中: `fingerprint?`（§7.2）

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
- 計画中: ページ単位 `fingerprint?`（§7.2）

### 4.4 `timings/chapter_<pageNo>.json`

```json
{ "chapterIdx": 9, "durationMs": 173520, "sentences": [ { "text": "…", "startMs": 0, "endMs": 5620 } ] }
```

- `chapter_` は**ページ番号**の音声単位。コンテンツ上の「章」ではない（§8 用語）
- 計画中: `fingerprint?`（§7.2）

### 4.5 その他のパス

| パス | 内容 |
|---|---|
| `audio/chapter_<pageNo>.mp3` | ページ音声（Range 配信） |
| `tts_cache/<key>.mp3`, `<key>.asm.wav` | 文単位 TTS キャッシュ。`key = SHA-256("gpt_sovits|" + VoiceProfile.hash + "|" + ttsText)` |
| `tmp/p####.jpg` | 非見開きページ画像 |
| `tmp/p####_right.jpg` / `_left.jpg` | 見開き半分画像（読み順は `writingDirection` で解決） |
| `tmp/model-compare/` | 過去のモデル比較用。ページ成果物ではない |
| `settings.json` | 削除済み設定機能の残骸（`{"ollamaModel":"…"}`）。現行コードは読まない |

## 5. HTTP API（現行）

現行: Fastify は `127.0.0.1:8001` にバインドし、Caddy が `https://192.168.111.11:3001` で LAN に公開する。
計画（未実装）: Caddy を廃止し、Fastify が mkcert 証明書で直接 `0.0.0.0:3001` を HTTPS 配信する（公開 URL は不変）。

| メソッド/パス | 役割 |
|---|---|
| `GET /health` | `{"status":"ok"}` |
| `GET /api/book` | `{title, totalPages}` |
| `POST /api/pages/:page/prepare` | ページの画像・音声・文を遅延生成して返す |
| `GET /api/pages/:page/image/:part` | ページ半分 JPEG（`part` 0/1、404 あり、`Cache-Control: private, max-age=3600`） |
| `GET /audio/:page.mp3` | ページ音声（Range 対応、`Cache-Control: private, max-age=31536000, immutable`） |
| `GET /api/openapi.json` | OpenAPI ドキュメント |
| `GET /` | プレイヤー HTML（`src/player/` を静的配信） |

`prepare` 応答:

```json
{
  "pageNo": 9,
  "audioUrl": "/audio/9.mp3",
  "durationMs": 173520,
  "sentences": [ { "text": "…", "startMs": 0, "endMs": 5620, "part": 0 } ],
  "images": [ { "part": 0, "url": "/api/pages/9/image/0" } ]
}
```

- `sentences[].part` は任意。OCR キャッシュが揃い、文数合計が timings と一致する場合のみ付与
- `images` は常に配列。描画失敗時は `[]`
- **認証はない**（§10 の未決事項）

## 6. プレイヤー（現行ワーキングツリー）

- レイアウト: タイトル → 進捗 → ページ画像（`max-height: 70vh`、大きく表示）→ 現在文（小さく最大3行）→ 操作列
- 操作: 前へ / 再生 / 次へ / 速度（0.75・1.0・1.25・1.5）/ ページ番号（3桁入力）
- ±15秒の画面ボタンはない。MediaSession の `seekbackward` / `seekforward`（15秒）は残存
- 画像: `prepare` 応答の `images` を全件先読みし、現在文の `part` が変わったときだけ差し替え。読み込み失敗時は画像を隠して音声・テキストを継続
- 再生位置: `localStorage` キー `m0` に `{page, position}` を保存。10秒ごと・一時停止時・`pagehide` 時
- ページ終了で次ページへ自動送り
- PWA: `manifest.json`（`display: standalone`）と `apple-mobile-web-app-*` meta。サービスワーカー・オフライン再生は未実装
- 注: 上記のうち 70vh・速度4種・±15秒削除・3桁入力・PWA は**未コミットのワーキングツリー変更**。旧 v2（Git 履歴）のプレイヤー要件（0.5〜3.0倍、±15秒ボタン等）とは異なる

## 7. キャッシュと無効化

### 7.1 現行（自動無効化なし）

| 成果物 | 再利用条件 | 無効化手段 |
|---|---|---|
| OCR | ファイル存在 ＋ `engine === "glm-ocr"` | `--force` のみ（モデル・プロンプト変更は自動検知しない） |
| ページ画像 | ファイル存在（半分が欠けると両方再描画） | 手動削除 |
| `text.json` | ページ存在（`prepare` は早期returnで OCR を検証しない） | 手動削除・`text` コマンド |
| 音声/timings | ファイル存在 | 手動削除 |
| `tts_cache` | 文単位キー | なし（孤児が残る） |
| ブラウザ | 画像 1時間、音声 immutable | URL 固定のため再生成が反映されないことがある |

**既知の実害**: `prepare` は text/audio/timings が揃うと OCR を検証せず返すため、page 1 の旧 Document AI テキスト・音声がそのまま配信される。

### 7.2 計画（キャッシュ自動無効化、未実装）

設計: [`specs/2026-12-11-cache-invalidation-design.md`](specs/2026-12-11-cache-invalidation-design.md)。ただし監査で以下の前提崩れが判明しており、**実装前に設計改訂が必要**。

1. **解析設定のフィンガープリント不足**: `M0_WRITING_DIRECTION` / `M0_SPREAD_THRESHOLD` / `--lang` を変えても `pages.json` を再解析しない。解析入力のフィンガープリントを `pages.json` に保存し、不一致で再解析する
2. **`prepare` の順序**: 現行の早期return（text/audio が揃えば即返す）を廃止し、画像 → OCR検証 → テキスト検証 → 音声検証 の順に再構成する
3. **テキスト検証の置き場所**: `textPageFor` は `text.json` を読まない。検証・再構築・音声削除は `prepare` で行う（または `textPageFor` を read-validate-write に変更）
4. **`synthesizeChapter` の署名**: timings の唯一の書き手であり、fingerprint を受け取れない。`audioFp` を受け取って書き込むよう変更する
5. **型の所在**: `PageTimings` は `cli.ts` のローカル型。`tts.ts` に移して export する
6. **`audioFp` の入力不足**: `audioChannels`、`ttsTextSplitMethod`（現行 `cut5` 固定）等、出力に影響する TTS 入力を含める
7. **GC の対象限定**: `tmp/model-compare/`、`chapter_0`、`_silence_*.wav`、`*_concat.txt`、`.asm.wav` を誤削除しないよう、ページ成果物のパターンに限定する
8. **Ollama モデル同一タグ更新**: `glm-ocr` タグの実体ダイジェストが変わっても `ocrFp` は変わらない。`/api/tags` のダイジェストを fp に含めるか、制約として明記する

その他の計画内容（fp の段階定義、サイドカー、`?v=` URL、起動時 GC、既存成果物の一度きり再生成）は設計書のとおり。

## 8. 用語集

| 用語 | 定義 |
|---|---|
| `part` | 見開きの半分インデックス。**0 が読み順の先頭**（縦書き=右、横書き=左）。非見開きは 0 のみ |
| 書き方向（writing direction） | 本の組方向。`PdfInfo.writingDirection` は `vertical` / `horizontal` の解決済み実効値。OCR のブロック方向やページlayoutとは別概念 |
| chapter（コンテンツ） | 本の章。現行 M0 には章モデル・章APIは存在しない（旧 v2・Git 履歴のみ） |
| `chapter_<pageNo>` | **ページ**番号に対応する音声・timings のファイル名。コンテンツ上の章ではない |
| `engine` | OCR キャッシュ互換性の識別子。現行は `"glm-ocr"` 固定。TTS は `gpt_sovits` |
| `state` / `TextState` | `text.json` を読み込んだメモリ上の状態。`pages: TextPage[]` |
| `fingerprint` | 計画中のキャッシュ検証キー。入力の SHA-256。実装前は存在しない |
| `part 0/1` の画像 | `tmp/p####_right.jpg` / `_left.jpg`（見開き）、`tmp/p####.jpg`（非見開き）に対応 |

## 9. 設計文書マップ

| 文書 | 役割 | 状態 |
|---|---|---|
| **本文書（design-overview）** | 現行システムの唯一の正 | 現行 |
| `specs/2026-12-11-cache-invalidation-design.md` | キャッシュ自動無効化の設計 | **計画（未実装）**。§7.2 の改訂待ち |
| `audits/2026-12-11-*.md` | 2026-12-11 の整合性監査 | 監査記録 |

2026-12-11 の整理で、旧設計書（v1・v2・M0R・ローカルOCR・ページ画像表示）と完了済み計画は削除した。内容は Git 履歴と本文書に集約している。

**優先規則**: 現行挙動は本文書 → 実装コードの順で確認する。矛盾があれば本文書を更新する。

## 10. 未決事項

| ID | 論点 | 現行の実装 | 選択肢 | 推奨 |
|---|---|---|---|---|
| D1 | 製品のコンテンツ単位 | ページ単位（`prepare`/`chapter_<pageNo>`） | ページ単位 / 章単位（旧 v2・Git 履歴） | ページ単位を正式採用し、章は将来の上位概念として再設計 |
| D2 | glm-ocr の位置づけ | ローカル OCR の主力 | 製品採用 / M0 限定 | 製品採用（ローカル・実績あり） |
| D3 | OCR 生データの保持 | 派生キャッシュとして扱う | 保持保証 / 破棄可能 | 破棄可能（fingerprint 不一致で削除） |
| D4 | LAN 公開の認証 | 認証なし（Caddy で LAN 公開） | M0 は省略と明記 / 認証を追加 | M0 は「LAN 信頼」と明記し、M1 で認証。README に警告を記載 |
| D5 | TLS / 公開経路 | mkcert の既存証明書 + Caddy（LAN 3001） | **決定（2026-12-11）: mkcert を正式採用し、Caddy を廃止して Fastify が直接 HTTPS 配信（未実装）** | 実装待ち |
| D6 | 旧 Document AI キャッシュの扱い | 実データ page 1 に残存 | 自動無効化 / 手動削除 | CINV 実装で自動無効化（暫定は手動削除可） |

## 11. 既知の残課題

- Caddy 廃止と Fastify 直接 HTTPS 化（`M0_TLS_CERT` / `M0_TLS_KEY`、公開 URL は 3001 のまま）は未実装
- page 1 の旧 Document AI テキスト・音声が配信される（CINV で解消予定）
- 修正前レンダラーの `tmp` 画像が残る可能性（CINV の `RENDER_VERSION` で解消予定）
- `settings.json` の残骸、README の manifest 記述・「全ページ一括処理なし」記述のずれ
- プレイヤーの未コミット変更（70vh・速度4種・±15秒削除・3桁入力・PWA）が設計書に未反映
- `tts_cache` の孤児ファイル（約 988 件）の GC は未実装
- 旧 v2（Git 履歴）の M1 項目（認証、DB/Drizzle、ジョブキュー、SSE、フル API、サービスワーカー、章単位UI）は未実装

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
