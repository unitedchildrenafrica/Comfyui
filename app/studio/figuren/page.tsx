"use client";

import { useState } from "react";
import { studioPost, useStudio } from "@/components/studio/useStudio";
import { ErrorBox, Field, NumberInput, Section, Slider } from "@/components/ui";
import { BUILTIN_FIGURES, type Figure, MIN_AGE, figureText } from "@/lib/studio";

const NEW: Figure = { id: "", name: "", trigger: "", age: 28, look: "", character: "", loras: BUILTIN_FIGURES[1].loras.map((l, i) => (i ? l : { file: "", strength: 0.35 })), voiceId: "", voiceNote: "", bio: BUILTIN_FIGURES[0].bio, noGos: BUILTIN_FIGURES[0].noGos };

function FigureForm({ initial, isNew, onSaved, onRemoved }: { initial: Figure; isNew?: boolean; onSaved: () => void; onRemoved?: () => void }) {
  const [f, setF] = useState(initial);
  const [state, setState] = useState<"idle" | "busy" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const builtin = BUILTIN_FIGURES.some((b) => b.id === initial.id);
  const set = <K extends keyof Figure>(k: K, v: Figure[K]) => {
    setF((x) => ({ ...x, [k]: v }));
    setState("idle");
  };
  const setLora = (i: number, change: Partial<Figure["loras"][number]>) => set("loras", f.loras.map((l, n) => (n === i ? { ...l, ...change } : l)));

  const run = async (json: Record<string, unknown>, done: () => void) => {
    setState("busy");
    setError(null);
    try {
      await studioPost(json);
      setState("saved");
      done();
    } catch (err) {
      setError((err as Error).message);
      setState("idle");
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-[1fr_6rem] gap-2">
        <Field label="Name">
          <input className="input" value={f.name} disabled={!isNew} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <Field label="Alter">
          <NumberInput value={f.age} min={MIN_AGE} max={80} onChange={(v) => set("age", v ?? 28)} />
        </Field>
      </div>
      <Field label="Trigger-Wort der LoRA">
        <input className="input" value={f.trigger} autoCapitalize="none" autoCorrect="off" onChange={(e) => set("trigger", e.target.value)} />
      </Field>
      <Field label="Aussehen (englisch)" hint={`Steht so im Prompt: „${figureText({ age: f.age, look: f.look.slice(0, 40) })}${f.look.length > 40 ? " …" : ""}“`}>
        <textarea className="input" rows={6} value={f.look} onChange={(e) => set("look", e.target.value)} />
      </Field>
      <Field label="Wesen">
        <input className="input" value={f.character} onChange={(e) => set("character", e.target.value)} />
      </Field>
      <div className="space-y-3">
        <p className="text-sm font-medium text-soft">LoRAs für das Startbild</p>
        {f.loras.map((l, i) => (
          <div key={i} className="space-y-1 rounded-xl border border-line p-3">
            <div className="flex gap-2">
              <input className="input text-sm" value={l.file} placeholder="datei.safetensors" autoCapitalize="none" autoCorrect="off" aria-label={`LoRA ${i + 1}`} onChange={(e) => setLora(i, { file: e.target.value })} />
              <button type="button" className="btn btn-ghost px-3" aria-label={`LoRA ${i + 1} entfernen`} onClick={() => set("loras", f.loras.filter((_, n) => n !== i))}>
                ✕
              </button>
            </div>
            <Slider value={l.strength} min={0} max={2} step={0.05} onChange={(v) => setLora(i, { strength: v })} />
          </div>
        ))}
        {f.loras.length < 6 && (
          <button type="button" className="btn btn-ghost w-full" onClick={() => set("loras", [...f.loras, { file: "", strength: 1 }])}>
            LoRA hinzufügen
          </button>
        )}
      </div>
      <Field label="Stimme" hint="Klangbeschreibung für ElevenLabs">
        <input className="input" value={f.voiceNote} onChange={(e) => set("voiceNote", e.target.value)} />
      </Field>
      <Field label="Voice-ID (ElevenLabs)">
        <input className="input" value={f.voiceId} autoCapitalize="none" autoCorrect="off" onChange={(e) => set("voiceId", e.target.value)} />
      </Field>
      <Field label="Bio">
        <input className="input" value={f.bio} onChange={(e) => set("bio", e.target.value)} />
      </Field>
      <Field label="No-Gos">
        <textarea className="input" rows={2} value={f.noGos} onChange={(e) => set("noGos", e.target.value)} />
      </Field>
      {error && <ErrorBox focus>{error}</ErrorBox>}
      <button type="button" className="btn btn-primary w-full" disabled={state === "busy"} onClick={() => run({ action: "figure", figure: f, isNew: !!isNew }, onSaved)}>
        {state === "busy" ? "Speichert …" : state === "saved" ? "Gespeichert" : isNew ? "Figur anlegen" : "Speichern"}
      </button>
      {!isNew && (
        <button
          type="button"
          className="btn btn-ghost w-full"
          disabled={state === "busy"}
          onClick={() => window.confirm(builtin ? `${f.name} auf die mitgelieferten Werte zurücksetzen?` : `${f.name} löschen?`) && run({ action: "figure-reset", id: f.id }, () => onRemoved?.())}
        >
          {builtin ? "Auf mitgelieferte Werte zurücksetzen" : "Figur löschen"}
        </button>
      )}
    </div>
  );
}

export default function FigurenPage() {
  const { data, error, load } = useStudio();
  // nach Zurücksetzen/Anlegen Formulare mit den neuen Werten neu aufbauen
  const [rev, setRev] = useState(0);
  const reload = async () => {
    await load();
    setRev((r) => r + 1);
  };
  return (
    <main className="page">
      <h1 className="px-1 text-lg font-semibold">Figuren</h1>
      {error && <ErrorBox>{error}</ErrorBox>}
      {data?.figures.map((f) => (
        <Section key={`${f.id}-${rev}`} title={f.name} right={f.voiceId ? "mit Stimme" : "ohne Stimme"}>
          <FigureForm initial={f} onSaved={load} onRemoved={reload} />
        </Section>
      ))}
      {data && (
        <Section key={`new-${rev}`} title="Neue Figur">
          <FigureForm initial={NEW} isNew onSaved={reload} />
        </Section>
      )}
    </main>
  );
}
