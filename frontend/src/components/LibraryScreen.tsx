import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { fetchDriveFolders, fetchFolderPdfs, searchDrive, selectBook, type DriveFile, type DriveFolder } from "../lib/api";
import { formatBytes, formatDate } from "../lib/format";
import type { BookInfo } from "../player";

export interface LibraryScreenProps {
  onSelect: (book: BookInfo) => void;
  onBack: () => void;
  currentSlug?: string;
  currentPath?: string;
  visible?: boolean;
}

type SearchStatus = "idle" | "loading" | "error" | "results";

const MAX_RESULTS = 50;
const MAX_FOLDER_PDFS = 10;
const DEBOUNCE_MS = 300;

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Mirrors the backend's slug base (`slugForFile` in cli.ts): the file name
// without ".pdf", non-letter/number runs replaced by "-", trimmed and capped.
function slugBase(name: string): string {
  const base = name
    .replace(/\.pdf$/i, "")
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "book";
}

function isCurrentFile(file: DriveFile, currentSlug?: string, currentPath?: string): boolean {
  if (currentPath && file.path === currentPath) return true;
  if (!currentSlug) return false;
  if (file.slug) return file.slug === currentSlug;
  const base = slugBase(file.name);
  return currentSlug === base || currentSlug.startsWith(`${base}-`);
}

interface FileRowProps {
  file: DriveFile;
  current: boolean;
  onOpen: (file: DriveFile, trigger: HTMLElement) => void;
}

function FileRow({ file, current, onOpen }: FileRowProps) {
  return (
    <li>
      <button
        type="button"
        onClick={(event) => onOpen(file, event.currentTarget)}
        disabled={current}
        aria-disabled={current || undefined}
        className="flex min-h-11 w-full items-center gap-3 rounded-lg bg-slate-900 px-3 py-2 text-left transition active:bg-slate-800 disabled:opacity-60"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{file.name}</span>
          <span className="block text-xs text-slate-400">
            {formatBytes(file.size)} ・ {formatDate(file.modifiedAt)}
          </span>
        </span>
        {current ? (
          <span className="shrink-0 rounded-full bg-indigo-600 px-2 py-1 text-xs font-medium text-white">
            再生中
          </span>
        ) : null}
      </button>
    </li>
  );
}

export function LibraryScreen({ onSelect, onBack, currentSlug, currentPath, visible = true }: LibraryScreenProps) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<SearchStatus>("idle");
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [pendingFile, setPendingFile] = useState<DriveFile | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectError, setSelectError] = useState<string | null>(null);
  const [folderPath, setFolderPath] = useState("");
  const [folderParent, setFolderParent] = useState<string | null>(null);
  const [subfolders, setSubfolders] = useState<DriveFolder[]>([]);
  const [foldersStatus, setFoldersStatus] = useState<"loading" | "ready" | "error">("loading");
  const [foldersError, setFoldersError] = useState<string | null>(null);
  const [folderFiles, setFolderFiles] = useState<DriveFile[]>([]);
  const [folderFilesStatus, setFolderFilesStatus] = useState<"idle" | "loading" | "error">("idle");
  const dialogOpen = pendingFile !== null;

  const searchIdRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<number | null>(null);
  const selectingRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const folderIdRef = useRef(0);
  const foldersLoadedRef = useRef(false);
  const folderFilesIdRef = useRef(0);

  const cancelDebounce = useCallback(() => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
  }, []);

  const loadFolderFiles = useCallback(async (path: string) => {
    const id = ++folderFilesIdRef.current;
    setFolderFilesStatus("loading");
    try {
      const found = await fetchFolderPdfs(path, MAX_FOLDER_PDFS);
      if (id !== folderFilesIdRef.current) return;
      setFolderFiles(Array.isArray(found) ? found : []);
      setFolderFilesStatus("idle");
    } catch {
      if (id !== folderFilesIdRef.current) return;
      setFolderFiles([]);
      setFolderFilesStatus("error");
    }
  }, []);

  const loadFolders = useCallback(async (path: string, refresh = false) => {
    const id = ++folderIdRef.current;
    folderFilesIdRef.current += 1;
    setFolderFiles([]);
    setFolderFilesStatus("idle");
    setFoldersStatus("loading");
    setFoldersError(null);
    try {
      const listing = await fetchDriveFolders(path, refresh);
      if (id !== folderIdRef.current) return;
      setFolderPath(listing.path);
      setFolderParent(listing.parent);
      setSubfolders(listing.folders);
      setFoldersStatus("ready");
      // A folder with no subfolders gets a shortcut list of its PDFs below the
      // search box, so the user can pick a book without typing a search term.
      if (listing.folders.length === 0) void loadFolderFiles(listing.path);
    } catch (error) {
      if (id !== folderIdRef.current) return;
      setFoldersError(errorMessage(error));
      setFoldersStatus("error");
    }
  }, [loadFolderFiles]);

  useEffect(() => {
    if (!visible || foldersLoadedRef.current) return;
    foldersLoadedRef.current = true;
    void loadFolders("");
  }, [visible, loadFolders]);

  const runSearch = useCallback(
    async (raw: string) => {
      cancelDebounce();
      const trimmed = raw.trim();
      const requestId = ++searchIdRef.current;
      if (!trimmed) {
        setFiles([]);
        setTruncated(false);
        setSearchError(null);
        setStatus("idle");
        return;
      }
      setStatus("loading");
      setSearchError(null);
      setTruncated(false);
      try {
        const found = await searchDrive(trimmed, folderPath);
        if (requestId !== searchIdRef.current) return;
        const safe = Array.isArray(found) ? found : [];
        setFiles(safe.slice(0, MAX_RESULTS));
        // The backend caps the list at 50, so a full page means there may be
        // more matches that the user cannot see.
        setTruncated(safe.length >= MAX_RESULTS);
        setStatus("results");
      } catch (error) {
        if (requestId !== searchIdRef.current) return;
        setFiles([]);
        setSearchError(errorMessage(error));
        setStatus("error");
      }
    },
    [cancelDebounce, folderPath],
  );

  const goToFolder = (path: string) => {
    cancelDebounce();
    searchIdRef.current += 1;
    setQuery("");
    setFiles([]);
    setTruncated(false);
    setSearchError(null);
    setStatus("idle");
    void loadFolders(path);
  };

  const goUp = () => {
    if (folderParent === null) return;
    goToFolder(folderParent);
  };

  useEffect(() => {
    cancelDebounce();
    if (!query.trim()) {
      // Clearing the field abandons any in-flight request and returns to idle.
      searchIdRef.current += 1;
      setFiles([]);
      setTruncated(false);
      setSearchError(null);
      setStatus("idle");
      return;
    }
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      void runSearch(query);
    }, DEBOUNCE_MS);
    return cancelDebounce;
  }, [query, cancelDebounce, runSearch]);

  // autoFocus only fires on the initial mount; refocus when the screen is
  // revealed again after switching back from the player.
  useEffect(() => {
    if (visible) searchInputRef.current?.focus();
  }, [visible]);

  // Focus the primary action when the dialog opens and after a failed attempt
  // (the disabled button loses focus while the request is in flight).
  useEffect(() => {
    if (pendingFile && !selecting) {
      confirmRef.current?.focus();
    }
  }, [pendingFile, selecting]);

  const closeDialog = useCallback(() => {
    setPendingFile(null);
    setSelectError(null);
    const trigger = triggerRef.current;
    triggerRef.current = null;
    if (trigger?.isConnected) trigger.focus();
  }, []);

  // Handle Escape and Tab at the window level while the dialog is open. Focus
  // can fall to <body> when the primary button becomes disabled (selection can
  // take a while) or when non-focusable dialog text is clicked, and a listener
  // on the dialog itself would never see those events.
  useEffect(() => {
    if (!dialogOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!selectingRef.current) closeDialog();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusables = getFocusable(dialog);
      if (focusables.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const inside =
        active instanceof HTMLElement && active !== dialog && dialog.contains(active);
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [dialogOpen, closeDialog]);

  const openDialog = (file: DriveFile, trigger: HTMLElement) => {
    // The current book's row is disabled; guard here too so no path opens the
    // stop-and-switch dialog for the book that is already playing.
    if (isCurrentFile(file, currentSlug, currentPath)) return;
    triggerRef.current = trigger;
    setSelectError(null);
    setPendingFile(file);
  };

  const handleBack = () => {
    if (dialogOpen || selectingRef.current) return;
    onBack();
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (status === "loading") return;
    void runSearch(query);
  };

  const handleConfirm = async () => {
    if (!pendingFile || selectingRef.current) return;
    selectingRef.current = true;
    setSelecting(true);
    setSelectError(null);
    try {
      const book = await selectBook(pendingFile.path);
      selectingRef.current = false;
      setSelecting(false);
      closeDialog();
      onSelect(book);
    } catch (error) {
      selectingRef.current = false;
      setSelecting(false);
      setSelectError(errorMessage(error));
    }
  };

  return (
    <section className="min-h-dvh bg-slate-950 text-slate-50">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <header className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleBack}
            disabled={dialogOpen || selecting}
            className="min-h-11 min-w-16 rounded-lg bg-slate-800 px-4 font-medium text-slate-100 transition active:bg-slate-700 disabled:opacity-50"
          >
            戻る
          </button>
          <h1 className="text-lg font-semibold">本を選ぶ</h1>
        </header>

        <section aria-label="検索フォルダ" className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={goUp}
              disabled={folderParent === null || foldersStatus === "loading"}
              className="min-h-11 min-w-16 rounded-lg bg-slate-800 px-4 font-medium text-slate-100 transition active:bg-slate-700 disabled:opacity-50"
            >
              上へ
            </button>
            <p className="min-w-0 flex-1 truncate text-sm text-slate-300">
              検索フォルダ: Drive{folderPath ? ` / ${folderPath.split("/").join(" / ")}` : ""}
            </p>
            <button
              type="button"
              onClick={() => void loadFolders(folderPath, true)}
              disabled={foldersStatus === "loading"}
              className="min-h-11 rounded-lg bg-slate-800 px-3 text-sm font-medium text-slate-100 transition active:bg-slate-700 disabled:opacity-50"
            >
              更新
            </button>
          </div>
          {foldersStatus === "loading" ? (
            <p role="status" className="text-sm text-amber-300">フォルダを読み込み中…</p>
          ) : null}
          {foldersStatus === "error" ? (
            <div role="alert" className="rounded-lg bg-slate-900 p-3 text-sm text-red-300">
              <p>フォルダの取得に失敗しました: {foldersError}</p>
              <button
                type="button"
                onClick={() => void loadFolders(folderPath)}
                className="mt-2 min-h-11 rounded-lg bg-slate-700 px-4 font-medium text-slate-50 transition active:bg-slate-600"
              >
                再試行
              </button>
            </div>
          ) : null}
          {foldersStatus === "ready" && subfolders.length === 0 ? (
            <p className="text-sm text-slate-400">サブフォルダはありません</p>
          ) : null}
          {subfolders.length > 0 ? (
            <div className="max-h-[50dvh] overflow-y-auto overscroll-contain pr-1">
              <ul aria-label="サブフォルダ" className="flex flex-col gap-2">
                {subfolders.map((folder) => (
                  <li key={folder.path}>
                    <button
                      type="button"
                      onClick={() => goToFolder(folder.path)}
                      className="flex min-h-11 w-full items-center gap-3 rounded-lg bg-slate-900 px-3 py-2 text-left text-sm text-slate-100 transition active:bg-slate-800"
                    >
                      <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                      <span aria-hidden="true" className="text-slate-400">›</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="text-sm text-slate-400">このフォルダ以下を検索します</p>
        </section>

        <form role="search" onSubmit={handleSubmit} className="flex gap-2">
          <input
            ref={searchInputRef}
            aria-label="検索"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="ファイル名で検索"
            autoFocus
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-50 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={status === "loading"}
            className="min-h-11 min-w-16 rounded-lg bg-indigo-600 px-4 font-medium text-white transition active:bg-indigo-500 disabled:opacity-50"
          >
            検索
          </button>
        </form>

        {status === "loading" ? (
          <p role="status" className="text-sm text-amber-300">
            検索中…
          </p>
        ) : null}

        {status === "idle" ? (
          <p className="text-sm text-slate-400">本の名前で検索してください</p>
        ) : null}

        {!query.trim() && folderFilesStatus === "loading" ? (
          <p role="status" className="text-sm text-amber-300">
            PDFを読み込み中…
          </p>
        ) : null}

        {!query.trim() && folderFilesStatus === "idle" && folderFiles.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h2 className="text-sm font-medium text-slate-300">このフォルダのPDF</h2>
            <div className="max-h-[50dvh] overflow-y-auto overscroll-contain pr-1">
              <ul aria-label="このフォルダのPDF" className="flex flex-col gap-2">
                {folderFiles.map((file) => (
                  <FileRow
                    key={file.path}
                    file={file}
                    current={isCurrentFile(file, currentSlug, currentPath)}
                    onOpen={openDialog}
                  />
                ))}
              </ul>
            </div>
          </div>
        ) : null}

        {status === "error" ? (
          <div role="alert" className="rounded-lg bg-slate-900 p-3 text-sm text-red-300">
            <p>検索に失敗しました: {searchError}</p>
            <button
              type="button"
              onClick={() => void runSearch(query)}
              className="mt-2 min-h-11 rounded-lg bg-slate-700 px-4 font-medium text-slate-50 transition active:bg-slate-600"
            >
              再試行
            </button>
          </div>
        ) : null}

        {status === "results" && files.length === 0 ? (
          <p role="status" className="text-sm text-slate-400">
            見つかりません
          </p>
        ) : null}

        {status === "results" && files.length > 0 ? (
          <>
            <div className="max-h-[50dvh] overflow-y-auto overscroll-contain pr-1">
              <ul aria-label="検索結果" className="flex flex-col gap-2">
                {files.map((file) => (
                  <FileRow
                    key={file.path}
                    file={file}
                    current={isCurrentFile(file, currentSlug, currentPath)}
                    onOpen={openDialog}
                  />
                ))}
              </ul>
            </div>
            {truncated ? (
              <p className="text-xs text-amber-300">50件以上あります。絞り込んでください</p>
            ) : null}
          </>
        ) : null}

        {pendingFile ? (
          <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
            onClick={() => {
              if (!selectingRef.current) closeDialog();
            }}
          >
            <div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-label="本を選ぶ確認"
              tabIndex={-1}
              onClick={(event) => event.stopPropagation()}
              className="w-full max-w-md rounded-2xl bg-slate-900 p-4 shadow-2xl"
            >
              <h2 className="text-base font-medium">この本を選びますか？</h2>
              <p className="mt-2 text-sm text-slate-200 [overflow-wrap:anywhere]">
                「{pendingFile.name}」
              </p>
              <p className="mt-1 text-xs text-slate-400">
                {formatBytes(pendingFile.size)} ・ {formatDate(pendingFile.modifiedAt)}
              </p>
              {selectError ? (
                <p role="alert" className="mt-2 text-sm text-red-300">
                  選択に失敗しました: {selectError}
                </p>
              ) : null}
              <div className="mt-4 flex gap-2">
                <button
                  ref={confirmRef}
                  type="button"
                  onClick={() => void handleConfirm()}
                  disabled={selecting}
                  className="min-h-11 flex-1 rounded-lg bg-indigo-600 px-4 font-medium text-white transition active:bg-indigo-500 disabled:opacity-50"
                >
                  {selecting ? "準備中…" : selectError ? "再試行" : "この本を選ぶ"}
                </button>
                <button
                  type="button"
                  onClick={() => closeDialog()}
                  disabled={selecting}
                  className="min-h-11 rounded-lg bg-slate-700 px-4 font-medium text-slate-50 transition active:bg-slate-600 disabled:opacity-50"
                >
                  キャンセル
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
