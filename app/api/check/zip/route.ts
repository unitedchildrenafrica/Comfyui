import type { NextRequest } from "next/server";
import { CheckError, setFiles } from "@/lib/server/check";
import { badRequest } from "@/lib/server/http";
import { watermarkReady } from "@/lib/server/watermark";
import { zipResponse } from "@/lib/server/zipResponse";

export const dynamic = "force-dynamic";
export const maxDuration = 3600;

/** GET /api/check/zip?set=…[&wm=1] – alle Dateien, die noch im Set liegen (Aussortiertes ist nicht dabei) */
export async function GET(req: NextRequest) {
  const set = req.nextUrl.searchParams.get("set") ?? "";
  let files;
  try {
    files = await setFiles(set);
  } catch (err) {
    return badRequest(err instanceof CheckError ? err.message : "Set nicht lesbar");
  }
  if (!files.length) return badRequest("Set ist leer");
  const wm = req.nextUrl.searchParams.get("wm") === "1";
  if (wm && !(await watermarkReady())) return badRequest("Kein Wasserzeichen eingerichtet (Einstellungen → Wasserzeichen)");
  return zipResponse(req, files, `${set}${wm ? "_wz" : ""}.zip`, wm);
}
