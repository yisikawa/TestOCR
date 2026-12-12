// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PlayerScreen } from "../src/components/PlayerScreen";
import { DEFAULT_SETTINGS } from "../src/lib/storage";
import type { PlayerController } from "../src/hooks/usePlayer";

afterEach(cleanup);

const controller = {
  progress: "Page 1 / 9 (1/2)",
  playing: false,
  canPrev: false,
  canNext: true,
  currentImage: null,
  imageError: false,
  sentenceText: "",
  error: null,
  speed: 1,
  pageInput: "1",
  audioRef: { current: null },
  togglePlay: () => {},
  step: () => {},
  setSpeed: () => {},
  setPageInput: () => {},
  submitPage: () => {},
  retry: () => {},
  setImageError: () => {},
} as unknown as PlayerController;

describe("PlayerScreen header", () => {
  it("puts the menu first and the page progress last", () => {
    render(
      <PlayerScreen
        book={{ title: "テスト本", totalPages: 9 }}
        onOpenMenu={() => {}}
        controller={controller}
        settings={DEFAULT_SETTINGS}
      />,
    );
    const menu = screen.getByRole("button", { name: "メニュー" });
    const title = screen.getByRole("heading", { name: "テスト本" });
    const progress = screen.getByText("Page 1 / 9 (1/2)");
    expect(menu.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(title.compareDocumentPosition(progress) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
