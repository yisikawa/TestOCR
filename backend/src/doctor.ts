import { execFile } from "node:child_process";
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
  const result = await execFileAsync(cmd, args, { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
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
  try {
    const response = await fetchImpl(`${config.ollamaEndpoint.replace(/\/+$/, "")}/api/tags`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = (await response.json()) as { models?: Array<{ name?: string }> };
    const names = (payload.models ?? [])
      .map((model) => model.name)
      .filter((name): name is string => typeof name === "string");
    checks.push({ name: "ollama", ok: true, detail: `${names.length} model(s)` });
    const hasModel = names.some((name) => name === config.ocrModel || name.startsWith(`${config.ocrModel}:`));
    checks.push({ name: "ocr-model", ok: hasModel, detail: hasModel ? config.ocrModel : `${config.ocrModel} not found` });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    checks.push({ name: "ollama", ok: false, detail });
    checks.push({ name: "ocr-model", ok: false, detail: config.ocrModel });
  }
  try {
    const response = await fetchImpl(`${config.gptSovitsEndpoint.replace(/\/+$/, "")}/docs`);
    checks.push({ name: "gpt-sovits", ok: response.ok, detail: `HTTP ${response.status}` });
  } catch (error) {
    checks.push({ name: "gpt-sovits", ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  return checks;
}
