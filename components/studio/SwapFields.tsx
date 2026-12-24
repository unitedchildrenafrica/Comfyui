"use client";

import { useRef } from "react";
import { inputFile, upload } from "@/app/video/RefEditor";
import { Field, NumberInput, Segmented, Slider, Toggle } from "@/components/ui";
import { viewUrl } from "@/lib/client";
import { SWAP_MAX_SECONDS, SWAP_MIN_SECONDS, SWAP_ORIGINS, type SwapOrigin, type SwapSource, swapSeconds } from "@/lib/studio";

/** Felder für den Personentausch: Video, Ausschnitt, Zielperson, Herkunft */
export function SwapFields({ value, seconds, busy, onChange, onSeconds, run }: { value: SwapSource; seconds: number; busy: string | null; onChange: (change: Partial<SwapSource>) => void; onSeconds: (s: number) => void; run: (what: string, fn: () => Promise<unknown>) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const used = swapSeconds(value, seconds);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="video/*,.mp4,.mov,.webm,.mkv"
        className="hidden"
        aria-label="Video für den Tausch"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) run("swap", async () => onChange({ video: await upload(file), duration: 0, from: 0 }));
        }}
      />
      {value.video && (
        <video
          key={value.video}
          ref={video}
          src={viewUrl(inputFile(value.video))}
          controls
          muted
          playsInline
          preload="metadata"
          className="max-h-80 w-full rounded-xl bg-black"
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (Number.isFinite(v.duration)) onChange({ duration: Math.round(v.duration * 100) / 100, ...(v.videoWidth ? { landscape: v.videoWidth > v.videoHeight } : {}) });
          }}
        />
      )}
      <button type="button" className="btn btn-ghost w-full" disabled={!!busy} onClick={() => input.current?.click()}>
        {busy === "swap" ? "Lädt hoch …" : value.video ? "Anderes Video wählen" : "Video hochladen"}
      </button>
      {value.video && (
        <>
          <Field label="Ausschnitt ab Sekunde" hint={used >= SWAP_MIN_SECONDS ? `Getauscht wird ${value.from} bis ${Math.round((value.from + used) * 10) / 10} s.` : undefined}>
            <div className="grid grid-cols-[1fr_auto] gap-2">
              <NumberInput value={value.from} min={0} step={0.1} onChange={(v) => onChange({ from: v ?? 0 })} />
              <button type="button" className="btn btn-ghost" onClick={() => video.current && onChange({ from: Math.round(video.current.currentTime * 10) / 10 })}>
                Ab hier
              </button>
            </div>
          </Field>
          <Field label="Länge in Sekunden">
            <Slider value={seconds} min={SWAP_MIN_SECONDS} max={SWAP_MAX_SECONDS} onChange={(v) => onSeconds(Math.min(SWAP_MAX_SECONDS, Math.max(SWAP_MIN_SECONDS, Math.round(v))))} />
          </Field>
          <Toggle checked={value.landscape} onChange={(v) => onChange({ landscape: v })} label="Querformat" />
        </>
      )}
      <Field label="Wer wird ersetzt (englisch)" hint="So beschreiben, dass nur eine Person gemeint sein kann.">
        <input className="input" value={value.person} placeholder="the woman in the red jacket" onChange={(e) => onChange({ person: e.target.value })} />
      </Field>
      <div className="space-y-2">
        <p className="text-sm font-medium text-soft">Herkunft des Videos</p>
        <Segmented<SwapOrigin | ""> value={value.origin} onChange={(origin) => onChange({ origin })} options={SWAP_ORIGINS} />
        {(value.origin === "licensed" || value.origin === "consent") && (
          <input className="input" value={value.originNote} aria-label="Nachweis" placeholder={value.origin === "licensed" ? "Lizenz oder Quelle" : "Wer hat wann zugestimmt?"} onChange={(e) => onChange({ originNote: e.target.value })} />
        )}
      </div>
    </>
  );
}
