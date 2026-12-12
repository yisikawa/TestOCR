import type { DriveFile } from "../lib/api";
import { formatBytes, formatDate } from "../lib/format";

export interface FileRowProps {
  file: DriveFile;
  current: boolean;
  onOpen: (file: DriveFile, trigger: HTMLElement) => void;
}

export function FileRow({ file, current, onOpen }: FileRowProps) {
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
