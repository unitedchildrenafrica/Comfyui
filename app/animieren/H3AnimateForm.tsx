"use client";

import Link from "next/link";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { JobTracker, type Submitted } from "@/components/JobTracker";
import { ComfyDown, ErrorBox, Field, NodeErrors, NumberInput, ProgressBar, Section, Segmented, Select, Slider, Toggle, WarnBox } from "@/components/ui";
import {
  type H3AnimateLora,
  type H3AnimateSettings,
  H3A_FPS,
  H3A_LORAS,
  H3A_MAX_LORAS,
  H3A_MAX_SECONDS,
  H3A_MIN_FREE_BYTES,
  H3A_MIN_SECONDS,
  H3A_PRESETS,
  activeH3ALoras,
  applyH3APreset,
  defaultH3AnimateSettings,
  h3aPrompt,
  h3aGifBytes,
  h3aLoraOnPod,
  h3aGifSize,
  h3aOutSize,
  h3aSize,
} from "@/lib/animateH3";
import { api, ApiError, loadLocal, saveLocal, viewUrl } from "@/lib/client";
import { MODEL_TYPES, type ModelType } from "@/lib/modelLinks";
import { baseName } from "@/lib/notes";
import type { H3Settings, JobRecord } from "@/lib/types";
import type { AnimateH3Status } from "@/lib/server/animateH3";
import type { DownloadJob } from "@/lib/server/downloads";

const STORAGE_KEY = "pf.animate.h3.v1";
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

/** Prompt-Regeln für H3 – nur Hinweise, blockiert nichts */
function promptWarnings(s: H3AnimateSettings): string[] {
  const text = `${s.prompt} ${s.soundscape}`;
  const out: string[] = [];
  if (/\b(zoom(s|ing)?|dolly|pan(s|ning)?|tracking shot|camera (moves|pushes|pulls|orbits|follows))\b/i.test(text)) out.push("Kamerabewegung im Prompt (Zoom/Fahrt) – H3 läuft mit statischer Kamera stabiler.");
  if (/\b(full[- ]body|wide[- ]shot|wide[- ]angle|long shot)\b/i.test(text)) out.push("Ganzkörper/Weitwinkel im Prompt – Figuren besser nah (ab Hüfte aufwärts oder Detail).");
  if (s.noDialogue && /<d>|\(S\d\)|\b(says|speaks|whispers|talks|sings)\b/i.test(text)) out.push("„Kein Dialog“ ist an, aber im Prompt wird gesprochen (says/speaks/<d>).");
  return out;
}

export function H3AnimateForm({ top, onModelsChanged }: { top?: ReactNode; onModelsChanged?: () => void }) {
  const params = useSearchParams();
  const [s, setS] = useState<H3AnimateSettings>(defaultH3AnimateSettings);
  const [loaded, setLoaded] = useState(false);
  const [lastSeed, setLastSeed] = useState<number | null>(null);
  const set = (patch: Partial<H3AnimateSettings>) => setS((x) => ({ ...x, ...patch }));

  const [status, setStatus] = useState<AnimateH3Status | null>(null);
  const [statusError, setStatusError] = useState<ApiError | null>(null);
  const [downloads, setDownloads] = useState<DownloadJob[]>([]);
  const [dlErrors, setDlErrors] = useState<string[]>([]);
  const [started, setStarted] = useState<string[]>([]);
  const [free, setFree] = useState<number | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{ message: string; nodeErrors?: Record<string, unknown>; comfyDown?: boolean } | null>(null);
  const [submitted, setSubmitted] = useState<Submitted | null>(null);
  const [check, setCheck] = useState<{ problems: string[]; workflow: unknown; width: number; height: number } | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const loadStatus = useCallback(async (refresh = false) => {
    try {
      setStatus(await api<AnimateH3Status>(`/api/animate/h3${refresh ? "?refresh=1" : ""}`));
      setStatusError(null);
    } catch (err) {
      setStatusError(err as ApiError);
    }
    // Freier Speicher – ältere Pod-App kennt die Abfrage noch nicht, dann bleibt er unbekannt
    api<{ freeBytes: number }>("/api/models/disk")
      .then((r) => setFree(Number.isFinite(r.freeBytes) ? r.freeBytes : null))
      .catch(() => setFree(null));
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
      setS((x) => ({ ...x, image: r.filename, imageWidth: dims.width, imageHeight: dims.height }));
    } catch (err) {
      setUploadError((err as Error).message);
    } finally {
      setUploading(false);
    }
  }, []);

  useEffect(() => {
    const stored = loadLocal<{ s: H3AnimateSettings; lastSeed: number | null }>(STORAGE_KEY, { s: defaultH3AnimateSettings(), lastSeed: null });
    const restored = { ...defaultH3AnimateSettings(), ...stored.s };
    // Noch kein eigenes Startbild: das aus dem Wan-Formular übernehmen (gleicher input-Ordner)
    if (!restored.image) {
      const wan = loadLocal<{ s?: { image?: string; imageWidth?: number; imageHeight?: number } }>("pf.animate.v1", {});
      if (wan.s?.image) Object.assign(restored, { image: wan.s.image, imageWidth: wan.s.imageWidth ?? 0, imageHeight: wan.s.imageHeight ?? 0 });
    }
    setS(restored);
    setLastSeed(stored.lastSeed);
    if (restored.image) setPreview(viewUrl(splitName(restored.image)));
    setLoaded(true);
    loadStatus();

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
          const form = job?.generator === "h3" ? (job.settings as H3Settings).animate : undefined;
          if (!form) return;
          setS({ ...defaultH3AnimateSettings(), ...form, seed: job!.seed });
          if (form.image) setPreview(viewUrl(splitName(form.image)));
        })
        .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (loaded) saveLocal(STORAGE_KEY, { s, lastSeed });
  }, [loaded, s, lastSeed]);

  // --- Modelle laden (nur H3-I2V) -------------------------------------------------------
  const missing = status?.missingFiles ?? [];
  const missingBytes = missing.reduce((sum, f) => sum + f.sizeBytes, 0);
  const ours = downloads.filter((d, i) => started.includes(d.filename) && downloads.findIndex((x) => x.filename === d.filename) === i);
  const downloading = ours.some((d) => d.status === "running");
  const freeAfter = free !== null ? free - missingBytes : null;
  const tight = freeAfter !== null && freeAfter < H3A_MIN_FREE_BYTES;

  const pollDownloads = useCallback(async () => {
    try {
      setDownloads((await api<{ downloads: DownloadJob[] }>("/api/models/downloads")).downloads);
    } catch {}
  }, []);
  useEffect(() => {
    if (!started.length) return;
    pollDownloads();
    const t = setInterval(pollDownloads, 3000);
    return () => clearInterval(t);
  }, [started.length, pollDownloads]);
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
    // Erst frisch nachsehen, was der Pod schon hat – nichts doppelt laden
    let now: AnimateH3Status;
    try {
      now = await api<AnimateH3Status>("/api/animate/h3?refresh=1");
      setStatus(now);
    } catch (err) {
      return setDlErrors([(err as Error).message]);
    }
    if (!now.missingFiles.length) return;
    const bytes = now.missingFiles.reduce((sum, f) => sum + f.sizeBytes, 0);
    if (free !== null && free - bytes < H3A_MIN_FREE_BYTES && !window.confirm(`Danach bleiben nur ${gb(Math.max(0, free - bytes))} frei (frei: ${gb(free)}, Download: ${gb(bytes)}). Trotzdem laden?`)) return;
    const items = now.missingFiles.map((f) => ({ url: f.url, type: f.type, filename: f.filename, sizeBytes: f.sizeBytes, title: f.title, subfolder: f.subfolder || undefined, use: "video" as const }));
    try {
      const r = await api<{ downloads: DownloadJob[]; errors?: string[] }>("/api/models/downloads", { method: "POST", json: { items } });
      setDlErrors((r.errors ?? []).filter((e) => !/gibt es schon|Läuft schon/.test(e)));
      setStarted((cur) => [...new Set([...cur, ...items.map((i) => i.filename)])]);
      await pollDownloads();
    } catch (err) {
      setDlErrors([(err as Error).message]);
    }
  };

  // --- LoRAs und Presets ----------------------------------------------------------------
  const podLoras = status?.loras ?? [];
  const loraOptions = [{ value: "", label: "– keine –" }, ...podLoras.map((l) => ({ value: l, label: baseName(l) }))];
  const setLora = (i: number, patch: Partial<H3AnimateLora>) => set({ loras: s.loras.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const active = activeH3ALoras(s.loras);
  const onPod = (name: string) => podLoras.some((l) => baseName(l).toLowerCase() === baseName(name).toLowerCase());

  // --- Prüfen und Generieren ------------------------------------------------------------
  const runCheck = async () => {
    setChecking(true);
    setCheckError(null);
    try {
      setCheck(await api<{ problems: string[]; workflow: unknown; width: number; height: number }>("/api/animate/h3", { method: "POST", json: { settings: s, check: true } }));
    } catch (err) {
      setCheck(null);
      setCheckError((err as Error).message);
    } finally {
      setChecking(false);
    }
  };
  const saveWorkflow = () => {
    if (!check) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(check.workflow, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "h3_i2v_api.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const generate = async () => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const r = await api<{ promptIds: string[]; seeds: number[] }>("/api/animate/h3", { method: "POST", json: { settings: s } });
      setSubmitted({ promptIds: r.promptIds, seeds: r.seeds, kind: "video" });
      setLastSeed(r.seeds[0] ?? null);
    } catch (err) {
      const e = err as ApiError;
      setSubmitError({ message: e.message, nodeErrors: e.data?.node_errors as Record<string, unknown> | undefined, comfyDown: e.comfyDown });
    } finally {
      setSubmitting(false);
    }
  };

  const size = s.image ? h3aSize(s.imageWidth, s.imageHeight) : null;
  const outSize = s.image ? h3aOutSize(s) : null;
  const gif = s.image ? h3aGifSize(s) : null;
  const gifBytes = s.image ? h3aGifBytes(s) : 0;
  const hdModelMissing = missing.some((f) => f.kind === "extra");
  // Das Standard-UNet zählt nicht als Hindernis, wenn ein anderes H3-Modell gewählt ist
  const blockingModels = missing.filter((f) => f.kind === "model" && !(f.type === "unet" && s.model && status?.unets.includes(s.model)));
  const blocked = !!status && (status.problems.length > 0 || blockingModels.length > 0);
  const warnings = promptWarnings(s);

  if (statusError?.comfyDown && !status)
    return (
      <main className="page">
        <h1 className="text-xl font-semibold">Bild animieren</h1>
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
      <p className="text-sm text-muted">MiniMax H3 · Das Bild ist das erste Frame, Motion-LoRAs steuern die Bewegung. Ergebnis als MP4 mit Ton, {H3A_FPS} fps.</p>

      {statusError && !statusError.comfyDown && <ErrorBox>{statusError.message}</ErrorBox>}
      {status?.problems.map((p) => <ErrorBox key={p}>{p}</ErrorBox>)}
      {status && s.shift && !status.shiftNode && (
        <WarnBox>
          Die Sigma-Shift-Node (MiniMaxH3SigmaShift) fehlt auf dem Pod. Nachladen auf dem Pod: <code>bash /workspace/setup.sh video</code> – oder unter „Einstellungen“ den Schalter „Sigma-Shift“
          ausschalten.
        </WarnBox>
      )}

      {status && (missing.length > 0 || ours.length > 0) && (
        <div className="card space-y-3 p-4" data-testid="h3-models">
          <p className="font-semibold">Modelle für MiniMax H3</p>
          {missing.length > 0 ? (
            <div className="space-y-1 text-sm text-muted">
              <p>
                Fehlt auf dem Pod ({missing.length} {missing.length === 1 ? "Datei" : "Dateien"}, {gb(missingBytes)}):
              </p>
              <ul className="list-disc space-y-0.5 pl-5 text-xs">
                {missing.map((f) => (
                  <li key={f.filename} className="break-all">
                    {f.filename} · {gb(f.sizeBytes)} → {MODEL_TYPES[f.type as ModelType]?.folder ?? f.type}
                    {f.subfolder ? `/${f.subfolder}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-sm text-muted">Alles da.</p>
          )}
          <p className="text-xs text-muted" data-testid="h3-free">
            {free === null ? "Freier Speicher auf dem Pod: unbekannt (Pod-App noch nicht aktualisiert)." : `Frei auf dem Pod: ${gb(free)}${missing.length ? ` · nach dem Laden: ${gb(Math.max(0, freeAfter ?? 0))}` : ""}`}
          </p>
          {tight && missing.length > 0 && <WarnBox>Nach dem Laden bleiben weniger als 20 GB frei – Videos und weitere Modelle brauchen Platz.</WarnBox>}
          {ours.map((d) => (
            <div key={d.id} className="space-y-1 text-xs">
              <div className="flex justify-between gap-2">
                <span className="min-w-0 truncate">{d.filename}</span>
                <span className="shrink-0 text-muted">
                  {d.status === "running" ? `${gb(d.received)}${d.total ? ` / ${gb(d.total)}` : ""} · ${(d.speed / 1e6).toFixed(0)} MB/s` : d.status === "done" ? "fertig" : d.status === "error" ? "Fehler" : d.status}
                </span>
              </div>
              {d.status === "error" && d.error && <p className="text-amber-200">{d.error}</p>}
              {d.status === "running" && <ProgressBar value={d.received} max={d.total ?? 0} />}
            </div>
          ))}
          {dlErrors.length > 0 && <ErrorBox>{dlErrors.join(" · ")}</ErrorBox>}
          <div className="flex gap-2">
            <button type="button" className="btn btn-primary flex-1" disabled={downloading || missing.length === 0} onClick={loadModels}>
              {downloading ? "Lädt …" : "⬇ Modelle laden"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => loadStatus(true)}>
              ↻
            </button>
          </div>
          <p className="text-xs text-muted">Lädt nur Dateien für MiniMax H3 (nichts von Wan). LoRAs kommen von Civitai mit dem Token des Pods.</p>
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

      <Section title="Preset" defaultOpen right={H3A_PRESETS.find((p) => p.id === s.presetId)?.name}>
        <div className="grid grid-cols-2 gap-2">
          {H3A_PRESETS.map((p) => {
            const files = p.loras.map(([key]) => H3A_LORAS.find((l) => l.key === key)!).filter(Boolean);
            const gone = !!status && files.some((l) => !h3aLoraOnPod(l, podLoras));
            return (
              <button
                key={p.id}
                type="button"
                data-testid={`h3-preset-${p.id}`}
                onClick={() => setS((x) => applyH3APreset(x, p, podLoras))}
                className={`rounded-xl border p-3 text-left text-sm transition ${p.id === s.presetId ? "border-accent bg-accent/15" : "border-line bg-bg"}`}
              >
                <span className="block font-medium">{p.name}</span>
                <span className="mt-0.5 block text-xs text-muted">{p.hint}</span>
                <span className="mt-0.5 block text-xs text-muted">{p.loras.length ? p.loras.map(([, str]) => str.toFixed(2)).join(" + ") : "ohne LoRA"}</span>
                {gone && <span className="mt-1 block text-xs text-amber-300">LoRA fehlt noch</span>}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-muted">Ein Tipp setzt LoRA, Stärke und Trigger („ohne LoRA“ schaltet alle LoRAs ab). Eigener Prompt-Text bleibt stehen und bekommt nur den Trigger davor.</p>
      </Section>

      <Section title="Bewegung" defaultOpen>
        <Field label="Aktion" hint="Englisch, kurz, nur was passiert. Kamera statisch, Figur nah (ab Hüfte aufwärts oder Detail).">
          <textarea className="input min-h-28" value={s.prompt} onChange={(e) => set({ prompt: e.target.value })} placeholder="The adult woman …" />
        </Field>
        <Field label="Geräusche (Soundscape)" hint="Eine Zeile: was man hört.">
          <input className="input" value={s.soundscape} onChange={(e) => set({ soundscape: e.target.value })} placeholder="Quiet room tone, soft breathing." />
        </Field>
        <Toggle checked={s.noDialogue} onChange={(v) => set({ noDialogue: v })} label="Kein Dialog" hint="Hängt „No dialogue, no speech, no voices.“ an die Geräusche." />
        <Toggle
          checked={s.wrap}
          onChange={(v) => set({ wrap: v })}
          label="H3-Rahmen um den Prompt"
          hint="Setzt die <Picture 1>-Zeile und die Abschnitte davor. Aus = dein Text geht 1:1 an H3 (für fertige Prompts)."
        />
        {warnings.map((w) => (
          <WarnBox key={w}>{w}</WarnBox>
        ))}
        <details className="text-sm">
          <summary className="cursor-pointer text-muted">Prompt prüfen</summary>
          <pre className="mt-2 whitespace-pre-wrap rounded-xl border border-line p-3 text-xs" data-testid="h3-prompt">
            {h3aPrompt(s)}
          </pre>
        </details>

        <div className="space-y-3">
          <p className="text-sm font-medium text-soft">Motion-LoRAs</p>
          {s.loras.map((l, i) => (
            <div key={i} className="space-y-2 rounded-xl border border-line p-3" data-testid="h3-lora">
              <Select value={l.name} options={loraOptions} onChange={(v) => setLora(i, { name: v })} />
              {status && l.name && !podLoras.includes(l.name) && <WarnBox>Nicht auf dem Pod: {baseName(l.name)} – oben „Modelle laden“ tippen.</WarnBox>}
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
          <button type="button" className="btn btn-ghost w-full" disabled={s.loras.length >= H3A_MAX_LORAS} onClick={() => set({ loras: [...s.loras, { name: "", strength: 1, enabled: true }] })}>
            + LoRA hinzufügen
          </button>
          <p className="text-xs text-muted">
            Nur H3-LoRAs (Ordner loras/MiniMaxH3). Höchstens {H3A_MAX_LORAS} gleichzeitig. Bei zwei LoRAs die Stärke senken (je ca. 0.7).
          </p>
        </div>
      </Section>

      <Section title="Einstellungen">
        <Field label="Dauer" right={`${s.seconds} s`}>
          <Slider value={s.seconds} min={H3A_MIN_SECONDS} max={H3A_MAX_SECONDS} onChange={(v) => set({ seconds: v })} />
        </Field>
        <Field
          label="Auflösung"
          hint={
            status && !status.hdNode
              ? "1080p braucht die Hochskalier-Node von DaSiWa – sie fehlt auf dem Pod (dort setup.sh noch einmal laufen lassen)."
              : hdModelMissing
                ? "Für 1080p fehlt der Latent-Upscaler (0.4 GB) – oben über „Modelle laden“ holen."
                : "1080p: der Clip wird wie bisher in 768 gerechnet und im selben Job hochskaliert und nachgeschärft (wie „In HD neu erstellen“). Dauert länger und braucht mehr VRAM."
          }
        >
          <Segmented
            value={s.hd ? "hd" : "base"}
            options={[
              { value: "base", label: "768 (Standard)" },
              { value: "hd", label: "1080p" },
            ]}
            onChange={(v) => set({ hd: v === "hd" })}
          />
        </Field>
        <p className="text-sm text-muted" data-testid="h3-size">
          {size && outSize
            ? s.hd
              ? `Video ${outSize.width}×${outSize.height} (gerechnet in ${size.width}×${size.height}, dann hochskaliert), ${H3A_FPS} fps`
              : `Video ${size.width}×${size.height} (kurze Seite 768, Seitenverhältnis wie das Bild), ${H3A_FPS} fps`
            : "Auflösung richtet sich nach dem Startbild (kurze Seite 768)."}
        </p>
        <Toggle
          checked={s.gif}
          onChange={(v) => set({ gif: v })}
          label="Zusätzlich als GIF"
          hint={status && !status.gifNode ? "VideoHelperSuite fehlt auf dem Pod – ausschalten oder dort setup.sh noch einmal laufen lassen." : "Das GIF liegt neben dem MP4 in der Galerie (ohne Ton, 24 fps)."}
        />
        {s.gif && (
          <>
            <Field label="GIF-Größe">
              <Segmented
                value={s.gifSize === "full" ? "full" : "small"}
                options={[
                  { value: "small", label: "Klein (512 px)" },
                  { value: "full", label: s.hd ? "Voll (1080p)" : "Voll (wie das Video)" },
                ]}
                onChange={(v) => set({ gifSize: v === "full" ? "full" : "small" })}
              />
            </Field>
            {gif && (
              <p className={`text-sm ${gifBytes > 100e6 ? "text-amber-400" : "text-muted"}`} data-testid="h3-gif">
                GIF {gif.width}×{gif.height}, grob geschätzt {gifBytes >= 1e9 ? gb(gifBytes) : `${Math.round(gifBytes / 1e6)} MB`}
                {gifBytes > 100e6 ? " – sehr groß: GIF speichert fast jedes Bild einzeln. Kürzere Dauer oder „Klein“ spart am meisten." : "."}
              </p>
            )}
          </>
        )}
        {status && status.unets.length > 0 && (
          <Field label="Modell" hint="Standard: 10Eros-Max beta7 (8-Step-Turbo, Turbo-LoRA nicht nötig).">
            <Select value={s.model} options={[{ value: "", label: "Standard (10Eros-Max beta7)" }, ...status.unets.map((u) => ({ value: u, label: baseName(u) }))]} onChange={(v) => set({ model: v })} />
          </Field>
        )}
        <Field label="Schritte" hint="8 = Turbo-Standard. Mehr (bis 12) nur, wenn es unsauber aussieht.">
          <Slider value={s.steps} min={4} max={16} onChange={(v) => set({ steps: v })} />
        </Field>
        <Toggle
          checked={s.shift}
          onChange={(v) => set({ shift: v })}
          label="Sigma-Shift"
          hint={status && !status.shiftNode ? "Die Node MiniMaxH3SigmaShift fehlt auf dem Pod – ausschalten oder ComfyUI aktualisieren." : "Verschiebt den Rauschplan für Bild und Ton getrennt."}
        />
        {s.shift && (
          <>
            <Field label="Shift Video" hint="6 laut deinen Turbo-Werten. Die Modellseite von beta7 nennt 12 – höher = mehr Bewegung, weniger Treue zum Startbild.">
              <Slider value={s.shiftVideo} min={1} max={15} step={0.5} onChange={(v) => set({ shiftVideo: v })} />
            </Field>
            <Field label="Shift Audio" hint="4 laut deinen Turbo-Werten (Modellseite: 3).">
              <Slider value={s.shiftAudio} min={1} max={15} step={0.5} onChange={(v) => set({ shiftAudio: v })} />
            </Field>
          </>
        )}
        {status && status.samplers.length > 0 && (
          <Field label="Sampler">
            <Select value={s.sampler} options={status.samplers} onChange={(v) => set({ sampler: v })} />
          </Field>
        )}
        {status && status.schedulers.length > 0 && (
          <Field label="Scheduler">
            <Select value={s.scheduler} options={status.schedulers} onChange={(v) => set({ scheduler: v })} />
          </Field>
        )}
        <Toggle checked={s.interpolation} onChange={(v) => set({ interpolation: v })} label="Flüssiger (RIFE ×2, 48 fps)" hint="Aus = genau 24 fps." />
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
        <div className="space-y-2 rounded-xl border border-line p-3">
          <button type="button" className="btn btn-ghost w-full" disabled={checking || !s.image} onClick={runCheck}>
            {checking ? "Prüfe …" : "Workflow gegen den Pod prüfen"}
          </button>
          {checkError && <ErrorBox>{checkError}</ErrorBox>}
          {check && (
            <div className="space-y-2 text-xs" data-testid="h3-check">
              {check.problems.length === 0 ? (
                <p className="text-emerald-300">✓ Alle Nodes, Eingänge und Dateien passen zum Pod ({check.width}×{check.height}).</p>
              ) : (
                check.problems.map((p) => (
                  <p key={p} className="text-amber-200">
                    ✗ {p}
                  </p>
                ))
              )}
              <button type="button" className="underline" onClick={saveWorkflow}>
                Workflow als API-JSON speichern
              </button>
            </div>
          )}
        </div>
      </Section>

      {s.image && !s.prompt.trim() && <WarnBox>Ohne Prompt bewegt sich das Bild nur zufällig – Preset wählen oder die Aktion eintragen.</WarnBox>}
      {active.length > H3A_MAX_LORAS && <WarnBox>Mehr als {H3A_MAX_LORAS} aktive LoRAs – bitte einige ausschalten.</WarnBox>}
      {submitError && (
        <ErrorBox focus>
          {submitError.comfyDown ? "ComfyUI antwortet nicht – bitte gleich nochmal versuchen." : submitError.message}
          {submitError.nodeErrors && <NodeErrors errors={submitError.nodeErrors} />}
        </ErrorBox>
      )}
      {submitted && <JobTracker submitted={submitted} onUseSeed={(seed) => set({ seed })} onAgain={generate} />}

      <div className="sticky-action">
        <button type="button" className="btn btn-primary h-14 w-full text-lg shadow-lg shadow-black/40" disabled={submitting || uploading || !s.image || blocked} onClick={generate}>
          {submitting ? "Wird eingereiht …" : blocked ? (status?.problems.length ? "Erst Nodes nachladen" : "Erst Modelle laden") : `Animieren – ${s.seconds}s`}
        </button>
      </div>
    </main>
  );
}
