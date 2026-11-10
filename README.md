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
  `site.env` (gitignored). Die Skripte setzen sie beim Installieren ein.

> **Privat oder öffentlich?** Im Repo sind keine Secrets und kein persönlicher
> Text. Öffentlich geht also, aber dann kann sie die Überraschung vorher hier
> entdecken. Wer das vermeiden will, stellt das Repo bis zum Geburtstag auf privat.

## Aufbau

```
site/                 index.html, style.css, app.js, favicon.svg, og.svg (mit Platzhaltern), fonts/
licenses/             Lizenzen der Schriften (OFL 1.1)
site.env.example      Vorlage für site.env
letter.txt.example    Vorlage für den optionalen langen Brief (letter.txt)
deploy/nginx/         birthday-http.conf (conf.d) und birthday (Site)
deploy/pct-create.md  Beispiel: Container 999 anlegen
scripts/install.sh    komplettes Setup (idempotent)
scripts/update-site.sh Seite neu bauen und kopieren (neue Cache-Version)
scripts/teardown.sh   alles wieder abbauen
scripts/build.sh      nur bauen, nichts installieren (lokale Vorschau)
tests/smoke.cjs       Headless-Browsertest (Playwright)
```

Internet → pfSense (GeoIP: nur CH/AT/DE) → NPM (`NPM_IP` in `site.env`, HTTPS, Wildcard-Zertifikat,
HSTS) → Container `:80` (nginx, nur HTTP, nur von NPM erreichbar).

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

### Geheimer Link

Beim ersten `install.sh` wird ein zufälliger `SECRET` erzeugt und in `site.env`
gespeichert. Am Ende jedes Installs/Updates steht der fertige Link:

```
Link zum Verschicken:  https://DOMAIN/k7Qm2xV9pLr4tWn8zYb3abcd/
```

Später nochmal anzeigen: `grep SECRET /opt/birthday/site.env`. Wer den Link hat,
sieht die Seite. Wird er weitergegeben, `SECRET` in `site.env` ändern (oder die
Zeile löschen, dann wird ein neuer erzeugt) und `./scripts/update-site.sh`; der alte
Link ist dann tot.

### Foto (optional)

`photo.jpg` (oder `.png`/`.webp`) neben `site.env` legen, gitignored. Beim Bauen
wird es aufgerichtet, auf max. 1400 px verkleinert und **alle Metadaten (EXIF inkl.
GPS-Ort, Kameramodell) werden entfernt**. Es erscheint als Polaroid im Brief unter
deiner Nachricht; Beschriftung optional mit `PHOTO_CAPTION="…"` in `site.env`.
iPhone-Fotos vorher als JPG exportieren (HEIC geht nicht).

```bash
scp photo.jpg root@<container-ip>:/opt/birthday/ && ssh root@<container-ip> /opt/birthday/scripts/update-site.sh
```

### Handgeschriebene Unterschrift (optional)

Unterschreib auf weissem Papier, fotografiere es (gutes Licht, gerade von oben),
schneide es eng zu und lege es als `signature.png` (oder `.jpg`/`.webp`, max. 3 MB)
neben `site.env`. Es ist gitignored. Die Seite macht daraus „Tinte“ auf dem Brief:
Graustufen, mehr Kontrast, und das Weiss verschwindet. Ohne Datei steht dein Name in
Schreibschrift da.

```bash
# vom eigenen Rechner aus, z. B.:
scp signature.jpg root@<container-ip>:/opt/birthday/ && ssh root@<container-ip> /opt/birthday/scripts/update-site.sh
```

### letter.txt (optional)

Ein längerer Text im Brief, unter deiner `MESSAGE`. Neben `site.env` ablegen
(gitignored), Vorlage: `letter.txt.example`. Leerzeile = neuer Absatz. Deine
Unterschrift steht automatisch darunter. Ohne `letter.txt` enthält der Brief nur
Gruss, `MESSAGE` und Unterschrift.

```bash
cd /opt/birthday && cp letter.txt.example letter.txt && nano letter.txt && ./scripts/update-site.sh
```

### Was install.sh macht

1. Installiert `sudo nginx ufw unattended-upgrades librsvg2-bin curl` und aktiviert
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

Automatischer Test (lokal oder im Container, wenn Node und Playwright da sind):

```bash
node tests/smoke.cjs "http://127.0.0.1/$(grep '^SECRET' site.env | tail -1 | cut -d'"' -f2)/"
```

Er läuft mit 390×844 (Touch) durch: alle Kerzen antippen, Umschlag öffnen, Brief,
Blume, Unterschrift, P.S. und Wunschkerze prüfen, zweimal nochmal anzünden, dann
Tastatur und reduced motion. Er schlägt fehl bei
Konsolenfehlern, CSP-Verletzungen oder externen Requests.

## 5. Später ändern

`site.env` im Container bearbeiten und neu ausrollen:

```bash
cd /opt/birthday && nano site.env && ./scripts/update-site.sh
```

Jedes Update bekommt eine neue Cache-Version (`?v=<Zeit>-<Hash>`). `index.html`
wird immer revalidiert (`Cache-Control: no-cache`), also holt jeder Browser sofort
das passende `app.js`/`style.css`, nie eine alte Kombination.

Code-Änderungen: `git pull` und danach `./scripts/update-site.sh`. Bei
Änderungen an den nginx-Dateien stattdessen `./scripts/install.sh` (schadet nie,
ist idempotent):

```bash
cd /opt/birthday && git pull && ./scripts/install.sh
```

## 6. Abbauen

```bash
cd /opt/birthday && ./scripts/teardown.sh
```

Das stoppt und deaktiviert nginx, löscht `/var/www/birthday` und die nginx-Configs
und entfernt die Firewall-Regel für Port 80 (SSH und deny-in bleiben). Danach den
Proxy Host in NPM deaktivieren oder löschen. Oder gleich den ganzen Container
entsorgen: `pct stop 999 && pct destroy 999`.

## Lokale Vorschau

```bash
cp site.env.example site.env && ./scripts/build.sh && python3 -m http.server -d build 8000
# dann http://localhost:8000/ öffnen
```

(braucht `rsvg-convert`; ohne die nginx-Header, also nur zum Anschauen)
