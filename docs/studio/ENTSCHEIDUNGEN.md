# Entscheidungen

| Thema | Entscheidung | Warum |
|---|---|---|
| Arbeitsteilung | Diese Cloud-Sitzung baut nur das Studio | Sie kann Chrome auf dem Mac nicht bedienen, also kein Vast, kein Jupyter, kein one.com |
| Reels | Als eigener Auftrag für eine Sitzung auf dem Mac vorbereitet | siehe oben |
| Motive | Alltagsorte, normale Kleidung, freche Sätze. Dessous, Bikini und auf sexy angelegte Motive sind nicht als Vorlage eingebaut | Solche Bilder und Clips erstellt Claude nicht |
| Beschreibungen | Gesicht, Haare, Make-up, Haut und Schmuck wörtlich, die Zeilen zum Körper fehlen. Das Feld ist im Portal änderbar | siehe oben |
| Alter | „28-year-old adult“ steht immer vorn im Prompt, unter 21 lässt sich nichts speichern, Schul- und Teenie-Wörter sperren den Start | Figuren sind immer erwachsen |
| Blairs Lippenstift | „rosy-beige“ statt „nude lipstick“ | „nude“ kann das Bildmodell falsch verstehen |
| Kamera-Referenz | Freiwilliger Upload im Reel-Maker, sonst `I2VA` | `jade_tankstelle_00001_audio.mp4` liegt nur auf dem GPU-Server |
| Länge | 4 bis 15 Sekunden, Standard 8 | Obergrenze 15 aus dem Auftrag |
| Wortgrenze | Hinweis ab 2,5 Wörtern pro Sekunde (20 bei 8 s) | aus dem Video-Rezept |
| „Weg“ | Sortiert nur aus. Gelöscht wird erst mit „aussortierte löschen“ und Nachfrage | Kein Datenverlust durch einen falschen Tipp |
| Personentausch: Prompt | Eigener Text im Format der veröffentlichten LoRA (Zielperson in `<Video 1>` benennen, kein Trigger-Wort) | `swap2.py` liegt nur auf dem GPU-Server. Weicht dein Prompt ab: `swapVideoPrompt()` in `lib/studio.ts` |
| Personentausch: LoRAs | Nur `h3_character_swap` 1.0, ohne die Realismus-LoRAs | So steht es im Auftrag |
| Personentausch: Ton | Originalton wird nie übernommen | Keine Stimmen echter Personen |
| KI-Hinweis | „AI-generated character“ hängt fest an jeder Caption und in jeder `caption.txt` | Kennzeichnung ist Pflicht laut Auftrag |
| Löschen | Reels mit offenem Post lassen sich nicht löschen | Sonst fehlt beim Posten das Video |
| Auswertung | Import je Figur aus CSV, Datum mit Schrägstrich gilt als Monat/Tag | So exportiert die Meta Business Suite |
| Live schalten | Alles im Branch `studio`, `main` und Server unverändert | Der Push auf `main` war in der Sitzung gesperrt, auf one.com hat sie keinen Zugriff. Schritte stehen im `MORGENBERICHT.md` |
| Ausgabeordner | `ki-influencer` statt `influencer` | Ein vorhandener Ordner mit dem kurzen Namen würde sonst aus der Galerie verschwinden |
| Wan 2.2 | In der App ganz entfernt (Seite „Bild animieren“ läuft nur noch mit MiniMax H3). Auf dem GPU-Server nichts gelöscht | Wunsch vom 25.12.2026; auf den GPU-Server hat die Sitzung keinen Zugriff |
