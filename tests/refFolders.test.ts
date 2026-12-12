import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { childFolders, cleanLibFolder, cleanLibrary, folderLabel, inFolder, libraryListText, moveFolder, parentFolder, planFolderUpload, refKindOfFile } from "@/lib/refLibrary";
import { planRefZip } from "@/lib/refZip";
import type { LibRef } from "@/lib/types";
import { readZip } from "@/lib/zipRead";

const ref = (id: string, name: string, folder: string, extra: Partial<LibRef> = {}): LibRef => ({ id, name, folder, kind: "image", filename: `${id}.png`, ...extra });

describe("Ref-Bibliothek: Unterordner", () => {
  it("Ordner-Pfade werden gesäubert", () => {
    expect(cleanLibFolder("Love Island/Charakter/Elsa")).toBe("Love Island/Charakter/Elsa");
    expect(cleanLibFolder(" /Love  Island\\Charakter//../Elsa/ ")).toBe("Love Island/Charakter/Elsa");
    expect(cleanLibFolder("a/b/c/d/e/f/g/h")).toBe("a/b/c/d/e/f");
    expect(cleanLibFolder("<x>/C:")).toBe("x/C");
    expect(cleanLibFolder(7)).toBe("");
    expect(folderLabel("Love Island/Charakter")).toBe("Love Island › Charakter");
    expect(parentFolder("Love Island/Charakter")).toBe("Love Island");
    expect(parentFolder("Love Island")).toBe("");
  });

  it("Unterordner eines Ordners, auch wenn dazwischen keine Dateien liegen", () => {
    const folders = ["Love Island/Settings", "Love Island/Charakter/Elsa", "Love Island/Charakter/Rapunzel", "Stimmen", "Love Island 2/x"];
    expect(childFolders(folders, "")).toEqual(["Love Island", "Love Island 2", "Stimmen"]);
    expect(childFolders(folders, "Love Island")).toEqual(["Love Island/Charakter", "Love Island/Settings"]);
    expect(childFolders(folders, "Love Island/Charakter")).toEqual(["Love Island/Charakter/Elsa", "Love Island/Charakter/Rapunzel"]);
    expect(childFolders(folders, "Stimmen")).toEqual([]);
    expect(inFolder("Love Island 2/x", "Love Island")).toBe(false);
    expect(inFolder("Love Island/Settings", "Love Island")).toBe(true);
    expect(inFolder("egal", "")).toBe(true);
  });

  it("Ordner umbenennen nimmt alles darin mit", () => {
    const items = [ref("a", "A", "Love Island/Charakter/Elsa"), ref("b", "B", "Love Island"), ref("c", "C", "Love Island 2"), ref("d", "D", "")];
    expect(moveFolder(items, "Love Island", "LI Staffel 1").map((i) => i.folder)).toEqual(["LI Staffel 1/Charakter/Elsa", "LI Staffel 1", "Love Island 2", ""]);
    expect(moveFolder(items, "", "x")).toBe(items);
  });

  it("Ordner-Upload: Unterordner werden Ordner, gleiche Dateinamen bekommen den Ordner davor", () => {
    const files = [
      { path: "Love Island/Settings/villa_pool.jpg", type: "image/jpeg" },
      { path: "Love Island/Charakter/Elsa/front.png", type: "image/png" },
      { path: "Love Island/Charakter/Elsa/side.png", type: "image/png" },
      { path: "Love Island/Charakter/Rapunzel/front.png", type: "image/png" },
      { path: "Love Island/Charakter/Rapunzel/stimme.mp3", type: "" },
      { path: "Love Island/Charakter/Rapunzel/walk.MOV", type: "" },
      { path: "Love Island/.DS_Store", type: "" },
      { path: "__MACOSX/Love Island/._front.png", type: "" },
      { path: "Love Island/notizen.txt", type: "text/plain" },
    ];
    const plan = planFolderUpload(files, "", []);
    expect(plan.entries.map((e) => [e.folder, e.name, e.kind])).toEqual([
      ["Love Island/Charakter/Elsa", "Elsa front", "image"],
      ["Love Island/Charakter/Elsa", "side", "image"],
      ["Love Island/Charakter/Rapunzel", "Rapunzel front", "image"],
      ["Love Island/Charakter/Rapunzel", "stimme", "audio"],
      ["Love Island/Charakter/Rapunzel", "walk", "video"],
      ["Love Island/Settings", "villa pool", "image"],
    ]);
    expect(plan.entries[2].index).toBe(3);
    expect(plan.ignored).toEqual(["Love Island/notizen.txt"]);
    expect(plan.folders).toEqual(["Love Island/Charakter/Elsa", "Love Island/Charakter/Rapunzel", "Love Island/Settings"]);
  });

  it("Ordner-Upload: nochmal hochladen holt nur Neues, in einem geöffneten Ordner landet es darunter", () => {
    const files = [{ path: "Elsa/front.png" }, { path: "Elsa/neu.png" }, { path: "lose.png" }];
    const have = [ref("a", "front", "Love Island/Charakter/Elsa", { origin: "Love Island/Charakter/Elsa/front.png" })];
    const plan = planFolderUpload(files, "Love Island/Charakter", have);
    expect(plan.existing).toBe(1);
    expect(plan.entries.map((e) => e.origin)).toEqual(["Love Island/Charakter/Elsa/neu.png", "Love Island/Charakter/lose.png"]);
    // „front“ gibt es schon bei Elsa → die neue heißt nach ihrem Ordner
    expect(planFolderUpload([{ path: "Anna/front.png" }, { path: "Anna/Anna_bikini.png" }], "", have).entries.map((e) => e.name)).toEqual(["Anna bikini", "Anna front"]);
    // ganz oben, ohne Ordner
    expect(planFolderUpload([{ path: "lose.png" }], "", []).entries[0]).toMatchObject({ folder: "", origin: "lose.png", name: "lose" });
  });

  it("Dateiart nach Endung, sonst nach Typ", () => {
    expect(refKindOfFile("a.JPG")).toBe("image");
    expect(refKindOfFile("a.mp4", "audio/mp4")).toBe("video");
    expect(refKindOfFile("a.bin", "image/x-neu")).toBe("image");
    expect(refKindOfFile("a.txt", "text/plain")).toBeNull();
  });

  it("Speichern behält Unterordner und Herkunft, Namensliste und ZIP zeigen den Pfad", () => {
    const lib = cleanLibrary([ref("a", "Elsa front", "Love Island/Charakter/Elsa", { origin: "Love Island/Charakter/Elsa/front.png" }), ref("b", "Villa Pool", "Love Island/Settings")])!;
    expect(lib[0]).toMatchObject({ folder: "Love Island/Charakter/Elsa", origin: "Love Island/Charakter/Elsa/front.png" });
    expect(libraryListText(lib)).toContain("Love Island / Charakter / Elsa:\n- Elsa front");
    const zip = planRefZip({ tabs: [], extra: [], groups: [], allFiles: [], library: lib }, { scope: "library" });
    expect(zip.map((e) => e.zipPath)).toEqual(["Bibliothek/Love Island/Charakter/Elsa/Elsa front.png", "Bibliothek/Love Island/Settings/Villa Pool.png"]);
  });
});

/** Kleines ZIP bauen: `deflate` = komprimiert, sonst nur gespeichert */
function makeZip(files: { path: string; data: string; deflate?: boolean }[]): Blob {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.path, "utf8");
    const raw = Buffer.from(f.data, "utf8");
    const body = f.deflate ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(f.deflate ? 8 : 0, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(0x800, 8);
    head.writeUInt16LE(f.deflate ? 8 : 0, 10);
    head.writeUInt32LE(body.length, 20);
    head.writeUInt32LE(raw.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(offset, 42);
    chunks.push(local, name, body);
    central.push(head, name);
    offset += 30 + name.length + body.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Blob([new Uint8Array(Buffer.concat([...chunks, dir, end]))]);
}

describe("ZIP lesen", () => {
  it("liest Pfade mit Unterordnern und Umlauten, gespeichert und komprimiert", async () => {
    const zip = makeZip([
      { path: "Love Island/", data: "" },
      { path: "Love Island/Charakter/Elsa/front.png", data: "bild-eins ".repeat(200), deflate: true },
      { path: "Love Island/Settings/Küche.png", data: "kurz" },
    ]);
    const entries = await readZip(zip);
    expect(entries.map((e) => [e.path, e.size])).toEqual([
      ["Love Island/Charakter/Elsa/front.png", 2000],
      ["Love Island/Settings/Küche.png", 4],
    ]);
    expect(await (await entries[0].read()).text()).toBe("bild-eins ".repeat(200));
    expect(await (await entries[1].read()).text()).toBe("kurz");
  });

  it("meldet, wenn es kein ZIP ist", async () => {
    await expect(readZip(new Blob(["das ist nur Text, aber lang genug für die Prüfung"]))).rejects.toThrow("keine ZIP-Datei");
  });
});
