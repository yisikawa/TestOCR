import { useEffect, type RefObject } from "react";
import type { BookInfo } from "../player";

export function useMediaSession(
  book: BookInfo | null,
  current: number,
  totalPages: number,
  audioRef: RefObject<HTMLAudioElement | null>,
): void {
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
  }, [audioRef]);
}
