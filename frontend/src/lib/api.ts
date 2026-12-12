import type { BookInfo, PlayerPage } from "../player";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

export interface DriveFile {
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
  slug?: string;
}

export interface DriveFolder { name: string; path: string }
export interface DriveFolderListing { path: string; parent: string | null; folders: DriveFolder[] }

async function request<T>(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      try {
        const body = (await response.json()) as { error?: string; message?: string };
        message = body.message || body.error || message;
      } catch {
        // non-JSON error body
      }
      throw new ApiError(message, response.status);
    }
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new ApiError("タイムアウトしました", 0);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export function fetchBook(): Promise<BookInfo> {
  return request<BookInfo>("/api/book", { method: "GET" }, 30_000);
}

export function preparePage(pageNo: number, prefetch = false, signal?: AbortSignal): Promise<PlayerPage> {
  return request<PlayerPage>(
    `/api/pages/${pageNo}/prepare`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(prefetch ? { prefetch: true } : {}),
    },
    300_000,
    signal,
  );
}

export function fetchDriveFolders(path: string, refresh = false): Promise<DriveFolderListing> {
  const params = new URLSearchParams();
  if (path) params.set("path", path);
  if (refresh) params.set("refresh", "1");
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return request<DriveFolderListing>(`/api/drive/folders${suffix}`, { method: "GET" }, 120_000);
}

export async function searchDrive(query: string, folder?: string): Promise<DriveFile[]> {
  const params = new URLSearchParams({ q: query });
  if (folder !== undefined) params.set("folder", folder);
  const body = await request<{ files: DriveFile[] }>(
    `/api/drive/search?${params.toString()}`,
    { method: "GET" },
    60_000,
  );
  return Array.isArray(body.files) ? body.files : [];
}

// Lists a folder's PDFs (up to `limit`) without a search term, for the Library's
// "this folder has no subfolders" shortcut. Reuses the search endpoint so the
// server contract stays unchanged.
export async function fetchFolderPdfs(folder: string, limit = 10): Promise<DriveFile[]> {
  const files = await searchDrive("", folder);
  return [...files]
    .sort((a, b) => a.name.localeCompare(b.name, "ja"))
    .slice(0, limit);
}

export function selectBook(path: string): Promise<BookInfo> {
  return request<BookInfo>(
    "/api/books/select",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    },
    180_000,
  );
}
