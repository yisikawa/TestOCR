import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { runDoctor } from "../src/doctor.js";

describe("runDoctor", () => {
  it("reports tools and GPT-SoVITS availability", async () => {
    const config = loadConfig({ M0_DOCAI_PROJECT: "p", M0_DOCAI_LOCATION: "us", M0_DOCAI_PROCESSOR_ID: "x" });
    const checks = await runDoctor(
      config,
      async (cmd) => {
        if (cmd === "rclone") return { stdout: "rclone v1.73.1", stderr: "" };
        throw new Error(`${cmd} not found`);
      },
      async () => ({ ok: false, status: 503 }) as Response
    );
    expect(checks.find((check) => check.name === "rclone")?.ok).toBe(true);
    expect(checks.find((check) => check.name === "ffmpeg")?.ok).toBe(false);
    expect(checks.find((check) => check.name === "gpt-sovits")?.ok).toBe(false);
  });
});
