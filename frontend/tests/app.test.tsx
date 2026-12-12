// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";

vi.mock("../src/lib/api", () => ({
  fetchBook: vi.fn(async () => ({ slug: "b1", title: "本", totalPages: 10 })),
  fetchDriveFolders: vi.fn(async () => ({ path: "", parent: null, folders: [] })),
  fetchFolderPdfs: vi.fn(async () => []),
  preparePage: vi.fn(async () => ({
    pageNo: 1,
    audioUrl: "/audio/1.mp3",
    durationMs: 0,
    sentences: [],
    images: [],
  })),
}));

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("App", () => {
  it("renders the book title and the menu button", async () => {
    render(<App />);
    expect(await screen.findByText("本")).toBeTruthy();
    expect(screen.getByRole("button", { name: "メニュー" })).toBeTruthy();
  });
});
