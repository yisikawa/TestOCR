import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { preparePage } from "../lib/api";
import { loadProgress, saveProgress } from "../lib/storage";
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
  type PlayerSentence,
} from "../player";

const SPEED_KEY = "m0:speed";
const PREFETCH_DELAY_MS = 2_000;
const PAGE_STEP_DELAY_MS = 300;

export const SPEED_OPTIONS = [
  { value: 0.75, label: "0.75x" },
  { value: 1, label: "1.0x" },
  { value: 1.25, label: "1.25x" },
  { value: 1.5, label: "1.5x" },
] as const;

interface LastRequest {
  page: number;
  position: number;
  autoplay: boolean;
  seekLastPart: boolean;
}

export interface PlayerController {
  current: number;
  loadedPage: number;
  sentences: PlayerSentence[];
  images: PlayerImage[];
  shownPart: number;
  sentenceText: string;
  preparing: boolean;
  playing: boolean;
  error: string | null;
  imageError: boolean;
  progress: string;
  canPrev: boolean;
  canNext: boolean;
  currentImage: PlayerImage | undefined;
  pageInput: string;
  setPageInput: (value: string) => void;
  speed: number;
  setSpeed: (value: number) => void;
  togglePlay: () => void;
  step: (direction: 1 | -1) => void;
  submitPage: () => void;
  retry: () => void;
  save: () => void;
  setImageError: (value: boolean) => void;
  audioRef: RefObject<HTMLAudioElement | null>;
}

function loadSpeed(): number {
  let raw: string | null;
  try {
    raw = localStorage.getItem(SPEED_KEY);
  } catch {
    return 1;
  }
  const value = Number(raw);
  return SPEED_OPTIONS.some((option) => option.value === value) ? value : 1;
}

export function usePlayer(book: BookInfo | null, options: { autoAdvance: boolean }): PlayerController {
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
  const sentencesRef = useRef<PlayerSentence[]>([]);
  const autoAdvanceRef = useRef(options.autoAdvance);
  const slugRef = useRef(book ? (book.slug ?? "current") : "current");
  const loadedSlugRef = useRef<string | null>(null);
  const preparedSlugRef = useRef<string | null>(null);
  const prefetchedRef = useRef<string | null>(null);
  const pendingStepRef = useRef<{ timer: number; target: number; seekLastPart: boolean } | null>(null);
  const prepareAbortRef = useRef<AbortController | null>(null);

  const totalPages = Number(book?.totalPages ?? 0) || 0;
  const bookSlug = book ? (book.slug ?? "current") : null;

  useEffect(() => {
    totalPagesRef.current = totalPages;
  }, [totalPages]);

  useEffect(() => {
    loadedPageRef.current = loadedPage;
  }, [loadedPage]);

  useEffect(() => {
    preparingRef.current = preparing;
  }, [preparing]);

  useEffect(() => {
    autoAdvanceRef.current = options.autoAdvance;
  }, [options.autoAdvance]);

  const save = useCallback(() => {
    const slug = loadedSlugRef.current;
    if (!slug) return;
    saveProgress(slug, {
      page: loadedPageRef.current,
      position: audioRef.current?.currentTime || 0,
    });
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

  const handleTimeUpdate = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const second = Math.floor(audio.currentTime);
    if (second % 10 === 0 && second !== lastSavedSecondRef.current) {
      lastSavedSecondRef.current = second;
      save();
    }
    const ms = audio.currentTime * 1000;
    const item = sentencesRef.current.find((candidate) => ms >= candidate.startMs && ms < candidate.endMs);
    if (!item) return;
    setSentenceText(displayText(item.text));
    const part = item.part;
    if (typeof part === "number") {
      setShownPart((previous) => (part === previous ? previous : part));
    }
  }, [save]);

  const cancelPendingStep = useCallback(() => {
    if (pendingStepRef.current !== null) {
      window.clearTimeout(pendingStepRef.current.timer);
      pendingStepRef.current = null;
    }
  }, []);

  const prepareAndPlay = useCallback(
    async (page: number, position = 0, autoplay = false, seekLastPart = false) => {
      cancelPendingStep();
      const audio = audioRef.current;
      const total = totalPagesRef.current;
      if (!audio || !total) return;
      prepareAbortRef.current?.abort();
      const controller = new AbortController();
      prepareAbortRef.current = controller;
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
        const prepared = await preparePage(pageNo, false, controller.signal);
        if (token !== tokenRef.current) return;
        const nextSentences = prepared.sentences ?? [];
        const nextImages = Array.isArray(prepared.images) ? prepared.images : [];
        sentencesRef.current = nextSentences;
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
          loadedSlugRef.current = slugRef.current;
          save();
        };
        audio.src = prepared.audioUrl;
      } catch (err) {
        if (token !== tokenRef.current || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : String(err));
        setSentenceText("");
      } finally {
        if (prepareAbortRef.current === controller) prepareAbortRef.current = null;
        if (token === tokenRef.current) setPreparing(false);
      }
    },
    [save, cancelPendingStep],
  );

  useEffect(() => {
    if (!book) {
      preparedSlugRef.current = null;
      return;
    }
    if (bookSlug === null || preparedSlugRef.current === bookSlug) return;
    cancelPendingStep();
    prepareAbortRef.current?.abort();
    save();
    preparedSlugRef.current = bookSlug;
    slugRef.current = bookSlug;
    loadedSlugRef.current = null;
    tokenRef.current += 1;
    lastRequestRef.current = null;
    lastSavedSecondRef.current = -1;
    totalPagesRef.current = Number(book.totalPages) || 0;
    sentencesRef.current = [];
    setCurrent(1);
    setLoadedPage(1);
    setSentences([]);
    setImages([]);
    setShownPart(-1);
    setSentenceText("");
    setPreparing(false);
    setPlaying(false);
    setError(null);
    setImageError(false);
    setPageInput("1");
    const audio = audioRef.current;
    if (audio) {
      audio.onloadedmetadata = null;
      if (!audio.paused) audio.pause();
    }
    const saved = loadProgress(bookSlug) ?? { page: 1, position: 0 };
    void prepareAndPlay(saved.page, saved.position, true);
  }, [book, bookSlug, prepareAndPlay, save, cancelPendingStep]);

  useEffect(() => () => {
    cancelPendingStep();
    prepareAbortRef.current?.abort();
  }, [cancelPendingStep]);

  // Warm the next page once the current page is ready, so auto-advance does
  // not start from a cold image/OCR/TTS pipeline. The request is fire-and-forget;
  // failures are ignored and the page is prepared normally when reached.
  useEffect(() => {
    if (!book || !options.autoAdvance || preparing || error) return;
    if (totalPages <= 0 || current >= totalPages) return;
    const next = current + 1;
    const key = `${bookSlug}:${next}`;
    if (prefetchedRef.current === key) return;
    const timer = window.setTimeout(() => {
      prefetchedRef.current = key;
      void preparePage(next, true).catch(() => undefined);
    }, PREFETCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [book, bookSlug, options.autoAdvance, preparing, error, current, totalPages]);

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

  // The audio element is rendered by PlayerScreen, so listeners are (re)bound
  // when the book arrives (or changes) and the element's ref becomes non-null.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const handlePlay = () => setPlaying(true);
    const handlePause = () => {
      setPlaying(false);
      save();
    };
    const handleEnded = () => {
      setPlaying(false);
      if (!autoAdvanceRef.current) return;
      if (pendingStepRef.current !== null) return;
      if (!preparingRef.current && loadedPageRef.current < totalPagesRef.current) {
        void prepareAndPlay(loadedPageRef.current + 1, 0, true);
      }
    };
    audio.addEventListener("play", handlePlay);
    audio.addEventListener("pause", handlePause);
    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("ended", handleEnded);
    return () => {
      audio.removeEventListener("play", handlePlay);
      audio.removeEventListener("pause", handlePause);
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("ended", handleEnded);
    };
  }, [book, save, handleTimeUpdate, prepareAndPlay]);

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
    const total = totalPagesRef.current;
    if (total <= 0) return;
    const base = pendingStepRef.current?.target ?? current;
    const pageTarget = clampPage(base + direction, total);
    if (pageTarget === current && pendingStepRef.current === null) return;
    const seekLastPart = direction < 0;

    // Prioritise the requested page: show its number immediately, stop the
    // current reading, and cancel the prepare that is no longer wanted.
    const audio = audioRef.current;
    if (audio && !audio.paused) audio.pause();
    setCurrent(pageTarget);
    setPageInput(String(pageTarget));
    setSentenceText("準備中…");
    setError(null);
    setImageError(false);
    setPreparing(true);
    prepareAbortRef.current?.abort();
    tokenRef.current += 1;

    cancelPendingStep();
    const timer = window.setTimeout(() => {
      pendingStepRef.current = null;
      void prepareAndPlay(pageTarget, 0, true, seekLastPart);
    }, PAGE_STEP_DELAY_MS);
    pendingStepRef.current = { timer, target: pageTarget, seekLastPart };
  };
  const submitPage = () => {
    const page = Number(pageInput);
    if (pageInput === "" || !Number.isInteger(page)) {
      setPageInput(String(current));
      return;
    }
    const target = clampPage(page, totalPagesRef.current);
    const audio = audioRef.current;
    if (audio && !audio.paused) audio.pause();
    setCurrent(target);
    setPageInput(String(target));
    setSentenceText("準備中…");
    setError(null);
    setImageError(false);
    setPreparing(true);
    prepareAbortRef.current?.abort();
    tokenRef.current += 1;
    cancelPendingStep();
    void prepareAndPlay(target, 0, true);
  };

  const retry = () => {
    const request = lastRequestRef.current;
    if (request) void prepareAndPlay(request.page, request.position, request.autoplay, request.seekLastPart);
  };

  return {
    current,
    loadedPage,
    sentences,
    images,
    shownPart,
    sentenceText,
    preparing,
    playing,
    error,
    imageError,
    progress,
    canPrev,
    canNext,
    currentImage,
    pageInput,
    setPageInput,
    speed,
    setSpeed,
    togglePlay,
    step,
    submitPage,
    retry,
    save,
    setImageError,
    audioRef,
  };
}
