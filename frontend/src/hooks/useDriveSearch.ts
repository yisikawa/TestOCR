import { useCallback, useEffect, useRef, useState } from "react";
import { searchDrive, type DriveFile } from "../lib/api";

export type DriveSearchStatus = "idle" | "loading" | "error" | "results";

const MAX_RESULTS = 50;
const DEBOUNCE_MS = 300;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface DriveSearch {
  query: string;
  setQuery: (value: string) => void;
  status: DriveSearchStatus;
  files: DriveFile[];
  truncated: boolean;
  error: string | null;
  runSearch: (raw: string) => Promise<void>;
  clear: () => void;
}

export function useDriveSearch(folderPath: string): DriveSearch {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<DriveSearchStatus>("idle");
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const searchIdRef = useRef(0);
  const debounceRef = useRef<number | null>(null);

  const cancelDebounce = useCallback(() => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
  }, []);

  const clear = useCallback(() => {
    cancelDebounce();
    searchIdRef.current += 1;
    setQuery("");
    setFiles([]);
    setTruncated(false);
    setError(null);
    setStatus("idle");
  }, [cancelDebounce]);

  const runSearch = useCallback(
    async (raw: string) => {
      cancelDebounce();
      const trimmed = raw.trim();
      const requestId = ++searchIdRef.current;
      if (!trimmed) {
        setFiles([]);
        setTruncated(false);
        setError(null);
        setStatus("idle");
        return;
      }
      setStatus("loading");
      setError(null);
      setTruncated(false);
      try {
        const found = await searchDrive(trimmed, folderPath);
        if (requestId !== searchIdRef.current) return;
        const safe = Array.isArray(found) ? found : [];
        setFiles(safe.slice(0, MAX_RESULTS));
        // The backend caps the list at 50, so a full page means there may be
        // more matches that the user cannot see.
        setTruncated(safe.length >= MAX_RESULTS);
        setStatus("results");
      } catch (searchError) {
        if (requestId !== searchIdRef.current) return;
        setFiles([]);
        setError(errorMessage(searchError));
        setStatus("error");
      }
    },
    [cancelDebounce, folderPath],
  );

  useEffect(() => {
    cancelDebounce();
    if (!query.trim()) {
      // Clearing the field abandons any in-flight request and returns to idle.
      searchIdRef.current += 1;
      setFiles([]);
      setTruncated(false);
      setError(null);
      setStatus("idle");
      return;
    }
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      void runSearch(query);
    }, DEBOUNCE_MS);
    return cancelDebounce;
  }, [query, cancelDebounce, runSearch]);

  return { query, setQuery, status, files, truncated, error, runSearch, clear };
}
