import { useCallback, type RefObject } from "react";
import { saveProgress } from "../lib/storage";

// Persists the current page/position for the loaded slug. The slug is tracked
// separately from playback state so a book switch can save the old book first.
export function useProgressPersistence(
  audioRef: RefObject<HTMLAudioElement | null>,
  loadedSlugRef: RefObject<string | null>,
  loadedPageRef: RefObject<number>,
): () => void {
  return useCallback(() => {
    const slug = loadedSlugRef.current;
    if (!slug) return;
    saveProgress(slug, {
      page: loadedPageRef.current,
      position: audioRef.current?.currentTime || 0,
    });
  }, [audioRef, loadedSlugRef, loadedPageRef]);
}
