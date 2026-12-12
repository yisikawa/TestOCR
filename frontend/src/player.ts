export interface BookInfo {
  slug?: string;
  path?: string;
  title: string;
  totalPages: number;
}

export interface PlayerSentence {
  text: string;
  startMs: number;
  endMs: number;
  part?: number;
}

export interface PlayerImage {
  part: number;
  url: string;
}

export interface PlayerPage {
  pageNo: number;
  audioUrl: string;
  durationMs: number;
  sentences: PlayerSentence[];
  images: PlayerImage[];
}

export function clampPage(page: number, totalPages: number): number {
  return Math.min(Math.max(Math.trunc(page), 1), Math.max(totalPages, 1));
}

export function displayText(text: string): string {
  const lines = (text.match(/\r?\n/g) || []).length;
  return lines > text.length * 0.3
    ? text.replace(/\r?\n+/g, "")
    : text.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
}

export function partsInPage(sentences: PlayerSentence[]): number[] {
  const parts: number[] = [];
  for (const item of sentences) {
    if (typeof item.part === "number" && !parts.includes(item.part)) parts.push(item.part);
  }
  return parts.sort((a, b) => a - b);
}

export function partStartMs(sentences: PlayerSentence[], part: number): number | null {
  const item = sentences.find((candidate) => candidate.part === part);
  return item ? item.startMs : null;
}

export function shownPartForNav(parts: number[], shownPart: number): number {
  if (shownPart >= 0 && parts.includes(shownPart)) return shownPart;
  return parts[0] ?? 0;
}

export type StepTarget =
  | { kind: "part"; part: number }
  | { kind: "page"; direction: 1 | -1 };

export function stepTarget(sentences: PlayerSentence[], shownPart: number, direction: 1 | -1): StepTarget {
  const parts = partsInPage(sentences);
  const index = parts.indexOf(shownPartForNav(parts, shownPart));
  const targetIndex = index + direction;
  if (parts.length > 0 && targetIndex >= 0 && targetIndex < parts.length) {
    return { kind: "part", part: parts[targetIndex] };
  }
  return { kind: "page", direction };
}

export function initialPart(page: PlayerPage): number | undefined {
  return page.sentences[0]?.part ?? page.images[0]?.part;
}

export function partLabel(sentences: PlayerSentence[], shownPart: number, loadedPage: number, current: number): string {
  const parts = partsInPage(sentences);
  const index = parts.indexOf(shownPartForNav(parts, shownPart));
  return parts.length > 1 && index >= 0 && loadedPage === current
    ? `（${index + 1}/${parts.length}）`
    : "";
}
