# Geburtstagsseite

Eine kleine Geburtstagsseite zum Verschicken, für wen auch immer: Das Geburtstagskind öffnet
einen geheimen Link und sieht eine Torte mit Kerzen, die es antippt oder mit einem Wisch über die
Torte auspustet. Nach der letzten Kerze
gibt es Konfetti, ein versiegelter Umschlag „Für …“ kommt herein, und darin wartet dein
Brief: Gruss, Nachricht, auf Wunsch ein langer Brief, Fotos, deine handgeschriebene
Unterschrift und ein P.S. zum Aufklappen. Wer will, schaltet in der Konsole am Ende noch eine
Kerze für den eigenen Wunsch dazu.

Dazu gehört alles, um die Seite selbst zu betreiben: ein Installationsskript für einen
Debian-13-Container (z. B. Proxmox-LXC) hinter Nginx Proxy Manager und eine
passwortgeschützte **Admin-Konsole**, in der du alles im Browser einstellst.

![Screenshot: Torte, Umschlag und Brief](docs/screenshot.png)

### Was das Geburtstagskind sieht

Aufgenommen auf einem Handy (390 px breit) mit den Beispielwerten aus `site.env.example`.
Die Link-Vorschau stammt aus WhatsApp; Name und Domain sind unkenntlich gemacht.

| Link im Chat | Torte | Ein paar Kerzen aus | Umschlag |
|:---:|:---:|:---:|:---:|
| <img src="docs/screens/0-link-vorschau.png" width="200" alt="WhatsApp-Vorschau: Torte, Titel Für …, Text Etwas für dich."> | <img src="docs/screens/1-torte.png" width="200" alt="Torte mit neun brennenden Kerzen, darüber Wünsch dir etwas."> | <img src="docs/screens/2-kerzen-aus.png" width="200" alt="Torte mit fünf gelöschten Kerzen, Noch 4 Kerzen"> | <img src="docs/screens/3-umschlag.png" width="200" alt="Versiegelter Umschlag Für Alex"> |

| Brief | Wunsch-Kerze (optional) | Nach dem Antippen |
|:---:|:---:|:---:|
| <img src="docs/screens/4-brief.png" width="200" alt="Brief: Alles Gute, Alex!, Nachricht, Brieftext, Unterschrift, Nochmal anzünden"> | <img src="docs/screens/5-wunsch.png" width="200" alt="Was wünschst du dir? Eingabefeld und brennende Kerze"> | <img src="docs/screens/6-wunsch-aus.png" width="200" alt="Gelöschte Kerze, Möge er in Erfüllung gehen."> |

So sieht die Seite mit den Standardeinstellungen aus. Zwei Dinge sind aus und lassen sich unter
*Texte → Seitentexte* einschalten: die **Wunsch-Kerze** nach dem Brief (dann steht unter dem Brief
zusätzlich „Wünsch dir etwas“) und die **kleinen Zeilen über den Überschriften**, z. B. eine
Begrüssung nach Tageszeit über der Torte.

**Das Wichtigste in Kürze**

- **Keine Fremddienste:** nur HTML, CSS und JavaScript vom eigenen Server. Keine CDNs,
  kein Tracking, keine externen Requests, Schriften liegen im Repo.
- **Geheimer Link:** Die Seite liegt nur unter `https://DOMAIN/<SECRET>/` (24 zufällige
  Zeichen). Die nackte Domain liefert 404. Für das Geburtstagskind kein Login, nur der Link.
- **Admin-Konsole** unter `https://DOMAIN/admin/`: Texte und Brief, jeder Satz der Seite,
  Fotos (ab zwei als Diashow), Unterschrift, Musik, das Design „Klassisch“ mit 11 Tortenformen
  × 16 Farbpaletten, ein Torten-Editor zum Selbstmalen, Countdown bis zum Geburtstag,
  Benachrichtigung beim Öffnen, QR-Code, Verlauf zum Zurückholen alter Stände und Backups.
- **Eigene Designs** als Zip hochladen: Anleitung in [DESIGNS.md](DESIGNS.md).
- **Sicher eingestellt:** strikte Content-Security-Policy ohne Inline-Code, Firewall
  (Port 80 nur für Nginx Proxy Manager), die Konsole läuft als eigener Benutzer und nicht als root.
- **Für Handys gemacht**, mit Tastatur bedienbar; `prefers-reduced-motion` schaltet
  Flackern, Rauch und Konfetti ab.

> **Privat oder öffentlich?** Im Repo stehen keine Geheimnisse und kein persönlicher
> Text: Namen, Brief und Fotos liegen nur auf deinem Server. Öffentlich geht also,
> aber dann kann das Geburtstagskind die Überraschung hier vorher entdecken. Wer das vermeiden will,
> stellt das Repo bis zum Geburtstag auf privat.

## Inhalt

1. [So funktioniert es](#so-funktioniert-es)
2. [Schnellstart](#schnellstart)
3. [Die Admin-Konsole](#die-admin-konsole)
4. [Server im Detail](#server-im-detail)
5. [Updates, Backup und Umzug](#updates-backup-und-umzug)
6. [Testen](#testen)
7. [Fehlersuche](#fehlersuche)
8. [Technische Referenz](#technische-referenz)

---

## So funktioniert es

```
Internet ─▶ (Cloudflare) ─▶ Firewall ─▶ Nginx Proxy Manager ─▶ Container :80
                                         HTTPS, Zertifikat       nginx: statische Seite
                                                                 /admin/ ─▶ 127.0.0.1:8081
                                                                 Admin-Konsole (Python)
```

- **nginx im Container** liefert die fertig gebaute Seite aus und spricht nur HTTP. Port 80
  ist per Firewall nur für Nginx Proxy Manager (NPM) offen; TLS und HSTS macht NPM.
- **Die Admin-Konsole** ist ein kleiner Python-Dienst (nur Standardbibliothek) auf
  `127.0.0.1:8081`. nginx leitet `/admin/` dorthin weiter. Er läuft als Systembenutzer
  `birthday` und darf nur in `/var/lib/birthday` und die Web-Ordner schreiben.
- **Jede Änderung wird gebaut und veröffentlicht:** Die Skripte setzen deine Texte in das
  Design ein, rendern Vorschaubilder, verkleinern Fotos und tauschen die Seite in einem Schritt
  aus. Schlägt der Bau fehl, bleibt die Live-Seite unverändert und die Konsole zeigt die
  Fehlermeldung.

---

## Schnellstart

### 1. Container anlegen

Ein unprivilegierter Debian-13-Container reicht: 1 Kern, 256 MB RAM, 4 GB Disk,
`nesting=1`, statische IP. Ein Beispiel für Proxmox steht in
[deploy/pct-create.md](deploy/pct-create.md).

### 2. Installieren

Im Container als root (bei Proxmox: `pct enter <ID>`):

```bash
cd ~ && apt-get update && apt-get install -y git && git clone https://github.com/lukas0923xcv/birthday.git /opt/birthday && cd /opt/birthday && { [ -f site.env ] || cp --remove-destination site.env.example site.env; } && nano site.env && ./scripts/install.sh
```

Das klont das Repo nach `/opt/birthday`, öffnet `site.env` und installiert danach alles.
In `site.env` musst du nur vier Dinge eintragen; den Rest machst du später in der Konsole:

```ini
HER_NAME="Mia"                      # „Alles Gute zum Geburtstag, Mia!“
YOUR_NAME="Sam"                     # deine Unterschrift
DOMAIN="geburtstag.example.ch"      # ohne https://
NPM_IP="192.168.50.10"              # IP von Nginx Proxy Manager (Pflicht, steuert die Firewall)
```

Ist das Repo privat, fragt `git clone` nach Benutzername und Passwort. Als Passwort gibst du
einen **GitHub Personal Access Token** ein (fine-grained, nur dieses Repo, nur „Contents: read“).

Am Ende zeigt `install.sh`:

```
  Link zum Verschicken:  https://geburtstag.example.ch/k7Qm2xV9pLr4tWn8zYb3abcd/
  Admin-Konsole:         https://geburtstag.example.ch/admin/
  Setup-Code:            K7QM-2XV9-PLR4   (einmalig, für die erste Anmeldung)
```

### 3. Proxy Host in Nginx Proxy Manager

*Hosts → Proxy Hosts → Add Proxy Host*

| Tab | Einstellung |
|---|---|
| Details | Domain: deine `DOMAIN` · Scheme **http** · Forward Hostname/IP: **IP des Containers** · Port **80** |
| Details | **Block Common Exploits: an** · Websockets: aus · Cache Assets: aus · Access List: Publicly Accessible |
| SSL | Zertifikat wählen · **Force SSL** an · **HTTP/2** an · **HSTS** an |
| Advanced | **leer lassen** (kein Forward-Auth, keine eigenen Header) |

Die Admin-Konsole braucht keinen eigenen Proxy Host, `/admin/` läuft über denselben.

### 4. Passwort festlegen

`https://DOMAIN/admin/` öffnen, den **Setup-Code** eingeben und dein Passwort festlegen
(mindestens 10 Zeichen). Der Code sorgt dafür, dass nur du das Passwort setzen kannst,
auch wenn jemand `/admin/` zufällig zuerst findet. Code vergessen?
`/opt/birthday/scripts/admin-reset.sh` zeigt ihn (bzw. einen neuen) an.

### 5. Einrichten und verschicken

In der Konsole Texte, Brief, Fotos und Design einstellen. Mit der **Vorschau** siehst du
alles vorher. Dann den Link oben in der Konsole kopieren oder den **QR-Code** zeigen.
Tipp: Mit einem **Countdown** (Tab *Extras*) kannst du den Link schon vorher verschicken,
die Seite öffnet sich erst zum Geburtstag.

---

## Die Admin-Konsole

Oben steht immer der Live-Link mit **Kopieren**, **QR-Code** (auch als Bild zum Ausdrucken)
und **Öffnen**. Darunter sieben Bereiche:

| Bereich | Was du dort machst |
|---|---|
| **Übersicht** | alles auf einen Blick (Design, Torte, Brief, Fotos, Musik, Countdown, Besuche), letzte Besuche und letzte Änderungen |
| **Texte** | Namen, Kerzenzahl, kurze Nachricht, langer Brief, P.S.; dazu **jeder Text der Seite**, die Sprache (Deutsch/Englisch), Wunsch-Kerze und Zeilen über den Überschriften an/aus |
| **Fotos & Musik** | bis zu 12 Fotos mit Bildunterschrift und Reihenfolge, Unterschrift, Hintergrundmusik |
| **Torte** | Tortenform, Farbpalette, Deko an/aus, eigene Farben, Galerie aller Kombinationen, **Torten-Editor** |
| **Design** | Designs ansehen und aktivieren, eigene als Zip hochladen |
| **Extras** | Countdown bis zum Geburtstag, Besuche und Push-Nachricht aufs Handy |
| **System** | Verlauf (alte Stände zurückholen), Backup herunterladen/einspielen, neuer geheimer Link, Domain, Passwort |

Jede Änderung wird sofort gebaut und veröffentlicht. Klappt das nicht, bleibt alles beim Alten,
und unter „Details“ steht, woran es lag.

### Texte

- **Brief & Namen:** Im langen Brief macht eine Leerzeile einen neuen Absatz. Was du tippst,
  sichert der Browser laufend als Entwurf. Läuft die Sitzung ab oder schliesst du den Tab
  versehentlich, bietet die Konsole den Text beim nächsten Öffnen wieder an.
- **Seitentexte:** Jeder Satz der Seite lässt sich ändern: Titel und Link-Vorschau, die
  Hinweise unter der Torte, der Umschlag, der Brief, die Wunsch-Kerze usw. Ein leeres Feld heisst
  Standardtext (grau angezeigt). `{name}` wird zum Namen des Geburtstagskinds, `{from}` zu deinem.
  Die **Sprache** stellt alle Standardtexte auf Deutsch oder Englisch um. Jedes Design hat seine
  eigenen Texte. Mit *Vorschau* siehst du die Änderung, bevor sie live geht.
- **Ein- und ausschalten** (im selben Formular, beides standardmässig aus):
  - *Wunsch-Kerze nach dem Brief:* Unter dem Brief erscheint „Wünsch dir etwas“. Das
    Geburtstagskind tippt einen Wunsch und pustet eine letzte Kerze aus; der Wunsch wird nirgends
    hingeschickt. Ausgeschaltet endet der Brief mit „Nochmal anzünden“.
  - *Kleine Zeilen über den Überschriften:* die Begrüssung über der Torte (je nach Gerätezeit:
    5–11 Uhr Morgen, 11–17 Uhr Tag, sonst Abend), „Zum Geburtstag“ über dem Brief und „Ein
    Wunsch“ über der Wunsch-Kerze.

### Fotos, Unterschrift, Musik

- **Fotos:** mehrere auf einmal hochladen (JPG, PNG, WebP; zusammen max. 30 MB pro Upload,
  höchstens 12). Ein Foto erscheint als Polaroid im Brief, ab zwei als **Diashow** zum Wischen,
  auf Wunsch blättert sie von selbst weiter. Beim Hochladen werden die Fotos aufgerichtet,
  verkleinert und **alle Metadaten entfernt** (GPS-Ort, Kamera, Zeit). iPhone-Fotos im
  HEIC-Format vorher als JPG exportieren.
- **Unterschrift:** mit dunklem Stift auf weisses Papier schreiben, fotografieren, eng
  zuschneiden, hochladen (max. 3 MB). Ohne Bild steht dein Name in Schreibschrift da.
- **Musik:** MP3, M4A oder OGG (max. 12 MB). Sie startet leise mit der ersten Berührung der Seite
  (Browser erlauben Ton erst nach einer Berührung). Unten rechts ist ein Knopf zum Ausschalten.

### Torte und Torten-Editor

Beim Design *Klassisch* kombinierst du 11 Tortenformen mit 16 Farbpaletten. Die Palette färbt
wahlweise die ganze Seite oder nur die Torte. Blumen, Streusel, Gold, Briefblume und Konfetti
lassen sich einzeln ausschalten, jede Farbe auch einzeln überschreiben. Die Galerie zeigt alle
Kombinationen; ein Klick übernimmt sie.

Im **Torten-Editor** malst du deine eigene Torte:

- Farbeimer für ganze Teile (Stockwerk, Glasur, alle Blumen) oder einzelne Formen (ein Blütenblatt)
- Pipette, Rückgängig/Wiederholen (Strg+Z / Strg+Y)
- Sticker, Text in den Schriften der Seite, Pinsel
- Hintergrund, Umschlag und Briefpapier gleich mitfärben

Du kannst mehrere Torten speichern und eine davon live schalten.

### Designs

Eingebaut ist das Design **Klassisch** (Salbeigrün, Creme, Altrosa). *Vorschau* zeigt ein Design mit deinen echten Texten und Fotos in einem
neuen Tab, nur für dich. Eigene Designs lädst du als Zip hoch. Vorher werden sie geprüft und
testweise gebaut. Wie so ein Zip aufgebaut sein muss, steht in [DESIGNS.md](DESIGNS.md).
*Herunterladen* beim Design Klassisch liefert eine fertige Vorlage.

> Das JavaScript eines Designs läuft auf derselben Domain wie die Konsole. Lade deshalb nur
> Designs hoch, die du selbst gebaut hast oder deren Code du kennst.

### Extras

- **Countdown:** Bis zum gewählten Zeitpunkt (mit Zeitzone) zeigt die Seite nur eine Karte mit
  Tagen, Stunden, Minuten und Sekunden. Danach öffnet sie sich von selbst. Das ist eine
  Überraschung, kein Schloss: Wer den Quelltext liest, findet den Inhalt trotzdem.
- **Besuche:** Zeigt dir, wann die Seite geöffnet wurde, wann der Brief aufging und (falls
  eingeschaltet) wann die Wunsch-Kerze angezündet wurde. Gespeichert werden nur Zeit, Ereignis und Gerätetyp
  (iPhone, Android, …), keine IP-Adressen. Deine eigenen Besuche aus einem Browser, mit dem
  du in der Konsole angemeldet warst, zählen nicht. Standardmässig aus.
- **Push aufs Handy (optional):** Mit der kostenlosen App [ntfy](https://ntfy.sh) bekommst du
  eine Nachricht, sobald die Seite geöffnet wird. In der App ein Thema mit einem langen,
  zufälligen Namen abonnieren und dieselbe Adresse (`https://ntfy.sh/<thema>`) in der Konsole
  eintragen; *Test-Nachricht senden* prüft es. Der Container braucht dafür Internetzugang
  nach aussen (HTTPS).

### Verlauf und Backup

- **Verlauf:** Nach jeder Änderung sichert die Konsole den Stand (die letzten 25): Texte,
  Brief, Fotos, Unterschrift, Musik, Seitentexte und die aktive gemalte Torte. Unveränderte
  Fotos werden dabei nicht doppelt gespeichert. *Wiederherstellen* veröffentlicht einen alten
  Stand. Geheimer Link und Domain bleiben dabei, wie sie jetzt sind.
- **Backup herunterladen:** alles, was die Seite ausmacht, als eine Zip-Datei, auf Wunsch
  mit den hochgeladenen Designs. Ohne Admin-Passwort und ohne Besuche. Das Backup enthält
  den geheimen Link, also gut aufbewahren.
- **Backup einspielen:** ersetzt Texte, Fotos, Musik und Einstellungen durch die aus dem
  Backup, auch auf einem neuen Server (siehe [Umzug](#umzug-auf-einen-neuen-server)). Die
  NPM-IP des Servers bleibt; der jetzige Stand landet vorher im Verlauf.

### Anmeldung und Sicherheit

- Passwort mindestens 10 Zeichen, gespeichert als scrypt-Hash.
- Eine Sitzung endet nach 2 Stunden ohne Aktivität (spätestens nach 12 Stunden). Solange du
  tippst, hält die Konsole sie offen.
- **Fehlversuche:** Nach 5 falschen Passwörtern von einer IP-Adresse ist diese 15 Minuten
  gesperrt. Gibt es insgesamt 30 Fehlversuche in 15 Minuten (etwa ein Angriff von vielen
  Adressen), dürfen sich nur noch Browser anmelden, mit denen du schon einmal angemeldet warst.
  So kann dich niemand aussperren.
- Passwort vergessen: im Container `/opt/birthday/scripts/admin-reset.sh`. Es zeigt einen neuen
  Setup-Code, damit legst du unter `/admin/` ein neues Passwort fest. Alle bisherigen Sitzungen
  sind danach abgemeldet.

---

## Server im Detail

### Container

Unprivilegiert, Debian 13, `nesting=1`; 1 Kern, 256 MB RAM und 4 GB Disk genügen. Beispiel
mit `pct create`: [deploy/pct-create.md](deploy/pct-create.md). Ohne Git im Container kannst
du das Repo auch vom Proxmox-Host hineinkopieren:

```bash
git -C ~/birthday archive --format=tar.gz --prefix=birthday/ HEAD > /tmp/birthday.tar.gz && pct push <ID> /tmp/birthday.tar.gz /opt/birthday.tar.gz && pct exec <ID> -- tar -xzf /opt/birthday.tar.gz -C /opt
```

### site.env

Die Einstellungen liegen in `/var/lib/birthday/site.env` (`/opt/birthday/site.env` zeigt per
Symlink darauf). Die Datei wird nur gelesen, nie ausgeführt; alle Werte werden HTML-escaped.
Ausser `NPM_IP` lässt sich alles in der Konsole ändern.

| Schlüssel | Bedeutung |
|---|---|
| `HER_NAME`, `YOUR_NAME` | Name des Geburtstagskinds, dein Name |
| `CANDLES` | Kerzen, 1–15 |
| `MESSAGE`, `PS` | kurze Nachricht und P.S.; `\n` = Zeilenumbruch |
| `DOMAIN` | öffentlicher Hostname ohne `https://` (für Link und Vorschaubild) |
| `NPM_IP` | IPv4 von Nginx Proxy Manager: nur diese Adresse darf auf Port 80, nginx vertraut ihrem `X-Real-IP` |
| `SECRET` | der geheime Pfad; leer = wird erzeugt |
| `DESIGN` | aktives Design (`default` = Klassisch) |
| `CAKE_STYLE`, `PALETTE`, `PALETTE_SCOPE`, `HIDE_DECOR`, `CUSTOM_COLORS`, `CAKE_CUSTOM` | Torte, Farben, Deko, gemalte Torte |
| `PAGE_LANG` | Sprache der Seitentexte, `de` oder `en` |
| `REVEAL_AT`, `REVEAL_TEXT`, `TIMEZONE` | Countdown, z. B. `2026-12-24T00:00+01:00` |
| `MUSIC`, `PHOTO_AUTOPLAY` | `on`/`off` |
| `KICKERS` | kleine Zeilen über den Überschriften (Begrüssung, „Zum Geburtstag“, „Ein Wunsch“), `on`/`off`, Standard `off` |
| `WISH` | Wunsch-Kerze nach dem Brief (Knopf „Wünsch dir etwas“), `on`/`off`, Standard `off` |
| `NOTIFY`, `NOTIFY_URL` | Besuche erfassen (`on`/`off`), optionale ntfy-Adresse |

Wer lieber im Terminal arbeitet: `nano /var/lib/birthday/site.env`, dann
`/opt/birthday/scripts/update-site.sh`.

### Was install.sh macht

Das Skript kann beliebig oft laufen; es bringt alles auf den Stand des Repos.

1. Installiert `nginx ufw unattended-upgrades librsvg2-bin imagemagick python3 tzdata curl sudo`
   und schaltet automatische Sicherheitsupdates ein.
2. Richtet nginx ein (`conf.d/birthday-http.conf`, `sites-available/birthday`) und sorgt für
   `server_tokens off;`.
3. Legt den Systembenutzer `birthday` an und verschiebt die Konfiguration nach
   `/var/lib/birthday`.
4. Baut und veröffentlicht die Seite **als Benutzer `birthday`**, nicht als root. So kann ein
   Fehler in der Konsole nie zu root-Rechten führen.
5. Firewall: `ufw` mit „default deny incoming“, `22/tcp` offen, `80/tcp` nur von `NPM_IP`.
   Startet ufw im unprivilegierten Container nicht, richtet es dieselben Regeln mit
   `nftables` ein.
6. Installiert und startet `birthday-admin.service` (gehärtet: eigener Benutzer, darf nur
   seine Ordner schreiben).
7. Prüft per `curl`, dass die Seite antwortet, und zeigt Link, Admin-URL und Setup-Code.

### Nginx Proxy Manager

Siehe [Schnellstart, Schritt 3](#3-proxy-host-in-nginx-proxy-manager). Die Security-Header
(CSP, `X-Frame-Options`, `Referrer-Policy` …) setzt nginx im Container, HSTS setzt NPM.
Im Tab *Advanced* nichts eintragen.

### Mit Cloudflare davor

Läuft die Domain über Cloudflare (orange Wolke):

- **SSL/TLS-Modus „Full (strict)“**, dann passt das NPM-Zertifikat.
- **Cache:** `/admin/*` nie cachen (Cache Rule „Bypass cache“). Die Seite selbst schickt
  passende Cache-Header; HTML cacht Cloudflare ohnehin nicht.
- **Besucher-IP:** NPM sieht dann die Adressen von Cloudflare, nicht die der Besucher.
  Länder-Sperren (GeoIP) deshalb in Cloudflare machen (WAF-Regel nach Land), nicht in der
  Firewall dahinter. Auch die Sperre nach 5 Fehlversuchen zählt dann pro Cloudflare-Knoten;
  wer das genauer will, lässt NPM die echte IP aus `CF-Connecting-IP` übernehmen. Deine
  Geräte, auf denen du dich schon einmal angemeldet hast, haben einen eigenen Zähler und werden
  davon nicht ausgesperrt.
- **Neuer geheimer Link:** Fotos, Skripte und Bilder darf Cloudflare 5 Minuten lang cachen.
  Ist ein Link in falsche Hände geraten, nach dem neuen Link in Cloudflare unter *Caching →
  Configuration* „Purge Everything“ wählen, sonst bleiben die Fotos unter dem alten Pfad
  noch kurz abrufbar.
- **Link-Vorschauen:** Dienste wie WhatsApp holen `og.png` von Servern im Ausland. Blockierst
  du Länder, bleibt die Vorschau leer; der Link funktioniert trotzdem.

---

## Updates, Backup und Umzug

### Update auf eine neue Version

```bash
cd /opt/birthday && git pull && ./scripts/install.sh
```

Das schadet nie: Es übernimmt neue nginx-Einstellungen, baut die Seite neu und startet die
Konsole mit dem neuen Code. Deine Inhalte bleiben, wie sie sind. Gibt es das aktive
Design nicht mehr, nimmt die Seite wieder „Klassisch“; die Konsole sagt Bescheid.

### Automatisch aktualisieren (optional)

Wer Änderungen am Repo nicht jedes Mal von Hand holen will, legt im Container einen Cronjob an.
Er schaut alle 10 Minuten auf GitHub nach und führt `install.sh` nur aus, wenn es einen neuen
Commit gibt:

```bash
apt-get install -y cron && systemctl enable --now cron
cat > /etc/cron.d/birthday-autoupdate <<'EOF'
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
DEBIAN_FRONTEND=noninteractive
*/10 * * * * root cd /opt/birthday && git fetch -q origin && [ "$(git rev-parse HEAD)" != "$(git rev-parse @{u})" ] && git pull -q --ff-only && ./scripts/install.sh >> /var/log/birthday-autoupdate.log 2>&1
EOF
chmod 644 /etc/cron.d/birthday-autoupdate
```

- Ein Merge auf den Hauptbranch ist damit spätestens 10 Minuten später live, dazu etwa eine
  Minute für `install.sh`. Andere Branches und offene Pull Requests bleiben unberührt.
- `--ff-only`: Wurde in `/opt/birthday` von Hand etwas geändert, überspringt der Job das Update,
  statt etwas zu überschreiben.
- Was passiert ist, steht in `/var/log/birthday-autoupdate.log` (nur bei echten Updates).
- Alles, was auf dem Hauptbranch landet, läuft damit automatisch als root im Container. Das
  GitHub-Konto deshalb mit 2FA schützen.
- Abschalten: `rm /etc/cron.d/birthday-autoupdate`

### Backup

Am einfachsten in der Konsole (*System → Backup herunterladen*). Im Terminal geht es so
(enthält auch Passwort-Hash und Verlauf):

```bash
tar -C /var/lib -czf ~/birthday-backup.tgz birthday
```

### Umzug auf einen neuen Server

1. Auf dem alten Server in der Konsole ein Backup herunterladen.
2. Den neuen Container wie im [Schnellstart](#schnellstart) einrichten.
3. In der neuen Konsole *System → Backup einspielen*. Der geheime Link bleibt derselbe,
   schon verschickte Links und QR-Codes funktionieren weiter.
4. In NPM den Proxy Host auf die neue Container-IP umstellen.

### Abbauen

```bash
cd /opt/birthday && ./scripts/teardown.sh
```

Das stoppt nginx und die Konsole, löscht die Web-Ordner, die nginx-Konfiguration und den Dienst
und entfernt die Firewall-Regel für Port 80 (SSH und „deny incoming“ bleiben). Deine Inhalte in
`/var/lib/birthday` bleiben. Ganz weg damit:

```bash
rm -rf /var/lib/birthday && userdel birthday && rm -f /opt/birthday/site.env /opt/birthday/letter.txt
```

Danach den Proxy Host in NPM löschen. Oder gleich den ganzen Container entsorgen
(`pct stop <ID> && pct destroy <ID>`).

---

## Testen

**Von Hand, am besten auf dem Handy:**

- [ ] `https://DOMAIN/` (ohne Geheimnis) → 404
- [ ] Der geheime Link lädt: Torte mit der richtigen Kerzenzahl, Flammen flackern
- [ ] Eine Flamme antippen: sie geht aus, ein wenig Rauch. Zwischen zwei Kerzen tippen: beide gehen aus
- [ ] Mit dem Finger seitlich über die Torte wischen: alle Kerzen auf dem Weg gehen aus; senkrecht scrollen löscht keine
- [ ] Letzte Kerze: Konfetti, dann kommt der Umschlag „Für …“
- [ ] Umschlag öffnen: Brief mit Nachricht, Brieftext, Foto(s), Unterschrift; „P.S.“ klappt auf
- [ ] „Nochmal anzünden“ setzt alles zurück
- [ ] Falls eingeschaltet: Wunsch-Kerze öffnen, Wunsch tippen, auf die Flamme tippen, „Zurück zum Brief“
- [ ] Mit Countdown: Karte mit der Zeit bis zum Geburtstag; nach Ablauf öffnet sich die Seite
- [ ] Mit Musik: startet nach dem ersten Antippen, der Knopf unten rechts schaltet sie aus
- [ ] Link in einem Chat schicken: Vorschau mit Bild, Titel „Für <Name>“, Text „Etwas für dich.“
- [ ] Browser-Konsole: keine Fehler, keine CSP-Meldungen

**Header und Firewall:**

```bash
curl -sI https://DOMAIN/<SECRET>/ | grep -iE 'content-security|strict-transport|x-frame|server'
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://DOMAIN/        # 405
curl -s -o /dev/null -w '%{http_code}\n' https://DOMAIN/.env            # 403
```

Vom LAN aus direkt `http://<Container-IP>/` → **keine Verbindung** (nur NPM darf auf Port 80).

**Automatische Tests** (lokal oder im Container):

```bash
python3 tests/admin_test.py                       # Admin-Konsole von A bis Z; braucht rsvg-convert, ImageMagick, perl
node tests/smoke.cjs "http://127.0.0.1/<SECRET>/" # die Seite im Headless-Browser (Playwright)
```

`smoke.cjs` spielt die Seite mit 390×844 (Touch) durch: alle Kerzen, Umschlag, Brief, P.S.,
Wunsch-Kerze (falls eingeschaltet), nochmal anzünden, dann Tippen zwischen zwei Kerzen, Wischen mit dem Finger,
Ziehen mit der Maus (1280×800), Tastatur und reduced motion. Er schlägt fehl bei
Konsolenfehlern, CSP-Verletzungen oder externen Requests.

---

## Fehlersuche

| Problem | Ursache und Lösung |
|---|---|
| **502 Bad Gateway** (NPM oder Cloudflare) | NPM erreicht den Container nicht. Stimmt die IP im Proxy Host? Steht in `site.env` die richtige `NPM_IP` (nur sie darf auf Port 80)? Nach einer Änderung `./scripts/install.sh`. Liegt der Container im richtigen Netz/VLAN? Test vom NPM-Host: `curl -I http://<Container-IP>/` |
| **404 auf der Domain** | Normal: Die Seite liegt nur unter `/<SECRET>/`. Den Link zeigt die Konsole oder `grep '^SECRET=' /var/lib/birthday/site.env`. |
| **`/admin/` gibt 502** | Die Konsole läuft nicht: `systemctl status birthday-admin`, Log mit `journalctl -u birthday-admin -n 50`. |
| **Setup-Code/Passwort vergessen** | `/opt/birthday/scripts/admin-reset.sh` |
| **„Zu viele Fehlversuche“** | 15 Minuten warten oder einen Browser nehmen, mit dem du schon angemeldet warst. |
| **„Sitzung abgelaufen“ beim Speichern** | Neu anmelden; die Konsole bringt dich in denselben Bereich zurück und bietet den getippten Text als Entwurf an. |
| **`git pull` fragt nach einem Passwort** | Privates Repo: Personal Access Token als Passwort (siehe Schnellstart). |
| **„Config not found“ nach Neuinstallation** | Alte Symlinks: `rm -f /opt/birthday/site.env /opt/birthday/letter.txt`, dann den Einzeiler nochmal. |
| **Umlaute kaputt** | Datei war nicht als UTF-8 gespeichert. Die Konsole liest sie trotzdem und zeigt einen Hinweis; einmal speichern repariert sie. |
| **Änderung erscheint nicht** | In der Konsole nach einer roten Meldung schauen („Details“). Die Seite lädt neue Versionen sofort, notfalls neu laden. |
| **Automatisches Update kommt nicht** | `cat /etc/cron.d/birthday-autoupdate` (drei Zeilen?), `systemctl status cron`, Log in `/var/log/birthday-autoupdate.log`. Lokale Änderungen in `/opt/birthday` blockieren `--ff-only`: `git -C /opt/birthday status`. |
| **Push-Nachricht kommt nicht** | *Test-Nachricht senden* in *Extras*; der Container braucht ausgehendes HTTPS zu ntfy.sh. |
| **Design wird abgelehnt** | Die Meldung nennt den Grund; Regeln in [DESIGNS.md](DESIGNS.md). |

Logs: `journalctl -u birthday-admin` (Konsole), `/var/log/nginx/error.log` (nginx).

---

## Technische Referenz

### Aufbau des Repos

```
site/                 eingebautes Design „Klassisch“ (index.html mit Platzhaltern, style.css, app.js,
                      cake.js zeichnet die Torte, options.json Tortenformen/Paletten, texts.json Seitentexte)
extras/               Countdown, Musik-Knopf, Diashow, Besuche (vom Build in jedes Design eingefügt)
admin/                Admin-Konsole: server.py (nur Python-Standardbibliothek), static/ (CSS, JS, Editor, QR-Code)
scripts/install.sh    komplettes Setup (idempotent)
scripts/update-site.sh Seite neu bauen und veröffentlichen
scripts/admin-reset.sh Passwort vergessen: neuer Setup-Code
scripts/teardown.sh   alles wieder abbauen (Inhalte bleiben)
scripts/publish.sh    bauen + veröffentlichen als Dienstbenutzer (nutzt die Konsole)
scripts/build.sh      nur bauen (lokale Vorschau)
scripts/lib.sh        gemeinsamer Code der Skripte
deploy/               nginx-Konfiguration, systemd-Dienst, Beispiel für pct create
tests/                admin_test.py (Konsole), smoke.cjs (Seite im Browser)
DESIGNS.md            Anleitung für eigene Designs
licenses/             Lizenzen der Schriften (SIL Open Font License 1.1)
```

### Wo liegt was im Container

| Pfad | Inhalt |
|---|---|
| `/opt/birthday` | das Repo (Code und das Design Klassisch), gehört root |
| `/var/lib/birthday/site.env`, `letter.txt` | Einstellungen und Brief |
| `/var/lib/birthday/photos/` | Fotos (`photos.json` + verkleinerte JPGs ohne Metadaten) |
| `/var/lib/birthday/signature.*`, `music.*` | Unterschrift, Musik |
| `/var/lib/birthday/texts/<design>.json` | geänderte Seitentexte pro Design |
| `/var/lib/birthday/cakes/<id>.json` | im Editor gemalte Torten |
| `/var/lib/birthday/designs/<id>/` | hochgeladene Designs |
| `/var/lib/birthday/history/` | Verlauf (Versionen und Dateien, jede nur einmal gespeichert) |
| `/var/lib/birthday/admin/` | Passwort-Hash, Setup-Code, Besuche, Hinweise (nur für `birthday` lesbar) |
| `/var/www/birthday/<SECRET>/` | die veröffentlichte Seite |
| `/var/www/birthday-preview/<id>/` | Vorschauen (nur angemeldet unter `/admin/preview/`, nach 24 h gelöscht) |

### Sicherheit

- **CSP** der Seite: `default-src 'none'`, Skripte, Styles, Bilder, Schriften und Medien nur
  vom eigenen Server, kein Inline-Code, `frame-ancestors 'none'`. Dazu `X-Frame-Options`,
  `X-Content-Type-Options`, `Referrer-Policy: no-referrer`, `Permissions-Policy`,
  `X-Robots-Tag: noindex`. Nur GET/HEAD (POST nur unter `/admin/`), Rate-Limits pro IP.
- **Konsole:** Cookies `HttpOnly`, `Secure`, `SameSite=Strict`; CSRF-Token in jedem
  Formular; fremde Herkunft (`Sec-Fetch-Site: cross-site`) wird abgelehnt. Anfragen ohne
  Anmeldung werden gar nicht erst gelesen (ausser den kleinen Login-Formularen).
- **Uploads:** Fotos werden mit ImageMagick neu geschrieben (Metadaten weg), Zips auf Pfade,
  Dateitypen, Grössen und Symlinks geprüft und vor dem Aktivieren testweise gebaut.
- **Rechte:** Die Konsole und alle Builds laufen als `birthday`. Die root-Skripte folgen keinen
  Symlinks aus dessen Ordnern.

### Lokale Vorschau

```bash
cp site.env.example site.env && ./scripts/build.sh && python3 -m http.server -d build 8000
# dann http://localhost:8000/ öffnen
```

Braucht `bash`, `perl`, `python3` und `rsvg-convert` (Fotos: ImageMagick). Die Vorschau hat
keine nginx-Header, ist also nur zum Anschauen. Ein anderes Design lokal bauen:
`BIRTHDAY_DESIGN_DIR=/pfad/zum/design ./scripts/build.sh`.
