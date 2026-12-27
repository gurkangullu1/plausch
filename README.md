# Plausch

Einfacher Messenger: Text, Fotos, Videos und Dateien, zu zweit oder in Gruppen bis 30 Personen, Ende-zu-Ende-verschlüsselt. Ohne Telefonnummer, Werbung oder Tracking.

## Auf dem eigenen Computer ausprobieren
Benötigt Node.js ab 22.13.

    npm install
    npm run build
    npm start

http://localhost:3000 in zwei verschiedenen Browsern öffnen (oder einmal normal, einmal privat).

## Eigener Server
Du brauchst einen kleinen Linux-Server mit Docker (2 GB Arbeitsspeicher, 40 GB Platte reichen) und eine Domain, deren A-Eintrag auf ihn zeigt. Ports 80 und 443 müssen offen sein.

    ./install.sh

Danach sucht der Server stündlich selbst nach neuen Versionen. Protokoll: `journalctl -u plausch-update`. Das Skript fragt nach der Domain, erzeugt einen Einladungscode, startet alles und zeigt den Einladungslink. Wer den Link hat, kann beitreten. Um neue Beitritte zu sperren, `INVITE_CODE` in `.env` ändern und das Skript erneut ausführen.
Auf dem Handy die Seite „Zum Home-Bildschirm“ hinzufügen. Auf dem iPhone ist das Pflicht für Benachrichtigungen.

**Sichern** (ohne Sicherung sind bei einem Serverausfall alle Konten weg), Datei danach woanders ablegen:

    docker compose stop plausch
    docker run --rm -v plausch_daten:/d -v "$PWD":/ziel alpine tar czf /ziel/plausch-sicherung.tgz -C /d .
    docker compose start plausch

**Aufbau:** Caddy (https) → Node-Server → SQLite für Konten und Postfach, verschlüsselte Dateien in `data/blobs`. Gesamtspeicher über `MAX_TOTAL_MB` in `.env`.

## Sicherheit
- X3DH und Double Ratchet nach den Signal-Spezifikationen, Primitive aus den noble-Bibliotheken
- Lokale Daten: XChaCha20-Poly1305, Schlüssel per scrypt aus dem App-Passwort
- Der Server speichert Namen, öffentliche Schlüssel und noch nicht zugestellte, verschlüsselte Nachrichten (höchstens 30 Tage)
- Dateien bis 200 MB: auf dem Gerät mit AES-256-GCM verschlüsselt, eigener Schlüssel je Datei. Nach dem Abholen löscht der Server sie.
- Fotos werden neu gespeichert (höchstens 2048 Pixel) und verlieren dabei Aufnahmeort und Kameradaten. Bei MP4/MOV-Videos werden die Metadaten-Felder geleert

- Profilbilder gehen verschlüsselt direkt an deine Kontakte, der Server kennt sie nicht

### Grenzen
- Das Protokoll ist selbst umgesetzt und **nicht unabhängig geprüft**. Vor dem Einsatz für wirklich Vertrauliches ist ein Audit nötig.
- Der Server sieht, wer wem wann schreibt, aber nicht den Inhalt.
- Wer den Server kontrolliert, könnte manipulierten App-Code ausliefern. Dagegen helfen nur installierte, signierte Apps.
- Ein Gerät pro Konto, keine Sicherung. Gerät oder Passwort verloren heißt Konto verloren.
- Benachrichtigungen laufen über Apple, Google, Mozilla oder Microsoft. Diese Dienste sehen den Zeitpunkt, aber weder Namen noch Text. Auch blockierte Personen können bei gesperrter App eine Benachrichtigung auslösen, weil der Server die Blockierliste nicht kennt.
- Der Server erfährt, ob ein Umschlag eine Nachricht oder nur eine Bestätigung ist.
- Der Server sieht, wer wie große Dateien hochlädt. Andere Dateiarten (z. B. PDF, WebM) werden unverändert gesendet, samt Metadaten.
- Mit Einladungscode sehen alle Mitglieder die Namen aller anderen unter „Kontakte“.
- Ein Standort wird verschlüsselt gesendet. Wer „In Karten öffnen“ antippt, übergibt ihn an Apple oder Google Maps.
- Gruppennachrichten gehen einzeln verschlüsselt an jedes Mitglied. Der Server kennt keine Gruppen, könnte sie aber am Zeitpunkt der Nachrichten erahnen. Dateien in Gruppen bleiben verschlüsselt bis zu 30 Tage auf dem Server, damit alle sie laden können.
- Selbstlöschung schützt nicht vor Screenshots.

## Tests
`npm test` und `npm run test:e2e` (braucht Playwright mit Chromium)
