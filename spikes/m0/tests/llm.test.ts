import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildChaptersFromFormattedPages, formatPageWithOllama, formatPagesWithOllama, type FetchLike, type FormattedPage } from "../src/llm.js";
import type { PageContent } from "../src/text.js";

interface RecordedCall {
  url: string;
  body: Record<string, any>;
}

function ollamaResponseRaw(raw: string): Response {
  return new Response(JSON.stringify({ response: raw }), { status: 200, headers: { "Content-Type": "application/json" } });
}

function ollamaResponse(chapterTitle: string | null, text: string): Response {
  return ollamaResponseRaw(JSON.stringify({ chapterTitle, text }));
}

function fakeFetch(responses: Response[]): { fetchImpl: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, any> });
    const response = responses.shift();
    if (!response) throw new Error("unexpected ollama call");
    return response;
  };
  return { fetchImpl, calls };
}

function pageContent(pageNo: number, part: number, text: string): PageContent {
  return { pageNo, part, text, blocks: [], width: 0, height: 0, fromOcr: true };
}

describe("formatPageWithOllama", () => {
  it("sends the configured request and parses the JSON response", async () => {
    const { fetchImpl, calls } = fakeFetch([ollamaResponse("第一章", "整形済みの本文。")]);
    const config = loadConfig({ M0_OLLAMA_ENDPOINT: "http://127.0.0.1:11434/", M0_OLLAMA_MODEL: "qwen2.5:7b" });

    const result = await formatPageWithOllama(pageContent(5, 0, "原\n文"), config, fetchImpl);

    expect(result).toEqual({ pageNo: 5, chapterTitle: "第一章", text: "整形済みの本文。" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://127.0.0.1:11434/api/generate");
    expect(calls[0]?.body.model).toBe("qwen2.5:7b");
    expect(calls[0]?.body.stream).toBe(false);
    expect(calls[0]?.body.format).toBe("json");
    expect(calls[0]?.body.options).toEqual({ temperature: 0 });
    expect(calls[0]?.body.prompt).toContain("原\n文");
    expect(calls[0]?.body.prompt).toContain("JSON");
    expect(calls[0]?.body.prompt).toContain("chapterTitle");
  });

  it("treats a null chapter title as front matter", async () => {
    const { fetchImpl } = fakeFetch([ollamaResponse(null, "本文だけ。")]);
    const result = await formatPageWithOllama(pageContent(1, 0, "本文だけ。"), loadConfig({}), fetchImpl);
    expect(result.chapterTitle).toBeNull();
  });

  it("throws on a non-OK response", async () => {
    const { fetchImpl } = fakeFetch([new Response("model not found", { status: 404, statusText: "Not Found" })]);
    await expect(formatPageWithOllama(pageContent(1, 0, "本文"), loadConfig({}), fetchImpl)).rejects.toThrow(/HTTP 404/);
  });

  it("throws on invalid JSON in the response field", async () => {
    const { fetchImpl } = fakeFetch([ollamaResponseRaw("これは JSON ではない")]);
    await expect(formatPageWithOllama(pageContent(1, 0, "本文"), loadConfig({}), fetchImpl)).rejects.toThrow(/invalid JSON for page 1/);
  });

  it("throws when the parsed JSON lacks text", async () => {
    const { fetchImpl } = fakeFetch([ollamaResponseRaw(JSON.stringify({ chapterTitle: null }))]);
    await expect(formatPageWithOllama(pageContent(7, 0, "本文"), loadConfig({}), fetchImpl)).rejects.toThrow(/"text" string/);
  });
});

describe("formatPagesWithOllama", () => {
  it("groups parts by page number, sorts, and calls the model sequentially", async () => {
    const { fetchImpl, calls } = fakeFetch([
      ollamaResponse(null, "ページ1の整形結果。"),
      ollamaResponse("第二章", "ページ2の整形結果。"),
    ]);
    const contents = [
      pageContent(2, 1, "前半2"),
      pageContent(1, 0, "前半1"),
      pageContent(2, 0, "後半2"),
      pageContent(1, 1, "後半1"),
    ];

    const formatted = await formatPagesWithOllama(contents, loadConfig({}), fetchImpl);

    expect(formatted).toEqual([
      { pageNo: 1, chapterTitle: null, text: "ページ1の整形結果。" },
      { pageNo: 2, chapterTitle: "第二章", text: "ページ2の整形結果。" },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.body.prompt).toContain("前半1\n後半1");
    expect(calls[0]?.body.prompt).not.toContain("前半2");
    expect(calls[1]?.body.prompt).toContain("後半2\n前半2");
  });

  it("returns an empty list for no pages", async () => {
    const { fetchImpl, calls } = fakeFetch([]);
    expect(await formatPagesWithOllama([], loadConfig({}), fetchImpl)).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe("buildChaptersFromFormattedPages", () => {
  const pages: FormattedPage[] = [
    { pageNo: 1, chapterTitle: null, text: "まえがき1。" },
    { pageNo: 2, chapterTitle: null, text: "まえがき2。" },
    { pageNo: 3, chapterTitle: "第一章", text: "一章の本文。続き。" },
    { pageNo: 4, chapterTitle: "第一章", text: "柱のページ。本文。" },
    { pageNo: 5, chapterTitle: null, text: "一章の続き。" },
    { pageNo: 6, chapterTitle: "第二章", text: "二章の本文。" },
  ];

  it("groups front matter, titled chapters, and running headers", () => {
    const chapters = buildChaptersFromFormattedPages(pages, "ja");
    expect(chapters.map((chapter) => [chapter.idx, chapter.title, chapter.startPage, chapter.endPage])).toEqual([
      [0, "本文", 1, 2],
      [1, "第一章", 3, 5],
      [2, "第二章", 6, 6],
    ]);
    expect(chapters[1]?.text).toBe("一章の本文。続き。\n\n柱のページ。本文。\n\n一章の続き。");
    expect(chapters[1]?.sentences.length).toBeGreaterThan(0);
    expect(chapters[1]?.sentences.every((sentence) => sentence.language === "ja")).toBe(true);
  });

  it("keeps pages with the same title in one chapter when the title repeats", () => {
    const chapters = buildChaptersFromFormattedPages([
      { pageNo: 1, chapterTitle: "序章", text: "はじまり。" },
      { pageNo: 2, chapterTitle: null, text: "つづき。" },
      { pageNo: 3, chapterTitle: "序章", text: "柱だけ。" },
    ], "ja");
    expect(chapters.map((chapter) => [chapter.title, chapter.startPage, chapter.endPage])).toEqual([["序章", 1, 3]]);
  });

  it("returns no chapters for no pages", () => {
    expect(buildChaptersFromFormattedPages([], "ja")).toEqual([]);
  });
});
