"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export const isStudioPath = (path: string) => path === "/studio" || path.startsWith("/studio/");

/** Oben rechts auf jeder Seite: hinüber in den getrennten Bereich „KI Influencer“ und zurück ins Portal */
export function StudioSwitch() {
  const path = usePathname();
  if (path.startsWith("/login")) return null;
  const studio = isStudioPath(path);
  return (
    <div className="top-switch flex justify-end px-3">
      <Link
        href={studio ? "/bild" : "/studio"}
        className={`inline-flex min-h-11 items-center rounded-xl border px-4 text-sm font-medium transition active:scale-[0.98] ${studio ? "border-line bg-card text-soft" : "border-accent bg-accent/15 text-text"}`}
      >
        {studio ? "Zurück zum Portal" : "KI Influencer"}
      </Link>
    </div>
  );
}
