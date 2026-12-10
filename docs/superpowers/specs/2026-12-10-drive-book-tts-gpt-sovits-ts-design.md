# Google Drive の本を OCR してスマホで聴く PWA — 設計書 v2（GPT-SoVITS + TypeScript）

- 日付: 2026-12-10
- 状態: **ドラフト（2026-12-10、ユーザーレビュー待ち）**
- 置き換え: [`2026-12-10-drive-book-tts-design.md`](2026-12-10-drive-book-tts-design.md)（v1）を置き換える
- 対象ディレクトリ: `d:\LLMProjects\TestOCR`
- 方式: **C. 自宅 PC 上の Web アプリ（PWA）**
- バックエンド: **Node.js 24 LTS + TypeScript + Fastify**
- フロントエンド: **TypeScript + React + Vite**
- TTS: **GPT-SoVITS v2（ローカル、`127.0.0.1:9880`）**
- OCR: **Google Document AI**（Node.js SDK）。NDLOCR / Tesseract は CLI アダプタ
- 想定スマホ: **iPhone**
- M0 の検証本: **横書き日本語の実本 1 冊**
- 今回は設計のみ。コードの実装は行わない。

---

## 0. 結論

Google Drive 上の PDF をファイル名で検索し、テキスト層がなければページ単位で OCR し、章・文単位に整形して **GPT-SoVITS でローカルに音声化**する。スマホからは既存 VPN 経由で自宅 PC 上の PWA にアクセスし、検索・取り込み・再生・続きから再生・オフライン保存までを一画面で行う。

- **TTS は GPT-SoVITS v2 単独**。edge-tts は非公式 API の供給リスクがあるため廃止し、Google Cloud TTS へのフォールバックも持たない。GPT-SoVITS が停止しているときはジョブをエラーにし、キャッシュ済みの章だけ再生できる。
- **バックエンドは TypeScript 一本**。Node.js 24 LTS + Fastify 5 + TypeBox で API を構築し、PDF は公式 `mupdf`（MuPDF.js / WASM）、OCR は `@google-cloud/documentai`、DB は SQLite + Drizzle ORM + better-sqlite3、音声は ffmpeg / ffprobe を使う。
- **GPT-SoVITS は Python の別サービス**（`api_v2.py`、`127.0.0.1:9880`）。アプリのバックエンドは HTTP で呼ぶだけで、アプリコードに Python は入らない。`smart_speaker_ts` と同じサービスを共用できる。
- **ホスト GPU は RTX 3060 12GB**。v1 の GTX 1650 4GB は更新する。GPT-SoVITS v2 の実測は VRAM 約 3.9GB、RTF 0.45（ja）/ 0.49（en）。10 分の章で約 5 分、10 時間の本で約 5 時間の生成時間を見込む。
- **音声は文単位で生成・キャッシュし、章単位に結合**する。MP3 96kbps / 24kHz / mono。文ごとのタイミングを保存し、章送り・シーク・文ハイライト・続きから再生に使う。
- **音声生成の並列数は 1**。GPU を 1 ジョブで占有するため、文単位の並列生成はしない。章のオンデマンド生成を優先し、次章を低優先度で先読みする。
- **プライバシー**: OCR 時のみページ画像を Google Document AI へ送る。TTS の本文と参照音声は PC 内で完結する。v1 より TTS の外部送信をなくした。
- **ライセンス**: GPT-SoVITS は MIT。MuPDF.js は AGPL / 商用のデュアルライセンスで、v1 の PyMuPDF（AGPL）と同じ立場。個人利用の範囲では追加の負担はない。配布する場合は商用ライセンスまたは pdfjs-dist を検討する。
- **実装規模の目安**: M0 スパイク 2〜3 日（GPT-SoVITS + MuPDF.js + TS 縦切りの検証を含む）、MVP 2〜3 週間、仕上げ 1〜2 週間（個人開発）。

---

## 1. 意図と背景

### 1.1 やりたいこと

- Google Drive に置いてある本（主に PDF、画像スキャンを含む）を探したい。
- 画像だけの PDF は OCR してテキストにしたい。言語は日本語または英語。
- スマホで読み上げを聴きたい。自宅 PC は常時起動可能で、VPN サーバーは設定済み。
- できれば「検索 → 取り込み → 再生」が一つの画面で完結してほしい。
- 自分の好きな声・自分の声で、自分の好みの速度・章立てで聴きたい。

### 1.2 なぜ作るか

既存アプリでも PDF の読み上げは可能だが、次の点を自分で制御したいため。

- 日本語縦書き・ルビ・柱・ノンブルなど、書籍スキャン特有の前処理を調整したい。
- 自分の Drive の本を、自分の好みの声・速度・章立てで聴きたい。
- 一度処理した本を、通信なしでも聴けるようにしたい。
- OCR 結果と音声をローカルに保持し、再処理や声の変更を自分で行いたい。
- **TTS を外部 API に依存させず、ローカルで完結させたい**。edge-tts は非公式 API で、仕様変更・レート制限・停止のリスクがある。GPT-SoVITS はローカルで動き、参照音声から声質を固定できる。
- **バックエンドを TypeScript に統一し、フロントエンドと型・検証・ビルドを揃えたい**。PDF 処理は Node.js の MuPDF.js で代替できる見込みがある。

### 1.3 成功の定義

- 実際の本 1 冊を、検索からスマホ再生まで通せる。
- 画面ロック中も音声が止まらず、翌日には続きから再生できる。
- 横書き日本語のスキャンで、聴いて理解できる品質の読み上げになる（縦書きは M2 以降の拡張）。
- 処理済みの章は、再 OCR なしで声や速度を変えて聴き直せる。
- 自宅 PC と VPN の外に本の内容や認証情報が不用意に出ない。**TTS の本文は外部に送らない**。
- アプリのバックエンドが TypeScript 一本で動き、フロントエンドの API 型が OpenAPI から生成される。
- GPT-SoVITS が停止・OOM したとき、失敗が画面に出て、キャッシュ済みの章は再生できる。

---

## 2. ゴール / 非ゴール / アンチゴール

### 2.1 ゴール

1. Drive 内の PDF をファイル名・タイトルで検索できる。
2. 画像のみのページを検出し、ページ単位で OCR できる。
3. テキスト層があるページは OCR を省略し、コストと時間を節約できる。
4. OCR 結果から章と文を自動分割し、文単位のタイミング付き音声を GPT-SoVITS で生成できる。
5. スマホの PWA で、検索・取り込み・ジョブ進捗・再生・章送り・速度変更・スリープタイマー・続きから再生ができる。
6. 章音声をオフライン保存し、VPN が切れても再生できる。
7. 処理と音声をローカルにキャッシュし、再処理を最小化できる。
8. GPT-SoVITS の参照音声・モデル・速度を設定で差し替えられる。
9. バックエンドは Node.js / TypeScript で動き、フロントエンドの API 型は OpenAPI から生成される。
10. GPT-SoVITS の障害時にジョブを明確に失敗させ、キャッシュ済みの章は再生できる。

### 2.2 非ゴール（今回作らない）

- 複数ユーザー、家族アカウント、権限管理。
- インターネットへの公開、ポートフォワーディング、独自ドメイン取得。
- ネイティブアプリ（iOS / Android）の配布。
- DRM 付き書籍の解除。暗号化 PDF はパスワード入力または対象外とする。
- Google Drive 全体の本文全文検索。未取り込み本の本文検索はしない。
- 完璧なルビ除去、完璧な縦書き OCR、翻訳。
- 音声のリアルタイムストリーミング生成（章単位の生成完了後に再生する）。
- 複数話者・効果音・BGM。
- edge-tts / Google Cloud TTS へのフォールバック。GPT-SoVITS 単独で運用する。
- GPT-SoVITS のモデル学習・ファインチューニング。推論のみ。
- RVC（声質変換）の本番組み込み。必要になった場合は M2 以降の任意機能とする。

### 2.3 アンチゴール（技術的には動いても失敗とみなす）

- 本の内容が外部サービスに無断で送られることをユーザーが把握できない。
- 章分割が崩れて、1 章が数秒で終わる、または 1 章が 3 時間を超える。
- OCR の誤りをルビや柱として読み上げ、意味が通らない音声になる。
- スマホをロックすると音声が止まり、実用にならない。
- 再起動のたびに最初から OCR / TTS をやり直す。
- 処理の失敗理由が画面に出ず、ユーザーが待ち続ける。
- GPT-SoVITS の停止・OOM を検知できず、ジョブが「実行中」のまま固まる。
- 参照音声を変えたのに古い音声キャッシュが使われ、意図しない声で再生される。
- MuPDF.js の WASM メモリを解放し忘れて、ページ処理のたびにサーバーがメモリを食いつぶす。

---

## 3. 制約と前提

- ホスト: **Windows 11 Home**。**GPU は RTX 3060 12GB**（v1 の GTX 1650 4GB は更新）。CPU は i7-6700、RAM 40GB を想定。Python 3.11.9、Node.js 24 LTS、ffmpeg、rclone、Caddy を導入する。rclone は導入済み（`D:\rclone-v1.73.1\rclone.exe`）で PATH に通す。
- スマホ: 主対象は **iPhone**。M0 で iOS Safari / PWA のバックグラウンド再生を実機検証する。Android も動作対象だが、受け入れ検証は iPhone を優先する。
- ネットワーク: 既存 VPN は **WireGuard**。Caddy の内部 TLS を既定とし、VPN 内でも HTTPS を終端する。
- M0 の検証本: **横書き日本語の実本 1 冊**。具体的なファイルは M0 開始時にユーザーが指定する。
- PWA の Service Worker とインストールには HTTPS が必須。VPN 内でも TLS を終端する。
- 単一ユーザー。同時に 1 冊を処理・再生する想定。
- 対象ファイルは PDF のみ。EPUB / CBZ / 画像フォルダは対象外。
- 本の言語は日本語または英語。日英混在は文単位で判定する。
- 個人利用の範囲。著作権法上の私的利用を前提とし、配布・共有機能は作らない。
- **GPT-SoVITS v2 をローカルサービスとして常駐**させる。`api_v2.py` を `127.0.0.1:9880` で起動し、モデルと参照音声はローカルに固定する。
- 参照音声は **3〜10 秒**（公式は 5 秒程度を推奨）。M0 は `smart_speaker_ts` の `assets/voices/ref_ja.wav` を `data/voices/ref_ja.wav` にコピーして使い、M1 以降は専用のナレーター参照音声に差し替えられる。参照音声の利用権は別途確認する。
- **TTS のフォールバックは持たない**。GPT-SoVITS が使えないときはジョブを失敗させ、キャッシュ済みの章だけ再生する。
- OCR は Google Document AI を既定とする。月 1,000 ページまで無料、超過は従量課金。NDLOCR / Tesseract は CLI アダプタとして用意する。
- **アプリのバックエンドは TypeScript**。GPT-SoVITS と NDLOCR は別プロセス（Python / Docker / CLI）であり、アプリコードには Python を入れない。
- MuPDF.js は **AGPL-3.0-or-later**（商用ライセンスあり）。v1 の PyMuPDF も AGPL なので、個人利用では同じ条件。配布時は商用ライセンスまたは pdfjs-dist を検討する。
- Node.js は **24 LTS**、ESM（`"type": "module"`）。`mupdf` は ESM-only のため、CommonJS 構成にしない。
- パッケージ管理は npm workspaces。`pnpm` は未導入のため使わない。
- 外部 API の料金・利用規約は変わり得る。実装時に最新情報を確認する。

---

## 4. 検討した方式と選択

### 4.1 全体方式

| 方式 | 内容 | 長所 | 短所 | 判定 |
|---|---|---|---|---|
| A | 既存アプリに任せる | 開発不要 | 日本語スキャンの精度・声・処理を制御できない | 不採用 |
| B | PC で一括変換し、音声 / EPUB を Drive に戻す | 確実、オフライン、実装が小さい | 検索と再生が別アプリ | 不採用（処理部品は C に流用） |
| **C** | **自宅 PC 上の Web アプリ（PWA）** | **検索→再生が一画面。iPhone 主対象。ストア不要** | **PC 起動が必要。実装量は B の 2〜3 倍** | **採用** |
| D | クラウド常時稼働（Cloud Run + GCS） | どこでも聴ける | 月額、OAuth、セキュリティ、運用が過剰 | 不採用 |

### 4.2 TTS エンジン

| エンジン | 方式 | 長所 | 短所 | 判定 |
|---|---|---|---|---|
| edge-tts | Microsoft Edge の非公式 API | 無料、日本語品質が実用的、導入が軽い | **非公式 API の供給リスク**（仕様変更・レート制限・停止） | **不採用（v2 で廃止）** |
| Google Cloud TTS | 公式クラウド API | 安定、声が多い、公式サポート | 従量課金、本文が Google へ送信される、フォールバック運用が増える | 不採用（フォールバックなしの方針） |
| **GPT-SoVITS v2** | **ローカル推論（`api_v2.py`）** | **MIT、参照音声で声質固定、ja/en 同一声、無料、ローカル完結** | **GPU / VRAM、生成時間、品質ばらつき、混在文が苦手、セットアップが重い** | **採用** |
| VOICEVOX | ローカル推論 | 日本語品質、無料 | 参照音声クローン不可、ja/en 同一声にできない、英語が弱い | 不採用 |
| Qwen3-TTS | ローカル推論 | 多言語クローン、品質 | RTF 3.45 で会話・長編に不向き | 不採用 |
| Kokoro-82M | ローカル推論 | 高速、軽量 | 参照音声クローン不可、ja/en で別話者 | 不採用 |

**GPT-SoVITS を採用する理由**: 参照音声 3〜10 秒で声質を固定でき、日本語の参照音声のまま英語も読める（cross-lingual）。`smart_speaker_ts` で RTX 3060 12GB の実測（RTF 0.45 / 0.49、ja↔en 類似度 1.000、VRAM 約 3.9GB）があり、ローカル完結・MIT で運用できる。書籍の長編ナレーションは章単位の事前生成なので、会話ほどの低遅延は不要。RTF 0.5 は許容範囲と判断する。

### 4.3 バックエンド言語

| 方式 | 内容 | 長所 | 短所 | 判定 |
|---|---|---|---|---|
| Python 継続 | FastAPI + SQLAlchemy + PyMuPDF | PDF / OCR / 既存実装の実績 | フロントと別言語、型の二重管理 | 不採用（v2 の目的に反する） |
| **TypeScript 一本** | **Node.js 24 + Fastify + MuPDF.js + Drizzle** | **フロントと言語統一、型・検証・ビルドを揃えられる、OpenAPI から型生成** | **PDF は WASM、性能・メモリを M0 で検証する必要** | **採用** |
| TS + Python PDF ワーカー | API は TS、PDF だけ Python | PDF の実績を維持 | 2 言語・2 ランタイム、配布・運用が複雑 | 不採用（M0 で MuPDF.js が要件を満たさない場合の contingency） |

### 4.4 PDF 処理

| 方式 | 長所 | 短所 | 判定 |
|---|---|---|---|
| **MuPDF.js（公式 `mupdf`）** | **描画・構造化テキスト・TOC・画像ブロック・パスワード対応。PyMuPDF に近い API。AGPL は v1 と同じ** | **WASM の性能・メモリを実測する必要。ESM-only。バンドルが大きい** | **採用** |
| pdfjs-dist | Apache-2.0、実績、TOC / テキスト抽出 | 300 DPI 描画に canvas 実装が必要。画像被覆率・見開き分割を自前実装。メモリ管理が難しい | contingency |
| Python PyMuPDF ワーカー | PDF の実績が最も高い | 2 言語・2 ランタイム | contingency |

### 4.5 API / DB

| 層 | 採用 | 理由 |
|---|---|---|
| HTTP | Fastify 5 | プラグイン（cookie / static / rate-limit / swagger）が揃い、Node で実績がある。単一ユーザーに十分 |
| スキーマ | TypeBox + `@fastify/swagger` | JSON Schema ネイティブ。1 つのスキーマからランタイム検証・型・OpenAPI を生成できる |
| API 型 | `openapi-typescript` | フロントエンドの型を OpenAPI から生成し、バックエンド変更を検出できる |
| DB | SQLite WAL + Drizzle ORM + better-sqlite3 | 単一ユーザー・単一プロセスに最適。型安全なスキーマとマイグレーション。`better-sqlite3` は同期 API でジョブワーカーと相性が良い |
| マイグレーション | `drizzle-kit` | TypeScript のスキーマから SQL を生成・適用 |
| 認証 | Argon2 + `@fastify/cookie` | 単一パスワードのハッシュと署名付きセッション Cookie |
| ジョブ | in-process の優先度付きキュー | 単一ユーザー・単一ワーカー。Redis / BullMQ は導入しない |
| 音声 | ffmpeg / ffprobe（CLI） | WAV → MP3、章結合、duration 計測。v1 と同じ |
| テスト | Vitest + Fastify inject + Playwright | 単体・統合・E2E を TypeScript で統一 |
| Lint / 型 | ESLint + Prettier + `tsc --noEmit` | v1 の Ruff / mypy に相当 |

---

## 5. システム概要

### 5.1 構成図

```text
[iPhone PWA]
     |
     | HTTPS（WireGuard VPN）
     v
[Caddy（内部 TLS）]
     | 127.0.0.1:8000
     v
[Fastify / TypeScript バックエンド] ---- [SQLite（WAL）]
     |                                      books / chapters / jobs / progress
     |                                      voice_profiles / tts_cache / settings
     +-- [ビルド済み SPA の静的配信]
     +-- [章 MP3 の Range 配信]
     +-- [SSE（ジョブ・本・章の更新）]
     |
     +-- [単一ジョブワーカー（in-process、優先度付き）]
             |
             +-- rclone  --> Google Drive（読み取り専用）
             +-- mupdf（MuPDF.js / WASM）--> PDF 解析・ページ画像化
             +-- @google-cloud/documentai --> OCR（NDLOCR / Tesseract は CLI）
             +-- TypeScript テキスト処理 --> クリーニング・章・文
             +-- GPT-SoVITS api_v2（127.0.0.1:9880）--> 文単位 WAV
             +-- ffmpeg / ffprobe --> 章 MP3 + 文タイミング JSON
```

### 5.2 処理の流れ

1. スマホで本を検索する。Drive の一覧は rclone で取得し、SQLite にキャッシュしたものを検索する。
2. 本を選ぶと `import` ジョブが作られる。
3. サーバーが PDF をダウンロードし、MuPDF.js でページごとにテキスト層の有無を判定する。
4. テキスト層がないページだけ 300 DPI で画像化し、Document AI で OCR する。
5. ページごとの OCR 生データを保存し、柱・ノンブル・ルビを整形する。
6. 章と文に分割し、文ごとの読み上げ用テキストを作る。
7. 章の TTS 要求時に GPT-SoVITS で文単位の WAV を生成し、MP3 に変換してキャッシュする。文の MP3 を章に結合し、タイミングを保存する。
8. PWA が章音声をストリーミング再生し、文のハイライトと再生位置を同期する。
9. 再生位置と章の状態をサーバーに保存し、別端末・翌日でも続きから再生できる。

### 5.3 信頼境界

- スマホと自宅 PC の間は VPN + HTTPS。
- 自宅 PC 内では、書籍ファイル・OCR テキスト・音声・参照音声はローカルに保持。
- **OCR 時のみ**ページ画像が Google Document AI に送信される。TTS の本文・参照音声は外部に送らない。
- GPT-SoVITS のモデル・`api_v2.py`・参照音声はローカルに固定し、外部 API へは送らない。
- rclone のトークン、サービスアカウント鍵、アプリパスワード、GPT-SoVITS の参照音声パスはバックエンドのみが保持し、フロントエンドには渡さない。
- ローカル OCR のみで運用したい場合は、Tesseract / NDLOCR に切り替えられる（品質は Document AI より劣る可能性がある）。

---

## 6. スタック決定: TypeScript 一本 + GPT-SoVITS サービス

### 6.1 層と技術

| 層 | 言語 / 技術 | 役割 |
|---|---|---|
| API / ジョブ | Node.js 24 LTS + TypeScript 5 + Fastify 5 | Drive 取得、PDF 解析、OCR、テキスト整形、TTS 呼び出し、音声結合、ジョブ管理、API |
| PDF | **`mupdf`（MuPDF.js / WASM）** | ページ数・TOC・テキスト抽出・画像ブロック・ページ描画 |
| OCR | **`@google-cloud/documentai`** + CLI アダプタ | ページ画像の OCR、NDLOCR / Tesseract の差し替え |
| DB | SQLite WAL + Drizzle ORM + better-sqlite3 | books / chapters / jobs / progress / voice_profiles / tts_cache |
| API 契約 | TypeBox + `@fastify/swagger` → `openapi-typescript` | バックエンドの型からフロントエンドの型を生成 |
| TTS | **GPT-SoVITS v2（`api_v2.py`）** | 参照音声で声質を固定し、文単位の WAV を生成 |
| 音声 | ffmpeg / ffprobe | WAV → MP3、章結合、タイミング計測 |
| フロントエンド | TypeScript + React + Vite | PWA、検索 UI、ジョブ表示、音声プレイヤー、オフラインキャッシュ |
| 配信 | Caddy（内部 TLS）+ WireGuard | HTTPS 終端、VPN 内アクセス |

### 6.2 TypeScript をバックエンドに選ぶ理由

- フロントエンドと同じ言語・型・ビルドチェーンに統一できる。OpenAPI からフロントの型を生成すれば、API の変更を型で検出できる。
- Fastify + TypeBox は JSON Schema ネイティブで、ランタイム検証・型・OpenAPI を 1 つのスキーマから生成できる。
- Node.js の MuPDF.js は、v1 の PyMuPDF に近い API（構造化テキスト、TOC、画像ブロック、描画、パスワード）を持つ。
- Document AI の公式 Node.js SDK があり、OCR を TypeScript から直接呼べる。
- SQLite + Drizzle + better-sqlite3 は単一ユーザー・単一プロセスに十分で、ジョブワーカーと相性が良い。
- GPT-SoVITS は HTTP サービスなので、バックエンドの言語に依存しない。`smart_speaker_ts` と同じ呼び方で連携できる。
- テスト・Lint・型検査を TypeScript に統一でき、`tsc --noEmit` / ESLint / Vitest / Playwright で一貫して検証できる。

### 6.3 却下した構成

- **Python 継続（v1）**: PDF / OCR の実績はあるが、フロントエンドと別言語になり、型の二重管理が残る。v2 の目的（TS 一本化）に反する。
- **TS + Python PDF ワーカー**: PDF の実績は最も高いが、2 言語・2 ランタイムの運用になる。MuPDF.js が M0 の要件を満たさない場合の contingency として残す。
- **NestJS**: DI / デコレータ / モジュール構成は単一ユーザーの小規模アプリには過剰。Fastify の方が軽く、プラグインで十分。
- **tRPC**: フロントとバックエンドの型共有は強力だが、音声の Range 配信・SSE・静的配信は REST のままになり、API 契約が二重化する。OpenAPI を唯一の契約にする方針を優先する。
- **Hono**: 軽量で型も強いが、単一プロセスの Node サービスで必要な cookie / static / rate-limit / swagger のプラグインが Fastify ほど揃っていない。Fastify を採用する。
- **Next.js / Remix**: フルスタックフレームワークは PWA の静的配信とジョブワーカーには過剰。Vite + Fastify の分離構成を維持する。

### 6.4 リポジトリ構成

```text
TestOCR/
  package.json                 # npm workspaces
  package-lock.json
  config.example.toml
  Caddyfile
  README.md
  backend/
    package.json
    tsconfig.json
    drizzle.config.ts
    drizzle/                   # 生成 SQL / マイグレーション
    src/
      server.ts
      config.ts
      db/
        schema.ts
        migrate.ts
      api/
        routes/
        schemas/
      auth/
      services/
        drive/
        pdf/
        ocr/
        text/
        tts/
        audio/
        jobs/
      static/                  # ビルド済みフロントエンドの配置先
    tests/
  frontend/
    package.json
    vite.config.ts
    src/
      main.tsx
      app.tsx
      routes/
      components/
      features/
      lib/
    public/
  shared/                      # 任意: ドメイン型・定数
    package.json
    src/
  data/                        # 実行時データ。バックエンド対象
  docs/
```

- workspace は `backend` / `frontend` / `shared`。npm workspaces で依存を解決する。
- TypeScript は ESM。`backend` は `tsx`（開発）と `tsup` または `tsc`（ビルド）を使う。
- フロントエンドのビルド成果物を `backend/src/static` に置き、Fastify が SPA フォールバック付きで配信する。
- `data/`、`.env`、サービスアカウント鍵、`node_modules/`、ビルド成果物、GPT-SoVITS のモデルファイルはバージョン管理しない。
- `package-lock.json` をコミットし、依存を固定する。GPT-SoVITS はコミット / モデルファイルのバージョンを README に記録する。

---

## 7. コンポーネント設計

### 7.1 Drive ソース（rclone）

v1 と同じ。TypeScript の `child_process` から rclone を呼ぶ。

- リモート名: `gdrive`（例）。スコープは `drive.readonly`。
- 検索対象ルート: `GDRIVE_ROOT`（例: `Books`）。空なら Drive 全体の PDF。
- 一覧: `rclone lsjson gdrive:Books --recursive --files-only --include "*.pdf" --hash` 相当。`Path`, `Name`, `Size`, `ModTime`, `Hashes.MD5` を取得する。
- 取得結果を `drive_files` テーブルに保存し、検索はローカル DB に対して行う。一覧の有効期限は既定 10 分。
- 検索はファイル名・パスの部分一致。NFKC 正規化、大文字小文字の無視、ひらがな→カタカナの正規化を行う（表示名は元のまま）。
- ダウンロード: `rclone copyto` で `data/books/<book_id>/source.pdf` に保存。サイズと MD5 を照合する。同一内容は SHA-256 で重複判定する。
- 元ファイルが更新された場合は、サイズ・更新日時・MD5 の変化を検出し、UI に「更新あり」を表示する。
- `DriveSource` インターフェースを定義し、本番は `RcloneDriveSource`、テストは `LocalFolderSource` を使う。将来 Google Drive API に直接切り替える場合もこの境界だけを差し替える。
- 子プロセスの出力は **UTF-8 でデコード**する（Windows の既定コードページで日本語パスが化けるのを防ぐ）。

### 7.2 PDF 取り込みとページ解析（MuPDF.js）

- 暗号化 PDF は `needsPassword()` で検出し、`authenticatePassword(password)` で認証する。パスワードは UI から一時的に受け付ける。DRM 解除は行わない。
- MuPDF.js でページ数・ページサイズ・回転・メタデータ・TOC（`loadOutline()`）を取得する。
- ページごとに構造化テキストを抽出し、次で OCR 要否を判定する。
  - 抽出文字数が既定 40 文字未満 → 画像ページとして OCR。
  - 置換文字 `\ufffd` や制御文字の比率が高い → OCR。
  - 画像ブロックの被覆率が高く、テキストが僅か → OCR。
- 画像ブロックは `toStructuredText` の `preserve-images` 相当のオプションで取得し、bbox からページ面積に対する被覆率を計算する。
- ユーザーが本単位で「強制 OCR」を指定できる。
- OCR 対象ページは 300 DPI（設定 200〜400）で JPEG 品質 90 に描画する。`page.toPixmap(Matrix.scale(dpi / 72, dpi / 72), ColorSpace.DeviceRGB)` を使い、1 ページずつ処理する。
- ページ画像は OCR 後に削除し、生 OCR JSON のみ保存する（M0 の品質確認ではデバッグ設定で保持可能）。
- 見開きページ:
  - ページの横幅 / 高さが既定 1.15 を超える場合、見開きと判定して中央で左右に分割する。
  - 日本語書籍は右ページ → 左ページの順、英語書籍は左 → 右の順で OCR する。
  - 分割は設定で無効化できる。ページ番号は PDF ページ番号を保持し、分割半分のインデックスも記録する。
- 傾き補正・余白トリミングは任意設定。既定は無効（OCR エンジン側の補正に任せる）。
- ページごとの処理結果を `book_pages` に保存し、進捗と再処理の単位にする。
- **WASM メモリ管理**: `Document`, `Page`, `StructuredText`, `Pixmap`, `Image`, `DisplayList` は使い終わったら `destroy()` する。`try/finally` で解放し、ページ処理のたびにメモリが増えないことをテストする。
- `mupdf` は ESM-only。バックエンドを ESM で構成し、バンドル時に WASM を読み込めるようにする。
- TOC のページ番号は MuPDF.js の値を 1 始まりに正規化する。実際の仕様は M0 で確認し、テストで固定する。

### 7.3 OCR

#### 共通インターフェース

```text
OcrEngine.recognize(image, pageRef, languageHint) -> OcrResult
OcrResult:
  text
  blocks[]: { text, bbox, confidence, direction, font_size? }
  detectedLanguages[]
  engine
```

- ページ画像を 1 枚ずつ渡す。PDF 全体を一度に送る方式は、ページ数の上限・GCS 経由のバッチ・部分失敗時の再開が複雑になるため採用しない。
- ページ単位で生 JSON を `data/books/<id>/ocr/<page>.json.gz` に保存する。再章分割・エンジン比較・TTS の作り直しで再 OCR しない。
- 失敗時は 2 回まで指数バックオフで再試行し、それでも失敗したらそのページをエラーとして記録して続行する。章全体を止めない。UI に失敗ページを表示する。

#### 既定: Google Document AI（Node.js SDK）

- パッケージ: `@google-cloud/documentai`（v10 系）。
- プロセッサ: Enterprise Document OCR（または同等の OCR プロセッサ）。
- リージョン: 利用可能な最寄りリージョン（例: `asia-northeast1` が使えるか実装時に確認）。使えなければ `us`。
- 認証: サービスアカウント JSON。IAM は `roles/documentai.apiUser`。`GOOGLE_APPLICATION_CREDENTIALS` をバックエンドの起動時に設定する。
- 入力: ページ画像（1 ページ、JPEG、base64）。オンライン処理のページ上限を避ける。
- 出力: `document.text`、ページ / ブロック / レイアウト、信頼度、検出言語。読み順はエンジンの順序を基本とし、座標から補正する。
- コスト管理:
  - Enterprise Document OCR は **月 1,000 ページまで無料**。超過分は 1,000 ページあたり約 $1.50（最新の公式料金ページで確認する）。
  - Google AI Plus は Document AI の支払いには使えない。
  - 月次の予算アラートを設定する。
  - 取り込み前にページ数と概算コストを UI に表示する。
  - OCR 生 JSON をキャッシュし、再 OCR を避ける。
- レート制限・429・5xx に対してリトライとバックオフを行う。

#### 代替: NDLOCR / Tesseract

- NDLOCR は日本語縦書き・書籍スキャンに強い。Docker / CLI で提供され、GPU 推奨。アプリからは CLI または HTTP で呼ぶ。
- Tesseract は横書きの英語・日本語の簡易フォールバック。`jpn+eng`、PSM は 3。
- どちらも `OcrEngine` アダプタとして実装し、本単位でエンジンを切り替えられるようにする。
- ローカル OCR のみで運用したい場合は、Document AI を無効化して Tesseract / NDLOCR を使う。品質は M0 で比較する。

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

### 7.4 テキスト整形・章分割・文分割

v1 のルールを TypeScript モジュールに移植する。

#### 柱・ノンブル除去

- 各ページの上部・下部 10% に現れる行を正規化して集計し、30% 以上のページで繰り返される行を柱・フッターとして除去する。
- ページ番号は `^\s*[-–—]?\s*\d+\s*[-–—]?\s*$` などのパターンと位置の一貫性で除去する。
- 目次ページは「目次」「Contents」を検出し、TTS 対象から既定で除外する（表示はする）。M0 では簡易判定、M1 で設定 `skip_toc_tts` を実装する。

#### 章分割

優先順位:

1. PDF のしおり（`loadOutline()`）があれば、章タイトルと開始ページに対応付ける。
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
- 長すぎる文（日本語 300 文字 / 英語 500 文字超）は読点・カンマで分割する。GPT-SoVITS の 1 リクエストはこの文単位を基本とする。
- 段落区切りは OCR ブロックの切れ目から推定し、TTS の間隔に反映する。

#### 言語判定と TTS 用テキスト

- 文単位でスクリプトを判定する。ひらがな・カタカナを含めば日本語、ラテン文字のみなら英語。漢字のみは日本語として扱う。
- 本の既定言語は本文全体から自動判定し、ユーザーが上書きできる。
- TTS の `text_lang` は次のように決める。
  - 完全に英語の文 → `en`
  - 日本語の文 → `ja`
  - 日英混在の文 → 本の既定言語（日本語の本なら `ja`）。混在文を 1 リクエスト内で `auto` にしない。
- TTS 用テキストは表示用と分けて保存する。
  - NFKC 正規化
  - ページ番号・柱・ルビの除去
  - URL の除去（設定）
  - 連続空白・改行の正規化
  - ユーザー辞書（正規表現 → 読み）の適用
- 表示用テキストは元の表記を極力保持する。

### 7.5 TTS と音声生成（GPT-SoVITS）

#### 基本方針

- **文単位で音声を生成し、章単位に結合する。** 文ごとのタイミング、部分的な再生成、声の変更、失敗箇所の特定が容易になる。
- GPT-SoVITS は文単位の WAV を返す。ffmpeg で MP3 に変換し、content hash でキャッシュする。
- 章の音声は、文音声を ffmpeg で結合して 1 本の MP3 にする。文間 120 ms、段落間 400 ms の無音を挿入する。
- 出力は **MP3 96 kbps / 24 kHz / モノラル**（設定で 64〜128 kbps）。ブラウザと iOS の互換性を優先する。
- 再生速度はクライアント側の `playbackRate` で変更する。TTS は等速で生成し、キャッシュを再利用する。
- 章の再生開始時に次の章の TTS を低優先度で先読みする。
- 「全章を音声化」ジョブも用意する。対話的な章 TTS はバックグラウンド処理より優先する。
- **TTS の並列数は 1**。GPT-SoVITS は GPU を占有するため、複数リクエストを並列に投げない。`parallel_infer` は 1 リクエスト内の推論並列化として有効にする。

#### GPT-SoVITS サービス

- `api_v2.py` を `127.0.0.1:9880` で起動する。`smart_speaker_ts` と同じサービスを共用できる。
- モデルは GPT-SoVITS v2 を固定。`smart_speaker_ts` で実測済みの構成を使う。
- 参照音声は 3〜10 秒の WAV。`prompt_text` は参照音声の書き起こし。`prompt_lang` は参照音声の言語。
- 参照音声・モデル・`api_v2.py` のバージョンを固定し、更新は明示的な操作にする。モデルファイルはローカルにバックアップする。
- 起動には数十秒かかる。アプリの起動時または TTS ジョブ開始時にウォームアップし、`/docs` の生存確認と短い合成テストを行う。
- 生死確認: `GET /docs`（FastAPI）または `/health`（実装されていれば）。タイムアウトは既定 3 秒。
- 障害時: ジョブを `error` にし、UI に「GPT-SoVITS に接続できません」と表示する。キャッシュ済みの章は再生できる。フォールバック TTS は使わない。

#### リクエスト

```json
{
  "text": "文のテキスト",
  "text_lang": "ja",
  "ref_audio_path": "D:/LLMProjects/TestOCR/data/voices/ref_ja.wav",
  "prompt_text": "参照音声の書き起こし",
  "prompt_lang": "ja",
  "text_split_method": "cut5",
  "batch_size": 1,
  "media_type": "wav",
  "streaming_mode": false,
  "speed_factor": 1.0,
  "parallel_infer": true
}
```

- `streaming_mode=false` で全文の WAV を受け取る。章の結合・キャッシュ・タイミング計算が単純になる。
- `media_type=wav` を必須にする。応答が RIFF/WAVE でなければエラーにする。
- タイムアウトは既定 120 秒（長い文・初回ウォームアップを考慮）。接続失敗・5xx・429 は 2 回まで指数バックオフで再試行する。
- `text_lang` は文ごとに決める。`auto` は使わない（混在文で壊れるため）。

#### 参照音声と声質

- M0 は `smart_speaker_ts` の `assets/voices/ref_ja.wav` を `data/voices/ref_ja.wav` にコピーして使う（存在しない場合はユーザーが 3〜10 秒の WAV を用意する）。M1 以降は `data/voices/narrator-ja.wav` など専用の参照音声に差し替えられる。
- 参照音声は 3〜10 秒、単一話者、雑音が少ない WAV。書き起こし（`prompt_text`）と一致させる。
- 参照音声を変えると声質が変わる。変更時は新しい `voice_profile_hash` を発行し、古いキャッシュは再利用しない。
- 参照音声の利用権（自分の声 / 許諾済みの声 / VOICEVOX 音源など）を確認する。実在人物の声を無断でクローンしない。
- RVC は本番では使わない。必要になった場合のみ、M2 以降に任意の後処理として追加する。
- `smart_speaker_ts` は GPT-SoVITS の後に RVC を挟む設定を持つが、書籍側は GPT-SoVITS の `/tts` を直接呼ぶため、RVC 後の声にはならない。必要なら書籍側でも RVC を追加する。

#### キャッシュ

- 文キャッシュのキー:
  `SHA-256("gpt_sovits|" + model_version + "|" + SHA-256(reference_wav) + "|" + prompt_text + "|" + prompt_lang + "|" + speed + "|" + normalized_text)`
- 保存先: `data/tts_cache/<key>.mp3`。
- `voice_profiles` テーブルに、`voice_profile_hash`, `engine`, `model_version`, `reference_wav`, `reference_sha256`, `prompt_text`, `prompt_lang`, `speed`, `created_at` を保存する。
- 章音声: `data/books/<id>/audio/<chapter_idx>/<voice_profile_hash>.mp3`
- タイミング: `data/books/<id>/timings/<chapter_idx>/<voice_profile_hash>.json`
- 声・モデル・速度を変えた場合は別ファイルとして生成し、新しい声を優先する。古い音声はキャッシュ上限に従って削除する。
- `tts_cache` テーブル: `key`, `engine`, `model_version`, `voice_profile_hash`, `path`, `duration_ms`, `last_used_at`。

#### タイミング

- 各文音声を ffprobe で duration 計測し、無音を加えた累積時間から `start_ms` / `end_ms` を作る。
- 章のタイミング JSON を保存し、PWA のハイライトとタップシークに使う。
- 章音声の再生成時はタイミングも同時に更新する。
- GPT-SoVITS は単語境界を返さないため、タイミングは文単位。単語ハイライトが必要になった場合は強制アライメントを M2 以降で検討する。

#### 音声ファイルとエクスポート

- 章音声: `data/books/<id>/audio/<chapter_idx>/<voice_profile_hash>.mp3`
- タイミング: `data/books/<id>/timings/<chapter_idx>/<voice_profile_hash>.json`
- M2 で M4B（章マーカー・カバー付き）の書き出しを追加する。iOS の PWA バックグラウンド再生に制約がある場合のネイティブプレイヤー向けフォールバック。
- 生成時間の目安: RTF 0.45〜0.49（RTX 3060 12GB）。10 分の章で約 5 分、10 時間の本で約 5 時間。初回章の待ちを許容し、M2 で「最初の数文から再生を始める」progressive playback を検討する。

### 7.6 音声結合と配信

- 文 MP3 を ffmpeg の concat デマルチプレクサで結合し、章 MP3 を作る。パスは絶対パスで渡す。
- 文間 120 ms、段落間 400 ms の無音を挿入する。無音も ffprobe で実測し、タイミングに反映する。
- 出力は MP3 96 kbps / 24 kHz / mono。`audio_bitrate` で 64〜128 kbps を設定できる。
- 章 MP3 は HTTP Range に対応し、`ETag` と `Cache-Control: private, max-age=31536000, immutable` を付ける。ファイル名に `voice_profile_hash` を含める。
- 音声のレスポンスは認証必須。VPN + セッション Cookie の両方を通す。
- M2 でオフライン音声のダウンロードと Cache API 保存を追加する。

### 7.7 保存とデータモデル

#### ファイル配置

```text
data/
  app.db
  logs/
  voices/
    ref_ja.wav
    narrator-ja.wav          # M1 以降の専用参照音声
  books/
    <book_id>/
      source.pdf
      cover.jpg
      pages/<page_no>.jpg    # M0 の品質確認用。M1 では OCR 後に削除
      ocr/<page_no>_<part>.json.gz
      audio/<chapter_idx>/<voice_profile_hash>.mp3
      timings/<chapter_idx>/<voice_profile_hash>.json
  tts_cache/<key>.mp3
  tmp/
```

#### テーブル

**drive_files**

| 列 | 型 | 説明 |
|---|---|---|
| path | TEXT PK | rclone 上のパス |
| path_normalized | TEXT | 検索用の正規化パス（NFKC / casefold / かな正規化） |
| name | TEXT | ファイル名 |
| name_normalized | TEXT | 検索用の正規化ファイル名 |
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
| title_normalized | TEXT | 検索用の正規化タイトル |
| author | TEXT | 著者（編集可能） |
| author_normalized | TEXT | 検索用の正規化著者 |
| language | TEXT | `ja` / `en` / `mixed` |
| page_count | INTEGER | PDF ページ数 |
| status | TEXT | `queued` / `downloading` / `analyzing` / `ocr_running` / `text_processing` / `ready` / `error` |
| cover_path | TEXT | カバー画像 |
| error | TEXT | 直近のエラー |
| created_at | TEXT | 作成時刻 |
| updated_at | TEXT | 更新時刻 |

- 検索用の正規化列: `drive_files.name_normalized` / `path_normalized`、`books.title_normalized` / `author_normalized`。保存時に NFKC・casefold・ひらがな→カタカナを適用し、`q` も同じ正規化で部分一致する。それぞれにインデックスを付ける。タイトル・著者の編集時も正規化列を更新する。
- 先頭ワイルドカードの部分一致はインデックスが効きにくいが、単一ユーザー・数千件規模では許容する。件数が増えたら M2 の FTS5 に移行する。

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
| voice_profile_hash | TEXT | この章の声プロファイル |
| tts_status | TEXT | `missing` / `queued` / `running` / `ready` / `error` |
| audio_path | TEXT | 章音声のパス |
| timings_path | TEXT | タイミング JSON のパス |
| audio_duration_ms | INTEGER | 章音声の長さ |
| error | TEXT | TTS エラー |

**voice_profiles**

| 列 | 型 | 説明 |
|---|---|---|
| hash | TEXT PK | プロファイルの SHA-256 |
| engine | TEXT | `gpt_sovits` |
| model_version | TEXT | 例: `v2` |
| reference_wav | TEXT | 参照音声のパス |
| reference_sha256 | TEXT | 参照音声の SHA-256 |
| prompt_text | TEXT | 参照音声の書き起こし |
| prompt_lang | TEXT | 参照音声の言語 |
| speed | REAL | 話速 |
| created_at | TEXT | 作成時刻 |

**jobs**

| 列 | 型 | 説明 |
|---|---|---|
| id | TEXT PK | ULID |
| book_id | TEXT | 対象の本 |
| payload_json | TEXT | ジョブ種別ごとの対象（`chapter_idx`, `chapter_idxs`, `force`, `drive_path` など） |
| settings_json | TEXT | ジョブ作成時の設定スナップショット（OCR / TTS の関連値） |
| voice_profile_hash | TEXT | TTS ジョブの声プロファイル。TTS 以外は NULL |
| attempt | INTEGER | 実行回数（初回 1、retry ごとに +1） |
| type | TEXT | `import` / `tts_chapter` / `tts_book` / `reprocess` |
| status | TEXT | `queued` / `running` / `done` / `error` / `canceled` |
| current | INTEGER | 進捗（ページ / 文） |
| total | INTEGER | 総数 |
| message | TEXT | 表示メッセージ |
| error | TEXT | エラー詳細 |
| cancel_requested | INTEGER | キャンセル要求 |
| created_at | TEXT | 作成時刻 |
| updated_at | TEXT | 更新時刻 |

**job_events**

| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | 連番 |
| job_id | TEXT | jobs.id |
| seq | INTEGER | ジョブ内の連番 |
| level | TEXT | `info` / `warn` / `error` |
| message | TEXT | ページ番号・文番号・エラー種別だけ。本文は書かない |
| created_at | TEXT | 作成時刻 |

- 1 ジョブあたり既定 500 件まで。古いものから削除する。
- ジョブの主要イベント（queued / started / stage / progress / retry / error / done / canceled）を記録する。
- ジョブ削除時に一緒に削除する。

- ジョブ履歴の保持: 完了 / キャンセルは `job_history_days`（既定 90 日）または `job_history_max`（既定 100 件）を超えたら削除する。`error` は `job_error_history_days`（既定 180 日）まで残す。`queued` / `running` は削除しない。
- 起動時と 1 日 1 回、古いジョブと `job_events` を削除する。UI の「最近のジョブ」は保持範囲内だけを表示する。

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
| key | TEXT PK | 文キャッシュキー |
| engine | TEXT | `gpt_sovits` |
| model_version | TEXT | モデル版 |
| voice_profile_hash | TEXT | voice_profiles.hash |
| path | TEXT | MP3 パス |
| duration_ms | INTEGER | 長さ |
| last_used_at | TEXT | 最終利用 |

**settings**

| 列 | 型 | 説明 |
|---|---|---|
| key | TEXT PK | 設定キー |
| value | TEXT | JSON 値 |

- SQLite は WAL モード、`busy_timeout=5000`。
- スキーマ変更は Drizzle のマイグレーションで管理する。
- 取り込み済み本文の全文検索は M2 で FTS5 を追加する（`chapters` のコピー）。

#### キャッシュと削除

- TTS 文キャッシュは既定 10 GB、章音声は既定 20 GB。合計上限を設定可能。
- 最終利用が古い順に削除する。再生中の章とピン留めした本は削除対象外。
- 元 PDF、OCR JSON、章テキストは自動削除しない。本の削除時のみまとめて削除する。
- ディスク残量が既定 2 GB を下回ったら新規ジョブを停止し、UI に警告する。
- 参照音声・モデルファイル・`api_v2.py` はキャッシュ削除の対象外。別途バックアップする。

### 7.8 API

Fastify + TypeBox で実装し、`@fastify/swagger` から OpenAPI を生成する。フロントエンドの型は `openapi-typescript` で生成する。認証は Cookie セッション。すべて `/api` 配下。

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
| GET | `/api/jobs/{id}` | ジョブ詳細（payload / 進捗 / 直近の `job_events`） |
| POST | `/api/jobs/{id}/cancel` | キャンセル |
| POST | `/api/jobs/{id}/retry` | `error` / `canceled` ジョブを同じ payload で再キュー |
| GET | `/api/events` | SSE（ジョブ・本・章の更新） |
| GET | `/api/settings` | 設定・voice profile・参照音声一覧・読み取り専用項目を取得 |
| PUT | `/api/settings` | ハンバーガーメニューの一括保存（`settings` + `voice`） |
| POST | `/api/beacon` | 終了時のベストエフォート保存（`settings` / `progress`） |
| POST | `/api/cache/purge` | キャッシュ削除（`tts` / `audio` / `all`） |
| GET | `/api/health` | ヘルスチェック（DB / rclone / ffmpeg / MuPDF / GPT-SoVITS / ディスク） |

- エラーは `{ "error": { "code": "...", "message": "..." } }` の形。
- 音声は `Range` リクエストに対応し、`ETag` と `Cache-Control: private, max-age=31536000, immutable` を付ける（ファイル名に `voice_profile_hash` を含むため）。
- SSE が切れた場合に備え、ジョブと本の状態は 2 秒間隔のポーリングでも取得できる。
- 音声のレスポンスは認証必須。VPN + セッション Cookie の両方を通す。
- OpenAPI は `/api/openapi.json`（開発時）またはビルド時に生成し、フロントエンドの型生成に使う。
- `PUT /api/settings` は `{ settings, voice }` を一括で受け取り、TypeBox で検証して `settings` テーブルに保存する。`voice` が変わった場合は新しい `voice_profile_hash` を発行し、`{ settings, voice, voice_profile_hash, requires_regeneration }` を返す。実行中のジョブには影響せず、新しいジョブから適用する。
- `GET /api/settings` は `settings`, `voice`, `references`（`data/voices/*.wav` の一覧）, `readonly`（`tts_engine`, `tts_endpoint`, `tts_model_version`, `tts_concurrency`）を返す。
- `POST /api/beacon` は `navigator.sendBeacon` 専用。`{ type: "settings" | "progress", payload }` を受け取り、設定または再生位置を保存して 204 を返す。same-origin のみ、Cookie 認証、本文は最大 64 KB。秘密情報は受け付けない。
- `POST /api/cache/purge` は設定ドラフトとは独立した即時操作。UI で確認ダイアログを出す。
- 設定の保存は「設定ドロワーを閉じる」操作を主経路とし、`pagehide` 時は `POST /api/beacon` でベストエフォート保存する。

### 7.9 PWA / プレイヤー

#### 画面

1. **ログイン**: パスワード。
2. **ライブラリ**: 取り込み済みの本。カバー、タイトル、進捗、状態、章数を表示。
3. **Drive 検索**: 検索語、再検索、結果一覧（名前・サイズ・更新日時）、取り込みボタン、取り込み済みバッジ。
4. **本の詳細**: カバー、タイトル・著者・言語、ページ数、章一覧、章ごとの音声状態、全章音声化、再処理、削除。
5. **プレイヤー**: 再生 / 一時停止、±15 秒、章送り、速度（0.5〜3.0）、スリープタイマー、次章自動再生、本文表示、文ハイライト、タップシーク。
6. **ジョブ**: 実行中・最近のジョブ、進捗、ログ（直近の `job_events`）、キャンセル、`error` / `canceled` の「再開」。
7. **ハンバーガーメニュー（設定ドロワー）**: 画面のハンバーガーアイコンから開く。表示 / OCR / 音声 / キャッシュ / 辞書 / アカウントをここに集約する。

#### ハンバーガーメニューと設定の保存

- ヘッダーにハンバーガーボタン（`aria-label="メニュー"`, `aria-expanded`）を置く。モバイルは全画面ドロワー、デスクトップは右側のドロワー。
- ドロワーのグループ:
  - 表示: テーマ、本文の文字サイズ。
  - Drive: 検索ルート（`gdrive_root`）。
  - OCR: OCR エンジン、DPI、見開き分割、強制 OCR、ルビ / 柱 / 目次の除去。
  - 音声: 参照音声（`data/voices/*.wav` から選択）、参照テキスト、参照言語、速度。モデル版・エンドポイント・並列数は読み取り専用。
  - キャッシュ: 文キャッシュ / 章音声の上限、「キャッシュを削除」ボタン（即時実行、確認あり）。
  - 辞書: ユーザー辞書（正規表現 → 読み）の編集。
  - アカウント: ログアウト。
  - 詳細設定: 上級者向けの値は折りたたみで表示する。
- 編集は**ドラフト状態**で行い、変更は即時保存しない。テーマと文字サイズだけはプレビューとして即時反映し、破棄時に元へ戻す。
- **ドロワーを閉じる操作（背景タップ、Escape、閉じるボタン）を「終了」とみなし、その時点で一括保存する。**
  - 変更がなければそのまま閉じる。
  - 変更があれば `PUT /api/settings` に `{ settings, voice }` を 1 回送る。成功で閉じ、失敗時は開いたままエラーを表示する。
  - 「破棄」は保存せずに閉じる。破棄前に確認する。
  - 保存中は「保存しています…」を表示し、二重送信を防ぐ。
- 参照音声・参照テキスト・参照言語・速度を変えると新しい `voice_profile_hash` が発行される。`requires_regeneration=true` のときは「既存の章の音声を作り直しますか？」を表示し、必要なら全章 TTS を提案する。実行中のジョブには影響させず、新しいジョブから適用する。
- 秘密情報（`session_secret`, `app_password_hash`, `docai_*` の鍵など）は表示しない。`tts_engine`, `tts_endpoint`, `tts_model_version`, `tts_concurrency` は読み取り専用で表示する。
- アプリ / ページ終了時にドロワーが開いていて未保存の変更がある場合は、`navigator.sendBeacon("/api/beacon", blob)` で `{ type: "settings", payload }` を送る。これはベストエフォートで、主経路はドロワーを閉じたときの保存。
- ドラフトは `localStorage` に一時保存し、再起動時に復元できる。保存成功で削除する。サーバーの設定を正とする。
- アクセシビリティ: フォーカストラップ、Escape で閉じる、タップ領域 44 px 以上、`aria-expanded` の更新。

#### プレイヤーの実装方針

- グローバルに 1 つの `<audio>` 要素を持ち、画面遷移しても再生を継続する。
- 章音声の URL を切り替え、`currentTime` を復元する。
- `Media Session API` でロック画面・通知のメタデータと操作（再生 / 一時停止 / 前後章 / ±15 秒）を設定する。
- 文ハイライトは `timeupdate` を 4 Hz 程度に間引き、タイミング JSON を二分探索して現在文を求める。
- 再生位置は 10 秒ごと、一時停止時、`visibilitychange` 時に `PUT /api/books/{id}/progress` で保存する。`pagehide` では `navigator.sendBeacon("/api/beacon", ...)` に `{ type: "progress", payload }` を送る。
- 速度は `audio.playbackRate`。ピッチはブラウザの保持機能に任せる。
- スリープタイマーは「N 分後」「章の終わり」「本の終わり」から選ぶ。
- 本文は文ごとに `<span>` で描画し、現在文をハイライトする。自動スクロールはオン / オフ。
- 縦書き表示は MVP では行わない（横書き表示のみ）。M2 で `writing-mode: vertical-rl` の表示オプションを検討する。
- フロントエンドの API 型は OpenAPI から生成する。手書きの API 型を持たない。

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

### 7.10 ジョブと進捗

- 単一のワーカーが優先度付きキューを処理する。
  - 高: 現在再生しようとしている章の TTS
  - 中: 取り込み（OCR）
  - 低: 次章の先読み、全章 TTS
- 取り込みジョブは「ダウンロード → 解析 → OCR → テキスト整形 → 章分割」の段階を持ち、ページ / 章単位で進捗を更新する。
- TTS ジョブは文単位で進捗を更新する。章の結合後に `ready` にする。
- **TTS は並列数 1**。GPU を 1 ジョブで占有する。OCR と TTS を同時に走らせない（単一ワーカー）。
- 設定はジョブ作成時にスナップショットする。実行中のジョブは開始時の設定・`voice_profile_hash` のまま完了し、新しいジョブから新しい設定を使う。
- キャンセルはフラグを立て、ページ / 文の区切りで停止する。途中までの OCR JSON と TTS キャッシュは残す。
- サーバー再起動時、`running` のジョブを `queued` に戻す。`payload_json` / `settings_json` / `voice_profile_hash` を保持したまま再キューし、OCR はページ単位、TTS は文単位のキャッシュから再開する。
- ジョブ作成時に `payload_json`（対象章・強制フラグなど）と `settings_json`（OCR / TTS の設定）、`voice_profile_hash` を保存する。再開・再試行はこのスナップショットを使い、現在の設定には依存しない。新しいジョブだけが新しい設定を使う。
- 再開アルゴリズム:
  - `import`: `source.pdf` の存在を確認し、`book_pages` / `ocr/*.json.gz` に完了済みのページがあればスキップする。未完了ページから OCR を続け、テキスト整形・章分割をやり直す。
  - `tts_chapter` / `tts_book`: `payload_json` の対象章と `voice_profile_hash` を使い、`tts_cache` に完了済みの文音声があればスキップする。未完了の文から合成し、最後に章を再結合する。
  - `reprocess`: `payload_json` の再処理フラグに従って対象キャッシュを無効化してから、`import` と同じ手順で再開する。
  - `current` / `total` はジョブ行の値を復元し、キャッシュを走査して実際の進捗に合わせて更新する。
- `error` / `canceled` のジョブは `POST /api/jobs/{id}/retry` で同じ payload / 設定スナップショットのまま `queued` に戻す。`cancel_requested` を 0 にし、`error` をクリアする。完了済みのページ / 文キャッシュは再利用する。
- 再試行時に参照音声ファイルやモデルが削除されていた場合は、そのジョブを `error` にし、参照音声の復元を促す。
- ジョブの主要イベント（queued / started / stage / progress / retry / error / done / canceled）を `job_events` に記録する。本文は書かず、ページ番号・文番号・エラー種別だけにする。1 ジョブ 500 件を上限に古いものから削除する。
- エラーはジョブに保存し、UI に表示する。ページ単位の OCR 失敗は該当ページを記録して続行し、章単位の TTS 失敗はその章を `error` にする。
- GPT-SoVITS の停止・OOM・タイムアウトは TTS ジョブのエラーとして扱い、`message` に再起動手順を表示する。
- SSE で `job.updated` / `book.updated` / `chapter.updated` を配信する。接続ごとのキューが詰まったら古いイベントを捨て、最新状態は API から取り直す。
- GPT-SoVITS のウォームアップ: アプリ起動時または最初の TTS ジョブ開始時に短い合成を行い、モデルロードを待つ。ウォームアップ中のタイムアウトは長めに設定する。

### 7.11 認証・セキュリティ

- **外側の防御**: VPN。インターネットへのポート公開はしない。Windows Firewall で VPN サブネットからのみ 443 を許可する。
- **内側の認証**: 単一パスワード。Argon2 でハッシュ化し、`.env` または `config.toml` に保存。ログイン成功で署名付きセッション Cookie を発行する。
- Cookie: `HttpOnly`, `Secure`, `SameSite=Lax`, 有効期限 30 日。
- ログイン試行は IP あたり 5 回 / 分に制限する（`@fastify/rate-limit`）。
- 変更系 API は `Origin` ヘッダーを検証する。SameSite=Lax と併用する。
- `POST /api/beacon` は same-origin のみ許可し、`settings` / `progress` だけを受け付ける。本文は最大 64 KB、秘密情報は受け付けない。sendBeacon はカスタムヘッダーを付けられないため、Cookie の SameSite=Lax と `Sec-Fetch-Site` / Origin の検証で保護する。
- Drive は読み取り専用スコープ。本の削除・変更は行わない。
- サービスアカウント鍵、rclone トークン、パスワードハッシュ、GPT-SoVITS の参照音声パスはバックエンドのみが保持し、フロントエンドには渡さない。ログにも出さない。
- 本文・OCR テキストをアプリログに記録しない（既定）。エラー時にページ番号とエラー種別のみ記録する。
- OCR は Google Document AI にページ画像を送る。TTS はローカルで完結する。送信先と送信内容を README と設定画面に明記する。
- 個人利用の範囲を超える共有・配布機能は作らない。DRM 解除は行わない。
- **MuPDF.js の AGPL**: 個人利用では問題ない。将来、外部に配布・公開する場合は、AGPL のソース提供義務を満たすか、商用ライセンスを購入するか、pdfjs-dist に切り替える。
- **依存の供給リスク**: `package-lock.json` で npm 依存を固定する。GPT-SoVITS はコミット / モデルファイルのバージョンを固定し、モデルと参照音声をバックアップする。自動更新はしない。

### 7.12 配信・デプロイ

#### ソフトウェア

- Node.js 24 LTS、npm workspaces。
- Python 3.11.9（GPT-SoVITS サービス用。アプリのバックエンドではない）。
- GPT-SoVITS v2（`api_v2.py`、`127.0.0.1:9880`）。
- ffmpeg / ffprobe。
- rclone。
- Caddy（内部 TLS）。
- SQLite（Node の `better-sqlite3` 経由）。

#### 初回セットアップ

- rclone に `gdrive` リモートを追加し、`scope = drive.readonly` にする。
- GCP プロジェクトを作成し、課金を有効化し、Document AI API を有効化し、`roles/documentai.apiUser` のサービスアカウント JSON を作成する。
- GPT-SoVITS をセットアップする。`smart_speaker_ts` の `docs/TTS_MULTILINGUAL.md` と `scripts/start-gpt-sovits.bat` を参考に、`api_v2.py`、モデル、参照音声を配置する。
- Caddy のローカルルート CA を iPhone にインストールする（プロファイル + 証明書信頼設定）。
- `npm install` で workspaces の依存をインストールし、`npm run build` でバックエンドとフロントエンドをビルドする。

#### プロセス

- Fastify を `127.0.0.1:8000` で起動する。
- GPT-SoVITS を `127.0.0.1:9880` で起動する。アプリより先に起動し、`/docs` の準備完了を待つ。
- ジョブワーカーは Fastify と同一プロセスで動かす。単一ユーザー・単一ワーカーなので、Redis / BullMQ は導入しない。
- フロントエンドは `frontend/dist` を `backend/src/static` に配置し、Fastify が SPA フォールバック付きで配信する。
- 起動は Windows のタスクスケジューラ（ログオン時）または NSSM / WinSW。GPT-SoVITS、Fastify、Caddy の起動順をスクリプト化する。
- 終了時はワーカーの現在のページ / 文を保存し、`running` ジョブを `queued` に戻す。

#### HTTPS / VPN

- **既定（既存の WireGuard を使う）**:
  - Caddy を VPN インターフェースで待ち受け、`https://books.home.arpa` などで `tls internal` を使う。DNS が難しければ IP の SAN 付き証明書を使う。
  - Caddy のローカルルート CA を iPhone にインストールして信頼する（プロファイルインストール + 証明書信頼設定）。
- PWA のインストールと Service Worker のため、必ず HTTPS で配信する。
- リバースプロキシから Fastify へは localhost のみ。Fastify は外部インターフェースに bind しない。
- GPT-SoVITS も `127.0.0.1` のみで待ち受け、外部に公開しない。

#### 運用

- `data/` をバックアップ対象にする（DB、元 PDF、OCR JSON、音声、参照音声）。音声は再生成可能なので、容量に応じて除外可。
- GPT-SoVITS のモデルファイルと参照音声は別途バックアップする。
- ヘルスチェック `/api/health` で DB、rclone、ffmpeg、MuPDF.js、GPT-SoVITS、ディスク残量、OCR 設定を確認する。
- ログは `data/logs/` にローテーション付きで保存する。
- 月次で Document AI の利用量と請求を確認する。
- 更新手順: GPT-SoVITS / Fastify / フロントエンドを停止 → 依存更新 → DB マイグレーション → フロントエンドビルド → GPT-SoVITS 起動 → Fastify 起動 → ヘルスチェック。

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
error / canceled -> queued（POST /api/jobs/{id}/retry）
```

- 再起動時: `running -> queued`。payload / 設定スナップショット / `voice_profile_hash` は保持する。
- `error` / `canceled -> queued` は `POST /api/jobs/{id}/retry`。同じ payload / 設定スナップショットで再キューし、OCR / TTS キャッシュから続行する。
- キャンセル要求は `cancel_requested=1` を立て、ワーカーが区切りで停止する。
- GPT-SoVITS の停止・OOM は `error`。再起動後に再実行すると、文キャッシュから再開する。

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
| `tts_engine` | `gpt_sovits` | 固定（将来の拡張用） |
| `tts_endpoint` | `http://127.0.0.1:9880` | GPT-SoVITS API |
| `tts_model_version` | `v2` | モデル版（キャッシュキーに含める） |
| `tts_reference_wav` | `./data/voices/ref_ja.wav` | 参照音声 |
| `tts_reference_text` | （参照音声の書き起こし） | `prompt_text` |
| `tts_prompt_lang` | `ja` | 参照音声の言語 |
| `tts_speed` | `1.0` | 話速 |
| `tts_text_split_method` | `cut5` | GPT-SoVITS の文分割 |
| `tts_timeout_seconds` | `120` | 1 文の合成タイムアウト |
| `tts_retry_attempts` | `3` | 合成の試行回数（初回を含む。3 = 初回 + 2 リトライ） |
| `tts_concurrency` | `1` | 固定。GPU を占有するため並列化しない |
| `tts_sentence_pause_ms` | `120` | 文間の無音 |
| `tts_paragraph_pause_ms` | `400` | 段落間の無音 |
| `audio_bitrate` | `96k` | 章 MP3 |
| `audio_sample_rate` | `24000` | 章 MP3 |
| `audio_channels` | `1` | モノラル |
| `audio_cache_gb` | `20` | 章音声の上限 |
| `tts_cache_gb` | `10` | 文キャッシュの上限 |
| `min_free_disk_gb` | `2` | 新規ジョブ停止の閾値 |
| `job_history_max` | `100` | 完了 / キャンセルジョブの保持件数 |
| `job_history_days` | `90` | 完了 / キャンセルジョブの保持日数 |
| `job_error_history_days` | `180` | `error` ジョブの保持日数 |
| `job_event_max_per_job` | `500` | 1 ジョブあたりの `job_events` 上限 |
| `log_retention_days` | `30` | アプリログの保持日数 |
| `docai_project` | - | GCP プロジェクト |
| `docai_location` | - | Document AI リージョン |
| `docai_processor_id` | - | OCR プロセッサ |
| `app_base_url` | - | `https://books...` |
| `session_secret` | - | Cookie 署名鍵 |
| `app_password_hash` | - | Argon2 ハッシュ |
| `user_dictionary` | `[]` | 読み替え辞書 |

- `tts_reference_wav` / `tts_reference_text` / `tts_prompt_lang` / `tts_speed` を変えると、新しい `voice_profile_hash` が発行される。
- `tts_concurrency` は 1 固定。UI から変更できない。
- `tts_engine` は `gpt_sovits` 固定。将来の拡張用に残す。

### 9.1 ハンバーガーメニューのグループと保存

| グループ | UI から編集できる項目 |
|---|---|
| 表示 | テーマ、本文の文字サイズ |
| Drive | `gdrive_root`（検索ルート） |
| OCR | `ocr_engine`, `ocr_dpi`, `spread_split`, `force_ocr`, `remove_ruby`, `remove_furigana_parens`, `remove_headers_footers`, `skip_toc_tts` |
| 音声 | `tts_reference_wav`, `tts_reference_text`, `tts_prompt_lang`, `tts_speed` |
| キャッシュ | `audio_cache_gb`, `tts_cache_gb`, キャッシュ削除（即時） |
| 辞書 | `user_dictionary` |
| アカウント | ログアウト |
| 詳細設定（折りたたみ） | `ocr_jpeg_quality`, `text_layer_min_chars`, `chapter_fallback_chars_ja`, `chapter_fallback_chars_en`, `tts_text_split_method`, `tts_timeout_seconds`, `tts_retry_attempts`, `tts_sentence_pause_ms`, `tts_paragraph_pause_ms`, `audio_bitrate`, `audio_sample_rate`, `audio_channels`, `min_free_disk_gb`, `job_history_max`, `job_history_days`, `job_error_history_days`, `job_event_max_per_job`, `log_retention_days` |
| 読み取り専用 | `gdrive_remote`, `tts_engine`, `tts_endpoint`, `tts_model_version`, `tts_concurrency` |
| ファイルのみ | `session_secret`, `app_password_hash`, `docai_*`, `data_dir` |

- 設定は設定ドロワーを閉じるときに `PUT /api/settings` で一括保存する。変更はドラフトとして保持し、「破棄」で保存せずに閉じられる。
- アプリ / ページ終了時は `POST /api/beacon` で未保存分をベストエフォート保存する。
- 音声関連の設定を変えると新しい `voice_profile_hash` が発行され、既存の章は必要に応じて再生成する。実行中のジョブには影響しない。

---

## 10. エラー処理とエッジケース

| ケース | 挙動 |
|---|---|
| rclone 未設定 / 認証切れ | 設定手順を UI に表示。再認証を促す |
| Drive 一覧が大きすぎる | ルートフォルダ指定を促す。ページングで返す |
| PDF が暗号化 | パスワード入力を求める。不可なら対象外としてエラー |
| MuPDF.js のメモリ不足 / WASM 例外 | ページ処理を中断し、ジョブをエラーに。ページ単位で再開できる |
| ページの OCR 失敗 | 2 回リトライ後、そのページをエラー記録して続行。章に「OCR 失敗ページあり」と表示 |
| OCR 結果が空 | ページを空として記録。章分割で空章を作らない |
| 章が見つからない | 文字数ベースのフォールバック分割 |
| 目次・柱の誤検出 | 設定で除去を無効化。M2 で章編集 |
| ルビの誤除去 | 設定で無効化。TTS テキストを手動確認できる画面は M2 |
| GPT-SoVITS が停止 | TTS ジョブをエラーにし、起動手順を UI に表示。キャッシュ済みの章は再生可能 |
| GPT-SoVITS が OOM | ジョブをエラーにし、他の GPU アプリを閉じる / モデルを再起動するよう表示。再実行で文キャッシュから再開 |
| GPT-SoVITS の応答が WAV でない | その文をエラーにし、2 回リトライ。それでも失敗したら章を `error` |
| 参照音声が未設定 / 不正 | TTS 開始前にエラー。3〜10 秒の WAV と `prompt_text` を要求 |
| 文の TTS が一部失敗 | リトライ後、章を `error` にし、失敗文を表示。再実行でキャッシュ済み文は再利用 |
| 日英混在文 | 本の既定言語の `text_lang` で読む。英語部分がカタカナ寄りになることを許容。混在文を `auto` にしない |
| ディスク不足 | 新規ジョブを停止し、キャッシュ削除を促す |
| サーバー再起動 | 実行中ジョブを再キュー。payload / 設定スナップショット / `voice_profile_hash` を保持し、OCR / TTS キャッシュから再開 |
| 失敗 / キャンセルしたジョブ | ジョブ画面の「再開」で `POST /api/jobs/{id}/retry`。同じ payload / 設定スナップショットで再キューし、OCR / TTS キャッシュから続行 |
| 再開時に参照音声が無い | ジョブを `error` にし、参照音声の復元を促す |
| 元ファイルの更新 | サイズ・mtime・MD5 の変化を検出し「更新あり」表示。再取り込みは明示操作 |
| 本の削除 | 確認ダイアログ。DB・元 PDF・OCR JSON・音声を削除。Drive の元ファイルは消さない |
| 同時に複数の取り込み | キューに積む。ワーカーは 1 つ |
| 再生中の章の TTS 要求 | 優先度を上げてキューの先頭に回す |
| VPN 切断 | オフライン保存済みの章は再生可能。未保存章はエラー表示 |
| iOS のバックグラウンド再生不可 | M4B 書き出し + ネイティブプレイヤーを案内（M2） |
| 画面ロック中の位置保存 | 10 秒ごとの保存と `visibilitychange` / `sendBeacon` で最小化 |
| MuPDF.js の AGPL 違反リスク | 個人利用の範囲では問題ない。配布時に商用ライセンス / pdfjs-dist へ切り替える |

---

## 11. 性能・コストの見積もり

### 11.1 処理時間

- **OCR**: テキスト層があるページは OCR しない。Document AI はページあたり数秒（クラウド）。300 ページで 10〜30 分程度。
- **PDF 解析 / 描画（MuPDF.js）**: 300 DPI の A4 は生ピクセルで約 35 MB。1 ページずつ処理し、WASM のメモリを解放する。v1 の PyMuPDF より遅い可能性があるため、M0 で 100〜300 ページの処理時間とメモリを実測する。目標は 1 ページあたり 1 秒未満の描画（300 DPI）。
- **TTS（GPT-SoVITS v2、RTX 3060 12GB）**:
  - RTF 0.45（ja）/ 0.49（en）の実測。10 分の音声で約 5 分、1 時間で約 30 分、10 時間で約 5 時間。
  - 1 文（11〜25 文字）で 0.75〜1.4 秒。長い文は比例して長くなる。
  - 初回のモデルロードに数十秒。ウォームアップ後の数字を使う。
  - TTS は並列 1。章のオンデマンド生成では待ち時間が発生する。次章を先読みし、進捗を表示する。
- **音声結合**: ffmpeg で文 MP3 を結合。数分の章で数秒。
- **メモリ / VRAM**: GPT-SoVITS v2 は約 3.9 GB。MuPDF.js はページ単位で処理し、WASM ヒープを解放する。Ollama / STT など他の GPU アプリと同時に動かす場合は VRAM 競合に注意する。
- **同時実行**: 単一ワーカー。OCR と TTS を同時に走らせない。TTS は並列 1。

### 11.2 コスト

- **OCR**: Enterprise Document OCR は月 1,000 ページまで無料。超過分は 1,000 ページあたり約 $1.50〜$2.00（最新の公式料金を確認）。300 ページで約 $0.45〜$0.60。月次予算アラートを設定する。
- **TTS**: GPT-SoVITS は MIT で無料。API 課金・サブスクなし。かかるのは GPU の電気代と生成時間だけ。
- **ストレージ**: MP3 96 kbps モノラルは約 43.2 MB / 時間。10 時間で約 432 MB。章音声 20 GB、文キャッシュ 10 GB を上限に LRU 削除する。
- **MuPDF.js**: 無料（AGPL）。商用ライセンスは配布時のみ検討。
- **Document AI と Google AI Plus**: 別会計。Google AI Plus は Document AI の支払いには使えない。

### 11.3 GPT-SoVITS の生成時間と UX

- 章の TTS は「章の全文章を生成してから再生」する。10 分の章で約 5 分待つ。
- 次章の先読みと、章一覧の「音声化」操作で待ちを隠す。
- M2 で「最初の数文を生成したら再生を始め、残りを裏で生成する」progressive playback を検討する。実装する場合は、章 MP3 が完成するまでの一時ファイルと、完成後の差し替えを設計する。
- 全章を一括生成する場合は、夜間など GPU が空いている時間に実行する。`tts_book` ジョブは低優先度。

---

## 12. テストと品質検証

### 12.1 自動テスト

- 単体（Vitest）:
  - テキスト層判定（文字数・置換文字・画像被覆率）
  - 見開き分割の判定と左右順
  - 柱・ノンブル除去
  - 章見出しの検出とフォールバック分割
  - 日本語 / 英語の文分割
  - 言語判定と `text_lang` の割り当て
  - タイミングの累積計算
  - TTS キャッシュキー（参照音声・モデル・速度を含む）
  - GPT-SoVITS リクエストの組み立てと WAV 検証
  - MuPDF.js のページ解析（テキスト層・画像ブロック・TOC・暗号化）
  - 設定の一括保存（`PUT /api/settings`）の検証、voice profile の切り替え、`requires_regeneration`
  - `POST /api/beacon` の settings / progress 保存
  - ジョブ再開（サーバー再起動 / `error` / `canceled`）で、payload / 設定スナップショット / `voice_profile_hash` が保持され、OCR ページ・TTS 文キャッシュが再利用される
  - `POST /api/jobs/{id}/retry` の状態遷移と `attempt` の増加
  - 検索の正規化（NFKC / casefold / ひらがな→カタカナ）と `drive_files` / `books` の正規化列
  - `job_events` の記録、1 ジョブ 500 件の上限、保持期間による削除
- 統合:
  - `LocalFolderSource` + `FakeOcrEngine` + `FakeGptSovitsServer` で、取り込みから章音声 API までを通す。
  - `FakeGptSovitsServer` は HTTP で WAV を返し、duration を既知にする。ffmpeg で無音 WAV を生成する。
  - Fastify の `app.inject` + 一時 SQLite + 一時ディレクトリ。
- E2E:
  - Playwright でログイン、検索（ローカルソース）、取り込み、ジョブ完了、再生、速度変更、続きから再生、オフライン保存。
  - ハンバーガーメニューを開き、設定を変更して閉じると保存される。破棄すると保存されない。保存失敗時はドロワーが開いたままになる。
  - モバイルビューポートで実施。
- 型・静的検査:
  - バックエンド: ESLint、Prettier、`tsc --noEmit`。
  - フロントエンド: ESLint、Prettier、`tsc --noEmit`、`vite build`。
  - OpenAPI 生成とフロントエンド型生成が成功すること。

### 12.2 M0 スパイク（実本での検証）

**横書き日本語の実本 1 冊**で次を確認する。ここが最大のリスク。

0. rclone、GCP / Document AI、Caddy、GPT-SoVITS をセットアップする。GPT-SoVITS は `smart_speaker_ts` の構成を再利用する。
1. rclone で PDF を取得できる。
2. **MuPDF.js** でページ数・テキスト層・TOC・画像ブロックを取得できる。
3. 300 DPI でページ画像を生成し、見開きを左右に分割できる。暗号化 PDF を検出できる。100〜300 ページで処理時間とメモリを実測する。
4. 最初の 10〜20 ページを Document AI で OCR し、横書き日本語・ルビ・柱・ノンブルの品質を目視評価する。
5. 品質不足の場合のみ、同一ページを NDLOCR でも処理し、品質・速度・導入コストを比較する。
6. 1 章を **GPT-SoVITS** で音声化し、iPhone で聴いて理解しやすさを評価する。RTF / VRAM / 初声 / 長文の安定性 / 日英混在を記録する。
7. PWA を WireGuard + Caddy 経由で開き、画面ロック中の再生、Media Session、続きから再生を確認する。
8. Document AI の処理ページ数・無料枠・処理時間、GPT-SoVITS の生成時間・VRAM を実測する。
9. **TypeScript 縦切り**: Fastify + TypeBox + Drizzle + MuPDF.js + Document AI + GPT-SoVITS の最小構成で、取得 → 解析 → OCR → テキスト → TTS → 再生を通す。

M0 の合格基準:

- 横書き日本語の本文が、聴いて意味が通る（誤字は許容するが、ルビの二重読み・柱の混入がない）。
- 章の区切りが実用上破綻していない。
- iPhone で 5 分以上、画面ロック中も連続再生できる。
- GPT-SoVITS の RTF が 1.0 未満で、章の待ち時間が許容範囲（10 分の章で 10 分以内）。
- GPT-SoVITS の VRAM が 12GB に収まり、他の必須サービスと同居できる。
- MuPDF.js が 300 DPI 描画・テキスト抽出・TOC・画像ブロック・見開き分割・暗号化判定を実本で満たす。
- TypeScript バックエンドの最小構成が動き、OpenAPI からフロントエンドの型が生成できる。
- 1 冊あたりの OCR / TTS コストが許容範囲に収まる（M0 は Document AI の無料枠内、TTS は電気代のみ）。
- Document AI の月 1,000 ページ無料枠で、初期運用が現実的である。

M0 の結果で、GPT-SoVITS のモデル / 参照音声 / 文分割 / 音声形式を確定する。MuPDF.js が要件を満たさない場合は、pdfjs-dist または Python PDF ワーカーへ切り替える判断をする。

### 12.3 手動チェックリスト（スマホ実機）

- VPN 接続 → PWA 起動 → ログイン
- Drive 検索 → 取り込み → 進捗表示 → 完了通知（画面内）
- 章を選ぶ → GPT-SoVITS の音声生成 → 再生
- 画面ロック → 再生継続 → ロック画面から一時停止 / 再開
- アプリを閉じて再度開く → 続きから再生
- 速度変更、±15 秒、章送り、スリープタイマー
- 本文表示 → 現在文のハイライト → タップシーク
- 章をダウンロード → 機内モード / VPN 切断 → 再生
- キャッシュ削除 → 再生時に再生成
- 日本語の本 / 英語の本 / 日英混在の本
- 縦書き / 横書き / 見開き
- テキスト層あり / なし / 混在
- GPT-SoVITS 停止中のジョブ → エラー表示 → 再起動後に再実行
- サーバー再起動中のジョブ復帰

---

## 13. マイルストーン

### M0: スパイク（設計検証）

- rclone、GCP / Document AI、Caddy、GPT-SoVITS をセットアップする。
- **GPT-SoVITS** を `smart_speaker_ts` の構成で起動し、参照音声・モデル v2 を固定する。
- **MuPDF.js** でページ解析・テキスト抽出・TOC・画像ブロック・300 DPI 描画・見開き分割・暗号化判定を実本で検証する。
- 横書き日本語の実本 1 冊を取得し、Document AI で一部ページを OCR する。
- 1 章を GPT-SoVITS で音声化し、最小限の PWA プレイヤーで iPhone 再生する。
- **TypeScript 縦切り**（Fastify + TypeBox + Drizzle + MuPDF.js + Document AI + GPT-SoVITS）を最小構成で通す。
- 品質・速度・VRAM・コスト・iPhone のバックグラウンド再生を評価する。
- コードは使い捨てでよい。M0 の結果を設計に反映する。

### M1: MVP

- バックエンド: 設定、DB / Drizzle、認証、Drive 一覧 / 検索、取り込みジョブ、MuPDF.js 解析、OCR、テキスト整形、章 / 文分割、GPT-SoVITS TTS、音声結合、タイミング、API、SSE。
- ジョブの再開（`running -> queued`、`error` / `canceled -> retry`）と payload / 設定スナップショットの永続化。
- `job_events` の記録・保持期間による削除、`drive_files` / `books` の正規化列とインデックス。
- フロントエンド: ログイン、ライブラリ、Drive 検索、本の詳細、章一覧、プレイヤー、ジョブ画面、ハンバーガーメニュー（設定ドロワー）。
- 配信: PWA ビルド、Fastify 静的配信、Caddy 内部 TLS（WireGuard 経由）、Windows 自動起動（GPT-SoVITS → Fastify → Caddy）。
- 実本 1 冊でエンドツーエンド。
- GPT-SoVITS の参照音声・速度をハンバーガーメニューから設定し、ドロワーを閉じるときに一括保存する。
- 参照音声・モデル・`api_v2.py` のバージョン固定とバックアップ手順。

### M2: 仕上げ

- 文ハイライトと本文ビュー。
- オフライン音声ダウンロード、キャッシュ管理。
- 設定の拡張（辞書の詳細編集、キャッシュの内訳表示）。
- 章の手動分割・統合・改名。
- 全文検索（FTS5）。
- M4B 書き出し（iOS フォールバック）。
- NDLOCR / Tesseract の本番アダプタ。
- 再処理・エンジン比較 UI。
- progressive playback（最初の数文から再生）。
- RVC を任意で追加する場合の検証。

### 将来（今回の設計外）

- 複数ユーザー。
- EPUB / CBZ / 画像フォルダ。
- 翻訳、対訳表示。
- スマートフォンのオフライン一括同期。
- 音声のリアルタイムストリーミング。
- 単語レベルのタイミング（強制アライメント）。
- GPT-SoVITS のモデル更新・追加学習。

---

## 14. リスクと対策

| リスク | 影響 | 対策 |
|---|---|---|
| GPT-SoVITS の品質・抑揚のばらつき | 長時間聴くと疲れる | M0 で実本 1 章を通し聴き。文分割・参照音声・speed を調整。必要なら RVC を任意で検討 |
| 日英混在文の読み | 英語部分がカタカナ寄りになる | 文単位 `text_lang`。混在文は既定言語で読む。M0 で英語用語の聞き取りを評価 |
| GPT-SoVITS の停止 / OOM | TTS ジョブが失敗する | ヘルスチェック、リトライ、エラー表示、再起動手順。キャッシュ済み章は再生可能。フォールバックなしを明記 |
| GPU 競合（smart_speaker_ts / Ollama） | VRAM 不足・速度低下 | GPT-SoVITS を共用。書籍 TTS は低優先度。同時実行を避ける運用を README に明記 |
| MuPDF.js の WASM 性能・メモリ | 取り込みが遅い / サーバーが落ちる | 1 ページずつ処理、`destroy()` 徹底、M0 で 300 DPI / 見開き / 300 ページ本を実測。必要なら pdfjs-dist / Python ワーカーへ |
| AGPL（MuPDF.js） | 配布時にソース公開義務 | 個人利用では問題ない。配布時は商用ライセンス / pdfjs-dist を検討 |
| GPT-SoVITS の供給リスク | モデル・コードが入手できなくなる | モデル・`api_v2.py`・参照音声をローカルに固定し、バージョンを pin。モデルファイルをバックアップ |
| 参照音声の権利 | 法的リスク | 自分の声 / 許諾済みの声のみ使う。README に明記 |
| 章生成の待ち時間 | UX が悪い | 進捗表示、次章先読み、M2 で progressive playback。全章生成は夜間バッチ |
| Node.js / MuPDF.js の ESM / WASM 互換 | ビルド・起動失敗 | Node 24 LTS、ESM 固定、`mupdf` のバージョン固定、M0 でビルド検証 |
| better-sqlite3 のネイティブビルド | Windows でインストール失敗 | プリビルドバイナリを使う。失敗時は `node:sqlite` へ切り替える contingency |
| 参照音声を変えたのに古いキャッシュ | 意図しない声 | キャッシュキーに参照音声の SHA-256・モデル版・prompt・speed を含める。voice profile を発行 |
| OCR のクラウド送信 | プライバシー | TTS はローカル。OCR は Document AI / ローカル OCR を設定で切り替え。README に明記 |
| iOS PWA のバックグラウンド再生制約 | 画面ロックで停止 | M0 で実機検証。M4B 書き出し + ネイティブプレイヤーを用意 |
| 著作権・利用規約 | 法的リスク | 私的利用の範囲、配布機能なし、DRM 解除なし |

---

## 15. 確定事項と判断

2026-12-10 に次の方針を承認済み。設計書の文面はユーザーレビュー後に確定する。

1. **TTS**: GPT-SoVITS v2 単独。edge-tts は供給リスクのため廃止。Google Cloud TTS へのフォールバックは持たない。
2. **バックエンド**: Node.js 24 LTS + TypeScript + Fastify 5。Python のアプリバックエンドは使わない。
3. **PDF**: 公式 `mupdf`（MuPDF.js / WASM）。PyMuPDF 相当の機能を Node.js で実現する。
4. **OCR**: Google Document AI の Node.js SDK。NDLOCR / Tesseract は CLI アダプタ。
5. **DB**: SQLite WAL + Drizzle ORM + better-sqlite3。
6. **API 契約**: TypeBox + `@fastify/swagger` → OpenAPI → `openapi-typescript`。
7. **音声**: 文単位 GPT-SoVITS → MP3 96kbps / 24kHz / mono → 章結合 + タイミング。
8. **TTS 並列数**: 1。GPU を 1 ジョブで占有する。
9. **ホスト GPU**: RTX 3060 12GB。v1 の GTX 1650 4GB は更新。
10. **参照音声**: M0 は `smart_speaker_ts` の `ref_ja.wav` を `data/voices/ref_ja.wav` にコピーして使う。M1 以降は専用のナレーター参照音声に差し替え可能。
11. **モデル**: GPT-SoVITS v2 を固定。`api_v2.py` とモデルはローカルに保持し、バックアップする。
12. **設計書**: この v2 が v1 を置き換える。v1 は履歴として残す。
13. **M0**: GPT-SoVITS + MuPDF.js + TypeScript 縦切りを実本で検証する。

---

## 16. 実装者に委ねる判断

- GPT-SoVITS のモデルファイル・`api_v2.py` の固定バージョンと起動方法（Windows サービス / タスクスケジューラ / 手動）。
- 参照音声の最終選定と権利確認。
- GPT-SoVITS の文分割（`cut5`）と文の最大長の最終調整。
- MuPDF.js の `toStructuredText` オプション文字列、TOC ページ番号の正規化、Pixmap のクロップ方法。
- Drizzle のスキーマ詳細とマイグレーション運用。
- Fastify の SSE / Range / static 配信のプラグイン選定。
- better-sqlite3 と `node:sqlite` の最終選定（Windows のビルド事情を見て決める）。
- 音声のビットレート・サンプルレートの最終値（M0 の聴感で決める）。
- M2 の progressive playback の方式。
- テスト用 PDF フィクスチャの作成方法（著作権に配慮した自作 / 公開サンプル）。
- 配布時の MuPDF.js ライセンス方針。

---

## 17. TypeScript バックエンド化の検証

### 17.1 検証した選択肢

| 領域 | v1（Python） | v2（TypeScript） | 検証結果 |
|---|---|---|---|
| PDF 解析・描画 | PyMuPDF | 公式 `mupdf`（MuPDF.js / WASM） | 構造化テキスト・TOC・画像ブロック・描画・パスワードに対応。PyMuPDF に近い API。AGPL は同じ。WASM の性能・メモリは M0 で実測 |
| PDF 代替 | - | pdfjs-dist（Apache-2.0） | テキスト・TOC は可。300 DPI 描画に canvas 実装が必要。実装量が増える。contingency |
| OCR | google-cloud-documentai | `@google-cloud/documentai` v10 | 公式 Node SDK。`processDocument` でページ画像を送れる |
| OCR 代替 | NDLOCR / Tesseract | CLI / Docker 呼び出し | バックエンド言語に依存しない |
| DB | SQLAlchemy / Alembic | Drizzle ORM + better-sqlite3 | WAL・マイグレーション・型安全。`node:sqlite` も候補 |
| API | FastAPI | Fastify 5 + TypeBox + `@fastify/swagger` | ランタイム検証・型・OpenAPI を 1 つのスキーマから生成 |
| 認証 | Argon2 / Cookie | `argon2` + `@fastify/cookie` | 単一パスワード + 署名付き Cookie + レート制限 |
| ジョブ | in-process | in-process async | 単一ユーザー・単一ワーカーに十分 |
| 音声 | ffmpeg | ffmpeg CLI | 同じ |
| TTS | edge-tts / Google | GPT-SoVITS HTTP | `smart_speaker_ts` で実績 |

### 17.2 結論

- TypeScript 一本化は **実現可能**。最大のリスクは MuPDF.js の WASM 性能・メモリと、PyMuPDF との細かな挙動差。
- M0 で「300 DPI 描画・構造化テキスト・TOC・画像被覆率・見開き分割・暗号化 PDF・100〜300 ページの処理時間 / メモリ」を実本で検証する。
- MuPDF.js が要件を満たさない場合は、pdfjs-dist（Apache-2.0）または Python PDF ワーカーへ切り替える。この contingency は設計に残す。
- GPT-SoVITS は Python の別サービスだが、アプリのバックエンドは TypeScript のまま HTTP で連携できる。`smart_speaker_ts` と同じ構成。

### 17.3 参考資料

- [MuPDF.js（公式 JavaScript bindings）](https://github.com/ArtifexSoftware/mupdf.js)
- [MuPDF.js npm](https://www.npmjs.com/package/mupdf)
- [pdfjs-dist（Apache-2.0）](https://www.npmjs.com/package/pdfjs-dist)
- [Google Cloud Document AI Node.js client](https://docs.cloud.google.com/nodejs/docs/reference/documentai/latest)
- [Node.js built-in SQLite の議論](https://github.com/epicweb-dev/epic-stack/blob/893610db76127fb5a5f1ffa786bee6b050637429/docs/decisions/042-node-sqlite.md)
- [Fastify Type Providers](https://fastify.dev/docs/v4.29.x/Reference/Type-Providers/machine.txt)

---

## 18. 承認記録と次のステップ

- 2026-12-10: 次の前提で v2 の方向を承認済み。
  - TTS は GPT-SoVITS 単独。edge-tts は廃止。フォールバックなし。
  - バックエンドは TypeScript 一本。Fastify + TypeBox + MuPDF.js + Drizzle。
  - ホスト GPU は RTX 3060 12GB。GPT-SoVITS v2 を `127.0.0.1:9880` で常駐。
  - 音声は文単位 GPT-SoVITS → MP3 96kbps / 24kHz / mono → 章結合 + タイミング。
  - TTS 並列数は 1。
  - 設定はハンバーガーメニュー（設定ドロワー）に集約し、ドロワーを閉じるときに一括保存する。アプリ終了時は sendBeacon でベストエフォート保存する。
  - 実行履歴からの再開は、ジョブの payload / 設定スナップショット / `voice_profile_hash` を保持し、OCR ページ・TTS 文キャッシュから続行する。`error` / `canceled` は retry API で再キューする。
  - 実行履歴は `job_events` に記録し、ジョブは件数 / 日数で削除する。検索は正規化列とインデックスを使う。
  - 設計書 v2 が v1 を置き換える。
- この設計書はドラフト。ユーザーレビュー後に確定する。
- 承認後、`superpowers:writing-plans` で M0 の実装計画を作成する。既存の M0 計画（edge-tts / Python 前提）は v2 に合わせて差し替える。
- M0 の結果をこの設計書に追記し、GPT-SoVITS / MuPDF.js / TypeScript の既定を確定する。
