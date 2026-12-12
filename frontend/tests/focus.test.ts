// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { getFocusable, trapTab } from "../src/lib/focus";

afterEach(() => {
  document.body.innerHTML = "";
});

function setup() {
  document.body.innerHTML = `
    <button id="outside">outside</button>
    <div id="container">
      <button id="first">first</button>
      <button id="last">last</button>
    </div>
  `;
  return {
    container: document.getElementById("container") as HTMLElement,
    outside: document.getElementById("outside") as HTMLButtonElement,
    first: document.getElementById("first") as HTMLButtonElement,
    last: document.getElementById("last") as HTMLButtonElement,
  };
}

function tab(shiftKey = false): KeyboardEvent {
  return new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true });
}

describe("focus", () => {
  it("lists focusable elements inside a container", () => {
    const { container } = setup();
    expect(getFocusable(container).map((element) => element.id)).toEqual(["first", "last"]);
  });

  it("wraps Tab from the last element to the first", () => {
    const { container, last, first } = setup();
    last.focus();
    const event = tab();
    expect(trapTab(event, container)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
  });

  it("wraps Shift+Tab from the first element to the last", () => {
    const { container, first, last } = setup();
    first.focus();
    expect(trapTab(tab(true), container)).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it("pulls focus inside when it is outside the container", () => {
    const { container, outside, first } = setup();
    outside.focus();
    expect(trapTab(tab(), container)).toBe(true);
    expect(document.activeElement).toBe(first);
  });

  it("leaves Tab alone when focus moves between inner elements", () => {
    const { container, first } = setup();
    first.focus();
    expect(trapTab(tab(), container)).toBe(false);
    expect(document.activeElement).toBe(first);
  });

  it("focuses the container when it has no focusable children", () => {
    document.body.innerHTML = '<div id="empty" tabindex="-1"></div>';
    const empty = document.getElementById("empty") as HTMLElement;
    expect(trapTab(tab(), empty)).toBe(true);
    expect(document.activeElement).toBe(empty);
  });
});
