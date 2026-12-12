// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlayer } from "../src/hooks/usePlayer";
import { preparePage } from "../src/lib/api";
import type { BookInfo, PlayerPage } from "../src/player";

vi.mock("../src/lib/api", () => ({
  preparePage: vi.fn(),
}));

function Harness({ book }: { book: BookInfo }) {
  const controller = usePlayer(book, { autoAdvance: false });
  return (
    <div>
      <span data-testid="page">{controller.current}</span>
      <audio ref={controller.audioRef} />
    </div>
  );
}

function makePage(pageNo: number): PlayerPage {
  return {
    pageNo,
    audioUrl: `/audio/${pageNo}.mp3`,
    durationMs: 1000,
    sentences: [{ text: "一文目。", startMs: 0, endMs: 1000, part: 0 }],
    images: [],
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function fireLoadedMetadata() {
  act(() => {
    const audio = document.querySelector("audio");
    audio?.onloadedmetadata?.(new Event("loadedmetadata"));
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.mocked(preparePage).mockImplementation(async (pageNo: number) => makePage(pageNo));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.mocked(preparePage).mockReset();
});

describe("usePlayer book changes", () => {
  it("loads the saved page when switching books", async () => {
    localStorage.setItem("m0:progress:b2", JSON.stringify({ page: 3, position: 0 }));
    const { rerender } = render(<Harness book={{ slug: "a", title: "A", totalPages: 5 }} />);
    await flush();
    expect(preparePage).toHaveBeenCalledWith(1, false, expect.any(AbortSignal));

    rerender(<Harness book={{ slug: "b2", title: "B", totalPages: 5 }} />);
    await flush();

    expect(preparePage).toHaveBeenCalledWith(3, false, expect.any(AbortSignal));
    expect(screen.getByTestId("page").textContent).toBe("3");
  });

  it("saves the old book's progress and starts a new book at page 1", async () => {
    const { rerender } = render(<Harness book={{ slug: "a", title: "A", totalPages: 5 }} />);
    await flush();
    fireLoadedMetadata();

    rerender(<Harness book={{ slug: "b2", title: "B", totalPages: 5 }} />);
    await flush();

    expect(JSON.parse(localStorage.getItem("m0:progress:a") ?? "null")).toEqual({ page: 1, position: 0 });
    expect(screen.getByTestId("page").textContent).toBe("1");
    expect(preparePage).toHaveBeenCalledWith(1, false, expect.any(AbortSignal));
  });
});
