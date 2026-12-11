# キャッシュ自動無効化 — 設計

- 日付: 2026-12-11
- 状態: 承認済み
- 対象: `spikes/m0` の OCR・ページ画像・テキスト・音声キャッシュ

> **位置づけ（実装前）:** 現行仕様の正は [design-overview](../design-overview.md)。本書は監査（2026-12-11）の指摘により実装前に改訂が必要（design-overview §7.2 の 8 項目）。

## 1. 目的

派生キャッシュ（OCR、ページ画像、`text.json`、音声/timings、`tts_cache`、ブラウザキャッシュ）は現在、存在すれば無条件に再利用される。モデル・方向・DPI・声・設定・PDF を変えても自動では無効化されず、`--force` や手動削除に頼っている。本設計では**入力のフィンガープリントを各成果物に記録し、不一致を検出したら自動で削除・再生成する**ことで、キャッシュ陳腐化を構造的に防ぐ。

特に次の既知の穴を塞ぐ。

- OCR をやり直しても古い `text.json` が再利用され、`prepare` が古い文で音声合成してしまう
- モデル・方向・DPI 変更後に `--force` を忘れると古い OCR/画像が使われる
- 声プロファイル・速度・ビットレート変更後に古い音声が残る
- 修正前レンダラーの二重描画画像が残る
- ブラウザが最大1時間古い画像・音声を表示する

## 2. 決定事項

| ID | 決定 | 理由 |
|---|---|---|
| C1 | **メタデータ併記方式（案A）**: 固定ファイル名を維持し、各成果物にフィンガープリントを記録する | ルート・パス解決の変更が最小。既存データも自然に移行できる |
| C2 | 不一致時の動作は**削除して再生成**（退避・移動はしない） | 「自動で削除」という要件に一致。退避ファイルの管理を不要にする |
| C3 | `source.pdf` のハッシュを `pages.json` に保存し、起動時に不一致なら**自動で再 `analyze`** | `serve` が古い `pages.json` を読み続ける問題を防ぐ |
| C4 | `text.json` も OCR フィンガープリントで検証し、不一致時は**そのページの音声/timings も削除**する | テキストと音声の不整合を防ぐ（今回の主目的の一つ） |
| C5 | `prepare` が返す画像・音声 URL に `?v=<fp先頭8桁>` を付与する | `Cache-Control: max-age=3600` のままブラウザキャッシュを正しくする。ルート変更不要 |
| C6 | 検証は**利用時（prepare / ocr / text / tts）**に行い、加えて起動時に孤立ファイルの GC を行う | 必要なものだけ遅延再生成し、ディスクの無駄を回収する |

## 3. フィンガープリント

`fingerprint.ts` に純粋関数として実装する。値は `sha256(JSON.stringify(入力))` の hex。URL 用に先頭8桁を使う。

### 3.1 バージョン定数

コードの意味が変わる変更（描画ロジック、OCRプロンプト、文分割、TTS）を行ったときに手動で上げる。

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
| `renderFp` | `RENDER_VERSION`, `sourceSha256`, `writingDirection`, `isSpread`, `ocrDpi`, `ocrJpegQuality` |
| `ocrFp` | `renderFp`, `ocrModel`, `ocrNumCtx`, `OCR_PROMPT_VERSION` |
| `textFp` | 全 part の `ocrFp`（part 順）, `language`, `TEXT_VERSION` |
| `audioFp` | `textFp`, `VoiceProfile.hash`（既存）, `sentencePauseMs`, `paragraphPauseMs`, `audioBitrate`, `audioSampleRate`, `TTS_VERSION` |

`writingDirection` は設定値ではなく `PdfInfo.writingDirection`（解決済みの実効値）を使う。`isSpread` はページ単位の値。

## 4. データフロー

### 4.1 保存場所

| 成果物 | 保存場所 | フィールド |
|---|---|---|
| `pages.json` | `PdfInfo` | `sourceSha256?: string`, `analyzeVersion?: number` |
| ページ画像 | `tmp/p####.meta.json`（1ページ1ファイル） | `{ "fingerprint": "<renderFp>", "files": ["p####_right.jpg", "p####_left.jpg"] }` |
| OCR | `ocr/p####_{part}.json.gz` の JSON 内 | `fingerprint?: string`（=`ocrFp`） |
| `text.json` | `TextState.pages[].` | `fingerprint?: string`（=`textFp`） |
| 音声/timings | `timings/chapter_N.json` 内 | `fingerprint?: string`（=`audioFp`）。mp3 と同時生成のため音声の検証を兼ねる |
| 文単位TTSキャッシュ | `tts_cache/` | 既存の `sentenceCacheKey(profileHash, text)` のまま |

`files` はサイドカーの自己記述用。検証時は fp の一致に加えて対象ファイルの存在を確認する。

### 4.2 検証と再生成（利用時）

`prepare(pageNo)` の順序:

1. **画像** `ensurePageImages`
   - `renderFp` を計算。サイドカーが存在し fp が一致し、対象ファイルが全て存在すれば再利用
   - 不一致・欠落・サイドカー破損 → 対象ページの画像とサイドカーを削除 → 描画 → サイドカー書き込み
   - 削除・サイドカー書き込みの失敗は警告に留め、描画結果は返す
2. **OCR** `ensurePageOcr`
   - 各 part の `ocrFp` を計算。キャッシュの `fingerprint` が一致すれば再利用
   - 不一致・欠落・破損 → その part の gz を削除 → 画像を用意（手順1）→ OCR → `fingerprint` 付きで保存
   - `--force` は従来どおり fp を無視して全 part を再生成
3. **テキスト** `textPageFor`
   - 現行 OCR キャッシュから `textFp` を計算
   - `text.json` の該当ページが存在し `fingerprint === textFp` なら再利用
   - 不一致・欠落 → OCR から再構築して `fingerprint` 付きで保存し、**そのページの `audio/chapter_N.mp3` と `timings/chapter_N.json` を削除**
4. **音声** `prepare` 内
   - `audioFp` を計算。timings が存在し `fingerprint === audioFp` かつ mp3 が存在すれば再利用
   - 不一致・欠落 → mp3 と timings を削除 → `synthesizeChapter` で再生成 → timings に `fingerprint` を書き込む
5. **URL**
   - 画像: `/api/pages/N/image/P?v=<renderFp 先頭8桁>`
   - 音声: `/audio/N.mp3?v=<audioFp 先頭8桁>`

### 4.3 起動時

`serve` / `ocr` / `text` / `tts` の冒頭で `ensurePagesInfo(config, dir, lang)` を呼ぶ。

1. `pages.json` を読む。`sourceSha256` または `analyzeVersion` が無い、あるいは `analyzeVersion` が現行値と不一致なら `analyzePdf` を再実行して `pages.json` を上書きする（再解析は数秒で済む）
2. `sourceSha256` が現行 PDF と不一致なら `analyzePdf` を再実行して `pages.json` を上書きする
3. 再解析結果には `sourceSha256` と `analyzeVersion` を保存する
4. `serve` は続けて起動時 GC を行う
   - `tmp/`: ページ数超過・不正ファイル名・`renderFp` 不一致の画像とサイドカーを削除
   - `ocr/`: ページ数超過・現在の part 構成に合わない・`ocrFp` 不一致の gz を削除
   - `tts_cache/`: `text.json` の全ページの文から `sentenceCacheKey` を再計算し、集合に無いファイルを削除
   - `audio/` と `timings/`: 起動時には削除しない（テキスト確定後に利用時検証する）。ページ数超過分のみ削除

起動時 GC 中の失敗（fp 計算・削除）は警告に留め、起動を妨げない。

## 5. コンポーネント設計

### 5.1 新規 `src/fingerprint.ts`

```ts
export const RENDER_VERSION = 1;
export const OCR_PROMPT_VERSION = 1;
export const TEXT_VERSION = 1;
export const TTS_VERSION = 1;

export interface RenderFingerprintInput {
  sourceSha256: string;
  writingDirection: WritingDirection;
  isSpread: boolean;
  ocrDpi: number;
  ocrJpegQuality: number;
}
export function renderFingerprint(input: RenderFingerprintInput): string;
export function ocrFingerprint(renderFp: string, config: M0Config): string;
export function textFingerprint(ocrFps: string[], language: string): string;
export function audioFingerprint(textFp: string, profileHash: string, config: M0Config): string;
export function shortFingerprint(fp: string): string; // 先頭8桁
export function sha256File(path: string): string;
```

### 5.2 型の拡張（すべて任意フィールド、後方互換）

- `PdfInfo`（`pdf.ts`）: `sourceSha256?: string`, `analyzeVersion?: number`
- `OcrResult`（`ocr.ts`）: `fingerprint?: string`
- `TextPage`（`text.ts`）: `fingerprint?: string`
- `PageTimings`（`tts.ts`）: `fingerprint?: string`

### 5.3 `cli.ts`

- `ensurePageImages`: サイドカー検証・削除・書き込みを追加。既存の「両半分が無ければ再描画」は fp 検証に置き換える
- `ensurePageOcr`: part ごとの fp 検証を追加。`missing` 判定に fp 不一致を含める
- `buildTextPageFromOcr`: `textFp` を計算して返す（`TextPage.fingerprint` に入れる）
- `textPageFor`: `text.json` 再利用判定を fp 比較に変更。不一致時は音声/timings を削除
- `prepare`: 音声の fp 検証、URL への `?v=` 付与
- `prepareImages`: 画像 URL に `?v=<renderFp>` を付与
- `ensurePagesInfo` と `gcCaches` を追加（`cmdServe` から呼ぶ）
- `cmdOcr` / `cmdText` / `cmdTts` / `cmdServe` の冒頭で `ensurePagesInfo` を呼ぶ
- `--force`: 従来どおり「fp を無視して再生成」

### 5.4 `server.ts`

- ルート変更なし。`?v=` は Fastify が無視する
- `resolvePageImage` は現行のまま

### 5.5 `README.md`

- キャッシュは入力変更時に自動削除・再生成されること
- バージョン定数を上げる必要がある変更（描画・プロンプト・文分割・TTS）
- `?v=` によるブラウザキャッシュの扱い

## 6. エラー処理

| 事象 | 挙動 |
|---|---|
| fp 欠落・サイドカー破損・JSON 破損 | 「不一致」と同じ扱い。削除して再生成 |
| 削除失敗（ファイル使用中など） | 警告ログを出して処理継続。古いファイルは次回も不一致として再試行 |
| サイドカー書き込み失敗 | 警告ログ。画像は返すが次回再描画になる |
| 再 `analyze` 失敗（PDF 破損・不在） | 起動コマンドをエラー終了。古い `pages.json` では起動しない |
| `pages.json` に `sourceSha256` / `analyzeVersion` が無い | 初回起動時に一度だけ自動で再解析する |
| `source.pdf` が無い | 従来どおりエラー（ダウンロードを促す） |
| 同時実行 | `prepare` は既存のキューで直列化。`ocr` は逐次。GC は起動時のみ |

## 7. テスト

- `tests/fingerprint.test.ts`（新規）
  - 同じ入力で同じ値、各入力フィールドの変更で値が変わる
  - `shortFingerprint` が8桁
- `tests/cli.test.ts`
  - 画像: サイドカー一致で再利用（mtime 不変）、fp 不一致で再描画（mtime 変化）、サイドカー欠落で再描画
  - OCR: fp 一致でフェイクエンジン呼び出しなし、不一致・旧キャッシュで再呼び出し、`--force` で再呼び出し
  - テキスト: OCR キャッシュ変更後に `textPageFor` が `text.json` を再構築し、音声/timings を削除する
  - 音声: timings の fp 一致で再利用、不一致・欠落で再合成（フェイクTTS）
  - `prepare` の URL に `?v=` が付く
- `tests/pdf.test.ts`
  - `analyze` が `sourceSha256` と `analyzeVersion` を保存する
- `tests/cli.test.ts`（続き）
  - `ensurePagesInfo` が PDF 変更後に再解析し、`analyzeVersion` 欠落時にも再解析する
- GC: 孤立した画像・OCR・`tts_cache` が削除される
- 実機確認: 設定（例: `M0_OCR_DPI`）を変えて `prepare` し、古いキャッシュが使われず再生成されること。ページ9で画像切替が維持されること

## 8. 非ゴール

- 複数マシン・複数ユーザーでのキャッシュ共有
- ディスク容量ベースの自動整理（古い本・未使用ブックの削除）
- PDF 変更時の差分 OCR 最適化（全面再OCR）
- 音声の部分再合成（文単位キャッシュは既存の仕組みを利用）
- `Cache-Control` ヘッダの変更

## 9. 移行

- 既存の OCR・画像・`text.json`・timings は fp が無いため一度だけ不一致扱いとなり、アクセス時に再生成される（ページ9は再OCR約5秒＋再TTS数分）
- 既存の `pages.json` は `sourceSha256` / `analyzeVersion` を持たないため、初回起動時に一度だけ自動で再解析される（数秒）
- 古い `tmp/p*.jpg` の手動削除は不要になる（`RENDER_VERSION` と `renderFp` で自動無効化）
- README の「`--force` が必要」の記述を自動無効化の説明に置き換える

## 10. 承認記録

- 2026-12-11: ユーザーが案A（メタデータ併記方式）を選択
