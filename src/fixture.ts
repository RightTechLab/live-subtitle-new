import type { FinalSink } from "./engine.ts";
import { utterance } from "./engine.ts";

const LINES = [
  {
    source: "en" as const,
    en: "Welcome to today's conference.",
    th: "ยินดีต้อนรับสู่การประชุมในวันนี้",
  },
  {
    source: "th" as const,
    en: "Please silence your phones.",
    th: "กรุณาปิดเสียงโทรศัพท์ของท่าน",
  },
  {
    source: "en" as const,
    en: "Our next speaker is ready.",
    th: "วิทยากรท่านถัดไปพร้อมแล้ว",
  },
  {
    source: "th" as const,
    en: "Translation boards show locked blocks only.",
    th: "กระดานแปลแสดงเฉพาะบล็อกที่ล็อกแล้วเท่านั้น",
  },
] as const;

const INTERVAL_MS = 2500;

export function runFixture(sink: FinalSink): () => void {
  let index = 0;
  const tick = () => {
    const line = LINES[index % LINES.length]!;
    index += 1;
    sink(utterance(line.source, { en: line.en, th: line.th }));
  };
  tick();
  const timer = setInterval(tick, INTERVAL_MS);
  return () => clearInterval(timer);
}
