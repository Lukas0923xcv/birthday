# Geburtstagsseite 🎂

Eine kleine, statische Geburtstagsseite (Salbeigrün, Creme, Altrosa, Gold): eine
zweistöckige Torte mit Kerzen, die sie einzeln antippt und auspustet. Nach der
letzten Kerze: Konfetti, ein versiegelter Umschlag „Für …“ kommt herein, sie öffnet
ihn, und der Brief entfaltet sich: Gruss, deine Nachricht, optional ein längerer
Brief, deine (auf Wunsch handgeschriebene) Unterschrift und ein P.S. Am Ende kann
sie eine Kerze für ihren eigenen Wunsch auspusten. Dazu das Deployment für einen Debian-13-LXC hinter
Nginx Proxy Manager.

![Screenshot: Torte, Umschlag und Brief](docs/screenshot.png)

- Nur HTML/CSS/JS: keine Frameworks, kein Build-Schritt, keine CDNs, kein Tracking,
  keine externen Requests.
- Schriften (Cormorant Garamond, Nunito, Dancing Script) liegen als WOFF2 im Repo
  und werden vom eigenen Server ausgeliefert (SIL Open Font License, siehe
  [licenses/](licenses/)).
- Strikte CSP (`default-src 'none'`, kein Inline-Script/-Style; `font-src 'self'`
  für die eigenen Schriften).
- Mobile first; Tastatur geht auch (Tab, Enter/Leertaste); `prefers-reduced-motion`
  schaltet Flackern, Rauch und Konfetti ab.
- **Geheimer Link:** die Seite liegt nur unter `https://DOMAIN/<SECRET>/` (24 zufällige
  Zeichen); die nackte Domain liefert 404. Kein Login, sie öffnet einfach den Link.
- Namen, Nachricht, Kerzenzahl und Domain stehen **nicht** im Repo, sondern in
  `site.env` (auf dem Server unter `/var/lib/birthday/`). Die Skripte setzen sie beim Bauen ein.
- **Admin-Konsole** unter `https://DOMAIN/admin/` (Passwort, beim ersten Besuch festgelegt):
  alle Texte, Kerzen, Brief, P.S., Foto, Unterschrift, Domain und geheimen Link ändern,
  zwischen **drei eingebauten Designs** wählen (Klassisch, Sternenhimmel, Luftballons),
  beim Design Klassisch **11 Tortenformen × 16 Farbpaletten** kombinieren (Farben für die ganze
  Seite oder nur die Torte), alles in einer aufklappbaren **Galerie** ansehen,
  jedes Design vorher in einer **Vorschau** mit deinen echten Texten ansehen und **eigene
  Designs als Zip hochladen**. Aufbau der Zips: [DESIGNS.md](DESIGNS.md).

> **Privat oder öffentlich?** Im Repo sind keine Secrets und kein persönlicher
> Text. Öffentlich geht also, aber dann kann sie die Überraschung vorher hier
> entdecken. Wer das vermeiden will, stellt das Repo bis zum Geburtstag auf privat.

## Aufbau

```
site/                 eingebautes Design „Klassisch“: index.html (mit Platzhaltern), style.css, app.js, design.json, fonts/ …
                      cake.js (zeichnet die Torte), options.json (Tortenformen und Farbpaletten)
designs/              weitere eingebaute Designs: sternenhimmel/, luftballons/
admin/                Admin-Konsole (server.py, nur Python-Standardbibliothek; static/admin.css)
DESIGNS.md            Anleitung: wie ein Design-Zip aufgebaut sein muss
licenses/             Lizenzen der Schriften (OFL 1.1)
site.env.example      Vorlage für site.env
letter.txt.example    Vorlage für den optionalen langen Brief (letter.txt)
deploy/nginx/         birthday-http.conf (conf.d) und birthday (Site, inkl. /admin/ → 127.0.0.1:8081)
deploy/systemd/       birthday-admin.service
deploy/pct-create.md  Beispiel: Container 999 anlegen
scripts/install.sh    komplettes Setup (idempotent)
scripts/update-site.sh Seite neu bauen und kopieren (neue Cache-Version)
scripts/teardown.sh   alles wieder abbauen
scripts/publish.sh    bauen + veröffentlichen ohne root (nutzt die Admin-Konsole)
scripts/admin-reset.sh Admin-Passwort vergessen: neuen Setup-Code erzeugen
scripts/build.sh      nur bauen, nichts installieren (lokale Vorschau)
tests/smoke.cjs       Headless-Browsertest (Playwright)
tests/admin_test.py   End-to-End-Test der Admin-Konsole
```

Internet → pfSense (GeoIP: nur CH/AT/DE) → NPM (`NPM_IP` in `site.env`, HTTPS, Wildcard-Zertifikat,
HSTS) → Container `:80` (nginx, nur HTTP, nur von NPM erreichbar). `/admin/` leitet nginx an die
Admin-Konsole auf `127.0.0.1:8081` weiter (läuft als eigener Benutzer `birthday`, nicht als root).

**Wo liegt was im Container?**

| Pfad | Inhalt |
|---|---|
| `/opt/birthday` | das Repo (Code, eingebautes Design) |
| `/var/lib/birthday/site.env` | Einstellungen (`/opt/birthday/site.env` ist ein Symlink darauf) |
| `/var/lib/birthday/letter.txt`, `photo.*`, `signature.*` | Brief, Foto, Unterschrift |
| `/var/lib/birthday/designs/<id>/` | hochgeladene Designs |
| `/var/lib/birthday/cakes/<id>.json` | im Editor gemalte Torten |
| `/var/lib/birthday/admin/` | Passwort-Hash, Setup-Code |
| `/var/www/birthday/<SECRET>/` | die fertig gebaute Seite |
| `/var/www/birthday-preview/<id>/` | Design-Vorschauen (nur angemeldet unter `/admin/preview/` erreichbar, nach 24 h gelöscht) |

Beim ersten `install.sh` werden `site.env`, `letter.txt`, `photo.*` und `signature.*` aus
`/opt/birthday` automatisch nach `/var/lib/birthday` verschoben.

## 1. Container anlegen

Siehe [deploy/pct-create.md](deploy/pct-create.md) (unprivilegiert, `nesting=1`,
1 Kern, 256 MB RAM, 4 GB, `vmbr2`, statische IP, Gateway/DNS deines DMZ-Netzes, Pool `DMZ`).

## 2. Installieren (Einzeiler)

Im Container als root (`pct enter 999`):

```bash
cd ~ && apt-get update && apt-get install -y git && git clone https://github.com/lukas0923xcv/birthday.git /opt/birthday && cd /opt/birthday && { [ -f site.env ] || cp site.env.example site.env; } && nano site.env && ./scripts/install.sh
```

Das klont das Repo nach `/opt/birthday`, öffnet `site.env` zum Bearbeiten und
installiert danach alles. Ist das Repo privat, fragt `git clone` nach
Benutzername und Passwort: als Passwort einen **GitHub Personal Access Token**
(fine-grained, nur dieses Repo, nur „Contents: read“) eingeben.

Ohne Git im Container geht es auch so (auf dem Proxmox-Host):

```bash
git -C ~/birthday archive --format=tar.gz --prefix=birthday/ HEAD > /tmp/birthday.tar.gz && pct push 999 /tmp/birthday.tar.gz /opt/birthday.tar.gz && pct exec 999 -- tar -xzf /opt/birthday.tar.gz -C /opt
```

### site.env

```ini
HER_NAME="…"          # „Alles Gute zum Geburtstag, …! 🎉“
MESSAGE="…"           # kurze Nachricht oben im Brief, \n = Zeilenumbruch; leer lassen ("") geht auch
YOUR_NAME="…"         # „– …“
CANDLES=9             # 1–15
DOMAIN="geburtstag.example.ch"   # ohne https://, für og:image/og:url
NPM_IP="192.168.50.10"         # IP von Nginx Proxy Manager (Firewall + Real-IP), Pflicht
```

Die Werte werden HTML-escaped. `site.env` wird nicht ausgeführt, nur gelesen.

Optional in `site.env`: `PS="…"`, ein kurzes P.S. unter der Unterschrift, das sich
beim Antippen aufklappt.

Alles ausser `NPM_IP` lässt sich später bequem in der Admin-Konsole ändern (siehe 3a).

### Geheimer Link

Beim ersten `install.sh` wird ein zufälliger `SECRET` erzeugt und in `site.env`
gespeichert. Am Ende jedes Installs/Updates steht der fertige Link:

```
Link zum Verschicken:  https://DOMAIN/k7Qm2xV9pLr4tWn8zYb3abcd/
```

Später nochmal anzeigen: in der Admin-Konsole ganz oben, oder `grep '^SECRET=' /var/lib/birthday/site.env`. Wer den Link hat,
sieht die Seite. Wird er weitergegeben, `SECRET` in `site.env` ändern (oder die
Zeile löschen, dann wird ein neuer erzeugt) und `./scripts/update-site.sh`, oder in der
Admin-Konsole *Neuen Link erzeugen*. Der alte Link ist dann tot.

### Foto (optional)

Am einfachsten in der Admin-Konsole hochladen. Oder `photo.jpg` (oder `.png`/`.webp`) nach
`/var/lib/birthday/` legen. Beim Bauen
wird es aufgerichtet, auf max. 1400 px verkleinert und **alle Metadaten (EXIF inkl.
GPS-Ort, Kameramodell) werden entfernt**. Es erscheint als Polaroid im Brief unter
deiner Nachricht; Beschriftung optional mit `PHOTO_CAPTION="…"` in `site.env`.
iPhone-Fotos vorher als JPG exportieren (HEIC geht nicht).

```bash
scp photo.jpg root@<container-ip>:/var/lib/birthday/ && ssh root@<container-ip> /opt/birthday/scripts/update-site.sh
```

### Handgeschriebene Unterschrift (optional)

Unterschreib auf weissem Papier, fotografiere es (gutes Licht, gerade von oben),
schneide es eng zu und lade es in der Admin-Konsole hoch, oder lege es als `signature.png`
(oder `.jpg`/`.webp`, max. 3 MB) nach `/var/lib/birthday/`. Die Seite macht daraus „Tinte“ auf dem Brief:
Graustufen, mehr Kontrast, und das Weiss verschwindet. Ohne Datei steht dein Name in
Schreibschrift da.

```bash
# vom eigenen Rechner aus, z. B.:
scp signature.jpg root@<container-ip>:/var/lib/birthday/ && ssh root@<container-ip> /opt/birthday/scripts/update-site.sh
```

### letter.txt (optional)

Ein längerer Text im Brief, unter deiner `MESSAGE`. Am einfachsten im Feld *Langer Brief*
der Admin-Konsole, oder als `/var/lib/birthday/letter.txt`. Vorlage: `letter.txt.example`. Leerzeile = neuer Absatz. Deine
Unterschrift steht automatisch darunter. Ohne `letter.txt` enthält der Brief nur
Gruss, `MESSAGE` und Unterschrift.

```bash
cp /opt/birthday/letter.txt.example /var/lib/birthday/letter.txt && nano /var/lib/birthday/letter.txt && /opt/birthday/scripts/update-site.sh
```

### Was install.sh macht

1. Installiert `sudo nginx ufw unattended-upgrades librsvg2-bin curl imagemagick python3` und aktiviert
   unattended-upgrades ohne Rückfragen.
2. Entfernt `sites-enabled/default` und installiert `conf.d/birthday-http.conf` und
   `sites-available/birthday` (plus Symlink). Sorgt dafür, dass in `nginx.conf`
   `server_tokens off;` steht. Das steht absichtlich nicht in der conf.d-Datei,
   weil ein Duplikat `nginx -t` scheitern lässt.
3. Baut die Seite. Platzhalter werden ersetzt, `og.png` (1200×630) und
   `apple-touch-icon.png` (180×180) mit `rsvg-convert` gerendert, und
   `?v=<Version>` wird an CSS/JS/Bilder gehängt. Danach landet alles in
   `/var/www/birthday` (root:root, 644/755).
4. Firewall: `ufw` mit default deny in, `22/tcp` erlaubt, `80/tcp` nur von
   `NPM_IP`. Falls ufw im unprivilegierten LXC nicht startet, wird
   `nftables` mit denselben Regeln eingerichtet (`/etc/nftables.conf`, ein
   Backup des Originals liegt daneben).
5. `nginx -t`, reload, enable, und zum Schluss ein `curl`-Check auf den `<title>`.
6. Legt den Systembenutzer `birthday` an, verschiebt die Konfiguration nach `/var/lib/birthday`,
   installiert und startet `birthday-admin.service` (gehärtet: darf nur `/var/lib/birthday` und
   `/var/www/birthday` schreiben) und gibt Admin-URL und **Setup-Code** aus.

Das Skript kann beliebig oft laufen.

## 3. Nginx Proxy Manager

*Hosts → Proxy Hosts → Add Proxy Host*

| Tab | Einstellung |
|---|---|
| Details | Domain: deine `DOMAIN` · Scheme **http** · Forward Hostname/IP: **Container-IP** (z. B. `192.168.50.20`) · Port **80** |
| Details | **Block Common Exploits: an** · Websockets: aus · Cache Assets: aus |
| Details | Access List: **Publicly Accessible** |
| SSL | Wildcard-Zertifikat wählen · **Force SSL** an · **HTTP/2** an · **HSTS** an (Subdomains nur, wenn das für deine Domain passt) |
| Advanced | **leer lassen**: kein Authentik-/Forward-Auth-Block, keine eigenen Header |

Die Security-Header (CSP usw.) setzt nginx im Container, HSTS setzt NPM.

> **GeoIP:** pfSense lässt nur **CH/AT/DE** durch. Aus anderen Ländern (Ferien,
> VPN, Mobilfunk-Roaming mit ausländischem Exit) ist die Seite nicht erreichbar.
> Link-Vorschauen, die ein Server erzeugt (WhatsApp, Telegram, Facebook),
> holen `og.png` meist aus den USA. Die Vorschau bleibt dann leer, der Link
> funktioniert trotzdem. iMessage und Signal erzeugen die Vorschau auf dem
> Gerät und klappen.

## 3a. Admin-Konsole

Am Ende von `install.sh` steht:

```
  Admin-Konsole:         https://DOMAIN/admin/
  Setup-Code:            K7QM-2XV9-PLR4   (einmalig, für die erste Anmeldung)
```

1. `https://DOMAIN/admin/` öffnen (der Proxy Host aus Abschnitt 3 reicht, nichts extra einrichten).
2. **Erste Anmeldung:** Setup-Code eingeben und dein Passwort festlegen (mind. 10 Zeichen).
   Der Code verhindert, dass jemand, der `/admin/` zufällig zuerst findet, das Passwort setzt.
   Er gilt nur einmal. Später nochmal anzeigen: `cat /var/lib/birthday/admin/setup-code`.
3. Danach mit dem Passwort anmelden.

In der Konsole: Texte, Kerzen, langer Brief, P.S., Foto (+ Bildunterschrift), Unterschrift, Domain,
neuer geheimer Link, Designs hochladen/aktivieren/herunterladen/löschen, Passwort ändern. Jede
Änderung wird sofort gebaut und veröffentlicht. Schlägt der Bau fehl, bleibt alles beim Alten
und die Fehlermeldung wird angezeigt.

**Designs:** Drei sind eingebaut:

| Design | Ablauf |
|---|---|
| **Klassisch** (`default`) | Salbeigrün/Creme/Gold: Kerzen auf der Torte auspusten, Umschlag, Brief, Wunschkerze |
| **Sternenhimmel** (`sternenhimmel`) | Nachthimmel mit Mond: pro Kerze ein Wunschstern, der als Sternschnuppe davonfliegt, dann eine goldgerahmte Karte |
| **Luftballons** (`luftballons`) | Pastellbunt: pro Kerze ein Ballon zum Platzen, Konfetti, dann die Karte |

**Torte & Farben** (nur Design Klassisch): Tortenform und Farbpalette frei kombinieren,
dazu wählen, ob die Palette die ganze Seite (Hintergrund, Umschlag, Brief, Siegel) oder nur
die Torte einfärbt. Die Vorschau links aktualisiert sich sofort; *Vorschau dieser Auswahl*
zeigt die komplette Seite, ohne etwas zu speichern; *Speichern & veröffentlichen* schaltet
sie live. Darunter die **Galerie**, standardmässig zugeklappt:

- *Alle Tortenformen* (11) in der gewählten Palette
- *Alle Farbpaletten* (16) mit der gewählten Tortenform
- *Alle Kombinationen* (176), nach Tortenform gruppiert und jeweils einzeln aufklappbar

Antippen einer Karte übernimmt die Auswahl oben (gespeichert wird erst mit dem Knopf).

Im selben Formular, zugeklappt:

- **Deko**: einzeln an/aus: Blumen & Blätter auf der Torte, Zuckerstreusel, Goldband & Blattgold,
  die gepresste Blume auf dem Brief, Konfetti nach der letzten Kerze.
- **Eigene Farben**: 14 Farbwähler (Hintergrund, Schrift, Akzent, Umschlag, Briefpapier, Torte oben/unten,
  Guss, Kerzen, Blumen, Blätter, Streusel, Band & Schleife, Teller). Jeder startet bei der Farbe der Palette;
  nur angehakte überschreiben sie, Schattierungen werden daraus berechnet. Seitenfarben gelten auch bei
  „Nur die Torte“. „Alle eigenen Farben zurücksetzen“ geht zurück zur reinen Palette.

In `site.env`: `HIDE_DECOR="flowers,confetti"` (Ids: flowers, sprinkles, gold, letterflower, confetti) und
`CUSTOM_COLORS="top=#1d3557;bg=#fde2e4"` (Ids: siehe `colors` in `site/options.json`). Leer = alles an,
keine eigenen Farben.

| Tortenformen | Farbpaletten |
|---|---|
| Zweistöckig mit Guss, Dreistöckig, Drip Cake, Naked Cake, Sahnetorte, Streusel-Party, Modern & hoch, Tupfen & Streifen, Ombré, Blumenkranz, Mit Schleife | Salbei & Rosé, Rosengarten, Lavendel, Pfirsich, Minze, Himmelblau, Zitrone, Schokolade, Erdbeere, Champagner & Gold, Nachtblau & Gold, Koralle & Türkis, Pistazie, Beere, Regenbogen, Schwarz, Weiss & Gold |

Im Container geht es auch ohne Konsole: `CAKE_STYLE`, `PALETTE` und `PALETTE_SCOPE` (`page`/`cake`)
in `/var/lib/birthday/site.env`, die Ids stehen in `site/options.json`.

### Torten-Editor

*Eigene Torten → Neue Torte malen* (oder `https://DOMAIN/admin/editor/`) öffnet einen Editor, in dem
du die Torte **und** die Seite selbst anmalst. Er zeigt die ganze Seite im Kleinen: Hintergrund,
Schrift, Torte mit deiner Kerzenzahl, Umschlag mit Siegel und Briefpapier.

| Werkzeug | Was es tut |
|---|---|
| 🪣 Eimer (B) | Klick färbt mit der aktuellen Farbe. **Ganze Teile**: ein Klick färbt einen ganzen Teil (z. B. die obere Etage, alle Blumen, alle Kerzen, den Hintergrund). **Einzeln**: nur die angeklickte Form, z. B. ein Blütenblatt, eine Kerze, ein Streusel. Licht und Schatten werden aus der Farbe berechnet. |
| 💧 Pipette (I) | übernimmt die Farbe der angeklickten Stelle |
| ✋ Verschieben (V) | Sticker, Text und Pinselstriche anklicken und ziehen; rechts Grösse, Drehung, Reihenfolge, Löschen (auch Entf/Pfeiltasten) |
| 🖌️ Pinsel (P) | frei malen, Breite einstellbar |
| ⭐ Sticker (S) | Herz, Stern, Funkeln, Rose, Erdbeere, Kirschen, Macaron, Schmetterling, Krone, Ballon, Wimpel, Blatt |
| 🔤 Text (T) | z. B. „Mia 30“ auf die Torte, in Schreibschrift, elegant kursiv, klassisch oder rund, mit Zuckerguss-Rand |

Dazu: Rückgängig/Wiederholen (Strg+Z / Strg+Y), zuletzt benutzte Farben, die Farben der Palette als
Vorlage, und unter *Grundlage & Deko* Tortenform, Palette und die Deko-Schalter als Ausgangspunkt.

Torten speicherst du unter einem Namen (*Speichern*, *Als Kopie*), beliebig viele (max. 30). *Vorschau*
zeigt die ganze Seite mit der Torte, ohne zu speichern; *Live schalten* veröffentlicht sie. Ist eine
gemalte Torte live, wird sie beim Speichern sofort neu veröffentlicht. Die Liste *Eigene Torten* im
Dashboard zeigt alle mit Vorschaubild (Bearbeiten, Live schalten, Löschen). *Torte & Farben →
Speichern & veröffentlichen* schaltet zurück auf eine normale Tortenform.

Gespeichert wird in `/var/lib/birthday/cakes/<id>.json`; live ist die Torte aus `CAKE_CUSTOM="<id>"` in `site.env`.

Alle Designs nutzen dieselben Einstellungen (Namen, Kerzenzahl, Nachricht, Brief, Foto, Unterschrift, P.S.),
du kannst also jederzeit wechseln. **Vorschau** baut ein Design mit deinen aktuellen Inhalten und
öffnet es in einem neuen Tab unter `/admin/preview/<id>/`. Das sieht nur, wer in der Konsole angemeldet
ist (nginx fragt die Konsole), und der geheime Link bleibt unverändert. **Aktivieren** schaltet es live.

Wie ein eigenes Design-Zip aufgebaut sein muss, steht in [DESIGNS.md](DESIGNS.md) (auch in der
Konsole verlinkt). Am schnellsten: das Design „Klassisch“ herunterladen, als Vorlage ändern,
wieder hochladen. Hochgeladene Designs werden geprüft und testweise gebaut, bevor sie live gehen.

**Passwort vergessen:**

```bash
/opt/birthday/scripts/admin-reset.sh
```

Das löscht das Passwort, meldet alle ab und zeigt einen neuen Setup-Code.

**Sicherheit:** Passwort als scrypt-Hash, Sitzungs-Cookie `HttpOnly`/`Secure`/`SameSite=Strict`,
CSRF-Token auf jedem Formular, nach 5 Fehlversuchen 15 Minuten Sperre pro IP. Wer die Konsole
zusätzlich abschotten will: in NPM eine *Custom Location* `/admin/` mit Access List (z. B. nur
dein Heimnetz/VPN) anlegen, oder bei Cloudflare eine Access-Regel für `/admin/*`.

> Mit Cloudflare davor sieht die Konsole als Client-IP die von Cloudflare. Die
> Fehlversuchssperre gilt dann pro Cloudflare-Knoten, nicht pro Besucher.

`NPM_IP` steuert Firewall und nginx und ist deshalb nur im Container änderbar:
`nano /var/lib/birthday/site.env` und danach `/opt/birthday/scripts/install.sh`.

Logs der Konsole: `journalctl -u birthday-admin -n 50`.

## 4. Testen

- [ ] `https://DOMAIN/` (ohne Geheimnis) → 404
- [ ] Der geheime Link `https://DOMAIN/<SECRET>/` lädt auf dem Handy: Torte mit der richtigen Zahl Kerzen, Flammen flackern
- [ ] Jede Flamme antippen: sie geht aus, kleiner Rauch, (Android) kurze Vibration
- [ ] Letzte Kerze: Konfetti, nach ca. 1 s kommt der Umschlag „Für …“
- [ ] Oben steht je nach Uhrzeit „Guten Morgen / Schönen Tag / Schönen Abend / Gute Nacht · für dich“
- [ ] Umschlag antippen: er öffnet sich, der Brief entfaltet sich (mit `letter.txt`-Text, falls vorhanden),
      gepresste Blume oben rechts, Unterschrift (Bild, falls `signature.*` da ist)
- [ ] „P.S.“ antippen (falls `PS` gesetzt): Zettel klappt auf
- [ ] „Eine Kerze für deinen Wunsch“: Wunsch tippen, Kerze auspusten, der Text steigt auf und
      verschwindet, „Möge er in Erfüllung gehen.“, „Zurück zum Brief“
- [ ] „Nochmal anzünden“ setzt alles zurück
- [ ] `http://DOMAIN/` leitet auf https um (Force SSL)
- [ ] Header prüfen:
      `curl -sI https://DOMAIN/<SECRET>/ | grep -iE 'content-security|strict-transport|x-frame|server'`
      → CSP, HSTS, `X-Frame-Options: DENY`, kein nginx-Versionsstring
- [ ] `curl -s -o /dev/null -w '%{http_code}\n' -X POST https://DOMAIN/` → `405`
- [ ] `curl -s -o /dev/null -w '%{http_code}\n' https://DOMAIN/.env` → `403`
- [ ] Vom LAN aus direkt `http://<Container-IP>/` → **keine Verbindung** (nur NPM darf auf Port 80)
- [ ] Link in einem Chat schicken: Vorschau mit Bild „Etwas Kleines für dich“ (siehe GeoIP-Hinweis)
- [ ] Browser-Konsole: keine Fehler, keine CSP-Verletzungen
- [ ] `https://DOMAIN/admin/` zeigt „Admin einrichten“, mit Setup-Code Passwort festlegen
- [ ] In der Konsole Kerzenzahl ändern, speichern: der geheime Link zeigt die neue Zahl

Automatischer Test (lokal oder im Container, wenn Node und Playwright da sind):

```bash
node tests/smoke.cjs "http://127.0.0.1/$(grep '^SECRET' site.env | tail -1 | cut -d'"' -f2)/"
```

Er läuft mit 390×844 (Touch) durch: alle Kerzen antippen, Umschlag öffnen, Brief,
Blume, Unterschrift, P.S. und Wunschkerze prüfen, zweimal nochmal anzünden, dann
Tastatur und reduced motion. Er schlägt fehl bei
Konsolenfehlern, CSP-Verletzungen oder externen Requests.

Test der Admin-Konsole (lokal; braucht `rsvg-convert`, ImageMagick, perl):

```bash
python3 tests/admin_test.py
```

## 5. Später ändern

Am einfachsten in der Admin-Konsole. Oder `site.env` im Container bearbeiten und neu ausrollen:

```bash
nano /var/lib/birthday/site.env && /opt/birthday/scripts/update-site.sh
```

Jedes Update bekommt eine neue Cache-Version (`?v=<Zeit>-<Hash>`). `index.html`
wird immer revalidiert (`Cache-Control: no-cache`), also holt jeder Browser sofort
das passende `app.js`/`style.css`, nie eine alte Kombination.

Code-Änderungen: `git pull` und danach `./scripts/install.sh`. Das schadet nie (idempotent),
übernimmt nginx-Änderungen und startet die Admin-Konsole mit dem neuen Code neu:

```bash
cd /opt/birthday && git pull && ./scripts/install.sh
```

## 6. Abbauen

```bash
cd /opt/birthday && ./scripts/teardown.sh
```

Das stoppt und deaktiviert nginx und die Admin-Konsole, löscht `/var/www/birthday`, die
nginx-Configs und den systemd-Dienst und entfernt die Firewall-Regel für Port 80 (SSH und
deny-in bleiben). `/var/lib/birthday` (Einstellungen, Uploads, Designs, Passwort) bleibt;
löschen mit `rm -rf /var/lib/birthday && userdel birthday`. Danach den
Proxy Host in NPM deaktivieren oder löschen. Oder gleich den ganzen Container
entsorgen: `pct stop 999 && pct destroy 999`.

## Lokale Vorschau

```bash
cp site.env.example site.env && ./scripts/build.sh && python3 -m http.server -d build 8000
# dann http://localhost:8000/ öffnen
```

(braucht `rsvg-convert`; ohne die nginx-Header, also nur zum Anschauen). Ein anderes Design
lokal bauen: `BIRTHDAY_DESIGN_DIR=/pfad/zum/design ./scripts/build.sh`.
