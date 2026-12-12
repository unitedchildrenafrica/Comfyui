// Embeddings (Textual Inversion) brauchen in ComfyUI keinen eigenen Node: Sie stehen als
// „embedding:name“ im Prompt. Die App bietet sie zum Antippen an und trägt sie ein bzw. aus.

export const embeddingToken = (name: string) => `embedding:${name}`;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** „embedding:name“, auch mit Endung, Gewicht („embedding:name:1.2“) oder in Klammern „(embedding:name:1.2)“ */
function tokenPattern(name: string): string {
  // danach darf der Name nicht weitergehen (EasyNegative ≠ EasyNegativeV2, bad-hands ≠ bad-hands-5)
  const core = `embedding:${esc(name)}(?:\\.(?:safetensors|pt|bin))?(?![\\w\\-/\\\\])(?::\\d+(?:\\.\\d+)?)?`;
  return `(?:\\(${core}\\)|${core})`;
}

export function hasEmbedding(text: string, name: string): boolean {
  return new RegExp(tokenPattern(name), "i").test(text);
}

/** Namen aus der Liste, die im Text vorkommen */
export function usedEmbeddings(text: string, available: string[]): string[] {
  return available.filter((n) => hasEmbedding(text, n));
}

/** Am Ende anhängen (mit Komma getrennt) */
export function addEmbedding(text: string, name: string): string {
  if (hasEmbedding(text, name)) return text;
  const t = text.trimEnd().replace(/,$/, "").trimEnd();
  return t ? `${t}, ${embeddingToken(name)}` : embeddingToken(name);
}

/** Alle Vorkommen entfernen, samt dem Komma davor bzw. dahinter */
export function removeEmbedding(text: string, name: string): string {
  const re = new RegExp(`([ \\t]*,[ \\t]*)?${tokenPattern(name)}([ \\t]*,[ \\t]*)?`, "gi");
  return text.replace(re, (_m, before?: string, after?: string) => (before && after ? ", " : "")).trim();
}

export function toggleEmbedding(text: string, name: string): string {
  return hasEmbedding(text, name) ? removeEmbedding(text, name) : addEmbedding(text, name);
}

/** Antwort von ComfyUI GET /embeddings säubern: Namen ohne Endung, „/“ als Trenner, sortiert */
export function cleanEmbeddingList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names = raw
    .filter((x): x is string => typeof x === "string" && !!x.trim())
    .map((x) => x.trim().replace(/\\/g, "/").replace(/\.(safetensors|pt|bin)$/i, ""));
  return [...new Set(names)].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}
