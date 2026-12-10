# M0 スパイク実装計画 — Google Drive の本を OCR してスマホで聴く PWA

> **Superseded（2026-12-10）:** この計画は edge-tts / Python 前提の旧計画です。GPT-SoVITS + TypeScript 版の [M0 計画 v2](2026-12-10-drive-book-tts-gpt-sovits-ts-m0.md) に置き換えられました。以下は履歴として残します。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 横書き日本語の実本 1 冊で「rclone 取得 → PyMuPDF 解析 → Document AI OCR → 章・文分割 → edge-tts 音声化 → iPhone で HTTPS 再生」を通し、OCR / TTS の既定エンジンと iOS バックグラウンド再生の可否を確定する。

**Architecture:** `spikes/m0/` に使い捨ての Python CLI（`python -m m0`）を置き、`data/m0/<slug>/` の JSON ファイルを中間成果物にする。本番構成（`backend/`）には触れない。M0 の成果は M1 の設計入力であり、コードは M1 で作り直す。最小の FastAPI プレイヤーが HTTP Range 対応の音声と PWA シェルを配信し、Caddy（内部 TLS）+ WireGuard 経由で iPhone から使う。

**Tech Stack:** Python 3.11.9 / pydantic-settings / PyMuPDF / google-cloud-documentai / edge-tts / ffmpeg・ffprobe / FastAPI・Uvicorn / pytest・Ruff / rclone / Caddy（internal TLS）/ 素の HTML + JavaScript PWA / WireGuard

## Global Constraints

- ホストは Windows 11 Home。Python 3.11.9 と ffmpeg は導入済み。rclone v1.73.1 は `D:\rclone-v1.73.1\rclone.exe` に導入済みだが PATH に無い。Caddy と Google Cloud SDK は未導入で、Task 10 / Task 4 で導入する。
- Python 実行環境はリポジトリ直下の `.venv`（標準 venv）。グローバル環境・Conda は使わない。依存は `.venv` 内の `pip` で入れる。
- M0 のコードは `spikes/m0/` に置く使い捨てコード。本番コードは M1 で `backend/` に作り直す。M0 では SQLite を使わず、`data/m0/<slug>/` の JSON で中間成果物を保存する。
- M0 の検証本は横書き日本語の実本 1 冊。具体的なファイルはユーザーが実行時に指定する（設計書 §3）。iPhone を主対象に実機検証する。
- 配信は既存の WireGuard VPN + Caddy の内部 TLS。FastAPI は `127.0.0.1:8000` にのみ bind し、インターネットへ公開しない。M0 は VPN 内限定でアプリ認証なし。認証は M1。
- OCR の既定は Google Document AI、TTS の既定は edge-tts。M0 はこの 2 つを実本で評価する。
- プライバシー: OCR 時のみページ画像を Google Document AI へ送る。edge-tts は読み上げテキストを Microsoft の Edge 音声サービスへ送る。それ以外の外部送信は行わない。本文・OCR テキストをログに書かない。エラーはページ番号とエラー種別だけにする。
- Google AI Plus は Document AI の支払いには使えない（別会計）。M0 は Google Cloud の月 1,000 ページ無料枠で開始し、Google AI Plus には加入しない。
- M0 は品質確認のためページ画像を `data/m0/<slug>/tmp/` に残す。M1 では OCR 後に削除する。
- M0 の制限: 目次ページの自動除外は行わない（M1 の `skip_toc_tts` で実装）。柱・ノンブルの除去は OCR ページのブロック座標のみで、テキスト層ページはページ番号 regex のみ。再生位置の保存はブラウザの localStorage のみ（サーバー保存は M1）。
- 秘密情報と実行時データはコミットしない: `.env`、`data/`、サービスアカウント鍵（`data/m0/sa.json`）。既存 `.gitignore` がこれらを除外済み。
- UI と README は日本語。コード識別子は英語。
- 各タスクは最後にコミットする。テストはすべて `.venv` の Python で実行する。

---

## ファイル構成

```text
TestOCR/
  .venv/                              # リポジトリ直下（git 管理外）
  .env                                # M0 設定 + 秘密情報（git 管理外）
  README.md                           # プロジェクト概要と M0 へのリンク
  Caddyfile                           # 内部 TLS リバースプロキシ
  spikes/
    m0/
      pyproject.toml
      .env.example
      README.md
      src/m0/
        __init__.py
        __main__.py
        cli.py                        # サブコマンドとパイプライン連結
        config.py                     # .env 読み込み
        drive.py                      # rclone 一覧・ダウンロード・検索正規化
        pdf_analyze.py                # ページ解析・テキスト層判定・画像化
        ocr.py                        # OcrEngine 抽象・Document AI 実装・gzip 保存
        text_clean.py                 # 柱・ノンブル・ルビ・ふりがな除去
        text_split.py                 # 章・文・言語・TTS テキスト
        tts.py                        # edge-tts・キャッシュ・ffmpeg 結合・タイミング
        player/
          __init__.py
          app.py                      # FastAPI プレイヤー（Range 対応）
          static/
            index.html
            manifest.webmanifest
            sw.js
            icon-192.png              # Task 8 で生成してコミット
            icon-512.png              # Task 8 で生成してコミット
      tests/
        conftest.py
        test_config.py
        test_drive.py
        test_pdf_analyze.py
        test_ocr.py
        test_text_clean.py
        test_text_split.py
        test_tts.py
        test_player.py
        test_cli.py
  data/
    m0/
      sa.json                         # サービスアカウント鍵（git 管理外）
      <slug>/
        source.pdf
        drive.json
        pages.json
        ocr/p0001_0.json.gz
        text.json
        tts_cache/<sha256>.mp3
        audio/chapter_0.mp3
        timings/chapter_0.json
        tmp/p0001.jpg
  docs/superpowers/
    specs/2026-12-10-drive-book-tts-design.md
    specs/2026-12-10-m0-results.md    # Task 11 で作成
    plans/2026-12-10-drive-book-tts-m0.md
```

- ファイルは責務ごとに分ける。`drive` / `pdf_analyze` / `ocr` / `text_clean` / `text_split` / `tts` / `player` / `cli` は互いに独立してテストできる。
- `data/m0/<slug>/` は再実行可能なキャッシュ。OCR と TTS は既存ファイルがあれば再利用する。

---

## Task 1: スパイク基盤と設定

**Files:**
- Create: `spikes/m0/pyproject.toml`
- Create: `spikes/m0/src/m0/__init__.py`
- Create: `spikes/m0/src/m0/config.py`
- Create: `spikes/m0/.env.example`
- Create: `spikes/m0/README.md`
- Create: `README.md`
- Test: `spikes/m0/tests/test_config.py`

**Interfaces:**
- Consumes: なし
- Produces:
  - `Settings`（pydantic-settings）: `data_dir: Path`, `gdrive_remote: str`, `gdrive_root: str`, `docai_project: str`, `docai_location: str`, `docai_processor_id: str`, `google_application_credentials: Path | None`, `ocr_dpi: int`, `ocr_jpeg_quality: int`, `spread_ratio_threshold: float`, `text_layer_min_chars: int`, `text_layer_replacement_ratio: float`, `tts_voice_ja: str`, `tts_voice_en: str`, `tts_sentence_pause_ms: int`, `tts_paragraph_pause_ms: int`, `tts_concurrency: int`
  - `Settings.book_dir(slug: str) -> Path`
  - CLI 起動コマンド: `python -m m0 ...`（`pyproject.toml` の editable install で利用）

- [ ] **Step 1: 失敗する設定テストを書く**

`spikes/m0/tests/test_config.py`:

```python
from pathlib import Path

from m0.config import Settings


def test_settings_defaults(monkeypatch):
    monkeypatch.delenv("M0_DATA_DIR", raising=False)
    settings = Settings(_env_file=None)
    assert settings.data_dir == Path("data/m0")
    assert settings.ocr_dpi == 300
    assert settings.spread_ratio_threshold == 1.15
    assert settings.tts_voice_ja == "ja-JP-NanamiNeural"


def test_settings_env_override(monkeypatch):
    monkeypatch.setenv("M0_OCR_DPI", "200")
    monkeypatch.setenv("M0_TTS_CONCURRENCY", "2")
    monkeypatch.setenv("GOOGLE_APPLICATION_CREDENTIALS", "data/m0/sa.json")
    settings = Settings(_env_file=None)
    assert settings.ocr_dpi == 200
    assert settings.tts_concurrency == 2
    assert settings.google_application_credentials == Path("data/m0/sa.json")


def test_book_dir(monkeypatch, tmp_path):
    monkeypatch.setenv("M0_DATA_DIR", str(tmp_path))
    settings = Settings(_env_file=None)
    assert settings.book_dir("wagahai") == tmp_path / "wagahai"
```

- [ ] **Step 2: テストを実行して失敗させる**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_config.py -v
```

Expected: `ERROR` / `ModuleNotFoundError: No module named 'm0'`（または `.venv` が無い）。まだ実装が無いことを確認する。

- [ ] **Step 3: プロジェクトと設定を実装する**

`spikes/m0/pyproject.toml`:

```toml
[build-system]
requires = ["setuptools>=69"]
build-backend = "setuptools.build_meta"

[project]
name = "m0-spike"
version = "0.0.1"
description = "M0 spike for the Drive book OCR/TTS PWA"
requires-python = ">=3.11"
dependencies = [
  "fastapi>=0.115",
  "uvicorn[standard]>=0.32",
  "pydantic-settings>=2.6",
  "pymupdf>=1.24",
  "google-cloud-documentai>=2.34",
  "edge-tts>=6.1",
]

[project.optional-dependencies]
dev = [
  "pytest>=8.3",
  "httpx>=0.27",
  "ruff>=0.7",
]

[tool.setuptools.packages.find]
where = ["src"]

[tool.pytest.ini_options]
testpaths = ["tests"]
addopts = "-q"

[tool.ruff]
line-length = 100
target-version = "py311"
```

`spikes/m0/src/m0/__init__.py`:

```python
"""M0 spike package. Throwaway code; M1 rebuilds this in backend/."""
```

`spikes/m0/src/m0/config.py`:

```python
from __future__ import annotations

from pathlib import Path

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        env_prefix="M0_",
        extra="ignore",
        populate_by_name=True,
    )

    data_dir: Path = Path("data/m0")
    gdrive_remote: str = "gdrive:"
    gdrive_root: str = "Books"

    docai_project: str = ""
    docai_location: str = "us"
    docai_processor_id: str = ""
    google_application_credentials: Path | None = Field(
        default=None,
        validation_alias=AliasChoices(
            "GOOGLE_APPLICATION_CREDENTIALS",
            "M0_GOOGLE_APPLICATION_CREDENTIALS",
        ),
    )

    ocr_dpi: int = 300
    ocr_jpeg_quality: int = 90
    spread_ratio_threshold: float = 1.15
    text_layer_min_chars: int = 40
    text_layer_replacement_ratio: float = 0.05

    tts_voice_ja: str = "ja-JP-NanamiNeural"
    tts_voice_en: str = "en-US-AriaNeural"
    tts_sentence_pause_ms: int = 120
    tts_paragraph_pause_ms: int = 400
    tts_concurrency: int = 3

    def book_dir(self, slug: str) -> Path:
        return self.data_dir / slug
```

`spikes/m0/.env.example`:

```dotenv
# M0 spike configuration. Copy to the repository root as .env.
M0_DATA_DIR=./data/m0
M0_GDRIVE_REMOTE=gdrive:
M0_GDRIVE_ROOT=Books

M0_DOCAI_PROJECT=your-gcp-project-id
M0_DOCAI_LOCATION=us
M0_DOCAI_PROCESSOR_ID=your-processor-id
GOOGLE_APPLICATION_CREDENTIALS=./data/m0/sa.json

M0_OCR_DPI=300
M0_OCR_JPEG_QUALITY=90
M0_TTS_VOICE_JA=ja-JP-NanamiNeural
M0_TTS_VOICE_EN=en-US-AriaNeural
M0_TTS_SENTENCE_PAUSE_MS=120
M0_TTS_PARAGRAPH_PAUSE_MS=400
M0_TTS_CONCURRENCY=3
```

`spikes/m0/README.md`:

````markdown
# M0 スパイク

設計書 [`docs/superpowers/specs/2026-12-10-drive-book-tts-design.md`](../../docs/superpowers/specs/2026-12-10-drive-book-tts-design.md)
の M0 を検証する使い捨てコード。M1 では `backend/` に作り直す。

## セットアップ

リポジトリ直下で実行する。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\pip.exe install -e "spikes/m0[dev]"
Copy-Item spikes/m0/.env.example .env
```

`.env` に GCP プロジェクト、Document AI プロセッサ、サービスアカウント鍵のパスを設定する。

## プライバシー

- OCR 時はページ画像を Google Document AI に送る。
- edge-tts は読み上げテキストを Microsoft の Edge 音声サービスに送る。
- それ以外の外部送信はしない。本文と OCR テキストはログに書かない。

## 使い方

各サブコマンドの詳細は設計書の M0 手順とこの計画の Task 9 / Task 11 を参照。
````

`README.md`（リポジトリ直下）:

```markdown
# TestOCR

Google Drive の本を OCR してスマホで聴く PWA。

- 設計書: [`docs/superpowers/specs/2026-12-10-drive-book-tts-design.md`](docs/superpowers/specs/2026-12-10-drive-book-tts-design.md)
- M0 実装計画: [`docs/superpowers/plans/2026-12-10-drive-book-tts-m0.md`](docs/superpowers/plans/2026-12-10-drive-book-tts-m0.md)
- 現在: M0 スパイク実装中。手順は [`spikes/m0/README.md`](spikes/m0/README.md)。
```

- [ ] **Step 4: venv を作成し、依存をインストールする**

Run:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\pip.exe install -e "spikes/m0[dev]"
```

Expected: `Successfully installed ...` に `m0-spike`、`fastapi`、`pymupdf`、`google-cloud-documentai`、`edge-tts`、`pytest`、`httpx`、`ruff` が含まれる。

- [ ] **Step 5: テストを実行して通す**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_config.py -v
```

Expected: `3 passed`。

- [ ] **Step 6: Ruff を実行する**

Run:

```powershell
.\.venv\Scripts\ruff.exe check spikes/m0
```

Expected: `All checks passed!`。

- [ ] **Step 7: コミット**

```bash
git add README.md spikes/m0/pyproject.toml spikes/m0/.env.example spikes/m0/README.md spikes/m0/src/m0/__init__.py spikes/m0/src/m0/config.py spikes/m0/tests/test_config.py
git commit -m "feat(m0): scaffold spike package and settings"
```

---

## Task 2: rclone による Drive ソース

**Files:**
- Create: `spikes/m0/src/m0/drive.py`
- Create: `spikes/m0/tests/test_drive.py`
- Modify: `spikes/m0/README.md`（rclone セットアップ節を追記）

**Interfaces:**
- Consumes: なし
- Produces:
  - `DriveFile(path: str, name: str, size: int, mtime: str, md5: str | None)`
  - `DriveError(RuntimeError)`
  - `parse_lsjson(payload: str) -> list[DriveFile]`
  - `normalize_search(text: str) -> str`（NFKC → casefold → ひらがな→カタカナ）
  - `file_md5(path: Path) -> str`
  - `RcloneDriveSource(remote: str, runner: CommandRunner = _run)`
    - `.list_pdfs(root: str) -> list[DriveFile]`（`path` は `root/` を含むリモート相対パス）
    - `.download(file: DriveFile, dest: Path) -> Path`
  - `verify_download(path: Path, file: DriveFile) -> None`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/test_drive.py`:

```python
import json
import subprocess
from pathlib import Path

import pytest

from m0.drive import (
    DriveError,
    DriveFile,
    RcloneDriveSource,
    file_md5,
    normalize_search,
    parse_lsjson,
    verify_download,
)


LSJSON = json.dumps(
    [
        {
            "Path": "小説/吾輩は猫である.pdf",
            "Name": "吾輩は猫である.pdf",
            "Size": 12345,
            "ModTime": "2026-01-02T03:04:05.000000000Z",
            "Hashes": {"MD5": "d41d8cd98f00b204e9800998ecf8427e"},
        }
    ]
)


def test_parse_lsjson_extracts_md5():
    files = parse_lsjson(LSJSON)
    assert files == [
        DriveFile(
            path="小説/吾輩は猫である.pdf",
            name="吾輩は猫である.pdf",
            size=12345,
            mtime="2026-01-02T03:04:05.000000000Z",
            md5="d41d8cd98f00b204e9800998ecf8427e",
        )
    ]


def test_parse_lsjson_without_hash():
    payload = LSJSON.replace(
        '"Hashes": {"MD5": "d41d8cd98f00b204e9800998ecf8427e"}', '"Hashes": {}'
    )
    assert parse_lsjson(payload)[0].md5 is None


def test_list_pdfs_prefixes_root_and_uses_flags():
    calls = []

    def runner(command):
        calls.append(command)
        return subprocess.CompletedProcess(command, 0, stdout=LSJSON, stderr="")

    source = RcloneDriveSource("gdrive:", runner=runner)
    files = source.list_pdfs("Books")
    assert files[0].path == "Books/小説/吾輩は猫である.pdf"
    assert calls == [
        [
            "rclone",
            "lsjson",
            "gdrive:Books",
            "--recursive",
            "--files-only",
            "--include",
            "*.pdf",
            "--hash",
        ]
    ]


def test_list_pdfs_raises_on_rclone_error():
    def runner(command):
        return subprocess.CompletedProcess(command, 1, stdout="", stderr="403 forbidden")

    with pytest.raises(DriveError, match="403"):
        RcloneDriveSource("gdrive:", runner=runner).list_pdfs("Books")


def test_download_uses_copyto():
    calls = []

    def runner(command):
        calls.append(command)
        return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

    file = DriveFile("Books/a.pdf", "a.pdf", 3, "t", None)
    dest = Path("tmp/source.pdf")
    RcloneDriveSource("gdrive:", runner=runner).download(file, dest)
    assert calls == [["rclone", "copyto", "gdrive:Books/a.pdf", str(dest)]]


def test_verify_download_checks_size_and_md5(tmp_path):
    path = tmp_path / "a.pdf"
    path.write_bytes(b"abc")
    file = DriveFile("a.pdf", "a.pdf", 3, "t", file_md5(path))
    verify_download(path, file)

    with pytest.raises(DriveError):
        verify_download(path, DriveFile("a.pdf", "a.pdf", 4, "t", None))
    with pytest.raises(DriveError):
        verify_download(path, DriveFile("a.pdf", "a.pdf", 3, "t", "0" * 32))


def test_normalize_search_handles_width_case_and_kana():
    assert normalize_search("ＷＡＴＡＳＨＩ") == normalize_search("watashi")
    assert normalize_search("わがはい") == normalize_search("ワガハイ")
```

- [ ] **Step 2: テストを実行して失敗させる**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_drive.py -v
```

Expected: `ModuleNotFoundError: No module named 'm0.drive'`。

- [ ] **Step 3: 実装する**

`spikes/m0/src/m0/drive.py`:

```python
from __future__ import annotations

import hashlib
import json
import subprocess
import unicodedata
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Callable, Sequence

CommandRunner = Callable[[Sequence[str]], subprocess.CompletedProcess[str]]


class DriveError(RuntimeError):
    pass


@dataclass(frozen=True)
class DriveFile:
    path: str
    name: str
    size: int
    mtime: str
    md5: str | None


def _run(command: Sequence[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        list(command),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )


def parse_lsjson(payload: str) -> list[DriveFile]:
    rows = json.loads(payload)
    files: list[DriveFile] = []
    for row in rows:
        files.append(
            DriveFile(
                path=row["Path"],
                name=row["Name"],
                size=int(row["Size"]),
                mtime=row["ModTime"],
                md5=(row.get("Hashes") or {}).get("MD5"),
            )
        )
    return files


def normalize_search(text: str) -> str:
    normalized = unicodedata.normalize("NFKC", text).casefold()
    chars: list[str] = []
    for ch in normalized:
        code = ord(ch)
        if 0x3041 <= code <= 0x3096:
            chars.append(chr(code + 0x60))
        else:
            chars.append(ch)
    return "".join(chars)


def file_md5(path: Path) -> str:
    digest = hashlib.md5()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class RcloneDriveSource:
    def __init__(self, remote: str, runner: CommandRunner = _run) -> None:
        self.remote = remote
        self._run = runner

    def _remote(self, path: str) -> str:
        return f"{self.remote.rstrip(':')}:{path.lstrip('/')}"

    def list_pdfs(self, root: str) -> list[DriveFile]:
        root = root.strip("/")
        target = self._remote(root) if root else self.remote
        command = [
            "rclone",
            "lsjson",
            target,
            "--recursive",
            "--files-only",
            "--include",
            "*.pdf",
            "--hash",
        ]
        result = self._run(command)
        if result.returncode != 0:
            raise DriveError(result.stderr.strip() or f"rclone exited {result.returncode}")
        files = parse_lsjson(result.stdout)
        if not root:
            return files
        return [replace(file, path=f"{root}/{file.path}") for file in files]

    def download(self, file: DriveFile, dest: Path) -> Path:
        dest.parent.mkdir(parents=True, exist_ok=True)
        command = ["rclone", "copyto", self._remote(file.path), str(dest)]
        result = self._run(command)
        if result.returncode != 0:
            raise DriveError(result.stderr.strip() or f"rclone exited {result.returncode}")
        return dest


def verify_download(path: Path, file: DriveFile) -> None:
    actual_size = path.stat().st_size
    if actual_size != file.size:
        raise DriveError(f"size mismatch: expected {file.size}, got {actual_size}")
    if file.md5:
        actual_md5 = file_md5(path)
        if actual_md5.lower() != file.md5.lower():
            raise DriveError(f"md5 mismatch: expected {file.md5}, got {actual_md5}")
```

- [ ] **Step 4: テストを実行して通す**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_drive.py -v
```

Expected: `7 passed`。

- [ ] **Step 5: rclone を PATH に通す**

rclone は導入済みだが PATH に無い。ユーザー PATH に追加する。

Run:

```powershell
$rcloneDir = "D:\rclone-v1.73.1"
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath -notlike "*$rcloneDir*") {
    [Environment]::SetEnvironmentVariable("Path", "$userPath;$rcloneDir", "User")
}
$env:Path += ";$rcloneDir"
rclone version
```

Expected: `rclone v1.73.1` が表示される。

- [ ] **Step 6: gdrive リモートを設定する**

Run:

```powershell
rclone listremotes
```

Expected: 空、または既存の `gdrive:`。既に `gdrive:` がある場合はこの Step を飛ばす。

`gdrive:` が無い場合は対話設定を実行する。

Run:

```powershell
rclone config
```

入力:

```text
n) New remote
name> gdrive
Storage> drive
client_id> （空エンター）
client_secret> （空エンター）
scope> 2
root_folder_id> （空エンター）
service_account_file> （空エンター）
Edit advanced config? n
Use web browser to automatically authenticate rclone with remote? y
Configure this as a Shared Drive (Team Drive)? n
Keep this "gdrive" remote? y
q) Quit config
```

ブラウザが開いたら、読み取り専用スコープで認証する。Expected: `rclone listremotes` が `gdrive:` を表示する。

- [ ] **Step 7: rclone の実疎通を確認する**

Run:

```powershell
rclone lsd gdrive:Books
rclone lsjson gdrive:Books --recursive --files-only --include "*.pdf" --hash | Select-Object -First 20
```

Expected: `lsd` はフォルダ一覧、`lsjson` は PDF の JSON 配列（`Path`, `Name`, `Size`, `ModTime`, `Hashes.MD5`）を返す。`Books` が無い場合は `.env` の `M0_GDRIVE_ROOT` を実際のルートに変更する。

- [ ] **Step 8: README に rclone 手順を追記する**

`spikes/m0/README.md` の末尾に追記:

```markdown
## rclone

- リモート名: `gdrive`（`scope = drive.readonly`）
- 検索ルート: `.env` の `M0_GDRIVE_ROOT`（既定 `Books`）
- 確認: `rclone lsd gdrive:Books` と `rclone lsjson gdrive:Books --recursive --files-only --include "*.pdf" --hash`
```

- [ ] **Step 9: コミット**

```bash
git add spikes/m0/src/m0/drive.py spikes/m0/tests/test_drive.py spikes/m0/README.md
git commit -m "feat(m0): add rclone drive source with search normalization"
```

---

## Task 3: PDF 解析とページ画像化

**Files:**
- Create: `spikes/m0/src/m0/pdf_analyze.py`
- Create: `spikes/m0/tests/conftest.py`
- Create: `spikes/m0/tests/test_pdf_analyze.py`

**Interfaces:**
- Consumes: なし
- Produces:
  - `PdfError(RuntimeError)`, `EncryptedPdfError(PdfError)`
  - `PageInfo(page_no, width, height, text, char_count, replacement_ratio, image_coverage, image_count, needs_ocr, is_spread)`
  - `PdfInfo(path, title, page_count, pages, toc)`
  - `RenderedImage(path: Path, width: int, height: int)`
  - `analyze_pdf(path: Path, min_chars: int = 40, replacement_ratio: float = 0.05, spread_threshold: float = 1.15) -> PdfInfo`
  - `render_page_jpeg(pdf_path: Path, page_no: int, out_path: Path, dpi: int = 300, quality: int = 90, clip: pymupdf.Rect | None = None) -> RenderedImage`
  - `render_spread_halves(pdf_path: Path, page_no: int, out_dir: Path, dpi: int = 300, quality: int = 90, order: str = "right_to_left") -> list[RenderedImage]`

- [ ] **Step 1: テスト用 PDF フィクスチャを書く**

`spikes/m0/tests/conftest.py`:

```python
from pathlib import Path

import pymupdf
import pytest


def _text_pdf(path: Path, text: str, *, size: tuple[float, float] = (595, 842)) -> Path:
    doc = pymupdf.open()
    page = doc.new_page(width=size[0], height=size[1])
    page.insert_text((72, 100), text, fontname="helv", fontsize=14)
    doc.save(path)
    doc.close()
    return path


@pytest.fixture
def text_pdf(tmp_path: Path) -> Path:
    return _text_pdf(
        tmp_path / "text.pdf",
        "This is a text layer page with enough characters for detection.",
    )


@pytest.fixture
def image_only_pdf(tmp_path: Path) -> Path:
    source = _text_pdf(
        tmp_path / "source.pdf",
        "This page is rendered as an image only. The text is not selectable.",
    )
    source_doc = pymupdf.open(source)
    pixmap = source_doc[0].get_pixmap(dpi=150, colorspace=pymupdf.csRGB, alpha=False)
    source_doc.close()

    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    page.insert_image(page.rect, pixmap=pixmap)
    out = tmp_path / "image_only.pdf"
    doc.save(out)
    doc.close()
    return out


@pytest.fixture
def spread_pdf(tmp_path: Path) -> Path:
    return _text_pdf(tmp_path / "spread.pdf", "Spread test page.", size=(842, 595))
```

- [ ] **Step 2: 失敗する解析テストを書く**

`spikes/m0/tests/test_pdf_analyze.py`:

```python
import pymupdf
import pytest

from m0.pdf_analyze import (
    EncryptedPdfError,
    analyze_pdf,
    render_page_jpeg,
    render_spread_halves,
)


def test_text_layer_page_is_detected(text_pdf):
    info = analyze_pdf(text_pdf)
    page = info.pages[0]
    assert page.char_count >= 40
    assert page.needs_ocr is False
    assert page.is_spread is False


def test_image_only_page_needs_ocr(image_only_pdf):
    page = analyze_pdf(image_only_pdf).pages[0]
    assert page.char_count == 0
    assert page.image_coverage > 0.9
    assert page.needs_ocr is True


def test_low_text_page_needs_ocr(tmp_path):
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), "abc")
    path = tmp_path / "low.pdf"
    doc.save(path)
    doc.close()
    assert analyze_pdf(path).pages[0].needs_ocr is True


def test_spread_detection(spread_pdf):
    assert analyze_pdf(spread_pdf).pages[0].is_spread is True


def test_toc_is_read(text_pdf):
    doc = pymupdf.open(text_pdf)
    doc.set_toc([[1, "Chapter 1", 1]])
    doc.saveIncr()
    doc.close()
    assert analyze_pdf(text_pdf).toc == [(1, "Chapter 1", 1)]


def test_render_page_jpeg(tmp_path, text_pdf):
    rendered = render_page_jpeg(text_pdf, 1, tmp_path / "p1.jpg", dpi=150)
    assert rendered.path.exists()
    assert rendered.width == pytest.approx(595 / 72 * 150, abs=2)
    pixmap = pymupdf.Pixmap(str(rendered.path))
    assert pixmap.width == rendered.width
    assert pixmap.height == rendered.height


def test_render_spread_halves_order(tmp_path, spread_pdf):
    halves = render_spread_halves(spread_pdf, 1, tmp_path, dpi=150, order="right_to_left")
    assert [half.path.name for half in halves] == ["p0001_right.jpg", "p0001_left.jpg"]
    assert halves[0].width == pytest.approx(halves[1].width, abs=2)


def test_encrypted_pdf_is_rejected(tmp_path):
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), "secret")
    path = tmp_path / "encrypted.pdf"
    doc.save(path, encryption=pymupdf.PDF_ENCRYPT_AES_256, owner_pw="owner", user_pw="secret")
    doc.close()
    with pytest.raises(EncryptedPdfError):
        analyze_pdf(path)
```

- [ ] **Step 3: テストを実行して失敗させる**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_pdf_analyze.py -v
```

Expected: `ModuleNotFoundError: No module named 'm0.pdf_analyze'`。

- [ ] **Step 4: 実装する**

`spikes/m0/src/m0/pdf_analyze.py`:

```python
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import pymupdf


class PdfError(RuntimeError):
    pass


class EncryptedPdfError(PdfError):
    pass


@dataclass(frozen=True)
class PageInfo:
    page_no: int
    width: float
    height: float
    text: str
    char_count: int
    replacement_ratio: float
    image_coverage: float
    image_count: int
    needs_ocr: bool
    is_spread: bool


@dataclass(frozen=True)
class PdfInfo:
    path: Path
    title: str
    page_count: int
    pages: list[PageInfo]
    toc: list[tuple[int, str, int]]


@dataclass(frozen=True)
class RenderedImage:
    path: Path
    width: int
    height: int


def _text_stats(text: str) -> tuple[int, float]:
    chars = [ch for ch in text if not ch.isspace()]
    if not chars:
        return 0, 0.0
    bad = sum(1 for ch in chars if ch == "\ufffd" or (ord(ch) < 32 and ch not in "\n\r\t"))
    return len(chars), bad / len(chars)


def _image_coverage(page: pymupdf.Page) -> float:
    page_area = abs(page.rect)
    if page_area <= 0:
        return 0.0
    covered = 0.0
    for image in page.get_images(full=True):
        for rect in page.get_image_rects(image[0]):
            covered += abs(rect & page.rect)
    return min(1.0, covered / page_area)


def analyze_pdf(
    path: Path,
    min_chars: int = 40,
    replacement_ratio: float = 0.05,
    spread_threshold: float = 1.15,
) -> PdfInfo:
    doc = pymupdf.open(path)
    try:
        if doc.needs_pass:
            raise EncryptedPdfError(f"encrypted PDF: {path}")
        pages: list[PageInfo] = []
        for index, page in enumerate(doc, start=1):
            text = page.get_text("text")
            char_count, bad_ratio = _text_stats(text)
            coverage = _image_coverage(page)
            width = page.rect.width
            height = page.rect.height
            needs_ocr = (
                char_count < min_chars
                or bad_ratio > replacement_ratio
                or (coverage >= 0.5 and char_count < 20)
            )
            pages.append(
                PageInfo(
                    page_no=index,
                    width=width,
                    height=height,
                    text=text,
                    char_count=char_count,
                    replacement_ratio=bad_ratio,
                    image_coverage=coverage,
                    image_count=len(page.get_images(full=True)),
                    needs_ocr=needs_ocr,
                    is_spread=height > 0 and (width / height) > spread_threshold,
                )
            )
        toc = [
            (int(level), title, int(page_no))
            for level, title, page_no in doc.get_toc(simple=True)
        ]
        metadata = doc.metadata or {}
        return PdfInfo(
            path=Path(path),
            title=metadata.get("title") or Path(path).stem,
            page_count=len(pages),
            pages=pages,
            toc=toc,
        )
    finally:
        doc.close()


def render_page_jpeg(
    pdf_path: Path,
    page_no: int,
    out_path: Path,
    dpi: int = 300,
    quality: int = 90,
    clip: pymupdf.Rect | None = None,
) -> RenderedImage:
    doc = pymupdf.open(pdf_path)
    try:
        page = doc[page_no - 1]
        pixmap = page.get_pixmap(
            dpi=dpi,
            colorspace=pymupdf.csRGB,
            alpha=False,
            clip=clip,
        )
        out_path.parent.mkdir(parents=True, exist_ok=True)
        pixmap.save(str(out_path), jpg_quality=quality)
        return RenderedImage(path=out_path, width=pixmap.width, height=pixmap.height)
    finally:
        doc.close()


def render_spread_halves(
    pdf_path: Path,
    page_no: int,
    out_dir: Path,
    dpi: int = 300,
    quality: int = 90,
    order: str = "right_to_left",
) -> list[RenderedImage]:
    doc = pymupdf.open(pdf_path)
    try:
        page = doc[page_no - 1]
        rect = page.rect
        middle = rect.x0 + rect.width / 2
        left = pymupdf.Rect(rect.x0, rect.y0, middle, rect.y1)
        right = pymupdf.Rect(middle, rect.y0, rect.x1, rect.y1)
        if order == "left_to_right":
            halves = [("left", left), ("right", right)]
        else:
            halves = [("right", right), ("left", left)]
    finally:
        doc.close()

    rendered: list[RenderedImage] = []
    for part, clip in halves:
        out_path = out_dir / f"p{page_no:04d}_{part}.jpg"
        rendered.append(
            render_page_jpeg(
                pdf_path,
                page_no,
                out_path,
                dpi=dpi,
                quality=quality,
                clip=clip,
            )
        )
    return rendered
```

- [ ] **Step 5: テストを実行して通す**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_pdf_analyze.py -v
```

Expected: `8 passed`。

- [ ] **Step 6: コミット**

```bash
git add spikes/m0/src/m0/pdf_analyze.py spikes/m0/tests/conftest.py spikes/m0/tests/test_pdf_analyze.py
git commit -m "feat(m0): analyze PDF pages and render page images"
```

---

## Task 4: OCR アダプタ（Document AI）

**Files:**
- Create: `spikes/m0/src/m0/ocr.py`
- Create: `spikes/m0/tests/test_ocr.py`
- Modify: `spikes/m0/README.md`（GCP / Document AI セットアップ節を追記）

**Interfaces:**
- Consumes: `Settings`（Task 1）
- Produces:
  - `OcrBlock(text, bbox: tuple[float, float, float, float], confidence, font_size, language)`
  - `OcrResult(text, blocks, detected_languages, engine, image_width, image_height, raw)`
    - `.to_dict() -> dict`
    - `.from_dict(payload) -> OcrResult`
  - `OcrEngine` Protocol: `name: str`, `recognize(image_path: Path, page_ref: str, language_hint: str | None = None) -> OcrResult`
  - `OcrError(RuntimeError)`
  - `anchor_text(anchor, full_text: str) -> str`
  - `parse_document(document, engine: str) -> OcrResult`
  - `DocumentAiEngine(client, processor_name, sleeper=time.sleep)`
    - `.from_settings(settings: Settings) -> DocumentAiEngine`
  - `save_ocr_result(result: OcrResult, path: Path) -> None`
  - `load_ocr_result(path: Path) -> OcrResult`

**Document AI の M0 方針:** 言語ヒントはアダプタ互換のために受け取るが、M0 の Document AI リクエストには送らない（Document AI OCR の自動言語判定を使う）。ページ画像 1 枚を 1 回のオンライン処理で送る。

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/test_ocr.py`:

```python
from pathlib import Path

import pytest
from google.api_core import exceptions as gexc
from google.cloud import documentai_v1 as documentai
from google.protobuf import json_format

from m0.ocr import (
    DocumentAiEngine,
    OcrBlock,
    OcrError,
    OcrResult,
    anchor_text,
    load_ocr_result,
    parse_document,
    save_ocr_result,
)


def make_document():
    payload = {
        "text": "第一章 テスト\nこれは本文です。\n",
        "pages": [
            {
                "blocks": [
                    {
                        "layout": {
                            "text_anchor": {
                                "text_segments": [{"start_index": "0", "end_index": "7"}]
                            },
                            "confidence": 0.96,
                            "bounding_poly": {
                                "vertices": [
                                    {"x": 10, "y": 20},
                                    {"x": 110, "y": 20},
                                    {"x": 110, "y": 50},
                                    {"x": 10, "y": 50},
                                ]
                            },
                        },
                        "detected_languages": [
                            {"language_code": "ja", "confidence": 0.99}
                        ],
                    },
                    {
                        "layout": {
                            "text_anchor": {
                                "text_segments": [{"start_index": "8", "end_index": "16"}]
                            },
                            "confidence": 0.91,
                            "bounding_poly": {
                                "vertices": [
                                    {"x": 10, "y": 60},
                                    {"x": 210, "y": 60},
                                    {"x": 210, "y": 90},
                                    {"x": 10, "y": 90},
                                ]
                            },
                        },
                        "detected_languages": [
                            {"language_code": "ja", "confidence": 0.98}
                        ],
                    },
                ]
            }
        ],
    }
    return json_format.ParseDict(payload, documentai.Document())


def test_anchor_text_uses_segments():
    document = make_document()
    anchor = document.pages[0].blocks[0].layout.text_anchor
    assert anchor_text(anchor, document.text) == "第一章 テスト"


def test_parse_document_extracts_blocks_and_languages():
    result = parse_document(make_document(), "documentai")
    assert result.engine == "documentai"
    assert result.text.startswith("第一章")
    assert len(result.blocks) == 2
    assert result.blocks[0].bbox == (10.0, 20.0, 110.0, 50.0)
    assert result.blocks[0].confidence == pytest.approx(0.96)
    assert result.detected_languages == ["ja"]


class FakeClient:
    def __init__(self, document, failures: int = 0):
        self.document = document
        self.failures = failures
        self.calls = 0

    def process_document(self, request):
        self.calls += 1
        if self.calls <= self.failures:
            raise gexc.ServiceUnavailable("try again")
        return documentai.ProcessResponse(document=self.document)


def test_documentai_engine_retries_and_saves_raw(tmp_path: Path):
    sleeps = []
    engine = DocumentAiEngine(
        client=FakeClient(make_document(), failures=1),
        processor_name="projects/p/locations/us/processors/x",
        sleeper=sleeps.append,
    )
    image = tmp_path / "p1.jpg"
    image.write_bytes(b"jpeg")
    result = engine.recognize(image, "p1", "ja")
    assert sleeps == [1]
    assert result.raw is not None
    assert result.engine == "documentai"


def test_documentai_engine_gives_up_after_three_attempts(tmp_path: Path):
    sleeps = []
    engine = DocumentAiEngine(
        client=FakeClient(make_document(), failures=3),
        processor_name="x",
        sleeper=sleeps.append,
    )
    image = tmp_path / "p1.jpg"
    image.write_bytes(b"jpeg")
    with pytest.raises(OcrError):
        engine.recognize(image, "p1")
    assert sleeps == [1, 2]


def test_ocr_result_roundtrip(tmp_path: Path):
    result = OcrResult(
        text="テスト",
        blocks=[OcrBlock("テスト", (0, 0, 10, 10), 0.9, None, "ja")],
        detected_languages=["ja"],
        engine="fake",
        image_width=100,
        image_height=200,
    )
    path = tmp_path / "p.json.gz"
    save_ocr_result(result, path)
    assert load_ocr_result(path) == result
```

- [ ] **Step 2: テストを実行して失敗させる**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_ocr.py -v
```

Expected: `ModuleNotFoundError: No module named 'm0.ocr'`。

- [ ] **Step 3: 実装する**

`spikes/m0/src/m0/ocr.py`:

```python
from __future__ import annotations

import gzip
import json
import os
import time
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Callable, Protocol

from google.api_core import exceptions as gexc
from google.cloud import documentai_v1 as documentai
from google.protobuf.json_format import MessageToDict

from .config import Settings


class OcrError(RuntimeError):
    pass


@dataclass(frozen=True)
class OcrBlock:
    text: str
    bbox: tuple[float, float, float, float]
    confidence: float
    font_size: float | None = None
    language: str | None = None


@dataclass(frozen=True)
class OcrResult:
    text: str
    blocks: list[OcrBlock]
    detected_languages: list[str]
    engine: str
    image_width: int = 0
    image_height: int = 0
    raw: dict | None = None

    def to_dict(self) -> dict:
        return {
            "text": self.text,
            "blocks": [
                {
                    "text": block.text,
                    "bbox": list(block.bbox),
                    "confidence": block.confidence,
                    "font_size": block.font_size,
                    "language": block.language,
                }
                for block in self.blocks
            ],
            "detected_languages": self.detected_languages,
            "engine": self.engine,
            "image_width": self.image_width,
            "image_height": self.image_height,
            "raw": self.raw,
        }

    @classmethod
    def from_dict(cls, payload: dict) -> "OcrResult":
        return cls(
            text=payload["text"],
            blocks=[
                OcrBlock(
                    text=block["text"],
                    bbox=tuple(block["bbox"]),
                    confidence=float(block["confidence"]),
                    font_size=block.get("font_size"),
                    language=block.get("language"),
                )
                for block in payload["blocks"]
            ],
            detected_languages=list(payload.get("detected_languages", [])),
            engine=payload["engine"],
            image_width=int(payload.get("image_width", 0)),
            image_height=int(payload.get("image_height", 0)),
            raw=payload.get("raw"),
        )


class OcrEngine(Protocol):
    name: str

    def recognize(
        self,
        image_path: Path,
        page_ref: str,
        language_hint: str | None = None,
    ) -> OcrResult: ...


def anchor_text(anchor: Any, full_text: str) -> str:
    parts: list[str] = []
    for segment in anchor.text_segments:
        start = int(segment.start_index)
        end = int(segment.end_index)
        parts.append(full_text[start:end])
    return "".join(parts)


def parse_document(document: Any, engine: str) -> OcrResult:
    blocks: list[OcrBlock] = []
    languages: set[str] = set()

    for page in document.pages:
        for block in page.blocks:
            layout = block.layout
            text = anchor_text(layout.text_anchor, document.text)
            if not text.strip():
                continue

            vertices = list(layout.bounding_poly.vertices)
            xs = [vertex.x for vertex in vertices] or [0.0]
            ys = [vertex.y for vertex in vertices] or [0.0]
            bbox = (float(min(xs)), float(min(ys)), float(max(xs)), float(max(ys)))

            block_languages = [
                language.language_code
                for language in block.detected_languages
                if language.language_code
            ]
            languages.update(block_languages)

            font_size: float | None = None
            style = getattr(layout, "text_style", None)
            if style is not None:
                try:
                    font_size = float(style.font_size)
                except (AttributeError, TypeError, ValueError):
                    font_size = None

            blocks.append(
                OcrBlock(
                    text=text.strip(),
                    bbox=bbox,
                    confidence=float(layout.confidence or 0.0),
                    font_size=font_size,
                    language=block_languages[0] if block_languages else None,
                )
            )

    return OcrResult(
        text=document.text,
        blocks=blocks,
        detected_languages=sorted(languages),
        engine=engine,
    )


RETRYABLE = (
    gexc.ServiceUnavailable,
    gexc.ResourceExhausted,
    gexc.InternalServerError,
    gexc.DeadlineExceeded,
)


class DocumentAiEngine:
    name = "documentai"

    def __init__(
        self,
        client: Any,
        processor_name: str,
        sleeper: Callable[[float], None] = time.sleep,
    ) -> None:
        self.client = client
        self.processor_name = processor_name
        self.sleeper = sleeper

    @classmethod
    def from_settings(cls, settings: Settings) -> "DocumentAiEngine":
        if settings.google_application_credentials:
            os.environ["GOOGLE_APPLICATION_CREDENTIALS"] = str(
                settings.google_application_credentials
            )
        client = documentai.DocumentProcessorServiceClient()
        processor_name = client.processor_path(
            settings.docai_project,
            settings.docai_location,
            settings.docai_processor_id,
        )
        return cls(client=client, processor_name=processor_name)

    def recognize(
        self,
        image_path: Path,
        page_ref: str,
        language_hint: str | None = None,
    ) -> OcrResult:
        raw_document = documentai.RawDocument(
            content=image_path.read_bytes(),
            mime_type="image/jpeg",
        )
        request = documentai.ProcessRequest(
            name=self.processor_name,
            raw_document=raw_document,
        )
        last_error: Exception | None = None
        for attempt in range(3):
            try:
                response = self.client.process_document(request=request)
                result = parse_document(response.document, self.name)
                raw = MessageToDict(
                    response._pb,
                    preserving_proto_field_name=True,
                )
                return replace(result, raw=raw)
            except RETRYABLE as exc:
                last_error = exc
                if attempt < 2:
                    self.sleeper(2**attempt)
        raise OcrError(f"{page_ref}: {last_error}") from last_error


def save_ocr_result(result: OcrResult, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8") as handle:
        json.dump(result.to_dict(), handle, ensure_ascii=False)


def load_ocr_result(path: Path) -> OcrResult:
    with gzip.open(path, "rt", encoding="utf-8") as handle:
        return OcrResult.from_dict(json.load(handle))
```

- [ ] **Step 4: テストを実行して通す**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_ocr.py -v
```

Expected: `5 passed`。

- [ ] **Step 5: Google Cloud SDK を導入する**

Run:

```powershell
winget install --id Google.CloudSDK -e
```

インストール後、PowerShell を開き直して確認する。

Run:

```powershell
gcloud version
```

Expected: `Google Cloud SDK ...` が表示される。

- [ ] **Step 6: GCP プロジェクト・課金・Document AI を設定する**

Run（`$PROJECT_ID` は世界で一意にする。既存プロジェクトを使う場合は `gcloud projects create` を飛ばす。Step 6〜8 は同じ PowerShell セッションで実行し、変数を保持する）:

```powershell
$PROJECT_ID = "m0-ocr-yisikawa-2026"

gcloud auth login
$BILLING_ACCOUNT = (gcloud billing accounts list --format="value(name)" | Select-Object -First 1)
gcloud projects create $PROJECT_ID --name="M0 OCR"
gcloud config set project $PROJECT_ID
gcloud billing projects link $PROJECT_ID --billing-account=$BILLING_ACCOUNT
gcloud services enable documentai.googleapis.com
```

Expected: プロジェクトが作成され、課金がリンクされ、`documentai.googleapis.com` が有効になる。

サービスアカウントを作成する。

Run:

```powershell
gcloud iam service-accounts create m0-ocr --display-name="M0 OCR"
gcloud projects add-iam-policy-binding $PROJECT_ID --member="serviceAccount:m0-ocr@$PROJECT_ID.iam.gserviceaccount.com" --role="roles/documentai.apiUser"
New-Item -ItemType Directory -Force data\m0 | Out-Null
gcloud iam service-accounts keys create data/m0/sa.json --iam-account="m0-ocr@$PROJECT_ID.iam.gserviceaccount.com"
```

Expected: `data/m0/sa.json` が作成される。このファイルはコミットしない。

- [ ] **Step 7: Document AI プロセッサを作成する**

GCP コンソールで作成する:

1. Cloud コンソール → Document AI → Processors → Create Processor
2. 「Enterprise Document OCR」（無ければ「Document OCR」）を選ぶ
3. リージョンは `asia-northeast1` を試し、作成できない場合は `us` を選ぶ
4. 名前を `m0-ocr` にして Create
5. 作成後の Processor ID を控える

CLI で確認する場合:

```powershell
$LOCATION = "us"
# asia-northeast1 で作成した場合は $LOCATION = "asia-northeast1" にする
gcloud documentai processors list --project=$PROJECT_ID --location=$LOCATION --format="table(name,display_name,type)"
```

Expected: `m0-ocr` の行が表示され、`name` の末尾が Processor ID。

`.env` を設定する（`M0_DOCAI_LOCATION` はプロセッサを作成したリージョンに合わせる）:

```dotenv
M0_DOCAI_PROJECT=m0-ocr-yisikawa-2026
M0_DOCAI_LOCATION=us
M0_DOCAI_PROCESSOR_ID=（手順 5 で控えた ID）
GOOGLE_APPLICATION_CREDENTIALS=./data/m0/sa.json
```

予算アラートを設定する（コンソール）:

1. Billing → Budgets & alerts → Create budget
2. Scope: 作成したプロジェクト
3. Amount: `$5`
4. Alerts: 50% と 100%
5. 保存する

- [ ] **Step 8: サービスアカウント鍵でのクライアント初期化を確認する**

Run:

```powershell
.\.venv\Scripts\python.exe -c "from m0.config import Settings; from m0.ocr import DocumentAiEngine; print(DocumentAiEngine.from_settings(Settings()).processor_name)"
```

Expected: `projects/m0-ocr-yisikawa-2026/locations/us/processors/...` が表示され、認証エラーが出ない。

- [ ] **Step 9: Document AI のライブ疎通を 1 ページで確認する**

Run:

```powershell
.\.venv\Scripts\python.exe -c "import pymupdf; d=pymupdf.open(); p=d.new_page(); p.insert_text((72,72),'M0 smoke test',fontname='helv'); d.save('data/m0/smoke.pdf')"
.\.venv\Scripts\python.exe -c "from pathlib import Path; from m0.pdf_analyze import render_page_jpeg; print(render_page_jpeg(Path('data/m0/smoke.pdf'), 1, Path('data/m0/smoke.jpg'), dpi=150))"
.\.venv\Scripts\python.exe -c "from pathlib import Path; from m0.config import Settings; from m0.ocr import DocumentAiEngine; r=DocumentAiEngine.from_settings(Settings()).recognize(Path('data/m0/smoke.jpg'),'smoke','en'); print(r.text)"
```

Expected: 最後のコマンドが `M0 smoke test` を含むテキストを表示する。失敗した場合はプロセッサ ID・リージョン・IAM ロールを確認する。

- [ ] **Step 10: README に GCP 手順を追記する**

`spikes/m0/README.md` の末尾に追記:

```markdown
## Google Document AI

- サービスアカウント: `m0-ocr`、ロール `roles/documentai.apiUser`
- 鍵: `data/m0/sa.json`（コミットしない）
- プロセッサ: Enterprise Document OCR（または Document OCR）
- 環境変数: `M0_DOCAI_PROJECT`, `M0_DOCAI_LOCATION`, `M0_DOCAI_PROCESSOR_ID`, `GOOGLE_APPLICATION_CREDENTIALS`
- 月 1,000 ページまで無料。予算アラートを $5 で設定する。
```

- [ ] **Step 11: コミット**

```bash
git add spikes/m0/src/m0/ocr.py spikes/m0/tests/test_ocr.py spikes/m0/README.md
git commit -m "feat(m0): add Document AI OCR adapter with retries and gzip cache"
```

---

## Task 5: テキストクリーニング（柱・ノンブル・ルビ）

**Files:**
- Create: `spikes/m0/src/m0/text_clean.py`
- Create: `spikes/m0/tests/test_text_clean.py`

**Interfaces:**
- Consumes: `OcrBlock`（Task 4）
- Produces:
  - `PageContent(page_no, part, text, blocks, width, height, from_ocr)`
  - `normalize_match(text: str) -> str`
  - `strip_page_numbers(text: str) -> str`
  - `remove_furigana_parens(text: str) -> str`
  - `normalize_body_text(text: str) -> str`
  - `drop_ruby_blocks(blocks: list[OcrBlock]) -> list[OcrBlock]`
  - `find_marginal_repeats(contents: list[PageContent], margin_ratio=0.1, repeat_ratio=0.3, min_pages=3) -> set[str]`
  - `clean_contents(contents, remove_ruby=True, remove_headers=True, remove_furigana=True) -> dict[int, str]`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/test_text_clean.py`:

```python
from m0.ocr import OcrBlock
from m0.text_clean import (
    PageContent,
    clean_contents,
    drop_ruby_blocks,
    find_marginal_repeats,
    normalize_body_text,
    normalize_match,
    remove_furigana_parens,
    strip_page_numbers,
)


def block(text: str, x0: float, y0: float, x1: float, y1: float) -> OcrBlock:
    return OcrBlock(text=text, bbox=(x0, y0, x1, y1), confidence=0.9)


def page(page_no: int, blocks: list[OcrBlock], height: float = 1000.0) -> PageContent:
    return PageContent(
        page_no=page_no,
        part=0,
        text="",
        blocks=blocks,
        width=700.0,
        height=height,
        from_ocr=True,
    )


def test_remove_furigana_keeps_kanji():
    assert remove_furigana_parens("吾輩（わがはい）は猫である。") == "吾輩は猫である。"
    assert remove_furigana_parens("これは（テスト）です。") == "これは（テスト）です。"


def test_strip_page_numbers():
    text = "本文です。\n- 12 -\n続きです。\niv"
    assert strip_page_numbers(text) == "本文です。\n続きです。"


def test_normalize_body_text_collapses_blank_lines():
    assert normalize_body_text("a  b\n\n\n\nc") == "a b\n\nc"


def test_drop_ruby_blocks_removes_small_kana_above_kanji():
    blocks = [
        block("吾輩は猫である。", 10, 100, 300, 120),
        block("わがはい", 12, 122, 80, 130),
        block("これは本文です。", 10, 200, 300, 220),
        block("本文です。", 10, 400, 300, 420),
    ]
    kept = drop_ruby_blocks(blocks)
    assert [item.text for item in kept] == [
        "吾輩は猫である。",
        "これは本文です。",
        "本文です。",
    ]


def test_drop_ruby_does_not_remove_distant_small_kana():
    blocks = [
        block("吾輩は猫である。", 10, 100, 300, 120),
        block("これは本文です。", 10, 200, 300, 220),
        block("本文です。", 10, 400, 300, 420),
        block("わがはい", 500, 500, 560, 508),
    ]
    kept = drop_ruby_blocks(blocks)
    assert "わがはい" in [item.text for item in kept]


def test_find_marginal_repeats():
    contents = []
    for page_no in range(1, 6):
        blocks = [
            block("同じ柱", 10, 10, 200, 30),
            block(f"本文{page_no}", 10, 200, 300, 220),
        ]
        contents.append(page(page_no, blocks))

    repeats = find_marginal_repeats(contents)
    assert "同じ柱" in repeats
    assert all(normalize_match(f"本文{n}") not in repeats for n in range(1, 6))


def test_clean_contents_joins_spread_parts_in_order():
    contents = [
        PageContent(
            page_no=1,
            part=0,
            text="",
            blocks=[block("右ページ", 10, 100, 300, 120)],
            width=700,
            height=1000,
            from_ocr=True,
        ),
        PageContent(
            page_no=1,
            part=1,
            text="",
            blocks=[block("左ページ", 10, 100, 300, 120)],
            width=700,
            height=1000,
            from_ocr=True,
        ),
    ]
    assert clean_contents(contents)[1] == "右ページ\n\n左ページ"
```

- [ ] **Step 2: テストを実行して失敗させる**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_text_clean.py -v
```

Expected: `ModuleNotFoundError: No module named 'm0.text_clean'`。

- [ ] **Step 3: 実装する**

`spikes/m0/src/m0/text_clean.py`:

```python
from __future__ import annotations

import math
import re
import statistics
import unicodedata
from collections import Counter
from dataclasses import dataclass

from .ocr import OcrBlock


PAGE_NUMBER_RE = re.compile(r"^\s*[-–—]?\s*[0-9０-９ivxlcdmIVXLCDM]+\s*[-–—]?\s*$")
FURIGANA_RE = re.compile(
    r"(?P<base>[\u3400-\u9fff々〆ヵヶ]+)[（(](?P<ruby>[ぁ-ゖァ-ヺー]{1,12})[）)]"
)
KANA_ONLY_RE = re.compile(r"^[ぁ-ゖァ-ヺー、。！？「」『』（）()\s]+$")
KANJI_RE = re.compile(r"[\u3400-\u9fff々〆ヵヶ]")


@dataclass(frozen=True)
class PageContent:
    page_no: int
    part: int
    text: str
    blocks: list[OcrBlock]
    width: float
    height: float
    from_ocr: bool


def normalize_match(text: str) -> str:
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text)).casefold()


def strip_page_numbers(text: str) -> str:
    return "\n".join(
        line for line in text.splitlines() if not PAGE_NUMBER_RE.match(line)
    )


def remove_furigana_parens(text: str) -> str:
    return FURIGANA_RE.sub(lambda match: match.group("base"), text)


def normalize_body_text(text: str) -> str:
    text = re.sub(r"[ \t\u3000]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _block_height(block: OcrBlock) -> float:
    return max(0.0, block.bbox[3] - block.bbox[1])


def _has_kanji(text: str) -> bool:
    return bool(KANJI_RE.search(text))


def _is_kana_only(text: str) -> bool:
    stripped = text.strip()
    return bool(stripped) and KANA_ONLY_RE.match(stripped) is not None


def _adjacent(ruby: OcrBlock, text_block: OcrBlock) -> bool:
    rx0, _, rx1, _ = ruby.bbox
    bx0, by0, bx1, by1 = text_block.bbox
    overlap_x = rx1 > bx0 and rx0 < bx1
    gap = max(0.0, by0 - ruby.bbox[3], ruby.bbox[1] - by1)
    block_height = max(1.0, by1 - by0)
    return overlap_x and gap <= block_height * 0.6


def drop_ruby_blocks(blocks: list[OcrBlock]) -> list[OcrBlock]:
    heights = [
        _block_height(block)
        for block in blocks
        if _block_height(block) > 0 and len(block.text.strip()) >= 5
    ]
    if len(heights) < 3:
        return blocks
    median = statistics.median(heights)
    if median <= 0:
        return blocks

    kept: list[OcrBlock] = []
    for block in blocks:
        height = _block_height(block)
        is_ruby = (
            height > 0
            and height < median * 0.6
            and _is_kana_only(block.text)
            and any(
                other is not block
                and _has_kanji(other.text)
                and _block_height(other) >= median * 0.8
                and _adjacent(block, other)
                for other in blocks
            )
        )
        if not is_ruby:
            kept.append(block)
    return kept


def find_marginal_repeats(
    contents: list[PageContent],
    margin_ratio: float = 0.1,
    repeat_ratio: float = 0.3,
    min_pages: int = 3,
) -> set[str]:
    usable = [content for content in contents if content.blocks and content.height > 0]
    if len(usable) < min_pages:
        return set()

    counts: Counter[str] = Counter()
    for content in usable:
        seen: set[str] = set()
        for block in content.blocks:
            _, y0, _, y1 = block.bbox
            in_top = y1 <= content.height * margin_ratio
            in_bottom = y0 >= content.height * (1 - margin_ratio)
            if in_top or in_bottom:
                key = normalize_match(block.text)
                if key:
                    seen.add(key)
        counts.update(seen)

    threshold = max(2, math.ceil(len(usable) * repeat_ratio))
    return {key for key, count in counts.items() if count >= threshold}


def clean_contents(
    contents: list[PageContent],
    remove_ruby: bool = True,
    remove_headers: bool = True,
    remove_furigana: bool = True,
) -> dict[int, str]:
    repeats = (
        find_marginal_repeats([content for content in contents if content.blocks])
        if remove_headers
        else set()
    )

    by_page: dict[int, list[tuple[int, str]]] = {}
    for content in contents:
        text = content.text
        if content.blocks:
            blocks = content.blocks
            if remove_headers:
                blocks = [
                    block
                    for block in blocks
                    if normalize_match(block.text) not in repeats
                ]
            if remove_ruby:
                blocks = drop_ruby_blocks(blocks)
            text = "\n\n".join(
                block.text.strip() for block in blocks if block.text.strip()
            )
        text = strip_page_numbers(text)
        if remove_furigana:
            text = remove_furigana_parens(text)
        text = normalize_body_text(text)
        by_page.setdefault(content.page_no, []).append((content.part, text))

    return {
        page_no: "\n\n".join(text for _, text in sorted(parts))
        for page_no, parts in sorted(by_page.items())
    }
```

- [ ] **Step 4: テストを実行して通す**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_text_clean.py -v
```

Expected: `7 passed`。

- [ ] **Step 5: コミット**

```bash
git add spikes/m0/src/m0/text_clean.py spikes/m0/tests/test_text_clean.py
git commit -m "feat(m0): clean headers, page numbers, ruby, and furigana"
```

---

## Task 6: 章・文分割、言語判定、TTS テキスト

**Files:**
- Create: `spikes/m0/src/m0/text_split.py`
- Create: `spikes/m0/tests/test_text_split.py`

**Interfaces:**
- Consumes: なし
- Produces:
  - `Sentence(text, tts_text, language, paragraph_index)`
  - `Chapter(idx, title, start_page, end_page, text, sentences)`
  - `detect_language(text) -> str`（`"ja"` / `"en"` / `"unknown"`）
  - `detect_book_language(texts) -> str`（`"ja"` / `"en"` / `"mixed"`）
  - `split_sentences_ja(text) -> list[str]`
  - `split_sentences_en(text) -> list[str]`
  - `split_long_sentence(sentence, language) -> list[str]`
  - `normalize_tts_text(text, user_dictionary=None, remove_urls=True) -> str`
  - `detect_chapters(toc, page_texts, fallback_chars=8000) -> list[Chapter]`
  - `build_chapters(toc, page_texts, language="ja", fallback_chars=8000) -> list[Chapter]`
  - `chapter_to_dict(chapter: Chapter) -> dict`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/test_text_split.py`:

```python
from m0.text_split import (
    build_chapters,
    detect_book_language,
    detect_chapters,
    detect_language,
    normalize_tts_text,
    split_long_sentence,
    split_sentences_en,
    split_sentences_ja,
)


def test_detect_language():
    assert detect_language("これは日本語です。") == "ja"
    assert detect_language("漢字だけ") == "ja"
    assert detect_language("Hello world") == "en"
    assert detect_language("日本語 English") == "ja"
    assert detect_language("12345") == "unknown"


def test_detect_book_language():
    assert detect_book_language(["これは日本語です。"]) == "ja"
    assert detect_book_language(["Hello world."]) == "en"
    assert detect_book_language(["これは日本語です。", "Hello world."]) == "mixed"


def test_split_japanese_sentences():
    assert split_sentences_ja("彼は「本当？」と言った。次だ。") == [
        "彼は「本当？」",
        "と言った。",
        "次だ。",
    ]


def test_split_japanese_respects_brackets():
    assert split_sentences_ja("これは（注。付き）です。次。") == [
        "これは（注。付き）です。",
        "次。",
    ]


def test_split_english_sentences():
    assert split_sentences_en('Mr. Smith went home. He said, "Hello." Then left.') == [
        "Mr. Smith went home.",
        'He said, "Hello."',
        "Then left.",
    ]


def test_split_english_keeps_decimals():
    assert split_sentences_en("It was 3.14 degrees. Next.") == [
        "It was 3.14 degrees.",
        "Next.",
    ]


def test_split_long_sentence_by_comma():
    text = "あ" * 200 + "、" + "い" * 200 + "。"
    assert [len(part) for part in split_long_sentence(text, "ja")] == [201, 201]


def test_normalize_tts_text():
    assert normalize_tts_text("ﾃｽﾄ  https://example.com です", remove_urls=True) == "テスト です"


def test_detect_chapters_from_toc():
    toc = [[1, "第一章", 1], [1, "第二章", 3]]
    texts = {
        1: "第一章の本文" + "あ" * 600,
        2: "続き" + "い" * 600,
        3: "第二章の本文" + "う" * 600,
        4: "続き2" + "え" * 600,
    }
    chapters = detect_chapters(toc, texts)
    assert [(c.title, c.start_page, c.end_page) for c in chapters] == [
        ("第一章", 1, 2),
        ("第二章", 3, 4),
    ]


def test_detect_chapters_from_headings():
    texts = {
        1: "第一章 はじめに\n" + "あ" * 600,
        2: "本文" + "い" * 600,
        3: "第二章 つづき\n" + "う" * 600,
        4: "本文" + "え" * 600,
    }
    chapters = detect_chapters([], texts)
    assert [c.title for c in chapters] == ["第一章 はじめに", "第二章 つづき"]


def test_detect_chapters_by_length():
    texts = {page: "あ" * 400 for page in range(1, 7)}
    chapters = detect_chapters([], texts, fallback_chars=1000)
    assert [c.title for c in chapters] == ["Part 1", "Part 2"]


def test_short_chapters_are_merged():
    toc = [[1, "A", 1], [1, "B", 2]]
    texts = {1: "a" * 300, 2: "b" * 300}
    chapters = detect_chapters(toc, texts)
    assert len(chapters) == 1
    assert chapters[0].title == "A"


def test_build_chapters_adds_sentences_and_tts_text():
    texts = {1: "第一章 はじめに\n" + "あ" * 1200 + "。二文目です。"}
    chapters = build_chapters([], texts, language="ja")
    assert len(chapters) == 1
    assert chapters[0].sentences
    assert chapters[0].sentences[0].tts_text
    assert chapters[0].sentences[0].language == "ja"
```

- [ ] **Step 2: テストを実行して失敗させる**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_text_split.py -v
```

Expected: `ModuleNotFoundError: No module named 'm0.text_split'`。

- [ ] **Step 3: 実装する**

`spikes/m0/src/m0/text_split.py`:

```python
from __future__ import annotations

import re
import unicodedata
from dataclasses import asdict, dataclass, replace

KANA_RE = re.compile(r"[\u3040-\u30ff]")
LATIN_RE = re.compile(r"[A-Za-z]")
CJK_RE = re.compile(r"[\u3400-\u9fff々〆ヵヶ]")

JA_TERMINALS = set("。！？!?")
JA_CLOSERS = set("」』）】")
JA_OPENERS = set("「『（(【")

ABBREVIATIONS = {
    "Mr.",
    "Mrs.",
    "Ms.",
    "Dr.",
    "Prof.",
    "St.",
    "Jr.",
    "Sr.",
    "vs.",
    "etc.",
    "e.g.",
    "i.e.",
}

URL_RE = re.compile(r"https?://\S+|www\.\S+")

HEADING_PATTERNS = (
    re.compile(r"^第[0-9０-９一二三四五六七八九十百千]+[章節部話].{0,40}$"),
    re.compile(r"^(序章|終章|プロローグ|エピローグ|あとがき|まえがき).{0,40}$"),
    re.compile(r"^(Chapter|CHAPTER|Part|PART)\s+[0-9０-９IVXLCDM]+.*$"),
)
SPECIAL_SHORT_HEADING = re.compile(
    r"^(序章|終章|プロローグ|エピローグ|あとがき|まえがき)"
)


@dataclass(frozen=True)
class Sentence:
    text: str
    tts_text: str
    language: str
    paragraph_index: int


@dataclass(frozen=True)
class Chapter:
    idx: int
    title: str
    start_page: int
    end_page: int
    text: str
    sentences: list[Sentence]


def detect_language(text: str) -> str:
    if KANA_RE.search(text):
        return "ja"
    if LATIN_RE.search(text) and not CJK_RE.search(text):
        return "en"
    if CJK_RE.search(text):
        return "ja"
    return "unknown"


def detect_book_language(texts: list[str]) -> str:
    joined = "\n".join(texts)
    has_ja = bool(KANA_RE.search(joined) or CJK_RE.search(joined))
    has_en = bool(LATIN_RE.search(joined))
    if has_ja and has_en:
        return "mixed"
    if has_ja:
        return "ja"
    if has_en:
        return "en"
    return "ja"


def split_sentences_ja(text: str) -> list[str]:
    sentences: list[str] = []
    buffer: list[str] = []
    depth = 0
    index = 0
    while index < len(text):
        ch = text[index]
        buffer.append(ch)
        if ch in JA_OPENERS:
            depth += 1
        elif ch in JA_CLOSERS:
            depth = max(0, depth - 1)
            if depth == 0 and index > 0 and text[index - 1] in JA_TERMINALS:
                sentences.append("".join(buffer).strip())
                buffer = []
        elif depth == 0 and ch in JA_TERMINALS:
            next_index = index + 1
            while next_index < len(text) and text[next_index] in JA_CLOSERS:
                buffer.append(text[next_index])
                next_index += 1
            sentences.append("".join(buffer).strip())
            buffer = []
            index = next_index - 1
        index += 1

    tail = "".join(buffer).strip()
    if tail:
        sentences.append(tail)
    return [sentence for sentence in sentences if sentence]


def split_sentences_en(text: str) -> list[str]:
    sentences: list[str] = []
    start = 0
    for match in re.finditer(r'[.!?]+["\'”’]?(?=\s|$)', text):
        punctuation = match.group()
        before = text[start : match.start()]
        words = before.split()
        prev_token = (words[-1] if words else "") + punctuation

        if punctuation.startswith(".") and prev_token in ABBREVIATIONS:
            continue
        if (
            punctuation == "."
            and match.start() > 0
            and match.end() < len(text)
            and text[match.start() - 1].isdigit()
            and text[match.end()].isdigit()
        ):
            continue

        next_index = match.end()
        while next_index < len(text) and text[next_index].isspace():
            next_index += 1

        if (
            next_index >= len(text)
            or text[next_index].isupper()
            or text[next_index].isdigit()
            or text[next_index] in "\"'“‘(["
        ):
            sentence = text[start : match.end()].strip()
            if sentence:
                sentences.append(sentence)
            start = next_index

    tail = text[start:].strip()
    if tail:
        sentences.append(tail)
    return sentences


def split_long_sentence(sentence: str, language: str) -> list[str]:
    limit = 300 if language == "ja" else 500
    if len(sentence) <= limit:
        return [sentence]

    parts = re.split(r"(?<=[、,])", sentence)
    chunks: list[str] = []
    current = ""
    for part in parts:
        if current and len(current) + len(part) > limit:
            chunks.append(current)
            current = part
        else:
            current += part
    if current:
        chunks.append(current)
    return [chunk.strip() for chunk in chunks if chunk.strip()]


def normalize_tts_text(
    text: str,
    user_dictionary: list[tuple[str, str]] | None = None,
    remove_urls: bool = True,
) -> str:
    result = unicodedata.normalize("NFKC", text)
    if remove_urls:
        result = URL_RE.sub("", result)
    for pattern, replacement in user_dictionary or []:
        result = re.sub(pattern, replacement, result)
    result = re.sub(r"[ \t\u3000]+", " ", result)
    result = re.sub(r"\n{2,}", "\n", result)
    return result.strip()


def _join_pages(page_texts: dict[int, str], start_page: int, end_page: int) -> str:
    return "\n\n".join(
        page_texts[page_no]
        for page_no in range(start_page, end_page + 1)
        if page_no in page_texts
    ).strip()


def _chapters_from_toc(toc, page_texts: dict[int, str]) -> list[Chapter]:
    entries_level1 = [
        (title.strip(), int(page_no))
        for level, title, page_no in toc
        if int(page_no) > 0 and int(level) == 1
    ]
    entries = entries_level1 or [
        (title.strip(), int(page_no))
        for level, title, page_no in toc
        if int(page_no) > 0
    ]
    if not entries:
        return []

    entries.sort(key=lambda entry: entry[1])
    last_page = max(page_texts, default=entries[-1][1])
    chapters: list[Chapter] = []
    for index, (title, start_page) in enumerate(entries):
        next_start = entries[index + 1][1] if index + 1 < len(entries) else None
        end_page = (
            max(start_page, next_start - 1) if next_start is not None else last_page
        )
        chapters.append(
            Chapter(
                idx=index,
                title=title,
                start_page=start_page,
                end_page=end_page,
                text=_join_pages(page_texts, start_page, end_page),
                sentences=[],
            )
        )
    return chapters


def _chapters_from_headings(page_texts: dict[int, str]) -> list[Chapter]:
    hits: list[tuple[int, str]] = []
    for page_no in sorted(page_texts):
        for line in page_texts[page_no].splitlines():
            title = line.strip()
            if title and any(pattern.match(title) for pattern in HEADING_PATTERNS):
                hits.append((page_no, title))
                break
    if not hits:
        return []

    last_page = max(page_texts)
    chapters: list[Chapter] = []
    for index, (start_page, title) in enumerate(hits):
        next_start = hits[index + 1][0] if index + 1 < len(hits) else None
        end_page = max(start_page, next_start - 1) if next_start is not None else last_page
        chapters.append(
            Chapter(
                idx=index,
                title=title,
                start_page=start_page,
                end_page=end_page,
                text=_join_pages(page_texts, start_page, end_page),
                sentences=[],
            )
        )
    return chapters


def _chapters_by_length(
    page_texts: dict[int, str],
    fallback_chars: int,
) -> list[Chapter]:
    chapters: list[Chapter] = []
    buffer: list[str] = []
    start_page: int | None = None
    char_count = 0
    idx = 0

    for page_no in sorted(page_texts):
        if start_page is None:
            start_page = page_no
        buffer.append(page_texts[page_no])
        char_count += len(page_texts[page_no])
        if char_count >= fallback_chars:
            chapters.append(
                Chapter(
                    idx=idx,
                    title=f"Part {idx + 1}",
                    start_page=start_page,
                    end_page=page_no,
                    text="\n\n".join(buffer).strip(),
                    sentences=[],
                )
            )
            idx += 1
            buffer = []
            start_page = None
            char_count = 0

    if buffer and start_page is not None:
        chapters.append(
            Chapter(
                idx=idx,
                title=f"Part {idx + 1}",
                start_page=start_page,
                end_page=max(page_texts),
                text="\n\n".join(buffer).strip(),
                sentences=[],
            )
        )
    return chapters


def _merge_short(chapters: list[Chapter], min_chars: int = 1000) -> list[Chapter]:
    merged: list[Chapter] = []
    for chapter in chapters:
        if (
            merged
            and len(chapter.text) < min_chars
            and not SPECIAL_SHORT_HEADING.match(chapter.title)
        ):
            previous = merged[-1]
            merged[-1] = replace(
                previous,
                end_page=chapter.end_page,
                text=(previous.text + "\n\n" + chapter.text).strip(),
            )
        else:
            merged.append(chapter)
    return [replace(chapter, idx=index) for index, chapter in enumerate(merged)]


def detect_chapters(
    toc,
    page_texts: dict[int, str],
    fallback_chars: int = 8000,
) -> list[Chapter]:
    chapters = _chapters_from_toc(toc, page_texts)
    if chapters:
        return _merge_short(chapters)
    chapters = _chapters_from_headings(page_texts)
    if chapters:
        return _merge_short(chapters)
    return _chapters_by_length(page_texts, fallback_chars)


def build_sentences(text: str, default_language: str) -> list[Sentence]:
    sentences: list[Sentence] = []
    paragraphs = [part.strip() for part in re.split(r"\n{2,}", text) if part.strip()]
    for paragraph_index, paragraph in enumerate(paragraphs):
        language = detect_language(paragraph)
        if language == "unknown":
            language = "ja" if default_language in ("ja", "mixed") else default_language
        raw = (
            split_sentences_ja(paragraph)
            if language == "ja"
            else split_sentences_en(paragraph)
        )
        for sentence in raw:
            for chunk in split_long_sentence(sentence, language):
                tts_text = normalize_tts_text(chunk)
                if not tts_text:
                    continue
                sentences.append(
                    Sentence(
                        text=chunk,
                        tts_text=tts_text,
                        language=language,
                        paragraph_index=paragraph_index,
                    )
                )
    return sentences


def build_chapters(
    toc,
    page_texts: dict[int, str],
    language: str = "ja",
    fallback_chars: int = 8000,
) -> list[Chapter]:
    chapters = detect_chapters(toc, page_texts, fallback_chars)
    return [
        replace(chapter, sentences=build_sentences(chapter.text, language))
        for chapter in chapters
    ]


def chapter_to_dict(chapter: Chapter) -> dict:
    return {
        "idx": chapter.idx,
        "title": chapter.title,
        "start_page": chapter.start_page,
        "end_page": chapter.end_page,
        "char_count": len(chapter.text),
        "text": chapter.text,
        "sentences": [asdict(sentence) for sentence in chapter.sentences],
    }
```

- [ ] **Step 4: テストを実行して通す**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_text_split.py -v
```

Expected: `13 passed`。

- [ ] **Step 5: コミット**

```bash
git add spikes/m0/src/m0/text_split.py spikes/m0/tests/test_text_split.py
git commit -m "feat(m0): split chapters and sentences with language-aware TTS text"
```

---

## Task 7: TTS 音声生成と ffmpeg 結合

**Files:**
- Create: `spikes/m0/src/m0/tts.py`
- Create: `spikes/m0/tests/test_tts.py`

**Interfaces:**
- Consumes: `Sentence`（Task 6）
- Produces:
  - `TtsEngine` Protocol: `name: str`, `async synthesize(text, voice, out_path) -> None`
  - `EdgeTtsEngine`（`name = "edge"`）
  - `FakeTtsEngine(duration_per_char_ms=20.0, min_duration_ms=200)`（`name = "fake"`、`calls` カウンタ）
  - `ChapterAudio(audio_path, timings_path, duration_ms, clips)`
  - `sentence_cache_key(engine, voice, text) -> str`
  - `probe_duration_ms(path) -> int`
  - `make_silence(path, duration_ms, sample_rate=24000) -> Path`
  - `retry_async(func, attempts=3, base_delay=1.0, sleeper=asyncio.sleep)`
  - `synthesize_chapter(chapter_idx, sentences, engine, cache_dir, voice_for, out_path, timings_path, concurrency=3, sentence_pause_ms=120, paragraph_pause_ms=400) -> ChapterAudio`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/test_tts.py`:

```python
import asyncio
import json

from m0.text_split import Sentence
from m0.tts import (
    FakeTtsEngine,
    retry_async,
    sentence_cache_key,
    synthesize_chapter,
)


def test_sentence_cache_key_changes_with_voice_and_text():
    base = sentence_cache_key("edge", "voice-a", "本文")
    assert base != sentence_cache_key("edge", "voice-b", "本文")
    assert base != sentence_cache_key("edge", "voice-a", "別の本文")
    assert base == sentence_cache_key("edge", "voice-a", "本文")


def test_retry_async_retries_with_backoff():
    sleeps = []
    attempts = {"count": 0}

    async def flaky():
        attempts["count"] += 1
        if attempts["count"] < 3:
            raise RuntimeError("boom")
        return "ok"

    async def fake_sleep(seconds):
        sleeps.append(seconds)

    assert asyncio.run(retry_async(flaky, sleeper=fake_sleep)) == "ok"
    assert sleeps == [1.0, 2.0]


def test_synthesize_chapter_writes_audio_and_timings(tmp_path):
    engine = FakeTtsEngine()
    sentences = [
        Sentence("一文目です。", "一文目です。", "ja", 0),
        Sentence("二文目です。", "二文目です。", "ja", 0),
        Sentence("新しい段落です。", "新しい段落です。", "ja", 1),
    ]
    result = asyncio.run(
        synthesize_chapter(
            chapter_idx=0,
            sentences=sentences,
            engine=engine,
            cache_dir=tmp_path / "cache",
            voice_for=lambda language: "ja-JP-TestNeural",
            out_path=tmp_path / "audio" / "chapter_0.mp3",
            timings_path=tmp_path / "timings" / "chapter_0.json",
            concurrency=2,
            sentence_pause_ms=120,
            paragraph_pause_ms=400,
        )
    )

    assert result.audio_path.exists()
    payload = json.loads(result.timings_path.read_text(encoding="utf-8"))
    assert len(payload["sentences"]) == 3
    first, second, third = payload["sentences"]
    assert first["start_ms"] == 0
    assert second["start_ms"] - first["end_ms"] >= 100
    assert third["start_ms"] - second["end_ms"] >= 300
    assert result.duration_ms >= third["end_ms"] - 100


def test_sentence_cache_is_reused(tmp_path):
    engine = FakeTtsEngine()
    sentences = [Sentence("同じ文です。", "同じ文です。", "ja", 0)]
    kwargs = {
        "chapter_idx": 0,
        "sentences": sentences,
        "engine": engine,
        "cache_dir": tmp_path / "cache",
        "voice_for": lambda language: "v",
        "out_path": tmp_path / "audio" / "chapter_0.mp3",
        "timings_path": tmp_path / "timings" / "chapter_0.json",
    }
    asyncio.run(synthesize_chapter(**kwargs))
    assert engine.calls == 1
    asyncio.run(synthesize_chapter(**kwargs))
    assert engine.calls == 1
```

- [ ] **Step 2: テストを実行して失敗させる**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_tts.py -v
```

Expected: `ModuleNotFoundError: No module named 'm0.tts'`。

- [ ] **Step 3: 実装する**

`spikes/m0/src/m0/tts.py`:

```python
from __future__ import annotations

import asyncio
import hashlib
import json
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Awaitable, Callable, Protocol, TypeVar

import edge_tts

from .text_split import Sentence

T = TypeVar("T")


@dataclass(frozen=True)
class ChapterAudio:
    audio_path: Path
    timings_path: Path
    duration_ms: int
    clips: list[dict]


class TtsEngine(Protocol):
    name: str

    async def synthesize(self, text: str, voice: str, out_path: Path) -> None: ...


class EdgeTtsEngine:
    name = "edge"

    async def synthesize(self, text: str, voice: str, out_path: Path) -> None:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        communicate = edge_tts.Communicate(text=text, voice=voice)
        await communicate.save(str(out_path))


class FakeTtsEngine:
    name = "fake"

    def __init__(
        self,
        duration_per_char_ms: float = 20.0,
        min_duration_ms: int = 200,
    ) -> None:
        self.duration_per_char_ms = duration_per_char_ms
        self.min_duration_ms = min_duration_ms
        self.calls = 0

    async def synthesize(self, text: str, voice: str, out_path: Path) -> None:
        self.calls += 1
        duration_ms = max(
            self.min_duration_ms,
            int(len(text) * self.duration_per_char_ms),
        )
        make_silence(out_path, duration_ms)


def sentence_cache_key(engine: str, voice: str, text: str) -> str:
    payload = f"{engine}\x00{voice}\x00{text}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def make_silence(path: Path, duration_ms: int, sample_rate: int = 24000) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"anullsrc=r={sample_rate}:cl=mono",
            "-t",
            f"{duration_ms / 1000:.3f}",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "64k",
            str(path),
        ],
        check=True,
        capture_output=True,
    )
    return path


def probe_duration_ms(path: Path) -> int:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    return int(round(float(result.stdout.strip()) * 1000))


async def retry_async(
    func: Callable[[], Awaitable[T]],
    attempts: int = 3,
    base_delay: float = 1.0,
    sleeper: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> T:
    last_error: Exception | None = None
    for attempt in range(attempts):
        try:
            return await func()
        except Exception as exc:
            last_error = exc
            if attempt < attempts - 1:
                await sleeper(base_delay * (2**attempt))
    assert last_error is not None
    raise last_error


def _silence_path(directory: Path, duration_ms: int) -> Path:
    path = directory / f"_silence_{duration_ms}.mp3"
    if not path.exists():
        make_silence(path, duration_ms)
    return path


def _concat_path(path: Path) -> str:
    return "'" + path.resolve().as_posix().replace("'", "'\\''") + "'"


def _assemble(sequence: list[tuple[Path, int]], out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    list_path = out_path.with_name(out_path.stem + "_concat.txt")
    lines: list[str] = []
    for path, pause in sequence:
        lines.append(f"file {_concat_path(path)}")
        if pause > 0:
            lines.append(f"file {_concat_path(_silence_path(out_path.parent, pause))}")
    list_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(list_path),
            "-ar",
            "24000",
            "-ac",
            "1",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "64k",
            str(out_path),
        ],
        check=True,
        capture_output=True,
    )


async def synthesize_chapter(
    chapter_idx: int,
    sentences: list[Sentence],
    engine: TtsEngine,
    cache_dir: Path,
    voice_for: Callable[[str], str],
    out_path: Path,
    timings_path: Path,
    concurrency: int = 3,
    sentence_pause_ms: int = 120,
    paragraph_pause_ms: int = 400,
) -> ChapterAudio:
    if not sentences:
        raise ValueError("no sentences")

    semaphore = asyncio.Semaphore(concurrency)

    async def clip_for(sentence: Sentence) -> Path:
        voice = voice_for(sentence.language)
        key = sentence_cache_key(engine.name, voice, sentence.tts_text)
        path = cache_dir / f"{key}.mp3"
        if not path.exists():
            async with semaphore:
                if not path.exists():
                    await retry_async(
                        lambda: engine.synthesize(sentence.tts_text, voice, path)
                    )
        return path

    clip_paths = await asyncio.gather(*(clip_for(sentence) for sentence in sentences))

    sequence: list[tuple[Path, int]] = []
    for index, path in enumerate(clip_paths):
        pause = 0
        if index < len(clip_paths) - 1:
            next_sentence = sentences[index + 1]
            pause = (
                paragraph_pause_ms
                if next_sentence.paragraph_index != sentences[index].paragraph_index
                else sentence_pause_ms
            )
        sequence.append((path, pause))

    timings: list[dict] = []
    cursor = 0
    for index, (path, pause) in enumerate(sequence):
        duration = probe_duration_ms(path)
        sentence = sentences[index]
        timings.append(
            {
                "index": index,
                "text": sentence.text,
                "tts_text": sentence.tts_text,
                "language": sentence.language,
                "paragraph_index": sentence.paragraph_index,
                "start_ms": cursor,
                "end_ms": cursor + duration,
            }
        )
        cursor += duration
        if pause > 0:
            cursor += probe_duration_ms(_silence_path(out_path.parent, pause))

    _assemble(sequence, out_path)
    total_duration = probe_duration_ms(out_path)

    timings_path.parent.mkdir(parents=True, exist_ok=True)
    timings_path.write_text(
        json.dumps(
            {
                "chapter_idx": chapter_idx,
                "sentences": timings,
                "duration_ms": total_duration,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return ChapterAudio(
        audio_path=out_path,
        timings_path=timings_path,
        duration_ms=total_duration,
        clips=timings,
    )
```

- [ ] **Step 4: テストを実行して通す**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_tts.py -v
```

Expected: `4 passed`。

- [ ] **Step 5: edge-tts のライブ疎通を確認する**

Run:

```powershell
.\.venv\Scripts\python.exe -c "import asyncio; from pathlib import Path; from m0.tts import EdgeTtsEngine, probe_duration_ms; out=Path('data/m0/edge-smoke.mp3'); asyncio.run(EdgeTtsEngine().synthesize('これは音声のテストです。', 'ja-JP-NanamiNeural', out)); print(probe_duration_ms(out))"
```

Expected: 数百〜数千 ms の数値が表示され、`data/m0/edge-smoke.mp3` が再生できる。失敗した場合はネットワークと edge-tts の利用規約を確認する。

- [ ] **Step 6: コミット**

```bash
git add spikes/m0/src/m0/tts.py spikes/m0/tests/test_tts.py
git commit -m "feat(m0): synthesize sentences with edge-tts and assemble chapter MP3"
```

---

## Task 8: 最小プレイヤー（Range 配信 + PWA シェル）

**Files:**
- Create: `spikes/m0/src/m0/player/__init__.py`
- Create: `spikes/m0/src/m0/player/app.py`
- Create: `spikes/m0/src/m0/player/static/index.html`
- Create: `spikes/m0/src/m0/player/static/manifest.webmanifest`
- Create: `spikes/m0/src/m0/player/static/sw.js`
- Create: `spikes/m0/src/m0/player/static/icon-192.png`（コマンドで生成）
- Create: `spikes/m0/src/m0/player/static/icon-512.png`（コマンドで生成）
- Test: `spikes/m0/tests/test_player.py`

**Interfaces:**
- Consumes: なし（`chapters` は呼び出し側が組み立てる）
- Produces:
  - `create_app(book_dir: Path, chapters: list[dict]) -> FastAPI`
  - `_parse_range(header: str, size: int) -> tuple[int, int] | None`
  - `chapters` の各要素: `idx`, `title`, `start_page`, `end_page`, `audio_url`, `sentences`, `duration_ms`, `book_title`
  - エンドポイント: `GET /`, `GET /api/chapters`, `GET /audio/{idx}.mp3`（Range 対応）, `GET /manifest.webmanifest`, `GET /health`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/test_player.py`:

```python
import subprocess

import pytest
from fastapi.testclient import TestClient

from m0.player.app import _parse_range, create_app


@pytest.fixture
def book_dir(tmp_path):
    directory = tmp_path / "book"
    audio = directory / "audio" / "chapter_0.mp3"
    audio.parent.mkdir(parents=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=24000:cl=mono",
            "-t",
            "1",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "64k",
            str(audio),
        ],
        check=True,
        capture_output=True,
    )
    return directory


def make_client(book_dir):
    chapters = [
        {
            "idx": 0,
            "title": "第一章",
            "audio_url": "/audio/0.mp3",
            "sentences": [],
            "duration_ms": 1000,
        }
    ]
    return TestClient(create_app(book_dir=book_dir, chapters=chapters))


def test_full_audio_response(book_dir):
    response = make_client(book_dir).get("/audio/0.mp3")
    assert response.status_code == 200
    assert response.headers["accept-ranges"] == "bytes"
    assert int(response.headers["content-length"]) > 0


def test_range_response(book_dir):
    response = make_client(book_dir).get(
        "/audio/0.mp3", headers={"Range": "bytes=0-99"}
    )
    assert response.status_code == 206
    assert len(response.content) == 100
    assert response.headers["content-range"].startswith("bytes 0-99/")


def test_suffix_range(book_dir):
    response = make_client(book_dir).get(
        "/audio/0.mp3", headers={"Range": "bytes=-50"}
    )
    assert response.status_code == 206
    assert len(response.content) == 50


def test_invalid_range(book_dir):
    response = make_client(book_dir).get(
        "/audio/0.mp3", headers={"Range": "bytes=999999-"}
    )
    assert response.status_code == 416


def test_missing_audio_returns_404(book_dir):
    assert make_client(book_dir).get("/audio/9.mp3").status_code == 404


def test_health_and_index(book_dir):
    client = make_client(book_dir)
    assert client.get("/health").json() == {"status": "ok"}
    response = client.get("/")
    assert response.status_code == 200
    assert "M0 Player" in response.text


def test_manifest(book_dir):
    response = make_client(book_dir).get("/manifest.webmanifest")
    assert response.status_code == 200
    assert response.json()["display"] == "standalone"


def test_parse_range_clamps_end():
    assert _parse_range("bytes=10-999999", 100) == (10, 99)
    assert _parse_range("bytes=10-5", 100) is None
    assert _parse_range("bytes=-50", 100) == (50, 99)
```

- [ ] **Step 2: テストを実行して失敗させる**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_player.py -v
```

Expected: `ModuleNotFoundError: No module named 'm0.player'`。

- [ ] **Step 3: FastAPI アプリを実装する**

`spikes/m0/src/m0/player/__init__.py`:

```python
"""Minimal M0 audio player."""
```

`spikes/m0/src/m0/player/app.py`:

```python
from __future__ import annotations

import re
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

RANGE_RE = re.compile(r"bytes=(\d*)-(\d*)")


# M0 is VPN-only and has no app authentication. M1 adds the session cookie.
def _parse_range(header: str, size: int) -> tuple[int, int] | None:
    match = RANGE_RE.fullmatch(header.strip())
    if not match:
        return None

    start_text, end_text = match.groups()
    if not start_text and not end_text:
        return None

    if not start_text:
        length = int(end_text)
        if length <= 0:
            return None
        start = max(0, size - length)
        end = size - 1
    else:
        start = int(start_text)
        end = int(end_text) if end_text else size - 1

    if start >= size or start > end:
        return None
    return start, min(end, size - 1)


def create_app(book_dir: Path, chapters: list[dict]) -> FastAPI:
    static_dir = Path(__file__).parent / "static"
    audio_dir = book_dir / "audio"

    app = FastAPI(title="M0 Player")

    @app.get("/api/chapters")
    def list_chapters():
        return chapters

    @app.get("/audio/{chapter_idx}.mp3")
    def get_audio(chapter_idx: int, range: str | None = Header(default=None)):
        path = audio_dir / f"chapter_{chapter_idx}.mp3"
        if not path.exists():
            raise HTTPException(status_code=404, detail="audio not found")

        size = path.stat().st_size
        headers = {
            "Accept-Ranges": "bytes",
            "Cache-Control": "private, max-age=31536000, immutable",
            "ETag": f'"{int(path.stat().st_mtime)}-{size}"',
        }

        if not range:
            return FileResponse(path, media_type="audio/mpeg", headers=headers)

        parsed = _parse_range(range, size)
        if parsed is None:
            return Response(
                status_code=416,
                headers={**headers, "Content-Range": f"bytes */{size}"},
            )

        start, end = parsed
        length = end - start + 1

        def iter_file():
            with path.open("rb") as handle:
                handle.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = handle.read(min(65536, remaining))
                    if not chunk:
                        break
                    remaining -= len(chunk)
                    yield chunk

        return StreamingResponse(
            iter_file(),
            status_code=206,
            media_type="audio/mpeg",
            headers={
                **headers,
                "Content-Range": f"bytes {start}-{end}/{size}",
                "Content-Length": str(length),
            },
        )

    @app.get("/manifest.webmanifest")
    def manifest():
        return FileResponse(
            static_dir / "manifest.webmanifest",
            media_type="application/manifest+json",
        )

    @app.get("/health")
    def health():
        return {"status": "ok"}

    app.mount("/", StaticFiles(directory=static_dir, html=True), name="static")
    return app
```

- [ ] **Step 4: PWA シェルを実装する**

`spikes/m0/src/m0/player/static/index.html`:

```html
<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#111827">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <title>M0 Player</title>
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="apple-touch-icon" href="/icon-192.png">
  <style>
    :root {
      color-scheme: dark;
      --bg: #111827;
      --surface: #1f2937;
      --text: #f9fafb;
      --muted: #9ca3af;
      --accent: #60a5fa;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic", sans-serif;
    }
    main { max-width: 42rem; margin: 0 auto; padding: 1.5rem 1rem 6rem; }
    h1 { font-size: 1.1rem; margin: 0 0 1rem; color: var(--muted); font-weight: 600; }
    #chapter-title { font-size: 1.4rem; margin: 0 0 1rem; }
    .panel { background: var(--surface); border-radius: 0.75rem; padding: 1rem; margin-bottom: 1rem; }
    .row { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
    button, select {
      font: inherit;
      min-height: 44px;
      border-radius: 0.5rem;
      border: 1px solid #374151;
      background: #374151;
      color: var(--text);
      padding: 0 0.9rem;
    }
    button:active { transform: scale(0.98); }
    button.primary { background: var(--accent); color: #0b1220; border-color: var(--accent); font-weight: 700; }
    #chapters { list-style: none; padding: 0; margin: 0; }
    #chapters li { padding: 0.75rem; border-radius: 0.5rem; cursor: pointer; }
    #chapters li[aria-current="true"] { background: #374151; }
    #sentences { line-height: 1.8; color: var(--muted); }
    #sentences span { padding: 0.1rem; border-radius: 0.2rem; margin-right: 0.35em; }
    #sentences span.current { background: var(--accent); color: #0b1220; }
    #status { color: var(--muted); font-size: 0.9rem; }
  </style>
</head>
<body>
<main>
  <h1>M0 Player</h1>
  <h2 id="chapter-title">読み込み中…</h2>
  <div class="panel row">
    <button id="prev" aria-label="前の章">前章</button>
    <button id="back" aria-label="15秒戻る">−15秒</button>
    <button id="play" class="primary" aria-label="再生">再生</button>
    <button id="forward" aria-label="15秒進む">＋15秒</button>
    <button id="next" aria-label="次の章">次章</button>
    <label>速度
      <select id="speed">
        <option value="0.75">0.75x</option>
        <option value="1" selected>1.0x</option>
        <option value="1.25">1.25x</option>
        <option value="1.5">1.5x</option>
        <option value="2">2.0x</option>
      </select>
    </label>
  </div>
  <div class="panel">
    <div id="sentences"></div>
  </div>
  <div class="panel">
    <ol id="chapters"></ol>
  </div>
  <p id="status"></p>
</main>
<audio id="player" preload="metadata" playsinline></audio>
<script>
const audio = document.getElementById("player");
const titleEl = document.getElementById("chapter-title");
const listEl = document.getElementById("chapters");
const sentencesEl = document.getElementById("sentences");
const statusEl = document.getElementById("status");
const speedEl = document.getElementById("speed");

let chapters = [];
let current = 0;
let lastSave = 0;

async function load() {
  statusEl.textContent = "章一覧を読み込み中…";
  const response = await fetch("/api/chapters");
  chapters = await response.json();
  if (chapters.length === 0) {
    titleEl.textContent = "音声がありません";
    statusEl.textContent = "先に python -m m0 tts を実行してください。";
    return;
  }
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem("m0.progress") || "null");
  } catch (_) {
    saved = null;
  }
  const start = saved && Number.isInteger(saved.idx) && saved.idx < chapters.length
    ? saved.idx
    : 0;
  loadChapter(start, saved && saved.idx === start ? saved.position : 0, false);
  statusEl.textContent = "";
}

function loadChapter(index, position = 0, autoplay = false) {
  current = index;
  const chapter = chapters[index];
  if (!chapter) return;
  titleEl.textContent = chapter.title || `Chapter ${index + 1}`;
  localStorage.setItem("m0.chapter", String(index));
  renderChapterList();
  renderSentences(chapter);
  setMediaSession(chapter);
  highlight.lastIndex = -2;
  audio.addEventListener("loadedmetadata", () => {
    const max = Number.isFinite(audio.duration) ? audio.duration : 0;
    audio.currentTime = Math.min(position / 1000, max);
    applyRate();
    updatePositionState();
    if (autoplay) audio.play();
  }, { once: true });
  audio.src = chapter.audio_url;
}

function renderChapterList() {
  listEl.innerHTML = "";
  chapters.forEach((chapter, index) => {
    const item = document.createElement("li");
    item.textContent = chapter.title || `Chapter ${index + 1}`;
    item.setAttribute("aria-current", String(index === current));
    item.addEventListener("click", () => loadChapter(index, 0, true));
    listEl.appendChild(item);
  });
}

function renderSentences(chapter) {
  sentencesEl.innerHTML = "";
  (chapter.sentences || []).forEach((sentence, index) => {
    const span = document.createElement("span");
    span.textContent = sentence.text;
    span.dataset.index = String(index);
    sentencesEl.appendChild(span);
  });
}

function currentSentenceIndex() {
  const chapter = chapters[current];
  if (!chapter || !chapter.sentences || chapter.sentences.length === 0) return -1;
  const position = audio.currentTime * 1000;
  let low = 0;
  let high = chapter.sentences.length - 1;
  let result = -1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (chapter.sentences[mid].start_ms <= position) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}

function highlight() {
  const index = currentSentenceIndex();
  if (index === highlight.lastIndex) return;
  highlight.lastIndex = index;
  for (const span of sentencesEl.children) {
    const isCurrent = Number(span.dataset.index) === index;
    span.classList.toggle("current", isCurrent);
    if (isCurrent) span.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}

function saveProgress() {
  if (!chapters[current]) return;
  try {
    localStorage.setItem("m0.progress", JSON.stringify({
      idx: current,
      position: Math.round(audio.currentTime * 1000),
      updated: Date.now(),
    }));
  } catch (_) {
    // localStorage may be unavailable in private mode.
  }
}

function updatePositionState() {
  if (!("mediaSession" in navigator) || !navigator.mediaSession.setPositionState) return;
  if (!Number.isFinite(audio.duration)) return;
  try {
    navigator.mediaSession.setPositionState({
      duration: audio.duration,
      playbackRate: audio.playbackRate,
      position: Math.min(audio.currentTime, audio.duration),
    });
  } catch (_) {
    // Safari may reject position state for very short clips.
  }
}

function setMediaSession(chapter) {
  if (!("mediaSession" in navigator)) return;
  if ("MediaMetadata" in window) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: chapter.title || "Chapter",
      artist: chapter.book_title || "M0",
      album: "M0 Player",
    });
  }
  navigator.mediaSession.setActionHandler("play", () => audio.play());
  navigator.mediaSession.setActionHandler("pause", () => audio.pause());
  navigator.mediaSession.setActionHandler("seekbackward", (details) => {
    audio.currentTime = Math.max(0, audio.currentTime - (details.seekOffset || 15));
  });
  navigator.mediaSession.setActionHandler("seekforward", (details) => {
    audio.currentTime = audio.currentTime + (details.seekOffset || 15);
  });
  navigator.mediaSession.setActionHandler("previoustrack", () => {
    if (current > 0) loadChapter(current - 1, 0, true);
  });
  navigator.mediaSession.setActionHandler("nexttrack", () => {
    if (current < chapters.length - 1) loadChapter(current + 1, 0, true);
  });
}

function applyRate() {
  audio.playbackRate = Number(speedEl.value);
}

document.getElementById("play").addEventListener("click", () => {
  if (audio.paused) audio.play(); else audio.pause();
});
document.getElementById("back").addEventListener("click", () => {
  audio.currentTime = Math.max(0, audio.currentTime - 15);
});
document.getElementById("forward").addEventListener("click", () => {
  audio.currentTime = Math.min(
    audio.duration || audio.currentTime + 15,
    audio.currentTime + 15
  );
});
document.getElementById("prev").addEventListener("click", () => {
  if (current > 0) loadChapter(current - 1, 0, true);
});
document.getElementById("next").addEventListener("click", () => {
  if (current < chapters.length - 1) loadChapter(current + 1, 0, true);
});
speedEl.addEventListener("change", applyRate);

audio.addEventListener("play", () => {
  document.getElementById("play").textContent = "一時停止";
});
audio.addEventListener("pause", () => {
  document.getElementById("play").textContent = "再生";
  saveProgress();
});
audio.addEventListener("timeupdate", () => {
  const now = Date.now();
  if (now - lastSave > 5000) {
    lastSave = now;
    saveProgress();
  }
  highlight();
  updatePositionState();
});
audio.addEventListener("ended", () => {
  if (current < chapters.length - 1) loadChapter(current + 1, 0, true);
  else saveProgress();
});
window.addEventListener("pagehide", saveProgress);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveProgress();
});
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
load().catch((error) => {
  statusEl.textContent = String(error);
});
</script>
</body>
</html>
```

`spikes/m0/src/m0/player/static/manifest.webmanifest`:

```json
{
  "name": "M0 Player",
  "short_name": "M0",
  "start_url": "/",
  "display": "standalone",
  "background_color": "#111827",
  "theme_color": "#111827",
  "icons": [
    {"src": "/icon-192.png", "sizes": "192x192", "type": "image/png"},
    {"src": "/icon-512.png", "sizes": "512x512", "type": "image/png"}
  ]
}
```

`spikes/m0/src/m0/player/static/sw.js`:

```javascript
const CACHE = "m0-shell-v1";
const SHELL = ["/", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    url.pathname.startsWith("/audio/") ||
    url.pathname.startsWith("/api/")
  ) {
    return;
  }
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});
```

- [ ] **Step 5: アイコンを生成する**

Run:

```powershell
ffmpeg -y -f lavfi -i color=c=0x111827:s=192x192 -frames:v 1 spikes/m0/src/m0/player/static/icon-192.png
ffmpeg -y -f lavfi -i color=c=0x111827:s=512x512 -frames:v 1 spikes/m0/src/m0/player/static/icon-512.png
```

Expected: 2 つの PNG が作成される。

- [ ] **Step 6: テストを実行して通す**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_player.py -v
```

Expected: `8 passed`。

- [ ] **Step 7: コミット**

```bash
git add spikes/m0/src/m0/player spikes/m0/tests/test_player.py
git commit -m "feat(m0): add range-capable FastAPI player and minimal PWA shell"
```

---

## Task 9: CLI パイプライン

**Files:**
- Create: `spikes/m0/src/m0/cli.py`
- Create: `spikes/m0/src/m0/__main__.py`
- Create: `spikes/m0/tests/test_cli.py`
- Modify: `spikes/m0/README.md`（ワークフロー節を追記）

**Interfaces:**
- Consumes: Task 1〜8 の全モジュール
- Produces:
  - サブコマンド: `doctor`, `list`, `fetch`, `analyze`, `ocr`, `text`, `tts`, `serve`
  - `parse_pages(value: str) -> list[int]`
  - `slugify(name: str) -> str`
  - `run_doctor(settings, which=shutil.which) -> list[Check]`
  - `load_page_contents(settings, slug) -> list[PageContent]`

- [ ] **Step 1: 失敗するテストを書く**

`spikes/m0/tests/test_cli.py`:

```python
import json

import pytest

from m0.cli import load_page_contents, parse_pages, run_doctor, slugify
from m0.config import Settings
from m0.ocr import OcrResult, save_ocr_result


def test_parse_pages():
    assert parse_pages("1-3,5") == [1, 2, 3, 5]
    with pytest.raises(ValueError):
        parse_pages("3-1")
    with pytest.raises(ValueError):
        parse_pages("0")


def test_slugify():
    assert slugify("吾輩は猫である.pdf") == "book"
    assert slugify("wagahai-neko.pdf") == "wagahai-neko"
    assert slugify("") == "book"


def test_run_doctor_reports_missing_tools(tmp_path):
    settings = Settings(
        _env_file=None,
        google_application_credentials=tmp_path / "sa.json",
        docai_project="p",
        docai_location="us",
        docai_processor_id="x",
    )
    checks = run_doctor(
        settings,
        which=lambda tool: {"ffmpeg": "C:/ffmpeg/bin/ffmpeg.exe"}.get(tool),
    )
    by_name = {check.name: check for check in checks}
    assert by_name["ffmpeg"].ok is True
    assert by_name["rclone"].ok is False
    assert by_name["GOOGLE_APPLICATION_CREDENTIALS"].ok is False
    assert by_name["Document AI 設定"].ok is True


def test_load_page_contents_orders_spread_parts(tmp_path):
    settings = Settings(_env_file=None, data_dir=tmp_path)
    book_dir = tmp_path / "book"
    (book_dir / "ocr").mkdir(parents=True)
    pages = {
        "pages": [
            {"page_no": 1, "text": "", "needs_ocr": True, "is_spread": True},
            {"page_no": 2, "text": "テキスト層", "needs_ocr": False, "is_spread": False},
        ]
    }
    (book_dir / "pages.json").write_text(
        json.dumps(pages, ensure_ascii=False), encoding="utf-8"
    )
    for part, text in enumerate(["右", "左"]):
        result = OcrResult(
            text=text,
            blocks=[],
            detected_languages=["ja"],
            engine="fake",
            image_width=700,
            image_height=1000,
        )
        save_ocr_result(result, book_dir / "ocr" / f"p0001_{part}.json.gz")

    contents = load_page_contents(settings, "book")
    assert [(c.page_no, c.part, c.text) for c in contents] == [
        (1, 0, "右"),
        (1, 1, "左"),
        (2, 0, "テキスト層"),
    ]
```

- [ ] **Step 2: テストを実行して失敗させる**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests/test_cli.py -v
```

Expected: `ModuleNotFoundError: No module named 'm0.cli'`。

- [ ] **Step 3: CLI を実装する**

`spikes/m0/src/m0/cli.py`:

```python
from __future__ import annotations

import argparse
import asyncio
import json
import re
import shutil
import sys
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Sequence

from .config import Settings
from .drive import DriveError, RcloneDriveSource, normalize_search, verify_download
from .ocr import (
    DocumentAiEngine,
    OcrError,
    load_ocr_result,
    save_ocr_result,
)
from .pdf_analyze import (
    EncryptedPdfError,
    PdfError,
    analyze_pdf,
    render_page_jpeg,
    render_spread_halves,
)
from .player.app import create_app
from .text_clean import PageContent, clean_contents
from .text_split import (
    Sentence,
    build_chapters,
    chapter_to_dict,
    detect_book_language,
)
from .tts import EdgeTtsEngine, synthesize_chapter


@dataclass(frozen=True)
class Check:
    name: str
    ok: bool
    detail: str


def run_doctor(settings: Settings, which=shutil.which) -> list[Check]:
    checks: list[Check] = []
    for tool in ("rclone", "ffmpeg", "ffprobe"):
        path = which(tool)
        checks.append(Check(tool, path is not None, path or "PATH に見つかりません"))

    credentials = settings.google_application_credentials
    checks.append(
        Check(
            "GOOGLE_APPLICATION_CREDENTIALS",
            bool(credentials and Path(credentials).exists()),
            str(credentials) if credentials else "未設定",
        )
    )
    checks.append(
        Check(
            "Document AI 設定",
            bool(
                settings.docai_project
                and settings.docai_location
                and settings.docai_processor_id
            ),
            (
                f"project={settings.docai_project or '-'} "
                f"location={settings.docai_location or '-'} "
                f"processor={settings.docai_processor_id or '-'}"
            ),
        )
    )
    return checks


def parse_pages(value: str) -> list[int]:
    pages: set[int] = set()
    for part in value.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            start_text, end_text = part.split("-", 1)
            start, end = int(start_text), int(end_text)
            if start <= 0 or end < start:
                raise ValueError(f"invalid page range: {part}")
            pages.update(range(start, end + 1))
        else:
            page = int(part)
            if page <= 0:
                raise ValueError(f"invalid page: {part}")
            pages.add(page)
    if not pages:
        raise ValueError("no pages selected")
    return sorted(pages)


def slugify(name: str) -> str:
    stem = Path(name).stem
    slug = re.sub(r"[^A-Za-z0-9_-]+", "-", stem).strip("-").lower()
    return slug or "book"


def load_page_contents(settings: Settings, slug: str) -> list[PageContent]:
    book_dir = settings.book_dir(slug)
    payload = json.loads((book_dir / "pages.json").read_text(encoding="utf-8"))
    contents: list[PageContent] = []

    for page in payload["pages"]:
        page_no = int(page["page_no"])
        ocr_parts = sorted((book_dir / "ocr").glob(f"p{page_no:04d}_*.json.gz"))
        if ocr_parts:
            for path in ocr_parts:
                part = int(path.name.split("_")[1].split(".")[0])
                result = load_ocr_result(path)
                contents.append(
                    PageContent(
                        page_no=page_no,
                        part=part,
                        text=result.text,
                        blocks=result.blocks,
                        width=float(result.image_width),
                        height=float(result.image_height),
                        from_ocr=True,
                    )
                )
        else:
            contents.append(
                PageContent(
                    page_no=page_no,
                    part=0,
                    text=page["text"],
                    blocks=[],
                    width=0.0,
                    height=0.0,
                    from_ocr=False,
                )
            )
    return contents


def cmd_doctor(settings: Settings) -> int:
    checks = run_doctor(settings)
    for check in checks:
        mark = "OK" if check.ok else "NG"
        print(f"[{mark}] {check.name}: {check.detail}")
    return 0 if all(check.ok for check in checks) else 1


def cmd_list(settings: Settings, query: str, limit: int) -> None:
    source = RcloneDriveSource(settings.gdrive_remote)
    files = source.list_pdfs(settings.gdrive_root)
    if query:
        needle = normalize_search(query)
        files = [file for file in files if needle in normalize_search(file.path)]
    for file in files[:limit]:
        print(f"{file.path}\t{file.size}\t{file.mtime}")
    print(f"{len(files)} file(s)")


def cmd_fetch(settings: Settings, drive_path: str, slug: str | None) -> None:
    source = RcloneDriveSource(settings.gdrive_remote)
    files = source.list_pdfs(settings.gdrive_root)
    match = next((file for file in files if file.path == drive_path), None)
    if match is None:
        raise SystemExit(f"not found in Drive list: {drive_path}")
    slug = slug or slugify(match.name)
    book_dir = settings.book_dir(slug)
    dest = book_dir / "source.pdf"
    source.download(match, dest)
    verify_download(dest, match)
    (book_dir / "drive.json").write_text(
        json.dumps(asdict(match), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"downloaded {match.path} -> {dest} ({match.size} bytes) slug={slug}")


def cmd_analyze(settings: Settings, slug: str) -> None:
    book_dir = settings.book_dir(slug)
    info = analyze_pdf(
        book_dir / "source.pdf",
        min_chars=settings.text_layer_min_chars,
        replacement_ratio=settings.text_layer_replacement_ratio,
        spread_threshold=settings.spread_ratio_threshold,
    )
    payload = {
        "title": info.title,
        "page_count": info.page_count,
        "toc": [list(entry) for entry in info.toc],
        "pages": [asdict(page) for page in info.pages],
    }
    (book_dir / "pages.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    ocr_pages = sum(1 for page in info.pages if page.needs_ocr)
    print(
        f"pages={info.page_count} needs_ocr={ocr_pages} "
        f"toc_entries={len(info.toc)} slug={slug}"
    )


def cmd_ocr(
    settings: Settings,
    slug: str,
    pages_text: str | None,
    lang: str,
    force: bool,
    split_spreads: bool,
) -> None:
    book_dir = settings.book_dir(slug)
    payload = json.loads((book_dir / "pages.json").read_text(encoding="utf-8"))
    pages = {int(page["page_no"]): page for page in payload["pages"]}
    if pages_text:
        selected = parse_pages(pages_text)
    else:
        selected = [
            page_no
            for page_no, page in sorted(pages.items())
            if page["needs_ocr"]
        ]

    engine = DocumentAiEngine.from_settings(settings)
    for page_no in selected:
        if page_no not in pages:
            print(f"skip p{page_no}: out of range")
            continue
        page = pages[page_no]
        if page["is_spread"] and split_spreads:
            order = "right_to_left" if lang == "ja" else "left_to_right"
            rendered = render_spread_halves(
                book_dir / "source.pdf",
                page_no,
                book_dir / "tmp",
                dpi=settings.ocr_dpi,
                quality=settings.ocr_jpeg_quality,
                order=order,
            )
        else:
            rendered = [
                render_page_jpeg(
                    book_dir / "source.pdf",
                    page_no,
                    book_dir / "tmp" / f"p{page_no:04d}.jpg",
                    dpi=settings.ocr_dpi,
                    quality=settings.ocr_jpeg_quality,
                )
            ]

        for part, image in enumerate(rendered):
            out_path = book_dir / "ocr" / f"p{page_no:04d}_{part}.json.gz"
            if out_path.exists() and not force:
                print(f"skip p{page_no} part={part} (cached)")
                continue
            result = engine.recognize(image.path, f"p{page_no}:{part}", lang)
            result = replace(
                result,
                image_width=image.width,
                image_height=image.height,
            )
            save_ocr_result(result, out_path)
            print(
                f"ocr p{page_no} part={part} chars={len(result.text)} "
                f"engine={result.engine}"
            )


def cmd_text(
    settings: Settings,
    slug: str,
    lang: str,
    fallback_chars: int,
    keep_ruby: bool,
    keep_headers: bool,
    keep_furigana: bool,
) -> None:
    book_dir = settings.book_dir(slug)
    payload = json.loads((book_dir / "pages.json").read_text(encoding="utf-8"))
    contents = load_page_contents(settings, slug)
    page_texts = clean_contents(
        contents,
        remove_ruby=not keep_ruby,
        remove_headers=not keep_headers,
        remove_furigana=not keep_furigana,
    )
    language = (
        detect_book_language(list(page_texts.values())) if lang == "auto" else lang
    )
    chapters = build_chapters(
        [
            (int(level), title, int(page_no))
            for level, title, page_no in payload.get("toc", [])
        ],
        page_texts,
        language=language,
        fallback_chars=fallback_chars,
    )
    output = {
        "slug": slug,
        "title": payload.get("title") or slug,
        "language": language,
        "chapters": [chapter_to_dict(chapter) for chapter in chapters],
    }
    (book_dir / "text.json").write_text(
        json.dumps(output, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"language={language} chapters={len(chapters)}")
    for chapter in chapters:
        print(
            f"[{chapter.idx}] {chapter.title} "
            f"pages={chapter.start_page}-{chapter.end_page} "
            f"chars={len(chapter.text)} sentences={len(chapter.sentences)}"
        )


def cmd_tts(
    settings: Settings,
    slug: str,
    chapter_idx: int,
    limit: int | None,
) -> None:
    book_dir = settings.book_dir(slug)
    payload = json.loads((book_dir / "text.json").read_text(encoding="utf-8"))
    chapter = next(
        (item for item in payload["chapters"] if int(item["idx"]) == chapter_idx),
        None,
    )
    if chapter is None:
        raise SystemExit(f"chapter not found: {chapter_idx}")
    sentences = [Sentence(**item) for item in chapter["sentences"]]
    if limit:
        sentences = sentences[:limit]
    if not sentences:
        raise SystemExit(
            f"no sentences in chapter {chapter_idx}; run `python -m m0 text` after OCR"
        )

    def voice_for(language: str) -> str:
        return settings.tts_voice_ja if language == "ja" else settings.tts_voice_en

    result = asyncio.run(
        synthesize_chapter(
            chapter_idx=chapter_idx,
            sentences=sentences,
            engine=EdgeTtsEngine(),
            cache_dir=book_dir / "tts_cache",
            voice_for=voice_for,
            out_path=book_dir / "audio" / f"chapter_{chapter_idx}.mp3",
            timings_path=book_dir / "timings" / f"chapter_{chapter_idx}.json",
            concurrency=settings.tts_concurrency,
            sentence_pause_ms=settings.tts_sentence_pause_ms,
            paragraph_pause_ms=settings.tts_paragraph_pause_ms,
        )
    )
    print(
        f"audio={result.audio_path} duration_ms={result.duration_ms} "
        f"sentences={len(result.clips)}"
    )


def cmd_serve(settings: Settings, slug: str, port: int) -> None:
    book_dir = settings.book_dir(slug)
    payload = json.loads((book_dir / "text.json").read_text(encoding="utf-8"))
    chapters: list[dict] = []

    for chapter in payload["chapters"]:
        idx = int(chapter["idx"])
        audio_path = book_dir / "audio" / f"chapter_{idx}.mp3"
        if not audio_path.exists():
            continue
        timings_path = book_dir / "timings" / f"chapter_{idx}.json"
        timings = (
            json.loads(timings_path.read_text(encoding="utf-8"))
            if timings_path.exists()
            else {"sentences": [], "duration_ms": 0}
        )
        chapters.append(
            {
                "idx": idx,
                "title": chapter["title"],
                "start_page": chapter["start_page"],
                "end_page": chapter["end_page"],
                "audio_url": f"/audio/{idx}.mp3",
                "sentences": timings.get("sentences", []),
                "duration_ms": timings.get("duration_ms", 0),
                "book_title": payload.get("title", slug),
            }
        )

    if not chapters:
        raise SystemExit("no chapter audio; run `python -m m0 tts` first")

    import uvicorn

    uvicorn.run(
        create_app(book_dir=book_dir, chapters=chapters),
        host="127.0.0.1",
        port=port,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="m0", description="M0 spike CLI")
    subparsers = parser.add_subparsers(dest="command", required=True)

    subparsers.add_parser("doctor", help="環境と設定を確認する")

    list_parser = subparsers.add_parser("list", help="Drive の PDF を一覧する")
    list_parser.add_argument("--query", default="")
    list_parser.add_argument("--limit", type=int, default=50)

    fetch_parser = subparsers.add_parser("fetch", help="Drive から PDF を取得する")
    fetch_parser.add_argument("--path", required=True)
    fetch_parser.add_argument("--slug", default=None)

    analyze_parser = subparsers.add_parser("analyze", help="PDF を解析する")
    analyze_parser.add_argument("--slug", required=True)

    ocr_parser = subparsers.add_parser("ocr", help="ページを OCR する")
    ocr_parser.add_argument("--slug", required=True)
    ocr_parser.add_argument("--pages", default=None, help="例: 1-20,25")
    ocr_parser.add_argument("--lang", default="ja", choices=["ja", "en"])
    ocr_parser.add_argument("--force", action="store_true")
    ocr_parser.add_argument("--no-split-spreads", action="store_true")

    text_parser = subparsers.add_parser("text", help="章と文に分割する")
    text_parser.add_argument("--slug", required=True)
    text_parser.add_argument("--lang", default="auto", choices=["auto", "ja", "en"])
    text_parser.add_argument("--fallback-chars", type=int, default=8000)
    text_parser.add_argument("--keep-ruby", action="store_true")
    text_parser.add_argument("--keep-headers", action="store_true")
    text_parser.add_argument("--keep-furigana", action="store_true")

    tts_parser = subparsers.add_parser("tts", help="章の音声を生成する")
    tts_parser.add_argument("--slug", required=True)
    tts_parser.add_argument("--chapter", type=int, default=0)
    tts_parser.add_argument("--limit", type=int, default=None)

    serve_parser = subparsers.add_parser("serve", help="プレイヤーを起動する")
    serve_parser.add_argument("--slug", required=True)
    serve_parser.add_argument("--port", type=int, default=8000)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    settings = Settings()
    try:
        if args.command == "doctor":
            return cmd_doctor(settings)
        if args.command == "list":
            cmd_list(settings, args.query, args.limit)
        elif args.command == "fetch":
            cmd_fetch(settings, args.path, args.slug)
        elif args.command == "analyze":
            cmd_analyze(settings, args.slug)
        elif args.command == "ocr":
            cmd_ocr(
                settings,
                args.slug,
                args.pages,
                args.lang,
                args.force,
                not args.no_split_spreads,
            )
        elif args.command == "text":
            cmd_text(
                settings,
                args.slug,
                args.lang,
                args.fallback_chars,
                args.keep_ruby,
                args.keep_headers,
                args.keep_furigana,
            )
        elif args.command == "tts":
            cmd_tts(settings, args.slug, args.chapter, args.limit)
        elif args.command == "serve":
            cmd_serve(settings, args.slug, args.port)
        else:
            raise SystemExit(f"unknown command: {args.command}")
    except (DriveError, PdfError, EncryptedPdfError, OcrError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0
```

`spikes/m0/src/m0/__main__.py`:

```python
import sys

from .cli import main

if __name__ == "__main__":
    sys.exit(main())
```

- [ ] **Step 4: テストを実行して通す**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests -v
```

Expected: これまでの全テストと CLI テストが通る（合計 59）。

- [ ] **Step 5: CLI のヘルプを確認する**

Run:

```powershell
.\.venv\Scripts\python.exe -m m0 --help
```

Expected: `doctor`, `list`, `fetch`, `analyze`, `ocr`, `text`, `tts`, `serve` が表示される。

- [ ] **Step 6: doctor を実行する**

Run:

```powershell
.\.venv\Scripts\python.exe -m m0 doctor
```

Expected: `rclone` / `ffmpeg` / `ffprobe` が OK、`GOOGLE_APPLICATION_CREDENTIALS` と `Document AI 設定` も OK。NG があれば Task 2 / Task 4 の設定に戻る。

- [ ] **Step 7: README にワークフローを追記する**

`spikes/m0/README.md` の末尾に追記:

````markdown
## M0 ワークフロー

```powershell
.\.venv\Scripts\python.exe -m m0 doctor
.\.venv\Scripts\python.exe -m m0 list --query "本のタイトル"
.\.venv\Scripts\python.exe -m m0 fetch --path "Books/本のファイル.pdf" --slug m0-book
.\.venv\Scripts\python.exe -m m0 analyze --slug m0-book
.\.venv\Scripts\python.exe -m m0 ocr --slug m0-book --pages 1-20 --lang ja --force
.\.venv\Scripts\python.exe -m m0 text --slug m0-book --lang ja
.\.venv\Scripts\python.exe -m m0 tts --slug m0-book --chapter 0
.\.venv\Scripts\python.exe -m m0 serve --slug m0-book --port 8000
```

- 中間成果物は `data/m0/m0-book/` に保存される。OCR と TTS は再実行時にキャッシュを使う。
- OCR をやり直すときは `--force` を付ける。付けない場合は既存の `ocr/*.json.gz` を再利用する。
````

- [ ] **Step 8: コミット**

```bash
git add spikes/m0/src/m0/cli.py spikes/m0/src/m0/__main__.py spikes/m0/tests/test_cli.py spikes/m0/README.md
git commit -m "feat(m0): add CLI pipeline for list, fetch, analyze, ocr, text, tts, serve"
```

---

## Task 10: HTTPS 配信（Caddy 内部 TLS + WireGuard + iPhone）

**Files:**
- Create: `Caddyfile`
- Modify: `spikes/m0/README.md`（HTTPS / iPhone 節を追記）

**Interfaces:**
- Consumes: `python -m m0 serve`（`127.0.0.1:8000`）
- Produces: `https://<WireGuard-IP>/` でプレイヤーにアクセスできる状態

- [ ] **Step 1: Caddy をインストールする**

Run:

```powershell
winget install --id CaddyServer.Caddy -e
```

PowerShell を開き直して確認する。

Run:

```powershell
caddy version
```

Expected: `v2.x.x` が表示される。

- [ ] **Step 2: WireGuard の IP を確認する**

Run:

```powershell
Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.InterfaceAlias -like "*WireGuard*" -or $_.InterfaceAlias -like "*wg*" } |
  Select-Object InterfaceAlias, IPAddress
```

Expected: WireGuard インターフェースの IPv4（例: `10.8.0.2`）。WireGuard が停止している場合はトンネルを開始してから再実行する。

- [ ] **Step 3: Caddyfile を作成する**

`Caddyfile`（リポジトリ直下）:

```text
{$M0_HOST} {
    tls internal
    encode zstd gzip
    reverse_proxy 127.0.0.1:8000
}
```

`M0_HOST` にはスキーム付きのサイトアドレスを入れる（例: `https://10.8.0.2`）。DNS を使う場合は `https://books.home.arpa` でもよい。

- [ ] **Step 4: Windows Firewall で VPN サブネットからの 443 だけ許可する**

管理者 PowerShell で実行する。`$WG_SUBNET` は実際の WireGuard サブネットに合わせる。

Run:

```powershell
$WG_SUBNET = "10.8.0.0/24"
New-NetFirewallRule -DisplayName "M0 Caddy HTTPS (WireGuard only)" `
  -Direction Inbound -Protocol TCP -LocalPort 443 `
  -RemoteAddress $WG_SUBNET -Action Allow -Profile Any
```

Expected: 規則が作成される。既存の規則がある場合は `Get-NetFirewallRule -DisplayName "M0 Caddy HTTPS (WireGuard only)"` で確認する。

- [ ] **Step 5: プレイヤーと Caddy を起動する**

PowerShell 1（プレイヤー）:

```powershell
.\.venv\Scripts\python.exe -m m0 serve --slug m0-book --port 8000
```

Expected: `Uvicorn running on http://127.0.0.1:8000`。

PowerShell 2（Caddy。管理者で起動する。ポート 443 のバインドに失敗する場合も管理者で再実行する）:

```powershell
$env:M0_HOST = "https://10.8.0.2"
caddy run --config Caddyfile --adapter caddyfile
```

Expected: Caddy のログに内部 CA での証明書発行と `reverse_proxy` の待受が表示される。

- [ ] **Step 6: PC から HTTPS を確認する**

Run:

```powershell
curl.exe --cacert "$env:APPDATA\Caddy\pki\authorities\local\root.crt" https://10.8.0.2/health
```

Expected: `{"status":"ok"}`。`root.crt` が見つからない場合は探す。

Run:

```powershell
Get-ChildItem "$env:APPDATA\Caddy", "$env:LOCALAPPDATA\Caddy" -Recurse -Filter root.crt -ErrorAction SilentlyContinue |
  Select-Object FullName
```

- [ ] **Step 7: iPhone に Caddy のルート CA をインストールする**

1. `root.crt` を AirDrop またはメールで iPhone に送る（VPN 内の一時 HTTP サーバーを使う場合は、PC で `python -m http.server 8080 --directory "$env:APPDATA\Caddy\pki\authorities\local" --bind 0.0.0.0` を起動し、iPhone の Safari で `http://10.8.0.2:8080/root.crt` を開く。この場合は 8080 を一時的に許可する）。
2. iPhone: 設定 → 一般 → VPN とデバイス管理 → ダウンロード済みプロファイル → インストール。
3. iPhone: 設定 → 一般 → 情報 → 証明書信頼設定 → 「Caddy Local Authority」をオンにする。
4. iPhone の Safari で `https://10.8.0.2/` を開く。証明書警告が出ないことを確認する。
5. 共有 → ホーム画面に追加 → 「M0 Player」を起動する。

Expected: プレイヤーが表示され、`/api/chapters` の章一覧が読み込まれる。

- [ ] **Step 8: README に HTTPS 手順を追記する**

`spikes/m0/README.md` の末尾に追記:

```markdown
## HTTPS / iPhone

- FastAPI は `127.0.0.1:8000` のみ。外部公開しない。
- Caddy は WireGuard インターフェースの IP で `tls internal` を使う。
- iPhone に `%APPDATA%\Caddy\pki\authorities\local\root.crt` をインストールし、証明書信頼設定で有効にする。
- アクセス例: `https://10.8.0.2/`
- ファイアウォールは WireGuard サブネットからの TCP 443 のみ許可する。
```

- [ ] **Step 9: コミット**

```bash
git add Caddyfile spikes/m0/README.md
git commit -m "feat(m0): serve the player over Caddy internal TLS on WireGuard"
```

---

## Task 11: 実本での M0 実行と判定

**Files:**
- Create: `docs/superpowers/specs/2026-12-10-m0-results.md`
- Modify: `docs/superpowers/specs/2026-12-10-drive-book-tts-design.md`（末尾に M0 結果への追記）
- Modify: `spikes/m0/README.md`（実測結果へのリンク）

**Interfaces:**
- Consumes: Task 2〜10 のすべて
- Produces: M0 の Go/No-Go 判定と、M1 に渡す確定事項

- [ ] **Step 1: ユーザーに実本の Drive パスを確認する**

設計書 §3 のとおり、M0 の検証本はユーザーが実行時に指定する。ユーザーから「本のタイトルまたは Drive パス」を受け取る。

Run（タイトルで探す場合）:

```powershell
.\.venv\Scripts\python.exe -m m0 list --query "ユーザーが指定したタイトル"
```

Expected: 候補 PDF のパス一覧。取り込む 1 冊を決め、その `path` を控える。

- [ ] **Step 2: 実本を取得して解析する**

Run（`<PATH>` は Step 1 で決めたパス）:

```powershell
.\.venv\Scripts\python.exe -m m0 fetch --path "<PATH>" --slug m0-book
.\.venv\Scripts\python.exe -m m0 analyze --slug m0-book
```

Expected: `downloaded ... slug=m0-book`、`pages=<N> needs_ocr=<M> toc_entries=<K>`。`pages.json` が作成される。

- [ ] **Step 3: 先頭 10〜20 ページを強制 OCR する**

Run（処理時間を記録する）:

```powershell
$sw = [System.Diagnostics.Stopwatch]::StartNew()
.\.venv\Scripts\python.exe -m m0 ocr --slug m0-book --pages 1-20 --lang ja --force
$sw.Stop(); $sw.Elapsed
```

Expected: `ocr p1 part=0 chars=... engine=documentai` がページごとに表示される。失敗ページがあっても処理は続行する。所要時間を記録する。

- [ ] **Step 4: テキスト整形と章・文分割を行う**

Run:

```powershell
.\.venv\Scripts\python.exe -m m0 text --slug m0-book --lang ja
```

Expected: `language=ja chapters=<C>` と各章の `pages`, `chars`, `sentences` が表示される。`data/m0/m0-book/text.json` を開き、先頭章の本文を目視確認する。

章 0 が 20 ページより後まで続く場合は、その章の残りページも OCR して `text` を作り直す（章 0 の音声が途中で欠けないようにする）。

```powershell
$END_PAGE = .\.venv\Scripts\python.exe -c "import json; print(json.load(open('data/m0/m0-book/text.json', encoding='utf-8'))['chapters'][0]['end_page'])"
if ([int]$END_PAGE -gt 20) {
    .\.venv\Scripts\python.exe -m m0 ocr --slug m0-book --pages "21-$END_PAGE" --lang ja
    .\.venv\Scripts\python.exe -m m0 text --slug m0-book --lang ja
}
```

Expected: 章 0 の `end_page` までの OCR ファイルが揃い、`text.json` の章 0 の文が欠けていない。

- [ ] **Step 5: 章 0 の音声を生成する**

Run（処理時間を記録する）:

```powershell
$sw = [System.Diagnostics.Stopwatch]::StartNew()
.\.venv\Scripts\python.exe -m m0 tts --slug m0-book --chapter 0
$sw.Stop(); $sw.Elapsed
```

Expected: `audio=... duration_ms=... sentences=...`。`data/m0/m0-book/audio/chapter_0.mp3` が生成され、PC で再生できる。所要時間を記録する。

章 0 が 5 分未満の場合は、章 1 のページも OCR 範囲内にあることを確認して章 1 も音声化し、プレイヤーで章 0 → 章 1 の連続再生が 5 分以上になるようにする。

```powershell
.\.venv\Scripts\python.exe -m m0 tts --slug m0-book --chapter 1
```

- [ ] **Step 6: プレイヤーを起動する**

Run（Task 10 の Caddy と併用する）:

```powershell
.\.venv\Scripts\python.exe -m m0 serve --slug m0-book --port 8000
```

Expected: `Uvicorn running on http://127.0.0.1:8000`。iPhone から `https://10.8.0.2/` を開く。

- [ ] **Step 7: iPhone の手動チェックを実施する**

以下を順に確認し、結果を記録する。

- [ ] VPN 接続 → Safari で HTTPS を開く（証明書警告なし）
- [ ] ホーム画面に追加 → スタンドアロンで起動
- [ ] 章 0 を再生 → 5 分以上、画面ロック中も連続再生
- [ ] ロック画面の Media Session に章タイトルが出る
- [ ] ロック画面から一時停止 → 再開できる
- [ ] アプリを閉じて再度開く → 章と再生位置が復元される
- [ ] 速度変更（0.75x / 1.5x / 2.0x）が効く
- [ ] ±15 秒、章送りが効く
- [ ] 本文の文ハイライトが再生位置に追従する（timings がある場合）
- [ ] `m0 tts --slug m0-book --chapter 0` を再実行すると、文キャッシュが使われて短時間で完了する

- [ ] **Step 8: OCR / TTS の品質を目視評価する**

`data/m0/m0-book/ocr/` のテキストと `text.json` を読み、次を記録する。

- ルビの二重読みが無いか（例: 「吾輩（わがはい）」が「わがはい」と読まれていないか）
- 柱・ノンブルが本文に混入していないか
- 章の区切りが実用上破綻していないか（1 章が数秒で終わる / 3 時間を超える、が無いか）
- 文分割が不自然でないか
- 文字化け（`\ufffd`）が残っていないか
- 平均信頼度（`ocr` の生 JSON の `confidence`）の目安

- [ ] **Step 9: コストと時間を集計する**

記録する項目:

- Document AI の処理ページ数（`data/m0/m0-book/ocr/*.json.gz` の件数。見開きは左右で 2 件になる）
- Document AI の OCR 所要時間（Step 3 のストップウォッチ）
- edge-tts の TTS 所要時間（Step 5 のストップウォッチ）
- 章音声の長さとファイルサイズ
- 平均 OCR 信頼度
- 月 1,000 ページ無料枠に対する余裕
- 予算アラート（$5）に対する余裕

集計コマンド:

```powershell
(Get-ChildItem data/m0/m0-book/ocr -Filter *.json.gz).Count
Get-Item data/m0/m0-book/audio/chapter_0.mp3 | Select-Object Length, LastWriteTime
.\.venv\Scripts\python.exe -c "import gzip,glob,json; vals=[b['confidence'] for f in glob.glob('data/m0/m0-book/ocr/*.json.gz') for b in json.load(gzip.open(f,'rt',encoding='utf-8'))['blocks']]; print(sum(vals)/len(vals) if vals else 0)"
```

Expected: ページ数・サイズ・平均信頼度（0〜1）が表示される。

- [ ] **Step 10: M0 結果レポートを作成する**

`docs/superpowers/specs/2026-12-10-m0-results.md`（実行日が異なる場合はファイル名と「実施日」を実行日に合わせる）:

```markdown
# M0 実測結果

- 実施日: 2026-12-10
- 対象本: （ユーザー指定の本）
- PDF ページ数: （実測）
- 言語: ja
- OCR 範囲: 1〜20 ページ（強制 OCR）
- OCR エンジン: Google Document AI
- TTS エンジン: edge-tts / ja-JP-NanamiNeural

## 指標

| 項目 | 実測値 | 判定 |
|---|---|---|
| Document AI 処理ページ数 | | |
| OCR 所要時間 | | |
| TTS 所要時間（章 0） | | |
| 章 0 の音声長 | | |
| 章 0 の MP3 サイズ | | |
| 平均 OCR 信頼度 | | |
| 月 1,000 ページ無料枠 | | |

## 品質の目視評価

- ルビの二重読み: （無し / あり。例: ）
- 柱・ノンブルの混入: （無し / あり。例: ）
- 章分割: （実用上 OK / 要調整。例: ）
- 文分割: （実用上 OK / 要調整。例: ）
- 文字化け: （無し / あり。例: ）

## iPhone 実機

- HTTPS / 証明書: （OK / NG）
- ホーム画面追加: （OK / NG）
- 画面ロック中の連続再生: （OK / NG。継続時間: ）
- Media Session の表示と操作: （OK / NG）
- 続きから再生: （OK / NG）
- 速度変更 / ±15 秒 / 章送り: （OK / NG）
- 文ハイライト: （OK / NG）

## 決定

- OCR: （Document AI を継続 / NDLOCR と比較する）
- TTS: （edge-tts を継続 / Google Cloud TTS を検討する）
- M4B 書き出し: （不要 / M1 に前倒しする）

## 次のアクション

- （例: M1 の `backend-core` 計画を作成する）
- （例: NDLOCR 比較タスクを次の計画に追加する）
```

- [ ] **Step 11: 設計書に M0 結果を追記する**

`docs/superpowers/specs/2026-12-10-drive-book-tts-design.md` の末尾に追記:

```markdown
---

## 18. M0 実測結果（追記）

M0 の結果は [`2026-12-10-m0-results.md`](2026-12-10-m0-results.md) に記録した。

- OCR の既定: （レポートの決定を転記）
- TTS の既定: （レポートの決定を転記）
- iPhone のバックグラウンド再生: （レポートの結果を転記）
- M4B の扱い: （レポートの決定を転記）
```

- [ ] **Step 12: README に結果リンクを追記する**

`spikes/m0/README.md` の末尾に追記:

```markdown
## 実測結果

- M0 結果: [`docs/superpowers/specs/2026-12-10-m0-results.md`](../../docs/superpowers/specs/2026-12-10-m0-results.md)
```

- [ ] **Step 13: 最終テストと Ruff を実行する**

Run:

```powershell
.\.venv\Scripts\python.exe -m pytest spikes/m0/tests -v
.\.venv\Scripts\ruff.exe check spikes/m0
```

Expected: 全テストが通り、`All checks passed!`。

- [ ] **Step 14: コミット**

```bash
git add docs/superpowers/specs/2026-12-10-m0-results.md docs/superpowers/specs/2026-12-10-drive-book-tts-design.md spikes/m0/README.md
git commit -m "docs(m0): record real-book validation results and decisions"
```

---

## M0 の完了条件

次のすべてを満たしたら M0 完了とする。

- [ ] 横書き日本語の本文が聴いて意味を通る（ルビの二重読み・柱の混入が無い）。
- [ ] 章の区切りが実用上破綻していない。
- [ ] iPhone で 5 分以上、画面ロック中も連続再生できる。
- [ ] アプリを閉じて再度開いたとき、章と再生位置が復元される。
- [ ] Document AI の処理ページ数・時間・コストが記録され、月 1,000 ページ無料枠で初期運用できる見込みがある。
- [ ] レポートに OCR / TTS / M4B の決定が記録されている。

M0 の結果で既定の OCR / TTS エンジンを確定する。iPhone のバックグラウンド再生が不安定なら、M4B 書き出しを M1 に前倒しする。

---

## この計画の後（M1 の計画分割案）

M0 の結果を受けて、次の独立した計画を順に作成する。各計画は単独で動く・テストできる単位にする。

1. `backend-core` — 設定、SQLite、Alembic、認証（Argon2 + セッション Cookie）、API 基底、health、SSE。
2. `ingest-pipeline` — Drive 一覧キャッシュ、取り込みジョブ、PDF 解析、OCR アダプタ、テキスト整形、章・文分割、再処理。
3. `tts-audio` — 文単位 TTS キャッシュ、ffmpeg 章結合、タイミング、ジョブ連携、声の変更。
4. `pwa-player` — React + Vite、検索、ライブラリ、本の詳細、プレイヤー、オフライン保存、設定画面。
5. `deploy-ops` — Caddy、Windows 自動起動、バックアップ、ログ、ヘルスチェック。

M0 で NDLOCR 比較が必要になった場合は、`ingest-pipeline` の前に `ocr-comparison` 計画を追加する。
