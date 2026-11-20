import type { FinalSink } from "./engine.ts";

/**
 * Rehearsal mode: boards stay blank until a live ENGINE is configured.
 * Demo loop copy was removed — it was showing up as fake captions.
 */
export function runFixture(_sink: FinalSink): () => void {
  return () => {};
}
