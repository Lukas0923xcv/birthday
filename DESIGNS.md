# Designs für die Geburtstagsseite

Ein **Design** ist das komplette Aussehen und Verhalten der Seite: HTML, CSS,
JavaScript, Bilder, Schriften. Texte, Kerzenzahl, Foto und Unterschrift kommen
**nicht** ins Design. Die stellst du in der Admin-Konsole ein, und sie werden
beim Veröffentlichen über Platzhalter eingesetzt. So kannst du jederzeit das
Design wechseln, ohne etwas neu zu schreiben.

Neue Designs lädst du als **Zip-Datei** in der Admin-Konsole hoch
(`https://DOMAIN/admin/` → *Design* → *Neues Design als Zip*).

> **Schnellster Weg zu einem eigenen Design:** In der Admin-Konsole beim Design
> „Klassisch“ auf *Herunterladen* klicken. Das Zip ist eine vollständige,
> funktionierende Vorlage (inkl. dieser Anleitung). Entpacken, anpassen, wieder
> zippen, hochladen.

---

## 1. Aufbau des Zips

```
mein-design.zip
├── index.html          Pflicht. Die Seite, mit Platzhaltern (siehe 3.)
├── design.json         empfohlen. Name, Id, Beschreibung (siehe 2.)
├── style.css           beliebig viele CSS-Dateien
├── app.js              beliebig viele JS-Dateien
├── favicon.svg         optional. Wird auch zu apple-touch-icon.png gerendert
├── og.svg              optional. Wird zu og.png (1200×630) für Link-Vorschauen gerendert
├── fonts/
│   └── meine-schrift.woff2
└── img/
    └── hintergrund.webp
```

- `index.html` muss **ganz oben** im Zip liegen. Ein einzelner umschliessender
  Ordner ist auch ok (`mein-design/index.html`): so entsteht es, wenn du einen
  Ordner zippst. Der Ordner wird dann automatisch entfernt.
- Unterordner sind erlaubt und werden 1:1 übernommen.
- Alles, was die Seite braucht, **muss im Zip liegen**. Externe Dateien (Google
  Fonts, CDNs, Bilder von anderen Seiten) werden blockiert (siehe 4.).

### Erlaubte Dateien

| | |
|---|---|
| Dateitypen | `html css js mjs json svg png jpg jpeg gif webp avif ico woff woff2 ttf otf mp3 ogg m4a wav mp4 webm txt md` |
| Dateinamen | nur `A–Z a–z 0–9 . - _` (keine Leerzeichen, keine Umlaute), Gross-/Kleinschreibung zählt |
| Zip-Grösse | max. 25 MB |
| Entpackt | max. 60 MB, max. 400 Dateien, max. 20 MB pro Datei |
| Ignoriert | versteckte Dateien (`.irgendwas`), `__MACOSX/`, `.DS_Store`, `Thumbs.db` |
| Abgelehnt | Symlinks, verschlüsselte Zips, Pfade mit `..` |

`*.md`-Dateien, `design.json` und `texts.json` werden nicht mitveröffentlicht.

### Reservierte Dateinamen

Diese Dateien erzeugt der Build selbst. Liegen sie im Design, gilt:

| Datei | Herkunft |
|---|---|
| `og.png` | aus `og.svg` gerendert. Liegt eine eigene `og.png` im Zip, wird die genommen |
| `apple-touch-icon.png` | aus `favicon.svg` gerendert (180×180, Hintergrund `icon_background`). Eigene PNG hat Vorrang |
| `photo.jpg`, `photos/` | die Fotos aus der Admin-Konsole. **Nicht** im Design verwenden, wird überschrieben |
| `signature.png/.jpg/.webp` | die Unterschrift aus der Admin-Konsole. **Nicht** im Design verwenden |
| `music.mp3/.m4a/.ogg` | die Musik aus der Admin-Konsole |
| `extras.js`, `extras.css`, `extras-config.js` | Countdown, Musik-Knopf, Diashow und Besuche (siehe 3., „Extras“) |
| `texts.js`, `options.js`, `custom.js` | aus `texts.json` / `options.json` / dem Torten-Editor erzeugt |

---

## 2. design.json

```json
{
  "id": "mein-design",
  "name": "Mein Design",
  "description": "Dunkelblau mit Sternen statt Kerzen.",
  "author": "Lukas",
  "icon_background": "#102040"
}
```

| Feld | Bedeutung |
|---|---|
| `id` | Kennung, nur `a–z 0–9 -`, max. 40 Zeichen. Fehlt sie, wird sie aus dem Zip-Namen gebildet (`Mein Design.zip` → `mein-design`). `default` ist reserviert (das eingebaute Design „Klassisch“). **Gleiche Id = Update:** das alte Design wird ersetzt (ist es aktiv, wird sofort neu veröffentlicht). |
| `name` | Anzeigename in der Admin-Konsole (max. 60 Zeichen) |
| `description` | kurze Beschreibung (max. 300 Zeichen) |
| `author` | optional |
| `icon_background` | Farbe `#rrggbb` hinter dem iOS-Homescreen-Icon (transparente Ecken werden dort sonst schwarz). Standard `#ffffff` |

Ohne `design.json` funktioniert das Design trotzdem, heisst dann aber wie der Zip-Name.

---

## 3. Platzhalter in index.html

Platzhalter werden **nur in `index.html`** ersetzt, nicht in CSS/JS. Braucht
dein JavaScript einen Wert (z. B. die Kerzenzahl), leg ihn in ein Attribut und
lies ihn aus, wie das Standard-Design: `<body data-candles="__CANDLES__">` und
`document.body.dataset.candles`.

Alle Werte sind HTML-escaped, du musst nichts selbst escapen.

| Platzhalter | Wird zu | Wo verwenden |
|---|---|---|
| `__HER_NAME__` | Name des Geburtstagskinds | Text oder Attribut |
| `__YOUR_NAME__` | dein Name | Text oder Attribut |
| `__CANDLES__` | Kerzenzahl `1`–`15` | z. B. `data-candles="__CANDLES__"` |
| `__MESSAGE__` | kurze Nachricht, Zeilenumbrüche als `<br>` (kann leer sein) | nur als Inhalt eines Elements, z. B. `<p>__MESSAGE__</p>` |
| `__LETTER__` | langer Brief als `<p>…</p><p>…</p>` (kann leer sein) | nur als Inhalt, z. B. `<div class="brief">__LETTER__</div>` |
| `__PS__` | P.S.-Text, Umbrüche als `<br>` (kann leer sein) | nur als Inhalt |
| `__PS_HIDDEN__` | ` hidden` wenn kein P.S. gesetzt ist, sonst leer | direkt hinter einem Tag-Namen: `<div class="ps"__PS_HIDDEN__>` |
| `__SIGNATURE__` | `<img class="signature-img" src="signature.….png?v=…" alt="– Name">` wenn eine Unterschrift hochgeladen ist, sonst `– Dein Name` | nur als Inhalt |
| `__PHOTO__` | ein Foto: `<figure class="photo"><img src="photos/….jpg?v=…" width="…" height="…" alt="Foto"><figcaption>…</figcaption></figure>`; mehrere: eine Diashow `<div class="bday-photos"><div class="bday-track"><div class="bday-slide"><figure class="photo">…</figure></div>…</div></div>`; sonst leer | nur als Inhalt. Style `.photo` wie ein einzelnes Foto, die Diashow selbst gestaltet `extras.css` |
| `__DOMAIN__` | die Domain, z. B. `geburtstag.example.ch` | für absolute Links, v. a. `og:image` |
| `__SECRET__` | der geheime Pfad | für absolute Links: `https://__DOMAIN__/__SECRET__/` |
| `__VERSION__` | Build-Version, z. B. `20261129120000-1a2b3c4d` | Cache-Busting: `style.css?v=__VERSION__` |
| `__CAKE_STYLE__` | gewählte Tortenform, z. B. `drip` (Admin → *Torte & Farben*) | z. B. `<html data-cake="__CAKE_STYLE__">` |
| `__PALETTE__` | gewählte Farbpalette, z. B. `lavendel` | z. B. `<html data-palette="__PALETTE__">` |
| `__PALETTE_SCOPE__` | `page` (ganze Seite) oder `cake` (nur Torte) | z. B. `<html data-scope="__PALETTE_SCOPE__">` |
| `__HIDE_DECOR__` | ausgeschaltete Deko, z. B. `flowers,confetti` (sonst leer) | z. B. `<html data-hide="__HIDE_DECOR__">` |
| `__CUSTOM_COLORS__` | eigene Farben, z. B. `top=#1d3557;bg=#fde2e4` (sonst leer) | z. B. `<html data-colors="__CUSTOM_COLORS__">` |
| `__WISH__` | `on` oder `off`: Wunsch-Kerze nach dem Brief anbieten (Admin → *Seitentexte*, Standard `off`) | z. B. `<html data-wish="__WISH__">` |
| `__KICKERS__` | `on` oder `off`: kleine Zeilen über den Überschriften zeigen (Admin → *Seitentexte*, Standard `off`) | z. B. `<html data-kickers="__KICKERS__">` |

Designs mit `options.json` bekommen ausserdem `custom.js`: `window.BDAY_CUSTOM = {…};` mit der im
Torten-Editor gemalten Torte, die gerade live ist (Grundlage, Farben pro Teil, Seitenfarben, Sticker,
Text, Pinselstriche), sonst `window.BDAY_CUSTOM = null;`. `site/cake.js` zeigt, wie man sie zeichnet.

Die letzten fünf kommen aus dem Bereich *Torte & Farben* der Admin-Konsole. Eigene Designs
dürfen sie ignorieren oder für eigene Varianten nutzen.

### Extras: Countdown, Musik, Diashow, Besuche

Diese Funktionen schaltet man in der Admin-Konsole ein; der Build fügt sie dann in **jedes**
Design ein, du musst dafür nichts tun:

- vor `</head>`: `<link rel="stylesheet" href="extras.css?v=…">` und `<script src="extras-config.js?v=…"></script>`
- vor `</body>`: `<script src="extras.js?v=…" defer></script>`

Dein `index.html` braucht also ein `</head>` und ein `</body>`. Ist nichts davon eingeschaltet,
bleibt die Seite unverändert. Die Besuche-Funktion meldet „Brief geöffnet“ / „Wunsch-Kerze
angezündet“, wenn im Design Elemente mit `id="letter"` bzw. `id="wish"` ihr `hidden`-Attribut
verlieren (wie im Standard-Design); sonst nur „Seite geöffnet“. Der Countdown blendet bis zum
Zeitpunkt alles im `<body>` aus und legt eine eigene Karte darüber.

### Seitentexte: texts.json (optional)

Mit einer `texts.json` im Design lässt sich jeder Text der Seite in der Admin-Konsole ändern
(*Texte → Seitentexte*) und die Sprache umstellen. Das eingebaute Design „Klassisch“ (`site/texts.json`) zeigt, wie das aussieht.

```json
{
  "languages": ["de", "en"],
  "texts": [
    {"id": "title", "group": "Torte", "label": "Überschrift", "multiline": true,
     "de": "Wünsch dir etwas.", "en": "Make a wish."},
    {"id": "hint", "group": "Torte", "label": "Hinweis unter der Torte", "hint": "kurz halten",
     "de": "Tippe die Kerzen an, {name}", "en": "Tap the candles, {name}"}
  ]
}
```

| Feld | Bedeutung |
|---|---|
| `languages` | Sprachen, die das Design kann; die erste ist die Rückfalloption |
| `id` | `a–z 0–9 _`, max. 40 Zeichen |
| `de`, `en`, … | Standardtext pro Sprache |
| `label`, `group`, `hint` | Beschriftung, Gruppe und Hilfetext in der Admin-Konsole |
| `multiline` | `true`: mehrzeiliges Feld, Zeilenumbrüche werden zu `<br>` |

So kommen die Texte in die Seite:

- `__T_<ID>__` in `index.html` (Id in Grossbuchstaben, z. B. `__T_TITLE__`) wird zum Text,
  HTML-escaped. Geht auch in Attributen (`aria-label="__T_HINT__"`), dort aber ohne `multiline`.
- `__LANG__` wird zum Sprachcode, für `<html lang="__LANG__">`.
- `texts.js` setzt `window.BDAY_TEXTS = {"title": "…", …}` für dein JavaScript. Lade es vor
  deinem Skript: `<script src="texts.js?v=__VERSION__"></script>`.
- `{name}` und `{from}` in einem Text werden zum Namen des Geburtstagskinds und zu deinem.
- Hat das Design einen Text `photo_alt`, wird er der Alternativtext der Fotos.

Geänderte Texte speichert die Konsole in `/var/lib/birthday/texts/<design-id>.json`; leere Felder
heissen Standardtext. `texts.json` selbst wird nicht veröffentlicht. Eine Id, die in
`index.html` vorkommt, aber in `texts.json` fehlt, lässt den Build abbrechen (Tippfehler-Schutz).
Text in Bildern (z. B. `og.svg`) wird nicht übersetzt.

### Optionen: options.json

Liegt im Design eine `options.json`, schreibt der Build daraus zusätzlich `options.js`
(`window.BDAY_OPTIONS = {…};`), damit dein JavaScript die Daten ohne `fetch` hat
(die CSP verbietet `fetch`). Das eingebaute Design „Klassisch“ definiert dort seine
Tortenformen (`styles`) und Farbpaletten (`palettes`); `site/cake.js` zeichnet daraus
die Torte. Ein guter Startpunkt, wenn du eigene Varianten willst.

Unbekannte Platzhalter (`__IRGENDWAS__`) bleiben stehen. Der Build bricht ab,
wenn einer der obigen nach dem Ersetzen noch übrig ist (passiert nur bei
Tippfehlern wie `__HER_NAME_`).

**Link-Vorschau** (WhatsApp, iMessage …): übernimm die `og:`-Meta-Tags aus der
Vorlage. `og:image` muss eine **absolute** URL sein:

```html
<meta property="og:image" content="https://__DOMAIN__/__SECRET__/og.png?v=__VERSION__">
```

---

## 4. Regeln: Content-Security-Policy

Die Seite wird mit einer strengen CSP ausgeliefert. Was sie verbietet, ist im
Browser einfach kaputt (die Konsole zeigt „Refused to …“). Beim Hochladen warnt
die Admin-Konsole bei den häufigsten Fehlern.

```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self';
font-src 'self'; media-src 'self'; manifest-src 'self'; base-uri 'none';
form-action 'none'; frame-ancestors 'none'
```

| Erlaubt | Verboten |
|---|---|
| `<script src="app.js">` | `<script>…</script>` inline, `onclick="…"` und andere `on…`-Attribute, `javascript:`-Links, `eval` |
| `<link rel="stylesheet" href="style.css">` | `<style>…</style>`, `style="…"`-Attribute |
| per JS gesetzte Styles: `el.style.setProperty(…)`, `el.style.left = …`, Klassen, CSS-Variablen | `el.setAttribute('style', …)`, `innerHTML` mit `style="…"` |
| Bilder, Schriften, Audio/Video aus dem Zip | alles von anderen Domains (Google Fonts, CDNs, Analytics, YouTube) |
| Inline-`<svg>` im HTML | `data:`-URLs für Bilder/Schriften, `blob:` |
| | `fetch`/`XMLHttpRequest`/WebSockets, `<iframe>`, `<form>`-Absenden |

Weitere Hinweise:

- **Relative Pfade verwenden.** Die Seite liegt unter `https://DOMAIN/<SECRET>/`,
  also `href="style.css"`, nicht `href="/style.css"`.
- **Cache-Busting:** häng `?v=__VERSION__` an CSS/JS/Bilder in `index.html`.
  `index.html` selbst wird nie gecacht, alles andere 5 Minuten.
- **Schriften** als `.woff2` ins Zip legen und per `@font-face` mit relativer URL
  einbinden. Lizenz beachten (Google Fonts sind meist SIL OFL, Lizenztext mitliefern).
- **Audio:** Browser spielen Ton erst nach einer Berührung ab, nicht automatisch beim Laden.
- **Fotos** im Design selbst vorher verkleinern und Metadaten entfernen
  (das Foto aus der Admin-Konsole wird automatisch bereinigt, Design-Dateien nicht).
- **Mobile first:** Der Link wird fast sicher auf dem Handy geöffnet.
  `<meta name="viewport" content="width=device-width, initial-scale=1">` nicht vergessen.
- `prefers-reduced-motion` respektieren, wenn es viel Animation gibt.
- Arbeitest du mit dem `hidden`-Attribut (Brief erst später zeigen), setz
  `[hidden] { display: none !important; }` ins CSS. Sonst gewinnt z. B.
  `display: flex` und ein unsichtbares Element liegt über allem.
- **Vorschau nutzen:** In der Admin-Konsole zeigt *Vorschau* jedes Design mit deinen
  echten Texten und Fotos und denselben Sicherheits-Headern wie die Live-Seite,
  ohne den geheimen Link zu ändern. Einmal ganz durchspielen, bevor du aktivierst.

---

## 5. Minimales Beispiel

`index.html`

```html
<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>Für dich 🎂</title>
  <meta property="og:title" content="Für dich 🎂">
  <meta property="og:url" content="https://__DOMAIN__/__SECRET__/">
  <meta property="og:image" content="https://__DOMAIN__/__SECRET__/og.png?v=__VERSION__">
  <link rel="icon" href="favicon.svg?v=__VERSION__" type="image/svg+xml">
  <link rel="stylesheet" href="style.css?v=__VERSION__">
  <script src="app.js?v=__VERSION__" defer></script>
</head>
<body data-candles="__CANDLES__">
  <main>
    <h1>Alles Gute, __HER_NAME__!</h1>
    <p id="count"></p>
    <p class="message">__MESSAGE__</p>
    __PHOTO__
    <div class="letter">__LETTER__</div>
    <p class="signature">__SIGNATURE__</p>
    <p class="ps"__PS_HIDDEN__>P.S. __PS__</p>
  </main>
</body>
</html>
```

`app.js`

```js
'use strict';
const n = Number.parseInt(document.body.dataset.candles, 10) || 1;
document.getElementById('count').textContent = '🕯️'.repeat(n);
```

`style.css`, `favicon.svg`, `og.svg` (1200×630) und `design.json` dazu, zippen,
fertig.

---

## 6. Lokal testen (optional)

Ohne Server, auf dem eigenen Rechner. Braucht Linux oder WSL mit `bash` ≥ 4 und den
GNU-Werkzeugen (`find`, `tar`, `sha256sum`, `stat`), dazu `perl`, `python3` und
`rsvg-convert`; ImageMagick nur mit Foto. Auf macOS vorher `brew install bash coreutils
findutils gnu-tar librsvg` und die GNU-Varianten in den `PATH` nehmen.

```bash
git clone https://github.com/lukas0923xcv/birthday.git && cd birthday
cp site.env.example site.env
BIRTHDAY_DESIGN_DIR=/pfad/zu/mein-design ./scripts/build.sh
python3 -m http.server -d build 8000
```

Dann `http://localhost:8000/` öffnen. Diese Vorschau hat keine CSP-Header.
Prüf deshalb nach dem Hochladen auf dem Server einmal die Browser-Konsole.

Am verlässlichsten ist die *Vorschau* in der Admin-Konsole (gleiche Header wie live).
Beim Hochladen baut die Admin-Konsole das Design zuerst testweise. Schlägt das
fehl, wird es abgelehnt und die Live-Seite bleibt unverändert. Aktivieren und
Zurückwechseln geht jederzeit mit einem Klick.

---

## 7. Sicherheit

Das JavaScript eines Designs läuft auf derselben Domain wie die Admin-Konsole.
Ein bösartiges Design könnte also, während du angemeldet bist, Einstellungen
ändern. **Lade nur Designs hoch, die du selbst gebaut hast oder deren Code du
kennst.**
