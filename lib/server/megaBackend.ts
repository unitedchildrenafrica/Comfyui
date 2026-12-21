import type { MegaFolder } from "../mega";
import type { MegaTarget } from "./megaUploads";

/** Fehler mit einer Meldung für den Nutzer. fatal = Weitermachen bringt nichts (Sitzung weg, Speicher voll). */
export class MegaError extends Error {
  constructor(
    message: string,
    public fatal = false,
  ) {
    super(message);
  }
}

/** Alles, was die App von Mega braucht. `null` als Ordner-ID = oberste Ebene der Cloud. */
export interface MegaBackend {
  status(): Promise<{ connected: boolean; email: string | null }>;
  login(email: string, password: string, code?: string): Promise<void>;
  logout(): Promise<void>;
  /** Unterordner von `id` und der Pfad dorthin (erster Eintrag = Cloud, id ""). fresh = mit Mega abgleichen, falls der Stand nicht ohnehin gerade erst geholt wurde */
  folders(id: string | null, fresh?: boolean): Promise<{ path: MegaFolder[]; folders: MegaFolder[] }>;
  mkdir(parentId: string | null, name: string): Promise<MegaFolder>;
  /** Ordner `name` in `parentId` öffnen bzw. anlegen */
  open(parentId: string | null, name: string): Promise<MegaTarget>;
}

/** Echtes Mega – oder, nur mit MEGA_FAKE_DIR (Tests/Entwicklung), ein Ordner auf der Platte */
export async function megaBackend(): Promise<MegaBackend> {
  if (process.env.MEGA_FAKE_DIR) return (await import("./megaFake")).fakeMega(process.env.MEGA_FAKE_DIR);
  return (await import("./megaJs")).megaJs;
}
