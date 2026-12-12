"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ErrorBox } from "@/components/ui";
import { api, viewUrl } from "@/lib/client";
import { REF_MAX_AUDIOS, REF_MAX_IMAGES, REF_MAX_VIDEOS, refHasSound, refLimitError, refTag } from "@/lib/h3refs";
import {
  LIB_FOLDER_DEFAULTS,
  LIB_MAX_ITEMS,
  LIB_NAME_MAX,
  childFolders,
  cleanLibFolder,
  cleanLibName,
  folderLabel,
  folderParts,
  inFolder,
  libFolders,
  moveFolder as moveFolderItems,
  parentFolder,
  planFolderUpload,
  libNameError,
  libraryGuideText,
  LIB_DESC_MAX,
  cleanLibDesc,
  nameFromFile,
  normName,
  sortByName,
  uniqueLibName,
} from "@/lib/refLibrary";
import type { H3Ref, LibRef } from "@/lib/types";
import { readZip } from "@/lib/zipRead";
import { RefEditor, imageLimit, inputFile, upload } from "./RefEditor";

interface LibState {
  items: LibRef[];
  pick: string[];
}

const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/-/g, "").slice(0, 10);

/**
 * Ref-Bibliothek vom Server laden und Änderungen (entprellt) dorthin speichern – wie die Ref-Tabs:
 * Handy und Laptop sehen dieselbe Bibliothek.
 */
export function useRefLibrary() {
  const [state, setState] = useState<LibState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<LibState | null>(null);

  const save = useCallback(async () => {
    timer.current = null;
    if (!latest.current) return;
    try {
      await api("/api/ref-library", { method: "PUT", json: latest.current });
      dirty.current = false;
      setError(null);
    } catch (err) {
      setError(`Ref-Bibliothek nicht gespeichert: ${(err as Error).message}`);
    }
  }, []);

  const commit = useCallback(
    (next: LibState) => {
      latest.current = next;
      setState(next);
      dirty.current = true;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(save, 600);
    },
    [save],
  );

  const load = useCallback(async () => {
    try {
      const res = await api<LibState>("/api/ref-library");
      if (dirty.current) return;
      const next = { items: res.items ?? [], pick: res.pick ?? [] };
      latest.current = next;
      setState(next);
      setError(null);
    } catch (err) {
      setError(`Ref-Bibliothek nicht geladen: ${(err as Error).message}`);
    }
  }, []);

  useEffect(() => {
    load();
    const onVis = () => {
      if (document.visibilityState === "visible" && !dirty.current) load();
      // Vor dem Schließen noch speichern
      if (document.visibilityState === "hidden" && timer.current) {
        clearTimeout(timer.current);
        save();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [load, save]);

  /** Neue Dateien eintragen; Namen werden gegen den neuesten Stand eindeutig gemacht */
  const add = (files: { kind: H3Ref["kind"]; filename: string; name: string; folder: string; origin?: string }[]): LibRef[] => {
    const cur = latest.current;
    if (!cur) return [];
    const items = [...cur.items];
    const added: LibRef[] = [];
    for (const f of files) {
      if (items.length >= LIB_MAX_ITEMS) break;
      const it: LibRef = {
        id: newId(),
        name: uniqueLibName(f.name, items),
        folder: cleanLibFolder(f.folder),
        kind: f.kind,
        filename: f.filename,
        addedAt: Date.now(),
        ...(f.kind === "video" ? { mediaMode: "video" as const } : {}),
        ...(f.origin ? { origin: f.origin } : {}),
      };
      items.push(it);
      added.push(it);
    }
    commit({ ...cur, items });
    return added;
  };

  const patch = (id: string, p: Partial<Pick<LibRef, "name" | "folder" | "desc">>) => {
    const cur = latest.current;
    if (cur) commit({ ...cur, items: cur.items.map((it) => (it.id === id ? { ...it, ...p } : it)) });
  };

  const remove = (id: string) => {
    const cur = latest.current;
    if (cur) commit({ items: cur.items.filter((it) => it.id !== id), pick: cur.pick.filter((x) => x !== id) });
  };

  /** Ordner umbenennen/verschieben – alles darin zieht mit */
  const moveFolder = (from: string, to: string) => {
    const cur = latest.current;
    if (cur) commit({ ...cur, items: moveFolderItems(cur.items, from, to) });
  };

  /** Ordner samt Unterordnern aus der Bibliothek nehmen */
  const removeFolder = (path: string) => {
    const cur = latest.current;
    if (!cur || !path) return;
    const gone = new Set(cur.items.filter((it) => inFolder(it.folder, path)).map((it) => it.id));
    commit({ items: cur.items.filter((it) => !gone.has(it.id)), pick: cur.pick.filter((id) => !gone.has(id)) });
  };

  const setPick = (pick: string[]) => {
    const cur = latest.current;
    if (cur) commit({ ...cur, pick });
  };

  /** Aus dem Editor der Auswahl: Reihenfolge, Entfernen, Start/Ende, Bild/Ton */
  const applySelection = (refs: H3Ref[]) => {
    const cur = latest.current;
    if (!cur) return;
    const sel = refs.filter((r): r is LibRef => typeof (r as LibRef).id === "string");
    const byId = new Map(sel.map((r) => [r.id, r]));
    commit({ items: cur.items.map((it) => byId.get(it.id) ?? it), pick: sel.map((r) => r.id) });
  };

  return { items: state?.items ?? null, pick: state?.pick ?? [], error, add, patch, remove, moveFolder, removeFolder, setPick, applySelection };
}

export type RefLibrary = ReturnType<typeof useRefLibrary>;

/** Eine Datei aus Ordner-Picker oder ZIP: Pfad mit Unterordnern, Inhalt erst beim Hochladen */
interface TreeSource {
  path: string;
  type?: string;
  get: () => Promise<File>;
}

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4" };
const mimeOf = (name: string) => MIME[name.toLowerCase().split(".").pop() ?? ""] ?? "";
const kindIcon = (k: H3Ref["kind"]) => (k === "video" ? "🎬" : "🔊");
const shortTag = (tag: string) => tag.replace(/[<>]/g, "");

export function RefLibraryPanel({
  lib,
  mode,
  isBatch,
  tabs,
  fromPrompt,
  audioCut,
}: {
  lib: RefLibrary;
  mode: string;
  isBatch: boolean;
  /** Ref-Tabs – für „Refs aus den Tabs holen“ */
  tabs: H3Ref[][] | null;
  /** Einzel-Prompt: Namen, die über den Prompt-Text dazukamen, mit ihrem Tag */
  fromPrompt: { name: string; tag: string }[];
  /** Ton-Referenzen werden automatisch auf so viele Sekunden gekürzt (0 = aus) */
  audioCut: number;
}) {
  const items = useMemo(() => lib.items ?? [], [lib.items]);
  const [path, setPath] = useState("");
  /** auch alles aus den Unterordnern zeigen */
  const [deep, setDeep] = useState(false);
  const [extraFolders, setExtraFolders] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"name" | "new">("name");
  const [editId, setEditId] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [listText, setListText] = useState<string | null>(null);
  const imgInput = useRef<HTMLInputElement>(null);
  const videoInput = useRef<HTMLInputElement>(null);
  const audioInput = useRef<HTMLInputElement>(null);
  const crumbNav = useRef<HTMLElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);

  const isRef = mode === "REF2VA";
  const byId = useMemo(() => new Map(items.map((it) => [it.id, it])), [items]);
  const picked = useMemo(() => lib.pick.map((id) => byId.get(id)).filter((x): x is LibRef => !!x), [lib.pick, byId]);
  // Alle Ordner-Pfade samt Zwischenordnern; die Vorschläge nur, solange es noch keine Ordner gibt
  const folders = useMemo(() => {
    const real = libFolders(items).filter(Boolean);
    const set = new Set<string>();
    for (const f of [...(real.length ? [] : LIB_FOLDER_DEFAULTS), ...real, ...extraFolders]) {
      const parts = folderParts(f);
      parts.forEach((_, i) => set.add(parts.slice(0, i + 1).join("/")));
    }
    return [...set].sort((a, b) => a.localeCompare(b, "de", { numeric: true, sensitivity: "base" }));
  }, [items, extraFolders]);
  // Ordner, in dem man gerade steht (gibt es ihn nicht mehr: ganz oben)
  const here = path && folders.includes(path) ? path : "";
  const children = useMemo(() => childFolders(folders, here), [folders, here]);
  const countIn = (f: string) => items.filter((it) => inFolder(it.folder, f)).length;
  const coverOf = (f: string) => sortByName(items.filter((it) => it.kind === "image" && inFolder(it.folder, f)))[0];
  const below = countIn(here) - items.filter((it) => it.folder === here).length;

  const visible = useMemo(() => {
    const q = normName(search);
    // Die Suche geht immer über alle Ordner
    const list = q
      ? items.filter((it) => normName(it.name).includes(q) || normName(it.folder).includes(q) || normName(it.desc ?? "").includes(q))
      : items.filter((it) => (deep ? inFolder(it.folder, here) : it.folder === here));
    return sort === "new" ? [...list].sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0)) : sortByName(list);
  }, [items, here, deep, search, sort]);
  // Mit Unterordnern: nach Ordner gegliedert (außer bei „Neueste“ und in der Suche)
  const groups = useMemo(() => {
    if (search.trim()) return [{ title: `Treffer in allen Ordnern` as string | null, list: visible }];
    if (!deep || sort === "new") return [{ title: null as string | null, list: visible }];
    return libFolders(visible).map((f) => ({ title: f === here ? (here ? "Direkt in diesem Ordner" : "Ohne Ordner") : folderLabel(here ? f.slice(here.length + 1) : f), list: visible.filter((it) => it.folder === f) }));
  }, [visible, here, deep, sort, search]);

  // langer Pfad am Handy: der aktuelle Ordner (rechts) bleibt sichtbar
  useEffect(() => {
    const nav = crumbNav.current;
    if (nav) nav.scrollLeft = nav.scrollWidth;
  }, [here]);

  const targetFolder = here;
  const open = (f: string) => {
    setPath(f);
    setDeep(false);
    setSearch("");
  };

  const toggle = (it: LibRef) => {
    setError(null);
    setNote(null);
    if (lib.pick.includes(it.id)) return lib.setPick(lib.pick.filter((x) => x !== it.id));
    const next = [...picked, it];
    if (isRef) {
      const limit = refLimitError(next);
      if (limit) return setError(`${limit} pro Prompt – erst eine andere Referenz abwählen.`);
    } else {
      const max = imageLimit(mode);
      if (it.kind !== "image") return setError(`Modus ${mode} nutzt nur Bilder.`);
      if (next.filter((r) => r.kind === "image").length > max) return setError(max ? `Modus ${mode}: höchstens ${max} ${max === 1 ? "Bild" : "Bilder"}.` : `Modus ${mode} nutzt keine Referenzbilder.`);
    }
    lib.setPick([...lib.pick, it.id]);
  };

  const uploadFiles = async (files: FileList | null, kind: H3Ref["kind"]) => {
    if (!files?.length) return;
    setError(null);
    setNote(null);
    const list = Array.from(files).slice(0, Math.max(0, LIB_MAX_ITEMS - items.length));
    if (list.length < files.length) setError(`Die Bibliothek fasst höchstens ${LIB_MAX_ITEMS} Dateien.`);
    let done = 0;
    try {
      for (const f of list) {
        setProgress(`Lade hoch … ${done + 1}/${list.length}`);
        const filename = await upload(f);
        lib.add([{ kind, filename, name: nameFromFile(f.name), folder: targetFolder }]);
        done++;
      }
      if (done) setNote(`${done} ${done === 1 ? "Datei" : "Dateien"} hochgeladen${targetFolder ? ` in „${folderLabel(targetFolder)}“` : ""}. Tipp auf den Namen, um umzubenennen.`);
    } catch (err) {
      setError(`${(err as Error).message}${done ? ` (${done} von ${list.length} hochgeladen)` : ""}`);
    }
    setProgress(null);
  };

  /** Ordner oder ZIP hochladen: Unterordner werden Ordner der Bibliothek */
  const uploadTree = async (sources: TreeSource[]) => {
    setError(null);
    setNote(null);
    const plan = planFolderUpload(sources, here, items);
    const skippedText = [
      plan.existing ? `${plan.existing} schon vorhanden` : "",
      plan.ignored.length ? `${plan.ignored.length} keine Bilder/Videos/Audios` : "",
      plan.overLimit ? `${plan.overLimit} passten nicht mehr (höchstens ${LIB_MAX_ITEMS})` : "",
    ]
      .filter(Boolean)
      .join(", ");
    if (!plan.entries.length) return setNote(`Nichts Neues zum Hochladen${skippedText ? ` (${skippedText})` : ""}.`);
    // Bildschirm anlassen: Ein gesperrtes Handy hält den Upload an
    const lock = await (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request("screen").catch(() => null);
    const queue = [...plan.entries];
    const failed: string[] = [];
    let done = 0;
    const worker = async () => {
      for (let e = queue.shift(); e; e = queue.shift()) {
        setProgress(`Lade hoch … ${done + failed.length + 1}/${plan.entries.length} · ${folderLabel(e.folder) || "ohne Ordner"}`);
        try {
          const filename = await upload(await sources[e.index].get());
          lib.add([{ kind: e.kind, filename, name: e.name, folder: e.folder, origin: e.origin }]);
          done++;
        } catch (err) {
          failed.push(`${e.origin} (${(err as Error).message})`);
          // Pod/Server weg: nicht hunderte Fehler sammeln
          if (failed.length >= 5 && !done) queue.length = 0;
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    await lock?.release().catch(() => {});
    setProgress(null);
    if (done) {
      const n = plan.folders.length;
      setNote(`${done} ${done === 1 ? "Datei" : "Dateien"} hochgeladen${n ? ` in ${n} ${n === 1 ? "Ordner" : "Ordnern"}` : ""}${skippedText ? ` · übersprungen: ${skippedText}` : ""}.`);
      // in den obersten neuen Ordner springen
      const top = plan.folders[0] ? folderParts(plan.folders[0]).slice(0, folderParts(here).length + 1).join("/") : here;
      if (top !== here) open(top);
    }
    if (failed.length) setError(`${failed.length} nicht hochgeladen: ${failed.slice(0, 3).join("; ")}${failed.length > 3 ? " …" : ""}. Einfach denselben Ordner nochmal hochladen – es werden nur die fehlenden nachgeholt.`);
  };

  const uploadDir = (files: FileList | null) => {
    if (!files?.length) return;
    return uploadTree(Array.from(files).map((f) => ({ path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name, type: f.type, get: async () => f })));
  };

  const uploadZip = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setNote(null);
    setProgress("Lese ZIP …");
    try {
      let entries = await readZip(file);
      // eigener Export („Bibliothek als ZIP“): die oberste Ebene „Bibliothek/“ weglassen
      if (entries.length && entries.every((e) => e.path.startsWith("Bibliothek/"))) entries = entries.map((e) => ({ ...e, path: e.path.slice("Bibliothek/".length).replace(/^Ohne Ordner\//, "") }));
      // ZIP ohne eigenen Ordner oben: der ZIP-Name wird der Ordner
      const loose = entries.some((e) => !e.path.includes("/"));
      const prefix = loose ? `${file.name.replace(/\.zip$/i, "")}/` : "";
      await uploadTree(
        entries.map((e) => {
          const name = e.path.split("/").pop() ?? e.path;
          return { path: prefix + e.path, type: mimeOf(name), get: async () => new File([await e.read()], name, { type: mimeOf(name) }) };
        }),
      );
    } catch (err) {
      setError((err as Error).message);
    }
    setProgress(null);
  };

  const addFolder = () => {
    const name = cleanLibFolder(window.prompt(here ? `Neuer Unterordner in „${folderLabel(here)}“:` : "Name des neuen Ordners (z. B. „Love Island“, „Outfits“, „Stimmen“):") ?? "");
    if (!name) return;
    const full = cleanLibFolder(`${here}/${name}`);
    const same = folders.find((f) => normName(f) === normName(full));
    if (!same) setExtraFolders((x) => [...x, full]);
    open(same ?? full);
  };

  const renameFolder = () => {
    const last = folderParts(here).pop() ?? "";
    const name = window.prompt(`Ordner „${last}“ umbenennen:`, last);
    if (name === null) return;
    const target = cleanLibFolder(`${parentFolder(here)}/${name}`);
    if (!target || target === here) return;
    lib.moveFolder(here, target);
    setExtraFolders((x) => x.map((f) => (inFolder(f, here) ? target + f.slice(here.length) : f)));
    setPath(target);
  };

  const deleteFolder = () => {
    const n = countIn(here);
    if (n && !window.confirm(`Ordner „${folderLabel(here)}“ mit ${n} ${n === 1 ? "Referenz" : "Referenzen"} aus der Bibliothek entfernen?`)) return;
    lib.removeFolder(here);
    setExtraFolders((x) => x.filter((f) => !inFolder(f, here)));
    setPath(parentFolder(here));
  };

  // Refs, die nur in den Tabs liegen, in die Bibliothek holen (die Dateien bleiben dieselben)
  const known = useMemo(() => new Set(items.map((it) => it.filename)), [items]);
  const fromTabs = useMemo(() => {
    const out: { kind: H3Ref["kind"]; filename: string; name: string; folder: string }[] = [];
    const seen = new Set<string>();
    (tabs ?? []).forEach((tab, t) =>
      tab.forEach((r, i) => {
        if (!r.filename || known.has(r.filename) || seen.has(r.filename)) return;
        seen.add(r.filename);
        out.push({ kind: r.kind, filename: r.filename, name: `Tab ${t + 1} ${r.kind === "image" ? "Bild" : r.kind === "video" ? "Video" : "Audio"} ${i + 1}`, folder: `Tab ${t + 1}` });
      }),
    );
    return out;
  }, [tabs, known]);

  const copyList = async () => {
    const text = libraryGuideText(items);
    try {
      await navigator.clipboard.writeText(text);
      const bare = items.filter((it) => !it.desc).length;
      setNote(
        `Anleitung mit ${items.length} Namen kopiert – bei Claude einfügen (als Projektanweisung oder erste Nachricht). Nach neuen Referenzen einfach nochmal kopieren und einfügen.` +
          (bare ? ` ${bare} Referenzen haben noch keine Beschreibung (✎ antippen): Claude sieht die Bilder nicht und kennt dann nur den Namen.` : ""),
      );
      setListText(null);
    } catch {
      setListText(text);
    }
  };

  const edit = editId ? byId.get(editId) : undefined;
  const pickedRefs = picked as H3Ref[];
  const images = picked.filter((r) => r.kind === "image").length;
  const videos = picked.filter((r) => r.kind === "video").length;
  const sounds = picked.filter(refHasSound).length;
  const crumb = (on: boolean) => `min-h-10 shrink-0 rounded-lg px-2.5 text-sm ${on ? "bg-accent/20 font-medium text-white" : "text-soft underline decoration-line underline-offset-4"}`;

  if (!lib.items)
    return lib.error ? <ErrorBox>{lib.error}</ErrorBox> : <p className="text-sm text-muted">Lade Ref-Bibliothek …</p>;

  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-xl border border-line p-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium">
            {isBatch ? "Auswahl (für Clips ohne „Refs:“-Zeile)" : "Auswahl für diesen Prompt"}
            <span className="ml-2 font-normal text-muted">
              {images}/{isRef ? REF_MAX_IMAGES : imageLimit(mode)} Bilder
              {isRef && (videos > 0 || sounds > 0) ? ` · ${videos}/${REF_MAX_VIDEOS} Videos · ${sounds}/${REF_MAX_AUDIOS} Ton` : ""}
            </span>
          </p>
          {picked.length > 0 && (
            <button type="button" className="shrink-0 text-sm text-accent underline" onClick={() => lib.setPick([])}>
              leeren
            </button>
          )}
        </div>
        {picked.length > 0 ? (
          <RefEditor key="bibliothek" mode={mode} refs={pickedRefs} onChange={lib.applySelection} nameOf={(r) => (r as LibRef).name} noUpload audioCut={audioCut} />
        ) : (
          <p className="text-sm text-muted">Noch nichts gewählt – unten in der Bibliothek antippen.</p>
        )}
        {fromPrompt.length > 0 && (
          <p className="text-xs text-soft">
            Aus dem Prompt dazu: {fromPrompt.map((f) => `${f.name} → ${f.tag}`).join(" · ")}
          </p>
        )}
        <p className="text-xs text-muted">
          Reihenfolge = Nummer im Tag. Statt der Nummer geht im Prompt auch der Name in spitzen Klammern, z. B. &lt;{picked[0]?.name ?? items[0]?.name ?? "Mia Uniform"}&gt; – die
          Referenz kommt dann automatisch dazu.
          {isBatch ? " Im Batch wählt eine Zeile „Refs: Name 1, Name 2“ über dem Clip die Referenzen nur für diesen Clip." : ""}
        </p>
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <input className="input min-h-10 flex-1 py-1" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Suchen in ${items.length} Referenzen …`} aria-label="Referenzen suchen" />
          <select className="input min-h-10 w-auto py-1" value={sort} onChange={(e) => setSort(e.target.value as "name" | "new")} aria-label="Sortierung">
            <option value="name">Name</option>
            <option value="new">Neueste</option>
          </select>
        </div>
        <nav ref={crumbNav} className="flex items-center gap-1 overflow-x-auto pb-1 text-sm" aria-label="Ordner-Pfad">
          <button type="button" className={crumb(!here)} onClick={() => open("")} aria-current={!here ? "page" : undefined}>
            Bibliothek <span className="text-xs opacity-70">{items.length}</span>
          </button>
          {folderParts(here).map((part, i, parts) => {
            const full = parts.slice(0, i + 1).join("/");
            return (
              <span key={full} className="flex shrink-0 items-center gap-1">
                <span className="text-muted">›</span>
                <button type="button" className={crumb(full === here)} onClick={() => open(full)} aria-current={full === here ? "page" : undefined}>
                  {part}
                </button>
              </span>
            );
          })}
        </nav>
        {!search.trim() && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" className="min-h-9 rounded-lg border border-dashed border-line px-3 text-sm text-muted" onClick={addFolder}>
              + {here ? "Unterordner" : "Ordner"}
            </button>
            {below > 0 && (
              <button type="button" className={`min-h-9 rounded-lg border px-3 text-sm ${deep ? "border-accent bg-accent text-white" : "border-line text-soft"}`} aria-pressed={deep} onClick={() => setDeep(!deep)}>
                {deep ? "Nur diesen Ordner" : `Alle ${countIn(here)} zeigen`}
              </button>
            )}
            {here && (
              <>
                <button type="button" className="min-h-9 min-w-10 rounded-lg border border-line px-3 text-sm text-soft" onClick={renameFolder} aria-label="Ordner umbenennen" title="Ordner umbenennen">
                  ✎
                </button>
                <button type="button" className="min-h-9 min-w-10 rounded-lg border border-line px-3 text-sm text-red-300" onClick={deleteFolder} aria-label="Ordner löschen" title="Ordner löschen">
                  🗑
                </button>
              </>
            )}
          </div>
        )}
        {!search.trim() && !deep && children.length > 0 && (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
            {children.map((f) => {
              const name = folderParts(f).pop() ?? f;
              const cover = coverOf(f);
              return (
                <button key={f} type="button" className="relative overflow-hidden rounded-xl border border-line bg-bg text-left" onClick={() => open(f)} aria-label={`Ordner ${name} öffnen`}>
                  {cover ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={viewUrl(inputFile(cover.filename), { preview: "webp;70" })} alt="" loading="lazy" className="aspect-square w-full object-cover opacity-70" />
                  ) : (
                    <span className="flex aspect-square w-full items-center justify-center text-3xl">📁</span>
                  )}
                  <span className="absolute left-1 top-1 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-medium">📁 {countIn(f) || "leer"}</span>
                  <span className="flex min-h-9 w-full items-center bg-black/60 px-1.5 text-xs font-medium">
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    <span className="text-muted">›</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {groups.map((g) => (
          <div key={g.title ?? "liste"} className="space-y-1.5">
            {g.title && (
              <p className="pt-1 text-xs font-medium text-muted">
                {g.title} · {g.list.length}
              </p>
            )}
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
              {g.list.map((it) => {
                const sel = lib.pick.includes(it.id);
                return (
                  <div key={it.id} className={`relative overflow-hidden rounded-xl border bg-bg ${sel ? "border-accent ring-2 ring-accent" : "border-line"}`}>
                    <button type="button" className="block w-full" onClick={() => toggle(it)} aria-pressed={sel} aria-label={`${it.name} ${sel ? "abwählen" : "auswählen"}`}>
                      {it.kind === "image" ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={viewUrl(inputFile(it.filename), { preview: "webp;70" })} alt="" loading="lazy" className="aspect-square w-full object-cover" />
                      ) : (
                        <span className="flex aspect-square w-full items-center justify-center text-3xl">{kindIcon(it.kind)}</span>
                      )}
                    </button>
                    {sel && <span className="pointer-events-none absolute left-1 top-1 rounded bg-accent px-1.5 py-0.5 text-[11px] font-medium text-white">✓ {shortTag(refTag(pickedRefs, it))}</span>}
                    <button type="button" className="flex min-h-9 w-full items-center gap-1 bg-black/60 px-1.5 text-left text-xs" onClick={() => setEditId(it.id)} aria-label={`${it.name} bearbeiten`}>
                      <span className="min-w-0 flex-1 truncate">{it.name}</span>
                      <span className="text-muted">✎</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
        {!visible.length && (search.trim() || !children.length || deep) && (
          <p className="text-sm text-muted">{search.trim() ? "Nichts gefunden." : items.length ? "Dieser Ordner ist noch leer." : "Die Bibliothek ist noch leer – lade unten deine Referenzen hoch, gern gleich als ganzen Ordner."}</p>
        )}

        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost min-h-11 flex-1 px-3 text-sm" disabled={!!progress} onClick={() => imgInput.current?.click()}>
            ＋ Bilder
          </button>
          <button type="button" className="btn btn-ghost min-h-11 flex-1 px-3 text-sm" disabled={!!progress} onClick={() => videoInput.current?.click()}>
            ＋ Video
          </button>
          <button type="button" className="btn btn-ghost min-h-11 flex-1 px-3 text-sm" disabled={!!progress} onClick={() => audioInput.current?.click()}>
            ＋ Audio
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost min-h-11 flex-1 px-3 text-sm" disabled={!!progress} onClick={() => dirInput.current?.click()}>
            📁 Ganzer Ordner
          </button>
          <button type="button" className="btn btn-ghost min-h-11 flex-1 px-3 text-sm" disabled={!!progress} onClick={() => zipInput.current?.click()}>
            🗜 Ordner als ZIP
          </button>
        </div>
        <input ref={dirInput} type="file" multiple hidden {...({ webkitdirectory: "", directory: "" } as object)} onChange={(e) => Promise.resolve(uploadDir(e.target.files)).then(() => (e.target.value = ""))} />
        <input ref={zipInput} type="file" accept=".zip,application/zip,application/x-zip-compressed" hidden onChange={(e) => uploadZip(e.target.files?.[0]).then(() => (e.target.value = ""))} />
        <input ref={imgInput} type="file" accept="image/*" multiple hidden onChange={(e) => uploadFiles(e.target.files, "image").then(() => (e.target.value = ""))} />
        <input ref={videoInput} type="file" accept="video/*,.mp4,.mov,.webm,.mkv" multiple hidden onChange={(e) => uploadFiles(e.target.files, "video").then(() => (e.target.value = ""))} />
        <input ref={audioInput} type="file" accept="audio/*,video/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus,.mp4,.mov" multiple hidden onChange={(e) => uploadFiles(e.target.files, "audio").then(() => (e.target.value = ""))} />
        <p className="text-xs text-muted">
          Neue Dateien landen in {targetFolder ? `„${folderLabel(targetFolder)}“` : "der obersten Ebene"}. <b>Ganzer Ordner</b> lädt einen Ordner samt Unterordnern – die Unterordner werden hier
          Ordner zum Durchklicken. Lässt sich am Handy kein Ordner wählen: in „Dateien“ komprimieren und als ZIP hochladen.
        </p>
        {progress && <p className="text-sm text-muted">{progress}</p>}
        {error && <ErrorBox>{error}</ErrorBox>}
        {lib.error && <ErrorBox>{lib.error}</ErrorBox>}
        {note && <p className="text-xs text-soft">{note}</p>}

        <div className="flex flex-wrap gap-2">
          {items.length > 0 && (
            <button type="button" className="btn btn-ghost min-h-10 flex-1 px-3 text-sm" onClick={copyList}>
              📋 Anleitung für Claude
            </button>
          )}
          {items.length > 0 && (
            <a className="btn btn-ghost min-h-10 flex-1 px-3 text-sm" href="/api/refs/zip?lib=1" download>
              ⬇ Bibliothek als ZIP
            </a>
          )}
          {fromTabs.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost min-h-10 flex-1 px-3 text-sm"
              onClick={() => {
                const added = lib.add(fromTabs);
                setNote(`${added.length} Referenzen aus den Ref-Tabs übernommen (Ordner „Tab 1“ …). Die Tabs selbst bleiben unverändert.`);
              }}
            >
              ↧ {fromTabs.length} Refs aus den Tabs holen
            </button>
          )}
        </div>
        {listText !== null && (
          <textarea className="input min-h-32 text-xs" readOnly value={listText} onFocus={(e) => e.currentTarget.select()} aria-label="Anleitung zum Kopieren" />
        )}
      </div>

      {edit && (
        <EditSheet
          key={edit.id}
          item={edit}
          others={items.filter((it) => it.id !== edit.id)}
          folders={folders}
          position={`${visible.findIndex((it) => it.id === edit.id) + 1}/${visible.length}`}
          onPatch={(p) => lib.patch(edit.id, p)}
          onNewFolder={(name) => setExtraFolders((x) => (x.includes(name) ? x : [...x, name]))}
          onRemove={() => {
            lib.remove(edit.id);
            setEditId(null);
          }}
          onStep={(dir) => {
            const i = visible.findIndex((it) => it.id === edit.id);
            const next = visible[i + dir];
            if (next) setEditId(next.id);
            else setEditId(null);
          }}
          onClose={() => setEditId(null)}
        />
      )}
    </div>
  );
}

/** Eine Referenz umbenennen, in einen Ordner legen oder löschen */
function EditSheet({
  item,
  others,
  folders,
  position,
  onPatch,
  onNewFolder,
  onRemove,
  onStep,
  onClose,
}: {
  item: LibRef;
  others: LibRef[];
  folders: string[];
  position: string;
  onPatch: (p: Partial<Pick<LibRef, "name" | "folder" | "desc">>) => void;
  onNewFolder: (name: string) => void;
  onRemove: () => void;
  onStep: (dir: -1 | 1) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(item.name);
  const [desc, setDesc] = useState(item.desc ?? "");
  const [copied, setCopied] = useState(false);
  const clean = cleanLibName(name);
  const problem = normName(clean) === normName(item.name) && clean ? null : libNameError(clean, others);
  /** Name und Beschreibung übernehmen; false = Name ungültig (Feld bleibt offen) */
  const commitName = () => {
    if (problem) return false;
    const p: Partial<Pick<LibRef, "name" | "desc">> = {};
    if (clean !== item.name) p.name = clean;
    const d = cleanLibDesc(desc);
    if (d !== (item.desc ?? "")) p.desc = d || undefined;
    if (Object.keys(p).length) onPatch(p);
    return true;
  };
  const commitDesc = () => {
    const d = cleanLibDesc(desc);
    if (d !== (item.desc ?? "")) onPatch({ desc: d || undefined });
  };
  const src = viewUrl(inputFile(item.filename));
  const folderOptions = [...new Set([...folders, ...(item.folder ? [item.folder] : [])])];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 md:items-center" role="dialog" aria-modal="true" aria-label={`${item.name} bearbeiten`} onClick={onClose}>
      <div className="max-h-[92dvh] w-full max-w-md space-y-3 overflow-y-auto rounded-t-2xl bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted">{position}</span>
          <button type="button" className="btn btn-ghost min-h-10 px-3" onClick={() => commitName() && onClose()}>
            Fertig
          </button>
        </div>
        {item.kind === "image" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={viewUrl(inputFile(item.filename), { preview: "webp;80" })} alt="" className="mx-auto max-h-64 rounded-xl object-contain" />
        ) : item.kind === "video" ? (
          <video src={src} controls playsInline preload="metadata" className="max-h-64 w-full rounded-xl bg-black" />
        ) : (
          <audio src={src} controls preload="metadata" className="w-full" />
        )}
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (commitName()) onStep(1);
          }}
        >
          <label className="block space-y-1 text-sm font-medium text-soft">
            Name
            <input className="input" value={name} maxLength={LIB_NAME_MAX} autoFocus onChange={(e) => setName(e.target.value)} onBlur={commitName} enterKeyHint="next" />
          </label>
          {problem && <p className="text-xs text-red-300">{problem}</p>}
          <label className="block space-y-1 text-sm font-medium text-soft">
            Beschreibung für Claude <span className="font-normal text-muted">(optional)</span>
            <input
              className="input"
              value={desc}
              maxLength={LIB_DESC_MAX}
              placeholder="z. B. blonde Frau, Schuluniform, Ganzkörper von vorne"
              onChange={(e) => setDesc(e.target.value)}
              onBlur={commitDesc}
              enterKeyHint="next"
            />
          </label>
          <label className="block space-y-1 text-sm font-medium text-soft">
            Ordner
            <select
              className="input"
              value={item.folder}
              onChange={(e) => {
                if (e.target.value !== "\u0000neu") return onPatch({ folder: e.target.value });
                const created = cleanLibFolder(window.prompt("Name des neuen Ordners (Unterordner mit „/“, z. B. Love Island/Charakter):") ?? "");
                if (!created) return;
                onNewFolder(created);
                onPatch({ folder: created });
              }}
            >
              <option value="">Ohne Ordner</option>
              {folderOptions.map((f) => (
                <option key={f} value={f}>
                  {folderLabel(f)}
                </option>
              ))}
              <option value={"\u0000neu"}>＋ Neuer Ordner …</option>
            </select>
          </label>
          <div className="flex gap-2">
            <button type="button" className="btn btn-ghost min-h-11 flex-1" onClick={() => commitName() && onStep(-1)}>
              ‹ Zurück
            </button>
            <button type="submit" className="btn btn-primary min-h-11 flex-1">
              Weiter ›
            </button>
          </div>
        </form>
        <div className="flex gap-2">
          <button
            type="button"
            className="btn btn-ghost min-h-10 flex-1 px-3 text-sm"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(`<${item.name}>`);
                setCopied(true);
              } catch {}
            }}
          >
            {copied ? "✓ kopiert" : `📋 <${item.name}>`}
          </button>
          <button
            type="button"
            className="btn btn-ghost min-h-10 px-3 text-sm text-red-300"
            onClick={() => window.confirm(`„${item.name}“ aus der Bibliothek löschen?`) && onRemove()}
          >
            🗑 Löschen
          </button>
        </div>
        {item.kind !== "image" && <p className="text-xs text-muted">Start/Ende und (bei Videos) Bild/Ton stellst du oben in der Auswahl ein, sobald die Referenz gewählt ist.</p>}
      </div>
    </div>
  );
}
