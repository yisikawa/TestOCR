import type { DriveFolder } from "../lib/api";

export interface FolderBrowserProps {
  path: string;
  parent: string | null;
  status: "loading" | "ready" | "error";
  error: string | null;
  folders: DriveFolder[];
  onUp: () => void;
  onRefresh: () => void;
  onRetry: () => void;
  onOpen: (path: string) => void;
}

export function FolderBrowser({
  path,
  parent,
  status,
  error,
  folders,
  onUp,
  onRefresh,
  onRetry,
  onOpen,
}: FolderBrowserProps) {
  return (
    <section aria-label="検索フォルダ" className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onUp}
          disabled={parent === null || status === "loading"}
          className="min-h-11 min-w-16 rounded-lg bg-slate-800 px-4 font-medium text-slate-100 transition active:bg-slate-700 disabled:opacity-50"
        >
          上へ
        </button>
        <p className="min-w-0 flex-1 truncate text-sm text-slate-300">
          検索フォルダ: Drive{path ? ` / ${path.split("/").join(" / ")}` : ""}
        </p>
        <button
          type="button"
          onClick={onRefresh}
          disabled={status === "loading"}
          className="min-h-11 rounded-lg bg-slate-800 px-3 text-sm font-medium text-slate-100 transition active:bg-slate-700 disabled:opacity-50"
        >
          更新
        </button>
      </div>
      {status === "loading" ? (
        <p role="status" className="text-sm text-amber-300">フォルダを読み込み中…</p>
      ) : null}
      {status === "error" ? (
        <div role="alert" className="rounded-lg bg-slate-900 p-3 text-sm text-red-300">
          <p>フォルダの取得に失敗しました: {error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-2 min-h-11 rounded-lg bg-slate-700 px-4 font-medium text-slate-50 transition active:bg-slate-600"
          >
            再試行
          </button>
        </div>
      ) : null}
      {status === "ready" && folders.length === 0 ? (
        <p className="text-sm text-slate-400">サブフォルダはありません</p>
      ) : null}
      {folders.length > 0 ? (
        <div className="max-h-[50dvh] overflow-y-auto overscroll-contain pr-1">
          <ul aria-label="サブフォルダ" className="flex flex-col gap-2">
            {folders.map((folder) => (
              <li key={folder.path}>
                <button
                  type="button"
                  onClick={() => onOpen(folder.path)}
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
  );
}
