# Wasserzeichen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wasserzeichen nach Nutzer-Einstellungen beim Herunterladen (ZIP/Einzelbild) verlustfrei auf Bilder legen.

**Architecture:** Reine Geometrie in `lib/watermark.ts`, Speicher + `sharp`-Verarbeitung in `lib/server/watermark.ts`, Einklinken in `/api/view` und `/api/zip`, Einstellungen-Bereich auf `/einstellungen`, Schalter in der Galerie.

**Tech Stack:** Next.js, TypeScript, sharp, archiver, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-wasserzeichen-design.md`

## Global Constraints
- Ausgabe: PNG→PNG (lossless), WebP→WebP lossless, JPG→JPG q100 4:4:4; volle Auflösung; Videos/Audio unverändert.
- Standard: proportional 13 %, relativTo „longest“, anchor „top-left“, offset 5/5, opacity 75, ignoreAlpha false, enabled true sobald Datei da.
- Speicher: `DATA_DIR/watermark.json`, Datei `DATA_DIR/watermark/<name>`; Upload max. 20 MB, nur PNG/JPG/WebP.
- ZIP mit Wasserzeichen: höchstens ein fertiges Bild gleichzeitig im Speicher.

## Review Focus
- Riesiges Ausgangsbild (z. B. 8000×8000) oder Wasserzeichen größer als Bild → kein Absturz, Wasserzeichen wird ins Bild geklemmt.
- Wasserzeichen-Datei gelöscht/kaputt → Download ohne Wasserzeichen mit klarer Meldung statt 500 (Einzelbild) bzw. FEHLER-Datei im ZIP.
- Pixel außerhalb des Wasserzeichens bleiben exakt gleich (verlustfrei). Test in Task 2.
- 500-Bilder-ZIP mit Wasserzeichen → Speicher bleibt klein (sequentiell). Test in Task 3 (Reihenfolge/entry-Warten) bzw. Prüfung im Browser-Ablauf.
- Pfad-Tricks bei Dateinamen (Upload, Vorschau) → abgelehnt.

---

### Task 1: Geometrie `lib/watermark.ts`
**Files:** Create `lib/watermark.ts`, Test `tests/watermark.test.ts`
**Produces:**
- `type WmAnchor = "top-left"|"top"|"top-right"|"left"|"center"|"right"|"bottom-left"|"bottom"|"bottom-right"`
- `interface WatermarkSettings { enabled: boolean; file: string | null; size: "proportional"|"fit"|"stretch"|"tile"; percent: number; relativeTo: "longest"|"shortest"|"width"|"height"; anchor: WmAnchor; offsetX: number; offsetY: number; opacity: number; ignoreAlpha: boolean }`
- `DEFAULT_WATERMARK: WatermarkSettings`, `cleanWatermarkSettings(raw: unknown): WatermarkSettings`
- `placeWatermark(img: {w,h}, wm: {w,h}, s): { width: number; height: number; left: number; top: number; tile: boolean }` (ganzzahlig, mindestens 1 px, ins Bild geklemmt)
- [ ] Tests: proportional 13 % longest bei 1000×1500 und Logo 400×200 → 195×98 (längste Logo-Seite = 195); Anker bottom-right Versatz 5/5 → left = 1000-5-195, top = 1500-5-98; center → mittig; fit → so groß wie möglich (Logo 400×200 in 1000×1500 → 1000×500); stretch → 1000×1500 at 0/0; tile → tile true, Größe wie proportional; Logo größer als Bild bei 200 % → geklemmt (≤ Bildgröße); clean: Unsinn → Standardwerte, percent 1–100, opacity 0–100.
- [ ] RED, Implement, GREEN, Commit.

### Task 2: Speicher und `applyWatermark`
**Files:** Create `lib/server/watermark.ts`, Test `tests/watermarkServer.test.ts`
**Produces:** `getWatermark(): Promise<WatermarkSettings>`, `saveWatermark(s: unknown)`, `saveWatermarkFile(name: string, data: Buffer): Promise<string>`, `watermarkReady(): Promise<boolean>`, `applyWatermark(abs: string): Promise<{ data: Buffer; ext: string }>`, `class WatermarkError`
- [ ] Tests (sharp): Bild 400×300 rot PNG, Logo 40×20 weiß PNG, proportional 10 % longest, Anker bottom-right, Versatz 5/5, opacity 100 → Ergebnis PNG 400×300, Pixel im Logo weiß, Pixel (10,10) exakt rot (Original); opacity 50 → Logo-Pixel Mischfarbe; ignoreAlpha mit halbtransparentem Logo → deckend; JPG-Eingang → JPG-Ausgang; fehlende Datei → WatermarkError; Upload „../x.png“/„x.exe“ → WatermarkError.
- [ ] RED, Implement, GREEN, Commit.

### Task 3: API und Downloads
**Files:** Create `app/api/watermark/route.ts`, `app/api/watermark/preview/route.ts`; Modify `app/api/view/route.ts`, `app/api/zip/route.ts`
- `GET /api/watermark` → `{ settings, ready, fileUrl }`; `PUT` Einstellungen; `POST` (roh, `?name=`) Datei; `GET /api/watermark/file` liefert das Logo.
- `GET /api/watermark/preview?subfolder&filename` → verkleinerte WebP-Vorschau (max. 900 px) mit Wasserzeichen.
- `/api/view?...&download=1&wm=1` (Ausgabe-Bild): mit Wasserzeichen; nicht eingerichtet → Original + Header `x-watermark: none`.
- `/api/zip` GET `wm=1`, POST Feld `wm=1`: Bilder sequentiell mit Wasserzeichen (auf `entry` warten), Videos/Audio unverändert, Fehler pro Datei → `WASSERZEICHEN-FEHLER.txt`.
- [ ] Prüfung per Request: ZIP mit wm enthält PNG gleicher Größe, Logo-Pixel gesetzt; ohne wm unverändert. Commit.

### Task 4: Oberfläche
**Files:** Create `app/einstellungen/Watermark.tsx`; Modify `app/einstellungen/page.tsx`, `app/galerie/page.tsx`, `README.md`
- Einstellungen: Abschnitt wie im Screenshot (Datei, Größe-Optionen, Relativ zu, Ankerpunkt, Versatz, Deckkraft, Alphakanal), Speichern bei Änderung, Vorschau mit neuestem Galerie-Bild.
- Galerie: Schalter „💧 mit Wasserzeichen“ (nur wenn `ready`, gemerkt in localStorage) → `&wm=1` an Ordner-ZIP-Link, Einzel-/Vollbild-Download, Formularfeld beim Auswahl-ZIP.
- [ ] Playwright: Logo hochladen, Einstellungen ändern, Vorschau sichtbar, Ordner-ZIP mit Schalter enthält Wasserzeichen; keine pageerror. Volle Prüfung, Commit, Push auf main.
