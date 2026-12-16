"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { BellToggle } from "@/components/Alarm";
import { LoraList } from "@/components/LoraList";
import { PasteButton } from "@/components/PasteButton";
import { JobTracker, type Submitted } from "@/components/JobTracker";
import { ComfyDown, ErrorBox, Field, NodeErrors, NumberInput, Section, Segmented, Select, Slider, Toggle, WarnBox } from "@/components/ui";
import { useOptions } from "@/hooks/useOptions";
import { SpreadInfo, type SpreadResult, SpreadToggle, useSpread } from "@/components/SpreadToggle";
import { H3_MAX_LORAS, h3PromptText } from "@/lib/builders/h3";
import { api, ApiError, loadLocal, saveLocal } from "@/lib/client";
import { H3_RESOLUTIONS, H3_STILL_DEFAULT, H3_STILL_RESOLUTIONS, H3_VAE_DEFAULT, defaultH3Settings, h3DitFallback } from "@/lib/defaults";
import { H3_BLOCK_LABELS, checkH3Prompt, emptyBlocks, nextClipName, parseH3Prompt, safeClipName, splitClipName } from "@/lib/h3prompt";
import { CLIP_MAX_SECONDS, CLIP_MIN_SECONDS, parseVideoBatch, splitClipHead } from "@/lib/h3batch";
import { AUDIO_CUT_DEFAULT, EXTRA_TAB, audioCutSeconds, cutAudio, refLimitError, refTabName, refTabShort, refTag, refWarnings, tagWarnings } from "@/lib/h3refs";
import { applyLibrary, resolveLibrary, unknownNamesMessage } from "@/lib/refLibrary";
import { H3_BLOCK_KEYS, type H3Ref, type H3Settings, type JobRecord } from "@/lib/types";
import { RefEditor, imageLimit } from "./RefEditor";
import { RefLibraryPanel, useRefLibrary } from "./RefLibrary";
import { RefTabsBar, emptyTabs, useRefTabs } from "./RefTabs";
import { SingularitySwitch } from "./SingularitySwitch";
import { TabGroups } from "./TabGroups";
import { samplerOptions } from "@/lib/samplers";
import { switchH3Model, type H3SamplingMemory } from "@/lib/h3models";

const STORAGE_KEY = "pf.video.v1";
/** Sampling-Werte je Video-Modell (lib/h3models.ts) */
const SAMPLING_KEY = "pf.video.sampling.v1";

export function VideoForm() {
  const params = useSearchParams();
  const { options, error: optError, reload } = useOptions();
  const [s, setS] = useState<H3Settings>(defaultH3Settings);
  const [loaded, setLoaded] = useState(false);
  const [lastSeed, setLastSeed] = useState<number | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{ message: string; nodeErrors?: Record<string, unknown>; comfyDown?: boolean; batchErrors?: { block: number; message: string }[] } | null>(null);
  const [failedInfo, setFailedInfo] = useState<string[]>([]);
  const spread = useSpread("video", { ditModel: s.ditModel, textEncoder: s.textEncoder, loras: s.loras });
  const [spreadInfo, setSpreadInfo] = useState<SpreadResult | null>(null);
  const [submitted, setSubmitted] = useState<Submitted | null>(null);
  const [pasteInfo, setPasteInfo] = useState<string | null>(null);
  const [jobRefs, setJobRefs] = useState<H3Ref[] | null>(null);
  const [refNote, setRefNote] = useState<string | null>(null);
  const [modelNote, setModelNote] = useState<string | null>(null);
  const set = (patch: Partial<H3Settings>) => setS((x) => ({ ...x, ...patch }));
  const refTabs = useRefTabs();
  const lib = useRefLibrary();
  const tabs = refTabs.tabs;
  const extra = refTabs.extra;
  // 0 = Tab Extra (nur solange es ihn gibt), sonst 1…N
  const activeTab = s.refTab === EXTRA_TAB && extra ? EXTRA_TAB : tabs ? Math.min(Math.max(1, s.refTab ?? 1), tabs.length) : 1;
  // Bis die Tabs vom Server da sind, die zuletzt benutzten Refs zeigen
  const tabRefs = tabs ? (activeTab === EXTRA_TAB ? (extra ?? []) : tabs[activeTab - 1]) : s.refs;
  // Ref-Bibliothek statt Ref-Tabs (Schalter im Bereich „Referenzen“) – erst, wenn sie geladen ist
  const useLib = s.refSource === "library" && !!lib.items;

  useEffect(() => {
    const stored = loadLocal<{ s: H3Settings; lastSeed: number | null }>(STORAGE_KEY, { s: defaultH3Settings(), lastSeed: null });
    setS({ ...defaultH3Settings(), ...stored.s, blocks: { ...emptyBlocks(), ...stored.s?.blocks } });
    setLastSeed(stored.lastSeed);
    setLoaded(true);
    refTabs.init(stored.s?.refs ?? []);
    const from = params.get("from");
    if (from)
      api<{ job: JobRecord | null }>(`/api/jobs/${from}`)
        .then(({ job }) => {
          if (job?.generator !== "h3") return;
          const js = job.settings as H3Settings;
          setS((cur) => ({ ...defaultH3Settings(), ...js, refTab: cur.refTab, seed: job.seed }));
          setJobRefs(js.refs ?? []);
        })
        .catch(() => {});
  }, []);

  useEffect(() => {
    if (loaded) saveLocal(STORAGE_KEY, { s: { ...s, refs: tabRefs }, lastSeed });
  }, [loaded, s, tabRefs, lastSeed]);

  // Gespeichertes DiT-Modell liegt nicht auf dem Pod (z. B. V2 gewählt, neuer Pod hat nur v1.3)
  useEffect(() => {
    if (!loaded || !options) return;
    const swap = h3DitFallback(s.ditModel, options.h3.unets);
    if (!swap) return;
    const sw = switchH3Model(s, swap, loadLocal<H3SamplingMemory>(SAMPLING_KEY, {}), options.h3);
    saveLocal(SAMPLING_KEY, sw.memory);
    setModelNote(`„${s.ditModel}“ liegt nicht auf dem Pod – auf „${swap}“ umgestellt${sw.applied ? ` (${sw.applied.sampler} / ${sw.applied.scheduler}, ${sw.applied.steps} Steps)` : ""}.`);
    setS((x) => ({ ...x, ...sw.patch }));
    // nur beim Modell- oder Pod-Wechsel prüfen, nicht bei jeder Sampling-Änderung
  }, [loaded, options, s.ditModel]);

  /** Modell wechseln: Sampling-Werte des alten merken, die des neuen einsetzen */
  function pickDit(file: string) {
    const sw = switchH3Model(s, file, loadLocal<H3SamplingMemory>(SAMPLING_KEY, {}), options?.h3);
    saveLocal(SAMPLING_KEY, sw.memory);
    setModelNote(sw.applied ? `Sampling für dieses Modell: ${sw.applied.sampler} / ${sw.applied.scheduler}, ${sw.applied.steps} Steps.` : null);
    set(sw.patch);
  }

  // Refs aus einem gespeicherten Job in einen passenden Tab legen, sobald die Tabs geladen sind
  useEffect(() => {
    if (!jobRefs || !tabs) return;
    // „Einstellungen übernehmen“: Refs des Videos immer in Tab Extra – Tab 1…N bleiben unberührt
    refTabs.setExtra(jobRefs);
    setJobRefs(null);
    set({ refTab: EXTRA_TAB, refSource: "tabs" });
    setRefNote(
      jobRefs.length
        ? `${jobRefs.length === 1 ? "Die Referenz" : `Die ${jobRefs.length} Referenzen`} des Videos ${jobRefs.length === 1 ? "liegt" : "liegen"} in „Tab Extra“ – deine Tabs 1–${tabs.length} sind unverändert.`
        : "Das Video hatte keine Referenzen – „Tab Extra“ ist leer.",
    );
  }, [jobRefs, tabs]);

  const isRef = s.mode === "REF2VA";
  const useBlocks = isRef && s.promptInput === "blocks";
  const isBatch = s.promptInput === "batch";
  // Einzel-Prompt mit Bibliothek: Auswahl + Namen im Text („<Mia Uniform>“) → Referenzen und <Picture n>
  const libApplied = useMemo(
    () => (useLib && !isBatch ? applyLibrary({ promptInput: s.promptInput, mode: s.mode, blocks: s.blocks, fullPrompt: s.fullPrompt }, lib.items!, lib.pick) : null),
    [useLib, isBatch, s.promptInput, s.mode, s.blocks, s.fullPrompt, lib.items, lib.pick],
  );
  const refs = libApplied ? libApplied.settings.refs : tabRefs;
  const refsWhere = useLib ? "der Auswahl aus der Ref-Bibliothek" : refTabName(activeTab);
  const finalPrompt = isBatch ? "" : h3PromptText(libApplied ? { ...s, ...libApplied.settings } : s);

  const batch = useMemo(
    () =>
      isBatch
        ? parseVideoBatch(s.batchText ?? "", {
            mode: s.mode,
            noDialogue: s.noDialogue,
            tabs: tabs ?? undefined,
            extra,
            defaultTab: activeTab,
            library: lib.items ?? undefined,
            pick: lib.pick,
            source: useLib ? "library" : "tabs",
          })
        : null,
    [isBatch, s.batchText, s.mode, s.noDialogue, tabs, extra, activeTab, lib.items, lib.pick, useLib],
  );
  const batchReady = !!batch && batch.items.length > 0 && !batch.errors.length;
  const batchSeconds = (batch?.items ?? []).map((it) => it.duration ?? s.duration);
  const batchLabel =
    batchSeconds.length && batchSeconds.some((x) => x !== batchSeconds[0])
      ? `Batch generieren – ${batchSeconds.length} Clips · ${batchSeconds.reduce((a, b) => a + b, 0)}s`
      : `Batch generieren – ${batchSeconds.length} Clips × ${batchSeconds[0] ?? s.duration}s`;
  const warnings = useMemo(() => {
    if (isBatch) return [];
    const missingTags = isRef ? tagWarnings(finalPrompt, refs) : [];
    const unknownTags = libApplied?.resolved.unknownTags ?? [];
    return [
      ...(missingTags.length ? [`${missingTags.join(", ")} gibt es in ${refsWhere} nicht`] : []),
      ...(unknownTags.length ? [`${unknownTags.join(", ")} ist kein Name aus der Ref-Bibliothek`] : []),
      ...checkH3Prompt(finalPrompt, useBlocks ? s.blocks.overall_soundscape : finalPrompt, s.noDialogue),
    ];
  }, [isBatch, isRef, finalPrompt, refs, refsWhere, libApplied, useBlocks, s.blocks.overall_soundscape, s.noDialogue]);
  // harte Grenze (9 Bilder, 3 Videos, 3 Tonspuren) – mit Bibliothek kann der Prompt-Text sie überschreiten
  const refLimit = !isBatch && isRef && useLib ? refLimitError(refs) : null;
  const modes = options?.h3.modes.length ? options.h3.modes : ["REF2VA", "FL2VA", "T2VA", "I2VA", "L2VA"];
  const missing = options?.h3.missingNodes ?? [];
  const resId = H3_RESOLUTIONS.findIndex((r) => r.width === s.width && r.height === s.height);
  // Bild-Modus: eigene Auflösung, Standard nativ 1080p (die Video-Auflösung bleibt unberührt)
  const stillW = s.stillWidth ?? H3_STILL_DEFAULT.width;
  const stillH = s.stillHeight ?? H3_STILL_DEFAULT.height;
  const stillResId = H3_STILL_RESOLUTIONS.findIndex((r) => r.width === stillW && r.height === stillH);
  const tooManyImages = !isBatch && refs.filter((r) => r.kind === "image").length > imageLimit(s.mode);

  const pasteFull = (raw: string) => {
    // Mehrere Prompts in der Zwischenablage (getrennt durch --- oder „Clip N“) → Batch
    const multi = parseVideoBatch(raw, { mode: s.mode, noDialogue: s.noDialogue });
    if (isBatch || multi.items.length + multi.errors.length >= 2) {
      set({ promptInput: "batch", batchText: raw });
      setPasteInfo(`${multi.items.length} Clips erkannt – Batch-Modus: jeder Clip wird ein eigener Job.`);
      return;
    }
    // Erste Zeile „Clip 35“ o. Ä. wird zum Dateinamen und nicht Teil des Prompts; Kopfzeilen
    // („Refs: Mia, Strand“, „Ref-Tab 3“, „Dauer 8“) stellen Referenzen und Dauer ein
    const head = splitClipHead(raw);
    const { name, text } = head;
    const more: Partial<H3Settings> = {};
    let named = name ? ` Clip-Name „${name}“ übernommen.` : " Keine Clip-Zeile oben – Dateiname nach Uhrzeit.";
    if (head.duration !== null && head.duration >= CLIP_MIN_SECONDS && head.duration <= CLIP_MAX_SECONDS) {
      more.duration = head.duration;
      named += ` Dauer ${head.duration} s.`;
    }
    if (head.refs !== null && lib.items) {
      const res = resolveLibrary("", lib.items, { listed: head.refs });
      lib.setPick(res.items.map((it) => it.id));
      more.refSource = "library";
      named += ` ${res.items.length} ${res.items.length === 1 ? "Referenz" : "Referenzen"} aus der Bibliothek gewählt.`;
      if (res.unknown.length) named += ` Achtung: ${unknownNamesMessage(res.unknown, lib.items)}.`;
    } else if (head.tab !== null && tabs && (head.tab === EXTRA_TAB ? !!extra : !!tabs[head.tab - 1])) {
      more.refTab = head.tab;
      more.refSource = "tabs";
      named += ` ${refTabName(head.tab)} gewählt.`;
    }
    const blocks = parseH3Prompt(text);
    if (blocks) {
      set({ ...more, blocks, fullPrompt: text, promptInput: "blocks", clipName: name });
      setPasteInfo(`Blöcke erkannt und verteilt.${named}`);
    } else {
      set({ ...more, fullPrompt: text, promptInput: "full", clipName: name });
      setPasteInfo(isRef ? `Keine vollständigen Blöcke erkannt – Text steht unverändert unter „Kompletten Prompt einfügen“.${named}` : name ? named.trim() : null);
    }
  };
  /** Ganzer Prompt (evtl. mit Clip-Zeile) statt nur ein Block? */
  const isFullPrompt = (raw: string) => {
    if (parseVideoBatch(raw, { mode: s.mode, noDialogue: s.noDialogue }).items.length >= 2) return true;
    const { text } = splitClipHead(raw);
    return !!parseH3Prompt(text) && (text.match(/^\s*[a-z_]+\s*:/gim)?.length ?? 0) >= 3;
  };
  const clipFile = safeClipName(s.clipName ?? "");
  const nextClip = nextClipName(s.clipName ?? "");

  const generate = async () => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      setFailedInfo([]);
      setSpreadInfo(null);
      const res = await api<{ promptIds: string[]; seeds: number[]; batchId?: string; failed?: { name: string; error: string }[]; spread?: SpreadResult }>("/api/generate/video", {
        method: "POST",
        json: {
          spread: spread.active,
          settings: {
            ...s,
            ...(s.still ? { stillWidth: stillW, stillHeight: stillH } : {}),
            refs: tabRefs,
            refTab: activeTab,
            refTabs: tabs ?? undefined,
            refExtra: extra,
            refSource: useLib ? "library" : "tabs",
            refLibrary: lib.items ?? undefined,
            refPick: lib.pick,
          },
        },
      });
      setSubmitted({ promptIds: res.promptIds, seeds: res.seeds, batchId: res.batchId, kind: s.still ? "image" : "video" });
      if (res.seeds.length) setLastSeed(res.seeds[res.seeds.length - 1]);
      setFailedInfo((res.failed ?? []).map((f) => `${f.name}: ${f.error}`));
      setSpreadInfo(res.spread ?? null);
    } catch (err) {
      const e = err as ApiError;
      setSubmitError({
        message: e.message,
        nodeErrors: e.data?.node_errors as Record<string, unknown> | undefined,
        comfyDown: e.comfyDown,
        batchErrors: e.data?.batchErrors as { block: number; message: string }[] | undefined,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const o = options;
  const still = !!s.still;
  return (
    <main className="page">
      <div className="flex items-center justify-between px-1">
        <h1 className="text-lg font-semibold">MiniMax H3</h1>
        <span className="flex items-center gap-3">
          <Link href="/animieren" className="text-sm text-accent underline">
            🎞️ Bild animieren
          </Link>
          <BellToggle />
        </span>
      </div>
      {optError && (optError instanceof ApiError && optError.comfyDown ? <ComfyDown onRetry={reload} /> : <ErrorBox>{optError.message}</ErrorBox>)}
      {missing.length > 0 && <WarnBox>Auf dem Pod fehlen Nodes: {missing.join(", ")}. Video ist deaktiviert, bis ComfyUI-DaSiWa-Nodes installiert ist.</WarnBox>}

      <Section title="Grundeinstellungen" defaultOpen right={still ? `${s.mode} · Bild` : `${s.mode} · ${s.duration}s`}>
        <Field
          label="Ausgabe"
          hint={still ? "Bild-Modus: gleiche Refs und Prompts, H3 rechnet nur einen ganz kurzen Take in höherer Auflösung und speichert ein PNG (Ordner „thumbnail“)." : undefined}
        >
          <Segmented
            value={still ? "bild" : "video"}
            options={[
              { value: "video", label: "🎬 Video" },
              { value: "bild", label: "📸 Bild" },
            ]}
            onChange={(v) => set({ still: v === "bild" })}
          />
        </Field>
        <Field label="Modus">
          <Select value={s.mode} onChange={(v) => set({ mode: v })} options={modes} />
        </Field>
        {!still && (
          <Field label="Dauer (Sekunden)" hint={isBatch ? "Im Batch: gilt für Clips ohne eigene Zeile „Dauer 8“." : undefined}>
            <Slider value={s.duration} min={2} max={15} step={1} onChange={(v) => set({ duration: v })} />
          </Field>
        )}
        {still ? (
          <>
            <Field label="Auflösung" right={`${stillW}×${stillH}`} hint="Nativ aus H3, ohne Hochskalieren. 1080 ist kein Vielfaches von 32, deshalb 1088.">
              <Segmented
                value={stillResId}
                options={[...H3_STILL_RESOLUTIONS.map((r, i) => ({ value: i, label: r.label })), { value: -1, label: "Custom" }]}
                onChange={(i) =>
                  i >= 0 ? set({ stillWidth: H3_STILL_RESOLUTIONS[i].width, stillHeight: H3_STILL_RESOLUTIONS[i].height }) : set({ stillWidth: stillW + 32, stillHeight: stillH })
                }
              />
            </Field>
            {stillResId === -1 && (
              <div className="grid grid-cols-2 gap-2">
                <Field label="Breite">
                  <NumberInput value={stillW} step={32} min={256} max={2560} onChange={(v) => set({ stillWidth: v ?? H3_STILL_DEFAULT.width })} />
                </Field>
                <Field label="Höhe">
                  <NumberInput value={stillH} step={32} min={256} max={2560} onChange={(v) => set({ stillHeight: v ?? H3_STILL_DEFAULT.height })} />
                </Field>
              </div>
            )}
          </>
        ) : (
          <>
            <Field
              label="Auflösung"
              right={`${s.width}×${s.height}`}
              hint={resId === -1 && (s.width % 32 !== 0 || s.height % 32 !== 0) ? "H3 rechnet im 32-px-Raster – am besten Vielfache von 32." : "Native 768p wie in ComfyUI (kurze Seite 768 px)."}
            >
              <Segmented
                value={resId}
                options={[...H3_RESOLUTIONS.map((r, i) => ({ value: i, label: r.label })), { value: -1, label: "Custom" }]}
                onChange={(i) => (i >= 0 ? set({ width: H3_RESOLUTIONS[i].width, height: H3_RESOLUTIONS[i].height }) : set({ width: s.width + 32 }))}
              />
            </Field>
            {resId === -1 && (
              <div className="grid grid-cols-2 gap-2">
                <Field label="Breite">
                  <NumberInput value={s.width} step={32} min={256} max={2048} onChange={(v) => set({ width: v ?? 1024 })} />
                </Field>
                <Field label="Höhe">
                  <NumberInput value={s.height} step={32} min={256} max={2048} onChange={(v) => set({ height: v ?? 768 })} />
                </Field>
              </div>
            )}
            <Field label="Frame-Rate">
              <Slider value={s.frameRate} min={8} max={60} step={1} onChange={(v) => set({ frameRate: v })} />
            </Field>
          </>
        )}
      </Section>

      <section className="card space-y-3 p-4">
        <div className="flex items-center justify-between">
          <span className="font-semibold">Prompt</span>
          <button type="button" className="text-sm text-accent underline" onClick={() => setShowPreview(!showPreview)}>
            Prompt prüfen
          </button>
        </div>
        <PasteButton block label="📋 Prompt aus Zwischenablage einfügen (ersetzt alles)" onPaste={pasteFull} />
        {!isBatch && (
        <Field
          label="Clip-Name"
          hint={clipFile ? `Datei: ${clipFile}_00001.mp4 (beim nächsten Mal _00002 …)` : "Leer = Datei nach Uhrzeit. Steht über dem Prompt eine Zeile wie „Clip 35“, wird sie hier automatisch übernommen."}
        >
          <div className="flex gap-2">
            <input className="input flex-1" value={s.clipName ?? ""} onChange={(e) => set({ clipName: e.target.value })} placeholder="z. B. Clip 35" />
            {nextClip && (
              <button type="button" className="btn btn-ghost px-3 text-sm" onClick={() => set({ clipName: nextClip })} title={nextClip}>
                +1
              </button>
            )}
            {s.clipName && (
              <button type="button" className="btn btn-ghost px-3" aria-label="Clip-Name leeren" onClick={() => set({ clipName: "" })}>
                ✕
              </button>
            )}
          </div>
        </Field>
        )}
        <Segmented
          value={isBatch ? "batch" : isRef ? s.promptInput : "full"}
          options={[
            ...(isRef
              ? [
                  { value: "blocks" as const, label: "Blöcke" },
                  { value: "full" as const, label: "Kompletter Prompt" },
                ]
              : [{ value: "full" as const, label: "Einzeln" }]),
            { value: "batch" as const, label: "Batch" },
          ]}
          onChange={(v) =>
            set({
              promptInput: v,
              fullPrompt: v === "full" && !s.fullPrompt && s.promptInput === "blocks" ? h3PromptText({ ...s, promptInput: "blocks" }) : s.fullPrompt,
            })
          }
        />
        {isBatch ? (
          <div className="space-y-3">
            <Field
              label="Viele Prompts auf einmal"
              hint="Prompts mit einer Zeile „---“ trennen – oder einfach jeden mit „Clip 35“, „Clip 36“ … beginnen. Die Clip-Zeile wird zum Dateinamen. Darüber eine Zeile „Ref-Tab 3“ nimmt für diesen Clip die Referenzen aus Tab 3 (sonst der gewählte Tab), eine Zeile „Dauer 8“ macht ihn 8 s lang (sonst der Regler oben). Mit der Ref-Bibliothek: eine Zeile „Refs: Mia Uniform, Strand Abend“ nimmt genau diese Referenzen (Reihenfolge = <Picture 1>, <Picture 2> …). Alle anderen Einstellungen und LoRAs gelten für alle Clips. Jeder Clip wird ein eigener Job und sofort in die Warteschlange gestellt – läuft auch bei gesperrtem Handy weiter."
            >
              <textarea
                className="input min-h-72 text-sm"
                value={s.batchText ?? ""}
                placeholder={"Ref-Tab 1\nClip 35\nDauer 8\nsubject_definitions:\n…\n\n---\n\nRef-Tab 3\nClip 36\nDauer 12\nsubject_definitions:\n…"}
                onChange={(e) => set({ batchText: e.target.value })}
              />
            </Field>
            <SpreadToggle spread={spread} jobs={batch?.items.length ?? 0} what="Clips" />
            {batch && (batch.items.length > 0 || batch.errors.length > 0) && (
              <div className="space-y-2">
                <p className="text-sm font-medium">
                  {batch.items.length} Clips erkannt{batch.errors.length ? ` · ${batch.errors.length} fehlerhaft` : ""}
                </p>
                {batch.errors.length > 0 && (
                  <ErrorBox>
                    <ul className="space-y-1">
                      {batch.errors.map((e, i) => (
                        <li key={i}>{e.block ? `Abschnitt ${e.block}: ` : ""}{e.message}</li>
                      ))}
                    </ul>
                  </ErrorBox>
                )}
                <ol className="space-y-1.5">
                  {batch.items.map((it, i) => (
                    <li key={i} className="rounded-xl border border-line bg-bg px-3 py-2 text-sm">
                      <p>
                        <span className="text-muted">{i + 1}.</span> <span className="font-medium">{it.name || "ohne Namen (Uhrzeit)"}</span>
                        {it.refNames ? (
                          <span className="ml-2 rounded-md bg-card px-1.5 py-0.5 text-xs text-soft">Bibliothek · {it.refNames.length} Refs</span>
                        ) : (
                          it.refTab !== null &&
                          isRef && (
                            <span className="ml-2 rounded-md bg-card px-1.5 py-0.5 text-xs text-soft">
                              {refTabShort(it.refTab)} · {it.refs?.length ?? 0} Refs
                            </span>
                          )
                        )}
                        <span className={`ml-2 rounded-md bg-card px-1.5 py-0.5 text-xs ${it.duration !== null ? "text-accent" : "text-muted"}`}>
                          {it.duration ?? s.duration} s
                        </span>
                      </p>
                      {it.refNames && it.refNames.length > 0 && <p className="truncate text-xs text-soft">{it.refNames.map((n, k) => `${k + 1}. ${n}`).join(" · ")}</p>}
                      {it.preview && <p className="truncate text-xs text-muted">{it.preview}</p>}
                      {it.warnings.map((w) => (
                        <p key={w} className="text-xs text-amber-200">
                          ⚠ {w}
                        </p>
                      ))}
                    </li>
                  ))}
                </ol>
                {batch.skipped.length > 0 && <p className="text-xs text-muted">Übersprungen (kein Prompt): {batch.skipped.map((x) => `„${x}“`).join(", ")}</p>}
              </div>
            )}
          </div>
        ) : useBlocks ? (
          H3_BLOCK_KEYS.map((key) => (
            <Field
              key={key}
              label={H3_BLOCK_LABELS[key]}
              right={
                <PasteButton
                  label="📋"
                  onPaste={(t) =>
                    // Ganzer Prompt in der Zwischenablage → auf alle Blöcke verteilen, sonst nur diesen Block ersetzen
                    isFullPrompt(t) ? pasteFull(t) : set({ blocks: { ...s.blocks, [key]: t } })
                  }
                />
              }
            >
              <textarea
                className={`input ${key === "detailed_description" ? "min-h-48" : "min-h-20"}`}
                value={s.blocks[key]}
                onChange={(e) => set({ blocks: { ...s.blocks, [key]: e.target.value } })}
                onPaste={(e) => {
                  // Ganzen Prompt in ein Feld eingefügt? → automatisch verteilen
                  const text = e.clipboardData.getData("text");
                  if (isFullPrompt(text)) {
                    e.preventDefault();
                    pasteFull(text);
                  }
                }}
              />
            </Field>
          ))
        ) : (
          <Field label={isRef ? "Kompletter Prompt" : "Prompt"} hint={isRef ? "Beim Einfügen werden die Blöcke erkannt und in die Einzelfelder verteilt." : undefined}>
            <textarea
              className="input min-h-72 text-sm"
              value={s.fullPrompt}
              onChange={(e) => set({ fullPrompt: e.target.value })}
              onPaste={(e) => {
                const el = e.currentTarget;
                const replacesAll = !el.value || (el.selectionStart === 0 && el.selectionEnd === el.value.length);
                if (isRef && replacesAll) {
                  e.preventDefault();
                  pasteFull(e.clipboardData.getData("text"));
                }
              }}
            />
          </Field>
        )}
        {isRef && !useBlocks && !isBatch && (
          <button type="button" className="btn btn-ghost w-full" onClick={() => pasteFull(s.fullPrompt)}>
            In Blöcke verteilen
          </button>
        )}
        {pasteInfo && <p className="text-xs text-muted">{pasteInfo}</p>}
        <Toggle checked={s.noDialogue} onChange={(v) => set({ noDialogue: v })} label="Kein Dialog" />
        {warnings.length > 0 && (
          <WarnBox>
            <ul className="space-y-1">
              {warnings.map((w) => (
                <li key={w}>⚠ {w}</li>
              ))}
            </ul>
          </WarnBox>
        )}
        {showPreview && !isBatch && <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-xl bg-bg p-3 text-xs">{finalPrompt || "(leer)"}</pre>}
      </section>

      <Section
        title="Referenzen"
        defaultOpen={refs.length > 0 || (tabs?.some((t) => t.length) ?? false) || s.refSource === "library"}
        right={useLib ? `Bibliothek · ${isBatch ? lib.pick.length : refs.length}` : `${refTabShort(activeTab)} · ${refs.length}`}
      >
        <Segmented
          value={s.refSource === "library" ? "library" : "tabs"}
          options={[
            { value: "tabs" as const, label: "Ref-Tabs" },
            { value: "library" as const, label: `Bibliothek${lib.items?.length ? ` (${lib.items.length})` : ""}` },
          ]}
          onChange={(v) => {
            set({ refSource: v });
            setRefNote(null);
          }}
        />
        {s.refSource === "library" ? (
          <RefLibraryPanel
            lib={lib}
            audioCut={audioCutSeconds(s)}
            mode={s.mode}
            isBatch={isBatch}
            tabs={tabs}
            fromPrompt={(libApplied?.resolved.items ?? []).filter((it) => libApplied!.resolved.fromText.includes(it.name)).map((it) => ({ name: it.name, tag: refTag(refs, refs[libApplied!.resolved.items.indexOf(it)]) }))}
          />
        ) : (
          <>
        {tabs && (
          <TabGroups
            tabs={tabs}
            group={refTabs.group}
            extraCount={extra?.length ?? 0}
            onSaved={(name) => refTabs.setGroupName(name)}
            onClearAll={() => {
              refTabs.replaceAll(emptyTabs(), null);
              refTabs.closeExtra();
              set({ refTab: 1 });
              setRefNote(null);
            }}
            onLoad={(groupTabs, name) => {
              refTabs.replaceAll(groupTabs.length ? groupTabs : emptyTabs(), name);
              if (activeTab !== EXTRA_TAB) set({ refTab: 1 });
              setRefNote(null);
            }}
          />
        )}
        {tabs && (
          <RefTabsBar
            tabs={tabs}
            extra={extra}
            active={activeTab}
            onSelect={(tab) => {
              set({ refTab: tab });
              setRefNote(null);
            }}
            onAdd={() => {
              const tab = refTabs.addTab();
              if (tab) set({ refTab: tab });
            }}
            onCopy={(to) => {
              const tab = refTabs.copyTab(activeTab, to);
              if (!tab) return;
              setRefNote(`${refTabShort(activeTab)} nach Tab ${tab} kopiert – jetzt bearbeitest du Tab ${tab}.`);
              set({ refTab: tab });
            }}
            onCloseExtra={() => {
              refTabs.closeExtra();
              if (activeTab === EXTRA_TAB) set({ refTab: 1 });
              setRefNote(null);
            }}
          />
        )}
        {refTabs.error && <ErrorBox>{refTabs.error}</ErrorBox>}
        {refNote && <p className="text-xs text-muted">{refNote}</p>}
        {/* key: beim Tab-Wechsel Upload-Zustand des Editors zurücksetzen */}
        <RefEditor key={activeTab} mode={s.mode} refs={tabRefs} audioCut={audioCutSeconds(s)} onChange={(r) => (tabs ? refTabs.update(activeTab, r) : set({ refs: r }))} />
          </>
        )}
        {s.mode === "REF2VA" && (
          <Toggle
            checked={audioCutSeconds(s) > 0}
            onChange={(v) => set({ audioCut: v ? AUDIO_CUT_DEFAULT : 0 })}
            label={`Audio automatisch auf ${AUDIO_CUT_DEFAULT.toLocaleString("de")} s kürzen`}
            hint={`An: Jede Audio-Referenz (auch Videos im Modus „nur Ton“) läuft ab ihrem Start höchstens ${AUDIO_CUT_DEFAULT.toLocaleString("de")} s – gilt für Ref-Tabs, Bibliothek und Batch. So passen immer 3 Stimmen in die 15 s. Aus: Es gilt, was bei „Ende“ steht.`}
          />
        )}
        {(o?.h3.refImageSizes ?? []).includes("max") && (
          <Toggle
            checked={s.refImageSize === "max"}
            onChange={(v) => set({ refImageSize: v ? "max" : "match" })}
            label="Referenzbilder in voller Auflösung"
            hint="Aus: Referenzen werden auf die Videogröße verkleinert (schnell). An: bis 2048 px kurze Kante – genauere Gesichter und Details, vor allem bei Bildern mit mehreren Figuren oder Panels, dafür deutlich langsamer."
          />
        )}
      </Section>

      <Section title="Modelle">
        <Field label="DiT-Modell">
          <Select
            value={s.ditModel}
            onChange={pickDit}
            options={o?.h3.unets ?? o?.unets ?? []}
          />
        </Field>
        {modelNote && <p className="text-xs text-soft">{modelNote}</p>}
        <SingularitySwitch value={s.ditModel} available={o?.h3.unets ?? o?.unets ?? []} onChange={pickDit} onReload={reload} />
        <Field label="Text-Encoder">
          <Select value={s.textEncoder} onChange={(v) => set({ textEncoder: v })} options={o?.h3.clips ?? o?.clips ?? []} />
        </Field>
        {(o?.h3.vaes.length ?? 0) > 1 && (
          <Field label="Video-VAE" hint="„int8_convrot“ decodiert etwa doppelt so schnell. Bei Bildfehlern zurück auf fp16.">
            <Select value={s.videoVae || H3_VAE_DEFAULT} onChange={(v) => set({ videoVae: v })} options={o?.h3.vaes ?? []} />
          </Field>
        )}
        <Field label="LoRAs" hint="Turbo-LoRA: neben „ref2v_turbo_4step_v0.1“ lädt das Pod-Setup jetzt auch „4step_v1.0“ und „8step_v1.1“ – immer nur eine davon aktiv lassen.">
          <LoraList loras={s.loras} onChange={(loras) => set({ loras })} available={o?.h3.loras ?? o?.loras ?? []} target="video" use={o?.loraUse} max={H3_MAX_LORAS} onReload={reload} />
        </Field>
      </Section>

      <Section title="Sampling">
        <Field label="Steps" hint="Mit Turbo-LoRA reichen wenige Steps. Referenzen (Gesicht, Outfit) und Ton halten laut ComfyUI-Doku mit mehr Steps besser – bei Abweichungen 12–16 probieren.">
          <Slider value={s.steps} min={1} max={40} onChange={(v) => set({ steps: v })} />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Sampler">
            <Select value={s.sampler} onChange={(v) => set({ sampler: v })} options={samplerOptions(o?.h3.samplers ?? [])} />
          </Field>
          <Field label="Scheduler">
            <Select value={s.scheduler} onChange={(v) => set({ scheduler: v })} options={o?.h3.schedulers ?? []} />
          </Field>
        </div>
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
      </Section>

      {!still && (
        <Section title="Ausgabe">
          <Toggle
            checked={s.interpolation}
            onChange={(v) => set({ interpolation: v })}
            label="Frame-Interpolation (RIFE ×2)"
            disabled={o ? !o.h3.interpolationAvailable : false}
          />
          <Toggle checked={s.livePreview} onChange={(v) => set({ livePreview: v })} label="Live-Vorschau" disabled={o ? !o.h3.livePreviewAvailable : false} />
          <Field
            label="Format"
            hint={s.videoCodec === "Auto" ? "AV1 ist kleiner, lässt sich am iPhone aber nicht in „Fotos“ sichern." : "H.264 – läuft überall und lässt sich am iPhone in „Fotos“ sichern."}
          >
            <Segmented
              value={s.videoCodec ?? "H.264"}
              options={[
                { value: "H.264", label: "iPhone (H.264)" },
                { value: "Auto", label: "Auto (AV1)" },
              ]}
              onChange={(v) => set({ videoCodec: v })}
            />
          </Field>
          <Field label="Video-Qualität (CRF, kleiner = besser)">
            <Slider value={s.quality} min={10} max={40} onChange={(v) => set({ quality: v })} />
          </Field>
        </Section>
      )}

      {s.mode === "REF2VA" && !isBatch && !refLimit && refWarnings(cutAudio(refs, audioCutSeconds(s))).length > 0 && (
        <WarnBox>Referenzen in {useLib ? "der Auswahl" : refTabShort(activeTab)} prüfen (sonst bricht der Job ab): {refWarnings(cutAudio(refs, audioCutSeconds(s))).join(" ")}</WarnBox>
      )}
      {refLimit && (
        <ErrorBox>
          {refLimit} pro Prompt – Auswahl und Namen im Prompt ergeben zusammen {refs.length} Referenzen. Bitte etwas abwählen.
        </ErrorBox>
      )}
      {submitError && (
        <ErrorBox focus>
          {submitError.comfyDown ? "ComfyUI antwortet nicht – bitte gleich nochmal versuchen." : submitError.message}
          {submitError.nodeErrors && <NodeErrors errors={submitError.nodeErrors} />}
          {submitError.batchErrors && (
            <ul className="mt-2 space-y-1 text-xs">
              {submitError.batchErrors.map((e, i) => (
                <li key={i}>{e.block ? `Abschnitt ${e.block}: ` : ""}{e.message}</li>
              ))}
            </ul>
          )}
        </ErrorBox>
      )}
      <SpreadInfo result={spreadInfo} />
      {failedInfo.length > 0 && (
        <WarnBox>
          Nicht eingereiht: {failedInfo.join(" · ")}
        </WarnBox>
      )}
      {submitted && <JobTracker submitted={submitted} onUseSeed={(seed) => set({ seed })} onAgain={generate} />}

      <div className="sticky-action">
        <button
          type="button"
          className="btn btn-primary h-14 w-full text-lg shadow-lg shadow-black/40"
          disabled={submitting || (isBatch ? !batchReady : !finalPrompt) || missing.length > 0 || tooManyImages || !!refLimit}
          onClick={generate}
        >
          {submitting
            ? "Wird eingereiht …"
            : isBatch
              ? still
                ? `Batch generieren – ${batchSeconds.length} Bilder`
                : batchLabel
              : still
                ? `Bild generieren – ${stillW}×${stillH}`
                : `Video generieren – ${s.duration}s`}
        </button>
      </div>
    </main>
  );
}
