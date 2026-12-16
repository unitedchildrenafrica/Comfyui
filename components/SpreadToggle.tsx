"use client";

import { useCallback, useEffect, useState } from "react";
import { Toggle, WarnBox } from "@/components/ui";
import { api, loadLocal, saveLocal } from "@/lib/client";

const KEY = "pf.spread";
type Role = "bild" | "video";

export interface SpreadResult {
  pods: { id: string; jobs: number }[];
  skipped: { id: string; reason: string }[];
}

/**
 * „Auf beide Pods verteilen“: Sind im Server-Modus zwei (oder mehr) passende Pods verbunden, kann ein
 * Batch auf alle verteilt werden statt nur auf den Bild- bzw. Video-Pod. Die Wahl wird je Rolle gemerkt.
 */
export function useSpread(role: Role) {
  const [pods, setPods] = useState<string[]>([]);
  const [on, setOn] = useState(false);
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
  return { pods, available, on, set, active: available && on };
}

export function SpreadToggle({ spread, jobs, what }: { spread: ReturnType<typeof useSpread>; jobs: number; what: string }) {
  if (!spread.available) return null;
  const n = spread.pods.length;
  return (
    <Toggle
      checked={spread.on}
      onChange={spread.set}
      label={n === 2 ? "Auf beide Pods verteilen" : `Auf alle ${n} Pods verteilen`}
      hint={
        spread.on
          ? jobs > 1
            ? `Die ${jobs} ${what} gehen abwechselnd an ${spread.pods.join(" und ")} – immer an den Pod mit der kürzeren Schlange. Fehlt einem Pod ein Modell, übernimmt der andere alles.`
            : `Gilt ab zwei ${what} – ein einzelner Job geht an den üblichen Pod.`
          : `Aus: alles läuft auf ${spread.pods[0]}.`
      }
    />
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
