import { useEffect, useRef, type RefObject } from "react";

export interface AudioEventHandlers {
  onPlay: () => void;
  onPause: () => void;
  onTimeUpdate: () => void;
  onEnded: () => void;
}

// Binds the audio element's events once it exists; handlers are read through a
// ref so the listeners always call the latest closures without rebinding.
// `bindKey` must change when the element first appears (e.g. the book slug):
// the player mounts before the book (and therefore the <audio>) is rendered.
export function useAudioElementEvents(
  audioRef: RefObject<HTMLAudioElement | null>,
  handlers: AudioEventHandlers,
  bindKey: unknown,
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
  }, [audioRef, bindKey]);
}
