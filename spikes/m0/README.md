# M0 スパイク（GPT-SoVITS + TypeScript）

横書き日本語の実本 1 冊を「rclone 取得 → MuPDF.js 解析 → Document AI OCR → ローカル Ollama によるテキスト整形 → GPT-SoVITS 音声化 → Fastify プレイヤー → iPhone 再生」まで通す使い捨てスパイクです。本番構成（`backend/` / `frontend/`）は M1 で作り直します。

## 前提

- Windows 11 / Node.js 24 LTS / npm
- rclone（PATH に無い場合はフルパス指定）
- ffmpeg / ffprobe
- GPT-SoVITS v2 の API サーバー（既定 `http://127.0.0.1:9880`）
- Ollama（既定 `http://127.0.0.1:11434`、モデル `qwen2.5:14b`。7B は日本語を簡体字に変えることがあるため使いません）
- Google Cloud Document AI のプロジェクト・ロケーション・プロセッサ ID
- Caddy 2.x（HTTPS 配信。実測 `v2.11.9`）
- mkcert の開発 CA を信頼済みの iPhone（証明書プロファイルの追加インストールは不要）

## セットアップ

```powershell
cd spikes/m0
npm install
Copy-Item .env.example .env
# .env を編集し、GOOGLE_APPLICATION_CREDENTIALS のサービスアカウント JSON を置く
```

`data/`、`.env`、資格情報 JSON、証明書の秘密鍵はコミットしません。データと参照音声はリポジトリ直下の `data/` に置くため、`.env.example` は `spikes/m0` から実行する前提の相対パス（`../../data/m0`、`../../data/voices/ref_ja.wav`）を指定しています。

### 参照音声の配置

`smart_speaker_ts` の参照音声をリポジトリ直下の `data/voices/` にコピーします（`data/` は `.gitignore` 済みでコミットされません）。

```powershell
# リポジトリルートで実行
New-Item -ItemType Directory -Force data/voices | Out-Null
Copy-Item "D:/LLMProjects/smart_speaker_ts/assets/voices/ref_ja.wav" "data/voices/ref_ja.wav"
```

`spikes/m0` から見たパスは `../../data/voices/ref_ja.wav` です。`.env` の `M0_GPT_SOVITS_REFERENCE_TEXT` には、この音声に対応するプロンプト文（既定は「こんにちは。私は音声アシスタントです。今日も元気に会話しましょう。」）を設定してください。参照音声の SHA-256 は `3d7984bdf2e5d821af920a7176a60a4e8ad08e32d876cd7577b32f851938ddd2` です。

## M0 ワークフロー

以下のコマンドはすべて `spikes/m0` から実行します。初回は `.env.example` を `.env` にコピーし、環境に合わせて次の 3 つのパスを確認してください。

- `M0_DATA_DIR=../../data/m0` — 中間成果物の保存先
- `M0_GPT_SOVITS_REFERENCE_WAV=../../data/voices/ref_ja.wav` — 参照音声
- `GOOGLE_APPLICATION_CREDENTIALS=../../data/m0/sa.json` — Document AI のサービスアカウント JSON

```powershell
cd spikes/m0
Copy-Item .env.example .env
# .env を編集する（上記 3 つのパスと Document AI のプロジェクト/プロセッサ ID）

npx tsx src/cli.ts doctor
npx tsx src/cli.ts list --query "本のタイトル"
npx tsx src/cli.ts fetch --path "Books/本.pdf" --slug m0-book
npx tsx src/cli.ts analyze --slug m0-book
npx tsx src/cli.ts ocr --slug m0-book --pages 1-20 --lang ja --force
npx tsx src/cli.ts text --slug m0-book --page 9
npx tsx src/cli.ts tts --slug m0-book --page 9
npx tsx src/cli.ts serve --slug m0-book --port 8001
```

> `text` / `tts` は指定した 1 ページだけを処理する手動コマンドです。`serve` はプレイヤーから要求されたページをその場で整形・音声化するため、通常は `serve` だけでも再生できます。全ページを一括処理するコマンドはありません。

> ポート 8000 は別プロセスが使用中のため、M0 では `8001` を使います（Caddy の `reverse_proxy` も `127.0.0.1:8001` を指します）。

### テキスト整形（ローカル Ollama）

`text --page <pageNo>` は、指定した 1 ページの生テキストだけをローカルの Ollama（`/api/generate`）に送り、読みやすい文章へ整形します。全ページを一括処理するパスはありません。テキストが外部サービスへ送信されることはありません。設定は次の環境変数です。

- `M0_OLLAMA_ENDPOINT` — Ollama のエンドポイント（既定 `http://127.0.0.1:11434`）
- `M0_OLLAMA_MODEL` — 使用するモデル（既定 `qwen2.5:14b`）
- `M0_OLLAMA_TIMEOUT_MS` — 1 ページあたりのタイムアウト（既定 `300000`）

```powershell
ollama list   # qwen2.5:14b があることを確認
```

> 7B モデルは日本語の漢字を簡体字（例: `大规模`）に変えたり、カタカナをローマ字（例: `tema`）に変えたりすることがあります。プロンプトで言語保持を明示しても 7B では抑えきれないため、既定を 14B にしています。

`text.json` はページ単位のキャッシュで、`{ title, totalPages, pages: [{ pageNo, text, sentences }] }` を持ちます。整形済みのページだけが追加・更新され、`title` は PDF のファイル名（拡張子なし）、`totalPages` は PDF の総ページ数です。

## 音声とプレイヤー（オンデマンド）

`tts --page <pageNo>` は `text.json` のそのページの文だけを GPT-SoVITS で音声化し、`audio/chapter_<pageNo>.mp3` と `timings/chapter_<pageNo>.json` を書き出します。`serve` は次の API を提供します。

- `GET /api/book` — 本の `title` と `totalPages`
- `POST /api/pages/<pageNo>/prepare` — そのページを必要なら Ollama で整形し、必要なら GPT-SoVITS で音声化して、`{ pageNo, audioUrl, durationMs, sentences }` を返す
- `GET /api/settings` — 現在の設定 `{ ollamaModel }`
- `POST /api/settings` — `{ ollamaModel }` を保存する（プレイヤーの設定メニューを閉じたときに呼ばれる）
- `GET /api/models` — Ollama にインストール済みのモデル一覧 `{ models }`（埋め込み専用モデルは除外）

プレイヤーは本のタイトルを見出しに表示し、`Page N / totalPages` の進捗でページを前後に移動できます。ページを開くと `準備中…` の後にそのページの整形・音声化が行われて再生されます。整形結果は `text.json`、音声とタイミングは `audio/` と `timings/` にキャッシュされるため、同じページを再度開いても Ollama と GPT-SoVITS は実行されません。ページの再生が終わると次のページへ自動で進みます。

右上の **☰（設定）** を開くと Ollama のモデルを選択できます。選択はメニューを閉じたときに `POST /api/settings` で保存され、book ディレクトリの `settings.json` に残ります。切り替えは**次に準備するページ**から反映され、すでに整形済みのページは再生成されません。モデル一覧が取得できない場合（Ollama 停止中など）は、現在のモデルだけが表示されます。

## コマンド

```powershell
npm test        # Vitest
npm run build   # 型検査（tsc --noEmit）
npx tsx src/cli.ts doctor   # 外部ツール・資格情報・GPT-SoVITS の疎通確認
```

## HTTPS 配信（Caddy + mkcert）

M0 プレイヤーは LAN 上で HTTPS 配信し、iPhone の Safari から開きます。リポジトリルートの `Caddyfile` は既存の mkcert リーフ証明書を明示指定します。

- 証明書: `D:/LLMProjects/smart_speaker_ts/certs/server.crt`
- 秘密鍵: `D:/LLMProjects/smart_speaker_ts/certs/server.key`（このリポジトリの外。コミットしない）
- SAN: `DNS:localhost, DNS:DELL-10PRO, IP:127.0.0.1, IP:::1, IP:192.168.111.11`
- 発行者: mkcert development CA、有効期限: 2029-02-24

iPhone は mkcert の開発 CA を信頼済みのため、Caddy の内部 CA やルート証明書プロファイルのインストールは不要です。

### 1. ファイアウォール（管理者 PowerShell で手動実行）

TCP 3001 を LAN サブネットからのみ許可します。このリポジトリの自動化では実行していません。

```powershell
New-NetFirewallRule -DisplayName "M0 Caddy HTTPS" -Direction Inbound -Protocol TCP -LocalPort 3001 -RemoteAddress 192.168.111.0/24 -Action Allow -Profile Any
```

### 2. プレイヤーと Caddy の起動

PowerShell 1（リポジトリルートから）:

```powershell
cd spikes/m0
npx tsx src/cli.ts serve --slug m0-book --port 8001
```

PowerShell 2（リポジトリルートから）:

```powershell
caddy run --config Caddyfile --adapter caddyfile
```

起動前に設定だけを検証する場合:

```powershell
caddy validate --config Caddyfile --adapter caddyfile
```

### 3. 動作確認と iPhone への追加

PC または iPhone の Safari で `https://192.168.111.11:3001/health` を開き、`{"status":"ok"}` が返ることを確認します。続いて `https://192.168.111.11:3001/` を開き、共有 → 「ホーム画面に追加」でホーム画面に追加します（M0 には manifest / service worker はありません）。

## 構成

```text
src/config.ts   # 環境変数の読み込み（M0Config）
src/db.ts       # Drizzle ORM + better-sqlite3 のスモークテスト用テーブル
src/drive.ts    # rclone による PDF 一覧・ダウンロード・サイズ/MD5 検証
src/pdf.ts      # MuPDF.js による PDF 解析（テキスト層・画像被覆・見開き・TOC）と JPEG 描画
src/llm.ts      # ローカル Ollama によるページ整形（テキストは外部送信しない）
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
