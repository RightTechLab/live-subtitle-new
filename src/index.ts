import { runFixture } from "./fixture.ts";
import { createHub } from "./hub.ts";
import { readMode, selectEngine } from "./engines/index.ts";

const hub = createHub();
const mode = readMode(process.env);
const host = process.env.HOST?.trim() || "127.0.0.1";
const port = Number(process.env.PORT ?? 8787);

let stopFixture: (() => void) | undefined;

async function shutdown(code: number): Promise<never> {
  stopFixture?.();
  await hub.close();
  process.exit(code);
}

process.on("SIGINT", () => {
  void shutdown(0);
});
process.on("SIGTERM", () => {
  void shutdown(0);
});

async function main(): Promise<void> {
  if (mode.kind === "fixture") {
    hub.phase("fixture");
    stopFixture = runFixture((utterance) => hub.commit(utterance));
    await hub.listen(port, host);
    console.log(`fixture hub on http://${host}:${port}`);
    console.log(`  EN board  http://${host}:${port}/board?lang=en`);
    console.log(`  TH board  http://${host}:${port}/board?lang=th`);
    return;
  }

  const engine = selectEngine(mode.id);
  try {
    await engine.start((utterance) => hub.commit(utterance));
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }

  hub.phase("live");
  await hub.listen(port, host);
  console.log(`${mode.id} hub on http://${host}:${port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
