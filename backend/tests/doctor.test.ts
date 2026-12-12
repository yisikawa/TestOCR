import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { runDoctor } from "../src/doctor.js";

describe("runDoctor", () => {
  it("reports tools and the OCR model", async () => {
    const config = loadConfig({ M0_OCR_MODEL: "glm-ocr" });
    const checks = await runDoctor(
      config,
      async (cmd) => {
        if (cmd === "rclone") return { stdout: "rclone v1.73.1", stderr: "" };
        throw new Error(`${cmd} not found`);
      },
      async (input) => {
        if (String(input).endsWith("/api/tags")) {
          return { ok: true, status: 200, json: async () => ({ models: [{ name: "glm-ocr:latest" }, { name: "qwen2.5:14b" }] }) } as Response;
        }
        return { ok: false, status: 503 } as Response;
      },
    );
    expect(checks.find((check) => check.name === "rclone")?.ok).toBe(true);
    expect(checks.find((check) => check.name === "ffmpeg")?.ok).toBe(false);
    expect(checks.find((check) => check.name === "ollama")?.ok).toBe(true);
    expect(checks.find((check) => check.name === "ocr-model")?.ok).toBe(true);
    expect(checks.find((check) => check.name === "ocr-model")?.detail).toContain("glm-ocr");
    expect(checks.find((check) => check.name === "gpt-sovits")?.ok).toBe(false);
  });

  it("reports ollama and ocr-model as NG when the tags request fails", async () => {
    const config = loadConfig({ M0_OCR_MODEL: "glm-ocr" });
    const checks = await runDoctor(
      config,
      async () => ({ stdout: "tool version", stderr: "" }),
      async (input) => {
        if (String(input).endsWith("/api/tags")) throw new Error("ollama down");
        return { ok: true, status: 200 } as Response;
      },
    );
    expect(checks.find((check) => check.name === "ollama")?.ok).toBe(false);
    expect(checks.find((check) => check.name === "ocr-model")?.ok).toBe(false);
    expect(checks.find((check) => check.name === "rclone")?.ok).toBe(true);
    expect(checks.find((check) => check.name === "gpt-sovits")?.ok).toBe(true);
  });
});
