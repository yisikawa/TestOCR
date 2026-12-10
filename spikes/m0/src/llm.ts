import type { M0Config } from "./config.js";
import { buildSentences, type Chapter, type PageContent } from "./text.js";

export interface FormattedPage {
  pageNo: number;
  chapterTitle: string | null;
  text: string;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const PROMPT_INSTRUCTIONS = `あなたは日本語の書籍 PDF から抽出されたテキストを整える編集者です。次のルールに従ってください。

1. 不自然な改行（1文字ごとの改行や途中で折り返された行）を結合し、読みやすい文章にしてください。
2. 文脈から判断できる文字抽出の誤りを修正してください。例: 文脈上「Al」が「AI」である場合は「AI」に直す。文字化けしている文字も同様に修正してください。
3. 要約・言い換え・内容の追加や削除は絶対にしないでください。表記の整形と明らかな誤字の修正だけを行い、内容は変えないでください。
4. このページが新しい章の冒頭である場合、その章のタイトルを chapterTitle に入れてください。ページに現在の章名を繰り返す柱（running header）しかない場合、または章の冒頭でない場合は chapterTitle を null にしてください。
5. 出力は次の形式の JSON のみとし、説明やコードブロックを付けないでください: {"chapterTitle": string | null, "text": string}`;

function buildPrompt(text: string): string {
  return `${PROMPT_INSTRUCTIONS}\n\n--- ページ本文 ---\n${text}`;
}

function parseFormattedPage(pageNo: number, raw: string): FormattedPage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`ollama returned invalid JSON for page ${pageNo}: ${raw.slice(0, 200)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`ollama JSON for page ${pageNo} is not an object`);
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.text !== "string") throw new Error(`ollama JSON for page ${pageNo} is missing a "text" string`);
  const chapterTitle = record.chapterTitle;
  if (chapterTitle !== null && chapterTitle !== undefined && typeof chapterTitle !== "string") {
    throw new Error(`ollama JSON for page ${pageNo} has an invalid "chapterTitle"`);
  }
  const trimmedTitle = typeof chapterTitle === "string" ? chapterTitle.trim() : "";
  return { pageNo, chapterTitle: trimmedTitle === "" ? null : trimmedTitle, text: record.text.trim() };
}

export async function formatPageWithOllama(page: PageContent, config: M0Config, fetchImpl: FetchLike = fetch): Promise<FormattedPage> {
  const endpoint = config.ollamaEndpoint.replace(/\/+$/, "");
  const response = await fetchImpl(`${endpoint}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: config.ollamaModel,
      prompt: buildPrompt(page.text),
      stream: false,
      format: "json",
      options: { temperature: 0 },
    }),
    signal: AbortSignal.timeout(config.ollamaTimeoutMs),
  });
  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.text()).trim().slice(0, 200);
    } catch {
      detail = "";
    }
    throw new Error(`ollama request failed for page ${page.pageNo}: HTTP ${response.status} ${response.statusText}${detail ? `: ${detail}` : ""}`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`ollama returned a non-JSON response for page ${page.pageNo}`);
  }
  const raw = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>).response : undefined;
  if (typeof raw !== "string") throw new Error(`ollama response for page ${page.pageNo} is missing a "response" string`);
  return parseFormattedPage(page.pageNo, raw);
}

export async function formatPagesWithOllama(contents: PageContent[], config: M0Config, fetchImpl: FetchLike = fetch): Promise<FormattedPage[]> {
  const byPage = new Map<number, PageContent[]>();
  for (const content of contents) {
    const parts = byPage.get(content.pageNo) ?? [];
    parts.push(content);
    byPage.set(content.pageNo, parts);
  }
  const formatted: FormattedPage[] = [];
  for (const [pageNo, parts] of [...byPage.entries()].sort(([a], [b]) => a - b)) {
    const ordered = [...parts].sort((a, b) => a.part - b.part);
    formatted.push(await formatPageWithOllama({
      pageNo,
      part: 0,
      text: ordered.map((part) => part.text).join("\n"),
      blocks: [],
      width: ordered[0]?.width ?? 0,
      height: ordered[0]?.height ?? 0,
      fromOcr: ordered.some((part) => part.fromOcr),
    }, config, fetchImpl));
  }
  return formatted;
}

export function buildChaptersFromFormattedPages(pages: FormattedPage[], language: string): Chapter[] {
  const groups: Array<{ title: string; pages: FormattedPage[] }> = [];
  let current: { title: string; pages: FormattedPage[] } | null = null;
  for (const page of pages) {
    if (page.chapterTitle !== null) {
      if (current === null || current.title !== page.chapterTitle) {
        current = { title: page.chapterTitle, pages: [] };
        groups.push(current);
      }
    } else if (current === null) {
      current = { title: "本文", pages: [] };
      groups.push(current);
    }
    current.pages.push(page);
  }
  return groups.map((group, index) => {
    const text = group.pages.map((page) => page.text).join("\n\n").trim();
    return {
      idx: index,
      title: group.title,
      startPage: group.pages[0]!.pageNo,
      endPage: group.pages[group.pages.length - 1]!.pageNo,
      text,
      sentences: buildSentences(text, language),
    };
  });
}
