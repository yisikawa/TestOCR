// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlayer } from "../src/hooks/usePlayer";
import { preparePage } from "../src/lib/api";
import type { PlayerPage } from "../src/player";

vi.mock("../src/lib/api", () => ({
  preparePage: vi.fn(),
}));

function Harness({ totalPages, autoAdvance = true }: { totalPages: number; autoAdvance?: boolean }) {
  const controller = usePlayer({ slug: "b1", title: "本", totalPages }, { autoAdvance });
  return (
    <div>
      <span data-testid="page">{controller.current}</span>
      <button type="button" onClick={() => controller.step(1)}>
        next
      </button>
      <audio ref={controller.audioRef} />
    </div>
  );
}

function preparedPages(): number[] {
  return vi.mocked(preparePage).mock.calls.map(([pageNo]) => pageNo);
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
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

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.mocked(preparePage).mockImplementation(async (pageNo: number) => makePage(pageNo));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(preparePage).mockReset();
});

describe("usePlayer prefetch", () => {
  it("prefetches the next page after the current page is ready", async () => {
    render(<Harness totalPages={3} />);
    await flush();
    expect(preparePage).toHaveBeenCalledWith(1, false, expect.any(AbortSignal));

    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    await flush();
    expect(preparePage).toHaveBeenCalledWith(2, true);
  });

  it("does not prefetch on the last page", async () => {
    render(<Harness totalPages={1} />);
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(preparePage).toHaveBeenCalledTimes(1);
    expect(preparePage).toHaveBeenCalledWith(1, false, expect.any(AbortSignal));
  });

  it("does not prefetch when auto-advance is off", async () => {
    render(<Harness totalPages={3} autoAdvance={false} />);
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(preparePage).toHaveBeenCalledTimes(1);
    expect(preparePage).toHaveBeenCalledWith(1, false, expect.any(AbortSignal));
  });
});

describe("usePlayer page steps", () => {
  it("prepares the next page after a single next press", async () => {
    render(<Harness totalPages={5} />);
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "next" }));
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    await flush();

    expect(preparePage).toHaveBeenCalledWith(2, false, expect.any(AbortSignal));
  });

  it("coalesces two rapid next presses into one skip", async () => {
    render(<Harness totalPages={5} />);
    await flush();

    const next = screen.getByRole("button", { name: "next" });
    fireEvent.click(next);
    fireEvent.click(next);
    expect(screen.getByTestId("page").textContent).toBe("3");
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    await flush();

    expect(preparedPages()).toContain(3);
    expect(preparedPages()).not.toContain(2);
  });

  it("updates the page immediately and cancels the in-flight prepare", async () => {
    let resolveTwo!: (value: PlayerPage) => void;
    const pageTwo = new Promise<PlayerPage>((resolve) => {
      resolveTwo = resolve;
    });
    vi.mocked(preparePage).mockImplementation(async (pageNo: number) => {
      if (pageNo === 2) return pageTwo;
      return makePage(pageNo);
    });

    render(<Harness totalPages={5} />);
    await flush();

    const next = screen.getByRole("button", { name: "next" });
    fireEvent.click(next);
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    await flush();
    expect(preparePage).toHaveBeenCalledWith(2, false, expect.any(AbortSignal));

    // Both presses land while page 2 is still being prepared: the page number
    // moves immediately and only the final target is requested.
    fireEvent.click(next);
    fireEvent.click(next);
    expect(screen.getByTestId("page").textContent).toBe("4");
    expect(preparedPages()).not.toContain(3);

    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    await flush();
    expect(preparedPages()).toContain(4);
    expect(preparedPages()).not.toContain(3);

    await act(async () => {
      resolveTwo(makePage(2));
      await pageTwo;
    });
    await flush();
  });
});
