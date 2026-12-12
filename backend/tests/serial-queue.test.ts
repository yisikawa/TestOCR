import { describe, expect, it } from "vitest";
import { createSerialQueue } from "../src/serial-queue.js";

describe("serial queue", () => {
  it("runs tasks in submission order", async () => {
    const queue = createSerialQueue();
    const seen: string[] = [];
    const first = queue.run(async () => {
      await Promise.resolve();
      seen.push("first");
      return 1;
    });
    const second = queue.run(async () => {
      seen.push("second");
      return 2;
    });

    await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
    expect(seen).toEqual(["first", "second"]);
  });

  it("continues after a rejected task", async () => {
    const queue = createSerialQueue();
    const failed = queue.run(async () => {
      throw new Error("boom");
    });
    const next = queue.run(async () => "ok");

    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
  });
});
