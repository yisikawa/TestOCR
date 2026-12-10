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

`data/`、`.env`、資格情報 JSON はコミットしません。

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
src/doctor.ts   # rclone / ffmpeg / ffprobe / 資格情報 / Document AI / GPT-SoVITS の確認
src/cli.ts      # CLI エントリポイント（現時点では doctor のみ）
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
