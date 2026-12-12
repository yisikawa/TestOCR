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

async function request<T>(url: string, init: RequestInit, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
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
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new ApiError("タイムアウトしました", 0);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function fetchBook(): Promise<BookInfo> {
  return request<BookInfo>("/api/book", { method: "GET" }, 30_000);
}

export function preparePage(pageNo: number): Promise<PlayerPage> {
  return request<PlayerPage>(
    `/api/pages/${pageNo}/prepare`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    300_000,
  );
}

export async function searchDrive(query: string): Promise<DriveFile[]> {
  const body = await request<{ files: DriveFile[] }>(
    `/api/drive/search?q=${encodeURIComponent(query)}`,
    { method: "GET" },
    60_000,
  );
  return Array.isArray(body.files) ? body.files : [];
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
