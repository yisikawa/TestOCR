import { useEffect, useRef, type RefObject } from "react";
import { getFocusable, trapTab } from "../lib/focus";

export interface UseModalFocusOptions {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  canClose?: () => boolean;
  restoreFocus?: boolean;
}

// Shared modal behaviour for the menu sheet and the book-selection dialog:
// save/restore the opener, focus the initial target, trap Tab, and close on
// Escape (unless canClose says otherwise). The listener lives on window so it
// still works when focus falls to <body> (e.g. a disabled primary button).
export function useModalFocus({
  open,
  containerRef,
  initialFocusRef,
  onClose,
  canClose,
  restoreFocus = true,
}: UseModalFocusOptions): void {
  const onCloseRef = useRef(onClose);
  const canCloseRef = useRef(canClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    canCloseRef.current = canClose;
  }, [canClose]);

  useEffect(() => {
    if (!open) return;
    const container = containerRef.current;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const initial =
      initialFocusRef?.current ??
      (container ? getFocusable(container)[0] : null) ??
      container;
    initial?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        const allow = canCloseRef.current;
        if (allow && !allow()) return;
        onCloseRef.current();
        return;
      }
      if (!container) return;
      trapTab(event, container);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      if (restoreFocus && previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [open, containerRef, initialFocusRef, restoreFocus]);
}
