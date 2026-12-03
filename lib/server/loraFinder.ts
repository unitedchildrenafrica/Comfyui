import { civitaiType, parseModelLink, sanitizeModelFilename } from "../modelLinks";
import { loraSearchQueries, sameFile } from "../loraSearch";
import { matchLoraFiles } from "../animate";
import { civitaiApi, resolveLink, type ResolvedFile } from "./downloads";

export interface LoraWanted {
  name: string;
  side: "high" | "low";
}
export interface LoraFound {
  name: string;
  file: (ResolvedFile & { title: string }) | null;
  /** woher: „link“ = unter dem Link, „search“ = per Civitai-Suche gefunden */
  via?: "link" | "search" | "guess";
  error?: string;
}

interface CivModel {
  id: number;
  name: string;
  type: string;
  modelVersions: { id: number; name: string; baseModel: string; files?: { name: string; type: string; sizeKB: number; primary?: boolean; downloadUrl: string }[] }[];
}

type Cand = ResolvedFile & { title: string; wan: boolean };

function filesOf(m: CivModel, host = "civitai.com"): Cand[] {
  return m.modelVersions.flatMap((v) =>
    (v.files ?? []).map((f) => ({
      url: f.downloadUrl.replace(/^https:\/\/[^/]+/, `https://${host}`),
      filename: sanitizeModelFilename(f.name) ?? f.name,
      sizeBytes: Math.round(f.sizeKB * 1024),
      type: civitaiType(m.type, f.type, v.baseModel),
      label: v.name,
      primary: !!f.primary,
      title: `${m.name} – ${v.name}`,
      wan: /wan/i.test(v.baseModel ?? ""),
    })),
  );
}

/** Alle Dateien hinter einem Link: bei Civitai über alle Versionen des Modells (High/Low liegen oft getrennt). */
async function linkCandidates(url: string): Promise<Cand[]> {
  const link = parseModelLink(url);
  if (!link) throw new Error(`Link nicht erkannt („${url.slice(0, 80)}“)`);
  if (link.kind === "civitai") {
    let modelId = link.modelId;
    if (!modelId && link.versionId) {
      const v = await civitaiApi<{ modelId: number }>(link.host, `/api/v1/model-versions/${link.versionId}`).catch(() => null);
      modelId = v?.modelId;
    }
    if (modelId) {
      const m = await civitaiApi<CivModel>(link.host, `/api/v1/models/${modelId}`).catch(() => null);
      if (m) return filesOf(m, link.host);
    }
  }
  const r = await resolveLink(url);
  return r.files.map((f) => ({ ...f, title: r.title, wan: true }));
}

const searchCache = new Map<string, Promise<Cand[]>>();
function searchCivitai(query: string): Promise<Cand[]> {
  let p = searchCache.get(query);
  if (!p) {
    const qs = new URLSearchParams({ query, types: "LORA", nsfw: "true", limit: "30" });
    p = civitaiApi<{ items: CivModel[] }>("civitai.com", `/api/v1/models?${qs}`)
      .then((r) => r.items.flatMap((m) => filesOf(m)))
      .catch(() => []);
    searchCache.set(query, p);
    setTimeout(() => searchCache.delete(query), 10 * 60_000).unref?.();
  }
  return p;
}

/**
 * Sucht die LoRA-Dateien aus einer Vorlage: erst exakt unter dem Link (alle Versionen), dann per
 * Civitai-Suche nach dem Dateinamen, zuletzt per High/Low-Zuordnung unter dem Link.
 */
export async function findLoraFiles(url: string | undefined, wanted: LoraWanted[]): Promise<LoraFound[]> {
  let cands: Cand[] = [];
  let linkError: string | undefined;
  if (url) {
    try {
      cands = await linkCandidates(url);
    } catch (err) {
      linkError = err instanceof Error ? err.message : String(err);
    }
  }
  const strip = ({ wan: _w, ...f }: Cand) => f;
  const out: LoraFound[] = [];
  for (const w of wanted) {
    const exact = cands.find((c) => sameFile(c.filename, w.name));
    if (exact) {
      out.push({ name: w.name, file: strip(exact), via: "link" });
      continue;
    }
    let found: Cand | undefined;
    for (const q of loraSearchQueries(w.name)) {
      found = (await searchCivitai(q)).find((c) => sameFile(c.filename, w.name));
      if (found) break;
    }
    if (found) {
      out.push({ name: w.name, file: strip(found), via: "search" });
      continue;
    }
    // Name stimmt nirgends → unter dem Link nach High/Low raten (nur Wan-Versionen)
    const wan = cands.filter((c) => c.wan);
    const guess = matchLoraFiles([w], wan)[0].file;
    out.push(
      guess
        ? { name: w.name, file: strip(guess), via: "guess" }
        : { name: w.name, file: null, error: linkError ?? (url ? "weder unter dem Link noch per Civitai-Suche gefunden" : "ohne Link und per Civitai-Suche nicht gefunden") },
    );
  }
  return out;
}
