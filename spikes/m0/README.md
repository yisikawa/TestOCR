# M0 スパイク（GPT-SoVITS + TypeScript）

横書き日本語の実本 1 冊を「rclone 取得 → MuPDF.js 解析 → Document AI OCR → TypeScript テキスト処理 → GPT-SoVITS 音声化 → Fastify プレイヤー → iPhone 再生」まで通す使い捨てスパイクです。本番構成（`backend/` / `frontend/`）は M1 で作り直します。

## 前提

- Windows 11 / Node.js 24 LTS / npm
- rclone（PATH に無い場合はフルパス指定）
- ffmpeg / ffprobe
- GPT-SoVITS v2 の API サーバー（既定 `http://127.0.0.1:9880`）
- Google Cloud Document AI のプロジェクト・ロケーション・プロセッサ ID

## セットアップ

```powershell
cd spikes/m0
npm install
Copy-Item .env.example .env
# .env を編集し、GOOGLE_APPLICATION_CREDENTIALS のサービスアカウント JSON を置く
```

`data/`、`.env`、資格情報 JSON はコミットしません。データと参照音声はリポジトリ直下の `data/` に置くため、`.env.example` は `spikes/m0` からの相対パス（`../data/m0`、`../data/voices/ref_ja.wav`）を指定しています。

## M0 ワークフロー

以下のコマンドはすべて `spikes/m0` から実行します。初回は `.env.example` を `.env` にコピーし、環境に合わせて次の 3 つのパスを確認してください。

- `M0_DATA_DIR=../data/m0` — 中間成果物の保存先
- `M0_GPT_SOVITS_REFERENCE_WAV=../data/voices/ref_ja.wav` — 参照音声
- `GOOGLE_APPLICATION_CREDENTIALS=../data/m0/sa.json` — Document AI のサービスアカウント JSON

```powershell
cd spikes/m0
Copy-Item .env.example .env
# .env を編集する（上記 3 つのパスと Document AI のプロジェクト/プロセッサ ID）

npx tsx src/cli.ts doctor
npx tsx src/cli.ts list --query "本のタイトル"
npx tsx src/cli.ts fetch --path "Books/本.pdf" --slug m0-book
npx tsx src/cli.ts analyze --slug m0-book
npx tsx src/cli.ts ocr --slug m0-book --pages 1-20 --lang ja --force
npx tsx src/cli.ts text --slug m0-book --lang ja
npx tsx src/cli.ts tts --slug m0-book --chapter 0
npx tsx src/cli.ts serve --slug m0-book --port 8000
```

## コマンド

```powershell
npm test        # Vitest
npm run build   # 型検査（tsc --noEmit）
npx tsx src/cli.ts doctor   # 外部ツール・資格情報・GPT-SoVITS の疎通確認
```

## 構成

```text
src/config.ts   # 環境変数の読み込み（M0Config）
src/db.ts       # Drizzle ORM + better-sqlite3 のスモークテスト用テーブル
src/drive.ts    # rclone による PDF 一覧・ダウンロード・サイズ/MD5 検証
src/pdf.ts      # MuPDF.js による PDF 解析（テキスト層・画像被覆・見開き・TOC）と JPEG 描画
src/doctor.ts   # rclone / ffmpeg / ffprobe / 資格情報 / Document AI / GPT-SoVITS の確認
src/cli.ts      # CLI エントリポイント（doctor / list / fetch / analyze / ocr / text / tts / serve）
tests/          # Vitest
```

中間成果物は `data/m0/<slug>/` 配下の JSON と音声ファイルに保存します。

## Drive ソース

PDF の取得には rclone を使います。

- `M0_GDRIVE_REMOTE`: rclone のリモート名（既定 `gdrive:`）
- `M0_GDRIVE_ROOT`: リモート内のルートフォルダ（既定 `Books`）

`gdrive` リモートは `rclone config` で作成し、`scope = drive.readonly` を指定してください（本スパイクは読み取りのみです）。

```powershell
rclone listremotes
rclone lsd gdrive:Books
```

## MuPDF.js API メモ（mupdf 1.28.6 実測）

- `Document.openDocument(buffer, "application/pdf")` は `Document` を返し、`loadPage(index)` は `Page | PDFPage`。`setPageBox` は `PDFPage` にのみあるため、PDF では `PDFPage` として扱う。
- `Page.toStructuredText("preserve-images")` の `asJSON()` は `{ blocks: [{ type: "text" | "image", bbox: { x, y, w, h }, lines: [{ text }] }] }` を返す。画像被覆率は image ブロックの bbox 面積から算出する。
- `PDFPage.setPageBox("CropBox", [x0, y0, x1, y1])` の変更は、既定で CropBox を使う `toPixmap` に反映される。見開き半分は CropBox を左右に変更して描画し、最後に元の bounds へ戻す。
- `Pixmap.asJPEG(quality)` は `Uint8Array` を返す。描画は `toPixmap(Matrix.scale(dpi / 72, dpi / 72), ColorSpace.DeviceRGB, false)`。
- `Document.loadOutline()` の要素は `{ title?, uri?, open, down?, page? }` で、`level` フィールドは無い。階層は `down` にネストされるため、文書順に再帰的に平坦化して `level`（1 始まり）を付与する。
- `loadOutline()` の `page` は 0 始まり（実測: 3 ページ目を指す Dest が `page: 2`、`uri` は `#page=3`）。`PdfInfo.toc` では +1 して 1 始まりに変換する。
