// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MenuDrawer } from "../src/components/MenuDrawer";
import { DEFAULT_SETTINGS } from "../src/lib/storage";

afterEach(cleanup);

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
