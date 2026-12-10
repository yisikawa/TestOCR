import { loadConfig } from "./config.js";
import { runDoctor } from "./doctor.js";

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command !== "doctor") {
    console.error("usage: tsx src/cli.ts doctor");
    process.exitCode = 1;
    return;
  }
  const config = loadConfig();
  const checks = await runDoctor(config);
  for (const check of checks) {
    console.log(`${check.ok ? "OK   " : "FAIL "} ${check.name}: ${check.detail}`);
  }
}

await main();
