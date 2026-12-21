import { promises as fs } from "node:fs";
import type { NextRequest } from "next/server";
import { config } from "@/lib/server/config";
import { forwardToPodApp } from "@/lib/server/podForward";
import { podFor, serverMode } from "@/lib/server/podLink";

export const dynamic = "force-dynamic";

/**
 * Freier Speicher im Modellordner des Pods ({ freeBytes, totalBytes }). Im Server-Modus antwortet die
 * App auf dem Pod – ?pod=… wählt ihn, sonst der Video-Pod (?role=bild für den Bild-Pod).
 */
export async function GET(req: NextRequest) {
  if (serverMode()) {
    const role = req.nextUrl.searchParams.get("role") === "bild" ? "bild" : "video";
    return forwardToPodApp(req, "/api/models/disk", undefined, req.nextUrl.searchParams.get("pod") ?? podFor(role)?.id);
  }
  try {
    const st = await fs.statfs(config.modelsDir);
    return Response.json({ freeBytes: st.bavail * st.bsize, totalBytes: st.blocks * st.bsize });
  } catch {
    return Response.json({ error: "Modellordner nicht lesbar" }, { status: 500 });
  }
}
