import { useCallback, useEffect, useRef, useState } from "react";
import { fetchDriveFolders, fetchFolderPdfs, type DriveFile, type DriveFolder } from "../lib/api";

export type FoldersStatus = "loading" | "ready" | "error";
export type FolderFilesStatus = "idle" | "loading" | "error";

const MAX_FOLDER_PDFS = 10;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface FolderNavigation {
  folderPath: string;
  folderParent: string | null;
  subfolders: DriveFolder[];
  foldersStatus: FoldersStatus;
  foldersError: string | null;
  folderFiles: DriveFile[];
  folderFilesStatus: FolderFilesStatus;
  loadFolders: (path: string, refresh?: boolean) => Promise<void>;
}

export function useFolderNavigation(visible: boolean): FolderNavigation {
  const [folderPath, setFolderPath] = useState("");
  const [folderParent, setFolderParent] = useState<string | null>(null);
  const [subfolders, setSubfolders] = useState<DriveFolder[]>([]);
  const [foldersStatus, setFoldersStatus] = useState<FoldersStatus>("loading");
  const [foldersError, setFoldersError] = useState<string | null>(null);
  const [folderFiles, setFolderFiles] = useState<DriveFile[]>([]);
  const [folderFilesStatus, setFolderFilesStatus] = useState<FolderFilesStatus>("idle");

  const folderIdRef = useRef(0);
  const foldersLoadedRef = useRef(false);
  const folderFilesIdRef = useRef(0);

  const loadFolderFiles = useCallback(async (path: string) => {
    const id = ++folderFilesIdRef.current;
    setFolderFilesStatus("loading");
    try {
      const found = await fetchFolderPdfs(path, MAX_FOLDER_PDFS);
      if (id !== folderFilesIdRef.current) return;
      setFolderFiles(Array.isArray(found) ? found : []);
      setFolderFilesStatus("idle");
    } catch {
      if (id !== folderFilesIdRef.current) return;
      setFolderFiles([]);
      setFolderFilesStatus("error");
    }
  }, []);

  const loadFolders = useCallback(async (path: string, refresh = false) => {
    const id = ++folderIdRef.current;
    folderFilesIdRef.current += 1;
    setFolderFiles([]);
    setFolderFilesStatus("idle");
    setFoldersStatus("loading");
    setFoldersError(null);
    try {
      const listing = await fetchDriveFolders(path, refresh);
      if (id !== folderIdRef.current) return;
      setFolderPath(listing.path);
      setFolderParent(listing.parent);
      setSubfolders(listing.folders);
      setFoldersStatus("ready");
      // A folder with no subfolders gets a shortcut list of its PDFs below the
      // search box, so the user can pick a book without typing a search term.
      if (listing.folders.length === 0) void loadFolderFiles(listing.path);
    } catch (error) {
      if (id !== folderIdRef.current) return;
      setFoldersError(errorMessage(error));
      setFoldersStatus("error");
    }
  }, [loadFolderFiles]);

  useEffect(() => {
    if (!visible || foldersLoadedRef.current) return;
    foldersLoadedRef.current = true;
    void loadFolders("");
  }, [visible, loadFolders]);

  return {
    folderPath,
    folderParent,
    subfolders,
    foldersStatus,
    foldersError,
    folderFiles,
    folderFilesStatus,
    loadFolders,
  };
}
