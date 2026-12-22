import { h3PromptText } from "./builders/h3";
import type { AnimateSettings } from "./animate";
import type { H3Settings, ImageSettings, JobRecord } from "./types";

// Prompts eines Galerie-Ordners als Text – im selben Format, in dem Batch-Prompts eingefügt werden
// (positive: / negative: / name:, Blöcke durch --- getrennt). Zum Kopieren, z. B. um einem Chat den
// Stil eines Sets wieder zu zeigen.

/** Prompt eines Jobs als Textblock – null, wenn nichts gespeichert ist */
export function jobPromptBlock(job: JobRecord): { text: string; same: string } | null {
  if (job.generator === "h3" || job.generator === "wan") {
    const prompt = (job.generator === "h3" ? h3PromptText(job.settings as H3Settings) : String((job.settings as AnimateSettings).prompt ?? "")).trim();
    if (!prompt) return null;
    return { text: `name: ${job.label}\n${prompt}`, same: prompt };
  }
  const s = job.settings as ImageSettings;
  const positive = (job.prompt?.positive ?? s.positive ?? "").trim();
  if (!positive) return null;
  const negative = (job.prompt?.negative ?? s.negative ?? "").trim();
  const name = (job.prompt?.name ?? job.label ?? "").trim();
  return { text: [`positive: ${positive}`, ...(negative ? [`negative: ${negative}`] : []), ...(name ? [`name: ${name}`] : [])].join("\n"), same: `${positive}\n${negative}` };
}

export interface PromptExport {
  text: string;
  /** Prompts im Text */
  count: number;
  /** derselbe Prompt mehrfach (z. B. neu generiert) – steht nur einmal im Text */
  duplicates: number;
  /** Jobs ohne gespeicherten Prompt */
  missing: number;
}

/** Jobs in der gewünschten Reihenfolge (null = zu diesem Bild ist nichts gespeichert) → ein Text */
export function exportPrompts(jobs: (JobRecord | null | undefined)[]): PromptExport {
  const blocks: string[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  let missing = 0;
  for (const job of jobs) {
    const block = job ? jobPromptBlock(job) : null;
    if (!block) missing++;
    else if (seen.has(block.same)) duplicates++;
    else {
      seen.add(block.same);
      blocks.push(block.text);
    }
  }
  return { text: blocks.join("\n---\n"), count: blocks.length, duplicates, missing };
}
