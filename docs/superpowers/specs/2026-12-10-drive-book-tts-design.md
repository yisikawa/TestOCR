# Google Drive の本を OCR してスマホで聴く PWA — 設計書

> **Superseded（2026-12-10）:** この設計は [設計書 v2（GPT-SoVITS + TypeScript）](2026-12-10-drive-book-tts-gpt-sovits-ts-design.md) に置き換えられた。以下は履歴として残す。

- 日付: 2026-12-10
- 状態: **確定（2026-12-10 承認）**
- 対象ディレクトリ: `d:\LLMprojects\TestOCR`
- 方式: **C. 自宅 PC 上の Web アプリ（PWA）**
- スタック: **バックエンド Python 3.11+ / フロントエンド TypeScript + React**
- 想定スマホ: **iPhone**（M0 で実機検証）
- M0 の検証本: **横書き日本語の実本 1 冊**
- 今回は設計のみ。コードの実装は行わない。

---

## 0. 結論

Google Drive 上の PDF をファイル名で検索し、テキスト層がなければページ単位で OCR し、章・文単位に整形して TTS 音声を生成する。スマホからは既存 VPN 経由で自宅 PC 上の PWA にアクセスし、検索・取り込み・再生・続きから再生・オフライン保存までを一画面で行う。

- Drive アクセス: `rclone`（読み取り専用スコープ）
- PDF 解析: PyMuPDF
- OCR: **Google Document AI を既定**（月 1,000 ページまで無料、超過は従量課金）。NDLOCR / Tesseract を差し替え可能なアダプタとして用意
- TTS: **edge-tts を既定**、Google Cloud TTS を差し替え可能なアダプタとして用意
- 音声: 文単位で生成・キャッシュし、ffmpeg で章単位に結合。文ごとのタイミングを保存
- 保存: SQLite + ローカルファイル
- 配信: FastAPI + ビルド済み SPA、Caddy（内部 TLS）。VPN は既存の WireGuard を使う
- 認証: VPN + アプリパスワード（セッション Cookie）
- 課金: **Google AI Plus は Document AI の課金には使えない**（別会計）。Document AI の月 1,000 ページ無料枠で M0 と初期運用を賄う
- 実装規模の目安: M0 スパイク 1〜2 日、MVP 1〜2 週間、仕上げ 1〜2 週間（個人開発）

**言語の結論**: TypeScript だけ、Python だけでなく、**Python（処理サーバー）+ TypeScript（PWA）の2言語構成**にする。理由は「6. スタック決定」に記載する。

---

## 1. 意図と背景

### 1.1 やりたいこと

- Google Drive に置いてある本（主に PDF、画像スキャンを含む）を探したい。
- 画像だけの PDF は OCR してテキストにしたい。言語は日本語または英語。
- スマホで読み上げを聴きたい。自宅 PC は常時起動可能で、VPN サーバーは設定済み。
- できれば「検索 → 取り込み → 再生」が一つの画面で完結してほしい。

### 1.2 なぜ作るか

既存アプリでも PDF の読み上げは可能だが、次の点を自分で制御したいため。

- 日本語縦書き・ルビ・柱・ノンブルなど、書籍スキャン特有の前処理を調整したい。
- 自分の Drive の本を、自分の好みの声・速度・章立てで聴きたい。
- 一度処理した本を、通信なしでも聴けるようにしたい。
- OCR 結果と音声をローカルに保持し、再処理や声の変更を自分で行いたい。

### 1.3 成功の定義

- 実際の本 1 冊を、検索からスマホ再生まで通せる。
- 画面ロック中も音声が止まらず、翌日には続きから再生できる。
- 横書き日本語のスキャンで、聴いて理解できる品質の読み上げになる（縦書きは M2 以降の拡張）。
- 処理済みの章は、再 OCR なしで声や速度を変えて聴き直せる。
- 自宅 PC と VPN の外に本の内容や認証情報が不用意に出ない。

---

## 2. ゴール / 非ゴール / アンチゴール

### 2.1 ゴール

1. Drive 内の PDF をファイル名・タイトルで検索できる。
2. 画像のみのページを検出し、ページ単位で OCR できる。
3. テキスト層があるページは OCR を省略し、コストと時間を節約できる。
4. OCR 結果から章と文を自動分割し、文単位のタイミング付き音声を生成できる。
5. スマホの PWA で、検索・取り込み・ジョブ進捗・再生・章送り・速度変更・スリープタイマー・続きから再生ができる。
6. 章音声をオフライン保存し、VPN が切れても再生できる。
7. 処理と音声をローカルにキャッシュし、再処理を最小化できる。
8. 音声エンジン・OCR エンジン・声を設定で差し替えられる。

### 2.2 非ゴール（今回作らない）

- 複数ユーザー、家族アカウント、権限管理。
- インターネットへの公開、ポートフォワーディング、独自ドメイン取得。
- ネイティブアプリ（iOS / Android）の配布。
- DRM 付き書籍の解除。暗号化 PDF はパスワード入力または対象外とする。
- Google Drive 全体の本文全文検索。未取り込み本の本文検索はしない。
- 完璧なルビ除去、完璧な縦書き OCR、翻訳。
- 音声のリアルタイムストリーミング生成（章単位の生成完了後に再生する）。
- 複数話者・効果音・BGM。

### 2.3 アンチゴール（技術的には動いても失敗とみなす）

- 本の内容が外部サービスに無断で送られることをユーザーが把握できない。
- 章分割が崩れて、1 章が数秒で終わる、または 1 章が 3 時間を超える。
- OCR の誤りをルビや柱として読み上げ、意味が通らない音声になる。
- スマホをロックすると音声が止まり、実用にならない。
- 再起動のたびに最初から OCR / TTS をやり直す。
- 処理の失敗理由が画面に出ず、ユーザーが待ち続ける。

---

## 3. 制約と前提

- ホスト: Windows 11 Home。自宅 PC は必要時に起動できる。Python 3.11.9 / Node.js / ffmpeg 8.0.1 は導入済み。rclone / Google Cloud SDK / Docker / Tesseract は未導入で、M0 前にセットアップする。GPU は GTX 1650 4GB。
- スマホ: 主対象は **iPhone**。M0 で iOS Safari / PWA のバックグラウンド再生を実機検証する。Android も動作対象だが、受け入れ検証は iPhone を優先する。
- ネットワーク: 既存 VPN は **WireGuard**（PC に WireGuard 導入済み、Tailscale なし）。Caddy の内部 TLS を既定とし、VPN 内でも HTTPS を終端する。
- M0 の検証本: **横書き日本語の実本 1 冊**。具体的なファイルは M0 開始時にユーザーが指定する。
- PWA の Service Worker とインストールには HTTPS が必須。VPN 内でも TLS を終端する。
- 単一ユーザー。同時に 1 冊を処理・再生する想定。
- 対象ファイルは PDF のみ。EPUB / CBZ / 画像フォルダは対象外。
- 本の言語は日本語または英語。日英混在は文単位で判定する。
- 個人利用の範囲。著作権法上の私的利用を前提とし、配布・共有機能は作らない。
- クラウド OCR / TTS を使う場合、ページ画像またはテキストが Google に送信される。設定でローカルエンジンに切り替えられるようにする。
- 外部 API の料金・利用規約は変わり得る。実装時に最新情報を確認する。
- 課金: Document AI は Google Cloud の従量課金で、**Google AI Plus とは別会計**。Google AI Plus は Document AI の支払いには使えない。Enterprise Document OCR には月 1,000 ページの無料枠がある。

---

## 4. 検討した方式と選択

| 方式 | 内容 | 長所 | 短所 | 判定 |
|---|---|---|---|---|
| A | Speechify / Voice Dream Reader など既存アプリに任せる | 開発不要、すぐ試せる | 日本語スキャンの精度・声・処理を制御できない。購読費 | 不採用 |
| B | PC で一括変換し、音声 / EPUB を Drive に戻す | 確実、オフライン、実装が小さい | 検索と再生が別アプリ。統合感がない | 不採用（処理部品は C に流用） |
| **C** | **自宅 PC 上の Web アプリ（PWA）** | **検索→再生が一画面。iPhone 主対象。ストア不要** | **PC 起動が必要。実装量は B の 2〜3 倍** | **採用** |
| D | クラウド常時稼働（Cloud Run + GCS） | どこでも聴ける | 月額、OAuth、セキュリティ、運用が過剰 | 不採用 |

C を採用する理由:

- ユーザーが「検索して、OCR して、スマホで読み上げ」を一つの流れとして求めている。
- VPN が設定済みで、自宅 PC への常時アクセス経路が確保できる。
- PWA なら iPhone を主対象に、Android でもアプリストアを経由せずに配布できる。
- B の処理パイプラインはそのまま C のバックエンドに収まる。将来的に音声ファイルだけを取り出して B 的に使うこともできる。

---

## 5. システム概要

### 5.1 構成図

```text
[スマホ PWA]
     |
     | HTTPS（VPN 経由）
     v
[Caddy（内部 TLS、WireGuard VPN 経由）]
     |
     v
[FastAPI サーバー] ---- [SQLite（WAL）]
     |                        |
     |                        +-- books / chapters / jobs / progress
     |
     +-- [ビルド済み SPA の静的配信]
     +-- [章音声 MP3 の Range 配信]
     |
     +-- [ジョブワーカー（単一プロセス内）]
             |
             +-- rclone  --> Google Drive（読み取り専用）
             +-- PyMuPDF --> ページ画像 / テキスト抽出
             +-- OCR アダプタ --> Document AI / NDLOCR / Tesseract
             +-- テキスト整形 --> 章 / 文 / 読み上げ用テキスト
             +-- TTS アダプタ --> edge-tts / Google Cloud TTS
             +-- ffmpeg --> 章 MP3 + 文タイミング JSON
```

### 5.2 処理の流れ

1. スマホで本を検索する。Drive の一覧は rclone で取得し、SQLite にキャッシュしたものを検索する。
2. 本を選ぶと `import` ジョブが作られる。
3. サーバーが PDF をダウンロードし、ページごとにテキスト層の有無を判定する。
4. テキスト層がないページだけ 300 DPI で画像化し、OCR する。
5. ページごとの OCR 生データを保存し、柱・ノンブル・ルビを整形する。
6. 章と文に分割し、文ごとの読み上げ用テキストを作る。
7. 再生時に章単位の TTS をオンデマンドで実行する。文単位の MP3 をキャッシュし、章に結合してタイミングを保存する。
8. PWA が章音声をストリーミング再生し、文のハイライトと再生位置を同期する。
9. 再生位置と章の状態をサーバーに保存し、別端末・翌日でも続きから再生できる。

### 5.3 信頼境界

- スマホと自宅 PC の間は VPN + HTTPS。
- 自宅 PC 内では、書籍ファイル・OCR テキスト・音声はローカルに保持。
- Document AI / Google Cloud TTS を使う場合のみ、ページ画像または読み上げテキストが Google に送信される。
- rclone のトークン、サービスアカウント鍵、アプリパスワードはバックエンドのみが保持し、フロントエンドには渡さない。

---

## 6. スタック決定: Python か TypeScript か

### 6.1 結論

**バックエンドは Python 3.11+（検証機は 3.11.9）、フロントエンドは TypeScript（React + Vite）** にする。どちらか一方に統一しない。

| 層 | 言語 / 技術 | 役割 |
|---|---|---|
| 処理サーバー | Python 3.11+ + FastAPI + Uvicorn | Drive 取得、PDF 解析、OCR、TTS、音声結合、ジョブ管理、API |
| フロントエンド | TypeScript 5 + React + Vite | PWA、検索 UI、ジョブ表示、音声プレイヤー、オフラインキャッシュ |
| API 契約 | FastAPI の OpenAPI → `openapi-typescript` | バックエンドの型からフロントエンドの型を生成 |

### 6.2 Python をバックエンドに選ぶ理由

- PDF のページ画像化・テキスト抽出に PyMuPDF が強い。
- OCR / TTS の公式 SDK と実績のあるライブラリが Python に揃っている（Document AI、Google Cloud TTS、edge-tts、pytesseract）。
- NDLOCR は CLI / Docker で提供され、Python から呼び出すのが容易。
- ffmpeg / ffprobe の制御、音声ファイルの結合、タイミング計算をサーバー側で完結できる。
- 長時間動くジョブワーカー、SQLite、ファイル管理を 1 プロセスで扱いやすい。

### 6.3 TypeScript をフロントエンドに選ぶ理由

- ブラウザ UI は最終的に JavaScript / TypeScript が必要。
- 音声プレイヤーは、再生状態・章・文ハイライト・スリープタイマー・Media Session・オフラインキャッシュなど状態が多い。型のある React の方が保守しやすい。
- PWA（Service Worker、Cache API、インストール）のエコシステムが充実している。
- OpenAPI から API 型を生成すれば、Python 側の変更をフロントエンドで検出できる。

### 6.4 却下した構成

- **TypeScript のみ（Next.js / NestJS）**: PDF ページ画像化、ローカル OCR、NDLOCR、ffmpeg 連携が Python より弱い。処理サーバーとしての実績も Python が上。
- **Python のみ（Jinja2 + HTMX + 素の JS）**: ビルドは軽いが、音声プレイヤーの状態管理・オフライン・ハイライト同期が複雑になり、結局 TypeScript を書くことになる。
- **デスクトップアプリ（Electron / Tauri）**: スマホから使えない。今回の要件に合わない。

### 6.5 リポジトリ構成（設計）

```text
TestOCR/
  backend/
    pyproject.toml
    alembic/
    app/
      main.py
      config.py
      db.py
      models.py
      schemas.py
      auth.py
      api/
      services/
        drive/
        pdf/
        ocr/
        text/
        tts/
        audio/
        jobs/
      static/            # ビルド済みフロントエンドの配置先
    tests/
  frontend/
    package.json
    src/
      main.tsx
      app.tsx
      routes/
      components/
      features/
      lib/
    public/
  data/                  # 実行時データ。バックアップ対象
  docs/
  config.example.toml
  Caddyfile
  README.md
```

- Python の実行環境はプロジェクト直下の **`.venv`（標準 venv）**。依存はその `.venv` 内の `pip` で入れる。グローバル環境や Conda は使わない。
- `uv` は未導入のため既定では使わない。導入する場合は `.venv` の作成・依存解決・lockfile 管理に使える（任意）。フロントエンドは Node.js 同梱の `npm` を想定（`pnpm` は未導入）。
- フロントエンドのビルド成果物を FastAPI の `static/` に置き、SPA フォールバック付きで配信する。
- `data/`、`.env`、サービスアカウント鍵、`node_modules/`、ビルド成果物はバージョン管理しない。

---

## 7. コンポーネント設計

### 7.1 Drive ソース（rclone）

#### 採用理由

Google Drive API を直接使うと、OAuth クライアント作成・同意画面・制限付きスコープの審査・リフレッシュトークン管理が必要になる。rclone は検証済みの OAuth クライアントを持ち、トークン管理も任せられるため、個人用ツールでは現実的。

#### 設定

- rclone のリモート名: `gdrive`（例）。
- スコープ: `drive.readonly`。
- 検索対象ルート: `GDRIVE_ROOT`（例: `Books`）。空なら Drive 全体の PDF。
- 共有ドライブを使う場合は、rclone の共有ドライブ設定または `--drive-shared-with-me` を追加する。

#### 一覧取得

- `rclone lsjson gdrive:Books --recursive --files-only --include "*.pdf"` 相当で PDF のパス・サイズ・更新日時・MD5 を取得する。
- 取得結果を `drive_files` テーブルに保存し、検索はローカル DB に対して行う。
- 一覧の有効期限は既定 10 分。UI の「再検索」で即時更新できる。
- 検索はファイル名・パスの部分一致。NFKC 正規化、大文字小文字の無視、ひらがな→カタカナの正規化を行う（表示名は元のまま）。
- Google Drive の `fullText contains`（本文検索）は対象外。本文検索は取り込み済みの本に対してのみ、SQLite FTS5 で M2 以降に提供する。

#### ダウンロード

- 選択されたファイルを `rclone copyto` で `data/books/<book_id>/source.pdf` に保存する。
- サイズと MD5 を照合する。同一内容の PDF は SHA-256 で重複判定し、再取り込みを防ぐ。
- 元ファイルが更新された場合は、サイズ・更新日時・MD5 の変化を検出し、UI に「更新あり」を表示して再取り込みを促す。

#### 差し替え

`DriveSource` インターフェースを定義し、本番は `RcloneDriveSource`、テストは `LocalFolderSource` を使う。将来 Google Drive API に直接切り替える場合もこの境界だけを差し替える。

---

### 7.2 PDF 取り込みとページ解析

- 暗号化 PDF は検出してエラー表示する。パスワード付き PDF はユーザー入力を一時的に受け付けるが、DRM 解除は行わない。
- PyMuPDF でページ数・ページサイズ・回転・画像の有無を取得する。
- ページごとにテキスト層を抽出し、次で判定する。
  - 抽出文字数が既定 40 文字未満 → 画像ページとして OCR。
  - 抽出文字数が十分でも、置換文字 `\ufffd` や制御文字の比率が高い → OCR。
  - ページの大半が画像で、テキストが僅かな場合も OCR。
- ユーザーが本単位で「強制 OCR」を指定できる。
- OCR 対象ページは 300 DPI（設定 200〜400）で JPEG 品質 90 に描画する。ページ画像は OCR 後に削除し、生 OCR JSON のみ保存する（デバッグ設定で保持可能）。
- 見開きページ:
  - ページの横幅 / 高さが既定 1.15 を超える場合、見開きと判定して中央で左右に分割する。
  - 日本語書籍は右ページ → 左ページの順、英語書籍は左 → 右の順で OCR する。
  - 分割は設定で無効化できる。ページ番号は PDF ページ番号を保持し、分割半分のインデックスも記録する。
- 傾き補正・余白トリミングは任意設定。既定は無効（OCR エンジン側の補正に任せる）。
- ページごとの処理結果を `book_pages` に保存し、進捗と再処理の単位にする。

---

### 7.3 OCR

#### 共通インターフェース

```text
OcrEngine.recognize(image, page_ref, language_hint) -> OcrResult
OcrResult:
  text
  blocks[]: { text, bbox, confidence, direction, font_size? }
  detected_languages[]
  engine
```

- ページ画像を 1 枚ずつ渡す。PDF 全体を一度に送る方式は、ページ数の上限・GCS 経由のバッチ・部分失敗時の再開が複雑になるため採用しない。
- ページ単位で生 JSON を `data/books/<id>/ocr/<page>.json.gz` に保存する。再章分割・エンジン比較・TTS の作り直しで再 OCR しない。
- 失敗時は 2 回まで指数バックオフで再試行し、それでも失敗したらそのページをエラーとして記録して続行する。章全体を止めない。UI に失敗ページを表示する。

#### 既定: Google Document AI

- プロセッサ: Enterprise Document OCR（または同等の OCR プロセッサ）。
- リージョン: 利用可能な最寄りリージョン（例: `asia-northeast1` が使えるか実装時に確認）。
- 認証: サービスアカウント JSON。IAM は `roles/documentai.apiUser`。
- 入力: ページ画像（1 ページ）。オンライン処理のページ上限を避ける。
- 言語ヒント: 本の言語が判定できれば `ja` / `en`、不明なら両方または自動。
- 出力: テキスト、レイアウトブロック、信頼度、検出言語。読み順はエンジンの順序を基本とし、座標から補正する。
- コスト管理:
  - Enterprise Document OCR は **月 1,000 ページまで無料**。超過分は 1,000 ページあたり約 $1.50（最新の公式料金ページで確認する）。
  - **Google AI Plus は Google Cloud のクレジットを含まない**ため、Document AI の支払いには使えない。
  - 月次の予算アラートを設定する。
  - 取り込み前にページ数と概算コストを UI に表示する。
  - OCR 生 JSON をキャッシュし、再 OCR を避ける。
- レート制限・429・5xx に対してリトライとバックオフを行う。

#### 代替: NDLOCR（国立国会図書館）

- 日本語縦書き・書籍スキャンに強い。Docker / CLI で提供され、GPU 推奨（CPU でも動作するが遅い）。
- 今回の M0 は**横書き日本語**なので、まず Document AI で品質を確認する。縦書き・ルビ・見開きで品質不足が出た場合に NDLOCR との比較を行う。
- 採用する場合も `OcrEngine` アダプタとして実装し、本単位でエンジンを切り替えられるようにする。

#### フォールバック: Tesseract

- 横書きの英語・日本語の簡易フォールバック。`jpn+eng`、PSM は 3。
- 無料・軽量だが、書籍スキャンの日本語では品質不足の可能性がある。Document AI が使えない場合の最後の手段。

#### 読み順とレイアウト

- エンジンが返す読み順を第一とし、座標情報がある場合は次で補正する。
  - 縦書き判定: ブロックの高さが幅より十分大きく、日本語文字を含む。
  - 縦書き: 列を右から左へ、列内は上から下へ。
  - 横書き: 行を上から下へ、行内は左から右へ。
  - 多段組み: x 座標で列にクラスタリングし、言語に応じて列順を決める。
- ページ内のブロック間に段落区切りを挿入する。見出し・図表キャプションは後段で分類する。

#### ルビ

- NDLOCR がルビを分離できる場合は、本文とルビを別ブロックとして扱い、TTS から除外する。
- Document AI の場合、本文より極端に小さい文字ブロックで、本文の直上・直横に位置するものをルビ候補として除外する（既定 ON、設定で無効化）。
- `漢字（かんじ）` のような括弧書きのふりがなは、漢字直後のひらがな括弧を対象に除去する（既定 ON、誤除去を許容）。
- 表示用テキストにはルビを残せるが、TTS 用テキストからは外す。MVP では表示用のルビ保持は保証しない。

---

### 7.4 テキスト整形・章分割・文分割

#### 柱・ノンブル除去

- 各ページの上部・下部 10% に現れる行を正規化して集計し、30% 以上のページで繰り返される行を柱・フッターとして除去する。
- ページ番号は `^\s*[-–—]?\s*\d+\s*[-–—]?\s*$` などのパターンと位置の一貫性で除去する。
- 目次ページは「目次」「Contents」を検出し、TTS 対象から既定で除外する（表示はする）。

#### 章分割

優先順位:

1. PDF のしおり（アウトライン）があれば、章タイトルと開始ページに対応付ける。
2. 見出しパターン:
   - `第[0-9一二三四五六七八九十百千]+[章節部話]`
   - `序章|終章|プロローグ|エピローグ|あとがき|まえがき`
   - `Chapter|CHAPTER|Part|PART` + 番号 / ローマ数字
   - 短い独立行（30 文字以下、句点なし、前後に空行、中央寄せ）で、OCR のフォントサイズが本文より大きいもの。
3. 上記で章が作れない場合は、文境界で約 8,000 日本語文字 / 15,000 英語文字ごとに分割し、「Part 1」などの仮タイトルを付ける。

- 1,000 文字未満の章は前後の章に統合する（まえがき・あとがきなど意図的な短章は除く）。
- 章タイトルは見出し行から作り、ページ番号や記号を除去する。
- 章の開始・終了 PDF ページを保存する。
- 章分割の結果は UI で確認できる。M2 で章の分割・統合・改名を手動編集できるようにする。

#### 文分割

- 日本語: `。！？!?` の後、閉じ括弧 `」』）】` の後で分割。括弧内や引用内では分割しない。
- 英語: `.?!` + 空白 + 大文字 / 数字 / 引用符の後で分割。略語（Mr., Dr., etc.）と小数を考慮する。
- 長すぎる文（日本語 300 文字 / 英語 500 文字超）は読点・カンマで分割する。
- 段落区切りは OCR ブロックの切れ目から推定し、TTS の間隔に反映する。

#### 言語判定と TTS 用テキスト

- 文単位でスクリプトを判定する。ひらがな・カタカナを含めば日本語、ラテン文字のみなら英語。漢字のみは日本語として扱う。
- 本の既定言語は本文全体から自動判定し、ユーザーが上書きできる。
- 文が完全に他言語の場合のみ、その言語の声に切り替える。混在文は本の既定言語の声で読む（声の分割は M2 の設定項目）。
- TTS 用テキストは表示用と分けて保存する。
  - NFKC 正規化
  - ページ番号・柱・ルビの除去
  - URL の除去（設定）
  - 連続空白・改行の正規化
  - ユーザー辞書（正規表現 → 読み）の適用
- 表示用テキストは元の表記を極力保持する。

---

### 7.5 TTS と音声生成

#### 基本方針

- **文単位で音声を生成し、章単位に結合する。** これにより、文ごとのタイミング、部分的な再生成、声の変更、失敗箇所の特定が容易になる。
- 生成した文音声は content hash（エンジン + 声 + 正規化テキスト）でキャッシュする。
- 章の音声は、文音声を ffmpeg で結合して 1 本の MP3 にする。文間 120 ms、段落間 400 ms の無音を挿入する。
- 出力は MP3 64 kbps / 24 kHz / モノラル。ブラウザと iOS の互換性を優先する。
- 再生速度はクライアント側の `playbackRate` で変更する。TTS は等速で生成し、キャッシュを再利用する。
- 章の再生開始時に次の章の TTS を低優先度で先読みする。
- 「全章を音声化」ジョブも用意する。対話的な章 TTS はバックグラウンド処理より優先する。

#### 既定: edge-tts

- Microsoft Edge のニューラル音声を利用する無料の非公式ライブラリ。
- 既定の声: 日本語 `ja-JP-NanamiNeural`、英語 `en-US-AriaNeural`（設定で変更可能）。
- 長所: 無料、日本語の品質が実用的、文単位の WordBoundary 情報が取れる。
- 短所: 非公式 API のため、仕様変更・レート制限・停止のリスクがある。利用規約を確認する。
- 対策: リトライ、バックオフ、失敗文の記録、Google Cloud TTS へのフォールバック設定。

#### 代替: Google Cloud TTS

- 公式 API。声の種類が多い。文字数課金。
- 文単位リクエスト（1 リクエスト 5,000 バイト以内）で生成する。SSML のマークは使わず、文ごとの実測 duration でタイミングを作る。
- Document AI と同じサービスアカウントで運用できる。
- コストを抑えたい場合は edge-tts、安定性を優先する場合は Google Cloud TTS を選ぶ。

#### タイミング

- 各文音声を ffprobe で duration 計測し、無音を加えた累積時間から `start_ms` / `end_ms` を作る。
- 章のタイミング JSON を保存し、PWA のハイライトとタップシークに使う。
- 章音声の再生成時はタイミングも同時に更新する。

#### 音声ファイルとエクスポート

- 章音声: `data/books/<id>/audio/<chapter_idx>/<voice>.mp3`
- タイミング: `data/books/<id>/timings/<chapter_idx>/<voice>.json`
- 声を変えた場合は別ファイルとして生成し、設定変更後は新しい声を優先する。古い音声はキャッシュ上限に従って削除する。
- M2 で M4B（章マーカー・カバー付き）の書き出しを追加する。iOS の PWA バックグラウンド再生に制約がある場合のネイティブプレイヤー向けフォールバック。

---

### 7.6 保存とデータモデル

#### ファイル配置

```text
data/
  app.db
  logs/
  books/
    <book_id>/
      source.pdf
      cover.jpg
      ocr/<page_no>.json.gz
      audio/<chapter_idx>/<voice>.mp3
      timings/<chapter_idx>/<voice>.json
  tts_cache/<sha256>.mp3
  tmp/
```

#### テーブル

**drive_files**

| 列 | 型 | 説明 |
|---|---|---|
| path | TEXT PK | rclone 上のパス |
| name | TEXT | ファイル名 |
| size | INTEGER | バイト |
| mtime | TEXT | 更新日時 |
| md5 | TEXT | Drive の MD5 |
| last_seen_at | TEXT | 一覧取得時刻 |

**books**

| 列 | 型 | 説明 |
|---|---|---|
| id | TEXT PK | ULID |
| drive_path | TEXT | 元ファイルのパス |
| source_size | INTEGER | 取り込み時のサイズ |
| source_mtime | TEXT | 取り込み時の更新日時 |
| source_sha256 | TEXT | 重複判定用 |
| title | TEXT | 表示タイトル（編集可能） |
| author | TEXT | 著者（編集可能） |
| language | TEXT | `ja` / `en` / `mixed` |
| page_count | INTEGER | PDF ページ数 |
| status | TEXT | `queued` / `downloading` / `analyzing` / `ocr_running` / `text_processing` / `ready` / `error` |
| cover_path | TEXT | カバー画像 |
| error | TEXT | 直近のエラー |
| created_at | TEXT | 作成時刻 |
| updated_at | TEXT | 更新時刻 |

**book_pages**

| 列 | 型 | 説明 |
|---|---|---|
| book_id | TEXT | books.id |
| page_no | INTEGER | PDF ページ番号 |
| part | INTEGER | 見開き分割時の 0/1 |
| has_text | INTEGER | テキスト層あり |
| char_count | INTEGER | 抽出文字数 |
| ocr_engine | TEXT | 使用エンジン |
| ocr_confidence | REAL | 平均信頼度 |
| layout | TEXT | `horizontal` / `vertical` / `unknown` |
| raw_path | TEXT | OCR 生 JSON のパス |
| error | TEXT | ページ単位のエラー |

主キー: `(book_id, page_no, part)`

**chapters**

| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | 連番 |
| book_id | TEXT | books.id |
| idx | INTEGER | 0 始まりの章番号 |
| title | TEXT | 章タイトル |
| start_page | INTEGER | 開始 PDF ページ |
| end_page | INTEGER | 終了 PDF ページ |
| text | TEXT | 表示用本文 |
| sentences_json | TEXT | 文・TTS テキスト・言語・タイミングの JSON |
| char_count | INTEGER | 文字数 |
| tts_status | TEXT | `missing` / `queued` / `running` / `ready` / `error` |
| audio_path | TEXT | 章音声のパス（既定の声） |
| timings_path | TEXT | タイミング JSON のパス |
| audio_duration_ms | INTEGER | 章音声の長さ |
| error | TEXT | TTS エラー |

**jobs**

| 列 | 型 | 説明 |
|---|---|---|
| id | TEXT PK | ULID |
| book_id | TEXT | 対象の本 |
| type | TEXT | `import` / `tts_chapter` / `tts_book` / `reprocess` |
| status | TEXT | `queued` / `running` / `done` / `error` / `canceled` |
| current | INTEGER | 進捗（ページ / 文） |
| total | INTEGER | 総数 |
| message | TEXT | 表示メッセージ |
| error | TEXT | エラー詳細 |
| cancel_requested | INTEGER | キャンセル要求 |
| created_at | TEXT | 作成時刻 |
| updated_at | TEXT | 更新時刻 |

**progress**

| 列 | 型 | 説明 |
|---|---|---|
| book_id | TEXT PK | books.id |
| chapter_idx | INTEGER | 章 |
| position_ms | INTEGER | 再生位置 |
| updated_at | TEXT | 更新時刻 |

**tts_cache**

| 列 | 型 | 説明 |
|---|---|---|
| key | TEXT PK | SHA-256(engine + voice + text) |
| engine | TEXT | `edge` / `google` |
| voice | TEXT | 声 ID |
| path | TEXT | MP3 パス |
| duration_ms | INTEGER | 長さ |
| last_used_at | TEXT | 最終利用 |

**settings**

| 列 | 型 | 説明 |
|---|---|---|
| key | TEXT PK | 設定キー |
| value | TEXT | JSON 値 |

- SQLite は WAL モード、`busy_timeout=5000`。
- スキーマ変更は Alembic で管理する。
- 取り込み済み本文の全文検索は M2 で FTS5 を追加する（`chapters` のコピー）。

#### キャッシュと削除

- TTS 文キャッシュは既定 10 GB、章音声は既定 20 GB。合計上限を設定可能。
- 最終利用が古い順に削除する。再生中の章とピン留めした本は削除対象外。
- 元 PDF、OCR JSON、章テキストは自動削除しない。本の削除時のみまとめて削除する。
- ディスク残量が既定 2 GB を下回ったら新規ジョブを停止し、UI に警告する。

---

### 7.7 API

FastAPI の OpenAPI を唯一の契約とし、フロントエンドの型は `openapi-typescript` で生成する。認証は Cookie セッション。すべて `/api` 配下。

| メソッド | パス | 用途 |
|---|---|---|
| POST | `/api/auth/login` | パスワードログイン |
| POST | `/api/auth/logout` | ログアウト |
| GET | `/api/auth/me` | ログイン状態 |
| GET | `/api/drive/files` | Drive の PDF 検索（`q`, `limit`, `offset`, `refresh`） |
| GET | `/api/books` | ライブラリ一覧（`q`） |
| POST | `/api/books` | 取り込み開始（`drive_path`） |
| GET | `/api/books/{id}` | 本の詳細 |
| PATCH | `/api/books/{id}` | タイトル・著者の編集 |
| DELETE | `/api/books/{id}` | 本とキャッシュの削除 |
| POST | `/api/books/{id}/reprocess` | 再 OCR / 再章分割 |
| GET | `/api/books/{id}/cover` | カバー画像 |
| GET | `/api/books/{id}/chapters` | 章一覧 |
| GET | `/api/books/{id}/chapters/{idx}` | 章本文・文・タイミング |
| POST | `/api/books/{id}/chapters/{idx}/tts` | 章の TTS 開始 |
| POST | `/api/books/{id}/tts` | 全章の TTS 開始 |
| GET | `/api/books/{id}/chapters/{idx}/audio` | 章音声（Range 対応） |
| GET | `/api/books/{id}/chapters/{idx}/timings` | 文タイミング JSON |
| PUT | `/api/books/{id}/progress` | 再生位置の保存 |
| GET | `/api/jobs` | ジョブ一覧（`active=true`） |
| GET | `/api/jobs/{id}` | ジョブ詳細 |
| POST | `/api/jobs/{id}/cancel` | キャンセル |
| GET | `/api/events` | SSE（ジョブ・本・章の更新） |
| GET | `/api/settings` | 設定取得 |
| PUT | `/api/settings` | 設定更新 |
| GET | `/api/health` | ヘルスチェック |

- エラーは `{ "error": { "code": "...", "message": "..." } }` の形。
- 音声は `Range` リクエストに対応し、`ETag` と `Cache-Control: private, max-age=31536000, immutable` を付ける（ファイル名に声と章を含むため）。
- SSE が切れた場合に備え、ジョブと本の状態は 2 秒間隔のポーリングでも取得できる。
- 音声のレスポンスは認証必須。VPN + セッション Cookie の両方を通す。

---

### 7.8 PWA / プレイヤー

#### 画面

1. **ログイン**: パスワード。
2. **ライブラリ**: 取り込み済みの本。カバー、タイトル、進捗、状態、章数を表示。
3. **Drive 検索**: 検索語、再検索、結果一覧（名前・サイズ・更新日時）、取り込みボタン、取り込み済みバッジ。
4. **本の詳細**: カバー、タイトル・著者・言語、ページ数、章一覧、章ごとの音声状態、全章音声化、再処理、削除。
5. **プレイヤー**: 再生 / 一時停止、±15 秒、章送り、速度（0.5〜3.0）、スリープタイマー、次章自動再生、本文表示、文ハイライト、タップシーク。
6. **ジョブ**: 実行中・最近のジョブ、進捗、ログ、キャンセル。
7. **設定**: OCR エンジン、TTS エンジン、日英の声、ユーザー辞書、キャッシュ上限、キャッシュ削除、テーマ、文字サイズ。

#### プレイヤーの実装方針

- グローバルに 1 つの `<audio>` 要素を持ち、画面遷移しても再生を継続する。
- 章音声の URL を切り替え、`currentTime` を復元する。
- `Media Session API` でロック画面・通知のメタデータと操作（再生 / 一時停止 / 前後章 / ±15 秒）を設定する。
- 文ハイライトは `timeupdate` を 4 Hz 程度に間引き、タイミング JSON を二分探索して現在文を求める。
- 再生位置は 10 秒ごと、一時停止時、`visibilitychange` 時にサーバーへ保存する。`sendBeacon` をフォールバックに使う。
- 速度は `audio.playbackRate`。ピッチはブラウザの保持機能に任せる。
- スリープタイマーは「N 分後」「章の終わり」「本の終わり」から選ぶ。
- 本文は文ごとに `<span>` で描画し、現在文をハイライトする。自動スクロールはオン / オフ。
- 縦書き表示は MVP では行わない（横書き表示のみ）。M2 で `writing-mode: vertical-rl` の表示オプションを検討する。

#### PWA / オフライン

- `vite-plugin-pwa` で manifest と Service Worker を生成する。
- アプリシェル（HTML / JS / CSS / アイコン）はプリキャッシュする。
- 章音声は「ダウンロード」操作で Cache API に保存する。自動キャッシュはしない（容量と通信を制御するため）。
- ダウンロード済みの章はオフラインでも再生できる。本の詳細にダウンロード状態と容量を表示する。
- `navigator.storage.persist()` を要求し、ストレージの永続化を試みる。
- 主対象は iPhone。iOS Safari / PWA のバックグラウンド音声・ストレージ制約を M0 で実機検証し、問題があれば M4B 書き出し + ネイティブプレイヤーを M1 / M2 に前倒しする。
- HTTPS が必須。VPN 内でも TLS を終端する。

#### モバイル UI

- モバイルファースト。タップ領域は最低 44 px。
- ダークモード対応。文字サイズ設定（本文 14〜24 px）。
- 日本語 UI。本の内容の言語とは独立。
- 画面下に常時表示のミニプレイヤー、タップで全画面プレイヤー。
- 色・タイポグラフィの詳細は実装時に frontend-design の指針で決める（この設計では指定しない）。

---

### 7.9 ジョブと進捗

- 単一のワーカーが優先度付きキューを処理する。
  - 高: 現在再生しようとしている章の TTS
  - 中: 取り込み（OCR）
  - 低: 次章の先読み、全章 TTS
- 取り込みジョブは「ダウンロード → 解析 → OCR → テキスト整形 → 章分割」の段階を持ち、ページ / 章単位で進捗を更新する。
- TTS ジョブは文単位で進捗を更新する。章の結合後に `ready` にする。
- キャンセルはフラグを立て、ページ / 文の区切りで停止する。途中までの OCR JSON と TTS キャッシュは残す。
- サーバー再起動時、`running` のジョブを `queued` に戻す。OCR はページ単位、TTS は文単位のキャッシュから再開する。
- エラーはジョブに保存し、UI に表示する。ページ単位の OCR 失敗は該当ページを記録して続行し、章単位の TTS 失敗はその章を `error` にする。
- SSE で `job.updated` / `book.updated` / `chapter.updated` を配信する。接続ごとのキューが詰まったら古いイベントを捨て、最新状態は API から取り直す。

---

### 7.10 認証・セキュリティ

- **外側の防御**: VPN。インターネットへのポート公開はしない。Windows Firewall で VPN サブネットからのみ 443 を許可する。
- **内側の認証**: 単一パスワード。Argon2 でハッシュ化し、`.env` または `config.toml` に保存。ログイン成功で署名付きセッション Cookie を発行する。
- Cookie: `HttpOnly`, `Secure`, `SameSite=Lax`, 有効期限 30 日。
- ログイン試行は IP あたり 5 回 / 分に制限する。
- 変更系 API は `Origin` ヘッダーを検証する。SameSite=Lax と併用する。
- Drive は読み取り専用スコープ。本の削除・変更は行わない。
- サービスアカウント鍵、rclone トークン、パスワードハッシュはフロントエンドに渡さない。ログにも出さない。
- 本文・OCR テキストをアプリログに記録しない（既定）。エラー時にページ番号とエラー種別のみ記録する。
- クラウド OCR / TTS の利用時は、送信先と送信内容を README と設定画面に明記する。
- 個人利用の範囲を超える共有・配布機能は作らない。DRM 解除は行わない。

---

### 7.11 配信・デプロイ

#### ソフトウェア

- Python 3.11+（検証機は 3.11.9）。実行環境は `.venv`（標準 venv + pip）。`uv` は任意
- Node.js + `npm`（ビルド時のみ。`pnpm` は未導入）
- ffmpeg / ffprobe（導入済み）
- rclone（未導入。M0 前にインストール）
- Caddy（内部 TLS）。Tailscale は未導入のため今回は使わない
- SQLite（Python 同梱）

#### 初回セットアップ

- rclone に `gdrive` リモートを追加し、`scope = drive.readonly` にする。
- GCP プロジェクトを作成し、課金を有効化し、Document AI API を有効化し、`roles/documentai.apiUser` のサービスアカウント JSON を作成する。Enterprise Document OCR の月 1,000 ページ無料枠を確認する。
- Caddy のローカルルート CA を iPhone にインストールする（プロファイル + 証明書信頼設定）。

#### プロセス

- FastAPI を `127.0.0.1:8000` で起動する。
- ジョブワーカーは FastAPI と同一プロセスのスレッドで動かす。単一ユーザー・単一ワーカーなので、Redis / Celery は導入しない。
- フロントエンドは `frontend/dist` を `backend/app/static` に配置し、FastAPI が SPA フォールバック付きで配信する。
- 起動は Windows のタスクスケジューラ（ログオン時）または NSSM / WinSW。rclone の設定とサービスアカウント鍵を読めるユーザーで動かす。
- 終了時はワーカーの現在のページ / 文を保存し、`running` ジョブを `queued` に戻す。

#### HTTPS / VPN

- **既定（既存の WireGuard を使う）**:
  - Caddy を VPN インターフェースで待ち受け、`https://books.home.arpa` などで `tls internal` を使う。
  - Caddy のローカルルート CA を iPhone にインストールして信頼する（プロファイルインストール + 証明書信頼設定）。
  - DNS はルーターまたは VPN の DNS で `books.home.arpa` を自宅 PC に向ける。難しければ IP の SAN 付き証明書を使う。
- **Tailscale を追加する場合（今回は未導入）**: `tailscale serve --bg http://127.0.0.1:8000` で `https://<machine>.<tailnet>.ts.net` を発行できる。証明書の手動インストールが不要。
- PWA のインストールと Service Worker のため、必ず HTTPS で配信する。
- リバースプロキシから FastAPI へは localhost のみ。FastAPI は外部インターフェースに bind しない。

#### 運用

- `data/` をバックアップ対象にする（DB、元 PDF、OCR JSON、音声）。音声は再生成可能なので、容量に応じて除外可。
- ヘルスチェック `/api/health` で DB、rclone、ffmpeg、ディスク残量、OCR / TTS 設定を確認する。
- ログは `data/logs/` にローテーション付きで保存する。
- 月次で Document AI / Cloud TTS の利用量と請求を確認する。
- 更新手順: サービス停止 → 依存更新 → DB マイグレーション → フロントエンドビルド → サービス開始。

---

## 8. 状態遷移

### 8.1 本

```text
queued
  -> downloading
  -> analyzing
  -> ocr_running
  -> text_processing
  -> ready
任意の段階 -> error（再試行で queued に戻せる）
```

- `ready` は本文と章が準備できた状態。章音声は章ごとに別管理。
- 章音声の状態: `missing -> queued -> running -> ready`、失敗時 `error`。

### 8.2 ジョブ

```text
queued -> running -> done
                 -> error
                 -> canceled
```

- 再起動時: `running -> queued`。
- キャンセル要求は `cancel_requested=1` を立て、ワーカーが区切りで停止する。

---

## 9. 設定項目

`config.toml` + `.env`（秘密情報）。UI から変更できるものは `settings` テーブルに保存し、秘密情報はファイルのみ。

| キー | 既定 | 説明 |
|---|---|---|
| `gdrive_remote` | `gdrive:` | rclone リモート |
| `gdrive_root` | `Books` | 検索ルート |
| `drive_cache_ttl_min` | `10` | 一覧キャッシュ |
| `data_dir` | `./data` | データ置き場 |
| `ocr_engine` | `documentai` | `documentai` / `ndlocr` / `tesseract` |
| `ocr_dpi` | `300` | ページ画像解像度 |
| `ocr_jpeg_quality` | `90` | ページ画像品質 |
| `spread_split` | `auto` | 見開き分割 |
| `text_layer_min_chars` | `40` | OCR 判定閾値 |
| `force_ocr` | `false` | 本単位の強制 OCR |
| `remove_ruby` | `true` | ルビ除去 |
| `remove_furigana_parens` | `true` | 括弧ふりがな除去 |
| `remove_headers_footers` | `true` | 柱・ノンブル除去 |
| `skip_toc_tts` | `true` | 目次を読まない |
| `chapter_fallback_chars_ja` | `8000` | 章分割のフォールバック |
| `chapter_fallback_chars_en` | `15000` | 同上 |
| `tts_engine` | `edge` | `edge` / `google` |
| `tts_voice_ja` | `ja-JP-NanamiNeural` | 日本語の声 |
| `tts_voice_en` | `en-US-AriaNeural` | 英語の声 |
| `tts_sentence_pause_ms` | `120` | 文間の無音 |
| `tts_paragraph_pause_ms` | `400` | 段落間の無音 |
| `tts_concurrency` | `3` | 文 TTS の並列数 |
| `audio_bitrate` | `64k` | 章 MP3 |
| `audio_cache_gb` | `20` | 章音声の上限 |
| `tts_cache_gb` | `10` | 文キャッシュの上限 |
| `min_free_disk_gb` | `2` | 新規ジョブ停止の閾値 |
| `docai_project` | - | GCP プロジェクト |
| `docai_location` | - | Document AI リージョン |
| `docai_processor_id` | - | OCR プロセッサ |
| `google_tts_enabled` | `false` | Google TTS を使うか |
| `app_base_url` | - | `https://books...` |
| `session_secret` | - | Cookie 署名鍵 |
| `app_password_hash` | - | Argon2 ハッシュ |
| `user_dictionary` | `[]` | 読み替え辞書 |

---

## 10. エラー処理とエッジケース

| ケース | 挙動 |
|---|---|
| rclone 未設定 / 認証切れ | 設定手順を UI に表示。再認証を促す |
| Drive 一覧が大きすぎる | ルートフォルダ指定を促す。ページングで返す |
| PDF が暗号化 | パスワード入力を求める。不可なら対象外としてエラー |
| ページの OCR 失敗 | 2 回リトライ後、そのページをエラー記録して続行。章に「OCR 失敗ページあり」と表示 |
| OCR 結果が空 | ページを空として記録。章分割で空章を作らない |
| 章が見つからない | 文字数ベースのフォールバック分割 |
| 目次・柱の誤検出 | 設定で除去を無効化。M2 で章編集 |
| ルビの誤除去 | 設定で無効化。TTS テキストを手動確認できる画面は M2 |
| TTS の一部文が失敗 | リトライ後、章を `error` にし、失敗文を表示。再実行でキャッシュ済み文は再利用 |
| edge-tts が使えない | Google Cloud TTS にフォールバック（設定時）。両方不可ならエラー |
| ディスク不足 | 新規ジョブを停止し、キャッシュ削除を促す |
| サーバー再起動 | 実行中ジョブを再キュー。OCR / TTS キャッシュから再開 |
| 元ファイルの更新 | サイズ・mtime・MD5 の変化を検出し「更新あり」表示。再取り込みは明示操作 |
| 本の削除 | 確認ダイアログ。DB・元 PDF・OCR JSON・音声を削除。Drive の元ファイルは消さない |
| 同時に複数の取り込み | キューに積む。ワーカーは 1 つ |
| 再生中の章の TTS 要求 | 優先度を上げてキューの先頭に回す |
| VPN 切断 | オフライン保存済みの章は再生可能。未保存章はエラー表示 |
| iOS のバックグラウンド再生不可 | M4B 書き出し + ネイティブプレイヤーを案内（M2） |
| 画面ロック中の位置保存 | 10 秒ごとの保存と `visibilitychange` / `sendBeacon` で最小化 |

---

## 11. 性能・コストの見積もり

- OCR:
  - テキスト層があるページは OCR しない。
  - Enterprise Document OCR は **月 1,000 ページまで無料**。300 ページの本なら月 3 冊まで無料枠内。
  - 超過分は 1,000 ページあたり約 $1.50〜$2.00（最新の公式料金を確認）。300 ページで約 $0.45〜$0.60。
  - 月次予算アラートを設定する。
  - OCR 生 JSON を保存するため、章分割のやり直しで再課金しない。
- TTS:
  - 文単位でキャッシュ。声を変えない限り再生成しない。
  - edge-tts は無料。Google Cloud TTS は文字数課金。300 ページ・15 万字で概算数百円規模（最新料金を確認）。
- 音声容量:
  - 64 kbps モノラルで約 28.8 MB / 時間。10 時間で約 288 MB。
  - 章音声 20 GB、文キャッシュ 10 GB を上限に LRU 削除。
- 処理時間:
  - OCR はページあたり数秒（クラウド）。300 ページで 10〜30 分程度を想定。
  - TTS は文あたり 1〜2 秒（edge-tts、並列 3）。1 章 10 分の音声で数分。
  - 章単位のオンデマンド生成により、本全体の処理完了を待たずに聴き始められる。
- メモリ:
  - ページ画像は 1 ページずつ処理し、全ページをメモリに載せない。
  - PDF は PyMuPDF でページ単位に開く。
- 同時実行:
  - 単一ワーカー。OCR と TTS を同時に走らせない（API レートと CPU を守る）。ただし、TTS の文並列は 3 まで。

### 11.1 Google AI Plus と Document AI の関係

- **Google AI Plus は Document AI の支払いには使えない。** Google AI Plus は Gemini アプリ向けの消費者向けプランで、Google Cloud のクレジットを含まない。
- Document AI は Google Cloud の従量課金サービスで、Cloud Billing アカウントに別途請求される。GCP プロジェクト・課金有効化・API 有効化・サービスアカウントが必要。
- Google AI Pro / Ultra には Google Developer Program 経由の月額 Cloud クレジット（Pro: $10、Ultra 5x: $40、Ultra 20x: $100）がある。ただし、OCR だけなら月 1,000 ページの無料枠で足りるため、**OCR のために Plus / Pro / Ultra に加入するのは割に合わない**。
- M0 は 10〜20 ページの処理なので、無料枠内で収まる。

---

## 12. テストと品質検証

### 12.1 自動テスト

- 単体:
  - テキスト層判定（文字数・置換文字・混在ページ）
  - 見開き分割の判定と左右順
  - 柱・ノンブル除去
  - 章見出しの検出とフォールバック分割
  - 日本語 / 英語の文分割
  - 言語判定と声の割り当て
  - タイミングの累積計算
  - TTS キャッシュキー
- 統合:
  - `LocalFolderSource` + `FakeOcrEngine` + `FakeTtsEngine` で、取り込みから章音声 API までを通す。
  - `FakeTtsEngine` は ffmpeg で無音 MP3 を生成し、duration を既知にする。
  - FastAPI TestClient + 一時 SQLite + 一時ディレクトリ。
- E2E:
  - Playwright でログイン、検索（ローカルソース）、取り込み、ジョブ完了、再生、速度変更、続きから再生、オフライン保存。
  - モバイルビューポートで実施。
- 型・静的検査:
  - バックエンド: Ruff、mypy。
  - フロントエンド: ESLint、Prettier、`tsc --noEmit`。

### 12.2 M0 スパイク（実本での検証）

**横書き日本語の実本 1 冊**で次を確認する。ここが最大のリスク。

0. rclone をインストールし、`gdrive` リモート（`scope = drive.readonly`）を設定する。GCP プロジェクト・課金・Document AI API・サービスアカウントを用意する。
1. rclone で PDF を取得できる。
2. テキスト層の有無を正しく判定できる。
3. 最初の 10〜20 ページを Document AI で OCR し、横書き日本語・ルビ・柱・ノンブルの品質を目視評価する。
4. 品質不足の場合のみ、同一ページを NDLOCR でも処理し、品質・速度・導入コストを比較する。
5. 1 章を edge-tts で音声化し、iPhone で聴いて理解しやすさを評価する。
6. PWA を WireGuard + Caddy 経由で開き、画面ロック中の再生、Media Session、続きから再生を確認する。
7. Document AI の処理ページ数・無料枠・処理時間を実測する。

M0 の合格基準:

- 横書き日本語の本文が、聴いて意味が通る（誤字は許容するが、ルビの二重読み・柱の混入がない）。
- 章の区切りが実用上破綻していない。
- iPhone で 5 分以上、画面ロック中も連続再生できる。
- 1 冊あたりの OCR / TTS コストが許容範囲に収まる（M0 は Document AI の無料枠内）。
- Document AI の月 1,000 ページ無料枠で、初期運用が現実的である。

M0 の結果で、既定の OCR エンジンと TTS エンジンを確定する。iPhone のバックグラウンド再生が不安定なら、M4B 書き出しを MVP に前倒しする。

### 12.3 手動チェックリスト（スマホ実機）

- VPN 接続 → PWA 起動 → ログイン
- Drive 検索 → 取り込み → 進捗表示 → 完了通知（画面内）
- 章を選ぶ → 音声生成 → 再生
- 画面ロック → 再生継続 → ロック画面から一時停止 / 再開
- アプリを閉じて再度開く → 続きから再生
- 速度変更、±15 秒、章送り、スリープタイマー
- 本文表示 → 現在文のハイライト → タップシーク
- 章をダウンロード → 機内モード / VPN 切断 → 再生
- キャッシュ削除 → 再生時に再生成
- 日本語の本 / 英語の本 / 日英混在の本
- 縦書き / 横書き / 見開き
- テキスト層あり / なし / 混在
- サーバー再起動中のジョブ復帰

---

## 13. マイルストーン

### M0: スパイク（設計検証）

- rclone をインストールし、`gdrive` リモートを設定。GCP プロジェクト・課金・Document AI API・サービスアカウントを用意。
- 横書き日本語の実本 1 冊を取得。
- PyMuPDF でページ解析、Document AI で一部ページ OCR。品質不足なら NDLOCR と比較。
- 1 章を edge-tts で音声化し、最小限の HTML プレイヤーで iPhone 再生。
- エンジン・声・コスト・iPhone のバックグラウンド再生を評価。
- コードは使い捨てでよい。M0 の結果を設計に反映する。

### M1: MVP

- バックエンド: 設定、DB、認証、Drive 一覧 / 検索、取り込みジョブ、OCR、テキスト整形、章 / 文分割、TTS、音声結合、タイミング、API、SSE。
- フロントエンド: ログイン、ライブラリ、Drive 検索、本の詳細、章一覧、プレイヤー、ジョブ画面。
- 配信: PWA ビルド、FastAPI 静的配信、Caddy 内部 TLS（WireGuard 経由）、Windows 自動起動。
- 実本 1 冊でエンドツーエンド。

### M2: 仕上げ

- 文ハイライトと本文ビュー。
- オフライン音声ダウンロード、キャッシュ管理。
- 設定画面（声、エンジン、辞書、キャッシュ）。
- 章の手動分割・統合・改名。
- 全文検索（FTS5）。
- M4B 書き出し（iOS フォールバック）。
- NDLOCR / Google Cloud TTS の本番アダプタ。
- 再処理・エンジン比較 UI。

### 将来（今回の設計外）

- 複数ユーザー。
- EPUB / CBZ / 画像フォルダ。
- 翻訳、対訳表示。
- スマートフォンのオフライン一括同期。
- 音声のリアルタイムストリーミング。

---

## 14. リスクと対策

| リスク | 影響 | 対策 |
|---|---|---|
| 横書き日本語 OCR の品質不足 | 読み上げが破綻 | M0 は Document AI で検証。不足なら NDLOCR と比較。本単位でエンジン切替。M2 で章編集 |
| ルビの二重読み | 聞き苦しい | ルビ除去ヒューリスティック、NDLOCR のルビ分離、設定で無効化 |
| 柱・ノンブルの混入 | 不自然な読み上げ | 繰り返し行検出、ページ番号 regex、目次スキップ |
| 章分割の失敗 | 章が極端に短い / 長い | 見出しパターン + 長さ制約 + フォールバック。M2 で手動編集 |
| iOS PWA のバックグラウンド再生制約 | 画面ロックで停止 | M0 で実機検証。M4B 書き出し + ネイティブプレイヤーを用意 |
| edge-tts の非公式 API 停止 | TTS 不能 | Google Cloud TTS アダプタ、リトライ、キャッシュ |
| Document AI の料金・クォータ | コスト超過 / 失敗 | ページ数表示、予算アラート、OCR JSON キャッシュ、レート制限 |
| rclone の認証切れ | Drive 取得不能 | ヘルスチェック、再認証手順の UI、エラー表示 |
| VPN / TLS の設定ミス | PWA が開かない | 既存 WireGuard + Caddy 内部 CA。iPhone への CA インストール手順を用意 |
| 大きな PDF・少メモリ | サーバー停止 | ページ単位処理、画像の逐次削除、処理上限の設定 |
| ディスク容量の圧迫 | 新規処理不能 | キャッシュ上限、LRU 削除、残量警告 |
| サーバー再起動でジョブ消失 | 処理やり直し | ジョブ永続化、ページ / 文キャッシュ、再キュー |
| 本の内容がクラウドに送られる | プライバシー | 送信内容の明示、ローカルエンジン選択、既定の送信先を文書化 |
| 著作権・利用規約 | 法的リスク | 私的利用の範囲、配布機能なし、DRM 解除なし |

---

## 15. 確定事項と判断

2026-12-10 に次の内容で確定した。

1. **OCR の既定**: Document AI。M0 は横書き日本語で Document AI を検証し、品質不足なら NDLOCR と比較する。アダプタ構造は同じ。
2. **TTS の既定**: edge-tts。品質・安定性が不足なら Google Cloud TTS に切り替える。アダプタ構造は同じ。
3. **Drive アクセス**: rclone。Google Drive API 直接実装はしない。`DriveSource` 境界で将来差し替え可能。
4. **スマホ**: 主対象は iPhone。iOS のバックグラウンド再生は M0 で検証し、必要なら M4B 書き出しを前倒しする。Android も動作対象。
5. **VPN**: 既存の WireGuard を使い、Caddy の内部 TLS で HTTPS を終端する。Tailscale は導入しない。
6. **Google AI Plus**: Document AI の課金には使えないため、加入しない。Document AI は月 1,000 ページ無料枠で開始する。
7. **全文検索**: 未取り込み本はファイル名検索のみ。取り込み済み本の本文検索は M2。
8. **複数ユーザー**: 対象外。
9. **元 PDF の保持**: 保持する（再 OCR のため）。設定で削除可能にする。
10. **UI のビジュアル**: この設計では指定しない。実装時に frontend-design の指針で決める。
11. **認証**: アプリ内パスワード + VPN。WebAuthn / SSO は対象外。

---

## 16. 実装者に委ねる判断

- Document AI のプロセッサ種別・リージョン・言語ヒントの最終設定。
- rclone と GCP の初期セットアップ手順の詳細。
- NDLOCR の導入形態（Docker / CLI / CPU / GPU）と、品質不足時の比較手順の詳細。
- 章見出し検出の閾値・正規表現の調整。
- ルビ除去ヒューリスティックの閾値。
- PWA の Service Worker のキャッシュ戦略の詳細（Workbox の設定）。
- Windows の自動起動方法（タスクスケジューラ / NSSM / WinSW）。
- ログのフォーマットとローテーション設定。
- UI のコンポーネント分割とスタイリング。
- テスト用 PDF フィクスチャの作成方法（著作権に配慮した自作 / 公開サンプル）。

---

## 17. 承認記録と次のステップ

- 2026-12-10: 次の前提で承認済み。
  - 方式 C（自宅 PC 上の PWA）
  - バックエンド Python 3.11+ / フロントエンド TypeScript
  - OCR は Google Document AI（月 1,000 ページ無料枠）。Google AI Plus は使わない
  - TTS は edge-tts
  - iPhone を主対象
  - 既存の WireGuard + Caddy 内部 TLS
  - M0 は横書き日本語の実本 1 冊
  - rclone / GCP の初期セットアップは M0 に含める
- 今回は設計のみ。コードの実装は行わない。
- 実装に進む場合は `superpowers:writing-plans` で実装計画を作成してから着手する。
