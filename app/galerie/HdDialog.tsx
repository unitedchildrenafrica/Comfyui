"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ErrorBox, Segmented, Select, WarnBox } from "@/components/ui";
import { api } from "@/lib/client";
import { HD_PRESETS, HD_SHORT_DEFAULT, type HdClip, type HdMethod, type HdPod } from "@/lib/hd";

type Upscale = { models: string[]; pick: string } | null | undefined;
/** Modell, das Clips benutzen und das dem Pod fehlt (url = gemerkter Download-Link) */
type Missing = { name: string; type: string; clips: number; url?: string; filename?: string };
interface Plan {
  shortSide: number;
  clips: HdClip[];
  server: boolean;
  pods: (HdPod & { waiting: number; upscale: Upscale; missing?: Missing[] })[];
  preferred: string | null;
  /** verbunden, aber nur für Bilder aufgesetzt */
  imageOnly?: { id: string; gpu?: string }[];
  upscale?: Upscale;
  missing?: Missing[];
  upscaler: { filename: string; url: string; sizeBytes: number };
}
export interface HdDone {
  promptIds: string[];
  failed: { name: string; error: string }[];
  skipped: { name: string; reason: string }[];
  podId?: string;
}

const podName = (p: { id: string; gpu?: string }) => `${p.id}${p.gpu ? ` (${p.gpu})` : ""}`;

/**
 * Bestätigung für „In HD neu erstellen“: zeigt je Clip alte → neue Größe, lässt Auflösung, Weg und
 * (bei mehreren Video-Pods) den Pod wählen. Abgeschickt wird erst mit dem Knopf unten.
 */
export function HdDialog({ promptIds, onClose, onDone }: { promptIds: string[]; onClose: () => void; onDone: (r: HdDone) => void }) {
  const [shortSide, setShortSide] = useState(HD_SHORT_DEFAULT);
  const [method, setMethod] = useState<HdMethod>("upscale");
  const [pod, setPod] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadMsg, setLoadMsg] = useState<string | null>(null);
  const [modelMsg, setModelMsg] = useState<string | null>(null);
  const modelPoll = useRef<ReturnType<typeof setInterval> | null>(null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const p = await api<Plan>("/api/hd", { method: "POST", json: { promptIds, shortSide, dryRun: true } });
      setPlan(p);
      setPod((cur) => (cur && p.pods.some((x) => x.id === cur) ? cur : p.preferred));
      setError(null);
      return p;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [promptIds, shortSide]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(
    () => () => {
      poll.current && clearInterval(poll.current);
      modelPoll.current && clearInterval(modelPoll.current);
    },
    [],
  );

  const target = plan?.pods.find((p) => p.id === pod) ?? null;
  // undefined = Pod hat nicht geantwortet, null = Node fehlt
  const upscale: Upscale = plan ? (plan.server ? target?.upscale : plan.upscale) : undefined;
  const missing: Missing[] = (plan ? (plan.server ? target?.missing : plan.missing) : undefined) ?? [];
  const todo = useMemo(() => (plan?.clips ?? []).filter((c) => !c.skip), [plan]);
  const skipped = (plan?.clips ?? []).filter((c) => c.skip);
  const groups = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of todo) {
      const k = `${c.from!.width}×${c.from!.height} → ${c.to!.width}×${c.to!.height}`;
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m];
  }, [todo]);
  const noPod = !!plan?.server && !plan.pods.length;
  // Pod hat auf die Nachfrage nicht geantwortet (ComfyUI startet dort noch, Setup läuft, Tunnel weg)
  const silent = !!plan && upscale === undefined && (plan.server ? !!target : true);
  const blocked = silent || (method === "upscale" && upscale === null);

  // Fehlende Modelle mit gemerktem Link auf den gewählten Pod laden, danach nachsehen, bis sie da sind
  async function loadMissing() {
    const items = missing.filter((m) => m.url).map((m) => ({ url: m.url!, type: m.type, filename: m.filename ?? m.name.split(/[\\/]/).pop()!, title: m.name, ...(m.type === "lora" ? { use: "video" } : {}) }));
    if (!items.length) return;
    setModelMsg("Wird geladen …");
    try {
      const r = await api<{ errors?: string[] }>(`/api/models/downloads${pod ? `?pod=${encodeURIComponent(pod)}` : ""}`, { method: "POST", json: { items } });
      if (r.errors?.length) return setModelMsg(`Laden fehlgeschlagen: ${r.errors.join(" · ")}`);
      let tries = 0;
      modelPoll.current && clearInterval(modelPoll.current);
      modelPoll.current = setInterval(async () => {
        const p = await load();
        const left = (p?.server ? p.pods.find((x) => x.id === pod)?.missing : p?.missing) ?? [];
        if (!left.length || ++tries > 100) {
          modelPoll.current && clearInterval(modelPoll.current);
          setModelMsg(left.length ? "Noch nicht da – Fortschritt unter Setup → Modelle laden." : null);
        }
      }, 6000);
    } catch (err) {
      setModelMsg(`Laden fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function loadUpscaler() {
    if (!plan) return;
    setLoadMsg("Upscaler wird geladen …");
    try {
      const r = await api<{ errors?: string[] }>(`/api/models/downloads${pod ? `?pod=${encodeURIComponent(pod)}` : ""}`, {
        method: "POST",
        json: { items: [{ url: plan.upscaler.url, type: "latent_upscaler", filename: plan.upscaler.filename, sizeBytes: plan.upscaler.sizeBytes, title: "H3 Latent-Upscaler" }] },
      });
      // Pod mit älterem App-Stand kennt den Ordner noch nicht
      if (r.errors?.some((e) => /Unbekannter Typ/.test(e)))
        return setLoadMsg("Die App auf diesem Pod ist älter als diese Funktion. Im Pod-Terminal „bash /workspace/start-frontend.sh“ ausführen (aktualisiert die App; laufende Jobs laufen weiter, der Pod ist dabei etwa eine Minute nicht erreichbar), dann hier noch einmal tippen.");
      if (r.errors?.length) return setLoadMsg(`Laden fehlgeschlagen: ${r.errors.join(" · ")}`);
      // ComfyUI sieht die Datei, sobald sie fertig ist – bis dahin alle 6 s nachsehen (höchstens 3 min)
      let tries = 0;
      poll.current && clearInterval(poll.current);
      poll.current = setInterval(async () => {
        const p = await load();
        const u = p?.server ? p.pods.find((x) => x.id === pod)?.upscale : p?.upscale;
        if ((u && u.pick !== "interpolation") || ++tries > 30) {
          poll.current && clearInterval(poll.current);
          setLoadMsg(u && u.pick !== "interpolation" ? null : "Der Upscaler ist noch nicht da – unter Modelle nachsehen.");
        }
      }, 6000);
    } catch (err) {
      setLoadMsg(`Laden fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<HdDone>("/api/hd", { method: "POST", json: { promptIds, shortSide, method, ...(pod ? { podId: pod } : {}) } });
      // Gar nichts eingereiht: Dialog offen lassen und den Grund zeigen, statt ihn in einer Meldung zu verstecken
      if (!r.promptIds.length && r.failed.length) {
        const reasons = [...new Set(r.failed.map((f) => f.error))];
        return setError(`Kein Clip wurde eingereiht (${r.failed.length} abgelehnt): ${reasons.slice(0, 3).join(" · ")}`);
      }
      onDone(r);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 md:items-center" role="dialog" aria-modal="true" aria-label="In HD neu erstellen" onClick={onClose}>
      <div className="card max-h-[92dvh] w-full max-w-lg space-y-3 overflow-y-auto rounded-b-none p-4 md:rounded-b-2xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-base font-semibold">In HD neu erstellen</h2>
        {!plan && !error && <p className="text-sm text-muted">Lade …</p>}
        {plan && (
          <>
            <div className="space-y-1 text-sm">
              {groups.map(([k, n]) => (
                <p key={k}>
                  <span className="font-medium">
                    {n} {n === 1 ? "Clip" : "Clips"}
                  </span>{" "}
                  · {k}
                </p>
              ))}
              {!todo.length && <p className="text-soft">Von der Auswahl lässt sich nichts in HD neu erstellen.</p>}
              {skipped.length > 0 && (
                <details className="text-xs text-muted">
                  <summary>
                    {skipped.length} {skipped.length === 1 ? "wird" : "werden"} ausgelassen
                  </summary>
                  {skipped.slice(0, 30).map((c) => (
                    <p key={c.promptId}>
                      {c.label}: {c.skip}
                    </p>
                  ))}
                </details>
              )}
            </div>

            <div className="space-y-1">
              <p className="text-xs text-soft">Auflösung (kurze Kante)</p>
              <Segmented value={shortSide} options={HD_PRESETS} onChange={setShortSide} />
            </div>

            <div className="space-y-1">
              <p className="text-xs text-soft">Weg</p>
              <Segmented
                value={method}
                options={[
                  { value: "upscale", label: "Gleicher Clip, hochskaliert" },
                  { value: "direct", label: "Neu in voller Auflösung" },
                ]}
                onChange={setMethod}
              />
              <p className="text-xs text-muted">
                {method === "upscale"
                  ? "Rechnet den Clip mit gleichem Seed in der Original-Auflösung noch einmal – das ergibt denselben Clip – und skaliert ihn im selben Job hoch und schärft nach. Auf einem anderen Pod können Kleinigkeiten abweichen."
                  : "Rechnet mit gleichem Seed direkt in der hohen Auflösung. Das wird ein anderer Take (andere Bewegung, andere Details), dauert deutlich länger, und H3 ist nur auf ca. 1 Megapixel trainiert."}
              </p>
            </div>

            {plan.server && plan.pods.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs text-soft">Pod</p>
                {plan.pods.length > 1 ? (
                  <Select
                    value={pod ?? ""}
                    onChange={setPod}
                    options={plan.pods.map((p) => ({
                      value: p.id,
                      label: `${podName(p)}${p.role === "video" ? " – macht die normalen Videos" : p.role === "bild" ? " – macht die Bilder" : " – frei"}${p.waiting ? ` · ${p.waiting} in der Warteschlange` : ""}`,
                    }))}
                  />
                ) : (
                  <p className="text-sm">
                    {podName(plan.pods[0])}
                    {plan.pods[0].waiting ? ` · ${plan.pods[0].waiting} in der Warteschlange` : ""}
                  </p>
                )}
                {plan.pods.length === 1 && (
                  <p className="text-xs text-muted">
                    {plan.imageOnly?.length
                      ? `${plan.imageOnly.map(podName).join(", ")} ist als reiner Bilder-Pod angemeldet und kann keine Videos – die HD-Jobs stellen sich hier hinter die laufenden Clips. Für HD nebenher den zweiten Pod mit Setup „alles“ oder „video“ aufsetzen.`
                      : "Beim Server ist gerade nur dieser eine Pod angemeldet – die HD-Jobs stellen sich hinter seine laufenden Clips. Ein zweiter Pod erscheint hier, sobald er unter Setup → Pods auftaucht."}
                  </p>
                )}
              </div>
            )}
            {noPod && <WarnBox>Kein Video-Pod verbunden – erst einen Pod starten.</WarnBox>}
            {missing.length > 0 && (
              <WarnBox>
                Auf diesem Pod {missing.length === 1 ? "fehlt ein Modell, das" : `fehlen ${missing.length} Modelle, die`} die gewählten Clips benutzen – betroffene Clips würden abgelehnt:
                {missing.map((m) => (
                  <span key={m.name} className="block pt-1">
                    {m.name} ({m.clips} {m.clips === 1 ? "Clip" : "Clips"}){m.url ? "" : " – kein Download-Link gemerkt, unter Setup → Modelle laden"}
                  </span>
                ))}
                {missing.some((m) => m.url) && (
                  <button type="button" className="mt-1 block underline" onClick={loadMissing} disabled={modelMsg === "Wird geladen …"}>
                    Auf diesen Pod laden
                  </button>
                )}
                {modelMsg && <span className="block pt-1">{modelMsg}</span>}
              </WarnBox>
            )}
            {silent && (
              <WarnBox>
                {target ? `${podName(target)} antwortet` : "ComfyUI antwortet"} gerade nicht – läuft dort das Setup noch, startet ComfyUI erst oder ist der Tunnel weg? Gleich noch einmal versuchen
                {plan.pods.length > 1 ? " oder einen anderen Pod wählen" : ""}.{" "}
                <button type="button" className="underline" onClick={() => load()}>
                  Erneut prüfen
                </button>
              </WarnBox>
            )}

            {method === "upscale" && upscale === null && (
              <WarnBox>Auf diesem Pod fehlt die Hochskalier-Node (ComfyUI-DaSiWa-Nodes zu alt). Dort das Setup noch einmal laufen lassen – oder „Neu in voller Auflösung“ wählen.</WarnBox>
            )}
            {method === "upscale" && upscale && upscale.pick === "interpolation" && (
              <WarnBox>
                Auf diesem Pod liegt kein gelernter Upscaler – hochskaliert wird dann einfach interpoliert (weicher, kann Doppelkonturen geben).{" "}
                <button type="button" className="underline" onClick={loadUpscaler} disabled={!!loadMsg && /wird geladen/.test(loadMsg)}>
                  Upscaler laden ({Math.round(plan.upscaler.sizeBytes / 1e6)} MB)
                </button>
                {loadMsg && <span className="block pt-1">{loadMsg}</span>}
              </WarnBox>
            )}
            {method === "upscale" && upscale && upscale.pick !== "interpolation" && <p className="text-xs text-muted">Upscaler: {upscale.pick}</p>}
          </>
        )}
        {error && <ErrorBox>{error}</ErrorBox>}
        <div className="flex gap-2 pt-1">
          <button type="button" className="btn btn-ghost flex-1" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
          <button type="button" className="btn btn-primary flex-[2]" onClick={start} disabled={busy || !plan || !todo.length || noPod || blocked}>
            {busy ? "Wird eingereiht …" : todo.length ? `${todo.length} ${todo.length === 1 ? "Clip" : "Clips"} in HD erstellen` : "Nichts zu tun"}
          </button>
        </div>
      </div>
    </div>
  );
}
