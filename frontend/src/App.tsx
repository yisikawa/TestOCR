import { useCallback, useEffect, useState } from "react";
import { LibraryScreen } from "./components/LibraryScreen";
import { MenuDrawer } from "./components/MenuDrawer";
import { PlayerScreen } from "./components/PlayerScreen";
import { usePlayer } from "./hooks/usePlayer";
import { useSettings } from "./hooks/useSettings";
import { fetchBook } from "./lib/api";
import { loadProgress, saveProgress, takeLegacyProgress } from "./lib/storage";
import type { BookInfo } from "./player";

export default function App() {
  const [book, setBook] = useState<BookInfo | null>(null);
  const [view, setView] = useState<"player" | "library">("player");
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settings, updateSettings] = useSettings();
  const controller = usePlayer(book, { autoAdvance: settings.autoAdvance });

  const loadBook = useCallback(async () => {
    setError(null);
    try {
      const info = await fetchBook();
      if (info.slug) {
        const legacy = takeLegacyProgress();
        if (legacy && !loadProgress(info.slug)) saveProgress(info.slug, legacy);
      }
      setBook(info);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void loadBook();
  }, [loadBook]);

  const onSelect = (info: BookInfo) => {
    setBook(info);
    setView("player");
  };

  return (
    <main>
      {book ? (
        <>
          {/* Both screens stay mounted so the audio element and the search state survive switching. */}
          <div className={view === "player" ? undefined : "hidden"}>
            <PlayerScreen
              book={book}
              controller={controller}
              settings={settings}
              onOpenMenu={() => setMenuOpen(true)}
            />
          </div>
          <div className={view === "library" ? undefined : "hidden"}>
            <LibraryScreen
              onSelect={onSelect}
              onBack={() => setView("player")}
              currentSlug={book.slug}
              currentPath={book.path}
              visible={view === "library"}
            />
          </div>
        </>
      ) : error ? (
        <div className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col items-center justify-center gap-3 p-4">
          <p role="alert" className="text-sm text-red-300">
            {error}
          </p>
          <button
            type="button"
            onClick={() => void loadBook()}
            className="min-h-11 rounded-lg bg-slate-700 px-4 font-medium text-slate-50 transition active:bg-slate-600"
          >
            再試行
          </button>
        </div>
      ) : (
        <p>読み込み中…</p>
      )}
      <MenuDrawer
        open={menuOpen}
        settings={settings}
        onChange={updateSettings}
        book={book}
        current={controller.current}
        totalPages={book?.totalPages ?? 0}
        onSelectBook={() => {
          setMenuOpen(false);
          setView("library");
        }}
        onClose={() => setMenuOpen(false)}
      />
    </main>
  );
}
