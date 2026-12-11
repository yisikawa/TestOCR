# Google Drive の本をローカル OCR で聴く — 設計改訂（glm-ocr 直接ライン）

- 日付: 2026-12-11
- 状態: 承認済み（実装・検証完了）
- 対象: `spikes/m0`（TypeScript スパイク）
- 置換対象: `docs/superpowers/specs/2026-12-10-drive-book-tts-gpt-sovits-ts-design.md` の 7.2（PDF 取り込みとページ解析）、7.3（OCR）、7.4（テキスト整形）、および付随する設定・テスト・エラー処理の記述
- 維持対象: Drive 取得、TTS（GPT-SoVITS）、プレイヤー、配備、ジョブ/履歴の考え方

## 0. 結論

次の 7 点に絞ったシンプルなラインへ再設計する。

1. **GCP Document AI を廃止**し、Ollama 上の **glm-ocr** でページ画像を OCR する
2. **テキスト層の有無判定を廃止**し、全ページを OCR 対象にする
3. **Ollama によるテキスト整形ステップを廃止**し、OCR が返したテキストをそのまま段落・文分割して TTS に渡す
4. 見開きページの**左右分割は維持**。分割順は**組方向**で決め（縦書きは右→左、横書きは左→右）、analyze 時にテキスト層の wmode から自動判定して設定で上書きできる
5. プレイヤーのハンバーガーメニュー（Ollama モデル切り替え）を**削除**し、OCR モデルは `.env` 固定にする
6. OCR 結果は**ページ（part）単位で gzip キャッシュ**し、`engine` フィールドで互換性を判定する
7. `OcrEngine` インターフェースは維持し、将来のエンジン差し替え（PaddleOCR-VL、YomiToku 等）を妨げない

## 1. 背景と根拠

2026-12-11 に実本『その仕事AIエージェントがやっておきました』9 ページ目（見開き、縦書き、書籍 14〜15 ページ）で比較実験を行った。

| モデル | 結果 | 品質 |
|---|---|---|
| gemma3:12b | 26 秒で応答 | 流暢だが**見出し・本文とも幻覚**。文書化に使えない |
| qwen3-vl:8b | 5 分で Ollama 500 | 生成タイムアウト。実用不可（この環境） |
| llama3.2-vision:latest | ロード失敗 | Ollama 0.40.21 が `mllama` 非対応 |
| gemma4:12b | 4 分 24 秒、応答空 | thinking が 15,240 トークンを消費し `done_reason=length` |
| **glm-ocr（Ollama 公式）** | **19.9 秒（コールド）/ 5.1 秒（ウォーム）** | **見出し完全一致、本文ほぼ正確、幻覚なし** |

補足:

- 埋め込みテキスト層は「新人不動妻」のように誤 OCR されており、既存のテキスト層を信頼できない
- glm-ocr は「Text Recognition:」プロンプトで原文の取りこぼしが少なかった
- glm-ocr の出力にも「類繁」（正: 頻繁）、「とという」（衍字）、「Aー」（正: AI）などの軽微な誤りがある。本設計ではこれらを許容する（決定 D3）
- glm-ocr は図の説明や `[図: ...]` 形式の記述は行わない。図中テキストの一部は文字起こしされる

## 2. 決定事項

| ID | 決定 | 理由 |
|---|---|---|
| D1 | OCR エンジンを Google Document AI から glm-ocr（Ollama `/api/generate`）へ置換 | ローカル完結、無料、縦書き日本語で実用品質。GCP セットアップ不要 |
| D2 | テキスト層の有無判定（`needsOcr`）を廃止し、全ページを OCR | 判定ロジックと閾値設定が不要になる。スキャン本ではテキスト層自体が不正確 |
| D3 | Ollama 整形ステップを廃止し、OCR テキストを直接文分割→TTS | 依存と工程を最小化。言語ドリフト（日本語→中国語化）のリスクも消える |
| D4 | 見開きの左右分割を維持。順序は組方向で決定（縦書き: 右→左、横書き: 左→右） | 言語と組方向は別物。日本語の横書きも左→右で処理できる。自動判定＋設定で上書き |
| D5 | ハンバーガーメニューのモデル切り替えを削除し、OCR モデルは `.env` 固定 | 整形用モデル選択の用途が消滅。UI/API/設定ファイルを削減 |
| D6 | OCR 結果をページ（part）単位で gzip キャッシュし、`engine` で互換判定 | 再 OCR を避ける。旧 Document AI キャッシュは自動で無効化できる |
| D7 | `OcrEngine` インターフェースを維持 | テストで Fake を注入できる。将来のエンジン比較・差し替えが容易 |

## 3. 全体フロー

```
Drive 取得 (rclone)
  → PDF 解析: ページ数・サイズ・見開き判定・TOC のみ（テキスト層は見ない）
  → ページ描画: 見開きは組方向に従い分割（縦書き: 右→左、横書き: 左→右）、300 DPI JPEG
  → glm-ocr: Ollama /api/generate に画像を渡し「Text Recognition:」で文字起こし
  → 段落・文分割（LLM なし、決定的処理のみ）
  → GPT-SoVITS: 文単位で音声合成・タイミング生成
  → プレイヤー
```

- 事前の「テキストがあるか」判定は行わない
- 生成 AI による整形・誤字修正は行わない
- 読み上げ対象は OCR が返したテキストのみ。空ページは自然にスキップされる

## 4. コンポーネント設計

### 4.1 OCR（`src/ocr.ts`）

```ts
export interface OcrResult {
  text: string;
  engine: string;        // "glm-ocr"
  imageWidth: number;
  imageHeight: number;
}

export interface OcrEngine {
  name: string;
  recognize(imagePath: string): Promise<OcrResult>;
}

export class GlmOcrEngine implements OcrEngine {
  name = "glm-ocr";
  constructor(options: {
    endpoint: string;    // M0_OLLAMA_ENDPOINT
    model: string;       // M0_OCR_MODEL (default "glm-ocr")
    numCtx: number;      // M0_OCR_NUM_CTX (default 16384)
    timeoutMs: number;   // M0_OCR_TIMEOUT_MS (default 300000)
    fetchImpl?: typeof fetch;
  });
  async recognize(imagePath: string): Promise<OcrResult>;
}
```

- リクエスト: `POST {endpoint}/api/generate`
  ```json
  {
    "model": "glm-ocr",
    "prompt": "Text Recognition:",
    "images": ["<base64 JPEG>"],
    "stream": false,
    "options": { "num_ctx": 16384, "temperature": 0 }
  }
  ```
- 応答: `payload.response`（string）を trim して返す。空文字も正常応答として扱う
- リトライ: 初回 + 2 回（計 3 回）。失敗間隔は 1 秒 → 2 秒の指数バックオフ
- 失敗時: HTTP ステータスと応答先頭 200 文字を含むエラーを投げる
- `FakeOcrEngine` はテスト用に維持（任意の固定テキストを返す）
- `saveOcrResult` / `loadOcrResult` は gzip JSON のまま。フィールドは `OcrResult` に合わせて簡素化

### 4.2 PDF 解析（`src/pdf.ts`）

- `PdfPageInfo` は `{ pageNo, width, height, isSpread }` のみ
- `PdfInfo` に本単位の `writingDirection: "vertical" | "horizontal"` を追加
- `analyzePdf` は `{ path, title, pageCount, toc, writingDirection, pages }` を返す
- 削除: テキスト抽出、`charCount`、`replacementRatio`、`imageCoverage`、`needsOcr`
- `renderPageJpeg` / `renderSpreadHalves` は現行維持
- 組方向の判定:
  - `M0_WRITING_DIRECTION` が `vertical` / `horizontal` ならそれを使う（`auto` が既定）
  - `auto` の場合は、テキスト層がある先頭ページを最大 10 ページサンプリングし、`toStructuredText` の `wmode`（0 = 横書き、1 = 縦書き）を文字数で集計する。縦が過半なら `vertical`、横が過半なら `horizontal`
  - サンプル文字数が 100 未満（テキスト層なし）の場合は言語でフォールバック（ja は `vertical`、それ以外は `horizontal`）

### 4.3 テキスト化（`src/text.ts`）

- `PageContent` は `{ pageNo, part, text, width, height }`（`blocks` / `fromOcr` を削除）
- `buildSentences` / `detectLanguage` / 文分割ロジックは現行維持
- 複数 part は part 順に `"\n\n"` で結合する（ページ間の段落区切りとして扱う）

### 4.4 CLI（`src/cli.ts`）

共通関数:

```ts
async function ensurePageOcr(
  config: M0Config,
  dir: string,
  info: PdfInfo,
  pageNo: number,
  force: boolean,
): Promise<void>
```

- 見開きなら `renderSpreadHalves`（順序は `info.writingDirection` から決定: 縦書き = 右→左、横書き = 左→右）、そうでなければ `renderPageJpeg` で画像化
- part ごとにキャッシュ判定（存在 && `engine === "glm-ocr"` && `!force`）。モデルを変更した場合は `--force` で再 OCR する
- 未キャッシュの part のみ `GlmOcrEngine.recognize` → `saveOcrResult`

コマンド:

| コマンド | 変更後 |
|---|---|
| `analyze` | 組方向を判定して `pages.json` を書き出す。上書きは `M0_WRITING_DIRECTION`（vertical / horizontal）で行う。出力は `pages=<n> spreads=<n> toc=<n> direction=<...> title=<...>` |
| `ocr` | 引数ページ or 全ページを `ensurePageOcr`。`--force` で再 OCR |
| `text --page N` | `ensurePageOcr` で不足分を補ってから、OCR キャッシュを `TextPage` 化して `text.json` に保存。**Ollama 整形は呼ばない** |
| `tts --page N` | 現行維持（`text.json` の sentences を GPT-SoVITS へ） |
| `serve` | `preparePage` は「text/audio/timings が揃っていれば再利用 → なければ `ensurePageOcr` → 文分割 → TTS」。設定まわりの配線を削除 |

- OCR テキストが全 part 空の場合: `text.json` にページを追加せず、`preparePage` は「ページ N に読み上げるテキストがありません」エラーを返す。プレイヤーは既存のエラー表示で扱う

### 4.5 サーバー / プレイヤー（`src/server.ts`, `src/player/index.html`）

- 削除: `/api/settings`（GET/POST）、`/api/models`、`SettingsSchema`、`ModelsSchema`、`ServerSettings`、`buildServer` の `settings` オプション
- プレイヤー: ハンバーガーボタン、設定ドロワー、オーバーレイ、モデル選択 UI、関連 JS（`openMenu` / `closeMenu` / モデル一覧取得・保存）を削除
- 維持: prepare API、音声配信、文単位の表示・同期、ページ送り

### 4.6 設定（`src/config.ts`, `.env.example`）

`M0Config` の変更:

| 削除 | 追加 | 維持 |
|---|---|---|
| `docaiProject`, `docaiLocation`, `docaiProcessorId`, `googleCredentials` | `ocrModel`（`M0_OCR_MODEL`、既定 `glm-ocr`） | `dataDir`, `gdriveRemote`, `gdriveRoot` |
| | `writingDirection`（`M0_WRITING_DIRECTION`、既定 `auto`。`vertical` / `horizontal` で上書き） | |
| `textLayerMinChars` | `ocrNumCtx`（`M0_OCR_NUM_CTX`、既定 16384） | `ocrDpi`, `ocrJpegQuality`, `spreadThreshold` |
| `ollamaModel`（整形用） | `ocrTimeoutMs`（`M0_OCR_TIMEOUT_MS`、既定 300000） | `ollamaEndpoint` |
| `ollamaTimeoutMs`（整形用） | | GPT-SoVITS 系、音声系 |

`.env.example` から `M0_DOCAI_*`、`GOOGLE_APPLICATION_CREDENTIALS`、`M0_TEXT_LAYER_MIN_CHARS`、`M0_OLLAMA_MODEL`、`M0_OLLAMA_TIMEOUT_MS` を削除し、`M0_OCR_MODEL` / `M0_OCR_NUM_CTX` / `M0_OCR_TIMEOUT_MS` / `M0_WRITING_DIRECTION` を追加する。

### 4.7 doctor（`src/doctor.ts`）

- 削除: `credentials`、`documentai` チェック
- 追加: `ollama` チェック（`GET /api/tags` が成功するか）と、`M0_OCR_MODEL`（既定 `glm-ocr`）がモデル一覧に存在するかのチェック
- 維持: `rclone`、`ffmpeg`、`ffprobe`、`gpt-sovits`

### 4.8 削除するファイル・依存

- `src/llm.ts`（整形プロンプト・Ollama 整形・モデル一覧）
- `src/settings.ts`（モデル設定の保存）
- `tests/llm.test.ts`、`tests/settings.test.ts`
- `package.json` の `@google-cloud/documentai`

## 5. データ形式

### 5.1 `pages.json`

```json
{
  "path": "data/m0/ai-agent-book/source.pdf",
  "title": "その仕事AIエージェントがやっておきました",
  "pageCount": 91,
  "writingDirection": "vertical",
  "toc": [{ "level": 1, "title": "第1章 ...", "page": 4 }],
  "pages": [{ "pageNo": 9, "width": 824.3, "height": 593.1, "isSpread": true }]
}
```

### 5.2 `ocr/p####_part.json.gz`

- ファイル名: `ocr/p0009_0.json.gz`（part 0 = 読み順の先頭。縦書きは右、横書きは左）
- 内容（gzip 圧縮 JSON）:

```json
{
  "text": "新人不要、AIエージェントが研修なしで即戦力になる\n\n「AIが私たち人間の仕事を奪う」と…",
  "engine": "glm-ocr",
  "imageWidth": 1717,
  "imageHeight": 2472
}
```

### 5.3 `text.json`（現行維持）

```json
{
  "title": "その仕事AIエージェントがやっておきました",
  "totalPages": 91,
  "pages": [
    {
      "pageNo": 9,
      "text": "新人不要、AIエージェントが…",
      "sentences": [
        { "text": "新人不要、AIエージェントが研修なしで即戦力になる", "ttsText": "新人不要、AIエージェントが研修なしで即戦力になる", "language": "ja", "paragraphIndex": 0 }
      ]
    }
  ]
}
```

### 5.4 音声・タイミング

- `audio/chapter_<pageNo>.mp3`、`timings/chapter_<pageNo>.json`、`tts_cache/` は現行維持

### 5.5 キャッシュ互換性

- 有効条件: ファイルが存在し、`engine === "glm-ocr"`
- 旧 Document AI キャッシュ（`engine: "documentai"`）は自動的に再 OCR 対象
- `M0_OCR_MODEL` を変更した場合は `--force` で再 OCR する（キャッシュはモデル名を持たない）
- 空テキストの結果も保存する（再試行ループを避ける）

## 6. OCR 実行仕様

| 項目 | 仕様 |
|---|---|
| モデル | `glm-ocr`（`M0_OCR_MODEL` で変更可能） |
| プロンプト | `Text Recognition:`（glm-ocr 推奨。実測で標準プロンプトより取りこぼしが少ない） |
| 入力 | ページ画像の JPEG（base64） |
| DPI | 300（`M0_OCR_DPI`）。テストは 200 でも成功したが、スキャン細部を保つため 300 を既定とする |
| JPEG 品質 | 90（`M0_OCR_JPEG_QUALITY`） |
| 見開き | 左右分割。順序は組方向に従う（縦書き: 右→左、横書き: 左→右） |
| 実行順 | ページ昇順 × part 順。**並列 1**（GPU 占有。TTS と同時に走らせない） |
| num_ctx | 16384（`M0_OCR_NUM_CTX`） |
| temperature | 0 |
| タイムアウト | 300 秒/リクエスト（`M0_OCR_TIMEOUT_MS`） |
| リトライ | 初回 + 2 回、1 秒 → 2 秒のバックオフ |

## 7. エラー処理

| 事象 | 挙動 |
|---|---|
| Ollama 接続失敗 / HTTP エラー | 2 回リトライ後、該当ページをエラー記録して続行。`ocr` は次ページへ |
| 空応答 | 正常扱い。結果はキャッシュし、`text.json` には空ページを追加しない |
| 図のみのページ | OCR が返した図中文字を読み上げ対象とする（許容） |
| `serve` の未 OCR ページ | `preparePage` がその場で OCR → 文分割 → TTS。失敗時は 500 でプレイヤーにエラー表示 |
| 旧 Document AI キャッシュ | `engine` 不一致で自動再 OCR |
| OCR 結果が全 part 空 | 「読み上げるテキストがありません」エラー。プレイヤーはエラー表示し、次のページへ進める |

## 8. テスト

- `tests/ocr.test.ts`: `GlmOcrEngine` をローカル HTTP サーバーで検証（成功、リトライ、HTTP エラー、空応答）
- `tests/pdf.test.ts`: `needsOcr` 関連を削除し、`pageCount` / `isSpread` / TOC を維持。組方向の自動判定（縦・横・テキスト層なし）と設定上書きを検証
- `tests/text.test.ts`: `PageContent` の簡素化に合わせて更新
- `tests/config.test.ts`: 新しい設定項目（`ocrModel` / `ocrNumCtx` / `ocrTimeoutMs`）と削除項目を検証
- `tests/doctor.test.ts`: GCP チェック削除、Ollama / glm-ocr チェック追加
- `tests/server.test.ts`: settings / models エンドポイント削除。`FakeOcrEngine` で OCR → 文分割 → TTS の結合を確認
- `tests/cli.test.ts`: `ensurePageOcr` のキャッシュ判定と `--force` を検証
- 削除: `tests/llm.test.ts`、`tests/settings.test.ts`
- 実機確認: 9 ページ目で `glm-ocr.textrec.md` 相当の出力が得られること。DPI 300 でも品質が劣化しないこと
- 実行: `npm test` と `npm run build`（`tsc --noEmit`）が green であること

## 9. 移行

- `.env` から `M0_DOCAI_*`、`GOOGLE_APPLICATION_CREDENTIALS`、`M0_OLLAMA_MODEL`、`M0_OLLAMA_TIMEOUT_MS`、`M0_TEXT_LAYER_MIN_CHARS` を削除
- `.env` に `M0_OCR_MODEL=glm-ocr`、`M0_OCR_NUM_CTX=16384`、`M0_OCR_TIMEOUT_MS=300000` を追加
- 既存の `ocr/*.json.gz` は `engine` 不一致で自動再 OCR。手動削除は不要
- コマンド体系は不変: `fetch → analyze → ocr → text → tts / serve`
- `serve` 起動時に必要なもの: Ollama（glm-ocr 導入済み）、GPT-SoVITS

## 10. 非ゴール

- 図表の構造化・説明生成（`[図: ...]`）
- ルビ・柱・ノンブルの自動除去
- OCR エンジン切替 UI / API
- GCP Document AI、NDLOCR、Tesseract アダプタの維持
- 章検出ロジックの刷新（TOC ベースの現状を維持）
- 縦書き専用の組み替え処理（glm-ocr の読み順をそのまま採用）

## 11. リスクと対策

| リスク | 対策 |
|---|---|
| glm-ocr の軽微な誤字（類繁、とという、Aー 等） | 直接 TTS 方針として許容。改善が必要になったらプロンプト・DPI・モデル更新で対応 |
| 図中テキストの読み上げ | 許容仕様。問題が大きい場合は将来レイアウト解析を追加 |
| 見開き分割で読み順が乱れる | 組方向で右→左 / 左→右を決定。実本で確認し、必要なら設定で分割無効化を将来追加 |
| 組方向の自動判定を誤る | `M0_WRITING_DIRECTION` で上書きできる（analyze 実行時に反映）。判定不能時は ja = 縦書きでフォールバック |
| Ollama / モデルの非互換（llama3.2-vision の mllama 非対応のような事例） | doctor で Ollama と glm-ocr の存在を確認。モデルは `.env` で固定 |
| 全ページ OCR による処理時間増 | ページ単位キャッシュと `serve` のオンデマンド処理で緩和 |
| 空ページでプレイヤーが停止 | 明示エラーを返し、次のページへ進める既存 UI で対応 |

## 12. 承認記録

- 2026-12-11: ユーザーが再設計を承認
  - 整形ステップ廃止（直接 TTS）
  - 見開き左右分割は維持
  - モデル切替 UI は削除
  - 実装アプローチは案 A（既存パイプラインの置換）
- 2026-12-11: 実装完了後、設計書・実装計画をコミットして main へマージする方針に変更
- 2026-12-11: 組方向の指摘を反映（日本語でも横書きは左→右。判定は言語ではなく組方向で行う）
