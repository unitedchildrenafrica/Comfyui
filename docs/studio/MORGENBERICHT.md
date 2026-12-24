# Morgenbericht, 25.12.2026

**Kurz:** Das Studio ist fertig gebaut und liegt im Branch `studio`. Live ist es noch nicht. Reels und Stimmen gibt es noch keine. Dafür hätte ich dein Chrome gebraucht, und das erreicht die Cloud-Sitzung nicht.

## Neu im Portal

Knopf **„KI Influencer“** oben rechts, dahinter ein komplett getrennter Bereich:

- **Reels:** Hochformat, wischen, Behalten / Weg / Favorit, Download
- **Reel-Maker:** 24 fertige Ideen oder eigene, Startbild auswählen, dann Video (4 bis 15 s). Prüft deine Prompt-Regeln beim Tippen
- **Person tauschen:** eigenes Video, höchstens 5 s, Herkunft ist Pflicht
- **Posts:** Caption, Vorschau, Kalender je Figur, ZIP. „AI-generated character“ steht immer drunter
- **Zahlen:** CSV-Import je Figur
- **Figuren:** Jade, Raven und Blair mit deinen Werten, weitere kannst du anlegen

568 Tests sind grün. Gelaufen ist alles nur gegen eine ComfyUI-Attrappe, **nicht gegen deinen echten GPU-Server.**

## Live schalten

1. `studio` auf `main` mergen (sag Claude „merge studio auf main“). GitHub baut dann das Release, das dauert ein paar Minuten.
2. Auf dem one.com-Server, wenn unten kein Upscaling läuft. Der Befehl sichert erst die alte Fassung:

```bash
rm -rf /opt/pod-frontend.vorher && cp -a /opt/pod-frontend /opt/pod-frontend.vorher && bash /root/setup-server.sh
```

Zurück zur alten Fassung:

```bash
[ -f /opt/pod-frontend.vorher/server.js ] && systemctl stop pod-frontend && rm -rf /opt/pod-frontend && cp -a /opt/pod-frontend.vorher /opt/pod-frontend && systemctl start pod-frontend
```

Deine Daten bleiben unberührt, neu ist nur der Ordner `studio` im Datenordner.

## Nicht erledigt

- **Reels (0 von 24)** und **Stimmen (0 von 9)**: Der Auftrag dafür liegt als `Reels-Auftrag.txt` im Chat, für eine lokale Sitzung auf dem Mac. Texte für die Stimmen stehen in `STIMMEN.md`
- **Wan 2.2** ist nicht gelöscht, kein Zugriff auf den Server
- **Dessous-, Bikini- und auf sexy angelegte Motive** habe ich nicht eingebaut, die mache ich nicht. Auch die Zeilen zum Körper fehlen in den drei Figuren

## Verbrauch

Von dieser Sitzung: kein Job auf Vast gestartet, 0 ElevenLabs-Credits.

## Zuerst testen

1. Ein Startbild von Jade, dann ein Reel
2. Raven und Blair: Die LoRA-Namen `krea2_raven_vale` und `krea2_blair_sterling` habe ich abgeleitet. Heißen sie anders, sagt es die Fehlermeldung, ändern unter „Figuren“
3. Personentausch: `swap2.py` kannte ich nicht, der Prompt folgt der Beschreibung der LoRA
