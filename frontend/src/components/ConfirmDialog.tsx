import { useEffect, useRef } from "react";
import { useModalFocus } from "../hooks/useModalFocus";
import type { DriveFile } from "../lib/api";
import { formatBytes, formatDate } from "../lib/format";

export interface ConfirmDialogProps {
  file: DriveFile;
  selecting: boolean;
  selectError: string | null;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({ file, selecting, selectError, onConfirm, onClose }: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const selectingRef = useRef(selecting);

  useEffect(() => {
    selectingRef.current = selecting;
  }, [selecting]);

  // Focus the primary action on open and after a failed attempt (the disabled
  // button loses focus while the request is in flight).
  useEffect(() => {
    if (!selecting) confirmRef.current?.focus();
  }, [selecting]);

  useModalFocus({
    open: true,
    containerRef: dialogRef,
    initialFocusRef: confirmRef,
    onClose,
    canClose: () => !selectingRef.current,
    restoreFocus: false,
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
      onClick={() => {
        if (!selectingRef.current) onClose();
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
          「{file.name}」
        </p>
        <p className="mt-1 text-xs text-slate-400">
          {formatBytes(file.size)} ・ {formatDate(file.modifiedAt)}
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
            onClick={onConfirm}
            disabled={selecting}
            className="min-h-11 flex-1 rounded-lg bg-indigo-600 px-4 font-medium text-white transition active:bg-indigo-500 disabled:opacity-50"
          >
            {selecting ? "準備中…" : selectError ? "再試行" : "この本を選ぶ"}
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={selecting}
            className="min-h-11 rounded-lg bg-slate-700 px-4 font-medium text-slate-50 transition active:bg-slate-600 disabled:opacity-50"
          >
            キャンセル
          </button>
        </div>
      </div>
    </div>
  );
}
