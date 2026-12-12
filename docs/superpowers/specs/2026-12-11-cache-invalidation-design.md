# キャッシュ自動無効化 — 設計

- 日付: 2026-12-11
- 状態: 承認済み（2026-12-11 監査指摘8項目を反映）
- 対象: `spikes/m0` の OCR・ページ画像・テキスト・音声キャッシュ

> **位置づけ（実装済み）:** 現行仕様の正は [design-overview](../design-overview.md)。本書は監査（2026-12-11）の指摘を反映し、2026-12-12 に実装済み。

## 1. 目的

派生キャッシュ（OCR、ページ画像、`text.json`、音声/timings、`tts_cache`、ブラウザキャッシュ）は、実装前は存在すれば無条件に再利用され、モデル・方向・DPI・声・設定・PDF を変えても自動では無効化されず、`--force` や手動削除に頼っていた。本設計では**入力のフィンガープリントを各成果物に記録し、不一致を検出したら自動で削除・再生成する**ことで、キャッシュ陳腐化を構造的に防ぐ（2026-12-12 実装済み）。

特に次の既知の穴を塞ぐ。

- OCR をやり直しても古い `text.json` が再利用され、`prepare` が古い文で音声合成してしまう
- モデル・方向・DPI・解析設定の変更後に古い OCR/画像が使われる
- 声プロファイル・速度・ビットレート変更後に古い音声が残る
- 修正前レンダラーの二重描画画像が残る
- ブラウザが最大1時間古い画像・音声を表示する

## 2. 決定事項

| ID | 決定 | 理由 |
|---|---|---|
| C1 | **メタデータ併記方式（案A）**: 固定ファイル名を維持し、各成果物にフィンガープリントを記録する | ルート・パス解決の変更が最小。既存データも自然に移行できる |
| C2 | 不一致時の動作は**削除して再生成**（退避・移動はしない） | 「自動で削除」という要件に一致。退避ファイルの管理を不要にする |
| C3 | **解析入力のフィンガープリント**を `pages.json` に保存し、不一致なら自動で再 `analyze` する | PDF 差し替えに加え、方向・見開き閾値・言語の変更も反映する |
| C4 | `text.json` も OCR フィンガープリントで検証し、不一致時は**そのページの音声/timings も削除**する | テキストと音声の不整合を防ぐ（今回の主目的の一つ） |
| C5 | `prepare` は**早期returnを廃止**し、毎回 画像→OCR→テキスト→音声 の順で検証する | C4 を実際に機能させる。検証はハッシュと stat のみで軽い |
| C6 | `prepare` が返す画像・音声 URL に `?v=<fp先頭8桁>` を付与する | `Cache-Control` を維持したままブラウザキャッシュを正しくする |
| C7 | OCR のモデル同一タグ更新は **Ollama のダイジェスト**を `ocrFp` に含めて検出する | `ollama pull` による実体更新を検知する |
| C8 | GC は**既知のページ成果物パターンに限定**する | `model-compare/`、`chapter_0`、silence、concat、`.asm.wav` の誤削除を防ぐ |

## 3. フィンガープリント

`fingerprint.ts` に純粋関数として実装する。値は `sha256(JSON.stringify(入力))` の hex。URL 用に先頭8桁を使う。

### 3.1 バージョン定数

コードの意味が変わる変更（解析、描画、OCRプロンプト、文分割、TTS）を行ったときに手動で上げる。

| 定数 | 初期値 | 対象 |
|---|---|---|
| `ANALYZE_VERSION` | 1 | `analyzePdf` のページ解析・見開き判定・方向判定 |
| `RENDER_VERSION` | 1 | `pdf.ts` の描画・見開き分割 |
| `OCR_PROMPT_VERSION` | 1 | `GLM_OCR_PROMPT` と OCR 呼び出し形式 |
| `TEXT_VERSION` | 1 | `buildSentences` / 言語判定 |
| `TTS_VERSION` | 1 | `synthesizeChapter` / 音声連結 |

### 3.2 入力

| 名前 | 入力フィールド |
|---|---|
| `analyzeFp` | `ANALYZE_VERSION`, `sourceSha256`, `writingDirection` 設定値（`auto`/`vertical`/`horizontal`）, `spreadThreshold`, `lang` |
| `renderFp` | `RENDER_VERSION`, `sourceSha256`, `PdfInfo.writingDirection`（解決済み実効値）, `isSpread`, `ocrDpi`, `ocrJpegQuality` |
| `ocrFp` | `renderFp`, `ocrModel`, `ocrModelDigest`, `ocrNumCtx`, `OCR_PROMPT_VERSION` |
| `textFp` | 全 part の OCR テキスト（part 順）の SHA-256, `language`, `TEXT_VERSION` |
| `audioFp` | `textFp`, `VoiceProfile.hash`（既存）, `sentencePauseMs`, `paragraphPauseMs`, `audioBitrate`, `audioSampleRate`, `audioChannels`, `ttsTextSplitMethod`, `TTS_VERSION` |

- `analyzeFp` は**設定の生値**を使う。これにより `M0_WRITING_DIRECTION` / `M0_SPREAD_THRESHOLD` / `--lang` の変更が再解析を引き起こす。
- `ocrModelDigest` は `GET /api/tags` から対象モデルの `digest` を取得して使う。Ollama 停止時は `"unavailable"` として警告し、キャッシュ済みページの再生は継続できる。Ollama 復帰後にダイジェストが取れると fp が変わり、必要時に再 OCR される。
- `audioChannels` / `ttsTextSplitMethod` は出力に影響するため設定化し（既定 `1` / `cut5`）、`audioFp` に含める。

## 4. データフロー

### 4.1 保存場所

| 成果物 | 保存場所 | フィールド |
|---|---|---|
| `pages.json` | `PdfInfo` | `sourceSha256?: string`, `analyzeVersion?: number`, `analysisFingerprint?: string` |
| ページ画像 | `tmp/p####.meta.json`（1ページ1ファイル） | `{ "fingerprint": "<renderFp>", "files": ["p####_right.jpg", "p####_left.jpg"] }` |
| OCR | `ocr/p####_{part}.json.gz` の JSON 内 | `fingerprint?: string`（=`ocrFp`） |
| `text.json` | `TextState.pages[].` | `fingerprint?: string`（=`textFp`） |
| 音声/timings | `timings/chapter_N.json` 内 | `fingerprint?: string`（=`audioFp`）。mp3 と同時生成のため音声の検証を兼ねる |
| 文単位TTSキャッシュ | `tts_cache/` | `sentenceCacheKey(profileHash, text, config)`。`audioSampleRate`・`audioChannels`・`ttsTextSplitMethod`・`TTS_VERSION` を含み、音声形式・分割方式・TTS ロジックの変更も無効化する |

`files` はサイドカーの自己記述用。検証時は fp の一致に加えて対象ファイルの存在を確認する。

### 4.2 検証と再生成（利用時）

`prepare(pageNo)` の順序（早期returnは置かない）:

1. **画像** `ensurePageImages`
   - `renderFp` を計算。サイドカーが存在し fp が一致し、対象ファイルが全て存在すれば再利用
   - 不一致・欠落・サイドカー破損 → 対象ページの画像とサイドカーを削除 → 描画 → サイドカー書き込み
   - 削除・サイドカー書き込みの失敗は警告に留め、描画結果は返す
2. **OCR** `ensurePageOcr`
   - Ollama のモデルダイジェストを取得（ベストエフォート）し、各 part の `ocrFp` を計算。キャッシュの `fingerprint` が一致すれば再利用
   - 不一致・欠落・破損 → その part の gz を削除 → OCR → `fingerprint` 付きで保存
   - `--force` は従来どおり fp を無視して全 part を再生成
3. **テキスト** `ensureTextPage`（新設。`prepare` / `cmdText` が使用）
   - 現行 OCR キャッシュから `textFp` を計算
   - `text.json` の該当ページが存在し `fingerprint === textFp` なら再利用
   - 不一致・欠落 → OCR から再構築して `fingerprint` 付きで保存し、**そのページの `audio/chapter_N.mp3` と `timings/chapter_N.json` を削除**
4. **音声** `prepare` 内
   - `audioFp` を計算。timings が存在し `fingerprint === audioFp` かつ mp3 が存在すれば再利用
   - 不一致・欠落 → mp3 と timings を削除 → `synthesizeChapter({ ..., fingerprint: audioFp })` で再生成 → timings に `fingerprint` が書き込まれる
5. **URL**
   - 画像: `/api/pages/N/image/P?v=<renderFp 先頭8桁>`
   - 音声: `/audio/N.mp3?v=<audioFp 先頭8桁>`

`cmdTts` も同じ `audioFp` を計算し、`synthesizeChapter` に渡す。`cmdText` は `ensureTextPage` を使う。いずれも冒頭で `ensurePagesInfo` を呼ぶ。

### 4.3 起動時

`serve` / `ocr` / `text` / `tts` の冒頭で `ensurePagesInfo(config, dir, lang)` を呼ぶ。

1. `pages.json` を読み、`analyzeFp` を計算する
2. `analysisFingerprint` が無い、または不一致なら `analyzePdf` を再実行して `pages.json` を上書きし、`sourceSha256` / `analyzeVersion` / `analysisFingerprint` を保存する（再解析は数秒）
3. `serve` は続けて起動時 GC を行う（**パターン限定**）
   - `tmp/`: `p\d{4}\.jpg` / `p\d{4}_(right|left)\.jpg` / `p\d{4}\.meta\.json` のみ対象。ページ数超過・part 構成不一致・`renderFp` 不一致を削除。`model-compare/` や未知ファイルは触らない
   - `ocr/`: `p\d{4}_\d\.json\.gz` のみ対象。ページ数超過・part 構成不一致・`ocrFp` 不一致を削除。ダイジェストが `"unavailable"` の場合は削除しない
   - `tts_cache/`: `<64hex>.mp3` と `<64hex>.asm.wav` のみ対象。`text.json` の全ページの文から現行プロファイルで `sentenceCacheKey` を再計算し、集合に無い組を削除。プロファイルを構築できない場合は警告してスキップ
   - `audio/` と `timings/`: `chapter_<n>.mp3` / `chapter_<n>.json` のうち `n > pageCount` のみ削除。`chapter_0`、`_silence_<pause>_<rate>_<ch>.wav`（音声形式ごとに別ファイル）、`*_concat.txt`、`*.asm.wav` は触らない

起動時 GC 中の失敗（fp 計算・削除）は警告に留め、起動を妨げない。

## 5. コンポーネント設計

### 5.1 新規 `src/fingerprint.ts`

```ts
export const ANALYZE_VERSION = 1;
export const RENDER_VERSION = 1;
export const OCR_PROMPT_VERSION = 1;
export const TEXT_VERSION = 1;
export const TTS_VERSION = 1;

export interface AnalyzeFingerprintInput {
  sourceSha256: string;
  writingDirection: WritingDirectionSetting;
  spreadThreshold: number;
  lang: string;
}
export interface RenderFingerprintInput {
  sourceSha256: string;
  writingDirection: WritingDirection;
  isSpread: boolean;
  ocrDpi: number;
  ocrJpegQuality: number;
}
export function analyzeFingerprint(input: AnalyzeFingerprintInput): string;
export function renderFingerprint(input: RenderFingerprintInput): string;
export function ocrFingerprint(renderFp: string, config: M0Config, modelDigest: string): string;
export function textFingerprint(partTexts: string[], language: string): string;
export function audioFingerprint(textFp: string, profileHash: string, config: M0Config): string;
export function shortFingerprint(fp: string): string; // 先頭8桁
export function sha256File(path: string): string;
```

### 5.2 型の拡張・移動（後方互換）

- `PdfInfo`（`pdf.ts`）: `sourceSha256?: string`, `analyzeVersion?: number`, `analysisFingerprint?: string`
- `OcrResult`（`ocr.ts`）: `fingerprint?: string`
- `TextPage`（`text.ts`）: `fingerprint?: string`
- `PageTimings`: `cli.ts` のローカル型を `tts.ts` に移して export。`fingerprint?: string` を追加
- `M0Config`（`config.ts`）: `audioChannels`（`M0_AUDIO_CHANNELS`、既定 `1`）、`ttsTextSplitMethod`（`M0_TTS_TEXT_SPLIT_METHOD`、既定 `cut5`）を追加

### 5.3 `cli.ts`

- `ensurePagesInfo`: 解析 fp の検証と再解析
- `ensurePageImages`: サイドカー検証・削除・書き込み
- `ensurePageOcr`: Ollama のモデルダイジェストを取得し、part ごとの fp 検証（ダイジェストを含む）
- `ensureTextPage`: `text.json` の read-validate-write。不一致時の音声/timings 削除
- `prepare`: 早期returnを廃止し、§4.2 の順序に再構成。URL に `?v=` を付与
- `prepareImages`: 画像 URL に `?v=<renderFp>` を付与
- `gcCaches`: §4.3 のパターン限定 GC
- `cmdText`: `ensureTextPage` を使用
- `cmdTts`: `audioFp` を計算して `synthesizeChapter` に渡す
- `cmdOcr` / `cmdText` / `cmdTts` / `cmdServe` の冒頭で `ensurePagesInfo`
- `--force`: 従来どおり「fp を無視して再生成」

### 5.4 `tts.ts`

- `PageTimings` を export
- `SynthesizeChapterOptions` に `fingerprint: string` を追加し、timings 書き込み時に含める
- `ttsTextSplitMethod` をリクエストの `text_split_method` に、`audioChannels` を ffmpeg のチャンネル数に使用
- `sentenceCacheKey(profileHash, text, config)` は `audioSampleRate`・`audioChannels`・`ttsTextSplitMethod`・`TTS_VERSION` を含める（音声形式・分割方式・TTS ロジックの変更で文キャッシュも無効化）

### 5.5 `server.ts`

- ルート変更なし。`?v=` は Fastify が無視する
- `resolvePageImage` は現行のまま

### 5.6 `README.md`

- キャッシュは入力変更時に自動削除・再生成されること
- バージョン定数を上げる必要がある変更（解析・描画・プロンプト・文分割・TTS）
- `?v=` によるブラウザキャッシュの扱い
- Ollama 停止時のダイジェスト `"unavailable"` の挙動

## 6. エラー処理

| 事象 | 挙動 |
|---|---|
| fp 欠落・サイドカー破損・JSON 破損 | 「不一致」と同じ扱い。削除して再生成 |
| 削除失敗（ファイル使用中など） | 警告ログを出して処理継続。古いファイルは次回も不一致として再試行 |
| サイドカー書き込み失敗 | 警告ログ。画像は返すが次回再描画になる |
| 再 `analyze` 失敗（PDF 破損・不在） | 起動コマンドをエラー終了。古い `pages.json` では起動しない |
| `pages.json` に `analysisFingerprint` が無い | 初回起動時に一度だけ自動で再解析する |
| `source.pdf` が無い | 従来どおりエラー（ダウンロードを促す） |
| Ollama のダイジェスト取得失敗 | 警告して `"unavailable"` を使う。キャッシュ済みページの再生は継続 |
| tts_cache GC でプロファイル構築失敗 | 警告して GC をスキップ |
| 同時実行 | `prepare` は既存のキューで直列化。`ocr` は逐次。GC は起動時のみ |

## 7. テスト

- `tests/fingerprint.test.ts`（新規）
  - 同じ入力で同じ値、各入力フィールドの変更で値が変わる（analyze / render / ocr / text / audio）
  - `shortFingerprint` が8桁
- `tests/cli.test.ts`
  - 画像: サイドカー一致で再利用（mtime 不変）、fp 不一致で再描画（mtime 変化）、サイドカー欠落で再描画
  - OCR: fp 一致でフェイクエンジン呼び出しなし、不一致・旧キャッシュで再呼び出し、ダイジェスト変更で再呼び出し、`--force` で再呼び出し
  - テキスト: OCR テキストが変わると `textFingerprint` が変わり、`ensureTextPage` が `text.json` を再構築して音声/timings を削除する（同一入力の再OCRでも出力変化を検知）
  - 音声: timings の fp 一致で再利用、不一致・欠落で再合成（フェイクTTS）、`synthesizeChapter` が fp を書き込む
  - `prepare` の URL に `?v=` が付く
  - `ensurePagesInfo` が PDF 変更・解析設定変更・`analysisFingerprint` 欠落で再解析する
- `tests/pdf.test.ts`
  - `analyze` が `sourceSha256` / `analyzeVersion` / `analysisFingerprint` を保存する
- GC: 孤立した画像・OCR・`tts_cache` が削除され、`model-compare/`・`chapter_0`・`_silence_*.wav`・`*_concat.txt` は残る
- 実機確認: `M0_OCR_DPI` や `M0_WRITING_DIRECTION` を変えて `prepare` し、古いキャッシュが使われず再生成されること。ページ9で画像切替が維持されること

## 8. 非ゴール

- 複数マシン・複数ユーザーでのキャッシュ共有
- ディスク容量ベースの自動整理（古い本・未使用ブックの削除）
- PDF 変更時の差分 OCR 最適化（全面再OCR）
- 音声の部分再合成（文単位キャッシュは既存の仕組みを利用）
- `Cache-Control` ヘッダの変更
- 旧非ページ成果物（`chapter_0`、`model-compare/`）の整理

## 9. 移行

- 既存の OCR・画像・`text.json`・timings は fp が無いため一度だけ不一致扱いとなり、アクセス時に再生成される（ページ9は再OCR約5秒＋再TTS数分）
- 既存の `pages.json` は `analysisFingerprint` を持たないため、初回起動時に一度だけ自動で再解析される（数秒）
- page 1 の旧 Document AI キャッシュ・テキスト・音声は、初回アクセス時に削除・再生成される
- 古い `tmp/p*.jpg` の手動削除は不要になる（`RENDER_VERSION` と `renderFp` で自動無効化）
- README の「`--force` が必要」の記述を自動無効化の説明に置き換える

## 10. 承認記録

- 2026-12-11: ユーザーが案A（メタデータ併記方式）を選択
- 2026-12-11: 整合性監査の指摘8項目を反映（解析fp、prepare順序、text検証の置き場所、synthesizeChapterのfp、PageTimingsの移動、audioFpのTTS入力、GCパターン限定、Ollamaダイジェスト）
