"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { LoraList } from "@/components/LoraList";
import { EmbeddingPicker } from "@/components/EmbeddingPicker";
import { PasteButton } from "@/components/PasteButton";
import { JobTracker, type Submitted } from "@/components/JobTracker";
import { ComfyDown, ErrorBox, Field, NodeErrors, NumberInput, Section, Segmented, Select, Slider, Toggle, WarnBox } from "@/components/ui";
import { useOptions } from "@/hooks/useOptions";
import { SpreadInfo, type SpreadResult, SpreadToggle, useSpread } from "@/components/SpreadToggle";
import { parseBatch, type BatchError } from "@/lib/batch";
import { cleanFolder, roundTo, scaledSize } from "@/lib/builders/common";
import { APPLY_EVENT, takePendingCharacter } from "@/lib/characterTools";
import { api, ApiError, IMAGE_FORM_KEY, loadLocal, saveLocal } from "@/lib/client";
import { ASPECTS, DEFAULT_NEGATIVE, KREA2_ASPECTS, KREA2_LORA_PRESETS, UPSCALE_FACTORS, defaultImageSettings } from "@/lib/defaults";
import { KREA2_MULTIPLE, krea2LoraSum, krea2Problems, kreaUnetFallback } from "@/lib/krea2";
import { type Character, findAvailable } from "@/lib/notes";
import type { ImageGenerator, ImageSettings, JobRecord } from "@/lib/types";
import { samplerOptions } from "@/lib/samplers";

const GENERATORS: { value: ImageGenerator; label: string }[] = [
  { value: "wai", label: "WAI" },
  { value: "pony", label: "Pony" },
  { value: "anima", label: "Anima" },
  { value: "krea2", label: "Krea 2" },
];

/** Presets gelten pro Familie: WAI und Pony teilen sich ihre (gleicher Builder) */
const family = (g: ImageGenerator) => (g === "pony" ? "wai" : g);

type AllSettings = Record<ImageGenerator, ImageSettings>;
type Presets = Record<string, ImageSettings>;

const STORAGE_KEY = IMAGE_FORM_KEY;

function initialAll(): AllSettings {
  return {
    wai: defaultImageSettings("wai"),
    pony: defaultImageSettings("pony"),
    anima: defaultImageSettings("anima"),
    krea2: defaultImageSettings("krea2"),
  };
}

export function ImageForm() {
  const params = useSearchParams();
  const { options, error: optError, reload } = useOptions();
  const [generator, setGenerator] = useState<ImageGenerator>("wai");
  const [all, setAll] = useState<AllSettings>(initialAll);
  const [loaded, setLoaded] = useState(false);
  const [presets, setPresets] = useState<Presets>({});
  const [appDefaults, setAppDefaults] = useState<{ folders: Record<ImageGenerator, string>; defaultNegative: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{ message: string; nodeErrors?: Record<string, unknown>; batchErrors?: BatchError[]; comfyDown?: boolean } | null>(null);
  const [submitted, setSubmitted] = useState<Submitted | null>(null);
  const [lastSeed, setLastSeed] = useState<number | null>(null);
  const [failedInfo, setFailedInfo] = useState<string[]>([]);
  const [spreadInfo, setSpreadInfo] = useState<SpreadResult | null>(null);

  const s = all[generator];
  // nur was Dateien auf dem Pod braucht – daran prüft der Schalter „Auf beide Pods verteilen“ vorab jeden Pod
  const spread = useSpread("bild", { generator: s.generator, checkpoint: s.checkpoint, unet: s.unet, textEncoder: s.textEncoder, vae: s.vae, loras: s.loras, upscale: s.upscale });
  const set = (patch: Partial<ImageSettings>) => setAll((a) => ({ ...a, [generator]: { ...a[generator], ...patch } }));
  const setUp = (patch: Partial<ImageSettings["upscale"]>) => set({ upscale: { ...s.upscale, ...patch } });

  // Gespeicherten Stand laden, ggf. Einstellungen aus der Galerie übernehmen
  useEffect(() => {
    const stored = loadLocal<{ generator: ImageGenerator; all: AllSettings; lastSeed: number | null }>(STORAGE_KEY, {
      generator: "wai",
      all: initialAll(),
      lastSeed: null,
    });
    const merged = initialAll();
    for (const g of Object.keys(merged) as ImageGenerator[]) merged[g] = { ...merged[g], ...stored.all?.[g] };
    setAll(merged);
    setGenerator(stored.generator ?? "wai");
    setLastSeed(stored.lastSeed ?? null);
    setLoaded(true);

    const from = params.get("from");
    if (from) {
      api<{ job: JobRecord | null }>(`/api/jobs/${from}`)
        .then(({ job }) => {
          if (!job || job.kind !== "image") return;
          const g = job.generator as ImageGenerator;
          const restored: ImageSettings = {
            ...defaultImageSettings(g),
            ...(job.settings as ImageSettings),
            promptMode: "single",
            positive: job.prompt?.positive ?? "",
            negative: job.prompt?.negative ?? "",
            seed: job.seed,
          };
          setGenerator(g);
          // Batch-Text steht nicht (mehr) im Job – den aktuellen im Formular behalten
          setAll((a) => ({ ...a, [g]: { ...restored, batchText: restored.batchText || a[g]?.batchText || "" } }));
        })
        .catch(() => {});
    }
    api<Presets>("/api/presets").then(setPresets).catch(() => {});
    api<typeof appDefaults>("/api/app-settings").then(setAppDefaults).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Charakter aus der Bibliothek übernehmen (Notizen → „Ins Bild-Formular“)
  const [charNotice, setCharNotice] = useState<string | null>(null);
  const loraOptions = useRef<string[]>([]);
  loraOptions.current = options?.loras ?? [];
  useEffect(() => {
    if (!loaded) return;
    const apply = (c: Character | null) => {
      if (!c) return;
      const g = c.generator;
      setGenerator(g);
      setAll((a) => ({
        ...a,
        [g]: {
          ...a[g],
          promptMode: "single",
          positive: c.positive || a[g].positive,
          negative: c.negative || a[g].negative,
          ...(c.checkpoint && (g === "wai" || g === "pony") ? { checkpoint: c.checkpoint } : {}),
          // Ohne LoRAs im Charakter bleiben die bisherigen stehen
          ...(c.loras.length
            ? { loras: c.loras.map((l) => ({ name: findAvailable(l.name, loraOptions.current) ?? l.name, strength: l.strength, enabled: true })) }
            : {}),
        },
      }));
      setCharNotice(`„${c.name}“ übernommen`);
      setTimeout(() => setCharNotice(null), 4000);
    };
    apply(takePendingCharacter());
    const onApply = () => apply(takePendingCharacter());
    window.addEventListener(APPLY_EVENT, onApply);
    return () => window.removeEventListener(APPLY_EVENT, onApply);
  }, [loaded]);

  useEffect(() => {
    if (loaded) saveLocal(STORAGE_KEY, { generator, all, lastSeed });
  }, [loaded, generator, all, lastSeed]);

  const defaultNegative = appDefaults?.defaultNegative ?? DEFAULT_NEGATIVE;
  const isKrea = generator === "krea2";
  const batch = useMemo(
    () => (s.promptMode === "batch" ? parseBatch(s.batchText, isKrea ? "" : s.negative.trim() || defaultNegative, { ignoreNegative: isKrea }) : null),
    [s.promptMode, s.batchText, s.negative, defaultNegative, isKrea],
  );
  const jobCount = s.promptMode === "batch" ? (batch?.items.length ?? 0) : s.positive.trim() ? 1 : 0;
  const imageCount = jobCount * s.batchSize;
  const isAnima = generator === "anima";
  // Embeddings gibt es nur für SD1/SDXL-Checkpoints (WAI, Pony), nicht für Anima und Krea 2
  const hasEmbeddings = generator === "wai" || generator === "pony";
  /** UNet + Text-Encoder + VAE statt Checkpoint */
  const splitModel = isAnima || isKrea;
  const aspects: readonly { id: string; label: string; width: number; height: number }[] = isKrea ? KREA2_ASPECTS : ASPECTS;
  const sizeStep = isKrea ? KREA2_MULTIPLE : 64;
  const aspect = aspects.find((a) => a.width === s.width && a.height === s.height)?.id ?? "custom";
  const target = scaledSize(s.width, s.height, s.upscale.factor, isKrea ? KREA2_MULTIPLE : 8);
  const presetNames = Object.keys(presets).filter((n) => family(presets[n].generator) === family(generator));

  const applyPreset = (name: string) => {
    const p = presets[name];
    if (!p) return;
    const g = p.generator;
    setGenerator(g);
    setAll((a) => ({
      ...a,
      [g]: { ...defaultImageSettings(g), ...p, promptMode: a[g].promptMode, positive: a[g].positive || p.positive, negative: a[g].negative || p.negative, batchText: a[g].batchText },
    }));
  };

  const savePreset = async () => {
    const name = window.prompt("Name des Presets", "");
    if (!name) return;
    setPresets(await api<Presets>("/api/presets", { method: "POST", json: { name, settings: s } }));
  };

  const generate = async () => {
    setSubmitting(true);
    setSubmitError(null);
    setFailedInfo([]);
    setSpreadInfo(null);
    try {
      const res = await api<{ batchId: string; promptIds: string[]; seeds: number[]; failed: { name: string; error: string }[]; spread?: SpreadResult }>("/api/generate/image", {
        method: "POST",
        json: { settings: s, spread: spread.active },
      });
      setSpreadInfo(res.spread ?? null);
      setSubmitted({ promptIds: res.promptIds, seeds: res.seeds, batchId: res.batchId, kind: "image" });
      if (res.seeds.length) setLastSeed(res.seeds[res.seeds.length - 1]);
      setFailedInfo(res.failed.map((f) => `${f.name}: ${f.error}`));
    } catch (err) {
      const e = err as ApiError;
      setSubmitError({
        message: e.message,
        nodeErrors: e.data?.node_errors as Record<string, unknown> | undefined,
        batchErrors: e.data?.batchErrors as BatchError[] | undefined,
        comfyDown: e.comfyDown,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const o = options;
  const samplerOpts = samplerOptions(o?.samplers ?? []);
  const schedulerOpts = o?.schedulers ?? [];

  // Altes Preset (z. B. Standard-Krea-2-Turbo) auf neuem Pod: fehlt das Modell, das Standard-Modell nehmen
  const kreaSwap = isKrea && o ? kreaUnetFallback(s.unet, o.unets) : null;
  useEffect(() => {
    if (kreaSwap) set({ unet: kreaSwap });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kreaSwap]);

  const kreaIssues = isKrea && o
    ? [
        ...(o.krea2.startupWarning ? [o.krea2.startupWarning] : []),
        ...krea2Problems({ ...s, loras: [] }, { unets: o.unets, clips: o.clips, vaes: o.vaes, clipTypes: o.krea2.clipTypes, modelOnlyLoras: o.krea2.modelOnlyLoras }),
      ]
    : [];
  // Vorbelegte Krea-LoRAs nur, wenn die Datei auf dem Pod liegt und noch nicht in der Liste ist
  const kreaPresets = isKrea
    ? KREA2_LORA_PRESETS.flatMap((p) => {
        const name = findAvailable(p.file, o?.loras ?? []);
        return name && !s.loras.some((l) => l.name === name) ? [{ ...p, name }] : [];
      })
    : [];
  const kreaLoraSum = isKrea ? krea2LoraSum(s.loras) : 0;

  const samplingFields = (
    <>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Sampler">
            <Select value={s.sampler} onChange={(v) => set({ sampler: v })} options={samplerOpts} />
          </Field>
          <Field label="Planer">
            <Select value={s.scheduler} onChange={(v) => set({ scheduler: v })} options={schedulerOpts} />
          </Field>
        </div>
        <Field label="Sampling-Schritte">
          <Slider value={s.steps} min={1} max={60} onChange={(v) => set({ steps: v })} />
        </Field>
        <Field label="CFG">
          <Slider value={s.cfg} min={1} max={15} step={0.5} onChange={(v) => set({ cfg: v })} />
        </Field>
    </>
  );

  return (
    <main className="page">
      <Segmented value={generator} options={GENERATORS} onChange={setGenerator} />
      {charNotice && <p className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-sm text-emerald-200">✓ Charakter {charNotice}</p>}

      {optError && (optError instanceof ApiError && optError.comfyDown ? <ComfyDown onRetry={reload} /> : <ErrorBox>{optError.message}</ErrorBox>)}

      <div className="flex gap-2">
        <div className="flex-1">
          <Select value="" onChange={applyPreset} options={presetNames} placeholder="Preset laden …" />
        </div>
        <button type="button" className="btn btn-ghost" onClick={savePreset}>
          Speichern
        </button>
      </div>

      <section className="card space-y-3 p-4">
        <Segmented
          value={s.promptMode}
          options={[
            { value: "single", label: "Einzeln" },
            { value: "batch", label: "Batch" },
          ]}
          onChange={(v) => set({ promptMode: v })}
        />
        {s.promptMode === "single" ? (
          <>
            <Field
              label={isKrea ? "Prompt" : "Positiv"}
              hint={isKrea ? "Ganze englische Sätze statt Tag-Liste. Kein Negativ-Prompt nötig (CFG 1)." : undefined}
              right={<PasteButton onPaste={(t) => set({ positive: t })} />}
            >
              <textarea
                className="input min-h-32"
                value={s.positive}
                onChange={(e) => set({ positive: e.target.value })}
                placeholder={isKrea ? "A photo of an adult woman with silver hair sitting by a window, soft morning light, …" : "1girl, solo, …"}
              />
              {hasEmbeddings && <EmbeddingPicker available={o?.embeddings ?? []} value={s.positive} onChange={(positive) => set({ positive })} />}
            </Field>
            {!isKrea && (
              <Field label="Negativ" right={<PasteButton onPaste={(t) => set({ negative: t })} />}>
                <textarea className="input min-h-20" value={s.negative} onChange={(e) => set({ negative: e.target.value })} placeholder={defaultNegative} />
                {hasEmbeddings && <EmbeddingPicker available={o?.embeddings ?? []} value={s.negative} fallback={defaultNegative} onChange={(negative) => set({ negative })} />}
              </Field>
            )}
          </>
        ) : (
          <>
            <Field
              label="Batch-Prompts"
              hint={isKrea ? "Blöcke mit --- trennen. Zeilen: positive: / name: (negative: wird ignoriert)" : "Blöcke mit --- trennen. Zeilen: positive: / negative: / name:"}
              right={<PasteButton onPaste={(t) => set({ batchText: t })} />}
            >
              <textarea
                className="input min-h-72 font-mono text-sm"
                value={s.batchText}
                onChange={(e) => set({ batchText: e.target.value })}
                placeholder={
                  isKrea
                    ? "positive: A photo of an adult woman with silver hair …\nname: bild_001\n---\npositive: …"
                    : "positive: 1girl, solo, silver hair\nnegative: lowres, bad anatomy\nname: bild_001\n---\npositive: …"
                }
              />
            </Field>
            {!isKrea && (
              <Field label="Standard-Negativ (wenn ein Block keins hat)">
                <textarea className="input min-h-16" value={s.negative} onChange={(e) => set({ negative: e.target.value })} placeholder={defaultNegative} />
                {hasEmbeddings && <EmbeddingPicker available={o?.embeddings ?? []} value={s.negative} fallback={defaultNegative} onChange={(negative) => set({ negative })} />}
              </Field>
            )}
            {hasEmbeddings && (o?.embeddings?.length ?? 0) > 0 && (
              <p className="text-xs text-muted">
                Embeddings im Batch-Text: einfach <code>embedding:name</code> in die positive:- oder negative:-Zeile schreiben, z. B. <code>embedding:{o?.embeddings[0]}</code>.
              </p>
            )}
            <SpreadToggle spread={spread} jobs={jobCount} what="Jobs" />
            {batch && batch.ignoredNegatives > 0 && (
              <p className="text-xs text-amber-300">
                Hinweis: {batch.ignoredNegatives} {batch.ignoredNegatives === 1 ? "Block hat" : "Blöcke haben"} eine negative:-Zeile – Negativ-Prompts werden bei Krea 2 ignoriert.
              </p>
            )}
            {batch && (
              <p className="text-sm text-muted">
                {batch.items.length} gültige Blöcke{batch.errors.length ? `, ${batch.errors.length} fehlerhaft` : ""}
              </p>
            )}
            {batch && batch.errors.length > 0 && (
              <ErrorBox>
                <ul className="space-y-1">
                  {batch.errors.slice(0, 20).map((e, i) => (
                    <li key={i}>
                      Block {e.block}: {e.message}
                    </li>
                  ))}
                </ul>
              </ErrorBox>
            )}
          </>
        )}
      </section>

      <Section title="Modelle" defaultOpen>
        {isKrea && kreaIssues.length > 0 && (
          <WarnBox>
            <ul className="space-y-1">
              {kreaIssues.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </WarnBox>
        )}
        {splitModel ? (
          <>
            <Field label="UNet">
              <Select value={s.unet} onChange={(v) => set({ unet: v })} options={o?.unets ?? []} />
            </Field>
            <Field label="Text-Encoder">
              <Select value={s.textEncoder} onChange={(v) => set({ textEncoder: v })} options={o?.clips ?? []} />
            </Field>
            <Field label="VAE">
              <Select value={s.vae} onChange={(v) => set({ vae: v })} options={o?.vaes ?? []} />
            </Field>
          </>
        ) : (
          <>
            <Field label="Grundmodell">
              <Select value={s.checkpoint} onChange={(v) => set({ checkpoint: v })} options={o?.checkpoints ?? []} />
            </Field>
            <Field label="VAE">
              <Select value={s.vae} onChange={(v) => set({ vae: v })} options={[{ value: "auto", label: "Automatic" }, ...(o?.vaes ?? [])]} />
            </Field>
          </>
        )}
        <Field
          label="LoRAs"
          hint={
            isKrea
              ? "Nur LoRAs, die für Krea 2 trainiert sind – WAI-/Pony-/Anima-LoRAs funktionieren hier nicht. Bei mehreren LoRAs die Stärken senken (Summe ≤ 1.5)."
              : isAnima
                ? "Illustrious-/SDXL-LoRAs funktionieren nicht mit Anima."
                : undefined
          }
        >
          {isKrea && kreaPresets.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {kreaPresets.map((p) => (
                <button
                  key={p.file}
                  type="button"
                  className="min-h-9 rounded-full border border-line px-3 text-sm text-soft"
                  onClick={() => set({ loras: [...s.loras, { name: p.name, strength: p.strength, enabled: true }] })}
                >
                  + {p.label} ({p.strength})
                </button>
              ))}
            </div>
          )}
          <LoraList
            loras={s.loras}
            onChange={(loras) => set({ loras })}
            available={o?.loras ?? []}
            target={isKrea ? "krea2" : "image"}
            use={o?.loraUse}
            onReload={reload}
            maxStrength={isKrea ? 1.5 : 2}
          />
          {isKrea && kreaLoraSum > 1.5 && (
            <p className="mt-2 text-xs text-amber-300">Summe der LoRA-Stärken {kreaLoraSum.toFixed(2)} – über 1.5 gibt es bei Krea 2 oft Artefakte.</p>
          )}
        </Field>
      </Section>

      <Section title="Einstellungen" defaultOpen>
        <Field label="Seitenverhältnis" right={`${s.width}×${s.height}`}>
          <Segmented
            value={aspect}
            options={[...aspects.map((a) => ({ value: a.id, label: a.label })), { value: "custom", label: "Custom" }]}
            onChange={(id) => {
              const a = aspects.find((x) => x.id === id);
              if (a) set({ width: a.width, height: a.height });
              else set({ width: s.width + 64 });
            }}
          />
        </Field>
        {aspect === "custom" && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="Breite">
              <NumberInput value={s.width} step={sizeStep} min={256} max={2048} onChange={(v) => set({ width: v ?? 768 })} />
            </Field>
            <Field label="Höhe">
              <NumberInput value={s.height} step={sizeStep} min={256} max={2048} onChange={(v) => set({ height: v ?? 1152 })} />
            </Field>
            {(s.width % sizeStep !== 0 || s.height % sizeStep !== 0) && (
              <p className="col-span-2 text-xs text-amber-300">
                {isKrea
                  ? `Wird auf Vielfache von 16 gerundet: ${roundTo(s.width, KREA2_MULTIPLE)}×${roundTo(s.height, KREA2_MULTIPLE)}`
                  : "Breite/Höhe sollten Vielfache von 64 sein."}
              </p>
            )}
          </div>
        )}
        {!isKrea && samplingFields}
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
        <Field label="Anzahl Bilder pro Prompt">
          <Segmented value={s.batchSize} options={[1, 2, 3, 4].map((n) => ({ value: n, label: String(n) }))} onChange={(v) => set({ batchSize: v })} />
        </Field>
      </Section>

      <Section title="Erweiterte Einstellungen">
        {isKrea && (
          <>
            <p className="text-xs text-muted">Krea 2 Turbo ist auf 8 Schritte, CFG 1, euler / simple abgestimmt. Nur ändern, wenn du weißt, warum.</p>
            {samplingFields}
          </>
        )}
        {(generator === "wai" || generator === "pony") && (
          <Field label="Clip Skip">
            <Segmented value={s.clipSkip} options={[1, 2].map((n) => ({ value: n, label: String(n) }))} onChange={(v) => set({ clipSkip: v })} />
          </Field>
        )}
        {isAnima && (
          <>
            <Toggle
              checked={s.shiftEnabled}
              onChange={(v) => set({ shiftEnabled: v })}
              label="Sampling Shift"
              disabled={o ? !o.available.shiftNode : false}
              hint={o?.available.shiftNode ? `Node: ${o.available.shiftNode}` : o ? "Keine Shift-Node auf dem Pod gefunden" : undefined}
            />
            {s.shiftEnabled && (
              <Field label="Shift">
                <Slider value={s.shift} min={0} max={10} step={0.1} onChange={(v) => set({ shift: v })} />
              </Field>
            )}
          </>
        )}
        <Field
          label="Ausgabeordner"
          hint={
            s.folder.trim() && cleanFolder(s.folder) !== s.folder.trim()
              ? `Wird gespeichert als „${cleanFolder(s.folder) || (appDefaults?.folders[generator] ?? generator)}“ – so heißt der Ordner dann auch in der Galerie. Ordnernamen gehen nur mit Buchstaben, Zahlen, _ und -.`
              : undefined
          }
        >
          <input className="input" value={s.folder} placeholder={appDefaults?.folders[generator] ?? generator} onChange={(e) => set({ folder: e.target.value })} />
        </Field>
      </Section>

      {!isKrea && (
        <Section
          title="ADetailer (Gesichter & Hände)"
          right={[s.adetailer && "Gesicht", s.adetailerHands && "Hände"].filter(Boolean).join(" + ") || "aus"}
        >
          {o && !o.available.faceDetailer && (
            <WarnBox>Auf diesem Pod fehlt das Impact Pack (bzw. Subpack). Setup „bilder“ oder „alles“ einmal neu laufen lassen.</WarnBox>
      )}
        <Toggle
          checked={!!s.adetailer}
          onChange={(v) => set({ adetailer: v })}
          label="Gesichter verbessern"
          disabled={!o?.available.faceDetailer || !o.detectors.some((d) => /face/i.test(d))}
          hint="Findet Gesichter im fertigen Bild und rechnet sie in hoher Auflösung neu. Ein paar Sekunden extra pro Bild."
        />
        {s.adetailer && (
          <Field label="Stärke Gesicht" hint="0.3 = nur glätten, 0.5 = deutlich neu zeichnen">
            <Slider value={s.adetailerDenoise ?? 0.4} min={0.1} max={0.8} step={0.05} onChange={(v) => set({ adetailerDenoise: v })} />
          </Field>
        )}
        <Toggle
          checked={!!s.adetailerHands}
          onChange={(v) => set({ adetailerHands: v })}
          label="Hände verbessern"
          disabled={!o?.available.faceDetailer || !o.detectors.some((d) => /hand/i.test(d))}
          hint="Repariert oft verknotete oder überzählige Finger. Eine falsch liegende Hand kann er nicht neu erfinden."
        />
        {s.adetailerHands && (
          <Field label="Stärke Hände" hint="Hände brauchen meist etwas mehr als Gesichter (0.45–0.55)">
            <Slider value={s.adetailerHandDenoise ?? 0.45} min={0.1} max={0.8} step={0.05} onChange={(v) => set({ adetailerHandDenoise: v })} />
          </Field>
        )}
      </Section>
      )}

      <Section title="Hochskalieren" right={s.upscale.enabled ? `${s.upscale.factor}x` : "aus"}>
        <Toggle checked={s.upscale.enabled} onChange={(v) => setUp({ enabled: v })} label="Hochskalieren" />
        {s.upscale.enabled && (
          <>
            <Field label="Faktor" hint={`von ${s.width}×${s.height} auf ${target.width}×${target.height}`}>
              <Segmented
                value={(UPSCALE_FACTORS as readonly number[]).includes(s.upscale.factor) ? s.upscale.factor : -1}
                options={[...UPSCALE_FACTORS.map((f) => ({ value: f as number, label: `${f}x` })), { value: -1, label: "Custom" }]}
                onChange={(v) => setUp({ factor: v === -1 ? 1.25 : v })}
              />
            </Field>
            {!(UPSCALE_FACTORS as readonly number[]).includes(s.upscale.factor) && (
              <Slider value={s.upscale.factor} min={1} max={4} step={0.05} onChange={(v) => setUp({ factor: v })} />
            )}
            <Field label="Hochskalierer">
              <Select value={s.upscale.upscaler} onChange={(v) => setUp({ upscaler: v })} options={[{ value: "lanczos", label: "Lanczos (ohne Modell)" }, ...(o?.upscalers ?? [])]} />
            </Field>
            <Field label="Hires-Schritte">
              <Slider value={s.upscale.steps} min={1} max={50} onChange={(v) => setUp({ steps: v })} />
            </Field>
            <Field label="Denoising Strength">
              <Slider value={s.upscale.denoise} min={0} max={1} step={0.01} onChange={(v) => setUp({ denoise: v })} />
            </Field>
          </>
        )}
      </Section>

      {submitError && (
        <ErrorBox focus>
          {submitError.comfyDown ? "ComfyUI antwortet nicht – bitte gleich nochmal versuchen." : submitError.message}
          {submitError.batchErrors && (
            <ul className="mt-2 space-y-1">
              {submitError.batchErrors.map((e, i) => (
                <li key={i}>{e.block ? `Block ${e.block}: ` : ""}{e.message}</li>
              ))}
            </ul>
          )}
          {submitError.nodeErrors && <NodeErrors errors={submitError.nodeErrors} />}
        </ErrorBox>
      )}
      <SpreadInfo result={spreadInfo} />
      {failedInfo.length > 0 && (
        <WarnBox>
          {failedInfo.length} Jobs konnten nicht eingereiht werden:
          <ul className="mt-1 text-xs">
            {failedInfo.slice(0, 10).map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        </WarnBox>
      )}
      {submitted && (
        <JobTracker
          submitted={submitted}
          onUseSeed={(seed) => set({ seed })}
          onAgain={generate}
        />
      )}

      <div className="sticky-action">
        <button type="button" className="btn btn-primary h-14 w-full text-lg shadow-lg shadow-black/40" disabled={submitting || jobCount === 0 || (batch?.errors.length ?? 0) > 0} onClick={generate}>
          {submitting ? "Wird eingereiht …" : `Generieren – ${imageCount} ${imageCount === 1 ? "Bild" : "Bilder"}`}
        </button>
      </div>
    </main>
  );
}

