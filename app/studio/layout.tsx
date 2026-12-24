import type { Metadata } from "next";
import { StudioNav } from "@/components/studio/StudioNav";

export const metadata: Metadata = { title: "KI Influencer" };

/** Getrennter Bereich: eigene Leiste, eigene Dateien, nichts davon erscheint im übrigen Portal */
export default function StudioLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <StudioNav />
    </>
  );
}
