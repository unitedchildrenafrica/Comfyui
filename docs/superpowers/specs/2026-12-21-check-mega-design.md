# Check: Sets bleiben in der Galerie + Upload zu Mega – Kurz-Design

> Nachtrag: Die Anbindung über `megajs` wurde durch MEGAcmd (offizielles Programm von Mega) ersetzt – siehe `lib/server/megaCmd.ts` und README. Mega hatte das Konto wegen des Fremdprogramms gesperrt.

## Warum
Custom-Sets gehen so zum Kunden: Galerie → Check (aussortieren) → ZIP laden → am Rechner entpacken →
von Hand bei Mega hochladen → Ordner teilen → Link schicken. Die letzten vier Schritte sollen ein
Klick werden. Außerdem soll ein Set beim Schicken nach Check nicht mehr aus der Galerie verschwinden.

## Ziele
- **Galerie → Check kopiert**, statt zu verschieben. Das Set bleibt in der Galerie.
- **Check: Knopf „☁ Mega“** je Set. Das Set (ohne Aussortiertes) landet als normaler Ordner mit
  einzelnen Dateien auf dem eigenen Mega-Konto, im frei gewählten Zielordner.
- Zielordner wird im Dialog durchgeklickt, „Neuer Ordner“ möglich, letzter Zielordner gemerkt.
- Nach dem Upload gibt es einen **Freigabe-Link** zum Kopieren (jeder mit Link kann ansehen/laden).
- Upload läuft auf dem Server weiter, auch wenn der Tab zu ist. Fortschritt „12 / 40“.
- Liste der letzten Uploads mit Link, damit der Link später wiederzufinden ist.
- Wasserzeichen-Schalter des Check-Tabs gilt auch für den Mega-Upload (wie beim ZIP).

## Nicht-Ziele
- Löschen, Aufräumen oder Synchronisieren bei Mega.
- Mega-Knopf in der Galerie (kommt bei Bedarf später – die Server-Seite nimmt schon eine Dateiliste).
- Link automatisch beim Auftrag in den Notizen speichern.

## Ansätze (Mega)
1. **`megajs` in der App** (gewählt): reine JS-Bibliothek, keine Installation auf dem Server, kann
   Anmeldung mit Zwei-Faktor-Code, Ordner lesen/anlegen, Upload als Datenstrom, Ordner-Freigabe-Link.
   Inoffiziell – bricht Mega die API, muss die Bibliothek nachziehen.
2. MEGAcmd (offiziell): robuster bei sehr großen Dateien, aber Zusatz-Installation und ein
   Hintergrunddienst auf dem Server; Fortschritt nur über Textausgabe.
3. rclone: kein Zwei-Faktor, Zusatz-Installation.

## Entscheidungen (meine Calls)
- **Anmeldung im Dialog**, beim ersten Tippen auf „☁ Mega“: E-Mail, Passwort, optional 2FA-Code.
  Gespeichert wird nur die Mega-Sitzung (`DATA_DIR/mega-session.json`, nur für den App-Nutzer
  lesbar), nie das Passwort. „Trennen“ löscht sie.
- **Kopieren nach Check:** Datei mit gleichem Namen und gleicher Größe, die schon im Set oder in
  dessen Papierkorb liegt, wird übersprungen (zweimal schicken verdoppelt nichts, Aussortiertes kommt
  nicht zurück). Gleicher Name, andere Größe → freier Name wie bisher.
- **Upload:** Ordner `<Zielordner>/<Name>` wird angelegt oder weiterbenutzt. Dateien, deren Name dort
  schon existiert, werden übersprungen – nochmal klicken setzt also einen abgebrochenen Upload fort.
  Ein Upload zur Zeit, weitere warten. Abbrechen wirkt nach der laufenden Datei.
- **Link** wird erst nach der letzten Datei erzeugt (kein halbes Set beim Kunden).
- Server-Neustart bricht einen laufenden Upload ab (Status „abgebrochen“); nochmal klicken setzt fort.
- Verlauf: `DATA_DIR/mega-uploads.json`, die letzten 50.
- Mega-Zugriff steckt hinter einer kleinen Schnittstelle, damit die Upload-Logik ohne Mega testbar ist.
  Der echte Mega-Teil lässt sich nur mit dem Konto des Nutzers prüfen.
