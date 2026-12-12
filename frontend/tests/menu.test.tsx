// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MenuDrawer, type MenuDrawerProps } from "../src/components/MenuDrawer";
import { DEFAULT_SETTINGS } from "../src/lib/storage";

afterEach(cleanup);

function renderOpenDrawer(overrides: Partial<MenuDrawerProps> = {}) {
  const onClose = vi.fn();
  const view = render(
    <MenuDrawer
      open
      settings={DEFAULT_SETTINGS}
      onChange={() => {}}
      book={{ title: "本", totalPages: 10 }}
      current={3}
      totalPages={10}
      onSelectBook={() => {}}
      onClose={onClose}
      {...overrides}
    />,
  );
  return { onClose, ...view };
}

function DrawerHarness() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        メニューを開く
      </button>
      <MenuDrawer
        open={open}
        settings={DEFAULT_SETTINGS}
        onChange={() => {}}
        book={{ title: "本", totalPages: 10 }}
        current={3}
        totalPages={10}
        onSelectBook={() => {}}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}

describe("MenuDrawer", () => {
  it("changes settings", () => {
    const onChange = vi.fn();
    render(
      <MenuDrawer open settings={DEFAULT_SETTINGS} onChange={onChange} book={{ title: "本", totalPages: 10 }} current={3} totalPages={10} onSelectBook={() => {}} onClose={() => {}} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "文字サイズ 大" }));
    expect(onChange).toHaveBeenCalledWith({ textSize: "lg" });
    fireEvent.click(screen.getByRole("switch", { name: "自動次ページ送り" }));
    expect(onChange).toHaveBeenCalledWith({ autoAdvance: false });
  });

  it("shows book information and closes", () => {
    const onClose = vi.fn();
    render(
      <MenuDrawer open settings={DEFAULT_SETTINGS} onChange={() => {}} book={{ slug: "b1", title: "本", totalPages: 10 }} current={3} totalPages={10} onSelectBook={() => {}} onClose={onClose} />,
    );
    expect(screen.getByText("本")).toBeTruthy();
    expect(screen.getByText("Page 3 / 10")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe("MenuDrawer focus management", () => {
  it("moves focus to the first control when opened", () => {
    renderOpenDrawer();
    const dialog = screen.getByRole("dialog", { name: "メニュー" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "本を選ぶ" }));
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("traps Tab and Shift+Tab inside the dialog", () => {
    renderOpenDrawer();
    const dialog = screen.getByRole("dialog", { name: "メニュー" });
    const first = screen.getByRole("button", { name: "本を選ぶ" });
    const last = screen.getByRole("button", { name: "閉じる" });

    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    first.focus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    dialog.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    dialog.focus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    const middle = screen.getByRole("switch", { name: "テキスト表示" });
    middle.focus();
    expect(fireEvent.keyDown(middle, { key: "Tab" })).toBe(true);
  });

  it("restores focus to the opener after closing", () => {
    render(<DrawerHarness />);
    const opener = screen.getByRole("button", { name: "メニューを開く" });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole("dialog", { name: "メニュー" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "本を選ぶ" }));

    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("closes on Escape and restores focus to the opener", () => {
    render(<DrawerHarness />);
    const opener = screen.getByRole("button", { name: "メニューを開く" });
    opener.focus();
    fireEvent.click(opener);

    fireEvent.keyDown(screen.getByRole("button", { name: "本を選ぶ" }), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
