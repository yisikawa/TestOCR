import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import type { M0Config } from "./config.js";

const execFileAsync = promisify(execFile);

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export type Runner = (cmd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

export const defaultRunner: Runner = async (cmd, args) => {
  const result = await execFileAsync(cmd, args, { encoding: "utf8", windowsHide: true });
  return { stdout: result.stdout, stderr: result.stderr };
};

export async function runDoctor(
  config: M0Config,
  runner: Runner = defaultRunner,
  fetchImpl: typeof fetch = fetch
): Promise<Check[]> {
  const checks: Check[] = [];
  const tools: ReadonlyArray<{ name: string; args: string[] }> = [
    { name: "rclone", args: ["--version"] },
    { name: "ffmpeg", args: ["-version"] },
    { name: "ffprobe", args: ["-version"] },
  ];
  for (const tool of tools) {
    try {
      const result = await runner(tool.name, tool.args);
      checks.push({ name: tool.name, ok: true, detail: result.stdout.split("\n")[0] ?? "" });
    } catch (error) {
      checks.push({ name: tool.name, ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }
  checks.push({
    name: "credentials",
    ok: Boolean(config.googleCredentials && existsSync(config.googleCredentials)),
    detail: config.googleCredentials ?? "GOOGLE_APPLICATION_CREDENTIALS is not set",
  });
  checks.push({
    name: "documentai",
    ok: Boolean(config.docaiProject && config.docaiLocation && config.docaiProcessorId),
    detail: `${config.docaiProject || "-"}/${config.docaiLocation || "-"}/${config.docaiProcessorId || "-"}`,
  });
  try {
    const response = await fetchImpl(`${config.gptSovitsEndpoint.replace(/\/+$/, "")}/docs`);
    checks.push({ name: "gpt-sovits", ok: response.ok, detail: `HTTP ${response.status}` });
  } catch (error) {
    checks.push({ name: "gpt-sovits", ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  return checks;
}
