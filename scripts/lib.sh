# shellcheck shell=bash
# Shared helpers for build.sh / install.sh / update-site.sh / teardown.sh.
# Source this file; do not execute it.

set -Eeuo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SITE_SRC="$REPO_DIR/site"
SITE_ENV="${SITE_ENV:-$REPO_DIR/site.env}"
LETTER_FILE="${LETTER_FILE:-$(dirname "$SITE_ENV")/letter.txt}"
CONFIG_DIR="$(dirname "$SITE_ENV")"
WEB_ROOT="${WEB_ROOT:-/var/www/birthday}"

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
  HER_NAME="" YOUR_NAME="" MESSAGE="" CANDLES="" DOMAIN="" PS="" SECRET="" PHOTO_CAPTION="" NPM_IP=""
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
      HER_NAME|YOUR_NAME|MESSAGE|CANDLES|DOMAIN|PS|SECRET|PHOTO_CAPTION|NPM_IP) printf -v "$key" '%s' "$val" ;;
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
  valid_ipv4 "$v" && printf '%s' "$v"
}

# Perl program that fills in the placeholders (HTML-escaped).
# perl-base is part of every Debian install, so no extra dependency.
read -r -d '' SUBST_PERL <<'PERL' || true
sub esc {
  my $s = shift;
  $s =~ s/&/&amp;/g; $s =~ s/</&lt;/g; $s =~ s/>/&gt;/g;
  $s =~ s/"/&quot;/g; $s =~ s/'/&#39;/g;
  return $s;
}
BEGIN {
  %v = map { $_ => esc($ENV{"B_$_"} // '') } qw(HER_NAME YOUR_NAME MESSAGE CANDLES DOMAIN VERSION PS SECRET PHOTO_CAPTION);
  $v{MESSAGE} =~ s/\\n/<br>/g;   # a literal \n in site.env becomes a line break
  $v{PS} =~ s/\\n/<br>/g;
  $v{PS_HIDDEN} = length($v{PS}) ? '' : ' hidden';

  # Signature: handwritten image if one was provided, otherwise the name in script.
  my $sig = $ENV{B_SIGNATURE_FILE} // '';
  $v{SIGNATURE} = $sig
    ? qq{<img class="signature-img" src="$sig?v=$v{VERSION}" alt="– $v{YOUR_NAME}">}
    : "– $v{YOUR_NAME}";

  # Optional photo (already processed: photo.jpg with known size).
  my ($pw, $ph) = split / /, ($ENV{B_PHOTO_SIZE} // '');
  $v{PHOTO} = $pw
    ? qq{<figure class="photo"><img src="photo.jpg?v=$v{VERSION}" width="$pw" height="$ph" alt="Foto"}
      . qq{ decoding="async">} . (length $v{PHOTO_CAPTION} ? qq{<figcaption>$v{PHOTO_CAPTION}</figcaption>} : '')
      . qq{</figure>}
    : '';

  # Optional long letter (letter.txt): blank line = new paragraph, newline = <br>.
  my $l = $ENV{B_LETTER} // '';
  $l =~ s/\r//g;
  $l =~ s/^\s+|\s+$//g;
  my @paras = grep { length } map { my $p = $_; $p =~ s/^\s+|\s+$//g; $p } split /\n[ \t]*\n/, $l;
  $v{LETTER} = join "\n        ", map { my $p = esc($_); $p =~ s/\n/<br>/g; "<p>$p</p>" } @paras;
}
s/__(HER_NAME|YOUR_NAME|MESSAGE|CANDLES|DOMAIN|VERSION|LETTER|PS_HIDDEN|PS|SIGNATURE|SECRET|PHOTO)__/$v{$1}/g;
PERL

# build_site OUT_DIR  -> writes the finished site into OUT_DIR, sets VERSION.
build_site() {
  local out="$1"
  command -v rsvg-convert >/dev/null || die "rsvg-convert not found (apt install librsvg2-bin)."
  command -v perl >/dev/null || die "perl not found."
  load_config

  local f
  for f in index.html style.css app.js favicon.svg og.svg flower.svg; do
    [[ -f "$SITE_SRC/$f" ]] || die "Missing $SITE_SRC/$f"
  done
  compgen -G "$SITE_SRC/fonts/*.woff2" >/dev/null || die "Missing fonts in $SITE_SRC/fonts"

  ensure_secret

  # Optional photo: photo.jpg/.jpeg/.png/.webp next to site.env. It is rotated
  # upright, scaled to at most 1400 px and stripped of ALL metadata (EXIF incl.
  # GPS location) before it is published.
  local photo_src=""
  for ext in jpg jpeg png webp; do
    if [[ -f "$CONFIG_DIR/photo.$ext" ]]; then photo_src="$CONFIG_DIR/photo.$ext"; break; fi
  done
  if [[ -n "$photo_src" ]]; then
    IM="$(imagemagick_cmd)" || die "Found $photo_src but ImageMagick is missing (apt install imagemagick)."
    log "Using photo $photo_src (metadata will be removed)"
  fi

  # Optional handwritten signature: signature.png/.jpg/.jpeg/.webp next to site.env.
  local sig_src="" sig_name="" ext
  for ext in png jpg jpeg webp; do
    if [[ -f "$CONFIG_DIR/signature.$ext" ]]; then sig_src="$CONFIG_DIR/signature.$ext"; sig_name="signature.$ext"; break; fi
  done
  if [[ -n "$sig_src" ]]; then
    (( $(stat -c %s "$sig_src") <= 3000000 )) || die "$sig_src is larger than 3 MB, please shrink it."
    log "Using handwritten signature $sig_src"
  fi

  # Version = UTC timestamp + short hash of sources and config.
  # Changes on every install/update, so browsers always fetch the matching app.js/style.css.
  local hash
  hash="$(
    { cat "$SITE_SRC"/index.html "$SITE_SRC"/style.css "$SITE_SRC"/app.js "$SITE_SRC"/og.svg "$SITE_SRC"/favicon.svg "$SITE_SRC"/flower.svg "$SITE_SRC"/fonts/*.woff2
      printf '%s\0' "$HER_NAME" "$YOUR_NAME" "$MESSAGE" "$CANDLES" "$DOMAIN" "$PS"
      if [[ -f "$LETTER_FILE" ]]; then cat "$LETTER_FILE"; fi
      if [[ -n "$sig_src" ]]; then cat "$sig_src"; fi
      if [[ -n "$photo_src" ]]; then cat "$photo_src"; fi
      printf '%s\0' "$SECRET" "$PHOTO_CAPTION"; } | sha256sum | cut -c1-8
  )"
  VERSION="$(date -u +%Y%m%d%H%M%S)-$hash"

  rm -rf "$out"
  mkdir -p "$out"
  cp "$SITE_SRC"/style.css "$SITE_SRC"/app.js "$SITE_SRC"/favicon.svg "$SITE_SRC"/og.svg "$SITE_SRC"/flower.svg "$out"/
  if [[ -n "$sig_src" ]]; then cp "$sig_src" "$out/$sig_name"; fi
  local photo_size=""
  if [[ -n "$photo_src" ]]; then
    "$IM" "$photo_src" -auto-orient -resize '1400x1400>' -strip -interlace Plane -quality 82 "$out/photo.jpg" \
      || die "Could not process $photo_src"
    photo_size="$("$IM" "$out/photo.jpg" -format '%w %h' info:)"
  fi
  mkdir -p "$out/fonts"
  cp "$SITE_SRC"/fonts/*.woff2 "$out/fonts/"

  local letter=""
  if [[ -f "$LETTER_FILE" ]]; then
    letter="$(cat "$LETTER_FILE")"
    log "Using letter from $LETTER_FILE"
  fi

  B_HER_NAME="$HER_NAME" B_YOUR_NAME="$YOUR_NAME" B_MESSAGE="$MESSAGE" \
  B_CANDLES="$CANDLES" B_DOMAIN="$DOMAIN" B_VERSION="$VERSION" B_LETTER="$letter" B_PS="$PS" B_SIGNATURE_FILE="$sig_name" \
  B_SECRET="$SECRET" B_PHOTO_CAPTION="$PHOTO_CAPTION" B_PHOTO_SIZE="$photo_size" \
    perl -pe "$SUBST_PERL" "$SITE_SRC/index.html" > "$out/index.html"

  if grep -qE '__(HER_NAME|YOUR_NAME|MESSAGE|CANDLES|DOMAIN|VERSION|LETTER|PS_HIDDEN|PS|SIGNATURE|SECRET|PHOTO)__' "$out/index.html"; then
    die "Placeholder left in index.html after substitution."
  fi

  rsvg-convert -w 1200 -h 630 -o "$out/og.png" "$SITE_SRC/og.svg"
  # iOS draws transparent corners black, so give the icon a solid background.
  rsvg-convert -w 180 -h 180 -b '#d3dece' -o "$out/apple-touch-icon.png" "$SITE_SRC/favicon.svg"
}

# deploy_site -> build and atomically swap into $WEB_ROOT (root:root, 644/755).
deploy_site() {
  local new old
  BUILD_TMP="$(mktemp -d)"
  trap 'rm -rf "${BUILD_TMP:-}"' EXIT
  build_site "$BUILD_TMP/site"

  new="${WEB_ROOT}.new"
  old="${WEB_ROOT}.old"
  rm -rf "$new" "$old"
  mkdir -p "$(dirname "$WEB_ROOT")"
  # The site lives only under /<SECRET>/; the web root itself stays empty (404).
  mkdir -p "$new"
  cp -r "$BUILD_TMP/site" "$new/$SECRET"
  chown -R root:root "$new"
  find "$new" -type d -exec chmod 755 {} +
  find "$new" -type f -exec chmod 644 {} +

  if [[ -d "$WEB_ROOT" ]]; then mv "$WEB_ROOT" "$old"; fi
  mv "$new" "$WEB_ROOT"
  rm -rf "$old"
  log "Site deployed to $WEB_ROOT/$SECRET (version $VERSION)"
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
  local title code
  for _ in 1 2 3 4 5; do
    if title="$(curl -fsS --max-time 5 "http://127.0.0.1/$SECRET/" | grep -o '<title>[^<]*</title>')"; then
      log "HTTP check OK: $title"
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
  die "HTTP check failed: could not read <title> from http://127.0.0.1/$SECRET/"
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
