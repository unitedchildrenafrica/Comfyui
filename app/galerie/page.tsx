"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ComfyDown, ErrorBox, Segmented, Select } from "@/components/ui";
import { api, ApiError, loadLocal, saveLocal, viewUrl } from "@/lib/client";
import { dayKey, dayLabel } from "@/lib/days";
import { HD_FOLDER, isHdFolder } from "@/lib/hd";
import { HdDialog } from "./HdDialog";
import { AddToCut } from "../schnitt/AddToCut";
import { sortClips } from "@/lib/cut";
import { cleanSetName } from "@/lib/check";
import { PromptCopy } from "@/components/PromptCopy";
import { formatDuration } from "@/lib/format";

interface Item {
  filename: string;
  subfolder: string;
  type: string;
  kind: "image" | "video";
  promptId: string;
  timestamp: number;
  folder: string;
  label: string;
  generator: string | null;
  seed: number | null;
  hasSettings: boolean;
  durationMs: number | null;
}

export default function GalleryPage() {
  const router = useRouter();
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [kind, setKind] = useState<"all" | "image" | "video" | "hd" | "fav">("all");
  const [favs, setFavs] = useState<Item[]>([]);
  const [folder, setFolder] = useState("");
  // Filter nach Tag („YYYY-MM-DD“ in der Zeitzone des Handys), leer = alle Tage
  const [day, setDay] = useState("");
  const [days, setDays] = useState<{ day: string; count: number }[]>([]);
  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", []);
  const [open, setOpen] = useState<number | null>(null);
  const [canDelete, setCanDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const touch = useRef<number | null>(null);
  // Verwalten: Auswahl zum Herunterladen/Löschen
  const [manage, setManage] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [manageMsg, setManageMsg] = useState<string | null>(null);
  const [checkMoved, setCheckMoved] = useState<string[]>([]);
  const zipForm = useRef<HTMLFormElement>(null);
  // Verwalten → ganze Ordner auswählen und auf einmal löschen
  const [folderPick, setFolderPick] = useState(false);
  // Sets, deren Ordnername früher verworfen wurde und die deshalb im Standard-Ordner liegen
  const [stray, setStray] = useState<{ name: string; target: string; from: string[]; count: number }[]>([]);
  const [strayMsg, setStrayMsg] = useState<string | null>(null);
  const [strayBusy, setStrayBusy] = useState(false);
  const [pickedFolders, setPickedFolders] = useState<Set<string>>(new Set());
  const [folderStats, setFolderStats] = useState<Record<string, { files: number; bytes: number }>>({});
  // Wasserzeichen beim Herunterladen (nur wenn in den Einstellungen eingerichtet), im Browser gemerkt
  const [wmReady, setWmReady] = useState(false);
  const [wmOn, setWmOn] = useState(false);
  useEffect(() => {
    setWmOn(loadLocal<boolean>("pf.gallery.wm", false));
    api<{ ready: boolean }>("/api/watermark").then((r) => setWmReady(r.ready), () => {});
  }, []);
  const wm = wmReady && wmOn;
  const toggleWm = (v: boolean) => {
    setWmOn(v);
    saveLocal("pf.gallery.wm", v);
  };
  const dl = (f: Item) => viewUrl(f, { download: "1", ...(wm ? { wm: "1" } : {}) });

  // Seitenweise vom Server, Ordner und Bild/Video filtert der Server – so sind auch alte Ordner vollständig
  const [next, setNext] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const query = useCallback(
    (before?: string | null) =>
      `/api/history?${new URLSearchParams({
        // ein ganzer Tag möglichst auf einmal (für „Tag als ZIP“ und „Alle auswählen“)
        limit: day ? "1000" : "300",
        tz,
        // HD-Fassungen liegen unter „hd/…“ und haben ihren eigenen Bereich – sonst ausblenden
        ...(kind === "hd" ? { folder: HD_FOLDER } : { ...(folder ? { folder } : {}), nohd: "1" }),
        ...(kind === "image" || kind === "video" ? { kind } : {}),
        ...(day ? { day } : {}),
        ...(before ? { before } : {}),
      })}`,
    [folder, kind, day, tz],
  );
  /** Prompts aller Bilder, die zum gewählten Ordner/Tag gehören (nicht nur der schon geladenen Seite) */
  const promptsUrl = `/api/history?${new URLSearchParams({
    prompts: "1",
    tz,
    ...(kind === "hd" ? { folder: HD_FOLDER } : { ...(folder ? { folder } : {}), nohd: "1" }),
    ...(kind === "image" || kind === "video" ? { kind } : {}),
    ...(day ? { day } : {}),
  })}`;
  const load = useCallback(async () => {
    if (kind === "fav") return;
    try {
      const r = await api<{ items: Item[]; days?: { day: string; count: number }[]; canDelete?: boolean; next?: string | null }>(query());
      setItems(r.items);
      setDays(r.days ?? []);
      setNext(r.next ?? null);
      setCanDelete(!!r.canDelete);
      setError(null);
    } catch (err) {
      setError(err as ApiError);
    }
  }, [kind, query]);
  const loadMore = useCallback(async () => {
    if (!next || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await api<{ items: Item[]; next?: string | null }>(query(next));
      setItems((list) => {
        const have = new Set((list ?? []).map((i) => `${i.subfolder}/${i.filename}`));
        return [...(list ?? []), ...r.items.filter((i) => !have.has(`${i.subfolder}/${i.filename}`))];
      });
      setNext(r.next ?? null);
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setLoadingMore(false);
    }
  }, [next, loadingMore, query]);
  // Automatisch nachladen, wenn das Ende der Liste ins Bild kommt
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !next) return;
    const io = new IntersectionObserver((e) => e[0]?.isIntersecting && loadMore(), { rootMargin: "600px" });
    io.observe(el);
    return () => io.disconnect();
  }, [next, loadMore]);
  const loadFavs = useCallback(() => {
    api<{ items: Item[] }>("/api/favorites")
      .then((r) => setFavs(r.items))
      .catch(() => {});
  }, []);
  useEffect(() => {
    load();
    loadFavs();
  }, [load, loadFavs]);

  // --- Favoriten: geordnete Liste, wird komplett auf dem Pod gespeichert ---------------
  const keyOf = (f: { filename: string; subfolder: string }) => `${f.subfolder}/${f.filename}`;
  const favKeys = useMemo(() => new Set(favs.map(keyOf)), [favs]);
  const saveFavs = (next: Item[]) => {
    setFavs(next);
    api("/api/favorites", { method: "PUT", json: { items: next } }).catch(() => {});
  };
  const toggleFav = (it: Item) =>
    saveFavs(favKeys.has(keyOf(it)) ? favs.filter((f) => keyOf(f) !== keyOf(it)) : [it, ...favs]);
  const moveFav = (index: number, dir: -1 | 1) => {
    const j = index + dir;
    if (j < 0 || j >= favs.length) return;
    const next = [...favs];
    [next[index], next[j]] = [next[j], next[index]];
    saveFavs(next);
  };

  const [diskFolders, setDiskFolders] = useState<string[]>([]);
  const [zipInfo, setZipInfo] = useState<{ files: number; bytes: number } | null>(null);
  const folders = useMemo(
    () => [...new Set([...(items ?? []).map((i) => i.folder).filter((f) => f !== "(ohne)"), ...diskFolders])].filter((f) => !isHdFolder(f)).sort(),
    [items, diskFolders],
  );

  const loadDiskFolders = useCallback(
    (stats = false) =>
      api<{ folders: string[]; stats?: Record<string, { files: number; bytes: number }> }>(`/api/zip?list=1${stats ? "&stats=1" : ""}`)
        .then((r) => {
          setDiskFolders(r.folders);
          if (r.stats) setFolderStats(r.stats);
        })
        .catch(() => {}),
    [],
  );
  useEffect(() => {
    loadDiskFolders();
  }, [loadDiskFolders]);
  const loadStray = useCallback(
    () =>
      api<{ sets: typeof stray }>("/api/files?stray=1")
        .then((r) => setStray(r.sets))
        .catch(() => {}),
    [],
  );
  useEffect(() => {
    loadStray();
  }, [loadStray]);
  const moveStray = async (set: (typeof stray)[number]) => {
    setStrayBusy(true);
    setStrayMsg(null);
    try {
      const r = await api<{ moved: number; failed: string[]; folder: string }>("/api/files", { method: "POST", json: { action: "move-set", folder: set.target } });
      setStrayMsg(
        `${r.moved} ${r.moved === 1 ? "Bild" : "Bilder"} nach „${r.folder}“ verschoben${r.failed.length ? ` · ${r.failed.length} fehlgeschlagen: ${r.failed[0]}` : ""}. Der Ordner steht jetzt in der Auswahl.`,
      );
      await Promise.all([loadStray(), loadDiskFolders(folderPick), loadFavs()]);
      // gleich das verschobene Set zeigen
      setSelected(new Set());
      setOpen(null);
      if ((kind === "all" || kind === "image") && folder !== r.folder) setFolder(r.folder);
      else await load();
    } catch (err) {
      setStrayMsg(`Verschieben fehlgeschlagen: ${(err as Error).message}`);
    } finally {
      setStrayBusy(false);
    }
  };
  useEffect(() => {
    if (manage && folderPick) loadDiskFolders(true);
  }, [manage, folderPick, loadDiskFolders]);

  // Anzahl/Größe für den ZIP-Knopf (direkt vom Ausgabeordner, also auch alte Batches)
  const loadZipInfo = useCallback(() => {
    setZipInfo(null);
    api<{ files: number; bytes: number }>(`/api/zip?info=1&folder=${encodeURIComponent(folder)}`)
      .then(setZipInfo)
      .catch(() => {});
  }, [folder]);
  useEffect(loadZipInfo, [loadZipInfo]);
  const shown = useMemo(
    () =>
      kind === "fav"
        ? favs
        : (items ?? []).filter((i) =>
            kind === "hd" ? isHdFolder(i.subfolder) : (kind === "all" || i.kind === kind) && (!folder || i.subfolder === folder || i.subfolder.startsWith(folder + "/")),
          ),
    [items, kind, folder, favs],
  );
  const current = open !== null ? shown[open] : null;
  const today = dayKey(Date.now(), tz);
  const dayName = day ? dayLabel(day, today) : "";
  const downloadShown = () => {
    const form = zipForm.current!;
    (form.elements.namedItem("files") as HTMLInputElement).value = JSON.stringify(shown.map((i) => ({ filename: i.filename, subfolder: i.subfolder })));
    form.submit();
  };

  // --- Verwalten ------------------------------------------------------------------------
  const selectedItems = shown.filter((i) => selected.has(keyOf(i)));
  const toggleSelect = (it: Item) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(keyOf(it))) next.delete(keyOf(it));
      else next.add(keyOf(it));
      return next;
    });
  // „In HD neu erstellen“: nur Videos zählen, jeder Job einmal
  const [hdOpen, setHdOpen] = useState(false);
  const hdIds = useMemo(() => [...new Set(selectedItems.filter((i) => i.kind === "video").map((i) => i.promptId))], [selectedItems]);
  // „Zum Schnitt“: gewählte Videos an einen Schnitt hängen – nach Clip-Nummer (alle Clip 1, dann alle Clip 2 …)
  const [cutOpen, setCutOpen] = useState(false);
  const [cutDone, setCutDone] = useState<{ id: string; text: string } | null>(null);
  const cutItems = useMemo(() => sortClips(selectedItems.filter((i) => i.kind === "video")), [selectedItems]);
  const endManage = () => {
    setManage(false);
    setCutDone(null);
    setSelected(new Set());
    setManageMsg(null);
    setCheckMoved([]);
    setFolderPick(false);
    setPickedFolders(new Set());
  };
  const forget = (gone: { filename: string; subfolder: string }[]) => {
    const keys = new Set(gone.map(keyOf));
    setItems((list) => (list ?? []).filter((i) => !keys.has(keyOf(i))));
    // Favoriten bleiben erhalten (liegen jetzt im Favoriten-Speicher)
    loadFavs();
    setSelected(new Set());
  };
  const downloadSelected = () => {
    if (!selectedItems.length) return;
    if (selectedItems.length === 1) {
      const a = document.createElement("a");
      a.href = dl(selectedItems[0]);
      a.download = selectedItems[0].filename;
      a.click();
      return;
    }
    // Formular-POST: Der Browser lädt die ZIP selbst herunter (auch große Auswahl, auch am iPhone)
    const form = zipForm.current!;
    (form.elements.namedItem("files") as HTMLInputElement).value = JSON.stringify(
      selectedItems.map((i) => ({ filename: i.filename, subfolder: i.subfolder })),
    );
    form.submit();
  };
  const deleteSelected = async () => {
    const list = selectedItems.map((i) => ({ filename: i.filename, subfolder: i.subfolder }));
    const favCount = selectedItems.filter((i) => favKeys.has(keyOf(i))).length;
    const favNote = favCount ? `\n\n${favCount} davon ${favCount === 1 ? "ist ein Favorit und bleibt" : "sind Favoriten und bleiben"} unter ⭐ erhalten.` : "";
    if (!list.length || !window.confirm(`${list.length} ${list.length === 1 ? "Datei" : "Dateien"} wirklich löschen?${favNote}`)) return;
    setBusy(true);
    setManageMsg(null);
    try {
      const r = await api<{ deleted: number; failed: string[]; keptFavorites?: number }>("/api/files", { method: "POST", json: { action: "delete", files: list } });
      forget(list);
      setManageMsg(
        `${r.deleted} gelöscht${r.keptFavorites ? ` · ${r.keptFavorites === 1 ? "1 Favorit bleibt" : `${r.keptFavorites} Favoriten bleiben`} unter ⭐` : ""}${r.failed.length ? ` · ${r.failed.length} fehlgeschlagen: ${r.failed[0]}` : ""}`,
      );
      loadZipInfo();
    } catch (err) {
      setManageMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const deleteFolderAll = async () => {
    const what = folder ? `den Ordner „${folder}“` : "die GANZE Galerie (alle Ordner)";
    const n = zipInfo?.files ?? 0;
    const typed = window.prompt(
      `Damit löschst du ${what} – ${n} Dateien, Bilder und Videos. Das lässt sich nicht rückgängig machen. Favoriten bleiben unter ⭐ erhalten.\n\nZum Bestätigen LÖSCHEN eintippen:`,
    );
    if (typed?.trim().toUpperCase() !== "LÖSCHEN") return;
    setBusy(true);
    setManageMsg(null);
    try {
      const r = await api<{ deleted: number; failed: string[]; keptFavorites?: number }>("/api/files", {
        method: "POST",
        json: { action: "delete-folder", folder, all: !folder },
      });
      setManageMsg(
        `${r.deleted} ${r.deleted === 1 ? "Datei" : "Dateien"} gelöscht${r.keptFavorites ? ` · ${r.keptFavorites === 1 ? "1 Favorit bleibt" : `${r.keptFavorites} Favoriten bleiben`} unter ⭐` : ""}${r.failed.length ? ` · ${r.failed.length} fehlgeschlagen` : ""}`,
      );
      setSelected(new Set());
      setFolder("");
      await load();
      loadDiskFolders(folderPick);
      loadFavs();
    } catch (err) {
      setManageMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // Ordner, die schon über einen gewählten Oberordner mitgelöscht werden
  const coveredBy = (f: string) => [...pickedFolders].find((p) => p !== f && f.startsWith(p + "/")) ?? null;
  const pickedTop = [...pickedFolders].filter((f) => !coveredBy(f)).sort();
  const pickedFiles = pickedTop.reduce((n, f) => n + (folderStats[f]?.files ?? 0), 0);
  const togglePickFolder = (f: string) =>
    setPickedFolders((s) => {
      const next = new Set(s);
      if (next.has(f)) next.delete(f);
      else next.add(f);
      return next;
    });
  const deletePickedFolders = async () => {
    if (!pickedTop.length) return;
    const names = pickedTop.map((f) => `• ${f} (${folderStats[f]?.files ?? 0})`).join("\n");
    const typed = window.prompt(
      `Damit löschst du ${pickedTop.length} ${pickedTop.length === 1 ? "Ordner" : "Ordner"} mit zusammen ${pickedFiles} Dateien:\n${names}\n\nDas lässt sich nicht rückgängig machen. Favoriten bleiben unter ⭐ erhalten.\n\nZum Bestätigen LÖSCHEN eintippen:`,
    );
    if (typed?.trim().toUpperCase() !== "LÖSCHEN") return;
    setBusy(true);
    setManageMsg(null);
    try {
      const r = await api<{ deleted: number; failed: string[]; keptFavorites?: number; folders: number }>("/api/files", {
        method: "POST",
        json: { action: "delete-folders", folders: pickedTop },
      });
      setManageMsg(
        `${r.folders} ${r.folders === 1 ? "Ordner" : "Ordner"} · ${r.deleted} ${r.deleted === 1 ? "Datei" : "Dateien"} gelöscht${r.keptFavorites ? ` · ${r.keptFavorites === 1 ? "1 Favorit bleibt" : `${r.keptFavorites} Favoriten bleiben`} unter ⭐` : ""}${r.failed.length ? ` · ${r.failed.length} fehlgeschlagen: ${r.failed[0]}` : ""}`,
      );
      if (folder && pickedTop.some((f) => folder === f || folder.startsWith(f + "/"))) setFolder("");
      setPickedFolders(new Set());
      setSelected(new Set());
      await load();
      loadDiskFolders(true);
      loadZipInfo();
      loadFavs();
    } catch (err) {
      setManageMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // ---------- nach Check ✅ kopieren (aussortieren + herunterladen dort) – die Galerie bleibt, wie sie ist ----------
  /** Kunden-Frage beim Schicken nach Check. null = abgebrochen, "" = kein Kunde */
  const askCustomer = (what: string) => window.prompt(`${what}\n\nWie heißt der Kunde?\nName oder E-Mail genau wie bei Patreon – dann gibt es im Check den Knopf „Zum Patreon-Chat“.\nMit Kunde landet das Set im Check unter Customs, ohne (leer lassen) unter General.`, "");
  const toCheck = async (json: { folders?: string[]; files?: { filename: string; subfolder: string }[]; name?: string; customers?: Record<string, string>; customer?: string }) => {
    setBusy(true);
    setManageMsg(null);
    try {
      const r = await api<{ sets: string[]; copied: number; skipped: number; failed: string[] }>("/api/check", { method: "POST", json: { action: "copy", ...json } });
      setCheckMoved(r.sets);
      const who = [...new Set([...Object.values(json.customers ?? {}), json.customer ?? ""].map((c) => c.trim()).filter(Boolean))].join(", ");
      setManageMsg(
        `✅ ${r.copied} ${r.copied === 1 ? "Datei" : "Dateien"} nach Check kopiert (${r.sets.join(", ")})${r.skipped ? ` · ${r.skipped} waren schon dort` : ""}${who ? ` · 👤 ${who}` : ""} – bleibt in der Galerie${r.failed.length ? ` · ${r.failed.length} fehlgeschlagen: ${r.failed[0]}` : ""}`,
      );
      return true;
    } catch (err) {
      setManageMsg((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const checkFolder = async () => {
    if (!folder) return;
    const customer = askCustomer(`Ordner „${folder}“ (${zipInfo?.files ?? 0} Dateien) nach Check ✅ kopieren?\nEr bleibt in der Galerie und wartet zusätzlich unter Check aufs Aussortieren.`);
    if (customer === null) return;
    await toCheck({ folders: [folder], customers: { [folder]: customer } });
  };
  const checkPickedFolders = async () => {
    if (!pickedTop.length) return;
    const names = pickedTop.map((f) => `• ${f} (${folderStats[f]?.files ?? 0})`).join("\n");
    if (!window.confirm(`${pickedTop.length} Ordner mit zusammen ${pickedFiles} Dateien nach Check ✅ kopieren?\n${names}\n\nJeder Ordner wird dort ein eigenes Set. In der Galerie bleibt alles.`)) return;
    // jeder Ordner wird ein eigenes Set – also auch je Ordner ein Kunde
    const customers: Record<string, string> = {};
    for (const [i, f] of pickedTop.entries()) {
      const customer = askCustomer(`Set ${i + 1} von ${pickedTop.length}: „${f}“`);
      if (customer === null) return;
      customers[f] = customer;
    }
    if (await toCheck({ folders: pickedTop, customers })) setPickedFolders(new Set());
  };
  const checkSelected = async () => {
    const list = selectedItems.map((i) => ({ filename: i.filename, subfolder: i.subfolder }));
    if (!list.length) return;
    // Vorschlag: gemeinsamer Ordner der Auswahl (+ Tag, wenn nach Tag gefiltert)
    const subs = [...new Set(list.map((i) => i.subfolder))];
    const base = folder || (subs.length === 1 ? subs[0] : "") || "auswahl";
    const name = window.prompt(`${list.length} ${list.length === 1 ? "Datei" : "Dateien"} nach Check ✅ kopieren (bleiben in der Galerie).\n\nName für das Set:`, cleanSetName(day ? `${base}_${day}` : base) ?? "auswahl");
    if (name === null) return;
    if (!cleanSetName(name)) {
      setManageMsg("Bitte einen Namen für das Set eingeben.");
      return;
    }
    const customer = askCustomer(`Set „${cleanSetName(name)}“`);
    if (customer === null) return;
    if (await toCheck({ files: list, name, customer })) setSelected(new Set());
  };
  const fmtBytes = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
  const step = (d: number) => setOpen((o) => (o === null ? o : Math.min(shown.length - 1, Math.max(0, o + d))));

  useEffect(() => {
    if (open === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") step(1);
      if (e.key === "ArrowLeft") step(-1);
      if (e.key === "Escape") setOpen(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <main className="page">
      <div className="flex items-center justify-between px-1">
        <h1 className="text-lg font-semibold">Galerie</h1>
        <span className="flex items-center gap-3">
          <Link href="/schnitt" className="text-sm text-accent underline">
            ✂️ Schnitt
          </Link>
          {kind !== "fav" && (
            <button type="button" className={`btn min-h-9 px-3 text-sm ${manage ? "btn-primary" : "btn-ghost"}`} onClick={() => (manage ? endManage() : setManage(true))}>
              {manage ? "Fertig" : "Verwalten"}
            </button>
          )}
          <button type="button" className="text-sm text-accent underline" onClick={load}>
            Aktualisieren
          </button>
        </span>
      </div>
      <form ref={zipForm} method="post" action="/api/zip" className="hidden">
        <input type="hidden" name="files" />
        <input type="hidden" name="wm" value={wm ? "1" : ""} />
      </form>
      {error && (error.comfyDown ? <ComfyDown onRetry={load} /> : <ErrorBox>{error.message}</ErrorBox>)}
      <Segmented
        value={kind}
        options={[
          { value: "all", label: "Alle" },
          { value: "image", label: "Bilder" },
          { value: "video", label: "Videos" },
          { value: "hd", label: "HD" },
          { value: "fav", label: `⭐ ${favs.length || ""}`.trim() },
        ]}
        onChange={(v) => {
          // Ordner-Aktionen (ZIP, Löschen, Check) arbeiten mit „folder“ – im HD-Bereich ist das der HD-Ordner
          if (v === "hd") setFolder(HD_FOLDER);
          else if (kind === "hd") setFolder("");
          setKind(v);
          setOpen(null);
          setSelected(new Set());
          if (v === "fav") endManage();
        }}
      />
      {kind !== "fav" && kind !== "hd" && <Select value={folder} onChange={setFolder} options={[{ value: "", label: "Alle Ordner" }, ...folders]} />}
      {kind === "hd" && <p className="px-1 text-xs text-muted">HD-Fassungen aus „In HD neu erstellen“ (Verwalten → Clips auswählen → HD). In „Alle“ und „Videos“ tauchen sie nicht auf.</p>}
      {kind !== "fav" && (days.length > 0 || day) && (
        <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1" role="group" aria-label="Nach Tag filtern">
          {[{ day: "", count: 0 }, ...(day && !days.some((d) => d.day === day) ? [{ day, count: 0 }] : []), ...days].map((d) => (
            <button
              key={d.day || "alle"}
              type="button"
              aria-pressed={day === d.day}
              className={`flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-sm ${
                day === d.day ? "border-accent bg-accent text-white" : "border-line bg-card text-soft"
              }`}
              onClick={() => {
                setDay(d.day);
                setOpen(null);
                setSelected(new Set());
              }}
            >
              {d.day ? dayLabel(d.day, today) : "Alle Tage"}
              {d.day && <span className="text-xs opacity-70">{d.count}</span>}
            </button>
          ))}
        </div>
      )}
      {kind !== "fav" && kind !== "hd" &&
        stray.map((set) => (
          <section key={set.target} className="card space-y-2 p-3" data-testid="stray-set">
            <p className="text-sm text-soft">
              📁 Das Set „{set.name}“ hat keinen eigenen Ordner: Der Name enthielt Leerzeichen oder Sonderzeichen, darum {set.count === 1 ? "liegt das Bild" : `liegen die ${set.count} Bilder`} in „
              {set.from.join("“, „")}“.
            </p>
            <button type="button" className="btn btn-primary w-full" disabled={strayBusy} onClick={() => moveStray(set)}>
              {strayBusy ? "Verschiebe …" : `In eigenen Ordner „${set.target}“ verschieben`}
            </button>
          </section>
        ))}
      {kind !== "fav" && strayMsg && <p className="px-1 text-sm text-soft">{strayMsg}</p>}
      {kind !== "fav" && (
        <Link href="/galerie/neu-generieren" className="block px-1 text-sm text-accent underline">
          ↻ Gelöschte Sets neu generieren
        </Link>
      )}
      {kind !== "fav" && (
        <Link href="/galerie/vom-pod" className="block px-1 text-sm text-accent underline">
          ⤓ Gelöschten Ordner vom Pod zurückholen
        </Link>
      )}
      {manage && (
        <section className="card space-y-2 p-3">
          <p className="text-sm text-muted">Bilder antippen zum Auswählen. Unten herunterladen, löschen oder mit ✅ nach Check kopieren.</p>
          {!day && canDelete && folder && zipInfo && zipInfo.files > 0 && (
            <button type="button" className="btn btn-primary w-full" disabled={busy} onClick={checkFolder}>
              ✅ Ordner „{folder}“ nach Check kopieren ({zipInfo.files} {zipInfo.files === 1 ? "Datei" : "Dateien"})
            </button>
          )}
          {!day && canDelete && zipInfo && zipInfo.files > 0 && (
            <button type="button" className="btn btn-danger w-full" disabled={busy} onClick={deleteFolderAll}>
              🗑 {folder ? `Ordner „${folder}“ löschen` : "Ganze Galerie löschen"} ({zipInfo.files} {zipInfo.files === 1 ? "Datei" : "Dateien"})
            </button>
          )}
          {canDelete && (
            <button type="button" className="btn btn-ghost w-full" onClick={() => setFolderPick((v) => !v)} aria-expanded={folderPick}>
              📁 Ganze Ordner auswählen {folderPick ? "▲" : "▼"}
            </button>
          )}
          {canDelete && folderPick && (
            <div className="space-y-2">
              {!diskFolders.length && <p className="text-sm text-muted">Keine Ordner gefunden.</p>}
              <ul className="max-h-[50vh] divide-y divide-line overflow-y-auto rounded-xl border border-line">
                {diskFolders.map((f) => {
                  const depth = f.split("/").length - 1;
                  const covered = coveredBy(f);
                  const st = folderStats[f];
                  return (
                    <li key={f}>
                      <label className={`flex min-h-11 items-center gap-3 px-3 text-sm ${covered ? "opacity-50" : ""}`} style={{ paddingLeft: `${12 + depth * 20}px` }}>
                        <input type="checkbox" className="h-5 w-5" checked={pickedFolders.has(f) || !!covered} disabled={!!covered} onChange={() => togglePickFolder(f)} />
                        <span className="min-w-0 flex-1 truncate">{depth ? f.split("/").pop() : f}</span>
                        <span className="shrink-0 text-xs text-muted">{st ? `${st.files} · ${fmtBytes(st.bytes)}` : "…"}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              {pickedTop.length > 0 && (
                <button type="button" className="btn btn-primary min-h-11 w-full" disabled={busy} onClick={checkPickedFolders}>
                  ✅ {pickedTop.length} Ordner nach Check kopieren ({pickedFiles} {pickedFiles === 1 ? "Datei" : "Dateien"})
                </button>
              )}
              <div className="flex gap-2">
                {pickedFolders.size > 0 && (
                  <button type="button" className="btn btn-ghost min-h-11 px-3 text-sm" onClick={() => setPickedFolders(new Set())}>
                    Keine
                  </button>
                )}
                <button type="button" className="btn btn-danger min-h-11 flex-1" disabled={!pickedTop.length || busy} onClick={deletePickedFolders}>
                  {busy ? "Lösche …" : pickedTop.length ? `🗑 ${pickedTop.length} Ordner löschen (${pickedFiles} ${pickedFiles === 1 ? "Datei" : "Dateien"})` : "Ordner antippen zum Auswählen"}
                </button>
              </div>
            </div>
          )}
          {manageMsg && <p className="text-sm text-soft">{manageMsg}</p>}
          {cutDone && (
            <p className="text-sm text-soft">
              {cutDone.text}{" "}
              <Link href={`/schnitt?id=${cutDone.id}`} className="text-accent underline">
                Zum Schnitt
              </Link>
            </p>
          )}
          {checkMoved.length > 0 && (
            <Link href="/check" className="btn btn-ghost w-full">
              Zu Check ✅ – jetzt aussortieren
            </Link>
          )}
        </section>
      )}
      {kind === "fav" && (
        <p className="px-1 text-xs text-muted">
          {favs.length ? "Mit ◀ ▶ die Reihenfolge ändern. Im Vollbild mit ⭐ hinzufügen oder entfernen." : "Noch keine Favoriten – im Vollbild auf ☆ tippen."}
        </p>
      )}
      {wmReady && (
        <label className="card flex min-h-11 items-center gap-3 px-3 text-sm">
          <input type="checkbox" className="h-5 w-5" checked={wmOn} onChange={(e) => toggleWm(e.target.checked)} />
          <span className="flex-1">💧 mit Wasserzeichen herunterladen</span>
          <span className="text-xs text-muted">{wmOn ? "an" : "aus"}</span>
        </label>
      )}
      {kind !== "fav" && day && shown.length > 1 && (
        <button type="button" className="btn btn-ghost w-full" onClick={downloadShown}>
          📦 {dayName}{folder ? ` (${folder})` : ""} als ZIP{wm ? " 💧" : ""} ({shown.length} Dateien{next ? ", erste 1000" : ""})
        </button>
      )}
      {kind !== "fav" && !day && zipInfo && zipInfo.files > 0 && (
        <a className="btn btn-ghost w-full" href={`/api/zip?folder=${encodeURIComponent(folder)}${wm ? "&wm=1" : ""}`} download>
          📦 {folder ? `Ordner „${folder}“` : "Alles"} als ZIP{wm ? " 💧" : ""} ({zipInfo.files} Dateien, {zipInfo.bytes >= 1e9 ? `${(zipInfo.bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(zipInfo.bytes / 1e6))} MB`})
        </a>
      )}
      {kind !== "fav" && shown.length > 0 && (
        <PromptCopy key={promptsUrl} url={promptsUrl} what={[kind === "hd" ? "HD" : folder ? `Ordner „${folder}“` : day ? "" : "ganze Galerie", day ? dayName : ""].filter(Boolean).join(", ")} />
      )}
      {items && kind !== "fav" && !shown.length && <p className="px-1 text-sm text-muted">Noch keine Outputs.</p>}
      <div className="grid grid-cols-3 gap-1.5">
        {shown.map((it, i) => (
          <div key={it.promptId + it.subfolder + it.filename} className="overflow-hidden rounded-lg bg-card">
          <button
            type="button"
            className={`relative block aspect-square w-full overflow-hidden ${manage && selected.has(keyOf(it)) ? "ring-4 ring-inset ring-accent" : ""}`}
            onClick={() => (manage ? toggleSelect(it) : setOpen(i))}
          >
            {favKeys.has(keyOf(it)) && kind !== "fav" && <span className="absolute left-1 top-1 z-10 text-sm drop-shadow">⭐</span>}
            {manage && (
              <span
                className={`absolute right-1.5 top-1.5 z-10 flex h-6 w-6 items-center justify-center rounded-full border-2 text-xs font-bold ${selected.has(keyOf(it)) ? "border-accent bg-accent text-white" : "border-white/80 bg-black/40"}`}
                aria-hidden
              >
                {selected.has(keyOf(it)) ? "✓" : ""}
              </span>
            )}
            {it.kind === "video" ? (
              <>
                <video src={viewUrl(it) + "#t=0.1"} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-xs">▶</span>
              </>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={viewUrl(it, { preview: "webp;60" })} alt={it.label} loading="lazy" className="h-full w-full object-cover" />
            )}
          </button>
          {kind === "fav" && (
            <div className="flex items-center justify-between bg-black/60 text-sm">
              <button type="button" className="px-3 py-2 disabled:opacity-30" disabled={i === 0} onClick={() => moveFav(i, -1)} aria-label="nach vorne">
                ◀
              </button>
              <span className="text-xs text-muted">{i + 1}</span>
              <button type="button" className="px-3 py-2 disabled:opacity-30" disabled={i === shown.length - 1} onClick={() => moveFav(i, 1)} aria-label="nach hinten">
                ▶
              </button>
            </div>
          )}
          </div>
        ))}
      </div>
      {kind !== "fav" && next && (
        <div ref={sentinel} className="py-2">
          <button type="button" className="btn btn-ghost w-full" disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? "Lade …" : "Mehr laden"}
          </button>
        </div>
      )}

      {manage && (
        <div className="sticky-action">
          <div className="card p-2 shadow-lg shadow-black/40">
            {/* Zahl in eigener Zeile: neben sechs Knöpfen ist am Handy kein Platz mehr */}
            <p className="px-1 pb-1.5 text-xs text-muted">{selectedItems.length} ausgewählt</p>
            <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="btn btn-ghost min-h-11 flex-1 px-2 text-sm"
              onClick={() => setSelected(selectedItems.length === shown.length ? new Set() : new Set(shown.map(keyOf)))}
            >
              {selectedItems.length === shown.length && shown.length ? "Keine" : "Alle"}
            </button>
            <button type="button" className="btn btn-ghost min-h-11 flex-1 gap-1 whitespace-nowrap px-1 text-sm" disabled={!selectedItems.length || busy} onClick={downloadSelected} aria-label="Herunterladen">
              ⬇{selectedItems.length > 1 ? "ZIP" : ""}
            </button>
            {kind !== "hd" && (
              <button type="button" className="btn btn-ghost min-h-11 flex-1 px-2 text-sm font-semibold" disabled={!hdIds.length || busy} onClick={() => setHdOpen(true)} aria-label="In HD neu erstellen">
                HD
              </button>
            )}
            <button type="button" className="btn btn-ghost min-h-11 flex-1 px-2" disabled={!cutItems.length || busy} onClick={() => setCutOpen(true)} aria-label="Zum Schnitt hinzufügen">
              ✂️
            </button>
            {canDelete && (
              <button type="button" className="btn btn-ghost min-h-11 flex-1 px-2" disabled={!selectedItems.length || busy} onClick={checkSelected} aria-label="Nach Check kopieren">
                ✅
              </button>
            )}
            {canDelete && (
              <button type="button" className="btn btn-danger min-h-11 flex-1 px-2" disabled={!selectedItems.length || busy} onClick={deleteSelected} aria-label="Löschen">
                {busy ? "…" : "🗑"}
              </button>
            )}
            </div>
          </div>
        </div>
      )}

      {cutOpen && (
        <AddToCut
          items={cutItems}
          onClose={() => setCutOpen(false)}
          onDone={(cut, added) => {
            setCutOpen(false);
            setSelected(new Set());
            setManageMsg(null);
            setCutDone({ id: cut.id, text: `${added} ${added === 1 ? "Video" : "Videos"} zu „${cut.name}“ hinzugefügt.` });
          }}
        />
      )}

      {hdOpen && (
        <HdDialog
          promptIds={hdIds}
          onClose={() => setHdOpen(false)}
          onDone={(r) => {
            setHdOpen(false);
            setSelected(new Set());
            const n = r.promptIds.length;
            setManageMsg(
              `${n} ${n === 1 ? "Clip" : "Clips"} in HD eingereiht${r.podId ? ` auf Pod ${r.podId}` : ""} – fertig erscheinen sie unter „HD“.` +
                (r.skipped.length ? ` ${r.skipped.length} ausgelassen.` : "") +
                (r.failed.length ? ` ${r.failed.length} nicht eingereiht: ${r.failed[0].name} – ${r.failed[0].error}` : ""),
            );
          }}
        />
      )}

      {current && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black"
          style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
          onTouchStart={(e) => (touch.current = e.touches[0].clientX)}
          onTouchEnd={(e) => {
            if (touch.current === null) return;
            const dx = e.changedTouches[0].clientX - touch.current;
            if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
            touch.current = null;
          }}
        >
          <div className="flex items-center justify-between gap-2 p-3 text-sm">
            <span className="min-w-0 truncate">
              {current.label}
              {current.seed !== null && <span className="text-muted"> · Seed {current.seed}</span>}
              {current.durationMs !== null && <span className="text-muted"> · ⏱ {formatDuration(current.durationMs)}</span>}
            </span>
            <span className="flex shrink-0 gap-2">
              <button
                type="button"
                className={`btn px-3 ${favKeys.has(keyOf(current)) ? "border border-amber-400/60 bg-amber-400/15" : "btn-ghost"}`}
                onClick={() => toggleFav(current)}
                aria-label={favKeys.has(keyOf(current)) ? "Aus Favoriten entfernen" : "Zu Favoriten"}
              >
                {favKeys.has(keyOf(current)) ? "⭐" : "☆"}
              </button>
              <button type="button" className="btn btn-ghost px-3" onClick={() => setOpen(null)} aria-label="Schließen">
                ✕
              </button>
            </span>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center">
            {current.kind === "video" ? (
              <video key={current.promptId + current.filename} src={viewUrl(current)} controls playsInline autoPlay className="max-h-full max-w-full" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={viewUrl(current)} alt={current.label} className="max-h-full max-w-full object-contain" />
            )}
          </div>
          {deleteError && <p className="px-3 text-center text-sm text-red-300">{deleteError}</p>}
          <div className={`grid gap-2 p-3 ${canDelete || kind === "fav" ? "grid-cols-[auto_1fr_1fr]" : "grid-cols-2"}`}>
            {kind === "fav" && (
              <button
                type="button"
                className="btn btn-danger px-3"
                aria-label="Aus Favoriten löschen"
                onClick={() => {
                  const onlyHere = current.type === "favorite";
                  if (
                    !window.confirm(
                      onlyHere
                        ? `„${current.filename}“ aus den Favoriten löschen? Es ist nur noch hier gespeichert und danach endgültig weg.`
                        : `„${current.filename}“ aus den Favoriten entfernen? In der Galerie bleibt es.`,
                    )
                  )
                    return;
                  const gone = current;
                  saveFavs(favs.filter((f) => keyOf(f) !== keyOf(gone)));
                  setOpen((o) => (o === null || shown.length <= 1 ? null : Math.min(o, shown.length - 2)));
                }}
              >
                🗑
              </button>
            )}
            {canDelete && kind !== "fav" && (
              <button
                type="button"
                className="btn btn-danger px-3"
                aria-label="Löschen"
                onClick={async () => {
                  const isFav = favKeys.has(keyOf(current));
                  if (!window.confirm(`„${current.filename}“ wirklich löschen?${isFav ? "\n\nEs ist ein Favorit und bleibt unter ⭐ erhalten." : ""}`)) return;
                  setDeleteError(null);
                  try {
                    await api(`/api/files?${new URLSearchParams({ filename: current.filename, subfolder: current.subfolder })}`, { method: "DELETE" });
                    const gone = current;
                    setItems((list) => (list ?? []).filter((i) => !(i.filename === gone.filename && i.subfolder === gone.subfolder)));
                    loadFavs();
                    // beim nächsten Bild bleiben bzw. schließen, wenn es das letzte war
                    setOpen((o) => (o === null || shown.length <= 1 ? null : Math.min(o, shown.length - 2)));
                  } catch (err) {
                    setDeleteError((err as Error).message);
                  }
                }}
              >
                🗑
              </button>
            )}
            <a className="btn btn-ghost" href={dl(current)}>
              Download
            </a>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!current.hasSettings}
              onClick={() => {
                // „Bild animieren“ hat zwei Engines: Wan und MiniMax H3 (dessen Clips liegen unter animieren/)
                const animateH3 = current.generator === "h3" && /^animieren(\/|$)/.test(current.subfolder ?? "");
                const page = current.generator === "wan" ? "animieren?engine=wan&" : animateH3 ? "animieren?engine=h3&" : current.kind === "video" || current.generator === "h3" ? "video?" : "bild?";
                router.push(`/${page}from=${current.promptId}`);
              }}
            >
              Einstellungen übernehmen
            </button>
          </div>
          {current.kind === "image" && !/\.gif$/i.test(current.filename) && (
            <div className="px-3 pb-2">
              <button
                type="button"
                className="btn btn-ghost w-full"
                onClick={() =>
                  router.push(`/animieren?${new URLSearchParams({ filename: current.filename, subfolder: current.subfolder, type: current.type })}`)
                }
              >
                🎞️ Animieren
              </button>
            </div>
          )}
          <p className="pb-2 text-center text-xs text-muted">
            {open! + 1} / {shown.length} · wischen zum Blättern
          </p>
        </div>
      )}
    </main>
  );
}
