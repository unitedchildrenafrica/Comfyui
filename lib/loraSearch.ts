// Suchbegriffe aus einem LoRA-Dateinamen ableiten, um die Datei auf Civitai zu finden,
// wenn der Link fehlt oder auf die falsche Version zeigt.

const NOISE = new Set([
  "wan", "wan2", "wan22", "wan21", "wan2.2", "wan2.1", "i2v", "t2v", "14b", "a14b", "i2va14b", "high", "low", "hi", "lo",
  "noise", "highnoise", "lownoise", "hn", "ln", "lora", "fixed", "final", "merged", "irl", "safetensors", "video",
]);

function words(filename: string, camel: boolean): string[] {
  let stem = filename.replace(/\.(safetensors|pt|ckpt|bin)$/i, "");
  if (camel) stem = stem.replace(/([a-z])([A-Z])/g, "$1 $2"); // SexyMove → Sexy Move
  return stem
    .replace(/([A-Za-z])V(\d+)$/g, "$1 V$2")
    .split(/[\s_\-.()[\]+]+/)
    .filter((w) => {
      const l = w.toLowerCase();
      if (!l || NOISE.has(l)) return false;
      if (/^\d+$/.test(l) || /^v\d+$/.test(l) || /^e\d+$/.test(l) || /^epoch\d*$/.test(l) || /^merged\d*$/.test(l)) return false;
      return l.length >= 2;
    });
}

/** Wenige Suchanfragen, von genau nach grob (höchstens 3). */
export function loraSearchQueries(filename: string): string[] {
  const w = words(filename, false);
  const c = words(filename, true);
  const out: string[] = [];
  const add = (q: string) => {
    q = q.trim();
    if (q.length >= 3 && !out.includes(q)) out.push(q);
  };
  if (w.length) {
    add(w.slice(0, 2).join(" "));
    add(w[0]);
  }
  if (c.length) add(c.slice(0, 2).join(" "));
  if (w.length > 2) add(w.slice(1, 3).join(" "));
  return out.slice(0, 3);
}

export const sameFile = (a: string, b: string) => a.toLowerCase().replace(/\s+/g, "_") === b.toLowerCase().replace(/\s+/g, "_");
