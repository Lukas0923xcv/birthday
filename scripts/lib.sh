# shellcheck shell=bash
# Shared helpers for build.sh / install.sh / update-site.sh / teardown.sh.
# Source this file; do not execute it.

set -Eeuo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Built-in design ("default"). Uploaded designs live in $CONFIG_DIR/designs/<id>/.
DEFAULT_DESIGN_DIR="$REPO_DIR/site"
# On an installed server the config (site.env, letter.txt, photo, signature,
# designs, admin password) lives in STATE_DIR, owned by the service user, so the
# admin console can change it. Without STATE_DIR (local preview) the repo is used.
STATE_DIR="${STATE_DIR:-/var/lib/birthday}"
if [[ -z "${SITE_ENV:-}" ]]; then
  if [[ -f "$STATE_DIR/site.env" ]]; then SITE_ENV="$STATE_DIR/site.env"; else SITE_ENV="$REPO_DIR/site.env"; fi
fi
# BIRTHDAY_CONFIG_DIR: where letter/photo/signature/designs live, if not next to
# SITE_ENV (the admin console previews unsaved settings from a temporary copy).
CONFIG_DIR="${BIRTHDAY_CONFIG_DIR:-$(cd "$(dirname "$SITE_ENV")" && pwd -P)}"
LETTER_FILE="${LETTER_FILE:-$CONFIG_DIR/letter.txt}"
WEB_ROOT="${WEB_ROOT:-/var/www/birthday}"
SERVICE_USER="${SERVICE_USER:-birthday}"
# SITE_SRC (the design folder that gets built) is set by resolve_design.
SITE_SRC=""

NPM_IP=""   # set from site.env by load_config

log()  { printf '\033[1;35m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[warn]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[error]\033[0m %s\n' "$*" >&2; exit 1; }

require_root() {
  [[ $EUID -eq 0 ]] || die "Run this as root (e.g. sudo $0)."
}

has_systemd() { [[ -d /run/systemd/system ]]; }

# Parse site.env without executing it. Accepts KEY=value, KEY="value", KEY='value'.
load_config() {
  [[ -f "$SITE_ENV" ]] || die "Config not found: $SITE_ENV (copy site.env.example to site.env and edit it)."
  if [[ "$SITE_ENV" == "$STATE_DIR/site.env" && -L "$SITE_ENV" ]]; then die "$SITE_ENV must not be a symlink."; fi
  if command -v iconv >/dev/null && ! iconv -f UTF-8 -t UTF-8 "$SITE_ENV" >/dev/null 2>&1; then
    die "$SITE_ENV is not saved as UTF-8. Open the admin console and save once, or convert it: iconv -f CP1252 -t UTF-8 '$SITE_ENV' > /tmp/site.env && cat /tmp/site.env > '$SITE_ENV'"
  fi
  HER_NAME="" YOUR_NAME="" MESSAGE="" CANDLES="" DOMAIN="" PS="" SECRET="" PHOTO_CAPTION="" NPM_IP="" DESIGN=""
  CAKE_STYLE="" PALETTE="" PALETTE_SCOPE="" HIDE_DECOR="" CUSTOM_COLORS="" CAKE_CUSTOM="" PAGE_LANG=""
  REVEAL_AT="" REVEAL_TEXT="" MUSIC="" NOTIFY="" NOTIFY_URL="" PHOTO_AUTOPLAY="" TIMEZONE="" KICKERS="" WISH=""
  local line key val n=0
  while IFS= read -r line || [[ -n "$line" ]]; do
    n=$((n + 1))
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
    [[ "$line" =~ ^[[:space:]]*([A-Z_]+)[[:space:]]*=(.*)$ ]] || die "$SITE_ENV:$n: cannot parse line"
    key="${BASH_REMATCH[1]}"
    val="${BASH_REMATCH[2]}"
    val="${val#"${val%%[![:space:]]*}"}"   # trim leading space
    val="${val%"${val##*[![:space:]]}"}"   # trim trailing space
    if [[ ${#val} -ge 2 && ( ( "${val:0:1}" == '"' && "${val: -1}" == '"' ) || ( "${val:0:1}" == "'" && "${val: -1}" == "'" ) ) ]]; then
      val="${val:1:${#val}-2}"
    fi
    case "$key" in
      HER_NAME|YOUR_NAME|MESSAGE|CANDLES|DOMAIN|PS|SECRET|PHOTO_CAPTION|NPM_IP|DESIGN|CAKE_STYLE|PALETTE|PALETTE_SCOPE|HIDE_DECOR|CUSTOM_COLORS|CAKE_CUSTOM|PAGE_LANG|REVEAL_AT|REVEAL_TEXT|MUSIC|NOTIFY|NOTIFY_URL|PHOTO_AUTOPLAY|TIMEZONE|KICKERS|WISH) printf -v "$key" '%s' "$val" ;;
      *) warn "$SITE_ENV:$n: unknown key $key (ignored)" ;;
    esac
  done < "$SITE_ENV"

  [[ -n "$HER_NAME" ]]  || die "HER_NAME is empty in $SITE_ENV"
  [[ -n "$YOUR_NAME" ]] || die "YOUR_NAME is empty in $SITE_ENV"
  # MESSAGE is optional: with a letter.txt it can stay empty.
  if ! [[ "$CANDLES" =~ ^[0-9]{1,2}$ ]] || (( 10#$CANDLES < 1 || 10#$CANDLES > 15 )); then
    die "CANDLES must be a whole number from 1 to 15 (got '$CANDLES')"
  fi
  CANDLES=$((10#$CANDLES))
  if [[ -n "$SECRET" && ! "$SECRET" =~ ^[A-Za-z0-9_-]{16,64}$ ]]; then
    die "SECRET must be 16-64 characters of A-Z, a-z, 0-9, - or _ (or empty to generate one)"
  fi
  DOMAIN="${DOMAIN,,}"
  [[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] \
    || die "DOMAIN must be a bare host name like birthday.example.com (no https://, no path), got '$DOMAIN'"
  valid_ipv4 "$NPM_IP" \
    || die "NPM_IP must be the IPv4 address of Nginx Proxy Manager, e.g. 192.168.50.10 (got '$NPM_IP')"
  DESIGN="${DESIGN:-default}"
  [[ "$DESIGN" =~ ^[a-z0-9][a-z0-9-]{0,39}$ ]] \
    || die "DESIGN must be a design id like 'default' or 'mein-design' (got '$DESIGN')"
  # Cake style / colour palette for designs with options.json (e.g. Klassisch).
  CAKE_STYLE="${CAKE_STYLE:-klassisch}"
  PALETTE="${PALETTE:-salbei}"
  PALETTE_SCOPE="${PALETTE_SCOPE:-page}"
  [[ "$CAKE_STYLE" =~ ^[a-z0-9-]{1,40}$ ]] || die "CAKE_STYLE must be an id like 'klassisch' (got '$CAKE_STYLE')"
  [[ "$PALETTE" =~ ^[a-z0-9-]{1,40}$ ]] || die "PALETTE must be an id like 'salbei' (got '$PALETTE')"
  [[ "$PALETTE_SCOPE" == "page" || "$PALETTE_SCOPE" == "cake" ]] || die "PALETTE_SCOPE must be 'page' or 'cake' (got '$PALETTE_SCOPE')"
  # Decoration switched off, e.g. "flowers,confetti"; own colours, e.g. "top=#aabbcc;bg=#112233".
  [[ "$HIDE_DECOR" =~ ^([a-z]+(,[a-z]+)*)?$ ]] || die "HIDE_DECOR must look like 'flowers,confetti' (got '$HIDE_DECOR')"
  [[ "$CUSTOM_COLORS" =~ ^([a-z]+=#[0-9a-fA-F]{6}(;[a-z]+=#[0-9a-fA-F]{6})*)?$ ]] \
    || die "CUSTOM_COLORS must look like 'top=#aabbcc;bg=#112233' (got '$CUSTOM_COLORS')"
  # A cake painted in the admin's editor ($CONFIG_DIR/cakes/<id>.json), or empty.
  [[ "$CAKE_CUSTOM" =~ ^([a-z0-9][a-z0-9-]{0,39})?$ ]] || die "CAKE_CUSTOM must be a cake id like 'mias-torte' (got '$CAKE_CUSTOM')"
  # Language of the page texts (designs with texts.json: "de" or "en").
  PAGE_LANG="${PAGE_LANG:-de}"
  [[ "$PAGE_LANG" =~ ^[a-z]{2}$ ]] || die "PAGE_LANG must be a language code like 'de' or 'en' (got '$PAGE_LANG')"
  # Extras (all optional): countdown until REVEAL_AT, background music,
  # photo slideshow autoplay, visit notifications (see the admin console).
  [[ "$REVEAL_AT" =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?([+-][0-9]{2}:[0-9]{2}|Z))?$ ]] \
    || die "REVEAL_AT must look like 2026-12-24T00:00+01:00 or be empty (got '$REVEAL_AT')"
  MUSIC="${MUSIC:-on}" NOTIFY="${NOTIFY:-off}" PHOTO_AUTOPLAY="${PHOTO_AUTOPLAY:-off}"
  # Small uppercase lines above the headings ("Zum Geburtstag"); off unless switched on.
  KICKERS="${KICKERS:-off}"
  # Wish candle after the letter (button "Wünsch dir etwas"); off unless switched on.
  WISH="${WISH:-off}"
  local k
  for k in MUSIC NOTIFY PHOTO_AUTOPLAY KICKERS WISH; do
    [[ "${!k}" == on || "${!k}" == off ]] || die "$k must be 'on' or 'off' (got '${!k}')"
  done
  [[ -z "$NOTIFY_URL" || "$NOTIFY_URL" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?$ ]] \
    || die "NOTIFY_URL must be an https:// address like https://ntfy.sh/my-topic (got '$NOTIFY_URL')"
}

# Pick the design folder to build: BIRTHDAY_DESIGN_DIR (for testing a design
# locally), else DESIGN from site.env ("default" = site/ in the repo).
resolve_design() {
  if [[ -n "${BIRTHDAY_DESIGN_DIR:-}" ]]; then
    SITE_SRC="$(cd "$BIRTHDAY_DESIGN_DIR" && pwd -P)" || die "BIRTHDAY_DESIGN_DIR not found: $BIRTHDAY_DESIGN_DIR"
  elif [[ "$DESIGN" == "default" ]]; then
    SITE_SRC="$DEFAULT_DESIGN_DIR"
  else
    SITE_SRC="$CONFIG_DIR/designs/$DESIGN"
    [[ -d "$SITE_SRC" ]] || die "Design '$DESIGN' not found in $CONFIG_DIR/designs/ (set DESIGN=\"default\" in $SITE_ENV)"
  fi
  [[ -f "$SITE_SRC/index.html" ]] || die "Design $SITE_SRC has no index.html"
  # Background for the iOS home-screen icon (transparent corners turn black there).
  ICON_BG="#ffffff"
  if [[ -f "$SITE_SRC/design.json" ]]; then
    local bg
    bg="$(grep -oE '"icon_background"[[:space:]]*:[[:space:]]*"#[0-9A-Fa-f]{6}"' "$SITE_SRC/design.json" | grep -oE '#[0-9A-Fa-f]{6}' | head -n1 || true)"
    if [[ -n "$bg" ]]; then ICON_BG="$bg"; fi
  fi
}

valid_ipv4() {
  local ip="$1" o
  [[ "$ip" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
  for o in "${BASH_REMATCH[@]:1}"; do (( 10#$o <= 255 )) || return 1; done
}

# Read only NPM_IP from site.env (for teardown, which must not die on a broken config).
read_npm_ip() {
  [[ -f "$SITE_ENV" ]] || return 0
  local v
  v="$(sed -nE 's/^[[:space:]]*NPM_IP[[:space:]]*=[[:space:]]*["'"'"']?([0-9.]+)["'"'"']?[[:space:]]*$/\1/p' "$SITE_ENV" | tail -n1)"
  if valid_ipv4 "$v"; then printf '%s' "$v"; fi
}

# Perl program that fills in the placeholders (HTML-escaped).
# perl-base is part of every Debian install, so no extra dependency.
read -r -d '' SUBST_PERL <<'PERL' || true
sub esc {
  my $s = shift;
  $s =~ s/&/&amp;/g; $s =~ s/</&lt;/g; $s =~ s/>/&gt;/g;
  $s =~ s/"/&quot;/g; $s =~ s/'/&#39;/g;
  $s =~ s/__/_&#95;/g;   # user text can never look like a __PLACEHOLDER__
  return $s;
}
BEGIN {
  %v = map { $_ => esc($ENV{"B_$_"} // '') } qw(HER_NAME YOUR_NAME MESSAGE CANDLES DOMAIN VERSION PS SECRET PHOTO_CAPTION CAKE_STYLE PALETTE PALETTE_SCOPE HIDE_DECOR CUSTOM_COLORS KICKERS WISH);
  $v{MESSAGE} =~ s/\\n/<br>/g;   # a literal \n in site.env becomes a line break
  $v{PS} =~ s/\\n/<br>/g;
  $v{PS_HIDDEN} = length($v{PS}) ? '' : ' hidden';

  # Signature: handwritten image if one was provided, otherwise the name in script.
  my $sig = $ENV{B_SIGNATURE_FILE} // '';
  $v{SIGNATURE} = $sig
    ? qq{<img class="signature-img" src="$sig?v=$v{VERSION}" alt="– $v{YOUR_NAME}">}
    : "– $v{YOUR_NAME}";

  # Photo(s): HTML built and escaped by EXTRAS_PY (one photo or a slideshow).
  $v{PHOTO} = $ENV{B_PHOTO_HTML} // '';

  # Optional long letter (letter.txt): blank line = new paragraph, newline = <br>.
  my $l = $ENV{B_LETTER} // '';
  $l =~ s/\r//g;
  $l =~ s/^\s+|\s+$//g;
  my @paras = grep { length } map { my $p = $_; $p =~ s/^\s+|\s+$//g; $p } split /\n[ \t]*\n/, $l;
  $v{LETTER} = join "\n        ", map { my $p = esc($_); $p =~ s/\n/<br>/g; "<p>$p</p>" } @paras;
}
s/__(HER_NAME|YOUR_NAME|MESSAGE|CANDLES|DOMAIN|VERSION|LETTER|PS_HIDDEN|PS|SIGNATURE|SECRET|CAKE_STYLE|PALETTE_SCOPE|PALETTE|HIDE_DECOR|CUSTOM_COLORS|KICKERS|WISH|PHOTO)__/$v{$1}/g;
PERL

# Python program that fills the page texts of designs with texts.json:
#   __T_<ID>__ in index.html (HTML-escaped, "\n" -> <br>; a space inside a
#   tag's attributes or <title>, where <br> would show literally), __LANG__, and
#   texts.js (window.BDAY_TEXTS) for the design's JavaScript.
#   {name} / {from} in a text become HER_NAME / YOUR_NAME.
read -r -d '' TEXTS_PY <<'PYTHON' || true
import html, json, os, re, sys
spec_path, page_path, js_path, over_path, lang = sys.argv[1:6]
with open(spec_path, encoding="utf-8") as f:
    spec = json.load(f)
over = {}
if over_path and os.path.isfile(over_path) and not os.path.islink(over_path):
    try:
        with open(over_path, encoding="utf-8", errors="replace") as f:
            over = json.load(f)
    except ValueError:
        print(f"[warn] {over_path} is not valid JSON, using the default texts", file=sys.stderr)
    if not isinstance(over, dict):
        over = {}
langs = spec.get("languages") or ["de"]
if lang not in langs:
    lang = langs[0]
her, you = os.environ.get("B_HER_NAME", ""), os.environ.get("B_YOUR_NAME", "")
vals = {}
for t in spec.get("texts", []):
    tid = t["id"]
    v = over.get(tid)
    if not isinstance(v, str) or not v.strip():
        v = t.get(lang) or t.get(langs[0]) or ""
    vals[tid] = re.sub(r"\{(name|from)\}", lambda m: her if m.group(1) == "name" else you, v)
def esc(s, inline=False):
    s = html.escape(s, quote=True).replace("__", "_&#95;")
    return re.sub(r"\s*\n\s*", " ", s) if inline else s.replace("\n", "<br>")
with open(page_path, encoding="utf-8") as f:
    page = f.read()
def in_attr_or_title(pos):
    before = page[:pos]
    in_tag = before.rfind("<") > before.rfind(">")
    in_title = before.lower().rfind("<title") > before.lower().rfind("</title")
    return in_tag or in_title
def fill(m):
    tid = m.group(1).lower()
    return esc(vals[tid], in_attr_or_title(m.start())) if tid in vals else m.group(0)
page = re.sub(r"__T_([A-Z0-9_]+)__", fill, page)
page = page.replace("__LANG__", html.escape(lang))
with open(page_path, "w", encoding="utf-8") as f:
    f.write(page)
with open(js_path, "w", encoding="utf-8") as f:
    f.write("window.BDAY_TEXTS = " + json.dumps(vals, ensure_ascii=True) + ";\n")
PYTHON

# Python program for the photo block and the page extras.
#   photos OUT VERSION PHOTOS_JSON LEGACY_SIZE -> prints the __PHOTO__ HTML
#     (copies $CONFIG_DIR/photos/<id>.jpg; one photo = a polaroid, more = a slideshow)
#   extras OUT VERSION EXTRAS_DIR -> extras-config.js + extras.js/.css and
#     their tags in index.html, only if an extra is in use.
read -r -d '' EXTRAS_PY <<'PYTHON' || true
import html, json, os, re, shutil, sys
mode, out, version = sys.argv[1:4]
env = os.environ
lang = env.get("B_LANG", "de")
def esc(s):
    return html.escape(s, quote=True).replace("__", "_&#95;")
if mode == "photos":
    photos_json, legacy_size = sys.argv[4:6]
    items = []
    if photos_json:
        with open(photos_json, encoding="utf-8") as f:
            data = json.load(f)
        for it in (data.get("items") or [])[:12] if isinstance(data, dict) else []:
            if not isinstance(it, dict):
                continue
            pid = str(it.get("id", ""))
            src = os.path.join(os.path.dirname(photos_json), pid + ".jpg")
            if not re.fullmatch(r"[a-z0-9]{8,32}", pid) or os.path.islink(src) or not os.path.isfile(src):
                print(f"[warn] photo {pid!r} is missing, skipped", file=sys.stderr)
                continue
            os.makedirs(os.path.join(out, "photos"), exist_ok=True)
            shutil.copyfile(src, os.path.join(out, "photos", pid + ".jpg"))
            w, h = it.get("w"), it.get("h")
            size = (w, h) if isinstance(w, int) and isinstance(h, int) and 0 < w < 20000 and 0 < h < 20000 else None
            items.append((f"photos/{pid}.jpg", size, str(it.get("caption") or "")[:200]))
    elif legacy_size:
        w, h = (int(x) for x in legacy_size.split())
        items.append(("photo.jpg", (w, h), env.get("B_PHOTO_CAPTION", "")))
    # alt text: the design's photo_alt text (filled in later by TEXTS_PY) or a default
    word = env.get("B_PHOTO_ALT_RAW") or ("Foto" if lang == "de" else "Photo")
    def fig(src, size, cap, alt, lazy):
        dims = f' width="{size[0]}" height="{size[1]}"' if size else ""
        more = ' loading="lazy"' if lazy else ""
        cap = f"<figcaption>{esc(cap)}</figcaption>" if cap.strip() else ""
        return f'<figure class="photo"><img src="{src}?v={esc(version)}"{dims} alt="{alt}" decoding="async"{more}>{cap}</figure>'
    if len(items) == 1:
        print(fig(*items[0], word, False), end="")
    elif items:
        n = len(items)
        slides = "".join(f'<div class="bday-slide">{fig(src, size, cap, f"{word} {i}/{n}", i > 1)}</div>'
                         for i, (src, size, cap) in enumerate(items, 1))
        label = f"{n} Fotos: wischen zum Blättern" if lang == "de" else f"{n} photos: swipe to browse"
        print(f'<div class="bday-photos" data-count="{n}"><div class="bday-track" tabindex="0" role="group" '
              f'aria-label="{esc(label)}">{slides}</div></div>', end="")
elif mode == "extras":
    extras_dir = sys.argv[4]
    page_path = os.path.join(out, "index.html")
    with open(page_path, encoding="utf-8") as f:
        page = f.read()
    reveal, music = env.get("B_REVEAL_AT", ""), env.get("B_MUSIC_FILE", "")
    notify = env.get("B_NOTIFY") == "on" and env.get("BIRTHDAY_PREVIEW") != "1"
    slides = 'class="bday-photos"' in page
    if not (reveal or music or notify or slides):
        sys.exit(0)
    cfg = {"lang": lang, "reveal": reveal or None, "revealText": env.get("B_REVEAL_TEXT") or None,
           "name": env.get("B_HER_NAME", ""), "music": f"{music}?v={version}" if music else None,
           "notify": notify, "autoplay": env.get("B_PHOTO_AUTOPLAY") == "on", "preview": env.get("BIRTHDAY_PREVIEW") == "1"}
    with open(os.path.join(out, "extras-config.js"), "w", encoding="utf-8") as f:
        f.write("window.BDAY_EXTRAS = " + json.dumps(cfg, ensure_ascii=True) + ";\n"
                "(function () {\n"
                "  var r = window.BDAY_EXTRAS.reveal && Date.parse(window.BDAY_EXTRAS.reveal);\n"
                "  if (r && Date.now() < r) document.documentElement.classList.add('bday-locked');\n"
                "})();\n")
    for name in ("extras.js", "extras.css"):
        shutil.copyfile(os.path.join(extras_dir, name), os.path.join(out, name))
    v = esc(version)
    head = (f'<link rel="stylesheet" href="extras.css?v={v}">\n'
            f'<script src="extras-config.js?v={v}"></script>\n')
    tail = f'<script src="extras.js?v={v}" defer></script>\n'
    m = re.search(r"</head\s*>", page, re.I)
    page = page[:m.start()] + head + page[m.start():] if m else head + page
    ends = [m.start() for m in re.finditer(r"</body\s*>", page, re.I)]
    page = page[:ends[-1]] + tail + page[ends[-1]:] if ends else page + tail
    with open(page_path, "w", encoding="utf-8") as f:
        f.write(page)
PYTHON

# build_site OUT_DIR  -> writes the finished site into OUT_DIR, sets VERSION.
# Builds the active design (see resolve_design): every file of the design is
# copied, placeholders are filled in index.html only, og.svg/favicon.svg are
# rendered to og.png/apple-touch-icon.png unless the design ships PNGs itself.
build_site() {
  local out="$1"
  command -v rsvg-convert >/dev/null || die "rsvg-convert not found (apt install librsvg2-bin)."
  command -v perl >/dev/null || die "perl not found."
  load_config
  resolve_design
  log "Design: $DESIGN ($SITE_SRC)"

  ensure_secret

  # Photos/signatures copied into the repo after the config moved to STATE_DIR are not used.
  local f
  if [[ "$CONFIG_DIR" != "$REPO_DIR" ]]; then
    for f in "$REPO_DIR"/photo.* "$REPO_DIR"/signature.*; do
      [[ -f "$f" ]] && warn "Ignoring $f: photos and signatures belong in $CONFIG_DIR (or upload them in the admin console)."
    done
    if [[ -f "$REPO_DIR/letter.txt" && ! -L "$REPO_DIR/letter.txt" ]]; then
      warn "Ignoring $REPO_DIR/letter.txt: the letter in use is $LETTER_FILE (or edit it in the admin console)."
    fi
  fi

  # Photos: $CONFIG_DIR/photos/ (admin console; already scaled and stripped
  # of all metadata on upload; two or more become a slideshow).
  # Otherwise the single photo.jpg/.jpeg/.png/.webp next to site.env: it is
  # rotated upright, scaled to at most 1400 px and stripped of ALL metadata
  # (EXIF incl. GPS location) before it is published.
  command -v python3 >/dev/null || die "python3 not found (apt install python3)."
  local photos_json="" photo_src="" ext
  if [[ -f "$CONFIG_DIR/photos/photos.json" && ! -L "$CONFIG_DIR/photos/photos.json" && ! -L "$CONFIG_DIR/photos" ]] \
     && grep -q '"id"' "$CONFIG_DIR/photos/photos.json"; then
    photos_json="$CONFIG_DIR/photos/photos.json"
    log "Using photos from $CONFIG_DIR/photos"
  else
    for ext in jpg jpeg png webp; do
      if [[ -f "$CONFIG_DIR/photo.$ext" ]]; then photo_src="$CONFIG_DIR/photo.$ext"; break; fi
    done
  fi
  # Background music (admin console: Fotos & Musik), unless MUSIC=off.
  local music_src=""
  if [[ "$MUSIC" == on ]]; then
    for ext in mp3 m4a ogg; do
      if [[ -f "$CONFIG_DIR/music.$ext" && ! -L "$CONFIG_DIR/music.$ext" ]]; then music_src="$CONFIG_DIR/music.$ext"; break; fi
    done
  fi
  if [[ -n "$music_src" ]]; then
    (( $(stat -c %s "$music_src") <= 15000000 )) || die "$music_src is larger than 15 MB, please use a smaller file."
    log "Using music $music_src"
  fi
  if [[ -n "$photo_src" ]]; then
    IM="$(imagemagick_cmd)" || die "Found $photo_src but ImageMagick is missing (apt install imagemagick)."
    log "Using photo $photo_src (metadata will be removed)"
  fi

  # Optional handwritten signature: signature.png/.jpg/.jpeg/.webp next to site.env.
  local sig_src="" sig_name=""
  for ext in png jpg jpeg webp; do
    if [[ -f "$CONFIG_DIR/signature.$ext" ]]; then sig_src="$CONFIG_DIR/signature.$ext"; sig_name="signature.$ext"; break; fi
  done
  if [[ -n "$sig_src" ]]; then
    (( $(stat -c %s "$sig_src") <= 3000000 )) || die "$sig_src is larger than 3 MB, please shrink it."
    log "Using handwritten signature $sig_src"
  fi

  # Painted cake from the editor (only designs with options.json use it).
  # BIRTHDAY_CUSTOM_CAKE_FILE: an unsaved cake for an admin preview.
  local custom_file=""
  if [[ -f "$SITE_SRC/options.json" && -n "$CAKE_CUSTOM" ]]; then
    custom_file="${BIRTHDAY_CUSTOM_CAKE_FILE:-$CONFIG_DIR/cakes/$CAKE_CUSTOM.json}"
    [[ -f "$custom_file" && ! -L "$custom_file" ]] \
      || die "Painted cake '$CAKE_CUSTOM' not found ($custom_file). Set CAKE_CUSTOM=\"\" in $SITE_ENV or save it again in the editor."
    log "Using painted cake $CAKE_CUSTOM"
  fi

  # Page texts (designs with texts.json): defaults per language, overrides
  # from the admin in $CONFIG_DIR/texts/<design>.json (BIRTHDAY_TEXTS_FILE: unsaved, for previews).
  local texts_file=""
  if [[ -f "$SITE_SRC/texts.json" ]]; then
    command -v python3 >/dev/null || die "python3 is needed to build designs with texts.json (apt install python3)."
    local texts_id
    if [[ "$SITE_SRC" == "$DEFAULT_DESIGN_DIR" ]]; then texts_id="default"; else texts_id="$(basename "$SITE_SRC")"; fi
    texts_file="${BIRTHDAY_TEXTS_FILE:-$CONFIG_DIR/texts/$texts_id.json}"
    if [[ -L "$texts_file" || ! -f "$texts_file" ]]; then texts_file=""; fi
  fi

  # Version = UTC timestamp + short hash of design files and config.
  # Changes on every install/update, so browsers always fetch the matching app.js/style.css.
  local hash
  hash="$(
    { (cd "$SITE_SRC" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r cat)
      printf '%s\0' "$DESIGN" "$HER_NAME" "$YOUR_NAME" "$MESSAGE" "$CANDLES" "$DOMAIN" "$PS" "$CAKE_STYLE" "$PALETTE" "$PALETTE_SCOPE" "$HIDE_DECOR" "$CUSTOM_COLORS" "$KICKERS" "$WISH"
      if [[ -f "$LETTER_FILE" ]]; then cat "$LETTER_FILE"; fi
      if [[ -n "$sig_src" ]]; then cat "$sig_src"; fi
      if [[ -n "$photo_src" ]]; then cat "$photo_src"; fi
      if [[ -n "$photos_json" ]]; then cat "$photos_json" "$CONFIG_DIR"/photos/*.jpg 2>/dev/null || true; fi
      if [[ -n "$music_src" ]]; then cat "$music_src"; fi
      cat "$REPO_DIR/extras/extras.js" "$REPO_DIR/extras/extras.css"
      printf '%s\0' "$REVEAL_AT" "$REVEAL_TEXT" "$MUSIC" "$NOTIFY" "$PHOTO_AUTOPLAY" "${BIRTHDAY_PREVIEW:-}"
      if [[ -n "$custom_file" ]]; then cat "$custom_file"; fi
      if [[ -n "$texts_file" ]]; then cat "$texts_file"; fi
      printf '%s\0' "$PAGE_LANG"
      printf '%s\0' "$SECRET" "$PHOTO_CAPTION"; } | sha256sum | cut -c1-8
  )"
  VERSION="$(date -u +%Y%m%d%H%M%S)-$hash"

  rm -rf "$out"
  mkdir -p "$out"
  # All design files except index.html (filled in below), design.json and
  # docs. Regular files only: symlinks are never followed or copied.
  (cd "$SITE_SRC" && find . -type f ! -path './index.html' ! -path './design.json' ! -path './texts.json' ! -name '*.md' ! -name '.*' -print0 \
    | tar --null -T - -cf -) | tar -C "$out" --no-same-owner -xf -
  if [[ -n "$sig_src" ]]; then
    # Like the photo: upright and without EXIF/GPS (a phone photo of the signature).
    IM="$(imagemagick_cmd)" || die "Found $sig_src but ImageMagick is missing (apt install imagemagick)."
    "$IM" "$sig_src" -auto-orient -strip "$out/$sig_name" || die "Could not process $sig_src"
  fi
  local photo_size="" photo_html=""
  if [[ -n "$photo_src" ]]; then
    "$IM" "$photo_src" -auto-orient -resize '1400x1400>' -strip -interlace Plane -quality 82 "$out/photo.jpg" \
      || die "Could not process $photo_src"
    photo_size="$("$IM" "$out/photo.jpg" -format '%w %h' info:)"
  fi
  local alt_raw=""
  if [[ -f "$SITE_SRC/texts.json" ]] && grep -q '"photo_alt"' "$SITE_SRC/texts.json"; then alt_raw="__T_PHOTO_ALT__"; fi
  photo_html="$(B_LANG="$PAGE_LANG" B_PHOTO_CAPTION="$PHOTO_CAPTION" B_PHOTO_ALT_RAW="$alt_raw" \
    python3 -I -c "$EXTRAS_PY" photos "$out" "$VERSION" "$photos_json" "$photo_size")" \
    || die "Could not prepare the photos."
  local music_name=""
  if [[ -n "$music_src" ]]; then
    music_name="music.${music_src##*.}"
    cp "$music_src" "$out/$music_name"
  fi

  local letter=""
  if [[ -f "$LETTER_FILE" ]]; then
    if command -v iconv >/dev/null && ! iconv -f UTF-8 -t UTF-8 "$LETTER_FILE" >/dev/null 2>&1; then
      warn "$LETTER_FILE is not UTF-8; reading it as Windows-1252 (save it as UTF-8 to silence this)."
      letter="$(iconv -f CP1252 -t UTF-8 "$LETTER_FILE")"
    else
      letter="$(cat "$LETTER_FILE")"
    fi
    log "Using letter from $LETTER_FILE"
  fi

  B_HER_NAME="$HER_NAME" B_YOUR_NAME="$YOUR_NAME" B_MESSAGE="$MESSAGE" \
  B_CANDLES="$CANDLES" B_DOMAIN="$DOMAIN" B_VERSION="$VERSION" B_LETTER="$letter" B_PS="$PS" B_SIGNATURE_FILE="$sig_name" \
  B_SECRET="$SECRET" B_PHOTO_CAPTION="$PHOTO_CAPTION" B_PHOTO_HTML="$photo_html" \
  B_CAKE_STYLE="$CAKE_STYLE" B_PALETTE="$PALETTE" B_PALETTE_SCOPE="$PALETTE_SCOPE" \
  B_HIDE_DECOR="$HIDE_DECOR" B_CUSTOM_COLORS="$CUSTOM_COLORS" B_KICKERS="$KICKERS" B_WISH="$WISH" \
    perl -pe "$SUBST_PERL" "$SITE_SRC/index.html" > "$out/index.html"

  if [[ -f "$SITE_SRC/texts.json" ]]; then
    B_HER_NAME="$HER_NAME" B_YOUR_NAME="$YOUR_NAME" python3 -I -c "$TEXTS_PY" \
      "$SITE_SRC/texts.json" "$out/index.html" "$out/texts.js" "$texts_file" "$PAGE_LANG" \
      || die "Could not fill in the page texts ($SITE_SRC/texts.json)."
  fi

  B_LANG="$PAGE_LANG" B_HER_NAME="$HER_NAME" B_REVEAL_AT="$REVEAL_AT" B_REVEAL_TEXT="$REVEAL_TEXT" \
  B_MUSIC_FILE="$music_name" B_NOTIFY="$NOTIFY" B_PHOTO_AUTOPLAY="$PHOTO_AUTOPLAY" \
    python3 -I -c "$EXTRAS_PY" extras "$out" "$VERSION" "$REPO_DIR/extras" \
    || die "Could not add the page extras (countdown, music, slideshow)."

  if grep -qE '__(HER_NAME|YOUR_NAME|MESSAGE|CANDLES|DOMAIN|VERSION|LETTER|PS_HIDDEN|PS|SIGNATURE|SECRET|CAKE_STYLE|PALETTE_SCOPE|PALETTE|HIDE_DECOR|CUSTOM_COLORS|KICKERS|WISH|PHOTO|LANG|T_[A-Z0-9_]+)__' "$out/index.html"; then
    die "Placeholder left in index.html after substitution: $(grep -oE '__[A-Z0-9_]+__' "$out/index.html" | sort -u | tr '\n' ' ')"
  fi

  # Design options (cake styles, palettes …): options.json -> options.js for the page.
  if [[ -f "$SITE_SRC/options.json" ]]; then
    { printf 'window.BDAY_OPTIONS = '; cat "$SITE_SRC/options.json"; printf ';\n'; } > "$out/options.js"
    if [[ -n "$custom_file" ]]; then
      { printf 'window.BDAY_CUSTOM = '; cat "$custom_file"; printf ';\n'; } > "$out/custom.js"
    else
      printf 'window.BDAY_CUSTOM = null;\n' > "$out/custom.js"
    fi
  fi

  if [[ -f "$SITE_SRC/og.svg" && ! -f "$SITE_SRC/og.png" ]]; then
    rsvg-convert -w 1200 -h 630 -o "$out/og.png" "$SITE_SRC/og.svg" || die "Could not render og.svg"
  fi
  if [[ -f "$SITE_SRC/favicon.svg" && ! -f "$SITE_SRC/apple-touch-icon.png" ]]; then
    # iOS draws transparent corners black, so give the icon a solid background.
    rsvg-convert -w 180 -h 180 -b "$ICON_BG" -o "$out/apple-touch-icon.png" "$SITE_SRC/favicon.svg" \
      || die "Could not render favicon.svg"
  fi
}

# deploy_site -> build and swap into $WEB_ROOT/$SECRET (644/755).
# Works as root (install.sh, update-site.sh) and as the service user (admin
# console via publish.sh). Only one deploy runs at a time (lock on CONFIG_DIR).
deploy_site() {
  local staging
  exec 9<"$CONFIG_DIR"
  flock -w 180 9 || die "Another deploy is still running."
  BUILD_TMP="$(mktemp -d)"
  trap 'rm -rf "${BUILD_TMP:-}"' EXIT
  build_site "$BUILD_TMP/site"

  mkdir -p "$WEB_ROOT"
  # Staging lives inside WEB_ROOT (same filesystem, so the swap is a rename).
  # Its name starts with a dot, which nginx never serves.
  staging="$WEB_ROOT/.staging-$$"
  rm -rf "$staging"
  cp -r "$BUILD_TMP/site" "$staging"
  find "$staging" -type d -exec chmod 755 {} +
  find "$staging" -type f -exec chmod 644 {} +

  # The site lives only under /<SECRET>/; the web root itself stays empty (404).
  if [[ -d "$WEB_ROOT/$SECRET" ]] && mv -T --exchange "$staging" "$WEB_ROOT/$SECRET" 2>/dev/null; then
    rm -rf "$staging"                       # now holds the previous version
  else
    # No RENAME_EXCHANGE (older coreutils, ZFS): move the live folder aside
    # first, so the link is only missing between two renames and the old
    # version comes back if the second one fails.
    local previous="$WEB_ROOT/.previous-$$"
    if [[ -d "$WEB_ROOT/$SECRET" ]]; then mv -T "$WEB_ROOT/$SECRET" "$previous"; fi
    if ! mv -T "$staging" "$WEB_ROOT/$SECRET"; then
      [[ -d "$previous" ]] && mv -T "$previous" "$WEB_ROOT/$SECRET"
      die "Could not put the new site in place; the previous version is still live."
    fi
  fi
  # Remove everything else (old secret paths after a new link, leftovers).
  find "$WEB_ROOT" -mindepth 1 -maxdepth 1 ! -name "$SECRET" -exec rm -rf {} +
  chmod 755 "$WEB_ROOT"
  if [[ $EUID -eq 0 ]]; then
    if id "$SERVICE_USER" >/dev/null 2>&1; then
      chown -R "$SERVICE_USER:$SERVICE_USER" "$WEB_ROOT"
    else
      chown -R root:root "$WEB_ROOT"
    fi
  fi
  log "Site deployed to $WEB_ROOT/$SECRET (version $VERSION)"
  # Release the lock, so processes started later (e.g. nginx) do not inherit it.
  exec 9<&-
}

# Make sure nginx.conf contains exactly one active "server_tokens off;".
ensure_server_tokens_off() {
  local conf=/etc/nginx/nginx.conf
  [[ -f "$conf" ]] || die "$conf not found"
  if grep -qE '^[[:space:]]*server_tokens[[:space:]]' "$conf"; then
    sed -i -E 's/^([[:space:]]*)server_tokens[[:space:]]+[^;]*;/\1server_tokens off;/' "$conf"
  elif grep -qE '^[[:space:]]*#[[:space:]]*server_tokens[[:space:]]' "$conf"; then
    sed -i -E '0,/^([[:space:]]*)#[[:space:]]*server_tokens[[:space:]]+[^;]*;/s//\1server_tokens off;/' "$conf"
  else
    sed -i -E '0,/^[[:space:]]*http[[:space:]]*\{/s//&\n\tserver_tokens off;/' "$conf"
  fi
  grep -qE '^[[:space:]]*server_tokens off;' "$conf" || die "Could not set server_tokens off in $conf"
}

nginx_reload() {
  nginx -t
  if has_systemd; then
    systemctl enable nginx >/dev/null 2>&1 || true
    if systemctl is-active --quiet nginx; then systemctl reload nginx; else systemctl start nginx; fi
  else
    if [[ -f /run/nginx.pid ]] && kill -0 "$(cat /run/nginx.pid)" 2>/dev/null; then nginx -s reload; else nginx; fi
  fi
}

check_title() {
  local page title code
  for _ in 1 2 3 4 5; do
    if page="$(curl -fsS --max-time 5 "http://127.0.0.1/$SECRET/")"; then
      title="$(printf '%s' "$page" | tr '\n' ' ' | grep -oiE '<title[^>]*>[^<]*</title>' | head -n1 || true)"
      log "HTTP check OK${title:+: $title}"
      for _ in 1 2 3 4 5; do  # right after a reload old workers may still answer
        code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1/)"
        [[ "$code" == "404" ]] && break
        sleep 1
      done
      [[ "$code" == "404" ]] || warn "Expected 404 for the bare domain, got $code"
      printf '\n  \033[1mLink zum Verschicken:\033[0m  https://%s/%s/\n\n' "$DOMAIN" "$SECRET"
      return 0
    fi
    sleep 1
  done
  die "HTTP check failed: http://127.0.0.1/$SECRET/ did not answer with a page"
}

# Generate the secret path once and store it in site.env.
ensure_secret() {
  [[ -n "$SECRET" ]] && return 0
  SECRET="$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-24)"
  [[ ${#SECRET} -eq 24 ]] || die "Could not generate a secret"
  printf '\n# Secret path of the page (generated %s). Changing it invalidates the old link.\nSECRET="%s"\n' \
    "$(date -u +%Y-%m-%d)" "$SECRET" >> "$SITE_ENV"
  log "Generated a secret link and saved it in $SITE_ENV"
}

imagemagick_cmd() {
  local c
  for c in magick convert convert-im7.q16 convert-im6.q16; do
    if command -v "$c" >/dev/null 2>&1; then echo "$c"; return 0; fi
  done
  return 1
}

# ---------------------------------------------------------------------------
# Admin console: service user, state directory, setup code, systemd unit.
# ---------------------------------------------------------------------------

ADMIN_URL_LOCAL="http://127.0.0.1:8081/admin/"

ensure_service_user() {
  if ! id "$SERVICE_USER" >/dev/null 2>&1; then
    log "Creating system user $SERVICE_USER"
    useradd --system --user-group --home-dir "$STATE_DIR" --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
  fi
}

# Move the config from the repo (/opt/birthday/site.env, letter.txt, photo.*,
# signature.*) to STATE_DIR once. site.env and letter.txt in the repo become
# symlinks, so "nano /opt/birthday/site.env" keeps working.
migrate_config_to_state() {
  local l
  for l in site.env letter.txt; do   # dangling links from a removed earlier install
    if [[ -L "$REPO_DIR/$l" && ! -e "$REPO_DIR/$l" ]]; then
      rm -f "$REPO_DIR/$l"
      warn "Removed the stale link $REPO_DIR/$l (its target in $STATE_DIR is gone)"
    fi
  done
  [[ -L "$STATE_DIR" ]] && die "$STATE_DIR must not be a symlink"
  mkdir -p "$STATE_DIR/designs" "$STATE_DIR/admin" "$STATE_DIR/cakes"
  if [[ ! -f "$STATE_DIR/site.env" ]]; then
    [[ -f "$REPO_DIR/site.env" ]] || die "Config not found: $REPO_DIR/site.env (copy site.env.example to site.env and edit it)."
    log "Moving the config to $STATE_DIR (the admin console edits it there)"
    cp "$REPO_DIR/site.env" "$STATE_DIR/site.env"
    ln -sfn "$STATE_DIR/site.env" "$REPO_DIR/site.env"
    if [[ -f "$REPO_DIR/letter.txt" && ! -L "$REPO_DIR/letter.txt" ]]; then
      cp "$REPO_DIR/letter.txt" "$STATE_DIR/letter.txt"
      ln -sfn "$STATE_DIR/letter.txt" "$REPO_DIR/letter.txt"
    fi
    local f
    for f in "$REPO_DIR"/photo.* "$REPO_DIR"/signature.*; do
      [[ -f "$f" && ! -L "$f" ]] && mv "$f" "$STATE_DIR/"
    done
  elif [[ -f "$REPO_DIR/site.env" && ! -L "$REPO_DIR/site.env" ]]; then
    warn "$REPO_DIR/site.env is ignored: the config in use is $STATE_DIR/site.env"
  fi
  SITE_ENV="$STATE_DIR/site.env"
  CONFIG_DIR="$STATE_DIR"
  LETTER_FILE="$STATE_DIR/letter.txt"
}

# Admin-only design previews (nginx serves them under /admin/preview/ after
# checking the admin session). Built by the admin console, never public.
PREVIEW_ROOT="${PREVIEW_ROOT:-/var/www/birthday-preview}"

ensure_preview_root() {
  mkdir -p "$PREVIEW_ROOT"
  chmod 755 "$PREVIEW_ROOT"
  if id "$SERVICE_USER" >/dev/null 2>&1; then chown "$SERVICE_USER:$SERVICE_USER" "$PREVIEW_ROOT"; fi
}

# Run a command as the service user when we are root (and it exists).
# Everything inside STATE_DIR and the web roots belongs to that user; doing the
# work as that user means a symlink planted there can never make root read,
# write, chmod or chown a file elsewhere.
as_service() {
  if [[ $EUID -eq 0 ]] && id "$SERVICE_USER" >/dev/null 2>&1; then
    runuser -u "$SERVICE_USER" -- env -i PATH="$PATH" LANG=C.UTF-8 LC_ALL=C.UTF-8 HOME="$STATE_DIR" \
      STATE_DIR="$STATE_DIR" WEB_ROOT="$WEB_ROOT" PREVIEW_ROOT="$PREVIEW_ROOT" SITE_ENV="$SITE_ENV" \
      SERVICE_USER="$SERVICE_USER" PYTHONDONTWRITEBYTECODE=1 "$@"
  else
    "$@"
  fi
}

fix_state_perms() {
  id "$SERVICE_USER" >/dev/null 2>&1 || return 0
  [[ -L "$STATE_DIR" ]] && die "$STATE_DIR must not be a symlink"
  chown -hR "$SERVICE_USER:$SERVICE_USER" "$STATE_DIR"   # -h -R: never follows symlinks
  chmod 750 "$STATE_DIR"
  as_service bash -c 'chmod 700 "$1/admin" 2>/dev/null; find "$1" -mindepth 1 -maxdepth 1 -type f -exec chmod 640 {} +' _ "$STATE_DIR" || true
}

# The web root belongs to the service user (the admin console publishes into it).
prepare_web_root() {
  id "$SERVICE_USER" >/dev/null 2>&1 || return 0
  [[ -L "$WEB_ROOT" ]] && die "$WEB_ROOT must not be a symlink"
  mkdir -p "$WEB_ROOT"
  chown -hR "$SERVICE_USER:$SERVICE_USER" "$WEB_ROOT"
  chmod 755 "$WEB_ROOT"
}

# Build + deploy. As root (install.sh, update-site.sh) the work runs as the
# service user, so root never reads uploads or writes into the web root.
publish_site() {
  if [[ $EUID -eq 0 ]] && id "$SERVICE_USER" >/dev/null 2>&1; then
    prepare_web_root
    # Housekeeping after an update (renamed designs, photo list, first version).
    as_service python3 -I "$REPO_DIR/admin/server.py" --migrate || warn "Admin housekeeping (--migrate) failed, continuing."
    as_service bash "$REPO_DIR/scripts/publish.sh" || die "Building/publishing the site failed (see above)."
    load_config   # the service user may have generated SECRET
  else
    deploy_site
  fi
}

# One-time code for setting the admin password on the first visit; created and
# read by the admin service itself (as the service user). Prints it, or nothing
# once a password is set.
setup_code() {
  as_service python3 -I "$REPO_DIR/admin/server.py" --setup-code 2>/dev/null || true
}

print_admin_info() {
  local code
  code="$(setup_code)"
  printf '  \033[1mAdmin-Konsole:\033[0m         https://%s/admin/\n' "${DOMAIN:-DOMAIN}"
  if [[ -n "$code" ]]; then
    printf '  \033[1mSetup-Code:\033[0m            %s   (einmalig, für die erste Anmeldung)\n' "$code"
  fi
  printf '\n'
}

namespace_failure() {
  [[ "$(systemctl show -p ExecMainStatus --value birthday-admin 2>/dev/null)" == "226" ]] && return 0
  journalctl -u birthday-admin -n 30 --no-pager 2>/dev/null | grep -qiE 'NAMESPACE|mount namespacing'
}

admin_responds() {
  local code _
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$ADMIN_URL_LOCAL" || true)"
    [[ "$code" == "200" ]] && return 0
    sleep 1
  done
  return 1
}

install_admin_service() {
  local unit=/etc/systemd/system/birthday-admin.service compat=/etc/systemd/system/birthday-admin.service.d/lxc-compat.conf
  if ! has_systemd; then
    warn "No systemd: the admin console is not started. Start it by hand as $SERVICE_USER: STATE_DIR=$STATE_DIR python3 $REPO_DIR/admin/server.py"
    return 0
  fi
  if ! runuser -u "$SERVICE_USER" -- test -r "$REPO_DIR/admin/server.py"; then
    warn "$SERVICE_USER cannot read $REPO_DIR (clone the repo to /opt/birthday). Admin console not started."
    return 0
  fi
  log "Installing and starting birthday-admin.service"
  # Try full sandboxing again on every install; the fallback below is only
  # written when this container really can't do it.
  if [[ -f "$compat" ]]; then
    rm -f "$compat"
    systemctl daemon-reload
  fi
  sed "s#__REPO_DIR__#$REPO_DIR#g" "$REPO_DIR/deploy/systemd/birthday-admin.service" > "$unit.tmp"
  chmod 644 "$unit.tmp" && mv "$unit.tmp" "$unit"
  systemctl daemon-reload
  systemctl enable birthday-admin >/dev/null 2>&1 || true
  systemctl restart birthday-admin || true
  if admin_responds; then
    log "Admin console running"
    return 0
  fi
  # Some LXC setups cannot create the namespaces the sandboxing needs
  # (exit status 226/NAMESPACE). Any other failure is a real error: keep the
  # sandboxing and report it.
  if namespace_failure; then
    warn "birthday-admin did not start with full sandboxing; retrying with a reduced set (LXC)"
    mkdir -p "$(dirname "$compat")"
    cat > "$compat" <<'UNIT'
# Written by install.sh: this container cannot set up the mount namespaces
# needed by the sandboxing options below. NoNewPrivileges etc. stay on.
[Service]
ProtectSystem=no
ProtectHome=no
PrivateTmp=no
PrivateDevices=no
ProtectKernelTunables=no
ProtectKernelModules=no
ProtectControlGroups=no
ReadWritePaths=
UNIT
    systemctl daemon-reload
    systemctl restart birthday-admin || true
    if admin_responds; then
      log "Admin console running (reduced sandboxing)"
      return 0
    fi
  fi
  warn "Admin console is not responding. Check: journalctl -u birthday-admin -n 50"
}

remove_admin_service() {
  if has_systemd; then
    systemctl disable --now birthday-admin >/dev/null 2>&1 || true
    rm -rf /etc/systemd/system/birthday-admin.service /etc/systemd/system/birthday-admin.service.d
    systemctl daemon-reload || true
  fi
}

# ---------------------------------------------------------------------------
# Firewall: ufw first; if ufw cannot work (common in unprivileged LXC),
# fall back to an equivalent nftables ruleset.
# ---------------------------------------------------------------------------

FW_MARKER=/etc/birthday-firewall          # line 1: "ufw" or "nftables", line 2: NPM_IP
NFT_CONF=/etc/nftables.conf
NFT_BACKUP=/etc/nftables.conf.birthday-backup

# nftables ruleset equivalent to: ufw default deny incoming, allow outgoing,
# allow 22/tcp, allow 80/tcp from NPM. Pass "no-http" to omit the port 80 rule.
nft_ruleset() {
  local http_rule="        ip saddr $NPM_IP tcp dport 80 accept comment \"http from NPM\""
  [[ "${1:-}" == "no-http" ]] && http_rule="        # (http from NPM removed by teardown.sh)"
  cat <<NFT
#!/usr/sbin/nft -f
# Managed by birthday install.sh — same policy as the ufw rules.
table inet birthday_fw
delete table inet birthday_fw

table inet birthday_fw {
    chain input {
        type filter hook input priority filter; policy drop;
        ct state established,related accept
        ct state invalid drop
        iif "lo" accept
        meta l4proto { icmp, ipv6-icmp } accept
        tcp dport 22 accept comment "ssh"
$http_rule
    }
    chain forward {
        type filter hook forward priority filter; policy drop;
    }
    chain output {
        type filter hook output priority filter; policy accept;
    }
}
NFT
}

setup_ufw() {
  command -v ufw >/dev/null || return 1
  ufw default deny incoming  >/dev/null || return 1
  ufw default allow outgoing >/dev/null || return 1
  ufw allow 22/tcp >/dev/null || return 1
  # NPM moved to another IP: remove the old port-80 rule, it would bypass NPM.
  local old=""
  if [[ -f "$FW_MARKER" ]]; then old="$(sed -n 2p "$FW_MARKER")"; fi
  if [[ -n "$old" && "$old" != "$NPM_IP" ]] && valid_ipv4 "$old"; then
    ufw --force delete allow from "$old" to any port 80 proto tcp >/dev/null 2>&1 || true
    log "Removed the port-80 rule for the old NPM_IP $old"
  fi
  ufw allow from "$NPM_IP" to any port 80 proto tcp >/dev/null || return 1
  ufw --force enable >/dev/null 2>&1 || return 1
  ufw status 2>/dev/null | grep -q '^Status: active' || return 1
  # Make sure the rules really are loaded in the kernel.
  ufw status 2>/dev/null | grep -qE "^80/tcp[[:space:]]+ALLOW( IN)?[[:space:]]+$NPM_IP" || return 1
  return 0
}

setup_nftables() {
  log "Falling back to nftables"
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q nftables >/dev/null
  # Turn ufw off so the two do not fight.
  if command -v ufw >/dev/null; then ufw --force disable >/dev/null 2>&1 || true; fi
  if has_systemd; then systemctl disable --now ufw >/dev/null 2>&1 || true; fi

  if [[ -f "$NFT_CONF" && ! -f "$NFT_BACKUP" ]] && ! grep -q 'Managed by birthday install.sh' "$NFT_CONF"; then
    cp -a "$NFT_CONF" "$NFT_BACKUP"
  fi
  nft_ruleset > "$NFT_CONF.tmp"
  nft -c -f "$NFT_CONF.tmp" || { rm -f "$NFT_CONF.tmp"; return 1; }
  mv "$NFT_CONF.tmp" "$NFT_CONF"
  chmod 755 "$NFT_CONF"
  nft -f "$NFT_CONF" || return 1
  if has_systemd; then systemctl enable nftables >/dev/null 2>&1 || true; fi
  nft list table inet birthday_fw >/dev/null || return 1
  return 0
}

setup_firewall() {
  log "Configuring firewall (deny in; allow 22/tcp; allow 80/tcp from $NPM_IP)"
  if setup_ufw; then
    printf 'ufw\n%s\n' "$NPM_IP" > "$FW_MARKER"
    log "Firewall: ufw active"
    ufw status verbose | sed 's/^/    /'
    return 0
  fi
  warn "ufw could not be enabled (normal in an unprivileged LXC)."
  if command -v ufw >/dev/null; then ufw --force disable >/dev/null 2>&1 || true; fi
  if setup_nftables; then
    printf 'nftables\n%s\n' "$NPM_IP" > "$FW_MARKER"
    log "Firewall: nftables active"
    nft list table inet birthday_fw | sed 's/^/    /'
    return 0
  fi
  return 1
}

remove_firewall_rule() {
  local mode=""
  if [[ -f "$FW_MARKER" ]]; then
    mode="$(sed -n 1p "$FW_MARKER")"
    NPM_IP="$(sed -n 2p "$FW_MARKER")"
  fi
  [[ -n "$NPM_IP" ]] || NPM_IP="$(read_npm_ip)"
  case "$mode" in
    ufw)
      [[ -n "$NPM_IP" ]] || warn "NPM_IP unknown (no marker, no site.env); remove the port 80 rule by hand: ufw status numbered"
      ufw --force delete allow from "$NPM_IP" to any port 80 proto tcp >/dev/null 2>&1 || true
      log "Removed ufw rule for port 80 (ssh rule and default deny kept)"
      ;;
    nftables)
      nft_ruleset no-http > "$NFT_CONF"
      nft -f "$NFT_CONF" || warn "Could not reload nftables"
      log "Removed nftables rule for port 80 (ssh rule and default drop kept)"
      ;;
    *)
      warn "No firewall marker ($FW_MARKER); trying ufw anyway"
      if command -v ufw >/dev/null; then
        ufw --force delete allow from "$NPM_IP" to any port 80 proto tcp >/dev/null 2>&1 || true
      fi
      ;;
  esac
  rm -f "$FW_MARKER"
}
