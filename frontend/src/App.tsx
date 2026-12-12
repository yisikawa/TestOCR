import { useCallback, useEffect, useRef, useState } from "react";
import {
  clampPage,
  displayText,
  initialPart,
  partLabel,
  partStartMs,
  partsInPage,
  shownPartForNav,
  stepTarget,
  type BookInfo,
  type PlayerImage,
  type PlayerPage,
  type PlayerSentence,
} from "./player";

const STATE_KEY = "m0";
const SPEED_KEY = "m0:speed";
const SPEED_OPTIONS = [
  { value: 0.75, label: "0.75x" },
  { value: 1, label: "1.0x" },
  { value: 1.25, label: "1.25x" },
  { value: 1.5, label: "1.5x" },
] as const;

interface SavedState {
  page?: number;
  position?: number;
}

interface LastRequest {
  page: number;
  position: number;
  autoplay: boolean;
  seekLastPart: boolean;
}

function loadSaved(): SavedState {
  try {
    const parsed = JSON.parse(localStorage.getItem(STATE_KEY) || "null");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function loadSpeed(): number {
  const value = Number(localStorage.getItem(SPEED_KEY));
  return SPEED_OPTIONS.some((option) => option.value === value) ? value : 1;
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-6 w-6 fill-current">
      <path d="M8 5v14l11-7z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-6 w-6 fill-current">
      <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
    </svg>
  );
}

function PrevIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-6 w-6 fill-current">
      <path d="M6 5h2v14H6zM18 5v14l-9-7z" />
    </svg>
  );
}

function NextIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-6 w-6 fill-current">
      <path d="M16 5h2v14h-2zM6 5v14l9-7z" />
    </svg>
  );
}

export default function App() {
  const [book, setBook] = useState<BookInfo | null>(null);
  const [totalPages, setTotalPages] = useState(0);
  const [current, setCurrent] = useState(1);
  const [loadedPage, setLoadedPage] = useState(1);
  const [sentences, setSentences] = useState<PlayerSentence[]>([]);
  const [images, setImages] = useState<PlayerImage[]>([]);
  const [shownPart, setShownPart] = useState(-1);
  const [sentenceText, setSentenceText] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);
  const [speed, setSpeed] = useState(loadSpeed);
  const [pageInput, setPageInput] = useState("1");

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const tokenRef = useRef(0);
  const totalPagesRef = useRef(0);
  const loadedPageRef = useRef(1);
  const preparingRef = useRef(false);
  const speedRef = useRef(speed);
  const lastRequestRef = useRef<LastRequest | null>(null);
  const lastSavedSecondRef = useRef(-1);
  const initializedRef = useRef(false);

  useEffect(() => {
    totalPagesRef.current = totalPages;
  }, [totalPages]);

  useEffect(() => {
    loadedPageRef.current = loadedPage;
  }, [loadedPage]);

  useEffect(() => {
    preparingRef.current = preparing;
  }, [preparing]);

  const save = useCallback(() => {
    try {
      localStorage.setItem(
        STATE_KEY,
        JSON.stringify({ page: loadedPageRef.current, position: audioRef.current?.currentTime || 0 }),
      );
    } catch {
      // localStorage may be unavailable (private mode); playback continues.
    }
  }, []);

  useEffect(() => {
    speedRef.current = speed;
    const audio = audioRef.current;
    if (audio) audio.playbackRate = speed;
    try {
      localStorage.setItem(SPEED_KEY, String(speed));
    } catch {
      // ignore storage failures
    }
  }, [speed]);

  const prepareAndPlay = useCallback(
    async (page: number, position = 0, autoplay = false, seekLastPart = false) => {
      const audio = audioRef.current;
      const total = totalPagesRef.current;
      if (!audio || !total) return;
      const pageNo = clampPage(page, total);
      const token = ++tokenRef.current;
      lastRequestRef.current = { page, position, autoplay, seekLastPart };
      setCurrent(pageNo);
      setPageInput(String(pageNo));
      setError(null);
      setImageError(false);
      setSentenceText("準備中…");
      setPreparing(true);
      if (!audio.paused) audio.pause();
      try {
        const response = await fetch(`/api/pages/${pageNo}/prepare`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        if (!response.ok) {
          let message = `HTTP ${response.status}`;
          try {
            const body = await response.json();
            message = body.message || body.error || message;
          } catch {
            // non-JSON error body
          }
          throw new Error(message);
        }
        const prepared = (await response.json()) as PlayerPage;
        if (token !== tokenRef.current) return;
        const nextSentences = prepared.sentences ?? [];
        const nextImages = Array.isArray(prepared.images) ? prepared.images : [];
        setSentences(nextSentences);
        setImages(nextImages);
        setShownPart(initialPart(prepared) ?? -1);
        for (const image of nextImages) {
          const preload = new Image();
          preload.src = image.url;
        }
        setSentenceText(displayText(nextSentences[0]?.text ?? ""));
        audio.onloadedmetadata = () => {
          setLoadedPage(pageNo);
          loadedPageRef.current = pageNo;
          let target = position;
          if (seekLastPart) {
            const parts = partsInPage(nextSentences);
            const last = parts.length > 0 ? parts[parts.length - 1] : null;
            const startMs = last !== null ? partStartMs(nextSentences, last) : null;
            if (startMs !== null && last !== null) {
              target = startMs / 1000;
              setShownPart(last);
            }
          }
          audio.playbackRate = speedRef.current;
          audio.currentTime = Math.min(target, audio.duration || target);
          if (autoplay) audio.play().catch(() => {});
          save();
        };
        audio.src = prepared.audioUrl;
      } catch (err) {
        if (token !== tokenRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setSentenceText("");
      } finally {
        if (token === tokenRef.current) setPreparing(false);
      }
    },
    [save],
  );

  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    void (async () => {
      try {
        const response = await fetch("/api/book");
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const info = (await response.json()) as BookInfo;
        setBook(info);
        const total = Number(info.totalPages) || 0;
        totalPagesRef.current = total;
        setTotalPages(total);
        const saved = loadSaved();
        const savedPage = typeof saved.page === "number" && Number.isInteger(saved.page) ? saved.page : 1;
        const savedPosition =
          typeof saved.position === "number" && Number.isFinite(saved.position) ? Math.max(0, saved.position) : 0;
        if (total > 0) await prepareAndPlay(savedPage, savedPosition, true);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    })();
  }, [prepareAndPlay]);

  useEffect(() => {
    if (!("mediaSession" in navigator) || !book) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: `${book.title} — Page ${current}/${totalPages}`,
      artist: "M0",
      album: "M0 Player",
    });
  }, [book, current, totalPages]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const session = navigator.mediaSession;
    session.setActionHandler("play", () => {
      audioRef.current?.play().catch(() => {});
    });
    session.setActionHandler("pause", () => {
      audioRef.current?.pause();
    });
    session.setActionHandler("seekbackward", () => {
      const audio = audioRef.current;
      if (audio) audio.currentTime = Math.max(0, audio.currentTime - 15);
    });
    session.setActionHandler("seekforward", () => {
      const audio = audioRef.current;
      if (audio) audio.currentTime += 15;
    });
    return () => {
      session.setActionHandler("play", null);
      session.setActionHandler("pause", null);
      session.setActionHandler("seekbackward", null);
      session.setActionHandler("seekforward", null);
    };
  }, []);

  useEffect(() => {
    const handler = () => save();
    window.addEventListener("pagehide", handler);
    return () => window.removeEventListener("pagehide", handler);
  }, [save]);

  const parts = partsInPage(sentences);
  const navPart = shownPartForNav(parts, shownPart);
  const partIndex = parts.indexOf(navPart);
  const atFirstPart = parts.length === 0 || partIndex <= 0;
  const atLastPart = parts.length === 0 || partIndex >= parts.length - 1;
  const canPrev = !(current <= 1 && atFirstPart);
  const canNext = !(current >= totalPages && atLastPart);
  const currentImage =
    images.find((image) => image.part === (shownPart >= 0 ? shownPart : images[0]?.part)) ?? images[0];
  const progress =
    totalPages > 0 ? `Page ${current} / ${totalPages}${partLabel(sentences, shownPart, loadedPage, current)}` : "";

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  };

  const step = (direction: 1 | -1) => {
    const target = stepTarget(sentences, shownPart, direction);
    if (target.kind === "part") {
      const startMs = partStartMs(sentences, target.part);
      const audio = audioRef.current;
      if (startMs !== null && audio) {
        audio.currentTime = Number.isFinite(audio.duration)
          ? Math.min(startMs / 1000, audio.duration)
          : startMs / 1000;
        setShownPart(target.part);
        if (audio.paused) audio.play().catch(() => {});
        return;
      }
    }
    void prepareAndPlay(current + direction, 0, true, direction < 0);
  };

  const submitPage = () => {
    const page = Number(pageInput);
    if (pageInput !== "" && Number.isInteger(page)) void prepareAndPlay(page, 0, true);
    else setPageInput(String(current));
  };

  const retry = () => {
    const request = lastRequestRef.current;
    if (request) void prepareAndPlay(request.page, request.position, request.autoplay, request.seekLastPart);
  };

  const handleTimeUpdate = () => {
    const audio = audioRef.current;
    if (!audio) return;
    const second = Math.floor(audio.currentTime);
    if (second % 10 === 0 && second !== lastSavedSecondRef.current) {
      lastSavedSecondRef.current = second;
      save();
    }
    const ms = audio.currentTime * 1000;
    const item = sentences.find((candidate) => ms >= candidate.startMs && ms < candidate.endMs);
    if (item) {
      setSentenceText(displayText(item.text));
      if (typeof item.part === "number" && item.part !== shownPart) setShownPart(item.part);
    }
  };

  const buttonClass =
    "min-h-11 rounded-lg bg-slate-700 px-4 py-2 font-medium text-slate-50 transition active:bg-slate-600 disabled:opacity-40";
  const iconButtonClass =
    "flex h-11 w-11 items-center justify-center rounded-lg bg-slate-700 text-slate-50 transition active:bg-slate-600 disabled:opacity-40";
  const primaryIconButtonClass =
    "flex h-11 w-12 items-center justify-center rounded-lg bg-indigo-600 text-white transition active:bg-indigo-500";

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col gap-3 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
      <header>
        <h1 className="text-2xl font-semibold leading-tight [overflow-wrap:anywhere]">
          {book?.title ?? "読み込み中…"}
        </h1>
        <p className="mt-1 text-sm text-slate-400">{progress}</p>
      </header>

      {currentImage && !imageError ? (
        <img
          src={currentImage.url}
          alt="ページ"
          className="mx-auto block max-h-[70vh] w-full rounded-xl bg-slate-950 object-contain"
          onError={() => setImageError(true)}
        />
      ) : null}

      <p
        className="min-h-[3.6em] rounded-lg bg-slate-800 p-3 text-sm leading-relaxed line-clamp-3"
        aria-live="polite"
      >
        {sentenceText}
      </p>

      {error ? (
        <div className="rounded-lg bg-red-950/60 p-3 text-sm text-red-200">
          <p>{error}</p>
          <button type="button" onClick={retry} className={`${buttonClass} mt-2`}>
            再試行
          </button>
        </div>
      ) : null}

      <div className="mt-auto flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => step(-1)}
          disabled={!canPrev}
          className={iconButtonClass}
          aria-label="前へ"
          title="前へ"
        >
          <PrevIcon />
        </button>
        <button
          type="button"
          onClick={togglePlay}
          className={primaryIconButtonClass}
          aria-label={playing ? "一時停止" : "再生"}
          title={playing ? "一時停止" : "再生"}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button
          type="button"
          onClick={() => step(1)}
          disabled={!canNext}
          className={iconButtonClass}
          aria-label="次へ"
          title="次へ"
        >
          <NextIcon />
        </button>
        <select
          value={speed}
          onChange={(event) => setSpeed(Number(event.target.value))}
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
          value={pageInput}
          onChange={(event) => setPageInput(event.target.value.replace(/\D/g, "").slice(0, 3))}
          onBlur={submitPage}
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

      <audio
        ref={audioRef}
        preload="metadata"
        playsInline
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false);
          save();
        }}
        onTimeUpdate={handleTimeUpdate}
        onEnded={() => {
          if (!preparingRef.current && loadedPageRef.current < totalPagesRef.current) {
            void prepareAndPlay(loadedPageRef.current + 1, 0, true);
          }
        }}
      />
    </div>
  );
}
