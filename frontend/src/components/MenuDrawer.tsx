import { useEffect, useRef } from "react";
import type { AppSettings, TextSize } from "../lib/storage";
import type { BookInfo } from "../player";

export interface MenuDrawerProps {
  open: boolean;
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
  book: BookInfo | null;
  current: number;
  totalPages: number;
  onSelectBook: () => void;
  onClose: () => void;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

const TEXT_SIZES: ReadonlyArray<{ value: TextSize; label: string }> = [
  { value: "sm", label: "小" },
  { value: "md", label: "中" },
  { value: "lg", label: "大" },
];

const IMAGE_HEIGHTS = [50, 60, 70] as const;

const choiceClass = (active: boolean) =>
  `min-h-11 min-w-12 rounded-lg px-3 font-medium transition ${
    active ? "bg-indigo-600 text-white" : "bg-slate-700 text-slate-50 active:bg-slate-600"
  }`;

const actionClass =
  "min-h-11 rounded-lg bg-slate-700 px-4 font-medium text-slate-50 transition active:bg-slate-600";

function Toggle({
  label,
  checked,
  onToggle,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg text-left text-sm text-slate-200"
    >
      <span>{label}</span>
      <span
        aria-hidden="true"
        className={`relative h-7 w-12 shrink-0 rounded-full transition ${
          checked ? "bg-indigo-600" : "bg-slate-600"
        }`}
      >
        <span
          className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${
            checked ? "left-6" : "left-1"
          }`}
        />
      </span>
    </button>
  );
}

export function MenuDrawer({
  open,
  settings,
  onChange,
  book,
  current,
  totalPages,
  onSelectBook,
  onClose,
}: MenuDrawerProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const sheet = sheetRef.current;
    const active = document.activeElement;
    previouslyFocusedRef.current = active instanceof HTMLElement ? active : null;

    const firstFocusable = sheet ? getFocusable(sheet)[0] : null;
    (firstFocusable ?? sheet)?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !sheet) return;

      const focusables = getFocusable(sheet);
      if (focusables.length === 0) {
        event.preventDefault();
        sheet.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const activeElement = document.activeElement;
      const inside =
        activeElement instanceof HTMLElement &&
        sheet.contains(activeElement) &&
        activeElement !== sheet;

      if (event.shiftKey) {
        if (!inside || activeElement === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      const previous = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40">
      <div aria-hidden="true" onClick={onClose} className="absolute inset-0 bg-black/60" />
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label="メニュー"
        tabIndex={-1}
        className="absolute inset-x-0 bottom-0 mx-auto max-h-[85dvh] w-full max-w-3xl overflow-y-auto rounded-t-2xl bg-slate-900 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl"
      >
        <h2 className="mb-3 text-base font-medium">メニュー</h2>

        <button type="button" onClick={onSelectBook} className={`${actionClass} w-full`}>
          本を選ぶ
        </button>

        <section className="mt-4">
          <h3 className="mb-2 text-sm font-medium text-slate-400">表示</h3>
          <p className="mb-1 text-sm text-slate-300">文字サイズ</p>
          <div className="mb-3 flex gap-2">
            {TEXT_SIZES.map((size) => (
              <button
                key={size.value}
                type="button"
                aria-label={`文字サイズ ${size.label}`}
                aria-pressed={settings.textSize === size.value}
                onClick={() => onChange({ textSize: size.value })}
                className={choiceClass(settings.textSize === size.value)}
              >
                {size.label}
              </button>
            ))}
          </div>
          <p className="mb-1 text-sm text-slate-300">画像の高さ</p>
          <div className="mb-3 flex gap-2">
            {IMAGE_HEIGHTS.map((height) => (
              <button
                key={height}
                type="button"
                aria-label={`画像の高さ ${height}`}
                aria-pressed={settings.imageHeight === height}
                onClick={() => onChange({ imageHeight: height })}
                className={choiceClass(settings.imageHeight === height)}
              >
                {height}
              </button>
            ))}
          </div>
          <Toggle
            label="テキスト表示"
            checked={settings.showText}
            onToggle={() => onChange({ showText: !settings.showText })}
          />
        </section>

        <section className="mt-4">
          <h3 className="mb-2 text-sm font-medium text-slate-400">再生</h3>
          <Toggle
            label="自動次ページ送り"
            checked={settings.autoAdvance}
            onToggle={() => onChange({ autoAdvance: !settings.autoAdvance })}
          />
        </section>

        <section className="mt-4">
          <h3 className="mb-2 text-sm font-medium text-slate-400">この本の情報</h3>
          {book ? (
            <dl className="space-y-1 text-sm text-slate-300">
              <div className="flex justify-between gap-3">
                <dt>タイトル</dt>
                <dd className="text-right text-slate-100 [overflow-wrap:anywhere]">{book.title}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt>ページ</dt>
                <dd>
                  Page {current} / {totalPages}
                </dd>
              </div>
              {book.slug ? (
                <div className="flex justify-between gap-3">
                  <dt>slug</dt>
                  <dd className="text-right [overflow-wrap:anywhere]">{book.slug}</dd>
                </div>
              ) : null}
            </dl>
          ) : (
            <p className="text-sm text-slate-400">本が読み込まれていません</p>
          )}
        </section>

        <button type="button" onClick={onClose} className={`${actionClass} mt-4 w-full`}>
          閉じる
        </button>
      </div>
    </div>
  );
}
