import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "./config";

// ComfyUI schickt Fortschritt, Vorschau und „fertig“ eines Jobs nur an die clientId, die ihn
// abgeschickt hat. Eine zufällige Kennung pro App-Start hieße: nach jedem Update/Neustart sieht
// die App bei allen schon wartenden Jobs keinen Fortschritt mehr. Deshalb fest in DATA_DIR.

const VALID = /^[0-9a-f-]{32,36}$/;

export function persistentClientId(): string {
  const file = config.dataPath("comfy-client-id");
  try {
    const id = readFileSync(file, "utf8").trim();
    if (VALID.test(id)) return id;
  } catch {}
  const id = randomUUID();
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, id);
    renameSync(tmp, file);
  } catch {}
  return id;
}
