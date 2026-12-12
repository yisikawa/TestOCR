import { useEffect, useRef } from "react";
import { preparePage } from "../lib/api";

const PREFETCH_DELAY_MS = 2_000;

export interface PagePrefetchOptions {
  bookSlug: string | null;
  autoAdvance: boolean;
  preparing: boolean;
  error: string | null;
  current: number;
  totalPages: number;
}

// Warms the next page once the current page is ready, so auto-advance does not
// start from a cold image/OCR/TTS pipeline. Fire-and-forget; the server cancels
// the request if the user moves elsewhere.
export function usePagePrefetch({
  bookSlug,
  autoAdvance,
  preparing,
  error,
  current,
  totalPages,
}: PagePrefetchOptions): void {
  const prefetchedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!bookSlug || !autoAdvance || preparing || error) return;
    if (totalPages <= 0 || current >= totalPages) return;
    const next = current + 1;
    const key = `${bookSlug}:${next}`;
    if (prefetchedRef.current === key) return;
    const timer = window.setTimeout(() => {
      prefetchedRef.current = key;
      void preparePage(next, true).catch(() => undefined);
    }, PREFETCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [bookSlug, autoAdvance, preparing, error, current, totalPages]);
}
