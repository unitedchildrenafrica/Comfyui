# Stand

Branch `studio`. Reihenfolge aus dem Nachtauftrag.

| Etappe | Stand |
|---|---|
| 1 Bestandsaufnahme | fertig (`ARCHITEKTUR.md`) |
| 2 Figuren | fertig |
| 3 Reel-Maker | fertig, nur gegen die Attrappe gelaufen |
| 5 Reels-Galerie | fertig |
| 4 Personentausch | offen |
| 6 Posts und ZIP | offen |
| 7 Kalender | offen |
| 8 Auswertung (CSV) | offen |

## Lokal ausprobieren

```bash
MOCK_LORAS="krea2_jade_mori.safetensors,look_candid.safetensors,inline-skin-lora-krea-2-raw.safetensors,h3_realism_people.safetensors,h3_realism_slider.safetensors" MOCK_H3_BOTH=1 MOCK_OUTPUT_DIR=./data/out npm run mock
```

```bash
APP_PASSWORD=test DATA_DIR=./data OUTPUT_DIR=./data/out npm run dev
```

## Am echten Pod noch zu prüfen

- Startbild mit den drei LoRAs je Figur
- `REF2VA` mit Kamera-Referenz und `I2VA` ohne. Schritte, Sampler und Planer sind die H3-Standardwerte des Portals (10, euler, normal), weil `tank.py` und `h3_wf.json` hier nicht vorlagen
- Dateinamen der LoRAs von Raven und Blair (`krea2_raven_vale`, `krea2_blair_sterling` sind aus `krea2_jade_mori` abgeleitet)
