import { useEffect, useRef, type RefObject } from "react";

export interface AudioEventHandlers {
  onPlay: () => void;
  onPause: () => void;
  onTimeUpdate: () => void;
  onEnded: () => void;
}

// Binds the audio element's events once; handlers are read through a ref so the
// listeners always call the latest closures without rebinding.
export function useAudioElementEvents(
  audioRef: RefObject<HTMLAudioElement | null>,
  handlers: AudioEventHandlers,
): void {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onPlay = () => handlersRef.current.onPlay();
    const onPause = () => handlersRef.current.onPause();
    const onTimeUpdate = () => handlersRef.current.onTimeUpdate();
    const onEnded = () => handlersRef.current.onEnded();
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("ended", onEnded);
    return () => {
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("ended", onEnded);
    };
  }, [audioRef]);
}
