# フロントエンド メニュー・本選択 設計

- 日付: 2026-12-12
- 状態: **実装済み（2026-12-12）。フォローアップ: Wake Lock、音声エラー時の再試行**
- 対象: `frontend/`（React 19 + Vite + TypeScript + Tailwind CSS）
- 関連: `docs/superpowers/design-overview.md` §6・§11

## 1. 目的

プレイヤーにハンバーガーメニューと本選択（Google Drive 検索）を追加し、本の切り替え・再生設定をスマホで完結させる。

実装前は `frontend/src/App.tsx` の単一画面で、`serve --slug` で起動した1冊しか扱えなかった。本設計の対象は次の4点で、2026-12-12 に実装した。

1. ハンバーガーメニューの項目
2. Google Drive の検索
3. 検索結果の表示
4. 対象本の選択

## 2. スコープ

### 対象

- ハンバーガーメニュー（ボトムシート。スマートフォンでは全幅、広い画面では最大 768px で中央寄せ）
- Drive 検索画面（検索・結果・空・エラー・読み込み）
- 本の選択と切り替え（確認・準備表示）
- 本ごとの再生位置の保存
- 表示設定、自動次ページ送り、本の情報
- メニュー・検索・保存ロジックのテスト

### 非対象

- 認証、DB、ジョブキュー、SSE（バックエンド仕様で別途扱う）
- サービスワーカー・オフライン再生
- OCR モデル切替、キャッシュ管理 UI
- 章単位の UI（D1 のとおりページ単位）
- スリープタイマー
- MediaSession の前後トラック操作（再生/一時停止・15秒シークは現行のまま）

## 3. 画面と遷移

```text
Player（現行）
  [☰] タイトル（小さめ） …      Page 9 / 91（1/2）
  [ページ画像]
  [現在文]
  [⏮] [▶] [⏭] [1.0x] [9]

  ☰ → Menu

Menu（ボトムシート）
  - 本を選ぶ
  - 表示（文字サイズ・画像の高さ・テキスト表示）
  - 自動次ページ送り
  - この本の情報
  - 閉じる

  本を選ぶ → Library

Library
  [上へ] 検索フォルダ: Drive / Doc / 2024books
  ・サブフォルダ一覧（タップで下へ）
  [検索語入力] [検索]
  ・読み込み中
  ・結果一覧（タイトル / サイズ / 更新日、現在の本に印）
  ・0件: 「見つかりません」
  ・エラー: メッセージ + 再試行
  本を選択 → 確認 → 準備表示 → Player（その本の保存位置）
```

- 画面遷移はルーターを入れず、`view: "player" | "library"` の状態で切り替える
- メニューは再生を止めない（開閉のみ）
- Library を開いても再生は継続する。本を切り替えるときだけ確認して停止する

## 4. React 構成

```text
frontend/src/
  App.tsx                 # シェル（view / menu / book / 設定）
  components/
    PlayerScreen.tsx      # 既存プレイヤー（画像・文・操作）
    MenuDrawer.tsx        # ハンバーガーメニュー
    LibraryScreen.tsx     # Drive 検索・結果・選択
    icons.tsx             # 再生・前後・メニュー等の SVG
  hooks/
    usePlayer.ts          # prepare / audio / 半ページ移動 / 保存
    useSettings.ts        # localStorage の設定
  lib/
    api.ts                # fetch ラッパー（型付き）
    storage.ts            # localStorage キーと移行
    format.ts             # サイズ・日付の整形
  player.ts               # 既存の純ロジック
```

- 現在の `App.tsx` に集約しているプレイヤー状態を `usePlayer` に移し、`PlayerScreen` は表示に専念する
- `player.ts` の純ロジック（`partsInPage` / `stepTarget` / `partLabel` など）は変更しない
- ルーター・状態管理ライブラリは追加しない（React の state と props で足りる）

## 5. 状態と localStorage

| キー | 値 | 用途 |
|---|---|---|
| `m0:speed` | number | 再生速度（現行） |
| `m0:progress:<slug>` | `{page:number, position:number}` | 本ごとの再生位置 |
| `m0:settings` | `{textSize:"sm"\|"md"\|"lg", imageHeight:50\|60\|70, showText:boolean, autoAdvance:boolean}` | 表示・再生設定 |
| `m0` | `{page, position}` | 旧形式。初回に `m0:progress:<slug>` へ移行して削除 |

- 旧 `m0` は現在の本の slug が判明した時点で移行する
- 設定は即時保存し、再読み込み後も維持する
- `m0:book` は実装していない。現在の本はサーバーが保持し、フロントエンドは起動時に `GET /api/book` で取得する（`serve --slug` または `POST /api/books/select` の結果）。

## 6. API 契約（実装済み）

バックエンド仕様は決定済み。以下は実装済みの契約で、タイムアウトは `frontend/src/lib/api.ts` のとおり。

### フォルダ一覧

```http
GET /api/drive/folders?path=<path>
200 { "path": "Doc/2024books", "parent": "Doc", "folders": [ { "name": "2024", "path": "Doc/2024books/2024" } ] }
```

- `path` 未指定または空文字は Drive ルート（`path: ""`、`parent: null`、`folders` はルート直下）
- `parent` は親パス。Drive ルートの親は `null`、Drive 直下のフォルダの親は `""`
- `path` に `..` セグメントを含む場合は 400。rclone 失敗時は 500 `{ "error": "..." }`
- UI でのフォルダ移動・「上へ」の詳細は §8 の追記および `2026-12-12-library-folder-hierarchy-design.md` を参照

### 検索

```http
GET /api/drive/search?q=<query>&folder=<path>
200 { "files": [ { "path": "Books/本.pdf", "name": "本.pdf", "size": 12345678, "modifiedAt": "2026-12-10T12:34:56Z", "slug": "book-slug" } ] }
```

- `folder` は検索対象のフォルダ。省略時は `M0_GDRIVE_ROOT` 配下、空文字（`folder=`）は Drive 全体
- `folder` に `..` セグメントを含む場合は 400
- `q` は Drive パス（ファイル名を含む）の部分一致。NFKC 正規化・小文字化し、ひらがなはカタカナに統一して比較する
- `modifiedAt` は ISO 8601、`size` はバイト
- `slug` はサーバーの `slugForFile` で計算し、フロントエンドの「再生中」判定に使う
- `files` は最大50件。50件のときフロントエンドは絞り込みを促す
- 0件は `{"files":[]}`（404 にしない）。rclone 失敗時は 500 `{ "error": "..." }`

### 本の選択

```http
POST /api/books/select
{ "path": "Books/本.pdf" }
200 { "slug": "book-slug", "title": "本のタイトル", "totalPages": 91, "path": "Books/本.pdf" }
400 { "error": "path is required" }
404 { "error": "file not found" }
500 { "error": "..." }
```

- 取得・サイズ/MD5 検証・`drive.json` 保存・PDF 解析までをサーバー側で同期実行する（ジョブ化しない。ページの画像・音声は従来どおり `prepare` で遅延生成する）
- フロントエンドのタイムアウトは 180 秒。実行中はボタンを無効化して「準備中…」を表示する
- 成功するとサーバーの現在本が切り替わる。失敗時は Library に留まり「再試行」を表示する

### 現在の本

```http
GET /api/book
200 { "slug": "book-slug", "title": "本のタイトル", "totalPages": 91, "path": "Books/本.pdf" }
```

- 実装済みの形。`path` は `drive.json` の Drive パスで、現在の本の判定に使う（`drive.json` がない場合は省略）
- フロントエンドは `slug` がなくても動作する（進捗キーは `current` にフォールバック）

### 既存 API

`POST /api/pages/:page/prepare`、`GET /api/pages/:page/image/:part`、`GET /audio/:page.mp3`、`GET /health` は変更しない。

## 7. メニュー仕様

| 項目 | 仕様 |
|---|---|
| 本を選ぶ | Library を開く |
| 表示 | 文字サイズ（小・中・大）、画像の高さ（50/60/70vh）、テキスト表示 ON/OFF |
| 自動次ページ送り | ON/OFF（既定 ON）。OFF でも「次へ」は使える |
| この本の情報 | タイトル、総ページ、現在ページ、slug。破壊的操作は置かない |
| 閉じる | シートを閉じる |

- シートは背景タップと Esc で閉じる
- フォーカストラップ、`role="dialog"`、`aria-modal="true"`
- すべての操作要素は 44px 以上のタップ領域

## 8. Drive 検索・本選択

> **追記（2026-12-12）**: 本設計の実装後、Library に検索フォルダの階層ナビゲーションを追加した。`GET /api/drive/folders?path=` でサブフォルダを取得して Drive ルートからフォルダをたどり、検索は選択中フォルダ以下を `GET /api/drive/search?q=&folder=` の `folder` パラメータで指定する。初期表示は Drive ルートで、フォルダ移動時は検索語・結果・エラーをクリアする。詳細は `2026-12-12-library-folder-hierarchy-design.md` を参照。検索結果の最大50件・「再生中」表示・確認ダイアログは本設計のまま。

1. Library を開くと検索欄にフォーカス
2. 入力後、Enter または「検索」で実行（デバウンスは 300ms、最終入力のみ送信）
3. 結果行は「ファイル名 / サイズ / 更新日」。現在の本には「再生中」の印を付け、行を disabled にする（`path` 一致を優先し、`path` がない場合は `slug` または slug の基底名で判定）
4. 現在の本以外の行をタップ → 確認ダイアログ「この本を選びますか？」:
   - キャンセルで Library に戻る
   - 現在の本はそもそもタップできない（停止して切り替えるダイアログは出さない）
5. 選択すると `POST /api/books/select`
   - 実行中: ボタンを無効化し「準備中…」を表示
   - 成功: 本を切り替えて Player に戻り、その本の `m0:progress:<slug>` から再開。なければページ1
   - 失敗: ダイアログ内にエラーと「再試行」。Library に留まる
6. 検索結果は最大 50 件。50 件のときは「50件以上あります。絞り込んでください」と表示
7. 検索語は画面を閉じてもメモリ上に保持（保存はしない）

- サイズは B / KB / MB に整形、更新日は `ja-JP` の短い日付
- 検索 API は実装済み。テストは `fetch` をモックする

## 9. プレイヤー改善

- Screen Wake Lock は**未実装（フォローアップ）**。実装時は再生中に取得し、一時停止・非表示で解放する（未対応端末では無視）。設定で ON/OFF 可能にする
- 速度は現行どおり `m0:speed` に保存
- 準備失敗時の「再試行」は現行を維持
- 本の切り替え時は `prepareToken` を増やし、進行中の prepare の応答を破棄する

## 10. エラー・読み込み

- 検索: 入力欄の下にインラインでエラーと「再試行」
- 選択: ダイアログ内にエラー、Library は維持
- prepare: 現行のエラーパネルと「再試行」
- 音声の読み込み失敗時のメッセージ表示と再試行は**未実装（フォローアップ）**。実装時は文領域にメッセージを表示し、再生ボタンで再試行できるようにする（音声要素の `error` を監視）
- 読み込み中はスケルトンまたは「準備中…」を表示し、二重送信を防ぐ

## 11. デザイン（Tailwind）

- 現行のダークテーマ（`#111827` 背景、slate / indigo）を維持
- タイトルは `text-base font-medium`（現行）。進捗は `text-sm text-slate-400`
- シート: `rounded-t-2xl`、背景 `bg-slate-900`、影、`pb-[env(safe-area-inset-bottom)]`
- Library の行: 各結果を `min-h-11` のカード（`rounded-lg bg-slate-900`）として `gap-2` で縦に並べる。区切り線は使わない。タップ状態 `active:bg-slate-800`
- 画像・文・操作列のレイアウトは変えない（画像 70vh、文は最大3行）
- 追加のデザイントークンは Tailwind のユーティリティで表現し、CSS 変数の追加は最小限にする

## 12. テスト

- 純ロジック（Vitest）: サイズ/日付の整形、storage の移行
- API クライアント: `fetch` をモックして成功・404・500・タイムアウトを検証
- UI（Testing Library + jsdom を追加）: メニュー開閉、検索結果の表示、選択確認、設定の保存
- 既存の `player.ts` テストは維持
- 実績（2026-12-12）: frontend 54件（7ファイル）、backend 79件（11ファイル）

## 13. 実装順

1. `App.tsx` をシェル + `PlayerScreen` + `usePlayer` に分割（挙動変更なし）
2. メニュー（表示設定・自動送り・本の情報）をフロントエンドのみで実装
3. `lib/api.ts` と Library 画面を実装（検索・結果・選択 UI。実際の API クライアントを使用）
4. バックエンドの検索・選択エンドポイントを決定済み仕様に合わせて接続
5. 本ごとの再生位置の移行と切り替えフロー
6. Screen Wake Lock（**未実装・フォローアップ**）
7. テスト追加、ビルド、スマホ確認
8. 音声エラー時のメッセージ表示・再試行（**未実装・フォローアップ**）

1〜5・7 は実装済み（7 のスマホ実機確認はユーザー確認待ち）。6（Wake Lock）と 8（音声エラー時の再試行）はフォローアップとする。

## 14. 未決事項

| ID | 論点 | 決定（実装済み） | 選択肢 | 備考 |
|---|---|---|---|---|
| F1 | 検索・選択 API の正確な形 | 本設計 §6 のとおり実装 | 本設計 / 決定済みバックエンド仕様 | `GET /api/book` に `slug`/`path?`、`GET /api/drive/search?q=&folder=`、`GET /api/drive/folders?path=`、`POST /api/books/select` |
| F2 | 本選択が同期かジョブか | 同期（クライアントタイムアウト 180秒） | 同期 / 202 + SSE | ジョブ化しない。準備中表示のみ |
| F3 | 検索対象 | Library は選択中の検索フォルダ（初期は Drive ルート）以下を検索する。Drive パス（ファイル名を含む）の部分一致で、NFKC・小文字・ひらがな→カタカナ | ファイル名 / パス / 全文 | `GET /api/drive/search?q=&folder=` の `folder` で指定。省略時は `M0_GDRIVE_ROOT` 配下、空文字は Drive 全体。詳細は §8 の追記 |
| F4 | 本切り替え時の再生 | 現在の本は一覧で「再生中」＋ disabled。別の本は確認ダイアログ後に切り替え | 確認 / 即時切替 | 停止して切り替える専用ダイアログは出さない。Player は本の変更で音声を停止し、保存位置から再開する |
| F5 | Wake Lock | **未実装（フォローアップ）** | ON / OFF | 実装時に既定 ON・設定で OFF を検討 |
| F6 | 旧 `m0` の移行 | 自動移行（実装済み） | 自動移行 / 破棄 | `GET /api/book` の `slug` 判明時に `m0:progress:<slug>` へ移して削除 |

## 15. 完了条件

- メニューから本を検索・選択し、別の本を再生できる
- 本を切り替えても、本ごとの再生位置が保持される
- 表示設定・自動送りの設定が再読み込み後も維持される
- スマホ（iPhone Safari / ホーム画面）で、メニューと検索結果が安全に操作できる（**実機確認はユーザー確認待ち**）
- frontend / backend のテストが通り、`npm run build` が成功する（2026-12-12 確認済み）
