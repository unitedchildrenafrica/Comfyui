// Referenzen (Ref-Tabs) als ZIP in Originalgröße: welche Datei unter welchem Pfad im ZIP landet.

import type { H3Ref } from "./types";

export interface RefZipData {
  tabs: H3Ref[][];
  extra: H3Ref[] | null | undefined;
  groups: { name: string; tabs: H3Ref[][] }[];
  /** alle Ref-Dateien, die der Server aufbewahrt (relativ zu DATA_DIR/refs) */
  allFiles: string[];
  /** Ref-Bibliothek: Datei, Name und Ordner */
  library?: { filename: string; name: string; folder: string }[];
}

export type RefZipScope = { scope: "all" } | { scope: "tab"; tab: number } | { scope: "library" };

export interface RefZipEntry {
  zipPath: string;
  /** Name der Ref (wie im Tab gespeichert, ggf. mit Unterordner) */
  filename: string;
}

const safe = (filename: string) => {
  const parts = filename.split("/");
  return !!filename && !parts.some((p) => !p || p === "." || p === "..") && !/[\\\0]/.test(filename);
};
const base = (filename: string) => filename.split("/").pop() ?? filename;
/** Ordnername ohne Schrägstriche und Sonderzeichen */
const folderName = (s: string) => s.replace(/[\\/:*?"<>|\0]+/g, "_").replace(/^\.+/, "").trim().slice(0, 60) || "ohne Name";

/** Tab 0 = „Tab Extra“, sonst 1-basiert */
export function planRefZip(d: RefZipData, scope: RefZipScope): RefZipEntry[] {
  const out: RefZipEntry[] = [];
  const used = new Set<string>();
  const put = (folder: string, refs: H3Ref[] | null | undefined) => {
    for (const r of refs ?? []) {
      if (!safe(r.filename)) continue;
      let zipPath = `${folder}/${base(r.filename)}`;
      for (let n = 2; used.has(zipPath); n++) zipPath = `${folder}/${n}_${base(r.filename)}`;
      used.add(zipPath);
      out.push({ zipPath, filename: r.filename });
    }
  };

  // Bibliothek: Ordner wie in der App, Datei heißt wie die Referenz („Mia Uniform.png“)
  const putLibrary = () => {
    for (const it of d.library ?? []) {
      if (!safe(it.filename)) continue;
      const file = base(it.filename);
      const dot = file.lastIndexOf(".");
      const ext = dot > 0 ? file.slice(dot) : "";
      // Unterordner bleiben Unterordner („Love Island/Charakter/Elsa“)
      const folder = `Bibliothek/${(it.folder || "Ohne Ordner").split("/").map(folderName).join("/")}`;
      let zipPath = `${folder}/${folderName(it.name)}${ext}`;
      for (let n = 2; used.has(zipPath); n++) zipPath = `${folder}/${folderName(it.name)}_${n}${ext}`;
      used.add(zipPath);
      out.push({ zipPath, filename: it.filename });
    }
  };
  if (scope.scope === "library") {
    putLibrary();
    return out;
  }

  if (scope.scope === "tab") {
    if (scope.tab === 0) put("Tab Extra", d.extra);
    else put(`Tab ${scope.tab}`, d.tabs[scope.tab - 1]);
    return out;
  }

  d.tabs.forEach((t, i) => put(`Tab ${i + 1}`, t));
  put("Tab Extra", d.extra);
  for (const g of d.groups) g.tabs.forEach((t, i) => put(`Gruppe ${folderName(g.name)}/Tab ${i + 1}`, t));
  putLibrary();
  const referenced = new Set(out.map((e) => e.filename));
  put(
    "Ohne Tab",
    d.allFiles.filter((f) => !referenced.has(f)).map((filename) => ({ kind: "image", filename })),
  );
  return out;
}
