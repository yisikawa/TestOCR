import type { M0Config } from "./config.js";
import { buildSentences, type PageContent, type TextPage } from "./text.js";

export interface FormattedPage {
  pageNo: number;
  text: string;
}

export interface TextState {
  title: string;
  totalPages: number;
  pages: TextPage[];
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const PROMPT_INSTRUCTIONS = `あなたは書籍 PDF から抽出されたページテキストを整える編集者です。次のルールに従ってください。

1. 本文の言語を絶対に変えないでください。日本語の文は日本語（ひらがな・カタカナ・漢字）のまま、英語の文は英語のまま出力してください。翻訳や言語の切り替えは禁止です。日本語を中国語（簡体字・繁体字）に変換したり、中国語の語彙に置き換えたりしないでください。漢字は日本語の字体のままにし、簡体字にしないでください（例: 「大规模」ではなく「大規模」）。カタカナ語をローマ字や別の言語に置き換えないでください（例: 「テーマ」を「tema」にしない）。
2. 不自然な改行（1文字ごとの改行や途中で折り返された行）を結合し、読みやすい文章にしてください。
3. 文脈から判断できる文字抽出の誤りを、同じ言語の範囲内で修正してください。例: 文脈上「Al」が「AI」である場合は「AI」に直す。文字化けしている文字も同様に修正してください。ただし、修正を口実に語彙や言語を変えないでください。
4. 要約・言い換え・内容の追加や削除は絶対にしないでください。表記の整形と明らかな誤字の修正だけを行い、内容は変えないでください。
5. 出力は次の形式の JSON のみとし、説明やコードブロックを付けないでください: {"text": string}`;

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
  return { pageNo, text: record.text.trim() };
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

export async function listOllamaModels(config: M0Config, fetchImpl: FetchLike = fetch): Promise<string[]> {
  const endpoint = config.ollamaEndpoint.replace(/\/+$/, "");
  const response = await fetchImpl(`${endpoint}/api/tags`, {
    method: "GET",
    headers: { Accept: "application/json" },
    // Listing models is interactive; do not inherit the long generation timeout.
    signal: AbortSignal.timeout(Math.min(config.ollamaTimeoutMs, 15_000)),
  });
  if (!response.ok) throw new Error(`ollama tags request failed: HTTP ${response.status} ${response.statusText}`);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("ollama tags returned a non-JSON response");
  }
  const models = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>).models : undefined;
  if (!Array.isArray(models)) throw new Error('ollama tags response is missing a "models" array');
  const names = models
    .map((model) => (typeof model === "object" && model !== null && typeof (model as Record<string, unknown>).name === "string" ? (model as { name: string }).name : null))
    .filter((name): name is string => Boolean(name))
    // Embedding-only models cannot format text; keep them out of the player menu.
    .filter((name) => !/embed/i.test(name));
  return [...new Set(names)].sort();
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

export function buildPagesFromFormattedPages(pages: FormattedPage[], language: string): TextPage[] {
  return pages.map((page) => ({ pageNo: page.pageNo, text: page.text, sentences: buildSentences(page.text, language) }));
}

export function upsertTextPage(state: TextState, page: TextPage): TextState {
  const pages = state.pages.filter((item) => item.pageNo !== page.pageNo);
  pages.push(page);
  pages.sort((a, b) => a.pageNo - b.pageNo);
  return { ...state, pages };
}
