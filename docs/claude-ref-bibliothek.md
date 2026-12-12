# Anleitung für den Claude-Chat: Ref-Bibliothek

Damit dein Claude-Chat die Prompts gleich mit den richtigen Referenzen schreibt, braucht er zwei Dinge: die Regeln (wie Referenzen angegeben werden) und die aktuelle Liste deiner Namen. Beides kopiert die App in einem Stück.

## So gehst du vor

0. **Referenzen hochladen.** Am schnellsten als ganzer Ordner: **📁 Ganzer Ordner** (oder **🗜 Ordner als ZIP**) – Unterordner wie `Love Island/Charakter/Elsa` werden Ordner in der Bibliothek, der Dateiname wird der Name.
1. **Referenzen benennen und beschreiben.** In der App: **Video → Referenzen → Bibliothek**, an einer Kachel auf ✎ tippen. Der **Name** ist das, was Claude in den Prompt schreibt (z. B. „Mia Uniform“). Die **Beschreibung für Claude** sagt in einem Halbsatz, was zu sehen ist („blonde Frau, Schuluniform, Ganzkörper von vorne“). Claude sieht deine Bilder nicht – ohne Beschreibung kennt er nur den Namen.
2. **📋 Anleitung für Claude** antippen (unter der Bibliothek). Kopiert wird die Anleitung unten plus deine aktuelle Namensliste.
3. Bei Claude einfügen: am besten in einem **Projekt** als Projektanweisung, sonst als erste Nachricht im Chat – zusätzlich zu deinen bisherigen Prompt-Regeln, die bleiben gültig.
4. Wie gewohnt Clips bestellen, z. B. „Clip 12–15: Mia in Uniform am Strand, abends“. Claude schreibt über jeden Clip die Zeile `Refs: …` und im Text die Namen in spitzen Klammern.
5. Die ganze Antwort in der App einfügen (Video → Prompt). Die App erkennt die Clips, holt pro Clip die genannten Referenzen und setzt die richtigen Nummern ein. „Prompt prüfen“ zeigt das Ergebnis. Der Schalter Ref-Tabs/Bibliothek ist dabei egal: Eine `Refs:`-Zeile nimmt immer die Bibliothek.
6. **Neue Referenzen dazugekommen?** Nochmal „📋 Anleitung für Claude“ und in den Chat einfügen – die neue Liste ersetzt die alte.

Tipps:

- Namen kurz und sprechend: Figur + Merkmal („Mia Uniform“, „Mia Bikini“), Ort + Stimmung („Strand Abend“). Ähnliche Namen wie „Mia 1“/„Mia 2“ verwechselt Claude leichter.
- Schreibt Claude einen Namen falsch, stoppt die App den Clip vor dem Start und schlägt den richtigen vor.
- H3 nimmt pro Clip höchstens 9 Bilder. Brauchst du mehr Ansichten einer Figur, hilft ein Bild mit mehreren Ansichten nebeneinander (Reference Sheet) – das zählt als ein Bild. Schreib das in die Beschreibung („Sheet: vorne, Seite, hinten“).

---

## Anleitung für Claude (kopieren)

Die App hängt unten automatisch deine Namensliste an. Zum Nachlesen hier der feste Teil:

```text
ANLEITUNG: Referenzen aus meiner Ref-Bibliothek

Ich erzeuge Videos mit MiniMax H3 über meine eigene App. Dort liegt eine Ref-Bibliothek: Bilder, Videos und Audios, jedes mit einem festen Namen. Die Liste steht ganz unten. Deine bisherigen Regeln für den Prompt (Blöcke, Dialog-Format usw.) gelten unverändert. Neu ist nur, wie du Referenzen angibst.

SO GIBST DU REFERENZEN AN
1. Direkt unter die Zeile "Clip <Nummer>" gehört bei jedem Clip eine Zeile
   Refs: Name 1, Name 2, Name 3
   mit allen Referenzen, die dieser Clip braucht, durch Komma getrennt. Braucht ein Clip keine, schreib "Refs: keine". Die Zeile fehlt nie. Nur wenn ich für einen Clip ausdrücklich einen Ref-Tab nenne, steht dort stattdessen "Ref-Tab <Nummer>" und im Prompt wie früher <Picture 1> usw. – nie beides im selben Clip.
2. Im Prompt-Text nennst du eine Referenz mit ihrem Namen in spitzen Klammern, z. B. <Mia Uniform>. Schreib nicht <Picture 1>, <Video 1> oder <Audio 1>: Die App rechnet die Namen selbst in diese Nummern um.
3. Jede Referenz aus der Refs-Zeile kommt im Prompt mindestens einmal als <Name> vor, damit das Modell weiß, wofür sie da ist. Umgekehrt steht jeder <Name> aus dem Prompt auch in der Refs-Zeile.
4. <Subject 1>, (S1), <d>...</d> und alle anderen Tags bleiben, wie du sie kennst.
5. Optional darunter eine Zeile "Dauer 8" (Sekunden, 2 bis 15), wenn der Clip eine eigene Länge braucht.

GRENZEN PRO CLIP
- Höchstens 9 Bilder, 3 Videos und 3 Audios, zusammen höchstens 12 Dateien.
- Ein Audio braucht mindestens ein Bild im selben Clip.
- Nimm nur, was im Clip wirklich zu sehen oder zu hören ist. Die Bibliothek ist viel größer als ein Clip.

NAMEN
- Schreib die Namen genau wie in der Liste. Erfinde keine neuen und wandle keine ab: Ein unbekannter Name stoppt den Clip.
- Du siehst die Dateien nicht. Was eine Referenz zeigt, steht in der Liste hinter dem Gedankenstrich. Fehlt die Beschreibung und der Name reicht dir nicht, frag mich, statt zu raten.
- Fehlt für eine Szene eine passende Referenz, sag es mir in einem Satz vor dem ersten Clip und schreib den Clip ohne sie.
- Die Überschriften in der Liste (Charaktere, Settings, auch mit Unterordnern wie "Serie / Charakter / Elsa") sind nur Ordner und gehören nicht zum Namen. Sie sagen dir aber, wozu eine Referenz gehört. "(Video)" und "(Audio)" hinter einem Namen gehören auch nicht dazu.

MEHRERE CLIPS
Schreib die Clips nacheinander in einen Code-Block. Jeder beginnt mit seiner Zeile "Clip <Nummer>", zwischen zwei Clips steht eine Zeile mit ---.

BEISPIEL (zeigt nur die Schreibweise der Referenzen, den Rest schreibst du wie gewohnt)
Clip 12
Refs: Mia Uniform, Strand Abend
Dauer 8

subject_definitions:
<Subject 1> is the woman from <Mia Uniform>.

summary:
<Subject 1> walks along the beach from <Strand Abend> at sunset.
(... die übrigen Blöcke ...)
```

So sieht die angehängte Liste aus:

```text
MEINE REF-BIBLIOTHEK (ersetzt jede ältere Liste)

Charaktere:
- Lena Kleid — brünette Frau, rotes Sommerkleid
- Mia Bikini — blonde Frau, schwarzer Bikini
- Mia Uniform — blonde Frau, Schuluniform, Ganzkörper von vorne

Settings:
- Strand Abend — leerer Sandstrand bei Sonnenuntergang

Stimmen:
- Mia Stimme (Audio) — ruhige, helle Frauenstimme
```
