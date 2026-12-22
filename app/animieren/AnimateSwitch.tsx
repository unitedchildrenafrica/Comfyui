"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Segmented } from "@/components/ui";
import { type AnimateEngine, ENGINE_KEY } from "@/lib/animateH3";
import { api } from "@/lib/client";
import type { AnimateStatus } from "@/lib/server/animate";
import type { AnimateH3Status } from "@/lib/server/animateH3";
import { AnimateForm } from "./AnimateForm";
import { H3AnimateForm } from "./H3AnimateForm";

const ENGINES: { value: AnimateEngine; label: string }[] = [
  { value: "wan", label: "WAN 2.2" },
  { value: "h3", label: "MiniMax H3" },
];

/** „bereit“ oder „fehlt: <Dateien>“ je Engine */
const wanText = (s: AnimateStatus) => (s.missingNodes.length ? `Nodes fehlen: ${s.missingNodes.join(", ")}` : s.missingFiles.length ? `fehlt: ${s.missingFiles.join(", ")}` : "bereit");
const h3Text = (s: AnimateH3Status) =>
  s.missingNodes.length ? `Nodes fehlen: ${s.missingNodes.join(", ")}` : s.problems.length ? s.problems[0] : s.missingFiles.some((f) => f.kind !== "extra") ? `fehlt: ${s.missingFiles.filter((f) => f.kind !== "extra").map((f) => f.filename).join(", ")}` : "bereit";

/** Seite „Bild animieren“: Umschalter zwischen Wan 2.2 und MiniMax H3, jede Engine mit eigenem Formular */
export function AnimateSwitch() {
  const params = useSearchParams();
  const [engine, setEngine] = useState<AnimateEngine | null>(null);
  const [status, setStatus] = useState<Partial<Record<AnimateEngine, string>>>({});

  useEffect(() => {
    // Zuletzt gewählte Engine; ein Link aus der Galerie (?engine=h3) geht vor
    let e: AnimateEngine = "wan";
    try {
      if (window.localStorage.getItem(ENGINE_KEY) === "h3") e = "h3";
    } catch {}
    const q = params.get("engine");
    if (q === "h3" || q === "wan") e = q;
    setEngine(e);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const choose = (e: AnimateEngine) => {
    setEngine(e);
    try {
      window.localStorage.setItem(ENGINE_KEY, e);
    } catch {}
  };

  const loadStatus = useCallback(() => {
    api<AnimateStatus>("/api/animate")
      .then((s) => setStatus((x) => ({ ...x, wan: wanText(s) })))
      .catch(() => {});
    api<AnimateH3Status>("/api/animate/h3")
      .then((s) => setStatus((x) => ({ ...x, h3: h3Text(s) })))
      .catch(() => {});
  }, []);
  useEffect(() => loadStatus(), [loadStatus]);

  if (!engine) return null;
  const top = (
    <div className="space-y-2">
      <Segmented value={engine} options={ENGINES} onChange={choose} />
      <div className="space-y-0.5 text-xs" data-testid="engine-status">
        {ENGINES.map((e) => {
          const text = status[e.value];
          return (
            <p key={e.value} className={`break-words ${!text ? "text-muted" : text === "bereit" ? "text-emerald-300" : "text-amber-200"}`}>
              {e.label}: {text ?? "…"}
            </p>
          );
        })}
      </div>
    </div>
  );
  return engine === "h3" ? <H3AnimateForm top={top} onModelsChanged={loadStatus} /> : <AnimateForm top={top} onModelsChanged={loadStatus} />;
}
