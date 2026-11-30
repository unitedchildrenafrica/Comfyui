# Wasserzeichen beim Herunterladen

Stand: 30.11.2026 · vom Nutzer freigegeben („A“, „yess“)

## Warum
Nach dem Generieren legt der Nutzer heute über eine Stunde lang per Desktop-Programm (XnConvert-artig)
ein Wasserzeichen auf seine Bilder. Das soll die App beim Herunterladen erledigen – ohne Qualitätsverlust.

## Ansatz (gewählt: A)
Server legt das Wasserzeichen mit `sharp` beim Download auf (ZIP und Einzelbild). Originale bleiben sauber,
geänderte Einstellungen gelten sofort, kein zusätzlicher Speicher.
Verworfen: B – Kopien beim Generieren (doppelter Platz, Logo-Änderung wirkt nur auf Neues);
Rechnen im Browser (Handy: Speicher/Zeit bei hunderten Vollbildern).

## Einstellungen (wie im Programm des Nutzers)
- Bilddatei (PNG mit Transparenz, JPG, WebP), gespeichert in `DATA_DIR/watermark/`
- Größe: **Proportional** x % relativ zu *Längste Seite / Kürzeste Seite / Breite / Höhe* (die längste Seite
  des Wasserzeichens = x % der gewählten Seite des Bildes) · **Anpassen** (so groß wie möglich, unverzerrt) ·
  **Strecken** (aufs ganze Bild) · **Gekachelt** (in Proportional-Größe über das ganze Bild wiederholt)
- Ankerpunkt: 9 Positionen; **Versatz X/Y** in Pixeln vom Ankerpunkt nach innen
- **Deckkraft** 0–100 · **Alphakanal nicht benutzen** (Wasserzeichen deckend, nur Deckkraft gilt)
- **Vorschau** mit dem neuesten Bild der Galerie
- Standard wie im Screenshot: Proportional 13 %, Längste Seite, Oben-Links, Versatz 5/5, Deckkraft 75

## Herunterladen
Galerie-Schalter **„💧 mit Wasserzeichen“** (nur sichtbar, wenn ein Wasserzeichen eingerichtet ist, im Browser
gemerkt) wirkt auf Ordner-ZIP, Auswahl-ZIP, Einzel-Download und Download im Vollbild.

## Qualität
Volle Auflösung. PNG → PNG (verlustfrei), WebP → WebP lossless, JPG → JPG Qualität 100 / 4:4:4.
Videos und Audio unverändert. Die eingebetteten ComfyUI-Infos (Prompt/Workflow) fehlen in den
Wasserzeichen-Dateien – gewollt für Dateien zum Veröffentlichen.

## Nicht-Ziele
Mehrere Wasserzeichen, Text-Wasserzeichen, Wasserzeichen auf Videos, automatisch beim Generieren.

## Technik
- `lib/watermark.ts`: Einstellungen-Typ, Standardwerte, `placeWatermark()` (reine Geometrie)
- `lib/server/watermark.ts`: Einstellungen/Datei speichern, `applyWatermark(abs)` → Buffer
- ZIP mit Wasserzeichen: Bild für Bild rechnen und erst nach dem Einpacken das nächste (Speicher bleibt klein)
- API: `/api/watermark` (GET/PUT Einstellungen, POST Datei), `/api/watermark/preview`;
  `wm=1` an `/api/view?download=1` und `/api/zip` (GET und POST)
