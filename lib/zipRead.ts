// ZIP im Browser lesen (für den Ordner-Upload in die Ref-Bibliothek, wo der Ordner-Picker fehlt):
// nur das Inhaltsverzeichnis am Dateiende wird geladen, jede Datei erst beim Hochladen entpackt.
// Unterstützt „gespeichert“ und „deflate“ – das, was Finder, Windows und die iOS-Dateien-App erzeugen.

export interface ZipEntry {
  /** Pfad im ZIP mit „/“ („Love Island/Charakter/Elsa/front.png“) */
  path: string;
  size: number;
  read(): Promise<Blob>;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

function decodeName(bytes: Uint8Array, utf8: boolean): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // ohne UTF-8-Kennung und kein gültiges UTF-8: altes Windows-ZIP
    return utf8 ? new TextDecoder("utf-8").decode(bytes) : new TextDecoder("windows-1252").decode(bytes);
  }
}

export async function readZip(file: Blob): Promise<ZipEntry[]> {
  const tailSize = Math.min(file.size, 65_557);
  const tail = new DataView(await file.slice(file.size - tailSize).arrayBuffer());
  let at = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === EOCD) {
      at = i;
      break;
    }
  }
  if (at < 0) throw new Error("Das ist keine ZIP-Datei");
  const count = tail.getUint16(at + 10, true);
  const dirSize = tail.getUint32(at + 12, true);
  const dirOffset = tail.getUint32(at + 16, true);
  if (count === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) throw new Error("ZIP ist zu groß (über 4 GB oder 65 000 Dateien) – bitte in kleinere ZIPs aufteilen");

  const dir = new DataView(await file.slice(dirOffset, dirOffset + dirSize).arrayBuffer());
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= dir.byteLength; n++) {
    if (dir.getUint32(p, true) !== CENTRAL) throw new Error("ZIP-Datei ist beschädigt");
    const flags = dir.getUint16(p + 8, true);
    const method = dir.getUint16(p + 10, true);
    const packed = dir.getUint32(p + 20, true);
    const size = dir.getUint32(p + 24, true);
    const nameLen = dir.getUint16(p + 28, true);
    const extraLen = dir.getUint16(p + 30, true);
    const commentLen = dir.getUint16(p + 32, true);
    const offset = dir.getUint32(p + 42, true);
    const path = decodeName(new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nameLen), (flags & 0x800) !== 0).replace(/\\/g, "/");
    p += 46 + nameLen + extraLen + commentLen;
    if (path.endsWith("/")) continue;
    entries.push({
      path,
      size,
      read: async () => {
        if (flags & 1) throw new Error("ZIP ist mit Passwort geschützt");
        const head = new DataView(await file.slice(offset, offset + 30).arrayBuffer());
        if (head.byteLength < 30 || head.getUint32(0, true) !== LOCAL) throw new Error("ZIP-Datei ist beschädigt");
        const start = offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        const data = file.slice(start, start + packed);
        if (method === 0) return data;
        if (method !== 8) throw new Error("ZIP-Kompression wird nicht unterstützt");
        if (typeof DecompressionStream === "undefined") throw new Error("Dieser Browser kann ZIPs nicht entpacken");
        return new Response(data.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob();
      },
    });
  }
  return entries;
}
