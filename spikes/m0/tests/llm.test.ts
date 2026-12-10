import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildPagesFromFormattedPages, formatPageWithOllama, formatPagesWithOllama, listOllamaModels, upsertTextPage, type FetchLike, type TextState } from "../src/llm.js";
import type { PageContent } from "../src/text.js";

interface RecordedCall {
  url: string;
  body: Record<string, any>;
}

function ollamaResponseRaw(raw: string): Response {
  return new Response(JSON.stringify({ response: raw }), { status: 200, headers: { "Content-Type": "application/json" } });
}

function ollamaResponse(text: string): Response {
  return ollamaResponseRaw(JSON.stringify({ text }));
}

function fakeFetch(responses: Response[]): { fetchImpl: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, body: typeof init.body === "string" ? JSON.parse(init.body) as Record<string, any> : {} });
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
  it("sends the configured request and parses the formatted page", async () => {
    const { fetchImpl, calls } = fakeFetch([ollamaResponse("整形済みの本文。")]);
    const config = loadConfig({ M0_OLLAMA_ENDPOINT: "http://127.0.0.1:11434/", M0_OLLAMA_MODEL: "qwen2.5:7b" });

    const result = await formatPageWithOllama(pageContent(5, 0, "原\n文"), config, fetchImpl);

    expect(result).toEqual({ pageNo: 5, text: "整形済みの本文。" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://127.0.0.1:11434/api/generate");
    expect(calls[0]?.body.model).toBe("qwen2.5:7b");
    expect(calls[0]?.body.stream).toBe(false);
    expect(calls[0]?.body.format).toBe("json");
    expect(calls[0]?.body.options).toEqual({ temperature: 0 });
    expect(calls[0]?.body.prompt).toContain("原\n文");
    expect(calls[0]?.body.prompt).toContain("JSON");
    expect(calls[0]?.body.prompt).not.toContain("chapterTitle");
  });

  it("instructs the model to keep Japanese Japanese and English English", async () => {
    const { fetchImpl, calls } = fakeFetch([ollamaResponse("本文。")]);

    await formatPageWithOllama(pageContent(1, 0, "本文"), loadConfig({}), fetchImpl);

    const prompt = calls[0]?.body.prompt as string;
    expect(prompt).toContain("日本語の文は日本語");
    expect(prompt).toContain("英語の文は英語");
    expect(prompt).toContain("中国語");
    expect(prompt).toContain("簡体字");
    expect(prompt).toContain("「テーマ」を「tema」にしない");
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
    const { fetchImpl } = fakeFetch([ollamaResponseRaw(JSON.stringify({ text: 42 }))]);
    await expect(formatPageWithOllama(pageContent(7, 0, "本文"), loadConfig({}), fetchImpl)).rejects.toThrow(/"text" string/);
  });
});

describe("formatPagesWithOllama", () => {
  it("groups parts by page number, sorts, and calls the model sequentially", async () => {
    const { fetchImpl, calls } = fakeFetch([
      ollamaResponse("ページ1の整形結果。"),
      ollamaResponse("ページ2の整形結果。"),
    ]);
    const contents = [
      pageContent(2, 1, "前半2"),
      pageContent(1, 0, "前半1"),
      pageContent(2, 0, "後半2"),
      pageContent(1, 1, "後半1"),
    ];

    const formatted = await formatPagesWithOllama(contents, loadConfig({}), fetchImpl);

    expect(formatted).toEqual([
      { pageNo: 1, text: "ページ1の整形結果。" },
      { pageNo: 2, text: "ページ2の整形結果。" },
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

describe("listOllamaModels", () => {
  it("returns sorted chat model names and excludes embedding models", async () => {
    const { fetchImpl, calls } = fakeFetch([
      new Response(JSON.stringify({ models: [{ name: "qwen2.5:7b" }, { name: "nomic-embed-text:latest" }, { name: "llama3.1:8b" }] }), { status: 200 }),
    ]);

    const models = await listOllamaModels(loadConfig({}), fetchImpl);

    expect(models).toEqual(["llama3.1:8b", "qwen2.5:7b"]);
    expect(calls[0]?.url).toBe("http://127.0.0.1:11434/api/tags");
  });

  it("throws on a non-OK tags response", async () => {
    const { fetchImpl } = fakeFetch([new Response("down", { status: 502, statusText: "Bad Gateway" })]);
    await expect(listOllamaModels(loadConfig({}), fetchImpl)).rejects.toThrow(/HTTP 502/);
  });

  it("throws when the tags response lacks a models array", async () => {
    const { fetchImpl } = fakeFetch([new Response(JSON.stringify({ models: "nope" }), { status: 200 })]);
    await expect(listOllamaModels(loadConfig({}), fetchImpl)).rejects.toThrow(/missing a "models" array/);
  });
});

describe("buildPagesFromFormattedPages", () => {
  it("builds page entries with their own sentences", () => {
    const pages = buildPagesFromFormattedPages([
      { pageNo: 1, text: "一文目。二文目。" },
      { pageNo: 2, text: "English sentence. Another one." },
    ], "ja");

    expect(pages.map((page) => [page.pageNo, page.text, page.sentences.length])).toEqual([
      [1, "一文目。二文目。", 2],
      [2, "English sentence. Another one.", 2],
    ]);
    expect(pages[0]?.sentences.every((sentence) => sentence.language === "ja")).toBe(true);
    expect(pages[1]?.sentences.every((sentence) => sentence.language === "en")).toBe(true);
  });

  it("returns no pages for no formatted pages", () => {
    expect(buildPagesFromFormattedPages([], "ja")).toEqual([]);
  });
});

describe("upsertTextPage", () => {
  it("inserts and replaces pages in page order", () => {
    const state: TextState = {
      title: "本",
      totalPages: 5,
      pages: [
        { pageNo: 1, text: "一", sentences: [] },
        { pageNo: 3, text: "三", sentences: [] },
      ],
    };

    const inserted = upsertTextPage(state, { pageNo: 2, text: "二", sentences: [] });
    expect(inserted.pages.map((page) => [page.pageNo, page.text])).toEqual([[1, "一"], [2, "二"], [3, "三"]]);

    const replaced = upsertTextPage(inserted, { pageNo: 1, text: "新しい一", sentences: [] });
    expect(replaced.pages.map((page) => [page.pageNo, page.text])).toEqual([[1, "新しい一"], [2, "二"], [3, "三"]]);
    expect(state.pages).toHaveLength(2);
  });
});
