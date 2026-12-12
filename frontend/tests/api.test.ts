import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, fetchBook, searchDrive, selectBook } from "../src/lib/api";

function mockFetch(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  }));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("api", () => {
  it("fetches the current book", async () => {
    vi.stubGlobal("fetch", mockFetch(200, { slug: "b1", title: "本", totalPages: 10 }));
    await expect(fetchBook()).resolves.toEqual({ slug: "b1", title: "本", totalPages: 10 });
  });

  it("encodes the search query", async () => {
    const fetchMock = mockFetch(200, { files: [] });
    vi.stubGlobal("fetch", fetchMock);
    await searchDrive("吾輩 は 猫");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/drive/search?q=%E5%90%BE%E8%BC%A9%20%E3%81%AF%20%E7%8C%AB",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("posts the selected path", async () => {
    const fetchMock = mockFetch(200, { slug: "b2", title: "本2", totalPages: 5 });
    vi.stubGlobal("fetch", fetchMock);
    await expect(selectBook("Books/本2.pdf")).resolves.toMatchObject({ slug: "b2" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/books/select",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ path: "Books/本2.pdf" }),
      }),
    );
  });

  it("maps error responses to ApiError", async () => {
    vi.stubGlobal("fetch", mockFetch(404, { error: "file not found" }));
    await expect(selectBook("missing.pdf")).rejects.toMatchObject({ status: 404, message: "file not found" });
    await expect(selectBook("missing.pdf")).rejects.toBeInstanceOf(ApiError);
  });
});
