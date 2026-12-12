# M0 スパイク（GPT-SoVITS + TypeScript）

日本語の実本 1 冊を「rclone 取得 → MuPDF.js 解析 → ローカル Ollama（glm-ocr）による OCR → 文分割 → GPT-SoVITS 音声化 → Fastify プレイヤー → iPhone 再生」まで通す M0 スパイクです。2026-12-12 の決定で M1（認証・DB・ジョブキュー・React UI 等を備えた本番アプリへの作り直し）は不要となり、バックエンド仕様は決定済みです。リポジトリは `backend/`（バックエンド）と `frontend/`（プレイヤー）に整理済みで、ハンバーガーメニュー・Google Drive のフォルダ閲覧・検索・本選択は実装済みです。Screen Wake Lock（画面スリープ防止）と音声エラー時の再試行が未実装のフォローアップです。

## 前提

- Windows 11 / Node.js 24 LTS / npm
- rclone（PATH に無い場合はフルパス指定）
- ffmpeg / ffprobe
- GPT-SoVITS v2 の API サーバー（既定 `http://127.0.0.1:9880`）
- Ollama（既定 `http://127.0.0.1:11434`、OCR モデル `glm-ocr`）
- mkcert のリーフ証明書（HTTPS 配信。Fastify が直接読み込む）
- mkcert の開発 CA を信頼済みの iPhone（証明書プロファイルの追加インストールは不要）

## セットアップ

```powershell
cd backend
npm install
Copy-Item .env.example .env
cd ..\frontend
npm install
ollama pull glm-ocr
# .env を編集する（必要ならパスを環境に合わせる）
```

`start.bat` は frontend の `npm install`（未実施時）と `npm run build` を自動実行します。

`data/`、`.env`、証明書の秘密鍵はコミットしません。データと参照音声はリポジトリ直下の `data/` に置くため、`.env.example` は `backend` から実行する前提の相対パス（`../data/m0`、`../data/voices/ref_ja.wav`）を指定しています。

### 参照音声の配置

`smart_speaker_ts` の参照音声をリポジトリ直下の `data/voices/` にコピーします（`data/` は `.gitignore` 済みでコミットされません）。

```powershell
# リポジトリルートで実行
New-Item -ItemType Directory -Force data/voices | Out-Null
Copy-Item "D:/LLMProjects/smart_speaker_ts/assets/voices/ref_ja.wav" "data/voices/ref_ja.wav"
```

`backend` から見たパスは `../data/voices/ref_ja.wav` です。`.env` の `M0_GPT_SOVITS_REFERENCE_TEXT` には、この音声に対応するプロンプト文（既定は「こんにちは。私は音声アシスタントです。今日も元気に会話しましょう。」）を設定してください。参照音声の SHA-256 は `3d7984bdf2e5d821af920a7176a60a4e8ad08e32d876cd7577b32f851938ddd2` です。

## M0 ワークフロー

以下のコマンドはすべて `backend` から実行します。初回は `.env.example` を `.env` にコピーし、環境に合わせて次の 2 つのパスを確認してください。

- `M0_DATA_DIR=../data/m0` — 中間成果物の保存先
- `M0_GPT_SOVITS_REFERENCE_WAV=../data/voices/ref_ja.wav` — 参照音声

```powershell
cd backend
Copy-Item .env.example .env
# .env を編集する（上記 2 つのパス）

npx tsx src/cli.ts doctor
npx tsx src/cli.ts list --query "本のタイトル"
npx tsx src/cli.ts fetch --path "Books/本.pdf" --slug m0-book
npx tsx src/cli.ts analyze --slug m0-book
npx tsx src/cli.ts ocr --slug m0-book --pages 1-20 --force
npx tsx src/cli.ts text --slug m0-book --page 9
npx tsx src/cli.ts tts --slug m0-book --page 9
npx tsx src/cli.ts serve --slug m0-book --port 8001
```

> `text` / `tts` は指定した 1 ページだけを処理する手動コマンドです。`serve` はプレイヤーから要求されたページをその場で OCR・音声化するため、通常は `serve` だけでも再生できます。`ocr` は `--pages` 省略で全ページを処理します（`text` / `tts` は1ページずつ）。

> ローカル HTTP は 8001、LAN 向け HTTPS は 3001 を使います（HTTPS は Fastify が mkcert 証明書で直接配信します）。

### OCR と文分割（ローカル Ollama）

`ocr --pages <pages>` は、PDF のページを画像化し、ローカルの Ollama（`/api/generate`）へ送って `src/ocr.ts` の `GlmOcrEngine` で OCR します。ページ画像と OCR 結果が外部サービスへ送信されることはありません。見開きページ（`pages.json` の `isSpread`）は組方向に合わせて左右 2 枚に分割して OCR し、`ocr/p<page>_0.json.gz`（先に読む側）と `p<page>_1.json.gz`（後に読む側）に保存します。OCR 結果には使用したエンジン名（`glm-ocr`）も記録され、別エンジンのキャッシュは再生成されます。

`text --page <pageNo>` は OCR 結果を読み、`src/text.ts` で段落・文に分割して `text.json` に保存します。日本語は句点や括弧の対応を考慮して文に分割し、英語は略語を考慮して分割します。長すぎる文は TTS 用に分割されます。全ページを一括処理するパスはありません。設定は次の環境変数です。

- `M0_OLLAMA_ENDPOINT` — Ollama のエンドポイント（既定 `http://127.0.0.1:11434`）
- `M0_OCR_MODEL` — OCR モデル（既定 `glm-ocr`）
- `M0_OCR_NUM_CTX` — コンテキスト長（既定 `16384`）
- `M0_OCR_TIMEOUT_MS` — 1 リクエストあたりのタイムアウト（既定 `300000`）
- `M0_WRITING_DIRECTION` — `auto` | `vertical` | `horizontal`（既定 `auto`）。見開きの分割順を決める組方向です。

> **移行メモ**: 旧バージョンの `pages.json`（`analysisFingerprint` なし）や、旧形式の OCR キャッシュ（フィンガープリントなし）は、次回の `serve` / `ocr` / `text` / `tts` 実行時に自動で再解析・再 OCR されます。手動で `analyze` や `ocr --force` を実行する必要はありません。`M0_OCR_MODEL` や `M0_WRITING_DIRECTION` を変更した場合も、フィンガープリントの不一致により OCR キャッシュは自動で再生成されます。

```powershell
ollama pull glm-ocr
ollama list   # glm-ocr があることを確認
```

`text.json` はページ単位のキャッシュで、`{ title, totalPages, pages: [{ pageNo, text, sentences }] }` を持ちます。処理済みのページだけが追加・更新され、`title` は PDF のファイル名（拡張子なし）、`totalPages` は PDF の総ページ数です。

## 音声とプレイヤー（オンデマンド）

`tts --page <pageNo>` は `text.json` のそのページの文だけを GPT-SoVITS で音声化し、`audio/chapter_<pageNo>.mp3` と `timings/chapter_<pageNo>.json` を書き出します。`serve` は次の API を提供します。

- `GET /api/book` — 現在の本 `{slug, title, totalPages, path}`。`path` は `drive.json` の Drive パスで、ない場合は省略されます
- `GET /api/drive/folders?path=<folder>` — 指定フォルダ直下のサブフォルダを `{path, parent, folders:[{name, path}]}` で返します。`path` 未指定または空文字は Drive ルートで、応答は `path: ""` / `parent: null` / ルート直下の `folders` です。`parent` が `null` なのはルートのみで、Drive 直下のフォルダの親は `""` です。パスは `/` 区切りに正規化（前後スラッシュ・連続スラッシュ・`.` の除去）し、`..` セグメントを含む場合は 400、rclone 失敗は 500 です。フォルダツリーは初回に Drive 全体を1回走査して `data/m0/drive-folders.json` に保存し（有効期限7日）、以降は保存データから返します。`refresh=1`（または `true`）を付けると再走査します
- `GET /api/drive/search?q=<query>&folder=<folder>` — 指定フォルダ以下の PDF を rclone で列挙し、パス（ファイル名を含む）の部分一致で絞ります。`folder` は省略すると `M0_GDRIVE_ROOT` 配下、空文字（`folder=`）は Drive 全体、`..` セグメントを含む場合は 400 です。`{files:[{path,name,size,modifiedAt,slug}]}` を最大50件返し、0件は `{"files":[]}` です。`slug` は `slugForFile`（ファイル名の基底 + パスの SHA-1 先頭8桁）で計算されます
- `POST /api/books/select` — `{path}` を受け、rclone で取得・サイズ/MD5 検証・`drive.json` 保存・PDF 解析まで同期実行して現在の本を切り替え、`{slug,path,title,totalPages}` を返します（パス欠落 400、未発見 404、失敗 500）。検証対象は指定パスの親フォルダのみで、`M0_GDRIVE_ROOT` 外の Drive パスも選択できます。フロントエンドのタイムアウトは 180 秒です
- `POST /api/pages/<pageNo>/prepare` — そのページを必要なら OCR・文分割し、必要なら GPT-SoVITS で音声化して、`{ pageNo, audioUrl, durationMs, sentences, images }` を返す
  - `images` — ページ半分の画像 URL（`part` 0/1。非見開きは1件）。`part` 0 は読書順で先に読む側（縦書きは右半分、横書きは左半分）、`part` 1 はもう一方の半分です。非見開きページは `part` 0 のみです。
  - `sentences[].part` — その文を読み上げている半分（算出できない場合は省略）
- `GET /api/pages/<pageNo>/image/<part>` — ページ半分の JPEG（part は 0 または 1）

> **移行メモ（ページ画像）**: 見開き半分の修正前に描画された `tmp/p*.jpg`（サイドカーの `p*.meta.json` がない、またはフィンガープリントが古い画像）は、`serve` 起動時の GC と `prepare` 時の検証で自動的に削除・再描画されます。手動で `tmp/p*.jpg` を消す必要はありません。

プレイヤーのヘッダーは左に ☰ メニュー、中央に本のタイトル、右に `Page N / totalPages`（半ページは `（1/2）` を併記）を表示し、その進捗でページを前後に移動できます。前へ / 次へ は見開きの半ページ単位で移動し、端では前後のページへ進みます（前ページへ戻るときは最後の半ページから）。ページ画像を大きく表示し、読み上げ中の半分に切り替わります。ページを開くと `準備中…` の後にそのページの OCR・音声化が行われて再生されます。テキストは `text.json`、音声とタイミングは `audio/` と `timings/` にキャッシュされるため、同じページを再度開いても OCR・TTS の再生成は行われません（Ollama の `/api/tags` によるダイジェスト確認は毎回行います）。ページの再生が終わると次のページへ自動で進みます。

### メニューと本の選択

プレイヤー左上の ☰ でメニューを開きます。

1. 「本を選ぶ」で Library 画面を開く（初期表示は Drive ルート）
2. 「検索フォルダ」のサブフォルダをタップして下へ移動し、「上へ」で親フォルダへ戻ります。現在のパスは「検索フォルダ: Drive / Doc / 2024books」のように表示されます。フォルダ移動時は検索語・結果・エラーがクリアされます。「更新」を押すとフォルダツリーをDriveから再取得します
3. 検索欄にファイル名の一部を入力（300ms のデバウンスで自動実行。Enter または「検索」でも実行）。検索は現在の検索フォルダ以下が対象です
4. 結果（ファイル名・サイズ・更新日）から本をタップ。現在の本は「再生中」と表示され、選択できません
5. 確認ダイアログで「この本を選ぶ」を押すと、サーバーが rclone 取得・解析を実行します。完了すると Player に戻り、その本の保存位置から再生します（初めての本はページ1）

フォルダ一覧の取得中は「フォルダを読み込み中…」、失敗時はエラーと「再試行」、サブフォルダが0件のときは「サブフォルダはありません」を表示します。初回はDrive全体のフォルダ走査のため時間がかかることがあります（保存後は高速）。フォルダの取得に失敗しても、現在のフォルダで検索は可能です。

メニューでは表示設定（文字サイズ・画像の高さ・テキスト表示）と自動次ページ送り（既定 ON）を変更でき、本の情報を確認できます。設定は `m0:settings`、本ごとの再生位置は `m0:progress:<slug>`、速度は `m0:speed` に保存されます。旧形式の `m0` は現在の本の slug が判明した時点で自動移行されます。Screen Wake Lock（画面スリープ防止）と音声エラー時の再試行は未実装のフォローアップです。

Library の検索は現在の検索フォルダ以下を対象にします（初期の Drive ルートでは Drive 全体）。API を直接使う場合、`folder` 省略時は `M0_GDRIVE_ROOT` 配下、`folder` 空文字は Drive 全体です。本選択は `POST /api/books/select` でサーバーの現在本を切り替えます（`M0_GDRIVE_ROOT` 外の本も選択できます）。サーバー起動中は再読み込み後も `GET /api/book` がその本を返します（サーバーを再起動すると `serve --slug` で指定した本に戻ります）。

### キャッシュの無効化と起動時 GC

`pages.json` / `tmp/` / `ocr/` / `text.json` / `audio/` / `timings/` / `tts_cache/` は、入力から計算したフィンガープリントで検証されます。

- 入力（PDF・組方向・スプレッド閾値・OCR DPI・JPEG 品質・OCR モデルのダイジェスト・文分割・音声設定・参照音声など）を変えると、OCR・画像・テキスト・音声が自動で削除・再生成されます。手動でのキャッシュ削除は不要です。
- `--force` はフィンガープリントを無視した強制再生成です（`ocr --force`）。
- フィンガープリントに含まれないロジックを変更した場合は、バージョン定数（解析・描画・OCR プロンプト・文分割・TTS）を上げてください。該当するキャッシュが再生成されます。
- 画像・音声の URL には `?v=<fingerprint の先頭8桁>` が付きます。再生成で URL が変わるため、ブラウザキャッシュから古いファイルが再生されることはありません。
- `prepare` は毎回 Ollama の `/api/tags` を呼び、OCR モデルのダイジェストを確認します。Ollama が停止している場合、ダイジェストは `"unavailable"` になり、既存の OCR キャッシュを使って再生を継続します（再 OCR は行いません）。
- `serve` は起動時に GC を実行し、無効になったページ画像・OCR・`tts_cache` のエントリと、総ページ数を超える `audio/chapter_<n>.mp3` / `timings/chapter_<n>.json` を削除します。Ollama が停止していてダイジェストを取得できない場合、OCR キャッシュの GC はスキップします。`tmp/model-compare/`、`audio/chapter_0.mp3`、`audio/_silence_<pause>_<rate>_<ch>.wav` などページ以外のファイルは削除しません。

## コマンド

### backend

```powershell
cd backend
npm test        # Vitest
npm run build   # 型検査（tsc --noEmit）
npx tsx src/cli.ts doctor   # 外部ツール・Ollama（glm-ocr）・GPT-SoVITS の疎通確認
```

### frontend

```powershell
cd frontend
npm test        # プレイヤーのロジックテスト（Vitest）
npm run build   # tsc --noEmit + vite build → frontend/dist
npm run dev     # Vite dev server。 /api・/audio・/health は https://127.0.0.1:3001 にプロキシ
```

## HTTPS 配信（Fastify + mkcert）

M0 プレイヤーは LAN 上で HTTPS 配信し、iPhone の Safari から開きます。Fastify が mkcert のリーフ証明書を直接読み込み、3001 番ポートで待ち受けます（Caddy は不要）。

- 証明書: `D:/LLMProjects/smart_speaker_ts/certs/server.crt`
- 秘密鍵: `D:/LLMProjects/smart_speaker_ts/certs/server.key`（このリポジトリの外。コミットしない）
- SAN: `DNS:localhost, DNS:DELL-10PRO, IP:127.0.0.1, IP:::1, IP:192.168.111.11`
- 発行者: mkcert development CA、有効期限: 2029-02-24
- 環境変数: `M0_TLS_CERT` / `M0_TLS_KEY`（両方設定で HTTPS、未設定で HTTP `127.0.0.1:8001`）、`M0_SERVE_HOST`（HTTPS 時のバインド先。既定 `0.0.0.0`）

iPhone は mkcert の開発 CA を信頼済みのため、追加の CA インストールは不要です。

### 1. ファイアウォール（管理者 PowerShell で手動実行）

TCP 3001 を LAN サブネットからのみ許可します。このリポジトリの自動化では実行していません。

```powershell
New-NetFirewallRule -DisplayName "M0 Player HTTPS" -Direction Inbound -Protocol TCP -LocalPort 3001 -RemoteAddress 192.168.111.0/24 -Action Allow -Profile Any
```

### 2. プレイヤーの起動（HTTPS）

```powershell
cd backend
$env:M0_TLS_CERT = "D:/LLMProjects/smart_speaker_ts/certs/server.crt"
$env:M0_TLS_KEY  = "D:/LLMProjects/smart_speaker_ts/certs/server.key"
$env:M0_SERVE_HOST = "0.0.0.0"
npx tsx src/cli.ts serve --slug m0-book --port 3001
```

リポジトリルートの `start.bat` を使う場合は、この設定と起動をまとめて行います（Caddy の起動は不要）。停止は同じ場所の `quit.bat` で、Player / GPT-SoVITS をまとめて停止できます（Ollama は停止しません）。手動で `serve` する場合は、事前に `cd frontend; npm run build` で `frontend/dist` を生成してください。`start.bat` はこのビルドを自動実行します。

### 3. 動作確認と iPhone への追加

PC または iPhone の Safari で `https://192.168.111.11:3001/health` を開き、`{"status":"ok"}` が返ることを確認します。続いて `https://192.168.111.11:3001/` を開き、共有 → 「ホーム画面に追加」でホーム画面に追加します（manifest は追加済み。サービスワーカーは未実装）。

## 構成

```text
backend/
  src/config.ts   # 環境変数の読み込み（M0Config）
  src/db.ts       # Drizzle ORM + better-sqlite3 のスモークテスト用テーブル
  src/drive.ts    # rclone による PDF 一覧・ダウンロード・サイズ/MD5 検証
  src/pdf.ts      # MuPDF.js による PDF 解析（組方向・見開き・TOC）と JPEG 描画
  src/ocr.ts      # ローカル Ollama の glm-ocr によるページ OCR と結果の gzip キャッシュ
  src/text.ts     # OCR テキストの文分割（日本語/英語）と text.json の状態管理
  src/doctor.ts   # rclone / ffmpeg / ffprobe / Ollama（ocr-model）/ GPT-SoVITS の確認
  src/cli.ts      # CLI エントリポイント（doctor / list / fetch / analyze / ocr / text / tts / serve）
  tests/          # Vitest
frontend/
  index.html      # Vite エントリ
  src/            # React プレイヤー（App.tsx / components/ / hooks/ / lib/ / player.ts）
  public/         # manifest.json（PWA）
  dist/           # ビルド成果物（Fastify が静的配信。.gitignore 済み）
```

バックエンドは `frontend/dist` を静的配信します。`start.bat` がビルドを自動実行します。中間成果物は `data/m0/<slug>/` 配下の JSON と音声ファイルに保存します。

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
- `Page.toStructuredText("preserve-images")` の `asJSON()` は `{ blocks: [{ type: "text" | "image", bbox: { x, y, w, h }, lines: [{ text, wmode }] }] }` を返す。`wmode === 1` の行を縦書き、それ以外を横書きとして文字数を数え、組方向を判定する。
- `PDFPage.setPageBox("CropBox", [x0, y0, x1, y1])` の変更は、既定で CropBox を使う `toPixmap` に反映される。ただし rect は現在のページ座標系で解釈されるため、同じページに 2 回目以降に設定すると直前の CropBox を基準にした座標になる。見開き半分はページを開き直してから CropBox を設定して描画する。
- `Pixmap.asJPEG(quality)` は `Uint8Array` を返す。描画は `toPixmap(Matrix.scale(dpi / 72, dpi / 72), ColorSpace.DeviceRGB, false)`。
- `Document.loadOutline()` の要素は `{ title?, uri?, open, down?, page? }` で、`level` フィールドは無い。階層は `down` にネストされるため、文書順に再帰的に平坦化して `level`（1 始まり）を付与する。
- `loadOutline()` の `page` は 0 始まり（実測: 3 ページ目を指す Dest が `page: 2`、`uri` は `#page=3`）。`PdfInfo.toc` では +1 して 1 始まりに変換する。
