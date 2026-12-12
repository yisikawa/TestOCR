// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlayer } from "../src/hooks/usePlayer";
import { preparePage } from "../src/lib/api";

vi.mock("../src/lib/api", () => ({
  preparePage: vi.fn(async (pageNo: number) => ({
    pageNo,
    audioUrl: `/audio/${pageNo}.mp3`,
    durationMs: 1000,
    sentences: [{ text: "一文目。", startMs: 0, endMs: 1000, part: 0 }],
    images: [],
  })),
}));

function Harness({ totalPages, autoAdvance = true }: { totalPages: number; autoAdvance?: boolean }) {
  const controller = usePlayer({ slug: "b1", title: "本", totalPages }, { autoAdvance });
  return (
    <div>
      <button type="button" onClick={() => controller.step(1)}>
        next
      </button>
      <audio ref={controller.audioRef} />
    </div>
  );
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(preparePage).mockClear();
});

describe("usePlayer prefetch", () => {
  it("prefetches the next page after the current page is ready", async () => {
    render(<Harness totalPages={3} />);
    await flush();
    expect(preparePage).toHaveBeenCalledWith(1);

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
    expect(preparePage).toHaveBeenCalledWith(1);
  });

  it("does not prefetch when auto-advance is off", async () => {
    render(<Harness totalPages={3} autoAdvance={false} />);
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(preparePage).toHaveBeenCalledTimes(1);
    expect(preparePage).toHaveBeenCalledWith(1);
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

    expect(preparePage).toHaveBeenCalledWith(2);
  });

  it("coalesces two rapid next presses into one skip", async () => {
    render(<Harness totalPages={5} />);
    await flush();

    const next = screen.getByRole("button", { name: "next" });
    fireEvent.click(next);
    fireEvent.click(next);
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    await flush();

    expect(preparePage).toHaveBeenCalledWith(3);
    expect(preparePage).not.toHaveBeenCalledWith(2);
  });
});
