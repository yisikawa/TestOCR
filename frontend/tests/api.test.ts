import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, fetchBook, fetchDriveFolders, fetchFolderPdfs, searchDrive, selectBook } from "../src/lib/api";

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
      "/api/drive/search?q=%E5%90%BE%E8%BC%A9+%E3%81%AF+%E7%8C%AB",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("fetches folders with an encoded path", async () => {
    const fetchMock = mockFetch(200, {
      path: "Doc/2024books",
      parent: "Doc",
      folders: [{ name: "2024", path: "Doc/2024books/2024" }],
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchDriveFolders("Doc/2024books")).resolves.toEqual({
      path: "Doc/2024books",
      parent: "Doc",
      folders: [{ name: "2024", path: "Doc/2024books/2024" }],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/drive/folders?path=Doc%2F2024books",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("passes folder to search", async () => {
    const fetchMock = mockFetch(200, { files: [] });
    vi.stubGlobal("fetch", fetchMock);
    await searchDrive("本", "Doc/2024books");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/drive/search?q=%E6%9C%AC&folder=Doc%2F2024books",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("requests a folder refresh", async () => {
    const fetchMock = mockFetch(200, { path: "Doc", parent: "", folders: [] });
    vi.stubGlobal("fetch", fetchMock);
    await fetchDriveFolders("Doc", true);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/drive/folders?path=Doc&refresh=1",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("lists a folder's PDFs sorted and limited", async () => {
    const files = Array.from({ length: 12 }, (_, index) => ({
      path: `Doc/${index}.pdf`,
      name: `${String(index).padStart(2, "0")}.pdf`,
      size: 1,
      modifiedAt: "2026-12-10T00:00:00Z",
    })).reverse();
    vi.stubGlobal("fetch", mockFetch(200, { files }));
    const result = await fetchFolderPdfs("Doc", 10);
    expect(result).toHaveLength(10);
    expect(result.map((file) => file.name)).toEqual([
      "00.pdf", "01.pdf", "02.pdf", "03.pdf", "04.pdf",
      "05.pdf", "06.pdf", "07.pdf", "08.pdf", "09.pdf",
    ]);
    expect(fetch).toHaveBeenCalledWith(
      "/api/drive/search?q=&folder=Doc",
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
