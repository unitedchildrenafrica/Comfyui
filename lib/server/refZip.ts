import { promises as fs } from "node:fs";
import path from "node:path";
import { type RefZipEntry, type RefZipScope, planRefZip } from "../refZip";
import { fetchFromPods } from "./comfy";
import { config } from "./config";
import { podFor, serverMode } from "./podLink";
import { refCopyPath, saveRefCopy } from "./refs";
import { getRefLibrary } from "./refLibrary";
import { listGroups } from "./refTabGroups";
import { getRefTabs } from "./refTabs";

/** Alle Ref-Dateien, die der Server aufbewahrt (DATA_DIR/refs, relativ, mit Unterordnern) */
async function listRefFiles(): Promise<string[]> {
  const root = path.resolve(config.dataPath("refs"));
  const out: string[] = [];
  const walk = async (dir: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs);
      else if (e.isFile()) out.push(path.relative(root, abs).split(path.sep).join("/"));
    }
  };
  await walk(root);
  return out.sort();
}

export interface RefZipFile {
  zipPath: string;
  /** Datei auf dem Server – oder Inhalt, wenn nur vom Pod geholt (Pod-Modus) */
  abs?: string;
  data?: Buffer;
  size: number;
}

/**
 * Was ins ZIP kommt. Liegt eine Ref nicht (mehr) auf dem Server, wird sie vom Pod geholt und im
 * Server-Modus gleich gesichert. missing = weder auf dem Server noch auf einem Pod.
 */
export async function collectRefZip(scope: RefZipScope): Promise<{ files: RefZipFile[]; missing: string[] }> {
  const [tabs, groups, allFiles, lib] = await Promise.all([getRefTabs(), listGroups(), serverMode() ? listRefFiles() : Promise.resolve([]), getRefLibrary()]);
  const plan: RefZipEntry[] = planRefZip({ tabs: tabs?.tabs ?? [], extra: tabs?.extra, groups, allFiles, library: lib?.items ?? [] }, scope);
  const files: RefZipFile[] = [];
  const missing: string[] = [];
  const fetched = new Map<string, Buffer | null>();
  for (const e of plan) {
    const abs = refCopyPath(e.filename);
    const st = abs ? await fs.stat(abs).catch(() => null) : null;
    if (abs && st?.isFile()) {
      files.push({ zipPath: e.zipPath, abs, size: st.size });
      continue;
    }
    if (!fetched.has(e.filename)) fetched.set(e.filename, await fromPod(e.filename));
    const data = fetched.get(e.filename);
    if (!data) {
      if (!missing.includes(e.filename)) missing.push(e.filename);
      continue;
    }
    if (serverMode() && abs) {
      await saveRefCopy(e.filename, data);
      files.push({ zipPath: e.zipPath, abs, size: data.length });
    } else files.push({ zipPath: e.zipPath, data, size: data.length });
  }
  return { files, missing };
}

async function fromPod(filename: string): Promise<Buffer | null> {
  const i = filename.lastIndexOf("/");
  const qs = new URLSearchParams({ filename: i >= 0 ? filename.slice(i + 1) : filename, subfolder: i >= 0 ? filename.slice(0, i) : "", type: "input" });
  try {
    const res = await fetchFromPods(`/view?${qs}`, { timeoutMs: 120_000 }, [podFor("video")?.id]);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}
