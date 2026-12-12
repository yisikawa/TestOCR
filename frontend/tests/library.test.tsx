// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LibraryScreen } from "../src/components/LibraryScreen";
import { searchDrive, selectBook } from "../src/lib/api";
import type { BookInfo } from "../src/player";

vi.mock("../src/lib/api", () => ({
  searchDrive: vi.fn(async () => [
    { path: "Books/本.pdf", name: "本.pdf", size: 2048, modifiedAt: "2026-12-10T12:34:56Z" },
  ]),
  selectBook: vi.fn(async () => ({ slug: "b1", title: "本", totalPages: 10 })),
}));

afterEach(() => {
  cleanup();
  document.body.removeAttribute("tabindex");
  vi.mocked(searchDrive).mockClear();
  vi.mocked(selectBook).mockClear();
});

function submitSearch(query: string) {
  fireEvent.change(screen.getByLabelText("検索"), { target: { value: query } });
  fireEvent.click(screen.getByRole("button", { name: "検索" }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("LibraryScreen", () => {
  it("searches and selects a book", async () => {
    const onSelect = vi.fn();
    render(<LibraryScreen onSelect={onSelect} onBack={() => {}} />);
    submitSearch("本");
    expect(await screen.findByText("本.pdf")).toBeTruthy();
    expect(screen.getByText(/2\.0 KB/)).toBeTruthy();

    fireEvent.click(screen.getByText("本.pdf"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "この本を選ぶ" }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    expect(selectBook).toHaveBeenCalledWith("Books/本.pdf");
    expect(onSelect).toHaveBeenCalledWith({ slug: "b1", title: "本", totalPages: 10 });
  });

  it("calls onBack from the back button", () => {
    const onBack = vi.fn();
    render(<LibraryScreen onSelect={() => {}} onBack={onBack} />);
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("marks the current book by its server slug and disables selecting it", async () => {
    vi.mocked(searchDrive).mockResolvedValueOnce([
      { path: "Books/本.pdf", name: "本.pdf", size: 2048, modifiedAt: "2026-12-10T12:34:56Z", slug: "本-0123abcd" },
    ]);
    const onSelect = vi.fn();
    render(<LibraryScreen onSelect={onSelect} onBack={() => {}} currentSlug="本-0123abcd" />);
    submitSearch("本");
    await screen.findByText("本.pdf");

    const row = screen.getByRole("button", { name: /本\.pdf/ }) as HTMLButtonElement;
    expect(screen.getByText("再生中")).toBeTruthy();
    expect(row.disabled).toBe(true);
    expect(row.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(row);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/再生を停止して/)).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("marks the current book by its Drive path even when the slug differs", async () => {
    vi.mocked(searchDrive).mockResolvedValueOnce([
      { path: "Books/本.pdf", name: "本.pdf", size: 2048, modifiedAt: "2026-12-10T12:34:56Z", slug: "本-0123abcd" },
    ]);
    const onSelect = vi.fn();
    render(
      <LibraryScreen
        onSelect={onSelect}
        onBack={() => {}}
        currentSlug="ai-agent-book"
        currentPath="Books/本.pdf"
      />,
    );
    submitSearch("本");
    await screen.findByText("本.pdf");

    const row = screen.getByRole("button", { name: /本\.pdf/ }) as HTMLButtonElement;
    expect(screen.getByText("再生中")).toBeTruthy();
    expect(row.disabled).toBe(true);
    expect(row.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(row);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps the name-base fallback when the server omits the slug", async () => {
    render(<LibraryScreen onSelect={() => {}} onBack={() => {}} currentSlug="本-0123abcd" />);
    submitSearch("本");
    await screen.findByText("本.pdf");
    expect(screen.getByText("再生中")).toBeTruthy();
    expect((screen.getByRole("button", { name: /本\.pdf/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("does not mark a same-named file whose server slug differs", async () => {
    vi.mocked(searchDrive).mockResolvedValueOnce([
      { path: "Other/本.pdf", name: "本.pdf", size: 2048, modifiedAt: "2026-12-10T12:34:56Z", slug: "本-ffffffff" },
    ]);
    render(<LibraryScreen onSelect={() => {}} onBack={() => {}} currentSlug="本-0123abcd" />);
    submitSearch("本");
    await screen.findByText("本.pdf");

    expect(screen.queryByText("再生中")).toBeNull();
    const row = screen.getByRole("button", { name: /本\.pdf/ }) as HTMLButtonElement;
    expect(row.disabled).toBe(false);
    fireEvent.click(row);
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not search on an empty query", () => {
    render(<LibraryScreen onSelect={() => {}} onBack={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "検索" }));
    fireEvent.change(screen.getByLabelText("検索"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "検索" }));
    expect(searchDrive).not.toHaveBeenCalled();
    expect(screen.getByText(/本の名前で検索/)).toBeTruthy();
  });

  it("shows a search error and retries", async () => {
    vi.mocked(searchDrive).mockRejectedValueOnce(new Error("ネットワークエラー"));
    render(<LibraryScreen onSelect={() => {}} onBack={() => {}} />);
    submitSearch("本");

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/ネットワークエラー/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    await screen.findByText("本.pdf");
    expect(searchDrive).toHaveBeenCalledTimes(2);
  });

  it("shows an empty result message", async () => {
    vi.mocked(searchDrive).mockResolvedValueOnce([]);
    render(<LibraryScreen onSelect={() => {}} onBack={() => {}} />);
    submitSearch("存在しない");
    expect(await screen.findByText("見つかりません")).toBeTruthy();
  });

  it("keeps the dialog open with an error and retries selection", async () => {
    vi.mocked(selectBook).mockRejectedValueOnce(new Error("準備できません"));
    const onSelect = vi.fn();
    render(<LibraryScreen onSelect={onSelect} onBack={() => {}} />);
    submitSearch("本");

    fireEvent.click(await screen.findByText("本.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "この本を選ぶ" }));

    const retry = await screen.findByRole("button", { name: "再試行" });
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText(/準備できません/)).toBeTruthy();

    fireEvent.click(retry);
    await waitFor(() =>
      expect(onSelect).toHaveBeenCalledWith({ slug: "b1", title: "本", totalPages: 10 }),
    );
    expect(selectBook).toHaveBeenCalledTimes(2);
  });

  it("caps results at 50 and asks to narrow the search", async () => {
    vi.mocked(searchDrive).mockResolvedValueOnce(
      Array.from({ length: 60 }, (_, index) => ({
        path: `Books/${index}.pdf`,
        name: `${index}.pdf`,
        size: 1024,
        modifiedAt: "2026-12-10T12:34:56Z",
      })),
    );
    render(<LibraryScreen onSelect={() => {}} onBack={() => {}} />);
    submitSearch("pdf");

    await screen.findByText("0.pdf");
    expect(screen.getAllByRole("listitem")).toHaveLength(50);
    expect(screen.getByText(/絞り込んでください/)).toBeTruthy();
  });

  it("asks to narrow the search when the backend returns its 50-file limit", async () => {
    vi.mocked(searchDrive).mockResolvedValueOnce(
      Array.from({ length: 50 }, (_, index) => ({
        path: `Books/${index}.pdf`,
        name: `${index}.pdf`,
        size: 1024,
        modifiedAt: "2026-12-10T12:34:56Z",
      })),
    );
    render(<LibraryScreen onSelect={() => {}} onBack={() => {}} />);
    submitSearch("pdf");

    await screen.findByText("0.pdf");
    expect(screen.getAllByRole("listitem")).toHaveLength(50);
    expect(screen.getByText(/絞り込んでください/)).toBeTruthy();
  });

  it("does not ask to narrow the search below the limit", async () => {
    vi.mocked(searchDrive).mockResolvedValueOnce(
      Array.from({ length: 49 }, (_, index) => ({
        path: `Books/${index}.pdf`,
        name: `${index}.pdf`,
        size: 1024,
        modifiedAt: "2026-12-10T12:34:56Z",
      })),
    );
    render(<LibraryScreen onSelect={() => {}} onBack={() => {}} />);
    submitSearch("pdf");

    await screen.findByText("0.pdf");
    expect(screen.getAllByRole("listitem")).toHaveLength(49);
    expect(screen.queryByText(/絞り込んでください/)).toBeNull();
  });

  it("keeps Tab inside the dialog while the primary button is disabled", async () => {
    const pending = deferred<BookInfo>();
    vi.mocked(selectBook).mockReturnValueOnce(pending.promise);
    render(<LibraryScreen onSelect={() => {}} onBack={() => {}} />);
    submitSearch("本");
    fireEvent.click(await screen.findByText("本.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "この本を選ぶ" }));

    expect(await screen.findByText("準備中…")).toBeTruthy();
    const dialog = screen.getByRole("dialog");
    // jsdom keeps a disabled button focused (and ignores blur() on it), so put
    // focus on <body> explicitly, as the browser does when the button disables.
    document.body.tabIndex = -1;
    document.body.focus();
    expect(document.activeElement).toBe(document.body);

    expect(fireEvent.keyDown(document.body, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(dialog);

    expect(fireEvent.keyDown(dialog, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(dialog);

    expect(fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(dialog);

    await act(async () => {
      pending.resolve({ slug: "b1", title: "本", totalPages: 10 });
      await pending.promise;
    });
  });

  it("cancels with Escape when focus is on the body", async () => {
    const onSelect = vi.fn();
    render(<LibraryScreen onSelect={onSelect} onBack={() => {}} />);
    submitSearch("本");
    await screen.findByText("本.pdf");
    const row = screen.getByRole("button", { name: /本\.pdf/ });
    fireEvent.click(row);
    expect(screen.getByRole("dialog")).toBeTruthy();

    fireEvent.click(screen.getByText("この本を選びますか？"));
    const active = document.activeElement as HTMLElement | null;
    active?.blur();
    expect(document.activeElement).toBe(document.body);

    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(row);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("does not leave while selection is in progress", async () => {
    const pending = deferred<BookInfo>();
    vi.mocked(selectBook).mockReturnValueOnce(pending.promise);
    const onSelect = vi.fn();
    const onBack = vi.fn();
    render(<LibraryScreen onSelect={onSelect} onBack={onBack} />);
    submitSearch("本");
    fireEvent.click(await screen.findByText("本.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "この本を選ぶ" }));

    await screen.findByText("準備中…");
    const back = screen.getByRole("button", { name: "戻る" }) as HTMLButtonElement;
    expect(back.disabled).toBe(true);
    fireEvent.click(back);
    fireEvent.keyDown(back, { key: "Enter" });
    expect(onBack).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();

    await act(async () => {
      pending.resolve({ slug: "b1", title: "本", totalPages: 10 });
      await pending.promise;
    });
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    expect(onBack).not.toHaveBeenCalled();
  });
});
