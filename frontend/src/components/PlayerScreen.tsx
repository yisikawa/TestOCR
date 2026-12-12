import { SPEED_OPTIONS, type PlayerController } from "../hooks/usePlayer";
import type { AppSettings, TextSize } from "../lib/storage";
import type { BookInfo } from "../player";
import { MenuIcon, NextIcon, PauseIcon, PlayIcon, PrevIcon } from "./icons";

const buttonClass =
  "min-h-11 rounded-lg bg-slate-700 px-4 py-2 font-medium text-slate-50 transition active:bg-slate-600 disabled:opacity-40";
const iconButtonClass =
  "flex h-11 w-11 items-center justify-center rounded-lg bg-slate-700 text-slate-50 transition active:bg-slate-600 disabled:opacity-40";
const primaryIconButtonClass =
  "flex h-11 w-12 items-center justify-center rounded-lg bg-indigo-600 text-white transition active:bg-indigo-500";

const TEXT_SIZE_CLASS: Record<TextSize, string> = {
  sm: "text-sm",
  md: "text-base",
  lg: "text-lg",
};

export interface PlayerScreenProps {
  book: BookInfo;
  onOpenMenu: () => void;
  controller: PlayerController;
  settings: AppSettings;
}

export function PlayerScreen({ book, onOpenMenu, controller, settings }: PlayerScreenProps) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col gap-3 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
      <header className="flex items-start gap-2">
        <button
          type="button"
          onClick={onOpenMenu}
          className={iconButtonClass}
          aria-label="メニュー"
          title="メニュー"
        >
          <MenuIcon />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-base font-medium leading-snug [overflow-wrap:anywhere]">{book.title}</h1>
        </div>
        <p className="shrink-0 pt-2 text-right text-sm text-slate-400">{controller.progress}</p>
      </header>

      {controller.currentImage && !controller.imageError ? (
        <img
          src={controller.currentImage.url}
          alt="ページ"
          style={{ maxHeight: `${settings.imageHeight}vh` }}
          className="mx-auto block w-full rounded-xl bg-slate-950 object-contain"
          onError={() => controller.setImageError(true)}
        />
      ) : null}

      {settings.showText ? (
        <p
          className={`min-h-[3.6em] rounded-lg bg-slate-800 p-3 ${TEXT_SIZE_CLASS[settings.textSize]} leading-relaxed line-clamp-3`}
          aria-live="polite"
        >
          {controller.sentenceText}
        </p>
      ) : null}

      {controller.error ? (
        <div className="rounded-lg bg-red-950/60 p-3 text-sm text-red-200">
          <p>{controller.error}</p>
          <button type="button" onClick={controller.retry} className={`${buttonClass} mt-2`}>
            再試行
          </button>
        </div>
      ) : null}

      <div className="mt-auto flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => controller.step(-1)}
          disabled={!controller.canPrev}
          className={iconButtonClass}
          aria-label="前へ"
          title="前へ"
        >
          <PrevIcon />
        </button>
        <button
          type="button"
          onClick={controller.togglePlay}
          className={primaryIconButtonClass}
          aria-label={controller.playing ? "一時停止" : "再生"}
          title={controller.playing ? "一時停止" : "再生"}
        >
          {controller.playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button
          type="button"
          onClick={() => controller.step(1)}
          disabled={!controller.canNext}
          className={iconButtonClass}
          aria-label="次へ"
          title="次へ"
        >
          <NextIcon />
        </button>
        <select
          value={controller.speed}
          onChange={(event) => controller.setSpeed(Number(event.target.value))}
          aria-label="再生速度"
          className="min-h-11 rounded-lg border border-slate-600 bg-slate-800 px-3 text-slate-100"
        >
          {SPEED_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <input
          value={controller.pageInput}
          onChange={(event) => controller.setPageInput(event.target.value.replace(/\D/g, "").slice(0, 3))}
          onBlur={controller.submitPage}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          inputMode="numeric"
          pattern="[0-9]{1,3}"
          maxLength={3}
          aria-label="ページ"
          className="min-h-11 w-20 rounded-lg border border-slate-600 bg-slate-800 px-3 text-center text-slate-100"
        />
      </div>

      <audio ref={controller.audioRef} preload="metadata" playsInline />
    </div>
  );
}
