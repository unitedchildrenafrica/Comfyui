"use client";

import { useCallback, useEffect, useState } from "react";
import { Toggle, WarnBox } from "@/components/ui";
import { api, loadLocal, saveLocal } from "@/lib/client";

const KEY = "pf.spread";
const LOADING = "Wird geladen …";
type Role = "bild" | "video";

interface PodCheck {
  id: string;
  ok: boolean;
  reason?: string;
  waiting: number;
  missing?: { name: string; type: string; filename: string; url?: string; title?: string }[];
}

export interface SpreadResult {
  pods: { id: string; jobs: number }[];
  skipped: { id: string; reason: string }[];
}

/**
 * „Auf beide Pods verteilen“: Sind im Server-Modus zwei (oder mehr) passende Pods verbunden, kann ein
 * Batch auf alle verteilt werden statt nur auf den Bild- bzw. Video-Pod. Die Wahl wird je Rolle gemerkt.
 */
export function useSpread(role: Role, models?: unknown) {
  const [pods, setPods] = useState<string[]>([]);
  const [on, setOn] = useState(false);
  const [check, setCheck] = useState<PodCheck[] | null>(null);
  // Nachladen fehlender Dateien: Meldung je Pod, und so lange nachsehen, bis sie da sind
  const [loading, setLoading] = useState<Record<string, string>>({});
  const [tick, setTick] = useState(0);
  const load = useCallback(() => {
    api<{ spread?: Record<Role, string[]> }>("/api/pod")
      .then((r) => setPods(r.spread?.[role] ?? []))
      .catch(() => {});
  }, [role]);
  useEffect(() => {
    setOn(!!loadLocal<Partial<Record<Role, boolean>>>(KEY, {})[role]);
    load();
    // Pod dazugekommen oder gestoppt, während die Seite offen war
    const refresh = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", refresh);
    const t = setInterval(refresh, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      clearInterval(t);
    };
  }, [role, load]);
  const set = (v: boolean) => {
    setOn(v);
    saveLocal(KEY, { ...loadLocal<Partial<Record<Role, boolean>>>(KEY, {}), [role]: v });
  };
  const available = pods.length > 1;
  // Vorab prüfen, ob jeder Pod die gewählten Modelle hat – sonst bekäme er beim Start nichts
  const wanted = models === undefined ? "" : JSON.stringify(models);
  useEffect(() => {
    if (!available || !on || !wanted) return setCheck(null);
    let stale = false;
    const t = setTimeout(() => {
      api<{ pods: PodCheck[] }>("/api/generate/check", { method: "POST", json: { kind: role === "video" ? "video" : "image", settings: JSON.parse(wanted) } })
        .then((r) => !stale && setCheck(r.pods))
        .catch(() => !stale && setCheck(null));
    }, tick ? 0 : 500);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [available, on, wanted, role, pods.length, tick]);

  // Solange ein Pod nachlädt, alle 6 s neu prüfen; ist er bereit, die Meldung wegnehmen
  const waitingFor = Object.keys(loading).filter((id) => loading[id] === LOADING);
  const busy = waitingFor.length > 0;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setTick((n) => n + 1), 6000);
    return () => clearInterval(t);
  }, [busy]);
  useEffect(() => {
    if (!check) return;
    const done = waitingFor.filter((id) => check.find((p) => p.id === id)?.ok !== false);
    if (done.length) setLoading((l) => Object.fromEntries(Object.entries(l).filter(([id]) => !done.includes(id))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [check]);

  /** Was dem Pod fehlt und einen gemerkten Link hat, dort herunterladen */
  const loadMissing = async (id: string) => {
    const files = check?.find((p) => p.id === id)?.missing?.filter((m) => m.url) ?? [];
    if (!files.length) return;
    setLoading((l) => ({ ...l, [id]: LOADING }));
    try {
      const r = await api<{ errors?: string[] }>(`/api/models/downloads?pod=${encodeURIComponent(id)}`, {
        method: "POST",
        json: { items: files.map((m) => ({ url: m.url, type: m.type, filename: m.filename, title: m.title ?? m.name })) },
      });
      // „Läuft schon“ heißt: der Download ist unterwegs – weiter warten
      const errors = (r.errors ?? []).filter((e) => !/Läuft schon/.test(e));
      if (errors.length) setLoading((l) => ({ ...l, [id]: `Laden fehlgeschlagen: ${errors.join(" · ")}` }));
      else setTick((n) => n + 1);
    } catch (err) {
      setLoading((l) => ({ ...l, [id]: `Laden fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}` }));
    }
  };
  return { pods, available, on, set, active: available && on, check, loading, loadMissing };
}

export function SpreadToggle({ spread, jobs, what }: { spread: ReturnType<typeof useSpread>; jobs: number; what: string }) {
  if (!spread.available) return null;
  const n = spread.pods.length;
  const ready = spread.check?.filter((p) => p.ok).length ?? 0;
  return (
    <div className="space-y-1.5">
      <Toggle
        checked={spread.on}
        onChange={spread.set}
        label={n === 2 ? "Auf beide Pods verteilen" : `Auf alle ${n} Pods verteilen`}
        hint={
          spread.on
            ? jobs > 1
              ? `Die ${jobs} ${what} gehen abwechselnd an die Pods – immer an den mit der kürzeren Schlange.`
              : `Gilt ab zwei ${what} – ein einzelner Job geht an den üblichen Pod.`
            : `Aus: alles läuft auf ${spread.pods[0]}.`
        }
      />
      {spread.on && spread.check && (
        <div className="space-y-1.5 rounded-xl border border-line bg-bg px-3 py-2 text-xs" data-testid="spread-check">
          {spread.check.map((p) => {
            const files = p.missing ?? [];
            const loadable = files.filter((m) => m.url);
            const noLink = files.filter((m) => !m.url);
            const msg = spread.loading[p.id];
            return (
              <div key={p.id} className={p.ok ? "text-soft" : "text-amber-300"}>
                <p>
                  {p.ok ? "✓" : "✗"} <span className="font-medium">{p.id}</span>: {p.ok ? "bereit" : files.length ? `bekommt nichts – hier ${files.length === 1 ? "fehlt" : "fehlen"}: ${files.map((m) => m.name).join(", ")}` : `bekommt nichts – ${p.reason}`}
                  {p.ok && p.waiting > 0 ? ` · ${p.waiting} ${p.waiting === 1 ? "Job wartet" : "Jobs warten"} schon dort` : ""}
                </p>
                {!p.ok && loadable.length > 0 && msg !== LOADING && (
                  <button type="button" className="btn btn-ghost mt-1 w-full text-sm" onClick={() => spread.loadMissing(p.id)}>
                    {loadable.length === files.length ? (files.length === 1 ? "Fehlende Datei" : `${files.length} fehlende Dateien`) : `${loadable.length} von ${files.length} Dateien`} auf {p.id} laden
                  </button>
                )}
                {msg && <p className="pt-1">{msg === LOADING ? `Wird auf ${p.id} geladen … – der Pod wird hier „bereit“, sobald die Datei da ist. Fortschritt unter Setup → Modelle laden.` : msg}</p>}
                {!p.ok && noLink.length > 0 && (
                  <p className="pt-1">
                    Kein Download-Link gemerkt für {noLink.map((m) => m.name).join(", ")} – unter{" "}
                    <a href="/modelle" className="underline">
                      Modelle laden
                    </a>{" "}
                    den Link einfügen und bei „Laden auf“ diesen Pod oder „Auf beide Pods“ wählen.
                  </p>
                )}
              </div>
            );
          })}
          {ready < 2 && <p className="text-amber-300">{ready === 1 ? "Solange das so ist, läuft der ganze Batch auf einem Pod." : "Kein Pod kann diesen Batch gerade annehmen."}</p>}
        </div>
      )}
    </div>
  );
}

/** Nach dem Abschicken: wer hat wie viel bekommen, wer fiel warum aus */
export function SpreadInfo({ result }: { result: SpreadResult | null }) {
  if (!result) return null;
  return (
    <>
      {result.pods.length > 0 && (
        <p className="px-1 text-sm text-soft" data-testid="spread-info">
          Verteilt: {result.pods.map((p) => `${p.jobs} auf ${p.id}`).join(" · ")}
        </p>
      )}
      {result.skipped.length > 0 && (
        <WarnBox>
          {result.skipped.map((s) => (
            <p key={s.id}>
              {s.id} hat nichts bekommen: {s.reason}
            </p>
          ))}
        </WarnBox>
      )}
    </>
  );
}
