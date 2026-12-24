"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { upload } from "@/app/video/RefEditor";
import { JobTracker, type Submitted } from "@/components/JobTracker";
import { SwapFields } from "@/components/studio/SwapFields";
import { studioMedia, studioPost, useStudio, type StudioMedia } from "@/components/studio/useStudio";
import { ErrorBox, Field, NumberInput, Section, Segmented, Select, Slider, Toggle, WarnBox } from "@/components/ui";
import { api, viewUrl } from "@/lib/client";
import { REEL_MAX_SECONDS, REEL_MIN_SECONDS, type Reel, type ReelDraft, SWAP_MAX_SECONDS, defaultDraft, emptySwap, fileKey, maxWords, reelImagePrompt, reelProblems, reelVideoPrompt, spokenWords, startImageFolder, swapSeconds } from "@/lib/studio";
import { reelIdeas } from "@/lib/studioIdeas";

/** Felder, die es beim Personentausch nicht gibt – dort kommen Bewegung und Ort aus dem Video */
function ReelFields({ draft, words, set }: { draft: ReelDraft; words: number; set: <K extends keyof ReelDraft>(k: K, v: ReelDraft[K]) => void }) {
  return (
    <>
      <Toggle checked={draft.speak} onChange={(v) => set("speak", v)} label="Sie spricht" />
      {draft.speak && (
        <Field label="Satz (englisch)" right={`${words} / ${maxWords(draft.seconds)} Wörter`}>
          <textarea className="input" rows={3} value={draft.line} placeholder="I went out for milk. That was two hours ago." onChange={(e) => set("line", e.target.value)} />
        </Field>
      )}
      <Field label="Was sie tut">
        <input className="input" value={draft.action} placeholder="She lifts a plain white cup into frame" onChange={(e) => set("action", e.target.value)} />
      </Field>
      <Field label="Stimmung">
        <input className="input" value={draft.mood} onChange={(e) => set("mood", e.target.value)} />
      </Field>
      <Field label="Länge in Sekunden">
        <Slider value={draft.seconds} min={REEL_MIN_SECONDS} max={REEL_MAX_SECONDS} onChange={(v) => set("seconds", Math.min(REEL_MAX_SECONDS, Math.max(REEL_MIN_SECONDS, Math.round(v))))} />
      </Field>
    </>
  );
}

function ReelMaker() {
  const wanted = useSearchParams().get("id");
  const { data, setData, error: loadError } = useStudio();
  const [reel, setReel] = useState<Reel | null>(null);
  const [draft, setDraft] = useState<ReelDraft>(() => defaultDraft("jade"));
  const [count, setCount] = useState(4);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [images, setImages] = useState<StudioMedia[]>([]);
  const [allImages, setAllImages] = useState(false);
  const [imageJob, setImageJob] = useState<Submitted | null>(null);
  const [videoJob, setVideoJob] = useState<Submitted | null>(null);
  const [useCamera, setUseCamera] = useState(true);
  const [prompt, setPrompt] = useState<"image" | "video" | null>(null);
  const cameraInput = useRef<HTMLInputElement>(null);

  const figure = data?.figures.find((f) => f.id === draft.figureId);
  const set = <K extends keyof ReelDraft>(k: K, v: ReelDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const openReel = useCallback((r: Reel | null, figureId?: string) => {
    setReel(r);
    setDraft((d) => r?.draft ?? defaultDraft(figureId ?? d.figureId));
    setImageJob(null);
    setVideoJob(null);
    setError(null);
    if (!r) return;
    // Läuft davon noch etwas (Seite neu geladen, Handy war gesperrt)? Dann Fortschritt wieder zeigen
    api<{ running: { promptId: string }[]; pending: { promptId: string }[] }>("/api/queue").then(
      (q) => {
        const live = new Set([...q.running, ...q.pending].map((e) => e.promptId));
        const track = (ids: string[], kind: Submitted["kind"]) => {
          const open = ids.filter((i) => live.has(i));
          return open.length ? { promptIds: open, seeds: [], kind } : null;
        };
        setImageJob(track(r.imageJobs, "image"));
        setVideoJob(track(r.videoJobs, "video"));
      },
      () => {},
    );
  }, []);

  // ?id=… aus der Reels-Galerie, einmal beim Laden
  const opened = useRef(false);
  useEffect(() => {
    if (!data || opened.current) return;
    opened.current = true;
    const r = wanted ? data.reels.find((x) => x.id === wanted) : null;
    if (r) openReel(r);
  }, [data, wanted, openReel]);

  const loadImages = useCallback(async () => {
    try {
      setImages(await studioMedia(startImageFolder(draft.figureId), "image"));
    } catch {
      // Pod gerade weg: die Auswahl bleibt, wie sie war
    }
  }, [draft.figureId]);
  useEffect(() => {
    loadImages();
  }, [loadImages]);
  // Solange Startbilder entstehen, alle paar Sekunden nachsehen
  useEffect(() => {
    if (!imageJob) return;
    const t = setInterval(loadImages, 4000);
    return () => clearInterval(t);
  }, [imageJob, loadImages]);

  const problems = useMemo(() => (figure ? reelProblems(figure, draft) : []), [figure, draft]);
  const errors = problems.filter((p) => p.level === "error");
  const warnings = problems.filter((p) => p.level === "warn");
  const words = spokenWords(draft.line);
  const swap = draft.swap;
  const ideas = useMemo(() => reelIdeas(draft.figureId), [draft.figureId]);

  const remember = (r: Reel) => {
    setReel(r);
    setData((d) => d && { ...d, reels: [r, ...d.reels.filter((x) => x.id !== r.id)] });
    return r;
  };
  const save = async () => remember((await studioPost<{ reel: Reel }>({ action: "reel", id: reel?.id, draft })).reel);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const makeImages = () =>
    run("images", async () => {
      const r = await save();
      const x = await studioPost<{ reel: Reel; result: { promptIds: string[]; seeds: number[] } }>({ action: "images", id: r.id, count });
      remember(x.reel);
      setImageJob({ promptIds: x.result.promptIds, seeds: x.result.seeds, kind: "image" });
    });
  const makeVideo = () =>
    run("video", async () => {
      const r = await save();
      const x = await studioPost<{ reel: Reel; result: { promptId: string; seed: number } }>({ action: "video", id: r.id, useCamera });
      remember(x.reel);
      setVideoJob({ promptIds: [x.result.promptId], seeds: [x.result.seed], kind: "video" });
    });
  const choose = (f: StudioMedia) =>
    run("start", async () => {
      const r = reel ?? (await save());
      const same = r.start && fileKey(r.start) === fileKey(f);
      remember((await studioPost<{ reel: Reel }>({ action: "start", id: r.id, file: same ? null : { filename: f.filename, subfolder: f.subfolder, promptId: f.promptId } })).reel);
    });
  const saveCamera = (cameraVideo: string) => run("camera", async () => {
    const r = await studioPost<{ settings: { cameraVideo: string } }>({ action: "settings", settings: { cameraVideo } });
    setData((d) => d && { ...d, settings: r.settings });
  });

  if (!data) return <main className="page">{loadError ? <ErrorBox>{loadError}</ErrorBox> : <p className="px-1 text-sm text-muted">Lädt …</p>}</main>;

  const camera = data.settings.cameraVideo;
  const mine = images.filter((i) => allImages || reel?.imageJobs.includes(i.promptId));
  const chosen = reel?.start ?? null;
  const title = (r: Reel) => `${data.figures.find((f) => f.id === r.draft.figureId)?.name ?? r.draft.figureId}: ${r.draft.title || (r.draft.swap ? "Personentausch" : r.draft.place) || "ohne Titel"}`;

  return (
    <main className="page">
      <h1 className="px-1 text-lg font-semibold">Reel-Maker</h1>
      {data.reels.length > 0 && (
        <Select value={reel?.id ?? ""} onChange={(id) => openReel(data.reels.find((r) => r.id === id) ?? null)} options={[{ value: "", label: "Neues Reel" }, ...data.reels.map((r) => ({ value: r.id, label: title(r) }))]} />
      )}

      <section className="card space-y-4 p-4">
        <h2 className="font-semibold">1. Idee</h2>
        <Segmented
          value={swap ? "swap" : "reel"}
          onChange={(m) => m !== (swap ? "swap" : "reel") && setDraft((d) => (m === "swap" ? { ...d, swap: emptySwap(), seconds: SWAP_MAX_SECONDS } : { ...d, swap: null, seconds: defaultDraft(d.figureId).seconds }))}
          options={[{ value: "reel", label: "Neues Reel" }, { value: "swap", label: "Person tauschen" }]}
        />
        <Segmented value={draft.figureId} onChange={(id) => id !== draft.figureId && (reel || swap ? set("figureId", id) : setDraft(defaultDraft(id)))} options={data.figures.map((f) => ({ value: f.id, label: f.name.split(" ")[0] }))} />
        {swap && (
          <SwapFields
            value={swap}
            seconds={draft.seconds}
            busy={busy}
            run={run}
            onSeconds={(v) => set("seconds", v)}
            onChange={(c) => setDraft((d) => (d.swap ? { ...d, swap: { ...d.swap, ...c } } : d))}
          />
        )}
        {!swap && ideas.length > 0 && (
          <Field label="Fertige Idee übernehmen" hint="Füllt alles aus, danach kannst du jedes Feld ändern.">
            <Select
              value=""
              placeholder="– Idee wählen –"
              onChange={(t) => {
                const idea = ideas.find((i) => i.title === t);
                if (idea) setDraft((d) => ({ ...idea, seconds: d.seconds }));
              }}
              options={ideas.map((i) => ({ value: i.title, label: `${i.title}${i.speak ? "" : " (ohne Sprache)"}` }))}
            />
          </Field>
        )}
        {!swap && (
          <Field label="Ort (englisch)">
            <textarea className="input" rows={2} value={draft.place} placeholder="outside a small petrol station shop at night" onChange={(e) => set("place", e.target.value)} />
          </Field>
        )}
        <Field label="Outfit (englisch)">
          <textarea className="input" rows={2} value={draft.outfit} placeholder="an oversized black hoodie" onChange={(e) => set("outfit", e.target.value)} />
        </Field>
        {!swap && <ReelFields draft={draft} words={words} set={set} />}
        {warnings.length > 0 && (
          <WarnBox>
            <ul className="space-y-1">
              {warnings.map((w) => (
                <li key={w.code}>{w.message}</li>
              ))}
            </ul>
          </WarnBox>
        )}
      </section>

      <Section title={swap ? "Geräusche, Post-Text" : "Licht, Geräusche, Post-Text"}>
        {!swap && (
          <Field label="Licht">
            <input className="input" value={draft.light} onChange={(e) => set("light", e.target.value)} />
          </Field>
        )}
        <Field label="Geräusche" hint="Zwei bis drei konkrete Geräusche. Musik kommt nie dazu.">
          <input className="input" value={draft.sound} onChange={(e) => set("sound", e.target.value)} />
        </Field>
        <Field label="Titel" hint="Wird zum Dateinamen">
          <input className="input" value={draft.title} onChange={(e) => set("title", e.target.value)} />
        </Field>
        <Field label="Seed" hint="Leer = Zufall">
          <NumberInput value={draft.seed} min={0} onChange={(v) => set("seed", v)} />
        </Field>
        <Field label="Caption">
          <textarea className="input" rows={3} value={draft.caption} onChange={(e) => set("caption", e.target.value)} />
        </Field>
        <Field label="Hashtags">
          <input className="input" value={draft.hashtags} autoCapitalize="none" onChange={(e) => set("hashtags", e.target.value)} />
        </Field>
        <Field label="Text im Bild" hint="Nur als Notiz, den Text setzt du beim Posten.">
          <input className="input" value={draft.overlay} onChange={(e) => set("overlay", e.target.value)} />
        </Field>
        <button type="button" className="btn btn-ghost w-full" disabled={!!busy} onClick={() => run("save", save)}>
          {busy === "save" ? "Speichert …" : "Nur speichern"}
        </button>
        {reel && (
          <button
            type="button"
            className="btn btn-ghost w-full"
            disabled={!!busy}
            onClick={() =>
              window.confirm("Diesen Entwurf löschen? Fertige Bilder und Reels bleiben.") &&
              run("delete", async () => {
                await studioPost({ action: "reel-delete", id: reel.id });
                setData((d) => d && { ...d, reels: d.reels.filter((r) => r.id !== reel.id) });
                openReel(null);
              })
            }
          >
            Entwurf löschen
          </button>
        )}
      </Section>

      {figure && (
        <Section title="Prompt prüfen">
          <Segmented value={prompt ?? "image"} onChange={setPrompt} options={[{ value: "image", label: "Startbild" }, { value: "video", label: "Video" }]} />
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-bg p-3 text-xs text-soft">
            {prompt === "video" ? reelVideoPrompt(figure, draft, { cameraRef: useCamera && !!camera }) : reelImagePrompt(figure, draft)}
          </pre>
        </Section>
      )}

      {error && <ErrorBox focus>{error}</ErrorBox>}
      {errors.length > 0 && <p className="px-1 text-sm text-muted">Noch offen: {errors.map((e) => e.message).join(" · ")}</p>}

      <section className="card space-y-4 p-4">
        <h2 className="font-semibold">{swap ? "2. Bild der Figur" : "2. Startbild"}</h2>
        <Segmented value={count} onChange={setCount} options={[1, 2, 3, 4].map((n) => ({ value: n, label: n === 1 ? "1 Bild" : `${n} Bilder` }))} />
        <button type="button" className={`btn w-full ${chosen ? "btn-ghost" : "btn-primary"}`} disabled={!!busy || errors.length > 0} onClick={makeImages}>
          {busy === "images" ? "Startet …" : mine.length ? "Weitere Startbilder erzeugen" : "Startbilder erzeugen"}
        </button>
        {imageJob && <JobTracker submitted={imageJob} hideFiles />}
        {mine.length > 0 && (
          <>
            <p className="text-sm text-muted">{chosen ? "Ausgewählt. Tipp auf ein anderes, um zu wechseln." : swap ? "Tipp auf das Bild, das H3 als Vorlage für die Figur nimmt." : "Tipp auf das Bild, aus dem das Video werden soll."}</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {mine.map((f) => {
                const on = !!chosen && fileKey(chosen) === fileKey(f);
                return (
                  <button key={fileKey(f) + f.promptId} type="button" aria-pressed={on} disabled={busy === "start"} onClick={() => choose(f)} className={`relative aspect-[4/7] overflow-hidden rounded-xl border-2 bg-black ${on ? "border-accent" : "border-transparent"}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={viewUrl(f, { preview: "webp;80" })} alt={`Startbild ${f.filename}`} loading="lazy" className="h-full w-full object-cover" />
                    {on && <span className="absolute inset-x-0 bottom-0 bg-accent py-1 text-center text-xs font-medium text-white">Startbild</span>}
                  </button>
                );
              })}
            </div>
          </>
        )}
        {images.length > 0 && <Toggle checked={allImages} onChange={setAllImages} label={`Alle Startbilder von ${figure?.name ?? "dieser Figur"} zeigen`} />}
      </section>

      <section className="card space-y-4 p-4">
        <h2 className="font-semibold">3. Video</h2>
        <input
          ref={cameraInput}
          type="file"
          accept="video/*,.mp4,.mov,.webm,.mkv"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) run("camera", async () => {
              const name = await upload(file);
              await saveCamera(name);
            });
          }}
        />
        {swap ? null : camera ? (
          <>
            <Toggle checked={useCamera} onChange={setUseCamera} label="Kamera-Referenz verwenden" hint={`Übernimmt nur Wackeln und Handy-Look aus ${camera}. Zieht sie Ort oder Person mit hinein, ausschalten.`} />
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={() => cameraInput.current?.click()}>
                Austauschen
              </button>
              <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={() => saveCamera("")}>
                Entfernen
              </button>
            </div>
          </>
        ) : (
          <Field label="Kamera-Referenz" hint="Freiwillig: ein eigener Clip mit Handy-Wackeln, die ersten 5 Sekunden zählen. Ohne ihn entsteht das Video nur aus dem Startbild.">
            <button type="button" className="btn btn-ghost w-full" disabled={!!busy} onClick={() => cameraInput.current?.click()}>
              {busy === "camera" ? "Lädt hoch …" : "Clip hochladen"}
            </button>
          </Field>
        )}
        <button type="button" className="btn btn-primary w-full" disabled={!!busy || errors.length > 0 || !chosen} onClick={makeVideo}>
          {busy === "video" ? "Startet …" : chosen ? `${swap ? "Person tauschen" : "Reel erzeugen"} (${swap ? swapSeconds(swap, draft.seconds) : draft.seconds} s)` : "Erst ein Startbild wählen"}
        </button>
        {videoJob && <JobTracker submitted={videoJob} onUseSeed={(s) => set("seed", s)} />}
      </section>
    </main>
  );
}

export default function ReelMakerPage() {
  return (
    <Suspense>
      <ReelMaker />
    </Suspense>
  );
}
