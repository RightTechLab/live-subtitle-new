import { createControl } from "./control.ts";
import { createHub } from "./hub.ts";
import { readMode } from "./engines/index.ts";
import { loadEnvFile } from "./load-env.ts";
import type { Hub } from "./hub.ts";

loadEnvFile();

const mode = readMode(process.env);
const host = process.env.HOST?.trim() || "127.0.0.1";
const port = Number(process.env.PORT ?? 8787);

let hubRef: Hub | undefined;
const control = createControl({
  getHub: () => {
    if (!hubRef) throw new Error("hub not ready");
    return hubRef;
  },
  mode,
});
const hub = createHub({ control });
hubRef = hub;

hub.phase("down");

let shuttingDown = false;

async function shutdown(code: number): Promise<void> {
  if (shuttingDown) {
    process.exit(code);
    return;
  }
  shuttingDown = true;
  try {
    await Promise.race([
      control.stop(),
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]);
  } catch {
    /* ignore */
  }
  try {
    await Promise.race([
      hub.close(),
      new Promise<void>((resolve) => setTimeout(resolve, 1000)),
    ]);
  } catch {
    /* ignore */
  }
  process.exit(code);
}

process.on("SIGINT", () => {
  void shutdown(0);
});
process.on("SIGTERM", () => {
  void shutdown(0);
});

async function main(): Promise<void> {
  await hub.listen(port, host);
  const engineLabel = mode.kind === "fixture" ? "fixture" : mode.id;
  console.log(`FOH desk  http://${host}:${port}/`);
  console.log(`  engine  ${engineLabel} (idle until Start)`);
  console.log(`  EN board  http://${host}:${port}/board?lang=en`);
  console.log(`  TH board  http://${host}:${port}/board?lang=th`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
