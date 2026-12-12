import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useDriveSearch } from "../hooks/useDriveSearch";
import { useFolderNavigation } from "../hooks/useFolderNavigation";
import { selectBook, type DriveFile } from "../lib/api";
import { isCurrentFile } from "../lib/drive-files";
import type { BookInfo } from "../player";
import { ConfirmDialog } from "./ConfirmDialog";
import { FileRow } from "./FileRow";
import { FolderBrowser } from "./FolderBrowser";

export interface LibraryScreenProps {
  onSelect: (book: BookInfo) => void;
  onBack: () => void;
  currentSlug?: string;
  currentPath?: string;
  visible?: boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function LibraryScreen({ onSelect, onBack, currentSlug, currentPath, visible = true }: LibraryScreenProps) {
  const folder = useFolderNavigation(visible);
  const search = useDriveSearch(folder.folderPath);

  const [pendingFile, setPendingFile] = useState<DriveFile | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectError, setSelectError] = useState<string | null>(null);
  const dialogOpen = pendingFile !== null;

  const searchInputRef = useRef<HTMLInputElement>(null);
  const selectingRef = useRef(false);
  const triggerRef = useRef<HTMLElement | null>(null);

  // autoFocus only fires on the initial mount; refocus when the screen is
  // revealed again after switching back from the player.
  useEffect(() => {
    if (visible) searchInputRef.current?.focus();
  }, [visible]);

  const goToFolder = (path: string) => {
    search.clear();
    void folder.loadFolders(path);
  };

  const goUp = () => {
    if (folder.folderParent === null) return;
    goToFolder(folder.folderParent);
  };

  const closeDialog = useCallback(() => {
    setPendingFile(null);
    setSelectError(null);
    const trigger = triggerRef.current;
    triggerRef.current = null;
    if (trigger?.isConnected) trigger.focus();
  }, []);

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
    if (search.status === "loading") return;
    void search.runSearch(search.query);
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

        <FolderBrowser
          path={folder.folderPath}
          parent={folder.folderParent}
          status={folder.foldersStatus}
          error={folder.foldersError}
          folders={folder.subfolders}
          onUp={goUp}
          onRefresh={() => void folder.loadFolders(folder.folderPath, true)}
          onRetry={() => void folder.loadFolders(folder.folderPath)}
          onOpen={goToFolder}
        />

        <form role="search" onSubmit={handleSubmit} className="flex gap-2">
          <input
            ref={searchInputRef}
            aria-label="検索"
            type="search"
            value={search.query}
            onChange={(event) => search.setQuery(event.target.value)}
            placeholder="ファイル名で検索"
            autoFocus
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-50 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={search.status === "loading"}
            className="min-h-11 min-w-16 rounded-lg bg-indigo-600 px-4 font-medium text-white transition active:bg-indigo-500 disabled:opacity-50"
          >
            検索
          </button>
        </form>

        {search.status === "loading" ? (
          <p role="status" className="text-sm text-amber-300">
            検索中…
          </p>
        ) : null}

        {search.status === "idle" ? (
          <p className="text-sm text-slate-400">本の名前で検索してください</p>
        ) : null}

        {!search.query.trim() && folder.folderFilesStatus === "loading" ? (
          <p role="status" className="text-sm text-amber-300">
            PDFを読み込み中…
          </p>
        ) : null}

        {!search.query.trim() && folder.folderFilesStatus === "idle" && folder.folderFiles.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h2 className="text-sm font-medium text-slate-300">このフォルダのPDF</h2>
            <div className="max-h-[50dvh] overflow-y-auto overscroll-contain pr-1">
              <ul aria-label="このフォルダのPDF" className="flex flex-col gap-2">
                {folder.folderFiles.map((file) => (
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

        {search.status === "error" ? (
          <div role="alert" className="rounded-lg bg-slate-900 p-3 text-sm text-red-300">
            <p>検索に失敗しました: {search.error}</p>
            <button
              type="button"
              onClick={() => void search.runSearch(search.query)}
              className="mt-2 min-h-11 rounded-lg bg-slate-700 px-4 font-medium text-slate-50 transition active:bg-slate-600"
            >
              再試行
            </button>
          </div>
        ) : null}

        {search.status === "results" && search.files.length === 0 ? (
          <p role="status" className="text-sm text-slate-400">
            見つかりません
          </p>
        ) : null}

        {search.status === "results" && search.files.length > 0 ? (
          <>
            <div className="max-h-[50dvh] overflow-y-auto overscroll-contain pr-1">
              <ul aria-label="検索結果" className="flex flex-col gap-2">
                {search.files.map((file) => (
                  <FileRow
                    key={file.path}
                    file={file}
                    current={isCurrentFile(file, currentSlug, currentPath)}
                    onOpen={openDialog}
                  />
                ))}
              </ul>
            </div>
            {search.truncated ? (
              <p className="text-xs text-amber-300">50件以上あります。絞り込んでください</p>
            ) : null}
          </>
        ) : null}

        {pendingFile ? (
          <ConfirmDialog
            file={pendingFile}
            selecting={selecting}
            selectError={selectError}
            onConfirm={() => void handleConfirm()}
            onClose={closeDialog}
          />
        ) : null}
      </div>
    </section>
  );
}
