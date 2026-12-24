# KI Influencer: Aufbau

Getrennter Bereich des Portals unter `/studio`. Erreichbar über den Knopf „KI Influencer“ oben rechts auf jeder Seite, zurück über „Zurück zum Portal“ an derselben Stelle.

## Bestandsaufnahme des Portals (Stand 24.12.2026, `main` ddd44b5)

- Next.js 16 (App Router), TypeScript, Tailwind 4, Tests mit vitest. Keine Datenbank: alles liegt als JSON in `DATA_DIR`.
- Der Browser spricht nur mit der App. Sie reicht an ComfyUI weiter, im Server-Modus an den Bild- bzw. Video-Pod (`withRole`).
- Workflows entstehen aus Vorlagen in `workflows/` über reine Funktionen in `lib/builders/`.
- Jeder Job speichert seine Einstellungen in `DATA_DIR/jobs/<prompt_id>.json`. Fertige Dateien kopiert der Server nach `OUTPUT_DIR` (`lib/server/mirror.ts`).
- Release: Push auf `main` baut das Paket `latest`, der Server holt es mit `bash /root/setup-server.sh`.

## Teile des Studios

| Datei | Aufgabe |
|---|---|
| `lib/studio.ts` | Figuren, Entwurf, Prompts, Prüfregeln, Einstellungen für Krea 2 und H3 (ohne Server, voll getestet) |
| `lib/studioPosts.ts` | Posts, Kalenderwochen, Ordnernamen für den Export |
| `lib/studioStats.ts` | CSV lesen, Spalten erkennen, Summen |
| `lib/studioIdeas.ts` | 24 fertige Reel-Ideen, je Figur 5 mit Satz und 3 ohne |
| `lib/server/studio.ts` | Speicher, Start der Jobs, Bewertung, Löschen |
| `lib/server/studioPosts.ts` | Posts speichern, ZIP-Export, CSV-Import |
| `app/api/studio/route.ts` | eine Route, Aktionen per `action` |
| `app/api/studio/export/route.ts` | ZIP der Posts |
| `app/studio/` | Seiten Reels, Reel-Maker, Posts, Zahlen, Figuren |
| `components/StudioSwitch.tsx` | Knopf oben rechts |
| `components/studio/` | eigene Tab-Leiste und Datenzugriff |

## Daten

`DATA_DIR/studio/` enthält `figures.json` (nur geänderte und eigene Figuren), `reels.json` (Entwürfe mit ihren Job-IDs), `verdicts.json` (behalten, Favorit, weg), `posts.json`, `stats.json` und `settings.json` (Kamera-Referenz). Bestehende Dateien des Portals bleiben unverändert.

Ausgaben: `ki-influencer/<figur>/startbilder/` und `ki-influencer/<figur>/reels/<datum>/`.

## Weg eines Reels

1. Entwurf ausfüllen oder Idee übernehmen. `reelProblems()` prüft beim Tippen. Fehler sperren den Start, Hinweise nicht.
2. Startbilder: `reelImageSettings()` → `submitImageJobs()`, also normale Warteschlange, Krea 2 Turbo.
3. Bild antippen. Die App kopiert es aus dem Ausgabeordner in den input-Ordner des Video-Pods.
4. Video: `reelVideoSettings()` → `submitVideoJob()`. Mit Kamera-Referenz `REF2VA`, ohne `I2VA`.

## Personentausch

Zweiter Modus im Reel-Maker (`draft.swap`). Startbild ist die Figur vor hellgrauer Wand, dann `REF2VA` mit `<Picture 1>` = Figur und `<Video 1>` = Ausschnitt des eigenen Videos, höchstens 5 Sekunden, LoRA `h3_character_swap*` mit 1.0. Der Originalton wird nie übernommen. Ohne Herkunft startet nichts, bei „Lizenziert“ und „Mit Einwilligung“ ist ein Nachweis Pflicht. Beides bleibt am Entwurf gespeichert.

## Dateinamen

Ein neuer Pod zählt wieder ab `00001`. Startbild, Bewertung und Posts merken sich deshalb die Job-ID, `locateOutput()` findet damit die richtige Kopie.

## Modellnamen

LoRA- und Modellnamen stellt `remapJobModels()` auf die Dateinamen des Pods um. Fehlt etwas, startet nichts und die Meldung nennt die Datei.

## Trennung vom Rest

`isStudioFolder()` entscheidet überall gleich. Der Bereich fehlt in Galerie, Schnitt, Ordnerliste, ZIP „alles“, „Ganze Galerie löschen“, „Verschieben“ und „Gelöschte Sets neu generieren“. Die Warteschlange des Portals zeigt nur die Zahl der Studio-Jobs, weil sie denselben Pod belegen. „Alles abbrechen“ trifft sie mit und sagt das vorher.
