import { describe, expect, it } from "vitest";
import {
  clampPage,
  displayText,
  partLabel,
  partStartMs,
  partsInPage,
  shownPartForNav,
  stepTarget,
} from "../src/player";

const sentences = [
  { text: "a", startMs: 0, endMs: 1000, part: 0 },
  { text: "b", startMs: 1000, endMs: 2000, part: 0 },
  { text: "c", startMs: 2000, endMs: 3000, part: 1 },
];

describe("partsInPage", () => {
  it("returns unique parts in reading order", () => {
    expect(partsInPage(sentences)).toEqual([0, 1]);
  });

  it("ignores sentences without a part", () => {
    expect(partsInPage([{ text: "x", startMs: 0, endMs: 1 }])).toEqual([]);
  });
});

describe("partStartMs", () => {
  it("returns the first start time of the part", () => {
    expect(partStartMs(sentences, 1)).toBe(2000);
  });

  it("returns null for an unknown part", () => {
    expect(partStartMs(sentences, 2)).toBeNull();
  });
});

describe("shownPartForNav", () => {
  it("keeps a valid shown part", () => {
    expect(shownPartForNav([0, 1], 1)).toBe(1);
  });

  it("falls back to the first part", () => {
    expect(shownPartForNav([0, 1], -1)).toBe(0);
    expect(shownPartForNav([], -1)).toBe(0);
  });
});

describe("stepTarget", () => {
  it("moves to the next half within the page", () => {
    expect(stepTarget(sentences, 0, 1)).toEqual({ kind: "part", part: 1 });
  });

  it("moves to the previous half within the page", () => {
    expect(stepTarget(sentences, 1, -1)).toEqual({ kind: "part", part: 0 });
  });

  it("moves to the next page after the last half", () => {
    expect(stepTarget(sentences, 1, 1)).toEqual({ kind: "page", direction: 1 });
  });

  it("moves to the previous page before the first half", () => {
    expect(stepTarget(sentences, 0, -1)).toEqual({ kind: "page", direction: -1 });
  });

  it("uses page navigation when parts are unknown", () => {
    expect(stepTarget([{ text: "x", startMs: 0, endMs: 1 }], -1, 1)).toEqual({
      kind: "page",
      direction: 1,
    });
  });
});

describe("clampPage", () => {
  it("clamps to the available page range", () => {
    expect(clampPage(0, 10)).toBe(1);
    expect(clampPage(11, 10)).toBe(10);
    expect(clampPage(5, 10)).toBe(5);
    expect(clampPage(5, 0)).toBe(1);
  });
});

describe("displayText", () => {
  it("joins vertical one-character lines", () => {
    expect(displayText("あ\nい\nう\n")).toBe("あいう");
  });

  it("collapses normal line breaks into spaces", () => {
    expect(displayText("一行目\n二行目\n三行目です。")).toBe("一行目 二行目 三行目です。");
  });
});

describe("partLabel", () => {
  it("shows the half position when the page is loaded", () => {
    expect(partLabel(sentences, 0, 3, 3)).toBe("（1/2）");
    expect(partLabel(sentences, 1, 3, 3)).toBe("（2/2）");
  });

  it("hides the label while another page is preparing", () => {
    expect(partLabel(sentences, 0, 3, 4)).toBe("");
  });

  it("hides the label for single-part pages", () => {
    expect(partLabel([{ text: "x", startMs: 0, endMs: 1, part: 0 }], 0, 1, 1)).toBe("");
  });
});
