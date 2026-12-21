"use client";

import Link from "next/link";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { JobTracker, type Submitted } from "@/components/JobTracker";
import { PasteButton } from "@/components/PasteButton";
import { ComfyDown, ErrorBox, Field, NodeErrors, NumberInput, ProgressBar, Section, Segmented, Select, Slider, Toggle, WarnBox } from "@/components/ui";
import {
  ANIMATE_MAX_SECONDS,
  ANIMATE_MIN_SECONDS,
  ANIMATE_QUALITIES,
  type AnimateSettings,
  type AnimateTemplate,
  WAN_FILES,
  WAN_TOTAL_GB,
  type WanLora,
  animateSize,
  ANIMATE_SMOOTH,
  NAG_DEFAULT,
  NAG_MAX,
  defaultAnimateSettings,
  activeWanLoras,
  isBaseWanLora,
  pairedLora,
  parseTemplatesText,
} from "@/lib/animate";
import { api, ApiError, loadLocal, saveLocal, viewUrl } from "@/lib/client";
import type { JobRecord } from "@/lib/types";
import type { AnimateStatus } from "@/lib/server/animate";
import type { DownloadJob, Resolved } from "@/lib/server/downloads";

const STORAGE_KEY = "pf.animate.v1";
const gb = (b: number) => `${(b / 1e9).toFixed(1)} GB`;

const splitName = (filename: string) => {
  const i = filename.lastIndexOf("/");
  return { filename: i >= 0 ? filename.slice(i + 1) : filename, subfolder: i >= 0 ? filename.slice(0, i) : "", type: "input" };
};

function imageDims(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error("Bild lässt sich nicht lesen"));
    img.src = src;
  });
}

/** Wan 2.2. `top` = Engine-Umschalter der Seite, `onModelsChanged` = Modelle wurden geladen */
export function AnimateForm({ top, onModelsChanged }: { top?: ReactNode; onModelsChanged?: () => void } = {}) {
  const params = useSearchParams();
  const [s, setS] = useState<AnimateSettings>(defaultAnimateSettings);
  const [loaded, setLoaded] = useState(false);
  const [lastSeed, setLastSeed] = useState<number | null>(null);
  const set = (patch: Partial<AnimateSettings>) => setS((x) => ({ ...x, ...patch }));

  const [status, setStatus] = useState<AnimateStatus | null>(null);
  const [statusError, setStatusError] = useState<ApiError | null>(null);
  const [templates, setTemplates] = useState<AnimateTemplate[]>([]);
  const [downloads, setDownloads] = useState<DownloadJob[]>([]);
  const [dlErrors, setDlErrors] = useState<string[]>([]);
  /** LoRA-Dateien, deren Download hier gestartet wurde (Fortschritt anzeigen) */
  const [loraDl, setLoraDl] = useState<string[]>([]);
  const [loraMsg, setLoraMsg] = useState<string[]>([]);
  const [loraBusy, setLoraBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{ message: string; nodeErrors?: Record<string, unknown>; comfyDown?: boolean } | null>(null);
  const [submitted, setSubmitted] = useState<Submitted | null>(null);
  const [tplMsg, setTplMsg] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  const loadStatus = useCallback(async (refresh = false) => {
    try {
      setStatus(await api<AnimateStatus>(`/api/animate${refresh ? "?refresh=1" : ""}`));
      setStatusError(null);
    } catch (err) {
      setStatusError(err as ApiError);
    }
  }, []);

  // --- Startbild ----------------------------------------------------------------------
  const uploadBlob = useCallback(async (blob: Blob, name: string) => {
    setUploading(true);
    setUploadError(null);
    try {
      const local = URL.createObjectURL(blob);
      const dims = await imageDims(local);
      const form = new FormData();
      form.append("file", new File([blob], name, { type: blob.type || "image/png" }));
      const r = await api<{ filename: string }>("/api/upload", { method: "POST", body: form });
      setPreview(local);
      set({ image: r.filename, imageWidth: dims.width, imageHeight: dims.height });
    } catch (err) {
      setUploadError((err as Error).message);
    } finally {
      setUploading(false);
    }
  }, []);

  useEffect(() => {
    const stored = loadLocal<{ s: AnimateSettings; lastSeed: number | null }>(STORAGE_KEY, { s: defaultAnimateSettings(), lastSeed: null });
    const restored = { ...defaultAnimateSettings(), ...stored.s };
    // Gespeichert vor Lightning 1022 + NAG (kein nagScale): „Mehr Bewegung“ war dort zu hektisch,
    // 48 fps „schwamm“ – einmalig auf die neuen Standards setzen
    if (stored.s.nagScale === undefined) Object.assign(restored, { moreMotion: false, interpMultiplier: 2 });
    setS(restored);
    setLastSeed(stored.lastSeed);
    if (restored.image) setPreview(viewUrl(splitName(restored.image)));
    setLoaded(true);
    loadStatus();
    api<{ templates: AnimateTemplate[] }>("/api/animate/templates")
      .then((r) => setTemplates(r.templates))
      .catch(() => {});

    // Aus der Galerie: Bild holen und als Startbild hochladen
    const filename = params.get("filename");
    if (filename) {
      const f = { filename, subfolder: params.get("subfolder") ?? "", type: params.get("type") ?? "output" };
      fetch(viewUrl(f))
        .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(`Bild nicht ladbar (HTTP ${res.status})`))))
        .then((blob) => uploadBlob(blob, filename))
        .catch((err) => setUploadError((err as Error).message));
    }
    // „Einstellungen übernehmen“ aus der Galerie
    const from = params.get("from");
    if (from)
      api<{ job: JobRecord | null }>(`/api/jobs/${from}`)
        .then(({ job }) => {
          if (job?.generator !== "wan") return;
          const js = job.settings as AnimateSettings;
          setS({ ...defaultAnimateSettings(), ...js, seed: job.seed });
          if (js.image) setPreview(viewUrl(splitName(js.image)));
        })
        .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (loaded) saveLocal(STORAGE_KEY, { s, lastSeed });
  }, [loaded, s, lastSeed]);

  // --- Modelle bei Bedarf laden -------------------------------------------------------
  const wanNames = new Set(WAN_FILES.map((f) => f.filename));
  const ourDownloads = downloads.filter((d) => wanNames.has(d.filename));
  // je Datei nur der neueste Versuch (Liste ist neueste zuerst)
  const loraDownloads = downloads.filter((d, i) => loraDl.includes(d.filename) && downloads.findIndex((x) => x.filename === d.filename) === i);
  const downloading = [...ourDownloads, ...loraDownloads].some((d) => d.status === "running");
  const missingFiles = status?.missingFiles ?? [];

  const pollDownloads = useCallback(async () => {
    try {
      setDownloads((await api<{ downloads: DownloadJob[] }>("/api/models/downloads")).downloads);
    } catch {}
  }, []);
  useEffect(() => {
    if (!missingFiles.length && !loraDl.length) return;
    pollDownloads();
    const t = setInterval(pollDownloads, 3000);
    return () => clearInterval(t);
  }, [missingFiles.length, loraDl.length, pollDownloads]);
  // Sobald alle Downloads durch sind, den Pod neu fragen
  const wasDownloading = useRef(false);
  useEffect(() => {
    if (wasDownloading.current && !downloading) {
      loadStatus(true);
      onModelsChanged?.();
    }
    wasDownloading.current = downloading;
  }, [downloading, loadStatus, onModelsChanged]);

  const loadModels = async () => {
    setDlErrors([]);
    const items = WAN_FILES.filter((f) => missingFiles.includes(f.filename)).map((f) => ({
      url: f.url,
      type: f.type,
      filename: f.filename,
      sizeBytes: f.sizeBytes,
      title: "Wan 2.2 I2V (Animieren)",
      use: "video" as const,
    }));
    try {
      const r = await api<{ downloads: DownloadJob[]; errors?: string[] }>("/api/models/downloads", { method: "POST", json: { items } });
      setDlErrors((r.errors ?? []).filter((e) => !/gibt es schon|Läuft schon/.test(e)));
      await pollDownloads();
    } catch (err) {
      setDlErrors([(err as Error).message]);
    }
  };

  // --- Vorlagen -----------------------------------------------------------------------
  const current = templates.find((t) => t.id === s.templateId) ?? null;
  const applyTemplate = (t: AnimateTemplate) =>
    set({ templateId: t.id, templateName: t.name, prompt: t.prompt, loras: t.loras.map((l) => ({ ...l })), seconds: t.seconds });

  const saveTemplate = async (asNew: boolean) => {
    const name = asNew ? window.prompt("Name der neuen Vorlage", "") : current?.name;
    if (!name?.trim()) return;
    const hint = asNew ? (window.prompt("Wozu passt das Bild? (z. B. „stehend, von vorne“)", "") ?? "") : (current?.hint ?? "");
    try {
      const r = await api<{ template: AnimateTemplate; templates: AnimateTemplate[] }>("/api/animate/templates", {
        method: "PUT",
        json: { template: { id: asNew ? undefined : current?.id, name, hint, prompt: s.prompt, loras: s.loras, seconds: s.seconds } },
      });
      setTemplates(r.templates);
      set({ templateId: r.template.id, templateName: r.template.name });
      setTplMsg(`Vorlage „${r.template.name}“ gespeichert.`);
    } catch (err) {
      setTplMsg((err as Error).message);
    }
  };
  const editTemplateMeta = async () => {
    if (!current) return;
    const name = window.prompt("Name", current.name);
    if (name === null) return;
    const hint = window.prompt("Wozu passt das Bild?", current.hint);
    if (hint === null) return;
    const r = await api<{ template: AnimateTemplate; templates: AnimateTemplate[] }>("/api/animate/templates", {
      method: "PUT",
      json: { template: { ...current, name, hint } },
    });
    setTemplates(r.templates);
    set({ templateName: r.template.name });
  };
  const removeTemplate = async () => {
    if (!current || !window.confirm(`Vorlage „${current.name}“ löschen?`)) return;
    const r = await api<{ templates: AnimateTemplate[] }>(`/api/animate/templates?id=${encodeURIComponent(current.id)}`, { method: "DELETE" });
    setTemplates(r.templates);
    set({ templateId: null, templateName: undefined });
  };
  /** Vorlagen aus der Zwischenablage (z. B. von Grok): gleicher Name = überschreiben, sonst neu */
  const importTemplates = async (text: string) => {
    const { templates: parsed, error } = parseTemplatesText(text);
    if (error) return setTplMsg(error);
    let list = templates;
    let firstId: string | null = null;
    try {
      for (const t of parsed) {
        const same = list.find((x) => x.name.trim().toLowerCase() === (t.name ?? "").trim().toLowerCase());
        const r = await api<{ template: AnimateTemplate; templates: AnimateTemplate[] }>("/api/animate/templates", {
          method: "PUT",
          json: { template: { ...t, id: same?.id } },
        });
        list = r.templates;
        firstId ??= r.template.id;
      }
    } catch (err) {
      return setTplMsg((err as Error).message);
    }
    setTemplates(list);
    const first = list.find((t) => t.id === firstId);
    if (first) applyTemplate(first);
    setPasteText("");
    setTplMsg(`${parsed.length === 1 ? `Vorlage „${first?.name}“` : `${parsed.length} Vorlagen`} übernommen.`);
    // LoRAs der neuen Vorlagen gleich auf den Pod laden
    if (status) await loadMissingLoras(parsed.flatMap((t) => t.loras ?? []), list);
  };

  /**
   * Fehlende LoRAs über ihren Link (von Grok) auf den Video-Pod laden. Heißt die Datei auf Civitai
   * anders als angegeben, wird der echte Name in Formular und Vorlagen eingetragen.
   */
  const loadMissingLoras = async (loras: WanLora[], list: AnimateTemplate[] = templates) => {
    const have = new Set(status?.loras ?? []);
    // nach Link gruppieren; ohne Link ("") sucht der Pod auf Civitai nach dem Dateinamen
    const byUrl = new Map<string, { name: string; side: "high" | "low" }[]>();
    for (const l of activeWanLoras(loras))
      for (const side of ["high", "low"] as const) {
        const name = l[side];
        const key = l.url ?? "";
        if (!name || have.has(name) || byUrl.get(key)?.some((w) => w.name === name)) continue;
        byUrl.set(key, [...(byUrl.get(key) ?? []), { name, side }]);
      }
    if (!byUrl.size) return setLoraMsg(["Alle LoRAs sind schon auf dem Pod."]);
    setLoraBusy(true);
    setLoraMsg([`Suche ${[...byUrl.values()].flat().length} LoRA-Dateien …`]);
    const msgs: string[] = [];
    const items: { url: string; type: "lora"; filename: string; sizeBytes: number | null; title: string; use: "video" }[] = [];
    const rename: Record<string, string> = {};
    const notFound: string[] = [];
    for (const [url, wanted] of byUrl) {
      try {
        const r = await api<{ found: { name: string; file: (Resolved["files"][number] & { title: string }) | null; error?: string }[] }>(
          "/api/models/resolve",
          { method: "POST", json: { url: url || undefined, find: wanted } },
        );
        for (const { name, file, error } of r.found) {
          if (!file) {
            notFound.push(`${name} (${error ?? "nicht gefunden"})`);
            continue;
          }
          if (file.filename !== name) rename[name] = file.filename;
          if (!have.has(file.filename) && !items.some((i) => i.filename === file.filename))
            items.push({ url: file.url, type: "lora", filename: file.filename, sizeBytes: file.sizeBytes, title: file.title, use: "video" });
        }
      } catch (err) {
        msgs.push(`${wanted.map((w) => w.name).join(", ")}: ${(err as Error).message}`);
      }
    }
    if (notFound.length) msgs.push(`Nicht gefunden – bitte von Hand über „Modelle laden“ holen oder Grok nach dem richtigen Link fragen: ${notFound.join(", ")}`);
    if (items.length) {
      try {
        const r = await api<{ errors?: string[] }>("/api/models/downloads", { method: "POST", json: { items } });
        msgs.push(...(r.errors ?? []).filter((e) => !/gibt es schon|Läuft schon/.test(e)));
        setLoraDl((cur) => [...new Set([...cur, ...items.map((i) => i.filename)])]);
        msgs.unshift(`${items.length} LoRA-Datei${items.length === 1 ? " wird" : "en werden"} auf den Pod geladen …`);
        await pollDownloads();
      } catch (err) {
        msgs.push((err as Error).message);
      }
    }
    if (Object.keys(rename).length) {
      const fix = (ls: WanLora[]) => ls.map((l) => ({ ...l, high: rename[l.high] ?? l.high, low: rename[l.low] ?? l.low }));
      setS((x) => ({ ...x, loras: fix(x.loras) }));
      let next = list;
      for (const t of list) {
        if (!t.loras.some((l) => rename[l.high] || rename[l.low])) continue;
        try {
          next = (await api<{ templates: AnimateTemplate[] }>("/api/animate/templates", { method: "PUT", json: { template: { ...t, loras: fix(t.loras) } } })).templates;
        } catch {}
      }
      setTemplates(next);
      msgs.push(`Dateinamen korrigiert: ${Object.entries(rename).map(([a, b]) => `${a} → ${b}`).join(", ")}`);
    }
    setLoraMsg([...new Set(msgs)]);
    setLoraBusy(false);
  };
  const missingTemplateLoras = [
    ...new Set(
      templates.flatMap((t) => activeWanLoras(t.loras).flatMap((l) => [l.high, l.low])).filter((n) => n && status && !status.loras.includes(n)),
    ),
  ];

  const changed =
    !!current &&
    (current.prompt !== s.prompt || current.seconds !== s.seconds || JSON.stringify(current.loras) !== JSON.stringify(s.loras));

  // --- LoRAs --------------------------------------------------------------------------
  const loraOptions = [{ value: "", label: "– keine –" }, ...(status?.loras ?? []).filter((l) => !isBaseWanLora(l))];
  const allLoras = status?.loras ?? [];
  const setLora = (i: number, patch: Partial<WanLora>) => set({ loras: s.loras.map((l, j) => (j === i ? { ...l, ...patch } : l)) });

  // --- Generieren ---------------------------------------------------------------------
  const generate = async () => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const r = await api<{ promptIds: string[]; seeds: number[] }>("/api/animate", { method: "POST", json: { settings: s } });
      setSubmitted({ promptIds: r.promptIds, seeds: r.seeds, kind: "video" });
      setLastSeed(r.seeds[0] ?? null);
    } catch (err) {
      const e = err as ApiError;
      setSubmitError({ message: e.message, nodeErrors: e.data?.node_errors as Record<string, unknown> | undefined, comfyDown: e.comfyDown });
    } finally {
      setSubmitting(false);
    }
  };

  const size = s.image ? animateSize(s.imageWidth, s.imageHeight, s.quality) : null;
  const blocked = !!status && (status.missingNodes.length > 0 || missingFiles.length > 0);

  if (statusError?.comfyDown && !status) return (
    <main className="page">
      {top}
      <ComfyDown onRetry={() => loadStatus(true)} />
    </main>
  );

  return (
    <main className="page">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Bild animieren</h1>
        <Link href="/video" className="text-sm text-muted underline">
          ← Video
        </Link>
      </div>
      {top}
      <p className="text-sm text-muted">Wan 2.2 · Bild hochladen, Vorlage wählen, fertig. Ergebnis als MP4 und GIF.</p>

      {statusError && !statusError.comfyDown && <ErrorBox>{statusError.message}</ErrorBox>}

      {status && status.missingNodes.length > 0 && (
        <ErrorBox>
          Auf dem Video-Pod fehlen Nodes: {status.missingNodes.join(", ")}. ComfyUI aktualisieren bzw. Setup „video“ neu laufen lassen.
        </ErrorBox>
      )}

      {status && missingFiles.length > 0 && (
        <div className="card space-y-3 p-4">
          <p className="font-semibold">Animations-Modelle sind nicht auf dem Pod</p>
          <p className="text-sm text-muted">
            Einmal pro Pod laden: {missingFiles.length} Dateien, zusammen bis zu {WAN_TOTAL_GB} GB. Dauert je nach Pod ein paar Minuten und läuft weiter, auch wenn du die Seite
            schließt.
          </p>
          {ourDownloads.map((d) => (
            <div key={d.id} className="space-y-1 text-xs">
              <div className="flex justify-between gap-2">
                <span className="min-w-0 truncate">{d.filename}</span>
                <span className="shrink-0 text-muted">
                  {d.status === "running" ? `${gb(d.received)}${d.total ? ` / ${gb(d.total)}` : ""} · ${(d.speed / 1e6).toFixed(0)} MB/s` : d.status === "done" ? "fertig" : d.error ?? d.status}
                </span>
              </div>
              {d.status === "running" && <ProgressBar value={d.received} max={d.total ?? 0} />}
            </div>
          ))}
          {dlErrors.length > 0 && <ErrorBox>{dlErrors.join(" · ")}</ErrorBox>}
          <div className="flex gap-2">
            <button type="button" className="btn btn-primary flex-1" disabled={downloading} onClick={loadModels}>
              {downloading ? "Lädt …" : "⬇ Modelle laden"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => loadStatus(true)}>
              ↻
            </button>
          </div>
        </div>
      )}

      <Section title="Startbild" defaultOpen right={s.image ? "✓" : undefined}>
        {preview && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview} alt="Startbild" className="mx-auto max-h-80 rounded-lg" />
        )}
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) uploadBlob(f, f.name);
            e.target.value = "";
          }}
        />
        <div className="flex gap-2">
          <button type="button" className="btn btn-ghost flex-1" disabled={uploading} onClick={() => fileInput.current?.click()}>
            {uploading ? "Lädt hoch …" : s.image ? "Anderes Bild" : "📷 Bild wählen"}
          </button>
          <Link href="/galerie" className="btn btn-ghost flex-1 text-center">
            Aus Galerie
          </Link>
        </div>
        {uploadError && <ErrorBox>{uploadError}</ErrorBox>}
        <p className="text-xs text-muted">Nur für deine generierten Figuren (erwachsen), nicht für Fotos echter Personen.</p>
      </Section>

      <Section title="Vorlage" defaultOpen right={current?.name}>
        {templates.length === 0 && <p className="text-sm text-muted">Noch keine Vorlagen.</p>}
        <div className="grid grid-cols-2 gap-2">
          {templates.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => applyTemplate(t)}
              className={`rounded-xl border p-3 text-left text-sm transition ${t.id === s.templateId ? "border-accent bg-accent/15" : "border-line bg-bg"}`}
            >
              <span className="block font-medium">{t.name}</span>
              {t.hint && <span className="mt-0.5 block text-xs text-muted">{t.hint}</span>}
              {!t.prompt.trim() && <span className="mt-1 block text-xs text-amber-300">Prompt fehlt noch</span>}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          {current && (
            <>
              <button type="button" className="btn btn-ghost" disabled={!changed} onClick={() => saveTemplate(false)}>
                In „{current.name}“ speichern
              </button>
              <button type="button" className="btn btn-ghost" onClick={editTemplateMeta}>
                Umbenennen
              </button>
              <button type="button" className="btn btn-ghost" onClick={removeTemplate}>
                🗑
              </button>
            </>
          )}
          <button type="button" className="btn btn-ghost" onClick={() => saveTemplate(true)}>
            + Als neue Vorlage
          </button>
        </div>
        <PasteButton block label="📋 Vorlage einfügen (z. B. von Grok)" onPaste={importTemplates} />
        <details className="text-sm">
          <summary className="cursor-pointer text-muted">Einfügen klappt nicht? Hier manuell einfügen</summary>
          <textarea className="input mt-2 min-h-24 font-mono text-xs" value={pasteText} onChange={(e) => setPasteText(e.target.value)} placeholder='{"name": …, "prompt": …, "loras": […]}' />
          <button type="button" className="btn btn-ghost mt-2 w-full" disabled={!pasteText.trim()} onClick={() => importTemplates(pasteText)}>
            Übernehmen
          </button>
        </details>
        {tplMsg && <p className="text-xs text-muted">{tplMsg}</p>}
        {missingTemplateLoras.length > 0 && (
          <button type="button" className="btn btn-ghost w-full" disabled={loraBusy} onClick={() => loadMissingLoras(templates.flatMap((t) => t.loras))}>
            {loraBusy ? "Suche Dateien …" : `⬇ Fehlende LoRAs aller Vorlagen laden (${missingTemplateLoras.length})`}
          </button>
        )}
      </Section>

      <Section title="Bewegung" defaultOpen>
        <Field
          label="Prompt"
          hint="Englisch. Bewegung mit Tempo beschreiben (slowly, gently, smooth continuous motion). Nicht: says, speaks, sings, laughs, whispers – das lässt sie reden. Ausdruck über Augen und Kopf („soft smile with closed lips“)."
        >
          <textarea className="input min-h-28" value={s.prompt} onChange={(e) => set({ prompt: e.target.value })} placeholder="Bewegung beschreiben …" />
        </Field>
        <div className="space-y-3">
          <p className="text-sm font-medium text-soft">Motion-LoRAs</p>
          {(loraMsg.length > 0 || loraDownloads.length > 0) && (
            <div className="space-y-2 rounded-xl border border-line p-3 text-xs">
              {loraMsg.map((m, i) => (
                <p key={i} className={/^\d+ LoRA|^Alle|korrigiert/.test(m) ? "text-muted" : "text-amber-200"}>
                  {m}
                </p>
              ))}
              {loraDownloads.map((d) => (
                <div key={d.id} className="space-y-1">
                  <div className="flex justify-between gap-2">
                    <span className="min-w-0 break-all">{d.filename}</span>
                    <span className="shrink-0 text-muted">
                      {d.status === "running"
                        ? `${gb(d.received)}${d.total ? ` / ${gb(d.total)}` : ""} · ${(d.speed / 1e6).toFixed(0)} MB/s`
                        : d.status === "done"
                          ? "fertig"
                          : d.status === "error"
                            ? "Fehler"
                            : d.status}
                    </span>
                  </div>
                  {d.status === "error" && d.error && <p className="text-amber-200">{d.error}</p>}
                  {d.status === "running" && <ProgressBar value={d.received} max={d.total ?? 0} />}
                </div>
              ))}
            </div>
          )}
          {s.loras.map((l, i) => (
            <div key={i} className="space-y-2 rounded-xl border border-line p-3">
              <Field label="High-Noise">
                <Select
                  value={l.high}
                  options={loraOptions}
                  onChange={(v) => setLora(i, { high: v, low: l.low || pairedLora(v, allLoras, "low") })}
                />
              </Field>
              <Field label="Low-Noise">
                <Select value={l.low} options={loraOptions} onChange={(v) => setLora(i, { low: v, high: l.high || pairedLora(v, allLoras, "high") })} />
              </Field>
              {status && [l.high, l.low].some((n) => n && !allLoras.includes(n)) && (
                <WarnBox>
                  Nicht auf dem Pod: {[l.high, l.low].filter((n) => n && !allLoras.includes(n)).join(", ")}.
                  <span className="mt-2 flex flex-wrap items-center gap-3">
                    {(
                      <button type="button" className="rounded-lg border border-amber-300/50 px-2.5 py-1" disabled={loraBusy} onClick={() => loadMissingLoras([l])}>
                        {loraBusy ? "…" : "⬇ Jetzt laden"}
                      </button>
                    )}
                    <Link href={l.url ? `/modelle?url=${encodeURIComponent(l.url)}` : "/modelle"} className="underline">
                      {l.url ? "von Hand über „Modelle laden“" : "Über „Modelle laden“ holen"}
                    </Link>
                  </span>
                </WarnBox>
              )}
              <Field label="Stärke">
                <Slider value={l.strength} min={0} max={2} step={0.05} onChange={(v) => setLora(i, { strength: v })} />
              </Field>
              <div className="flex items-center justify-between">
                <Toggle checked={l.enabled} onChange={(v) => setLora(i, { enabled: v })} label="Aktiv" />
                <button type="button" className="btn btn-ghost text-sm" onClick={() => set({ loras: s.loras.filter((_, j) => j !== i) })}>
                  Entfernen
                </button>
              </div>
            </div>
          ))}
          <button type="button" className="btn btn-ghost w-full" onClick={() => set({ loras: [...s.loras, { high: "", low: "", strength: 1, enabled: true }] })}>
            + LoRA hinzufügen
          </button>
          <p className="text-xs text-muted">
            Wan-2.2-LoRAs bestehen meist aus zwei Dateien (High + Low). Laden über{" "}
            <Link href="/modelle" className="underline">
              Modelle laden
            </Link>{" "}
            als Video-LoRA.
          </p>
        </div>
      </Section>

      <Section title="Einstellungen">
        <Field label="Dauer" right={`${s.seconds} s`}>
          <Slider value={s.seconds} min={ANIMATE_MIN_SECONDS} max={ANIMATE_MAX_SECONDS} onChange={(v) => set({ seconds: v })} />
        </Field>
        <Field label="Qualität" hint={size ? `Video ${size.width}×${size.height}, Seitenverhältnis wie das Bild` : undefined}>
          <Segmented value={s.quality} options={ANIMATE_QUALITIES.map((q) => ({ value: q.value, label: q.label }))} onChange={(v) => set({ quality: v })} />
        </Field>
        <Toggle
          checked={s.moreMotion !== false}
          onChange={(v) => set({ moreMotion: v })}
          label="Mehr Bewegung"
          hint="Ein Schritt ohne Lightning vorab. Nur einschalten, wenn die Bewegung zu steif oder wie Zeitlupe wirkt. Etwas langsamer."
        />
        <Field
          label="Flüssigkeit (RIFE)"
          hint={status && !status.interpModel ? "RIFE fehlt auf dem Pod (kommt mit Setup „video“) – bleibt bei 16 fps." : "Rechnet Zwischenbilder, kostet kaum Zeit."}
        >
          {(!status || status.interpModel) && (
            <Segmented
              value={s.interpolate === false ? "1" : "2"}
              options={ANIMATE_SMOOTH.map((o) => ({ value: o.value, label: o.label }))}
              onChange={(v) => set(v === "1" ? { interpolate: false } : { interpolate: true, interpMultiplier: Number(v) })}
            />
          )}
        </Field>
        <Toggle
          checked={s.quietMouth !== false}
          onChange={(v) => set({ quietMouth: v })}
          label="Mund ruhig (nicht reden)"
          hint={
            status && !status.nag
              ? "NAG (KJNodes) fehlt auf dem Pod – wirkt dann nur über den Prompt (Setup „video“ installiert KJNodes)."
              : "NAG macht den Negativ-Prompt auch mit Lightning wirksam, dazu ein ruhiger Lippen-Satz im Prompt. Aus, wenn sie etwas sagen soll."
          }
        />
        {s.quietMouth !== false && (!status || status.nag) && (
          <Field label="NAG-Stärke" right={String(s.nagScale ?? NAG_DEFAULT)} hint="Mund bewegt sich noch → höher (z. B. 15). Über ~20 gibt es Artefakte.">
            <Slider value={s.nagScale ?? NAG_DEFAULT} min={0} max={NAG_MAX} onChange={(v) => set({ nagScale: v })} />
          </Field>
        )}
        <Field label="Schritte" hint="4 = Lightning-Standard (schnell). Mehr Schritte nur, wenn es unsauber aussieht.">
          <Slider value={s.steps} min={2} max={10} onChange={(v) => set({ steps: v })} />
        </Field>
        <Field
          label="Seed"
          hint="Leer = Zufall"
          right={
            lastSeed !== null && (
              <button type="button" className="text-accent underline" onClick={() => set({ seed: lastSeed })}>
                letzten Seed verwenden
              </button>
            )
          }
        >
          <NumberInput value={s.seed} min={0} placeholder="Zufall" onChange={(v) => set({ seed: v })} />
        </Field>
        <Field label="Dateiname" hint="Leer = „clip“. Ordner: animieren/Datum">
          <input className="input" value={s.name} onChange={(e) => set({ name: e.target.value })} placeholder="clip" />
        </Field>
        <Toggle checked={s.gif} onChange={(v) => set({ gif: v })} label="Zusätzlich als GIF (512 px)" />
      </Section>

      {s.image && !s.prompt.trim() && <WarnBox>Ohne Prompt bewegt sich das Bild nur zufällig – Vorlage mit Prompt wählen oder oben eintragen.</WarnBox>}
      {submitError && (
        <ErrorBox focus>
          {submitError.comfyDown ? "ComfyUI antwortet nicht – bitte gleich nochmal versuchen." : submitError.message}
          {submitError.nodeErrors && <NodeErrors errors={submitError.nodeErrors} />}
        </ErrorBox>
      )}
      {submitted && <JobTracker submitted={submitted} onUseSeed={(seed) => set({ seed })} onAgain={generate} />}

      <div className="sticky-action">
        <button
          type="button"
          className="btn btn-primary h-14 w-full text-lg shadow-lg shadow-black/40"
          disabled={submitting || uploading || !s.image || blocked}
          onClick={generate}
        >
          {submitting ? "Wird eingereiht …" : blocked ? "Erst Modelle laden" : `Animieren – ${s.seconds}s`}
        </button>
      </div>
    </main>
  );
}
