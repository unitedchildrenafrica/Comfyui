# Pod-Frontend

Mobile Web-App (Next.js) für ComfyUI. Läuft direkt auf dem GPU-Pod (Vast.ai / RunPod) neben ComfyUI und ist über einen Cloudflare Tunnel unter **https://comfy.comfyusel.uk** erreichbar.

- **Bild:** WAI / Pony / Anima / Krea 2 Turbo, bedient wie TensorHub Text2Img, Einzel- und Batch-Prompts (200+ Blöcke, alle sofort serverseitig in der Queue)
- **Video:** MiniMax H3 (DaSiWa-Director), Prompt-Blöcke, Referenzbilder und Audio
- **KI Influencer** (Knopf oben rechts): eigener, getrennter Bereich mit Figuren, Reel-Maker, Personentausch, Posts, Kalender und Auswertung – siehe [`docs/studio/ARCHITEKTUR.md`](docs/studio/ARCHITEKTUR.md)
- **Warteschlange, Galerie, Einstellungen**, Login mit einem Passwort, als PWA installierbar

Die Bauanleitung (Spezifikation) steht in [`CLAUDE.md`](CLAUDE.md).

---

## Einmalige Einrichtung

### 1. Cloudflare Tunnel anlegen

1. Cloudflare-Dashboard → **Zero Trust** → **Networks** → **Tunnels** → **Create a tunnel** → Typ **Cloudflared**
2. Name z. B. `comfy-pod` → Speichern
3. Beim Schritt „Install connector“ den **Token** kopieren (der lange String nach `--token`). Das ist `CF_TUNNEL_TOKEN`.
4. Reiter **Public Hostname** → **Add a public hostname**:
   - Subdomain: `comfy`, Domain: `comfyusel.uk`
   - Service: Typ `HTTP`, URL `127.0.0.1:3000`
5. Speichern. Der DNS-Eintrag `comfy.comfyusel.uk` wird automatisch angelegt.

> Laufen **zwei Pods gleichzeitig mit demselben Tunnel-Token**, verteilt Cloudflare die Anfragen auf beide. Das gibt ein Durcheinander mit Queue und Galerie. Immer nur einen Pod mit dem Token laufen lassen.

### 2. GitHub-Token zum Herunterladen des Releases

GitHub → Settings → Developer settings → **Fine-grained personal access token**:
- Repository access: nur `unitedchildrenafrica/Comfyui`
- Permissions: **Contents: Read-only**

Das ist `GH_TOKEN`.

### 3. Pod-Template (Vast / RunPod): Umgebungsvariablen

| Variable | Pflicht | Bedeutung |
|---|---|---|
| `APP_PASSWORD` | ja | Login-Passwort der App |
| `CIVITAI_TOKEN` | ja | Civitai-API-Token für die Modell-Downloads |
| `HF_TOKEN` | für `video` | Hugging-Face-Token für die H3-Modelle (Krea 2 lädt auch ohne) |
| `GH_TOKEN` | ja (privates Repo) | Read-only-Token aus Schritt 2 |
| `CF_TUNNEL_TOKEN` | empfohlen | Tunnel-Token aus Schritt 1. Fehlt er, startet ein Quick Tunnel mit zufälliger `trycloudflare.com`-Adresse |
| `DISCORD_WEBHOOK_URL` | nein | Schickt „Pod bereit: …“ plus GPU-Name, sobald alles läuft (beim Quick Tunnel mit der zufälligen Adresse) |
| `SESSION_SECRET` | nein | Signiert das Login-Cookie. Ohne Angabe wird einer erzeugt und in `DATA_DIR` gespeichert |
| `COMFY_URL` | nein | Standard im Pod-Skript `http://127.0.0.1:18188` |
| `DATA_DIR` | nein | Standard `/workspace/pod-frontend-data` (Presets, Job-Einstellungen) |

### 4. Setup-Skript für jeden neuen Pod

`pod/setup.sh` richtet einen frischen Vast-Pod (ComfyUI-Template) komplett ein. Es gibt drei Modi:

| Modus | Inhalt |
|---|---|
| `bilder` | Inspire Pack, Impact Pack + Subpack (ADetailer), WAI v10/v17, Aniverse Pony, Pony V6, Nova 3DCG, Illu-Merge, Anima (+ Turbo, Encoder, VAE), Krea 2 Turbo (+ Encoder, 2 LoRAs), Remacri, Bild-LoRAs |
| `video` | MiniMax H3 Singularity **v1.3**: ComfyUI-Update, Custom Nodes (DaSiWa, KJNodes, VHS …), DiT, Text-Encoder, VAEs (fp16 + schnelles int8), TAE, RIFE, H3-LoRAs (inkl. lightx2v-Turbo 4/8 Schritte), x264-Patch |
| `alles` | beides |

In jedem Modus startet es außerdem sofort im Hintergrund das Pod-Frontend und den Tunnel (`pod/start-frontend.sh`), schreibt `/workspace/start_comfy.sh` und startet ComfyUI auf Port **18188**. Am Ende prüft es die Nodes und meldet Probleme (optional per Discord). Vorhandene Dateien werden übersprungen, also bei Fehlern einfach nochmal starten.

**Nur Bilder:**

```bash
curl -fsSL -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github.raw" "https://api.github.com/repos/unitedchildrenafrica/Comfyui/contents/pod/setup.sh?ref=main" -o /workspace/setup.sh && bash /workspace/setup.sh bilder
```

**Nur MiniMax H3:**

```bash
curl -fsSL -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github.raw" "https://api.github.com/repos/unitedchildrenafrica/Comfyui/contents/pod/setup.sh?ref=main" -o /workspace/setup.sh && bash /workspace/setup.sh video
```

**Alles:**

```bash
curl -fsSL -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github.raw" "https://api.github.com/repos/unitedchildrenafrica/Comfyui/contents/pod/setup.sh?ref=main" -o /workspace/setup.sh && bash /workspace/setup.sh alles
```

Optionen: `WITH_QWEN=1` (baut llama-cpp-python für den Qwen-Prompt-Schreiber), `SKIP_FRONTEND=1` (ohne App/Tunnel), `SINGULARITY_VERSION=2` (Singularity V2 statt v1.3, `beide` = zusätzlich V2), `EROSMAX=0` (10Eros-Max nicht laden).

Platzbedarf (grob, wird vor dem Laden geprüft): `bilder` 75 GB, `video` 97 GB, `alles` 167 GB. Dazu kommen 20 GB für 10Eros-Max als zweites Video-Modell; es wird zuletzt geladen und bei weniger als 26 GB freiem Platz ausgelassen.

**Modell-Stand (Dezember 2026):** Der Pod lädt zwei Video-Modelle: **Singularity v1.3** (Standard, beste Beleuchtung) und **10Eros-Max v1.0** (TenStrip, Ref2VA mit eingebautem 8-Step-Turbo). Unter Video → Modelle schaltet eine Schnellwahl zwischen ihnen um; jedes Modell behält dabei seine eigenen Sampling-Werte (Singularity: euler / normal / 10 Steps, 10Eros-Max: lcm / simple / 8 Steps; eigene Änderungen werden pro Modell gemerkt). Fehlt ein Modell auf dem Pod, lädt der Knopf „⬇ … laden“ es nach (läuft auf dem Pod, ComfyUI und Warteschlange bleiben). Singularity V2 gibt es nur noch per Knopf oder `SINGULARITY_VERSION=beide`: Im Vergleich mit gleichem Prompt war v1.3 deutlich besser (V2: Kachel-Muster im Hintergrund). Neu dabei: die lightx2v-Turbo-LoRAs für 4 und 8 Schritte (im Video-Formular unter LoRAs wählbar – laut MiniMax halten mehr Schritte Referenzen und Ton besser), die schnellere Video-VAE `int8_convrot` (unter **Modelle → Video-VAE** wählbar, Standard bleibt fp16) und der Schalter **Referenzbilder in voller Auflösung** (genauer, deutlich langsamer). Anima Turbo ist jetzt **v1.2** (8 Schritte, CFG 1); gespeicherte Presets mit v1.0 werden umgestellt.

**Speicher-Profil von ComfyUI:** `bash /workspace/start_comfy.sh video` räumt Modelle aggressiv aus der Grafikkarte (`--disable-smart-memory`). Das ist das **schnelle Profil für Videos**: Auf der 4090 bekommt das H3-Modell so das ganze VRAM; mit `bild` musste es bei jedem Step Teile nachladen (13-s-Clip ~21 statt ~11 min). Für Bilder wäre das Gift (Checkpoint, CLIP, VAE und Upscaler würden bei jedem Schritt neu geladen, ~30 statt ~11 s pro Bild). Darum installiert `setup.sh` die kleine Erweiterung `custom_nodes/pod-memory-mode`: Sie schaltet bei **Bild-Jobs** Smart Memory automatisch wieder ein und räumt vor dem ersten Video-Job nach Bildern die Grafikkarte (im Log: `[pod-memory] …`). `--cache-none` ist weg, ComfyUIs Standard `--cache-ram` räumt bei knappem RAM selbst auf. `bash /workspace/start_comfy.sh bild` lässt Modelle zwischen den Jobs geladen und lädt klassisch (`--disable-dynamic-vram`, nur auf reinen Bild-Pods). Standard: Pods mit Video (Modus „video“/„alles“) immer `video`; reine Bild-Pods `bild`.

**SageAttention (optional):** schnellere Attention, vor allem bei Videos – rechnet intern mit etwas weniger Genauigkeit, Unterschiede sind meist kaum sichtbar. Wird bei jedem Setup installiert (Version 1, läuft auf 4090/5090 ohne Kompilieren), aber nur mit `sage` eingeschaltet: `bash /workspace/start_comfy.sh bild sage` (wieder aus: `… bild nosage`). Mit `SAGE=1 bash /workspace/setup.sh …` ist es von Anfang an an.

Nach einem Pod-Neustart reicht: `bash /workspace/start_comfy.sh` und `bash /workspace/start-frontend.sh` (löst sich selbst vom Terminal, läuft also weiter, wenn das Terminal zugeht). Das Start-Skript steckt auch im Release und ersetzt sich bei jedem Lauf für den nächsten Start selbst. Es beendet alte Hintergrund-Prozesse nur, wenn Nummer **und** Startzeit passen – nach einem Stopp/Start des Pods wurden die Nummern neu vergeben, und eine ältere Fassung konnte so das frisch gestartete ComfyUI beenden (Abhilfe dort: `bash /workspace/start_comfy.sh` noch einmal).

`pod/start-frontend.sh` installiert bei Bedarf Node 22 und cloudflared, lädt das neueste Release nach `/opt/pod-frontend`, startet die App mit Neustart-Schleife auf `127.0.0.1:3000` und dann den Tunnel. Logs: `/workspace/logs/start-frontend.log`, `frontend.log`, `tunnel.log`, ComfyUI: `/workspace/comfy.log`.

### 5. Modelle per Link laden (in der App)

**Setup → „Checkpoint / LoRA per Link laden“** (oder der Link unter jeder LoRA-Liste): Link einfügen → **Link prüfen** → Zielordner und Dateiname kontrollieren → **Herunterladen**. Der Download läuft auf dem Pod weiter, auch wenn das Handy gesperrt ist. Fertige Dateien stehen sofort in den Auswahllisten.

- **Civitai:** Modellseite (`civitai.red/models/…`, Version wählbar) oder Download-Link (`/api/download/models/…`). Typ und Ordner werden erkannt (Checkpoint, LoRA, Anima → `diffusion_models`, Text-Encoder, VAE).
- **Hugging Face:** Datei-Link (`…/blob/…` oder `…/resolve/…`).
- **Direkter Link** zu einer `.safetensors`/`.pth`-Datei.

Die App nutzt dafür `CIVITAI_TOKEN` und `HF_TOKEN` aus dem Pod-Template und speichert nach `MODELS_DIR` (Standard `/workspace/ComfyUI/models`). Vorhandene Dateien werden nicht überschrieben; abgebrochene Downloads setzen beim nächsten Versuch fort.

**Früher geladen:** Jede Datei, die einmal hierüber kam, behält ihren Download-Link (ohne Token, in `DATA_DIR/model-links.json`). Fehlt sie auf dem Pod – gelöscht oder frischer Pod –, steht sie unter „Früher geladen“ mit **⬇ Neu laden** (bzw. „Alle fehlenden neu laden“). Sie kommt unter demselben Dateinamen zurück, damit Presets und Charaktere weiter passen.

**LoRAs für Bild und Video getrennt:** Bei „Bild“ stehen nur Bild-LoRAs zur Auswahl, bei „Video“ nur Video-LoRAs. Automatisch zugeordnet werden die LoRAs aus `pod/setup.sh`, Dateien in Unterordnern wie `loras/video/…` oder `loras/pony/…` und Namen mit „minimax“/„h3“. Beim Herunterladen einer LoRA fragt die App „für Bilder / für Videos“. Alles andere unter **Modelle laden → „LoRAs: Bild oder Video“** mit einem Tipp zuordnen (gespeichert in `DATA_DIR/lora-kinds.json`). Nicht zugeordnete erscheinen in beiden Listen.

**Embeddings (WAI / Pony):** Unter „Modelle laden“ als Typ **Embedding** laden (landet in `models/embeddings`). Im Bild-Tab liegt unter Positiv und Negativ ein aufklappbares **„▸ Embeddings“**: Antippen trägt `embedding:name` in den Prompt ein, nochmal antippen nimmt es heraus. Im Batch-Text einfach `embedding:name` in die jeweilige Zeile schreiben. Ein Embedding wirkt nur mit dem passenden Grundmodell (SD1 nur mit SD1-Checkpoints, SDXL nur mit SDXL); bei Anima und Krea 2 gibt es keine. Für SD1-Checkpoints die Auflösung auf Custom 512×768 stellen.

### 6. Ganze Ordner als ZIP

In der **Galerie** einen Ordner wählen (z. B. `wai`, `anima`, `video`) → **„📦 Ordner als ZIP“**. Die App packt alle Bilder/Videos des Ordners (inkl. Unterordner) direkt aus dem ComfyUI-Ausgabeordner (`OUTPUT_DIR`, Standard `/workspace/ComfyUI/output`). Damit sind auch große Batches komplett dabei. „Alle Ordner“ lädt alles.

**Ordnernamen:** Ein Ordner darf nur aus Buchstaben, Zahlen, `_`, `-` und `.` bestehen. Schreibt man beim Ausgabeordner etwas anderes („Lara's Set (Strand)“), wird der Name umgeschrieben statt verworfen – Leerzeichen und Klammern werden zu `_`, Apostrophe fallen weg, Umlaute werden ausgeschrieben (`Laras_Set_Strand`). Unter dem Feld steht vor dem Start, wie der Ordner heißen wird; so heißt er dann auch im Galerie-Filter.

**Ältere Sets ohne eigenen Ordner:** Früher wurde so ein Name still verworfen und die Bilder landeten im Standard-Ordner (`wai`, `pony`, `anima`, `krea2`). Die Galerie erkennt diese Sets an den gespeicherten Job-Einstellungen und zeigt oben einen Hinweis mit dem Knopf **„In eigenen Ordner … verschieben“**. Das verschiebt die Bilder auf dem Server, zieht Galerie-Index und Favoriten mit und merkt den alten Platz als erledigt, damit der Spiegel sie nicht noch einmal vom Pod holt. Nur im Server-Modus und nur für Bilder (`GET /api/files?stray=1`, `POST /api/files { action: "move-set", folder }`).

**Galerie nach Tagen:** Unter der Ordner-Auswahl liegt eine wischbare Tage-Leiste („Alle Tage“, „Heute“, „Gestern“, „Mo 7.12.“ …, jeweils mit Anzahl). Ein Tipp zeigt nur die Bilder und Videos dieses Tages, kombinierbar mit Ordner und Bild/Video. Der Tag zählt in der Zeitzone des Handys. Mit Tag-Filter gibt es **„📦 <Tag> als ZIP“**; „Ordner/Galerie löschen“ ist dann ausgeblendet, damit nicht versehentlich mehr als der Tag gelöscht wird. Zum Löschen eines Tages: Verwalten → „Alle“ → 🗑.

**Prompts eines Sets kopieren:** Unter den ZIP-Knöpfen steht **📋 Prompts kopieren (Ordner „…“)**. Ein Tipp legt die Prompts aller Bilder des gewählten Ordners (und Tages, falls einer gewählt ist) in die Zwischenablage – nicht nur der schon geladenen Seite. Das Format ist das der Batch-Prompts (`positive:` / `negative:` / `name:`, Blöcke durch `---` getrennt), in der Reihenfolge, in der sie generiert wurden; derselbe Prompt steht nur einmal drin. Gedacht, um einem Chat den Stil eines Sets wieder zu zeigen – der Text lässt sich aber auch wieder als Batch einfügen. Darunter steht, wie viele Prompts es waren, und **⬇ als Textdatei** lädt dasselbe als `prompts_<Ordner>.txt`. Die Prompts kommen aus den gespeicherten Jobs (`DATA_DIR/jobs`); bei Videos stehen Name und kompletter Prompt drin.

**Galerie verwalten:** „Verwalten“ oben rechts → Bilder/Videos antippen (oder „Alle“) → **⬇** lädt eins direkt bzw. mehrere als ZIP, **🗑** löscht die Auswahl. Im Verwalten-Modus gibt es außerdem **„Ordner … löschen“** (gewählter Ordner) bzw. **„Ganze Galerie löschen“** (Alle Ordner) – zur Sicherheit nur nach Eintippen von `LÖSCHEN`. Im Server-Modus wird auf dem Server gelöscht; der Spiegel holt gelöschte Dateien nicht erneut vom Pod.

**Gelöschte Sets neu generieren:** Galerie → **„↻ Gelöschte Sets neu generieren“**. Jeder Job liegt mit Prompt, Seed und allen Einstellungen in `DATA_DIR/jobs` – auch wenn die Bilder gelöscht sind. Die Seite zeigt die Sets (ein Batch = ein Set, Einzelbilder je Ordner und Tag), neueste zuerst, filterbar nach Ordner, mit Status der Modelle (✓ auf dem Pod, ⬇ über gespeicherten Link nachladbar, ✗ kein Link). Ausgewählte Sets werden mit Original-Seeds in denselben Ordner unter denselben Namen eingereiht; liegt ein Modell nach dem Neu-Laden in einem anderen Unterordner, wird es trotzdem gefunden. Fehlt ein Modell, wird nur dieses Set übersprungen. Videos landen im Ordner `video/<heutiges Datum>`.

**Gelöschten Ordner vom Pod zurückholen** (Server-Modus): Galerie → **„⤓ Gelöschten Ordner vom Pod zurückholen“**. Löschen in der Galerie entfernt nur die Kopie auf dem Server; auf dem Pod, der die Dateien erzeugt hat, liegen sie weiter, solange es ihn gibt. Die Seite zeigt je verbundenem Pod die Ordner, von denen auf dem Server etwas fehlt, und holt einen Ordner mit einem Tipp zurück (läuft auf dem Server weiter, was schon da ist, wird übersprungen, nichts wird überschrieben). Die Dateiliste kommt von der App auf dem Pod – nicht aus dem ComfyUI-Verlauf, der bei jedem ComfyUI-Neustart leer ist –, die App auf dem Pod muss dafür aktuell sein (`bash /workspace/start-frontend.sh`). Einen Papierkorb für die Galerie gibt es nicht: Ist der Pod weg, bleibt nur „Neu generieren“.

**Favoriten sind geschützt:** Wird ein Favorit aus der Galerie gelöscht (einzeln, Auswahl, Ordner oder „Ganze Galerie“), verschwindet er aus „Alle“ und den Ordnern, bleibt aber unter ⭐ – die Datei wandert in `DATA_DIR/favorites-files`. Endgültig weg ist er erst, wenn er unter ⭐ gelöscht bzw. der Stern entfernt wird.

### 6b. Notizen (Aufträge, Posten, Charaktere …)

Am PC/Mac steht links eine Notizen-Leiste (Breite am Rand ziehen, Doppelklick = Standardbreite, „einklappen“ blendet sie aus). Am Handy ist es der Tab **📝 Notizen**. Gespeichert wird in `DATA_DIR/notes/` – im Server-Modus also auf dem eigenen Server, unabhängig vom Pod.

- **Aufträge:** Person, Charakter/Set, Bild oder Video, Status *Offen → In Arbeit → Zu schicken → Verschickt*, optional Deadline, „bezahlt“, Notiz
- **Schicken:** alles „Zu schicken“ nach Person gruppiert, „✓ alle an …“, „Alles verschickt“, „Liste kopieren“
- **Posten:** Unreleased → Zu posten → Gepostet, mit Tier, Datum und Post-Text zum Kopieren
- **Ideen:** Charakter-Ideen und Wünsche von Patrons, ▲ zählt Wünsche hoch
- **Charaktere:** Prompt, LoRAs (mit Stärke und Download-Link) und Checkpoint; „Ins Bild-Formular“ setzt alles ein. Fehlt eine LoRA auf dem Pod, gibt es „⬇ laden“
- **Monat:** wiederkehrende Aufgaben, die Haken gelten nur für den laufenden Monat
- **Befehle:** Schnipsel mit Kopier-Knopf
- **Notiz:** freies Textfeld, speichert automatisch; bei gleichzeitiger Änderung auf zwei Geräten wird gefragt statt überschrieben

Oben stehen die Zähler (offen / zu schicken / unreleased / zu posten), die Suche geht über alle Listen.

### 6c. Patreon: Inner-Circle-Liste

Notizen → **Inner Circle** zeigt die Mitglieder ausgewählter Patreon-Stufen (Standard: Stufen mit „Inner Circle“ im Namen, per Tipp änderbar). Wer neu gezahlt hat, steht unter **„Hat gezahlt – anschreiben“**; nach **✓ Angeschrieben** ist Pause bis zur nächsten Abbuchung. Abgelehnte Zahlungen stehen extra. Abfrage stündlich (oder „Jetzt abfragen“) über die Patreon API v2, Nachrichten verschickt die App nicht.

Einrichten: Im Patreon-Portal (patreon.com/portal → Meine Clients) einen Client anlegen (Umleitungs-URI `https://comfy.comfyusel.uk/api/patreon/callback`, API v2), dann auf dem Server:

```bash
bash /root/setup-server.sh patreon
```

und Client ID, Client Secret, Creator's Access Token und Creator's Refresh Token eingeben (werden nicht angezeigt, landen in `/etc/pod-frontend.env`). Abgelaufene Tokens erneuert die App selbst (`DATA_DIR/patreon-tokens.json`). Zum lokalen Testen gibt es `dev/mock-patreon.mjs`.

### Inner Circle: Mitglieder-Tabelle

Tab **👑 Circle** (ganz links): eine Zeile pro Inner-Circle-Mitglied wie in der früheren Google-Tabelle. Name, Stufe, Betrag, Beitritt, letzte und nächste Zahlung kommen automatisch aus Patreon (stündlich, „↻ Patreon“ fragt sofort ab); **Tage bis Zahlung** in Ampelfarben (rot ≤ 7, orange 8–14, grün ab 15); nach dem Zahltag zählt der Countdown ins Minus (0, -1, -2 …), bis „Angeschrieben ✓“ getippt ist – erst dann zählt er bis zur nächsten Zahlung. Wer schon Mitglied war, als der Tab kam, startet grün (gilt bis zur nächsten Zahlung als erledigt). Seit über zwei Zahlungsperioden keine Zahlung (monatlich ~2 Monate, jährlich ~13 Monate) → unter „Ehemalige“. Per Antippen: **Discord**, **Bot** (Name seines Discord-Bots), **Angeschrieben**, **Antwort**, **Set gewünscht** (Vorschläge aus den Galerie-Ordnern) und **Hat es**. Angeschrieben/Antwort/Set/Hat es gelten pro Zahlung – bei der nächsten Abbuchung stehen sie wieder auf „offen“, der alte Monat steht im Verlauf (Namen antippen). Kennzahlen und Filter oben (Anschreiben, Wartet auf Antwort, Set liefern, Zahlt bald, Abgelehnt, Ehemalige). **＋ Mitglied** für Leute ohne Patreon, mit „💰 Zahlung erhalten“. Gespeichert in `DATA_DIR/inner-circle.json`; frühere Häkchen „angeschrieben“ werden einmal übernommen.

**Discord-Namen automatisch (🔗):** Hat ein Mitglied Discord in seinem Patreon-Konto verbunden, liefert Patreon die Discord-ID; ein Discord-Bot holt dazu den Benutzernamen (`GET /users/{id}`, höchstens alle 24 h, Zwischenspeicher `DATA_DIR/discord-names.json`). Einmal einrichten: `bash /root/setup-server.sh discord` und den Token eines Bots eingeben (eigener kleiner Bot reicht – keine Rechte, muss auf keinem Server sein; Token liegt nur in `/etc/pod-frontend.env`). Selbst eingetragene Namen gehen vor, leeren holt den automatischen zurück. Lokal testen: `node dev/mock-discord.mjs` + `DISCORD_API_BASE=http://127.0.0.1:18881 DISCORD_BOT_TOKEN=mock-bot`. Ist zu wenig Platz für alle Spalten (Handy, Rechner mit offener Notizen-Leiste), kommen die Spalten zum Antippen direkt nach dem Namen.

### Wasserzeichen beim Herunterladen

**Einstellungen → 💧 Wasserzeichen:** Logo hochladen (PNG mit Transparenz, JPG, WebP) und wie im Desktop-Programm einstellen: Größe *Proportional* (x % relativ zu Längster/Kürzester Seite, Breite, Höhe), *Anpassen*, *Strecken*, *Gekachelt*; Ankerpunkt (9 Positionen) mit Versatz X/Y in px; Deckkraft; „Alphakanal nicht benutzen“. Vorschau mit dem neuesten Galerie-Bild. In der **Galerie** „💧 mit Wasserzeichen herunterladen“ einschalten – gilt für Ordner-ZIP, Auswahl-ZIP, Einzel- und Vollbild-Download. Gerechnet wird beim Download in voller Auflösung (PNG bleibt PNG, verlustfrei); die Originale bleiben unverändert. Gespeichert in `DATA_DIR/watermark.json` und `DATA_DIR/watermark/`.

### Fotos: eigene Bilder und Videos

Tab **📷 Fotos** (ganz rechts): eigene Ordner anlegen, umbenennen, löschen; Bilder und Videos vom Handy hochladen (mehrere auf einmal), ansehen (Vollbild, wischen), herunterladen, einzeln oder per Auswahl löschen, ganzen Ordner als ZIP. Dateien liegen in `DATA_DIR/fotos/<Ordner>/` – im Server-Modus also auf dem Server und unabhängig von Pods. Hochgeladen wird in Stücken zu 32 MB (Cloudflare lässt pro Anfrage nur ~100 MB durch), bricht das Netz ab, wird das Stück wiederholt. Halbe Uploads räumt die App nach einem Tag weg.

**LoRA-Reihenfolge:** Überall, wo LoRAs zur Auswahl stehen, kommen die zuletzt über die App heruntergeladenen zuerst (Datum aus `model-links.json`), danach alle übrigen alphabetisch.

### Check ✅: Sets aussortieren, herunterladen oder zu Mega hochladen

Tab **✅ Check** (ganz rechts, neben Fotos). Fertige Sets werden aus der Galerie dorthin kopiert: **Galerie → Verwalten** →

- Ordner im Filter gewählt → **„✅ Ordner … nach Check kopieren“**,
- oder **„📁 Ganze Ordner auswählen“** → Ordner anhaken → **„✅ N Ordner nach Check kopieren“** (jeder Ordner wird ein eigenes Set, `wai/2026-12-09` → `wai_2026-12-09`),
- oder einzelne Bilder antippen → **✅** unten in der Leiste (fragt nach dem Set-Namen; ein vorhandenes Set wird ergänzt).

Beim Schicken fragt die Galerie **„Wie heißt der Kunde?“** (leer lassen, wenn das Set für keinen Kunden ist; bei mehreren Ordnern je Ordner). Der Name steht dann im Check an der Set-Karte (👤), oben in der Prüfung, im Mega-Fenster und beim fertigen Mega-Upload neben dem Link – wer prüft und verschickt, sieht so, an wen das Set geht. Im Check lässt er sich mit **👤 Kunde eintragen / ✎ Kunde ändern** nachtragen. Gespeichert wird er in der `.state.json` des Sets.

**💬 Zum Patreon-Chat:** Steht als Kunde der Name, die E-Mail oder das Patreon-Kürzel genau so wie bei Patreon (Groß/Klein egal), erscheint an der Set-Karte und beim fertigen Mega-Upload der Knopf **💬 Zum Patreon-Chat** – er öffnet direkt den Chat mit diesem Kunden (`patreon.com/messages/<Kampagne>-<User-Nummer>`). Ablauf: Nachricht + Link kopieren, „Zum Chat“, einfügen, senden. Die App schickt selbst nichts; wer klickt, muss bei Patreon im Creator-Konto angemeldet sein. Grundlage ist die Mitgliederliste aus dem Circle-Tab (Patreon muss also eingerichtet sein; aktuelle und ehemalige Mitglieder). Wird der Kunde nicht oder nicht eindeutig gefunden (zwei Mitglieder mit demselben Namen), steht dort „nicht bei Patreon gefunden“ statt eines Knopfs – dann die E-Mail eintragen. Ein im Check korrigierter Name gilt sofort auch für schon fertige Uploads.

Die Dateien **bleiben in der Galerie** und liegen zusätzlich als Kopie in `DATA_DIR/check/<Set>/` – im Server-Modus auf dem Server, unabhängig vom Pod. Dasselbe nochmal schicken verdoppelt nichts: Was schon im Set liegt oder dort aussortiert wurde, wird übersprungen.

Im Check-Tab steht jedes Set als Karte mit Fortschritt, **▶ Prüfen**, **⬇ ZIP**, **☁ Mega** und 🗑. „Prüfen“ zeigt ein Bild (oder Video) nach dem anderen: **✗ rot = aussortieren**, **✓ grün = behalten**. Am Handy liegen die Knöpfe unten am Daumen, am iPad/quer rechts neben dem Bild. Wischen geht auch (links = ✗, rechts = ✓), ebenso Tastatur (← / → , Z = zurück). **↩ Zurück** nimmt die letzte Entscheidung zurück, **Später ›** überspringt. Die Prüfung lässt sich jederzeit schließen und später fortsetzen. **⬇ ZIP** gibt es in der Karte, während der Prüfung oben rechts und am Ende – enthalten ist immer alles, was nicht aussortiert wurde (auf Wunsch mit 💧 Wasserzeichen).

**Drei Ordner – Customs, General und Own:** Oben im Check-Tab stehen drei Ordner mit der Anzahl ihrer Sets. Ein Set mit eingetragenem Kunden liegt unter **Customs**, eines ohne unter **General** – das ergibt sich von selbst aus der Frage „Wie heißt der Kunde?“ beim Schicken. Wird der Kunde später eingetragen oder entfernt, wechselt das Set den Ordner. Nach **Own** kommt ein Set nur von Hand: an der Set-Karte **📌 Nach Own** – für Sets, um die man sich selbst kümmern muss. Dort bleibt es (auch wenn der Kunde geändert wird), bis man es mit **↩ Zurück nach …** wieder zurücklegt. Der zuletzt geöffnete Ordner bleibt gemerkt (pro Gerät).

**Bilder benennen:** Ist das letzte Bild eines Sets entschieden, erscheint das Feld **„Benenne die Bilder:“**. Titel eintippen (z. B. `Rapunzel`) → alle Dateien des Sets heißen der Reihe nach `Rapunzel 1.png`, `Rapunzel 2.png` … (Reihenfolge wie in der Prüfung, Videos zählen mit, die Endung bleibt, ✓ bleiben). „Nicht jetzt“ lässt alles, wie es ist. Nachträglich geht es jederzeit über **🏷 Bilder benennen** an der Set-Karte oder auf der Fertig-Seite der Prüfung – auch mit einem anderen Titel, oder nochmal mit demselben, um nach dem Aussortieren die Lücken in der Nummerierung zu schließen. Im Titel sind Buchstaben, Ziffern, Leerzeichen und `_ - . ( ) & + , !` erlaubt. Die App merkt sich je Datei, unter welchem Namen sie aus der Galerie kam (`orig` in der `.state.json`): dasselbe nochmal aus der Galerie schicken verdoppelt also auch nach dem Umbenennen nichts. Am besten **vor** dem Mega-Upload benennen – ein schon hochgeladener Ordner behält auf Mega die alten Namen, und ein zweiter Upload in denselben Ordner legt die Dateien dort unter den neuen Namen zusätzlich ab (auf Mega wird nie etwas gelöscht).

**Sets zusammenlegen und umbenennen:** An jeder Set-Karte stehen **✎ Set umbenennen** und (ab zwei Sets) **↪ In anderes Set**. „In anderes Set“ zeigt die übrigen Sets zum Antippen – naheliegende stehen oben mit „passt“ (`Set_1` für `Set_1_bonus`, oder derselbe Kunde). Nach der Rückfrage wandern alle Dateien ins gewählte Set und das alte verschwindet: aus zwei Karten wird eine. ✓ und Aussortiertes ziehen mit um; heißt eine Datei im Ziel schon so, bekommt sie `_2` am Namen (ist es dieselbe Datei, bleibt sie nur einmal). Der Kunde des Ziels bleibt – hat es keinen, kommt er vom verschobenen Set. Umbenennen ändert nur den Namen (aus Leerzeichen wird `_`). Solange ein Set gerade zu Mega hochlädt, lässt es sich weder umbenennen noch verschieben.

**☁ Mega – Set als Ordner aufs eigene Mega-Konto, mit Link für den Kunden:** In der Set-Karte (und am Ende der Prüfung) auf **☁ Mega** tippen.

1. Beim ersten Mal mit dem Mega-Konto anmelden (E-Mail, Passwort, bei eingeschalteter Zwei-Faktor-Anmeldung der 6-stellige Code – Zwei-Faktor bei Mega einzuschalten ist empfohlen). Angemeldet wird **MEGAcmd**, das offizielle Kommandozeilen-Programm von Mega; dessen Sitzung liegt in `DATA_DIR/megacmd-home/.megaCmd`, die App selbst merkt sich nur die E-Mail (`DATA_DIR/mega-account.json`), nie das Passwort. „… trennen“ unten im Fenster meldet wieder ab (auch bei Mega).
2. Ordnernamen prüfen, den Zielordner durchklicken (**+ Neuer Ordner hier** legt einen an), **Hier hochladen**. Der letzte Zielordner wird gemerkt.
3. Der Upload läuft auf dem Server weiter, auch wenn die Seite zu ist. Unter **☁ Mega-Uploads** steht der Fortschritt und am Ende der **Freigabe-Link** mit **📋 Link kopieren**. Jeder mit dem Link kann den Ordner ansehen und herunterladen, ohne Mega-Konto. **💬 Mit Nachricht kopieren** zeigt drei Texte zur Auswahl; kopiert wird der gewählte Text, eine Leerzeile, dann der Link – fertig zum Einfügen beim Kunden. **✎ Text ändern** passt einen Text an (liegt in `DATA_DIR/mega-messages.json` und gilt damit auf allen Geräten; leer speichern holt den Vorschlag zurück). Die Liste behält die letzten 50 Uploads.

Hochgeladen wird, was noch im Set liegt (Aussortiertes nicht), als einzelne Dateien – nichts muss entpackt werden. Ist 💧 Wasserzeichen an, bekommen die Bilder es auch hier. Bilder gehen mit Vorschaubild hoch, damit der Kunde im Ordner Bilder statt grauer Symbole sieht. Liegt eine Datei mit gleichem Namen schon im Mega-Ordner, wird sie übersprungen: **nochmal auf ☁ Mega mit gleichem Namen und Ziel setzt einen abgebrochenen Upload fort.** Immer nur ein Set zur Zeit, weitere warten; innerhalb eines Sets gehen **vier Dateien gleichzeitig** hoch (`MEGA_PARALLEL=1…8` in der Umgebung ändert das, `1` = eine nach der anderen). Der Upload läuft vom Server direkt zu Mega, die eigene Internetleitung spielt keine Rolle. Bei Mega wird nie etwas gelöscht oder überschrieben – Aufräumen passiert in Mega selbst. Ein Neustart der App bricht einen laufenden Upload ab (steht dann als „abgebrochen“ in der Liste).

Die Ordnerliste kommt direkt von MEGAcmd, das den Stand des Kontos laufend aktuell hält – Klicks im Fenster sind deshalb sofort da (**↻ Aktualisieren** holt auch umbenannte Ordner neu).

Technik: **MEGAcmd** (Paket `megacmd`, von Mega selbst; `server/setup-server.sh` installiert es). Die App ruft nur dessen Befehle auf (`mega-exec login / ls / mkdir / put / export`), mit eigenem Zuhause `DATA_DIR/megacmd-home`, damit die Sitzung bei den Daten liegt. Früher lief das über die inoffizielle Bibliothek `megajs`; Mega stuft solche Fremdprogramme als „unbefugte Dritte“ ein und sperrt Konten dafür – deshalb der Wechsel. Vorschaubilder erzeugt MEGAcmd selbst. Grenzen: MEGAcmd bekommt Passwort und Namen über die Kommandozeile, einzelne Zeichenfolgen kommen dabei nicht heil an (ein `"` zusammen mit einem Leerzeichen, `"`, `'` oder `-` am Anfang) – solche Passwörter und Ordner-/Dateinamen lehnt die App mit einer klaren Meldung ab, statt etwas Falsches zu schicken. Für den ersten Freigabe-Link eines Kontos bestätigt die App Megas Urheberrechts-Hinweis automatisch (`export -f`). Ist MEGAcmd nicht installiert, sagt das Mega-Fenster das beim Anmelden. **Lokal testen ohne Mega:** `MEGA_FAKE_DIR=/tmp/mega` setzen, dann landen die „Uploads“ in diesem Ordner (Anmeldung: beliebige E-Mail, Passwort `test`; Passwort `2fa` verlangt den Code `123456`).

Aussortierte Dateien liegen noch 7 Tage im Papierkorb des Sets (`.trash`), danach löscht die App sie; „tippen zum endgültigen Löschen“ leert ihn sofort. 🗑 an der Karte löscht das ganze Set.

### 6e. Bild animieren (Wan 2.2, bei Bedarf)

Unter **Video → 🎞️ Bild animieren** (`/animieren`), oder in der Galerie bei einem Bild über **🎞️ Animieren**: Startbild hochladen, eine **Vorlage** (Pose → Bewegung) antippen, **Animieren**. Heraus kommt ein MP4 (16 fps, mit RIFE 32 fps) und auf Wunsch zusätzlich ein GIF (längere Seite 512 px). Beides landet in der Galerie unter `animieren/<Datum>/`.

- **Modelle bei Bedarf:** Wan 2.2 I2V 14B (fp8, High- und Low-Noise), umt5-Text-Encoder, VAE und die 4-Step-Lightning-LoRAs (zusammen etwa 38 GB) liegen nicht im Setup. Fehlen sie auf dem Video-Pod, zeigt die Seite **⬇ Modelle laden** an. Geladen wird über den normalen Modell-Download, einmal pro Pod (Liste in `lib/animate.ts`).
- **Lightning 1022:** Die 4-Step-LoRAs sind die Oktober-Version von lightx2v (`lightx2v/Wan2.2-Distill-Loras`, `…_lora_rank64_lightx2v_4step_1022`). Die alte v1 machte Bewegungen steif und wie Zeitlupe. Auf Pods mit den alten Dateien zeigt die Seite **⬇ Modelle laden** (2 Dateien, ca. 1,4 GB).
- **Mehr Bewegung** (Standard aus): 1 Schritt auf dem High-Noise-Modell **ohne** Lightning mit CFG 2 vorab (dritter KSampler, Node `9311`, Motion-LoRAs dort direkt auf Node `1`). Mit 2 Schritten bei CFG 3.5 war es zu hektisch. Nur einschalten, wenn es mit 1022 noch nach Zeitlupe aussieht.
- **Flüssigkeit (RIFE)**: Aus / 32 fps (Standard). `FrameInterpolate` ×2 mit `rife_v4.26` hinter dem VAE-Decode, MP4 und GIF mit 32 fps. ×3 (48 fps) „schwamm“ und ist raus. Ohne RIFE auf dem Pod bleibt es bei 16 fps (RIFE kommt mit Setup „video“).
- **Mund ruhig** (Standard an): Wan lässt Figuren gern reden. Bei Lightning ist CFG 1, da wirkt der Negativ-Prompt eigentlich nicht. **NAG** (`WanVideoNAG` aus KJNodes, Nodes `9500`/`9501` zwischen Shift und den Lightning-Samplern, `nag_scale` 11, alpha 0.25, tau 2.5) macht ihn trotzdem wirksam; die Mund-Begriffe hängen an Node `10`. Dazu kommt ein positiv formulierter Satz an den Prompt („The lips stay gently closed and relaxed …“), keine Wörter wie „talking“ im positiven Prompt. Regler **NAG-Stärke** 0–20: Mund bewegt sich noch → 15, über ~20 Artefakte. Ohne KJNodes wirkt nur der Satz.
- **Prompt-Regeln:** Bewegung mit Tempo beschreiben (slowly, gently, smooth continuous motion). Keine Wörter, die Sprechen auslösen (says, speaks, sings, laughs, whispers, „expressive face“). Ausdruck über Augen und Kopf („soft smile with closed lips“). Weiteres Feintuning, falls nötig: Schritte 6 statt 4, oder Shift auf High 5 → 3, wenn es zu unruhig ist (noch nicht in der App).
- **Vorlagen** liegen in `DATA_DIR/animate-templates.json`: Name, Hinweis, wozu das Bild passen sollte, Bewegungs-Prompt, Motion-LoRAs (je High- und Low-Datei plus Stärke) und Dauer. Zwei leere Vorlagen sind vorbereitet, Prompt und LoRAs trägst du selbst ein und speicherst sie mit „In … speichern“.
- **Motion-LoRAs** für Wan 2.2 bestehen meist aus zwei Dateien. Wählst du die High-Datei, sucht die App die passende Low-Datei selbst heraus. Laden lassen sie sich über „Modelle laden“ als Video-LoRA.
- **Vorlagen mit Grok:** Anleitung zum Kopieren in [`docs/grok-animieren.md`](docs/grok-animieren.md). Grok liefert einen JSON-Block, den „📋 Vorlage einfügen“ übernimmt. LoRAs mit Link, die auf dem Pod fehlen, lassen sich mit einem Tipp über die Modelle-Seite nachladen.
- Workflow: `workflows/WAN22_I2V.json`, Builder: `lib/builders/wan.ts`. Gerechnet wird auf dem Video-Pod; der braucht VideoHelperSuite (Setup „video“ oder „alles“).

### 6f. Bild animieren mit MiniMax H3 (Image-to-Video, Motion-LoRAs)

Oben auf der Seite **Bild animieren** steht ein Umschalter **WAN 2.2 | MiniMax H3**. Die zuletzt gewählte Engine bleibt gemerkt, darunter steht je Engine „bereit“ oder „fehlt: …“. Wan bleibt, wie es war. Die H3-Seite hat ein eigenes Formular:

- **Workflow:** der bestehende H3-Export (`workflows/MiniMaxH3WF.json`) im Director-Modus **I2VA** – das Startbild ist das erste Frame (Timeline-Slot 0). Dazu der LoRA-Stack und vor dem Guider die Node `MiniMaxH3SigmaShift`. Code: `lib/animateH3.ts`, `lib/builders/h3.ts` (Feld `sigmaShift`), `lib/server/animateH3.ts`.
- **Modell:** `10Eros_Max_h3_8stepTURBO_beta7_int8HQ` (Turbo eingebaut, keine Turbo-LoRA), 8 Schritte, Sigma-Shift 6/4, euler/simple, ohne CFG. Alle Werte lassen sich im Formular ändern; die Modellseite von beta7 nennt als Start 12/3.
- **Auflösung:** aus dem Startbild, kurze Seite 768, beide Seiten durch 32 teilbar. Dauer 2–15 s, 24 fps, mit Ton. Die Clips liegen unter `animieren/<Datum>/`.
- **Presets:** ein Tipp setzt LoRA, Stärke und Trigger – je eins für Slop Twerk, Ass Jiggle, Breast Play & Jiggle, Messy Blowjob, Throat Time, Icy Ass Spank, Fingering, dazu „Jiggle + Twerk“ und „Blowjob + Throat“ (je 0.7) und „Brüste kneten“ ohne LoRA. Mit Mystic XXX V4 (1.0): „Doggy (vaginal)“, „Missionar POV“, „Vaginal (allgemein)“, „Anal (allgemein)“. Die Werte stehen in `H3A_LORAS` / `H3A_PRESETS`.
- **LoRAs:** angeboten werden nur H3-LoRAs (Ordner `loras/MiniMaxH3/` und Mystic XXX V4), je mit Schalter und Stärke 0–2. Höchstens zehn gleichzeitig, so viele Plätze hat der LoRA-Stack im Workflow.
- **⬇ Modelle laden** (nur H3): fehlende Modelle und die sieben Motion-LoRAs nach `…/MiniMaxH3/`, unter dem Originalnamen. Vorher fragt die App den Pod, was schon da ist, zeigt den freien Speicher und warnt, wenn danach weniger als 20 GB frei bleiben. Wan-Dateien lädt dieser Knopf nicht, und der Wan-Knopf lädt nichts von H3.
- **Workflow gegen den Pod prüfen:** baut den Workflow, vergleicht Node-Klassen, Eingänge und Dateien mit `/object_info` des Video-Pods und bietet das Ergebnis als API-JSON zum Speichern an. Fehlt eine Node, nennt die Seite den Befehl `bash /workspace/setup.sh video`.
- **1080p und GIF:** Unter „Einstellungen“ gibt es die Auflösung **768 / 1080p** und den Schalter **Zusätzlich als GIF** (Größe „klein, 512 px“ als Standard oder „voll“ wie das Video). 1080p rechnet den Clip weiter in 768 und hängt im selben Job den Hochskalier-Durchgang von „In HD neu erstellen“ an (`DaSiWaH3TiledUpscale` + Latent-Upscaler, den „Modelle laden“ mitlädt). Das GIF schreibt VideoHelperSuite aus den fertigen Bildern (24 fps, ohne Ton) neben das MP4. Ein 1080p-GIF wird sehr groß; die Seite zeigt eine grobe Schätzung.
- **Neue Pods:** `pod/setup.sh video` lädt an Video-LoRAs nur noch Mystic XXX V4 und die sieben Motion-LoRAs. Die früheren Setup-LoRAs bleiben als Link unter „Modelle“ nachladbar, falls ein alter Clip sie braucht.

### 7. Server-Modus: App dauerhaft auf eigenem Server (z. B. one.com)

Die App läuft dann **immer** auf deinem Server unter `https://comfy.comfyusel.uk`, auch ohne Pod. Der GPU-Pod rechnet nur und meldet sich beim Start selbst an. Fertige Bilder und Videos werden **automatisch auf den Server kopiert**. Galerie, Favoriten, ZIP und Löschen funktionieren deshalb auch, wenn gerade kein Pod läuft. „Modelle laden“ wird an den Pod weitergereicht.

```
Handy ──► comfy.comfyusel.uk ──► Server (App, Galerie, Bots)
                                    │  Pod meldet sich an (POD_SECRET)
                                    ▼
                    Pod-Gateway (prüft POD_SECRET) ──► ComfyUI / Pod-App
```

**1. Auf dem Server** (Ubuntu 24.04, als root):

```bash
curl -fsSL -H "Authorization: Bearer DEIN_GH_TOKEN" -H "Accept: application/vnd.github.raw" "https://api.github.com/repos/unitedchildrenafrica/Comfyui/contents/server/setup-server.sh?ref=main" -o /root/setup-server.sh && bash /root/setup-server.sh
```

Beim ersten Mal fragt das Skript nach GitHub-Token, App-Passwort und dem bisherigen `CF_TUNNEL_TOKEN` und zeigt das **POD_SECRET** an (bei späteren Updates nur gekürzt; ganz anzeigen: `bash /root/setup-server.sh secret`). Es richtet App und Tunnel als systemd-Dienste ein: Start beim Booten, Neustart bei Absturz, max. 1,5 GB RAM, damit Platz für die Bots bleibt. **Update:** `bash /root/setup-server.sh` erneut ausführen.

**2. Im Vast-Template:**
- **eintragen:** `VPS_URL=https://comfy.comfyusel.uk` und `POD_SECRET=…` (aus Schritt 1)
- **entfernen:** `CF_TUNNEL_TOKEN`. Der Tunnel läuft jetzt auf dem Server. Läuft er zusätzlich noch auf einem Pod, verteilt Cloudflare die Anfragen auf beide.

**3. Pod starten wie gewohnt** (`setup.sh bilder|video|alles`). Statt App-Tunnel startet der Pod dann:
- das **Gateway** (`pod/pod-gateway.mjs`, lässt nur Anfragen mit POD_SECRET durch)
- einen Tunnel mit Zufalls-Adresse
- ein **Lebenszeichen** an den Server, jede Minute

**Zwei Pods gleichzeitig (Bilder + Videos):** Im Server-Modus können mehrere Pods angemeldet sein. Ein Pod mit `setup.sh bilder` macht automatisch die Bilder, der andere (`alles` oder `video`) die Videos – beides läuft parallel. Warteschlange und Galerie zeigen beide Pods, „Modelle laden“ fragt, auf welchen Pod. Unter **Setup → Pods** lässt sich die Rolle auch von Hand festlegen („Nur Bilder“ / „Nur Videos“). Läuft nur ein Pod, macht er beides wie bisher. Zwei Video-Pods: Die normalen Video-Jobs gehen weiter an **einen** (den älteren, oder den unter Setup → Pods festgelegten); der zweite bekommt die Jobs aus **In HD neu erstellen** (siehe unten). Zählt ein neuer Pod Dateinamen wieder ab `00001`, bekommt die Kopie auf dem Server einen eindeutigen Namen – nichts wird überschrieben oder versteckt.

In der App zeigt **Setup → Pods**, welche Pods verbunden sind. Optional geht statt der Zufalls-Adresse ein fester Tunnel für den Pod (siehe unten).

**Feste Pod-Tunnel (kein Warten auf den Gratis-Tunnel, kein „429“):** Im Cloudflare-Dashboard unter **Networking → Tunnels** pro Pod-Platz einen eigenen Tunnel anlegen (nicht den der App!), jeweils mit einer Route **Published application** → Service URL `http://localhost:18189`:

| Tunnel | Adresse | Variablen im Vast-Template |
|---|---|---|
| `gpu-pod` | `gpu.comfyusel.uk` | `CF_GPU_TUNNEL_TOKEN`, `GPU_PUBLIC_URL=https://gpu.comfyusel.uk` |
| `gpu-pod-2` | `gpu2.comfyusel.uk` | `CF_GPU_TUNNEL_TOKEN_2`, `GPU_PUBLIC_URL_2=https://gpu2.comfyusel.uk` |

Alle vier Variablen stehen in **jedem** Pod (ein Template für alle). Beim Start nimmt sich jeder Pod selbst eine freie Adresse: `bilder`-Pods zuerst die zweite, alle anderen zuerst die erste; ist die Wunsch-Adresse schon von einem anderen Pod belegt, die andere. Erwischen zwei Pods trotzdem dieselbe (gleichzeitig gestartet), lässt der Server nur den ersten zu und der zweite wechselt von selbst (`heartbeat.log`: „… benutzt schon ein anderer Pod – wechsle auf …“). Sind alle festen Adressen belegt, gibt es wie bisher die Zufalls-Adresse. Kommt eine feste Adresse gar nicht zustande (Tunnel ohne Route auf `http://localhost:18189`, falscher Token – `heartbeat.log`: „… ist von außen nicht erreichbar“), wechselt der Pod nach etwa 3 Minuten von selbst auf den nächsten Platz bzw. die Zufalls-Adresse („… kommt nicht zustande – wechsle auf …“); Ursache steht in `/workspace/logs/tunnel.log`. Weitere Plätze gehen mit `_3` und `_4`. Wird ein Pod gelöscht, ist seine Adresse nach spätestens 90 s wieder frei.

Logs auf dem Server: `journalctl -u pod-frontend -f`. Auf dem Pod: `/workspace/logs/gateway.log`, `heartbeat.log`.

---

### Auto-Löschen: Pod löscht sich nach 3 h ohne Job

Auf jedem Vast-Pod läuft `pod/idle-watch.mjs` (startet mit `start-frontend.sh`, Log: `/workspace/logs/idle-watch.log`). Hat der Pod **3 Stunden lang nichts generiert**, zerstört er sich selbst über die Vast-API und kostet danach nichts mehr. Die Bilder und Videos liegen dann längst auf dem Server.

- „Nichts generiert“: ComfyUI-Warteschlange leer, kein Job fertig geworden, kein `setup.sh` und kein Modell-Download der App läuft. Jeder neue Job setzt die Uhr zurück. Ein frischer Pod, der nie benutzt wird, wird 3 h nach dem Start gelöscht.
- 15 Minuten vorher kommt eine Warnung per Discord (falls `DISCORD_WEBHOOK_URL` gesetzt ist). Unter **Setup → Pods** steht, wann gelöscht wird. Etwas generieren, dann bleibt der Pod an.
- Genutzt wird der eingeschränkte Schlüssel, den Vast in jeden Pod legt (`CONTAINER_ID`, `CONTAINER_API_KEY`). Er darf nur diesen einen Pod starten, stoppen oder löschen. Auf RunPod passiert nichts.
- Andere Zeit: `IDLE_DELETE_HOURS=5` im Pod-Template. Aus: `IDLE_DELETE_HOURS=0`.

## Release / Deployment

Jeder Push auf `main` startet `.github/workflows/release.yml`: Typecheck, Tests, `next build` (standalone) → `pod-frontend.tar.gz` im Release **`latest`** (wird jedes Mal ersetzt). Manuell starten geht über **Actions → Release → Run workflow**. Auf dem Pod wird nichts gebaut.

App auf einem laufenden Pod aktualisieren: `bash /workspace/start-frontend.sh` erneut ausführen.

---

## Lokale Entwicklung (ohne Pod)

```bash
npm install
npm run mock          # ComfyUI-Attrappe auf :8188 (Queue, Fortschritt, WebSocket, Galerie)
APP_PASSWORD=test DATA_DIR=./data npm run dev
npm test              # Builder- und Parser-Tests
```

---

## Aufbau

```
lib/builders/       wai.ts, anima.ts, h3.ts: reine Funktionen Settings → API-Workflow
lib/batch.ts        Batch-Prompt-Parser (positive:/negative:/name:, Blöcke mit ---)
lib/h3prompt.ts     H3-Prompt-Blöcke bauen/zerlegen, Dialog-Prüfhilfe
lib/server/         ComfyUI-Client, WebSocket→SSE-Hub, Datenablage, Job-Einreihung
app/api/            Route Handlers (Proxy zu ComfyUI, der Browser spricht nie direkt mit ComfyUI)
app/{bild,video,queue,galerie,einstellungen}   Seiten
proxy.ts            Login-Schutz aller Seiten und API-Routen
workflows/          API-Exporte (Templates)
pod/start-frontend.sh
```

### Video-Clips automatisch benennen

Steht in der **ersten Zeile** des eingefügten Prompts z. B. `Clip 35`, wird daraus der Dateiname (`video/<Datum>/Clip_35_00001.mp4`, bei erneutem Rendern `_00002` …) und der Name in der Galerie. Die Zeile gehört nicht zum Prompt. Erkannt werden `Clip 35`, `Clip #35`, `Szene 3`, `Shot 12`, `Name: …`, auch mit Markdown (`**Clip 35**`) oder im Code-Block, und jede kurze Zeile direkt über den Blöcken. Ohne solche Zeile bleibt es beim Namen nach Uhrzeit. Das Feld „Clip-Name“ lässt sich auch von Hand setzen, „+1“ zählt die Nummer hoch.

Anweisung für Claude, z. B.: *„Schreib in die allererste Zeile nur `Clip <Nummer>`, danach eine Leerzeile und dann den Prompt mit den Blöcken.“*

### Video-Batch

Im Video-Formular unter Prompt **„Batch“** wählen – oder einfach mehrere Prompts auf einmal einfügen, dann schaltet die App selbst um. Getrennt wird an Zeilen mit `---` oder vor jeder Zeile wie `Clip 35`. Einleitungssätze von Claude ohne Prompt werden übersprungen (und angezeigt), kaputte Abschnitte vor dem Start gemeldet. Alle Clips teilen Einstellungen, Referenzen und LoRAs. Jeder Clip wird ein eigener Job und **sofort serverseitig** eingereiht – der Pod arbeitet den Batch auch bei gesperrtem Handy ab. Fortschritt „x / y fertig“ mit Abbrechen wie beim Bild-Batch. Der Wecker klingelt erst, wenn der letzte Clip des Batches fertig ist.

### Ref-Bibliothek (mehr als 9 Referenzen verwalten)

Im Video-Formular unter **Referenzen** gibt es oben den Schalter **Ref-Tabs | Bibliothek**. Die Ref-Tabs und ihre Gruppen bleiben, wie sie sind. Die Bibliothek ist ein zweiter Topf daneben: beliebig viele Bilder, Videos und Audios (bis 1000), jedes mit **Namen** und **Ordner** (z. B. „Charaktere“, „Settings“, eigene Ordner per „+ Ordner“, auch Unterordner). Sie liegt auf dem Server (`ref-library.json`), ist also auf Handy und iPad gleich.

**Ganze Ordner hochladen:** „📁 Ganzer Ordner“ nimmt einen Ordner samt Unterordnern, z. B. `Love Island/Settings/…` und `Love Island/Charakter/Elsa/…`. Die Unterordner werden Ordner der Bibliothek zum Durchklicken (Pfad oben: *Bibliothek › Love Island › Charakter › Elsa*, Ordner-Kacheln mit Vorschaubild und Anzahl, „Alle N zeigen“ klappt alles darunter auf). Der Name einer Referenz ist der Dateiname; gibt es ihn mehrfach (jede Figur hat ein `front.png`), kommt der Ordner davor („Elsa front“, „Rapunzel front“). Denselben Ordner nochmal hochladen holt nur neue Dateien nach, `.DS_Store`, Textdateien usw. werden übersprungen. Wo sich kein Ordner wählen lässt (iPhone vor iOS 18.4): den Ordner in „Dateien“ komprimieren und über „🗜 Ordner als ZIP“ hochladen – entpackt wird im Browser. Ein Ordner lässt sich umbenennen (✎) und samt Inhalt aus der Bibliothek nehmen (🗑).

MiniMax H3 nimmt pro Clip weiterhin höchstens **9 Bilder, 3 Videos, 3 Audios** (12 Dateien). Darum wählt man pro Prompt aus:

- **Antippen:** Kachel antippen = für diesen Prompt wählen. Oben steht die Auswahl mit Nummer (`<Picture 1>` …), dort lässt sie sich umsortieren. Beim 10. Bild kommt ein Hinweis.
- **Im Prompt mit Namen:** Statt `<Picture 2>` geht auch `<Mia Uniform>`. Die Referenz kommt dann automatisch dazu, die App setzt vor dem Start die richtige Nummer ein („Prompt prüfen“ zeigt das Ergebnis). Groß/Klein, Leerzeichen, `_` und `-` sind egal.
- **Pro Clip eine Zeile** (für Batches, über oder unter der `Clip`-Zeile): `Refs: Mia Uniform, Strand Abend` – genau diese, in dieser Reihenfolge. `Refs: keine` = ohne. Fehlt die Zeile, gilt die angetippte Auswahl. Eine `Refs:`-Zeile nimmt immer die Bibliothek, eine `Ref-Tab 3`-Zeile immer den Tab – beides im selben Batch geht, nur nicht im selben Clip.

Tippfehler in der `Refs:`-Zeile stoppen den Clip vor dem Start („gibt es nicht … ähnlich: …“). **📋 Anleitung für Claude** kopiert die Regeln plus alle Namen nach Ordnern (mit der optionalen „Beschreibung für Claude“ je Referenz), damit Claude die `Refs:`-Zeilen gleich richtig schreibt – Schritt für Schritt in [`docs/claude-ref-bibliothek.md`](docs/claude-ref-bibliothek.md). **⬇ Bibliothek als ZIP** lädt alles sortiert nach Ordnern herunter (`Bibliothek/<Ordner>/<Name>`), im Gesamt-ZIP der Refs ist sie auch drin. **↧ Refs aus den Tabs holen** kopiert die Dateien der Ref-Tabs in die Bibliothek (Ordner nach Tab-Name), die Tabs bleiben unverändert.

Namen müssen eindeutig sein; `Picture 1`, `Subject 2` usw. sind gesperrt, weil H3 sie selbst benutzt. Im gespeicherten Job stehen immer die fertigen Referenzen – „Einstellungen übernehmen“ aus der Galerie lädt sie in die Ref-Ansicht (Tabs).

### MiniMax H3: Bilder (Thumbnails)

Im Video-Formular oben unter **Ausgabe** auf **📸 Bild** stellen. Refs, Ref-Tabs, Prompt-Blöcke, LoRAs und Batch bleiben wie beim Video – ein Clip-Batch lässt sich also direkt als Thumbnail-Batch nehmen. H3 rechnet nur den kürzesten Take (0,1 s, auf das Frame-Raster gerundet), davon wird der erste Frame als PNG nach `thumbnail/<Datum>/<Clip-Name>` gespeichert. RIFE, Ton und Videodatei fallen weg.

Der Bild-Modus hat eine **eigene Auflösung**, Standard **nativ 1080p** (1920×1088 – 1080 ist kein Vielfaches von 32), dazu Knöpfe für 9:16, 4:3, 1:1 und Custom. Die Video-Auflösung bleibt davon unberührt. Kein Hochskalieren. In der Galerie öffnet „Einstellungen übernehmen“ wieder das Video-Formular im Bild-Modus.

(Das offizielle MiniMax-H3-Image wurde ausprobiert und wieder entfernt – die Bilder aus dem Video-Take sahen besser aus.)

### In HD neu erstellen (MiniMax H3)

**Galerie → Verwalten → Clips antippen → HD.** Ein Dialog zeigt je Clip alte → neue Größe und fragt nach Auflösung, Weg und (bei mehreren Video-Pods) dem Pod; erst der Knopf unten reiht die Jobs ein. Die Ergebnisse landen in `hd/<Datum>/<Clip-Name>` und erscheinen **nur** im Galerie-Bereich **HD** – „Alle“ und „Videos“ blenden sie aus. Bilder, Wan-Clips und HD-Fassungen selbst werden ausgelassen.

- **Auflösung** = kurze Kante (Standard 1088 = „1080p“, dazu 960 und 864), Seitenverhältnis bleibt, alles im 32er-Raster: 1344×768 → 1920×1088, 768×1344 → 1088×1920, 1024×768 → 1440×1088.
- **Weg „Gleicher Clip, hochskaliert“ (Standard):** Der Clip wird mit gleichem Seed in der **Original-Auflösung** noch einmal gerechnet (nur so kommt derselbe Clip heraus) und im selben Job von der DaSiWa-Node *MiniMaxH3 Enhanced Upscale* (`DaSiWaH3TiledUpscale`) im Latent hochskaliert und mit einem Schritt (Denoise 0,2) nachgeschärft; der Ton bleibt unverändert. Dafür lädt `setup.sh` den gelernten Latent-Upscaler (364 MB) nach `models/latent_upscale_models`. Fehlt er, wird nur interpoliert (der Dialog warnt und bietet „Upscaler laden“ an); fehlt die Node, ist der Weg gesperrt.
- **Weg „Neu in voller Auflösung“:** gleicher Seed direkt in der hohen Auflösung. Das ergibt einen **anderen Take** – der Seed gilt nur für eine Auflösung – und dauert deutlich länger; H3 ist auf ca. 1 Megapixel trainiert.
- **Pod:** Vorgeschlagen wird ein Video-Pod, der gerade keine normalen Jobs bekommt (der zweite Video-Pod), sonst der Bilder-Pod, wenn er Videos kann, sonst der Video-Pod. Modelle werden wie bei „Gelöschte Sets neu generieren“ auf die Namen des Ziel-Pods umgesetzt, Referenzen aus der Server-Kopie nachgeladen. Fehlt einem Clip dort ein Modell oder eine Referenz, wird nur er ausgelassen.

### Batch auf beide Pods verteilen

Im Server-Modus mit zwei (oder mehr) passenden Pods erscheint im **Batch**-Modus von Bild und Video der Schalter **„Auf beide Pods verteilen“** (die Wahl wird je Seite gemerkt). Normalerweise laufen alle Bilder auf dem Bild-Pod und alle Videos auf dem Video-Pod; mit dem Schalter geht jeder Job des Batches an den Pod mit der **kürzeren Schlange** (schon wartende Jobs zählen mit) – bei zwei freien Pods also abwechselnd, jeder bekommt die Hälfte.

- **Passend** ist ein Pod, der verbunden ist, für die Aufgabe eingerichtet wurde (`alles`, bzw. `bilder` für Bilder / `video` für Videos) und unter Setup → Pods nicht von Hand auf die andere Aufgabe festgelegt ist.
- Vor dem Start prüft der Server **je Pod** die Modelle und LoRAs des Batches und lädt bei Videos die Referenzen hoch. Fehlt einem Pod etwas oder antwortet er nicht, bekommt er nichts und der andere übernimmt alles – die Meldung nach dem Abschicken nennt den Grund („pod-b hat nichts bekommen: Modell fehlt …“). Kann keiner, startet gar nichts.
- **Schon vor dem Start** steht unter dem eingeschalteten Schalter je Pod, ob er bereit ist („✓ pod-a: bereit“) oder was ihm fehlt („✗ pod-b: bekommt nichts – hier fehlt: xyz.safetensors“). Der häufigste Fall: Ein LoRA wurde nur auf einen Pod geladen. Ist der Download-Link gemerkt (alles, was je über „Modelle laden“ kam), lädt der Knopf **„Fehlende Datei auf pod-b laden“** sie direkt dorthin; die Anzeige springt von selbst auf „bereit“, sobald sie da ist. Ohne gemerkten Link: unter Setup → Modelle laden den Link einfügen und bei „Laden auf“ **„Auf beide Pods“** wählen. (`POST /api/generate/check` – reiht nichts ein.)
- Nach dem Abschicken steht da, wer wie viel bekommen hat („Verteilt: 20 auf pod-a · 20 auf pod-b“). Fortschritt, Abbrechen und Galerie funktionieren wie bei jedem Batch – der Batch bleibt einer.
- Einzelne Jobs, „In HD“ und Animationen werden nicht verteilt.
- **Reihenfolge in der Galerie:** Ein Batch steht in der Galerie als Block und in der Reihenfolge seiner Blöcke (letzter oben, erster unten – so, wie ein einzelner Pod ihn erzeugt hätte), auch wenn ein Pod schneller war und die Bilder durcheinander fertig wurden. Der Block steht dort, wo sein jüngstes Bild nach Zeit stünde; alles ohne Batch bleibt nach Zeit sortiert. Gilt für jeden Batch (Bild, Video, HD), die Reihenfolge kommt aus `DATA_DIR/batches`.

### Schnitt: Clips sortieren, kürzen und exportieren

**Galerie → ✂️ Schnitt** (oder Galerie → Verwalten → Videos antippen → ✂️). Ein Schnitt ist eine gespeicherte Liste von Clips; es kann beliebig viele geben (`DATA_DIR/cuts.json`).

- **Live ansehen:** Oben läuft der Schnitt direkt im Browser – ohne Export. Zwei Videoelemente wechseln sich ab (der nächste Clip ist schon geladen), dazu zeigt die Zeile unter dem Player, welcher Clip gerade läuft.
- **Timeline:** Bildstreifen aller Clips, die weiße Linie in der Mitte steht fest und der Streifen läuft darunter durch. **Wischen** = spulen, **Clip antippen** = hinspringen, **lange drücken und ziehen** = verschieben, `−`/`+` = Maßstab. Die Vorschaubilder macht der Server mit `ffmpeg` (`/api/cuts/thumb`).
- **Bearbeiten** (immer der Clip unter der Linie): **Teilen** an der Linie, **Anfang**/**Ende** an die Linie setzen, **Doppeln**, Löschen; unter `⋯` Sekunden genau eintippen oder das Kürzen zurücknehmen („Ganz“).
- **Liste** darunter: derselbe Schnitt als Zeilen – am Griff ⠿ ziehen sortiert ebenfalls, Antippen springt hin.
- **Reihenfolge beim Hinzufügen:** immer nach Clip-Nummer – erst alle „Clip 1“, dann alle „Clip 2“ … (Zahlen als Zahlen, also Clip 2 vor Clip 10; innerhalb eines Clips nach Tagesordner und Durchgang `_00001`, `_00002`). Die Reihenfolge des Antippens spielt keine Rolle. Das gilt auch beim Nachlegen in einen bestehenden Schnitt: Der neue Clip wird **einsortiert**, nicht angehängt – ein weiterer Durchgang von „Clip 3“ landet bei den anderen Clip 3 (auch wenn diese Gruppe von Hand verschoben wurde), ein neuer „Clip 2“ zwischen Clip 1 und Clip 3; die Linie springt zum ersten neuen Clip. **↕ Nach Nummer** stellt die Reihenfolge des ganzen Schnitts wieder her; von Hand verschieben geht danach wie gehabt.
- **Exportieren als „Einzelne Clips“ (Standard):** jeder Clip wird eine eigene Datei – gekürzt wie im Schnitt, durchnummeriert in dessen Reihenfolge (`01_Clip_1_00001.mp4`, `02_…`). Gedacht zum Weiterschneiden, z. B. in CapCut. Ungekürzte Clips werden unverändert kopiert, gekürzte bildgenau neu kodiert (eigene Größe und Bildrate, H.264 CRF 18). Die Dateien liegen in `DATA_DIR/cut-exports/<Schnitt>_Clips_<Zeit>` und **nicht** in der Galerie (dort wären sie Doppelte); unter „Fertige Exporte“: **⬇ ZIP**, jeder Clip einzeln (ansehen/laden), 🗑 löschen, und am Handy **📲 Aufs Handy sichern** (lädt die Clips und öffnet das Teilen-Menü → „Videos sichern“; nur wo der Browser Dateien teilen kann und bis 400 MB). Aufbewahrt werden die letzten 12 Exporte je Schnitt; Schnitt löschen nimmt sie mit.
- **Exportieren als „Ein Video“:** `ffmpeg` setzt alles zu einer MP4 zusammen – dort, wo die App läuft (im Server-Modus auf dem Server, aus den gespiegelten Dateien; ein Pod muss dafür nicht laufen). Harte Schnitte, der Ton kommt aus den Clips. Sind alle Clips ungekürzt und im selben Format, wird nur aneinandergehängt (Sekunden, kein Qualitätsverlust). Sonst wird jeder Clip ins Format des ersten gebracht (Größe mit Rand, Bildrate, H.264 CRF 18, AAC 48 kHz; Clips ohne Ton bekommen Stille) – das dauert je nach Server-CPU; schon gerechnete Abschnitte werden drei Tage wiederverwendet (`DATA_DIR/cut-cache`).
- **In HD:** derselbe Export aus den HD-Fassungen der Clips (siehe „In HD neu erstellen“) – je nach Umschalter als einzelne HD-Clips oder als ein HD-Video. Fehlen welche, öffnet sich der HD-Dialog nur für diese; danach wartet der Server, bis alle vom Pod da sind, und setzt den Schnitt von selbst zusammen – die Seite kann zu sein, und der Auftrag übersteht einen Neustart der App. Geht ein HD-Job verloren (fehlgeschlagen, abgebrochen, Pod gestoppt), meldet der Schnitt das nach ein paar Minuten; noch einmal „In HD“ reiht nur die fehlenden ein. Clips ohne HD-Möglichkeit (Wan-Animationen, fremde Videos) bleiben das Original und werden auf die HD-Größe vergrößert.
- **Ergebnis:** unter „Fertige Exporte“ im Schnitt. Ganze Videos liegen zusätzlich in der Galerie – normale im Ordner `schnitt`, HD-Schnitte unter **HD** (`hd/schnitt`) – und werden dort gelöscht wie jedes andere Video.

`ffmpeg` installiert `server/setup-server.sh` mit. Fehlt es, zeigt die Seite einen Hinweis; Sortieren und Vorschau gehen trotzdem.

### MiniMax H3: Wie Prompt und Referenzen übergeben werden

Ermittelt aus dem Quellcode von `ComfyUI-DaSiWa-Nodes` (`nodes/nodes_minimax_h3_director.py`):

- Der Director liest den Prompt aus `builder_state`. Ist der leer, nimmt er `timeline_data.resolved_prompt` (im Export das leere Gerüst), das `prompt`-Widget allein würde **ignoriert**. Die App setzt deshalb `builder_state` mit `prompt_mode: "simple"` und dem fertigen Text, dazu `resolved_prompt` und `prompt`.
- Referenzen stehen in `timeline_data.items` als `{type: "image"|"audio", value: "<Datei im input-Ordner>", slot, order, enabled}`. Upload per `/upload/image` (auch für Audio). Nummeriert wird nach Typ, dann nach Reihenfolge, daraus ergeben sich `<Picture 1>`, `<Audio 1>` … für den Prompt. FL2VA: slot 0 = erstes, slot 1 = letztes Bild.
- Grenzen laut Node: 9 Bilder, 3 Audios, Audio braucht ein Bild, Audio gesamt höchstens 15 s.
- **Audio automatisch kürzen:** Jede Audio-Referenz (auch Videos im Modus „nur Ton“) wird beim Start des Jobs auf **4,5 s** gekürzt (`trim_end` = Start + 4,5 s) – in Ref-Tabs, Bibliothek und Batch. So passen immer drei Stimmen in die 15 s. Ein eigenes, früheres „Ende“ bleibt; abschalten unter **Referenzen → Audio automatisch auf 4,5 s kürzen**. Ein Ende hinter der Datei ist unkritisch (der Director nimmt, was da ist); Dateien unter 2 s lehnt er weiterhin ab.

## Offen / noch gegen einen echten Pod zu prüfen

- [ ] Alles einmal am echten Pod durchtesten (bisher nur gegen die Attrappe `dev/mock-comfy.mjs` gelaufen)
- [ ] Anima: Welche Shift-Node richtig ist (`ModelSamplingAuraFlow` wird bevorzugt, sonst `ModelSamplingSD3`). Ergebnis in `lib/builders/anima.ts` notieren
- [ ] H3: Testlauf ohne und mit Refs; prüfen, ob `width`/`height` gegen `timeline_data.resolution` gewinnen
- [ ] H3 Bild-Modus: VRAM/Zeit bei 1080p auf der 4090
- [x] In HD neu erstellen: läuft auf dem ersten und dem zweiten Pod (vom Nutzer bestätigt)
- [ ] Schnitt: erster Export und erster HD-Schnitt auf dem echten Server (bisher gegen die Attrappe und mit lokalem ffmpeg getestet) – Dauer des Neu-Kodierens bei 1080p auf der Server-CPU, Ton/Übergänge im fertigen Video, Ziehen am iPhone
- [ ] „Auf beide Pods verteilen“ mit zwei echten Pods (bisher mit zwei Attrappen im Server-Modus getestet): gleiche Modelle/LoRAs auf beiden, Tempo, wenn ein Pod nebenbei Videos rechnet
- [ ] Schnitt, einzelne Clips: am iPhone prüfen – „📲 Aufs Handy sichern“ (Teilen-Menü mit mehreren Videos, Speicherbedarf bei vielen Clips) und der ZIP-Download; Export einzelner Clips im Server-Modus (bisher im Pod-Modus gegen die Attrappe getestet)
- [ ] Schnitt live: am iPhone prüfen – läuft der Ton über die Clip-Grenzen weiter (iOS erlaubt Ton je Videoelement erst nach einem Tippen; sonst hält die Wiedergabe an der Grenze einmal an), Wischen/lange Drücken in der Timeline, Ladezeit der Vorschaubilder bei langen Schnitten
- [ ] H3: lightx2v-Turbo-LoRAs (4/8 Schritte), Video-VAE `int8_convrot` (Tempo, Bildqualität) und „Referenzbilder in voller Auflösung“ (VRAM, Zeit)
- [ ] Anima Turbo v1.2: erstes Bild (8 Schritte, CFG 1)
- [ ] Ref-Bibliothek: erster Clip mit `Refs:`-Zeile und `<Name>`-Tags auf dem Pod
- [ ] Ref-Bibliothek: Ordner-Upload am iPhone/iPad (Ordner-Picker und ZIP aus „Dateien“), großer Ordner mit 100+ Bildern
- [ ] Animieren (Wan 2.2): erster Lauf auf dem Pod – Modelle laden, Dauer pro Clip bei 480p/720p, GIF-Größe
- [ ] Animieren: Lightning 1022 + NAG auf dem Pod testen (Bewegung, Mund, Zeit pro Clip)
- [ ] Animieren mit MiniMax H3: erster Lauf auf dem Pod – „Workflow prüfen“, 5-s-Testclip, Shift 6/4 gegen 12/3, Stärken der Motion-LoRAs auf 10Eros
- [ ] Phase 2: ADetailer (FaceDetailer), Continuity-Fortsetzung, Benachrichtigung bei fertigem Batch
