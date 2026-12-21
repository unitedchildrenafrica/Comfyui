# Check: Kopieren statt Verschieben + Mega-Upload – Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sets bleiben beim Schicken nach Check in der Galerie; im Check-Tab lädt ein Knopf ein Set als Ordner aufs eigene Mega-Konto und liefert einen Freigabe-Link.

**Architecture:** `copyToCheck` ersetzt `moveToCheck` (reines Kopieren, keine Galerie-Buchführung). Mega steckt hinter der Schnittstelle `MegaBackend` (`megajs`-Adapter, dazu ein Datei-Fake für Tests/Entwicklung). Ein Hintergrund-Läufer im Server-Prozess arbeitet Uploads nacheinander ab und führt den Verlauf in `DATA_DIR/mega-uploads.json`.

**Tech Stack:** Next.js Route Handler, `megajs` ^1.3, vitest.

**Spec:** `docs/superpowers/specs/2026-12-21-check-mega-design.md`

## Global Constraints
- Passwort nie speichern; Sitzung in `DATA_DIR/mega-session.json` mit Modus 600.
- Dateien, deren Name im Mega-Zielordner schon existiert, überspringen. Link erst nach der letzten Datei.
- Ein Upload zur Zeit. Verlauf: die letzten 50.
- Oberfläche auf Deutsch, Touch-Ziele ≥ 44 px, wie der Rest der App.

## Review Focus
- Set zweimal nach Check schicken → nichts doppelt, Aussortiertes (Papierkorb) kommt nicht zurück. (Task 1)
- Datei verschwindet zwischen Start und Upload (aussortiert) → Upload läuft weiter, Datei steht unter „fehlgeschlagen“. (Task 2)
- Nicht bei Mega angemeldet / Sitzung abgelaufen → klare Meldung, Upload endet mit Fehler statt zu hängen. (Task 2, 4)
- Server-Neustart mitten im Upload → Eintrag steht danach auf „abgebrochen“, nicht ewig auf „läuft“. (Task 2)
- Ordnername mit `/` oder leer → abgelehnt bzw. bereinigt. (Task 2)

---

### Task 1: Galerie → Check kopiert

**Files:** Modify `lib/server/check.ts`, `app/api/check/route.ts`, `app/galerie/page.tsx`, `app/check/page.tsx` (Hinweistext), `README.md`; Test `tests/check.test.ts`

**Interfaces:**
- Produces: `copyToCheck(input: { folders?: string[]; files?: FileRef[]; name?: string }): Promise<{ sets: string[]; copied: number; skipped: number; failed: string[] }>`; API-Aktion `"copy"` (`"move"` bleibt als Alias für offene alte Tabs).

- [ ] Tests umstellen: nach `copyToCheck({ folders: ["anna"] })` liegen die Dateien im Set **und** weiter in `output/anna`; zweiter Aufruf → `copied: 0, skipped: 3`; nach `dropItem` + erneutem Aufruf bleibt die Datei im Papierkorb und kommt nicht zurück; gleicher Name mit anderer Größe → `_2`.
- [ ] `copyToCheck` umsetzen: `fs.copyFile(src, dest, COPYFILE_FICLONE)`, kein `deleteFiles`/`pruneEmpty`/Favoriten-Sonderfall. Überspringen bei gleichem Namen + gleicher Größe im Set oder in `.trash`.
- [ ] Route + Galerie-Texte („kopieren“, „bleibt in der Galerie“), kein `afterFolderMove`/`forget` mehr. README-Abschnitt anpassen.
- [ ] `npx vitest run tests/check.test.ts` grün, Commit.

### Task 2: Upload-Läufer

**Files:** Create `lib/mega.ts`, `lib/server/megaUploads.ts`; Test `tests/megaUploads.test.ts`

**Interfaces:**
- Produces (`lib/mega.ts`): `MegaFolder { id; name }`, `MegaUploadStatus = "queued" | "running" | "done" | "error" | "cancelled"`, `MegaUpload { id; name; targetId: string | null; targetPath: string; total; done; skipped; bytes; bytesDone; status; error?: string; failed: string[]; link?: string; wm: boolean; createdAt; finishedAt?: number }`, `cleanMegaName(raw): string | null` (trimmt, entfernt `/ \` und Steuerzeichen, max. 120 Zeichen).
- Produces (`megaUploads.ts`): `MegaTarget { has(name): boolean; put(name: string, data: Buffer | { path: string; size: number }, onBytes?: (n: number) => void): Promise<void>; link(): Promise<string> }`, `UploadFile { abs; name; size }`, `startUpload(input: { name; targetId; targetPath; files: UploadFile[]; wm: boolean }, deps: { open: (parentId: string | null, name: string) => Promise<MegaTarget>; apply?: (abs: string) => Promise<{ data: Buffer }> }): Promise<MegaUpload>`, `listUploads()`, `cancelUpload(id)`, `forgetUpload(id)`, `idle(): Promise<void>` (für Tests).

- [ ] Tests mit Fake-`MegaTarget`: lädt alle Dateien und setzt `link`; überspringt vorhandene Namen (`skipped`); fehlende Datei → `failed`, Rest läuft, Status `done`; `open` wirft → Status `error` mit Meldung; `cancelUpload` vor dem Start → `cancelled`, nichts hochgeladen; zwei Uploads laufen nacheinander; `wm: true` schickt den Puffer aus `apply` (Bilder) und Videos unverändert; Verlauf aus Datei mit `running` → nach Neuladen `cancelled`; höchstens 50 Einträge.
- [ ] Umsetzen (Zustand in `globalThis`, Speichern gedrosselt wie in `mirror.ts`), Tests grün, Commit.

### Task 3: Mega-Backend

**Files:** Create `lib/server/megaBackend.ts` (Schnittstelle + Auswahl), `lib/server/megaJs.ts` (megajs), `lib/server/megaFake.ts` (Ordner auf der Platte, nur mit `MEGA_FAKE_DIR`); Modify `package.json`; Test `tests/megaFake.test.ts`

**Interfaces:**
- Produces: `class MegaError extends Error`, `interface MegaBackend { status(): Promise<{ connected: boolean; email: string | null }>; login(email: string, password: string, code?: string): Promise<void>; logout(): Promise<void>; folders(id: string | null, fresh?: boolean): Promise<{ path: MegaFolder[]; folders: MegaFolder[] }>; mkdir(parentId: string | null, name: string): Promise<MegaFolder>; open(parentId: string | null, name: string): Promise<MegaTarget> }`, `megaBackend(): MegaBackend`.
- megajs-Adapter: `keepalive: false`; pro `fresh` eine neue `Storage.fromJSON(...)` + `reload()`; `secondFactorCode` und `password` vor dem Speichern aus `options` entfernen; Fehler `EMFAREQUIRED`/`ESID`/`ENOENT` in deutsche `MegaError` übersetzen (ESID löscht die Sitzung).

- [ ] Fake + Test (Anmelden, Ordner anlegen/auflisten, `open` legt an bzw. benutzt weiter, `put` schreibt Datei, `has`, `link`), megajs-Adapter schreiben, `npm run typecheck`, Commit.

### Task 4: API

**Files:** Create `app/api/mega/route.ts`; Modify `lib/server/check.ts` nicht nötig (`setFiles` reicht)

- `GET /api/mega` → `{ connected, email, uploads }`; `GET /api/mega?folders=1&id=…&fresh=1` → `{ path, folders }`
- `POST { action: "login", email, password, code? } | { action: "logout" } | { action: "mkdir", parentId, name } | { action: "upload", set, targetId, targetPath, name, wm } | { action: "cancel" | "forget", id }`
- `MegaError`/`CheckError` → 400 mit Meldung; `wm` ohne eingerichtetes Wasserzeichen → 400.

- [ ] Route schreiben, Test `tests/megaRoute.test.ts` gegen den Fake (Login → mkdir → upload eines Check-Sets → Dateien liegen im Fake-Ordner, Verlauf hat Link), Commit.

### Task 5: Oberfläche

**Files:** Create `components/MegaDialog.tsx`; Modify `app/check/page.tsx`

- Dialog: nicht verbunden → Anmeldeformular (E-Mail, Passwort, 2FA-Code optional). Verbunden → Name-Feld (Vorgabe = Set-Name), Brotkrumen-Pfad, Ordnerliste, „+ Neuer Ordner“, „Hier hochladen“, „Mega trennen“. Letzter Zielordner in `localStorage` (`pf.mega.target`).
- Check-Seite: Knopf „☁ Mega“ je Set-Karte und im „Fertig geprüft“-Bild; Abschnitt „Mega-Uploads“ mit Fortschritt, Abbrechen, Link, „📋 Link kopieren“, Entfernen; alle 2 s neu laden, solange etwas läuft.

- [ ] Bauen, mit `MEGA_FAKE_DIR` im Browser durchklicken (Playwright, Handy-Breite), Screenshot, Commit.

### Task 6: Abschluss
- [ ] README-Abschnitt „Mega“ (Einrichten, was der Link kann, Grenzen), `npm test`, `npm run typecheck`, `npm run build`, Push, Entwurfs-PR.
