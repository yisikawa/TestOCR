import { useEffect, useState } from "react";
import { PlayerScreen } from "./components/PlayerScreen";
import { usePlayer } from "./hooks/usePlayer";
import { useSettings } from "./hooks/useSettings";
import { fetchBook } from "./lib/api";
import type { BookInfo } from "./player";

export default function App() {
  const [book, setBook] = useState<BookInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings] = useSettings();
  const controller = usePlayer(book, { autoAdvance: settings.autoAdvance });

  useEffect(() => {
    fetchBook()
      .then(setBook)
      .catch((e) => setError(String(e)));
  }, []);

  return (
    <main>
      {book ? (
        <PlayerScreen book={book} controller={controller} onOpenMenu={() => {}} />
      ) : (
        <p>{error ?? "読み込み中…"}</p>
      )}
    </main>
  );
}
