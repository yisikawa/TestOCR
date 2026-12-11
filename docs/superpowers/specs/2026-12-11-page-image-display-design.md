# 読み上げ中のページ半分表示 — 設計

- 日付: 2026-12-11
- 状態: 承認済み
- 対象: `spikes/m0` のプレイヤー / サーバー / OCR描画

## 1. 目的

音声を再生している間、いま読み上げている半分のページ画像を画面に大きく表示する。現行プレイヤーは現在文のテキストのみを表示しており、本の紙面を見ながら聴く体験がない。

## 2. 決定事項

| ID | 決定 | 理由 |
|---|---|---|
| P1 | 見開きは OCR と同じ左右分割画像を使い、**読み上げ中の半分だけ**を表示する | 表示と OCR の処理単位が一致し、切替位置も正確 |
| P2 | レイアウトは「画像を大きく（高さ約55vh）＋現在文を小さく下部に」 | ユーザー選択。紙面を見ながら聴ける |
| P3 | 文→part の対応は OCR キャッシュから算出し、`text.json` / `timings` は変更しない | 既存データの移行が不要 |
| P4 | 画像は `prepare` 時に存在しなければ描画し、既存なら再利用する | 表示のための追加処理を最小化 |
| P5 | part 情報が取得できないページは先頭画像のみ表示（切替なし）で継続 | 古いページでも音声再生を壊さない |

## 3. データフロー

`POST /api/pages/:page/prepare` の応答を拡張する。

```json
{
  "pageNo": 9,
  "audioUrl": "/audio/9.mp3",
  "durationMs": 173520,
  "sentences": [
    { "text": "新人不要、Aーエージェントが…", "startMs": 0, "endMs": 5620, "part": 0 },
    { "text": "「AIが私たち人間の仕事を奪う」…", "startMs": 6020, "endMs": 12980, "part": 0 }
  ],
  "images": [
    { "part": 0, "url": "/api/pages/9/image/0" },
    { "part": 1, "url": "/api/pages/9/image/1" }
  ]
}
```

- `part 0` は読み順の先頭（縦書き = 右、横書き = 左）。非見開きは `part 0` の1枚のみ
- `sentences[].part` は任意。算出できない場合は省略する
- `images` は常に配列（画像なしページは空配列）

### part 対応の算出

1. `partCount = page.isSpread ? 2 : 1`
2. 各 part の OCR キャッシュ `ocr/p####_{part}.json.gz` を読む。**`engine === "glm-ocr"` でない、またはファイルが無い場合は対応を諦める**
3. 各 part の本文を独立に `buildSentences` で文分割し、件数を数える（空 part は 0）
4. 合計件数が `timings.sentences.length` と一致した場合のみ、累積件数で各文に `part` を付与する。一致しなければ省略

## 4. コンポーネント設計

### 4.1 画像描画（`src/cli.ts`）

```ts
export async function ensurePageImages(
  config: M0Config, dir: string, info: PdfInfo, pageNo: number,
): Promise<RenderedImage[]>
```

- 見開き: `renderSpreadHalves` で `tmp/p####_right.jpg` / `tmp/p####_left.jpg` を描画（順序は `writingDirection`。既存ファイルはスキップ）
- 非見開き: `renderPageJpeg` で `tmp/p####.jpg`
- 返り値は **part 順の配列**（`[0] = 読み順の先頭`）。`RenderedImage` の `path` / `width` / `height` を利用

```ts
export function sentenceCountsByPart(
  dir: string, info: PdfInfo, pageNo: number, fallbackLanguage: string,
): number[] | null
```

- 上記「part 対応の算出」を実装。対象外なら `null`

### 4.2 サーバー（`src/server.ts`, `src/cli.ts`）

- `BuildServerOptions` に追加:
  ```ts
  resolvePageImage: (pageNo: number, part: number) => string | null;
  ```
  `cli.ts` が `info.pages` と組方向からファイル名を解決する（見開き: part 0 = 縦書きなら `right`、横書きなら `left` / part 1 はその逆。非見開き: part 0 = `tmp/p####.jpg`、part 1 は無効）
- 新ルート `GET /api/pages/:page/image/:part`
  - `page` は 1..totalPages、`part` は 0 または 1
  - 解決結果が `null` またはファイル無し → 404
  - 成功時: `Content-Type: image/jpeg`、`Cache-Control: private, max-age=3600`、`createReadStream` で配信
- `PlayerPage` / TypeBox スキーマ:
  - `images: Array<{ part: number; url: string }>`（必須）
  - `sentences[].part?: number`
- `preparePage`（`cli.ts` の `prepare`）:
  1. `ensurePageImages` を先に呼ぶ（キャッシュ再利用の早期returnより前）
  2. `images` URL を組み立てる
  3. 音声・タイミングが揃っている場合は、`sentenceCountsByPart` の結果で `timings.sentences` に `part` を付与して返す
  4. 新規生成の場合も `text.json` の sentences と `timings` の sentences を順に対応させて `part` を付与する

### 4.3 プレイヤー（`src/player/index.html`）

- 要素: `<img id="pageImage" alt="ページ" hidden>` を現在文の上に追加
- CSS:
  - `#pageImage { display:block; width:100%; max-height:55vh; object-fit:contain; margin:.5rem 0; border-radius:.5rem; background:#0b1220; }`
  - `#pageImage[hidden] { display:none; }`
  - `#sentence` は小さめ（min-height 2.4em、font-size 0.95rem、最大3行）に調整
- JS:
  - `prepare` 成功時: `currentImages = prepared.images ?? []`、`shownPart = -1`、全 URL を `new Image()` で先読み。画像があれば `pageImage.hidden = false` として `part 0` を表示、無ければ隠す
  - `timeupdate` で現在文が変わり、`item.part` が数値で `shownPart` と異なる場合、該当 part の URL に差し替える
  - `pageImage.onerror` で画像を隠す（音声・テキストは継続）
  - ページ移動・自動送りでも同じ処理を通す

## 5. エラー処理

| 事象 | 挙動 |
|---|---|
| 画像描画失敗 | `prepare` は画像なし（`images: []`）で成功し、音声・テキストは通常どおり |
| 画像ルートの404 | プレイヤーは `onerror` で画像を隠す |
| part対応が算出できない | `sentences[].part` を省略。プレイヤーは先頭画像のみ表示 |
| OCRキャッシュが旧エンジン | part対応は算出しない（誤った切替を避ける） |
| 非見開きページ | `images` は1件（part 0）。切替なし |

## 6. テスト

- `tests/cli.test.ts`:
  - `ensurePageImages` が非見開きで1枚、見開きで2枚を描画し、再呼び出しで再描画しない
  - `sentenceCountsByPart` が見開き2 partの文数を返し、合計が `buildTextPageFromOcr` の文数と一致する
  - 旧エンジンのキャッシュでは `null` を返す
- `tests/server.test.ts`:
  - `preparePage` のフェイク応答を新スキーマ（`images` / `part`）に更新
  - 画像ルート: 一時ディレクトリの JPEG を200で返す / 不正part・ページ外・ファイル無しで404
- `tests/pdf.test.ts` は変更なし
- 実機確認: 9ページ目で、音声の進行に合わせて右→左の画像が切り替わること

## 7. 非ゴール

- 見開き全体の1枚表示
- ピンチズーム・全画面ビュー
- 画像内の現在行ハイライト
- `text.json` / `timings` の形式変更
- ページ画像の先読み（隣接ページ）

## 8. 移行

- 追加の再処理は不要。次回 `prepare` 時に画像が無ければ自動描画
- 古いページは glm-ocr キャッシュが無い場合、part切替なしで先頭画像のみ表示
- `README.md` の prepare API 説明に `images` と画像ルートを追記する

## 9. 承認記録

- 2026-12-11: ユーザーが設計内容を承認（読み上げ中の半分のみ表示、画像大＋現在文小、案A）
