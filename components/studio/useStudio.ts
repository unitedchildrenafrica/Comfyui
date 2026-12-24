"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import type { Post } from "@/lib/studioPosts";
import type { StatRow } from "@/lib/studioStats";
import type { Figure, Reel, StudioFile, Verdict } from "@/lib/studio";

export interface StudioData {
  figures: Figure[];
  reels: Reel[];
  verdicts: Record<string, Verdict>;
  settings: { cameraVideo: string };
  posts: Post[];
  stats: StatRow[];
}

export interface StudioMedia extends StudioFile {
  type: string;
  kind: "image" | "video";
  promptId: string;
  timestamp: number;
  seed: number | null;
}

export const studioPost = <T,>(json: Record<string, unknown>) => api<T>("/api/studio", { method: "POST", json });

/** Alle Dateien eines Studio-Ordners, neueste zuerst */
export async function studioMedia(folder: string, kind: "image" | "video"): Promise<StudioMedia[]> {
  const r = await api<{ items: StudioMedia[] }>(`/api/history?${new URLSearchParams({ studio: "1", folder, kind, limit: "1000" })}`);
  return r.items;
}

export function useStudio() {
  const [data, setData] = useState<StudioData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const d = await api<StudioData>("/api/studio");
      setData(d);
      setError(null);
      return d;
    } catch (err) {
      setError((err as Error).message);
      return null;
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  return { data, setData, error, load };
}
