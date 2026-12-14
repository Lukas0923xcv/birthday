#!/usr/bin/env python3
"""Admin console for the birthday page.

A small, dependency-free (Python standard library only) web app that runs as
the unprivileged service user behind nginx (location /admin/ -> 127.0.0.1:8081).
It edits the config in STATE_DIR (site.env, letter.txt, photo, signature,
designs) and republishes the static site with scripts/publish.sh.

Security model
  * The password is set on the first visit. That first step also needs the
    one-time setup code that install.sh prints in the container console, so
    nobody who merely finds /admin/ first can claim the console.
  * Passwords are stored as scrypt hashes; sessions are random tokens in
    memory (a restart logs everyone out), cookie HttpOnly + SameSite=Strict +
    Secure, path /admin/. Every POST needs the session's CSRF token.
  * Failed logins are rate limited per client IP and globally.
  * Uploaded designs are unpacked with strict checks (no paths outside the
    design folder, no symlinks, allowed file types and size limits only).
"""

import base64
import email.parser
import email.policy
import hashlib
import hmac
import html
import io
import json
import os
import re
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timezone
try:
    from zoneinfo import ZoneInfo
except ImportError:  # Python < 3.9
    ZoneInfo = None
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# ---------------------------------------------------------------------------
# Paths and settings
# ---------------------------------------------------------------------------

REPO_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC_DIR = os.path.join(REPO_DIR, "admin", "static")
DEFAULT_DESIGN_DIR = os.path.join(REPO_DIR, "site")
DESIGNS_GUIDE = os.path.join(REPO_DIR, "DESIGNS.md")

STATE_DIR = os.environ.get("STATE_DIR", "/var/lib/birthday")
WEB_ROOT = os.environ.get("WEB_ROOT", "/var/www/birthday")
PREVIEW_ROOT = os.environ.get("PREVIEW_ROOT", "/var/www/birthday-preview")
PREVIEW_MAX_AGE = 24 * 3600
SITE_ENV = os.path.join(STATE_DIR, "site.env")
LETTER_FILE = os.path.join(STATE_DIR, "letter.txt")
DESIGNS_DIR = os.path.join(STATE_DIR, "designs")
ADMIN_DIR = os.path.join(STATE_DIR, "admin")
CAKES_DIR = os.path.join(STATE_DIR, "cakes")
TEXTS_DIR = os.path.join(STATE_DIR, "texts")          # page text overrides per design
PHOTOS_DIR = os.path.join(STATE_DIR, "photos")        # photo list (photos.json + <id>.jpg)
PHOTOS_JSON = os.path.join(PHOTOS_DIR, "photos.json")
HISTORY_DIR = os.path.join(STATE_DIR, "history")      # versions + content-addressed blobs
AUTH_FILE = os.path.join(ADMIN_DIR, "auth.json")
SETUP_CODE_FILE = os.path.join(ADMIN_DIR, "setup-code")
VISITS_FILE = os.path.join(ADMIN_DIR, "visits.json")

LISTEN = os.environ.get("BIRTHDAY_ADMIN_LISTEN", "127.0.0.1:8081")
# Only for local tests over plain http: BIRTHDAY_ADMIN_INSECURE_COOKIE=1.
COOKIE_SECURE = os.environ.get("BIRTHDAY_ADMIN_INSECURE_COOKIE", "0") != "1"
COOKIE_NAME = "bday_admin"
DEVICE_COOKIE = "bday_dev"          # "known device": not affected by the global login limit
DEVICE_MAX_AGE = 400 * 24 * 3600
NOTICES_FILE_NAME = "notices.json"

MAX_BODY = 30 * 1024 * 1024
LOGIN_BODY_MAX = 16 * 1024          # setup/login forms are tiny; parsed before any session exists
MAX_CAKES = 30
MAX_CAKE_JSON = 400 * 1024
MAX_CAKE_ITEMS = 150
MAX_STROKE_NUMBERS = 2400           # 1200 points per brush stroke
MAX_ALL_STROKE_NUMBERS = 16000
MAX_FILLS = 3000
MAX_PHOTOS = 12
MAX_MUSIC = 12 * 1024 * 1024
MAX_TEXT = 600
MAX_PHOTO = 20 * 1024 * 1024
MAX_SIGNATURE = 3 * 1000 * 1000
MAX_ZIP = 25 * 1024 * 1024
MAX_ZIP_FILES = 400
MAX_ZIP_TOTAL = 60 * 1024 * 1024
MAX_ZIP_MEMBER = 20 * 1024 * 1024
MAX_BACKUP_FILES = 20000  # many designs of up to MAX_ZIP_FILES each
MAX_BACKUP_META = 256 * 1024

SESSION_IDLE = 2 * 3600
SESSION_MAX = 12 * 3600
MAX_SESSIONS = 20
FAIL_WINDOW = 15 * 60
FAIL_PER_IP = 5
FAIL_GLOBAL = 30
PASSWORD_MIN = 10

SCRYPT_N, SCRYPT_R, SCRYPT_P = 2 ** 14, 8, 1

DESIGN_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}\Z")
DOMAIN_RE = re.compile(r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+\Z")
SECRET_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}\Z")
HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}\Z")
ENV_LINE_RE = re.compile(r"^\s*([A-Z_]+)\s*=(.*)$")
ZIP_PART_RE = re.compile(r"^[A-Za-z0-9._-]+\Z")
ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")
CONTROL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f\x85\u2028\u2029]")
# Line/paragraph separators: Python's splitlines() breaks on them, bash's read doesn't.
SEPARATORS_RE = re.compile(r"[\x85\u2028\u2029]")

ALLOWED_DESIGN_EXT = {
    "html", "css", "js", "mjs", "json", "svg", "png", "jpg", "jpeg", "gif", "webp", "avif",
    "ico", "woff", "woff2", "ttf", "otf", "mp3", "ogg", "m4a", "wav", "mp4", "webm", "txt", "md",
}
IGNORED_ZIP_NAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}

IMAGE_TYPES = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp"}

STATE_LOCK = threading.RLock()       # serialises every change + publish (re-entrant)
HASH_SLOTS = threading.BoundedSemaphore(2)  # scrypt needs ~16 MB each


def log(msg):
    print(msg, file=sys.stderr, flush=True)


# ---------------------------------------------------------------------------
# site.env (same format and rules as scripts/lib.sh load_config)
# ---------------------------------------------------------------------------

NOT_UTF8 = set()   # files that were read as Windows-1252 (shown as a hint, fixed by saving)


def read_text(path, default=""):
    """Read a text file; a file that is not UTF-8 (e.g. edited with an ANSI
    editor) is read as Windows-1252 instead of crashing the console."""
    try:
        with open(path, "rb") as f:
            raw = f.read()
    except (FileNotFoundError, NotADirectoryError):
        return default
    try:
        NOT_UTF8.discard(path)
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        NOT_UTF8.add(path)
        return raw.decode("cp1252", errors="replace")


def write_atomic(path, data, mode=0o640):
    if isinstance(data, str):
        data = data.encode("utf-8")
    NOT_UTF8.discard(path)
    d = os.path.dirname(path)
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".tmp-")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


def env_lines(text):
    """Lines exactly as bash `read` sees them (only "\n" ends a line)."""
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    return lines


def parse_env(text):
    values = {}
    for line in env_lines(text):
        line = line.rstrip("\r")
        if re.match(r"^\s*(#|$)", line):
            continue
        m = ENV_LINE_RE.match(line)
        if not m:
            continue
        val = m.group(2).strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":
            val = val[1:-1]
        values[m.group(1)] = val
    return values


def update_env(text, changes):
    """Replace KEY=... lines in place (keeps comments/order), append new keys."""
    lines = [line.rstrip("\r") for line in env_lines(text)]
    for key, val in changes.items():
        new_line = f'{key}="{val}"'
        idx = None
        for i, line in enumerate(lines):
            m = ENV_LINE_RE.match(line)
            if m and m.group(1) == key:
                idx = i
        if idx is None:
            lines.append(new_line)
        else:
            lines[idx] = new_line
    return "\n".join(lines) + "\n"


def env_value_ok(val):
    return "\n" not in val and "\r" not in val and not CONTROL_RE.search(val)


def clean_line(val):
    """One-line field: separators/control characters become spaces."""
    return re.sub(r"\s+", " ", CONTROL_RE.sub(" ", val.replace("\r", " ").replace("\n", " "))).strip()


def textarea_to_env(val):
    """Textarea text -> one-line site.env value (newline becomes a literal \\n)."""
    val = SEPARATORS_RE.sub("\n", val.replace("\r\n", "\n").replace("\r", "\n")).strip()
    val = CONTROL_RE.sub(" ", val)
    return "\\n".join(part.strip() for part in val.split("\n"))


def env_to_textarea(val):
    return val.replace("\\n", "\n")


def mb(n):
    """A size limit for messages: 20 MiB -> "20 MB", 3 000 000 -> "3 MB"."""
    for unit in (1024 * 1024, 1000 * 1000):
        if n % unit == 0:
            return f"{n // unit} MB"
    return f"{n / (1024 * 1024):.1f} MB"


def new_secret():
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
    return "".join(secrets.choice(alphabet) for _ in range(24))


# ---------------------------------------------------------------------------
# Publishing (build + deploy via scripts/publish.sh)
# ---------------------------------------------------------------------------

def script_env(extra=None):
    env = {
        "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "HOME": STATE_DIR,
        "STATE_DIR": STATE_DIR,
        "SITE_ENV": SITE_ENV,
        "WEB_ROOT": WEB_ROOT,
    }
    if os.environ.get("TMPDIR"):
        env["TMPDIR"] = os.environ["TMPDIR"]
    env.update(extra or {})
    return env


def run_script(args, extra_env=None, timeout=300):
    """Run a build script in its own process group: on a timeout the whole
    group (perl, rsvg-convert, ImageMagick …) is stopped, so nothing keeps
    the deploy lock, and bash's EXIT trap still cleans up."""
    p = subprocess.Popen(["bash", *args], cwd=REPO_DIR, env=script_env(extra_env),
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
    try:
        raw, _ = p.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        for sig, grace in ((signal.SIGTERM, 5), (signal.SIGKILL, 5)):
            try:
                os.killpg(p.pid, sig)
            except ProcessLookupError:
                break
            try:
                p.wait(timeout=grace)
            except subprocess.TimeoutExpired:
                continue
        try:
            os.killpg(p.pid, signal.SIGKILL)   # leftovers of the group
        except ProcessLookupError:
            pass
        try:
            p.communicate(timeout=5)
        except (subprocess.TimeoutExpired, ValueError):
            pass
        return False, "Zeitüberschreitung beim Bauen der Seite."
    out = ANSI_RE.sub("", raw.decode("utf-8", "replace"))
    return p.returncode == 0, out.strip()


def publish():
    return run_script([os.path.join(REPO_DIR, "scripts", "publish.sh")])


def change_and_publish(mutate, extra_paths=(), note="Änderung"):
    """Run mutate() and publish. On a failed build, the page content is put
    back exactly as it was (the live site is untouched then: the deploy only
    swaps after a good build). A good publish is recorded in the version
    history with `note`. Returns (ok, log)."""
    with STATE_LOCK:
        snap = Snapshot(extra_paths)
        try:
            try:
                mutate()
            except Exception:
                snap.restore()
                raise
            ok, out = publish()
            if ok:
                record_version(note)
            else:
                snap.restore()
            return ok, out
        finally:
            snap.close()


# ---------------------------------------------------------------------------
# Auth: password, setup code, sessions, rate limiting
# ---------------------------------------------------------------------------

def is_configured():
    return os.path.isfile(AUTH_FILE)


def gen_setup_code():
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    raw = "".join(secrets.choice(alphabet) for _ in range(12))
    return f"{raw[0:4]}-{raw[4:8]}-{raw[8:12]}"


def ensure_setup_code(announce=True):
    if is_configured():
        return None
    code = read_text(SETUP_CODE_FILE).strip()
    if not code:
        code = gen_setup_code()
        write_atomic(SETUP_CODE_FILE, code + "\n", 0o600)
        if announce:
            log(f"No admin password set yet. Setup code: {code} (also in {SETUP_CODE_FILE})")
    return code


def norm_code(s):
    return re.sub(r"[^A-Z0-9]", "", s.upper())


def hash_password(password, salt=None, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P):
    salt = salt or secrets.token_bytes(16)
    with HASH_SLOTS:
        dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=n, r=r, p=p, maxmem=64 * 1024 * 1024, dklen=32)
    return salt, dk


def save_password(password):
    salt, dk = hash_password(password)
    data = {
        "kdf": "scrypt", "n": SCRYPT_N, "r": SCRYPT_R, "p": SCRYPT_P,
        "salt": base64.b64encode(salt).decode(), "hash": base64.b64encode(dk).decode(),
        "set_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    write_atomic(AUTH_FILE, json.dumps(data, indent=2) + "\n", 0o600)


def check_password(password):
    try:
        data = json.loads(read_text(AUTH_FILE))
        salt = base64.b64decode(data["salt"])
        want = base64.b64decode(data["hash"])
        _, dk = hash_password(password, salt, int(data["n"]), int(data["r"]), int(data["p"]))
        return hmac.compare_digest(dk, want)
    except (ValueError, KeyError, TypeError):
        return False


_DEVICE_KEY = None


def device_key():
    global _DEVICE_KEY
    if _DEVICE_KEY is None:
        path = os.path.join(ADMIN_DIR, "device-key")
        key = read_text(path).strip()
        if not re.fullmatch(r"[0-9a-f]{64}", key):
            key = secrets.token_hex(32)
            write_atomic(path, key + "\n", 0o600)
        _DEVICE_KEY = bytes.fromhex(key)
    return _DEVICE_KEY


def device_token():
    rid = secrets.token_urlsafe(18)
    mac = hmac.new(device_key(), rid.encode(), hashlib.sha256).hexdigest()[:32]
    return f"{rid}.{mac}"


def device_ok(value):
    rid, _, mac = (value or "").partition(".")
    if not rid or len(mac) != 32:
        return False
    good = hmac.new(device_key(), rid.encode(), hashlib.sha256).hexdigest()[:32]
    return hmac.compare_digest(good, mac)


def notices():
    try:
        data = json.loads(read_text(os.path.join(ADMIN_DIR, NOTICES_FILE_NAME)) or "[]")
        return [n for n in data if isinstance(n, str)][:20]
    except ValueError:
        return []


def add_notice(text):
    write_atomic(os.path.join(ADMIN_DIR, NOTICES_FILE_NAME), json.dumps(notices() + [text], ensure_ascii=False), 0o600)


class Sessions:
    def __init__(self):
        self.lock = threading.Lock()
        self.items = {}

    def create(self):
        now = time.time()
        token = secrets.token_urlsafe(32)
        with self.lock:
            self._expire(now)
            while len(self.items) >= MAX_SESSIONS:
                oldest = min(self.items, key=lambda t: self.items[t]["last"])
                del self.items[oldest]
            self.items[token] = {"csrf": secrets.token_urlsafe(24), "created": now, "last": now, "flash": []}
        return token

    def get(self, token):
        if not token:
            return None
        now = time.time()
        with self.lock:
            self._expire(now)
            s = self.items.get(token)
            if s:
                s["last"] = now
            return s

    def drop(self, token):
        with self.lock:
            self.items.pop(token, None)

    def drop_all(self):
        with self.lock:
            self.items.clear()

    def drop_all_except(self, keep):
        with self.lock:
            for t in list(self.items):
                if t != keep:
                    del self.items[t]

    def _expire(self, now):
        for t, s in list(self.items.items()):
            if now - s["last"] > SESSION_IDLE or now - s["created"] > SESSION_MAX:
                del self.items[t]


class Throttle:
    def __init__(self):
        self.lock = threading.Lock()
        self.fails = {}       # ip -> [timestamps]
        self.all = []

    def _prune(self, now):
        self.all = [t for t in self.all if now - t < FAIL_WINDOW]
        for ip in list(self.fails):
            self.fails[ip] = [t for t in self.fails[ip] if now - t < FAIL_WINDOW]
            if not self.fails[ip]:
                del self.fails[ip]

    def attempt(self, ip, trusted=False):
        """Check the limits and count this attempt as a failure in one step
        (concurrent guesses can't slip past the limit). Returns (wait, stamp):
        wait > 0 means refused; otherwise call success(ip, stamp) if it worked.
        Known devices (`trusted`) are not affected by the global limit, so an
        attacker spreading failures over many IPs can't lock the owner out."""
        now = time.time()
        with self.lock:
            self._prune(now)
            mine = self.fails.get(ip, [])
            if len(mine) >= FAIL_PER_IP:
                return int(FAIL_WINDOW - (now - mine[0])) + 1, None
            if not trusted and len(self.all) >= FAIL_GLOBAL:
                return int(FAIL_WINDOW - (now - self.all[0])) + 1, None
            self.fails.setdefault(ip, []).append(now)
            self.all.append(now)
            return 0, now

    def success(self, ip, stamp):
        with self.lock:
            if stamp in self.all:
                self.all.remove(stamp)
            self.fails.pop(ip, None)


SESSIONS = Sessions()
THROTTLE = Throttle()


# ---------------------------------------------------------------------------
# Designs
# ---------------------------------------------------------------------------

class DesignError(Exception):
    pass


def slugify(s):
    s = s.lower()
    for a, b in (("ä", "ae"), ("ö", "oe"), ("ü", "ue"), ("ß", "ss")):
        s = s.replace(a, b)
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s[:40].strip("-")


def read_manifest(folder):
    path = os.path.join(folder, "design.json")
    try:
        if os.path.getsize(path) > 64 * 1024:
            return {}
        data = json.loads(read_text(path))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def cake_options():
    """Cake styles / palettes of the built-in design (site/options.json)."""
    try:
        data = json.loads(read_text(os.path.join(DEFAULT_DESIGN_DIR, "options.json")))
        return data if isinstance(data, dict) else {}
    except (ValueError, OSError):
        return {}


def cake_choice(cfg):
    o = cake_options()
    d = o.get("defaults", {})
    return (cfg.get("CAKE_STYLE") or d.get("cake", "klassisch"),
            cfg.get("PALETTE") or d.get("palette", "salbei"),
            cfg.get("PALETTE_SCOPE") or d.get("scope", "page"))


def parse_colors(text):
    out = {}
    for part in (text or "").split(";"):
        k, _, v = part.strip().partition("=")
        if re.fullmatch(r"[a-z]+", k) and HEX_RE.match(v):
            out[k] = v.lower()
    return out


def color_from(palette_id, path):
    """Palette colour a colour picker starts from (options.json "from")."""
    pals = cake_options().get("palettes", [])
    node = next((p for p in pals if p.get("id") == palette_id), pals[0] if pals else {})
    for k in path.split("."):
        if isinstance(node, list) and k.isdigit() and int(k) < len(node):
            node = node[int(k)]
        elif isinstance(node, dict):
            node = node.get(k)
        else:
            return "#ffffff"
    return node if isinstance(node, str) and HEX_RE.match(node) else "#ffffff"


# ---------------------------------------------------------------------------
# Painted cakes (editor): validation and storage in STATE_DIR/cakes/<id>.json
# ---------------------------------------------------------------------------

FILL_KEY_RE = re.compile(r"([a-z0-9]+)(?:#(\d{1,4})(?:\.(\d{1,2}|c))?)?")
TEXT_BAD_RE = re.compile(r"[\x00-\x1f\x7f\x85\u2028\u2029]")


def _num(v, lo, hi, what):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or v in (float("inf"), float("-inf")):
        raise ValueError(f"{what}: keine Zahl")
    return round(min(hi, max(lo, float(v))), 1)


def _hex(v, what):
    if not isinstance(v, str) or not HEX_RE.match(v):
        raise ValueError(f"{what}: keine Farbe wie #aabbcc")
    return v.lower()


def _text(v, maxlen, what, required=True):
    if not isinstance(v, str):
        raise ValueError(f"{what}: kein Text")
    v = TEXT_BAD_RE.sub(" ", v).strip()
    if required and not v:
        raise ValueError(f"{what} fehlt")
    if len(v) > maxlen:
        raise ValueError(f"{what}: max. {maxlen} Zeichen")
    return v


def clean_cake(raw):
    """Whitelist-validate a painted cake from the editor. Returns a fresh dict
    with only known fields, or raises ValueError with a German message."""
    o = cake_options()
    ids = lambda key: {x.get("id") for x in o.get(key, []) if isinstance(x, dict)}
    if not isinstance(raw, dict):
        raise ValueError("Ungültige Tortendaten")
    cake = {"v": 1, "name": _text(raw.get("name", ""), 60, "Name")}
    for key, kind, default in (("style", "styles", None), ("palette", "palettes", None), ("scope", "scopes", "page")):
        val = raw.get(key, default)
        if val not in ids(kind):
            raise ValueError(f"Unbekannte Auswahl: {key}")
        cake[key] = val
    hide = raw.get("hide") or []
    if not isinstance(hide, list):
        raise ValueError("Deko: ungültig")
    cake["hide"] = [d for d in (x.get("id") for x in o.get("decor", [])) if d in hide]

    parts = set(o.get("parts", {}))
    fills = raw.get("fills") or {}
    if not isinstance(fills, dict) or len(fills) > MAX_FILLS:
        raise ValueError("Farben: ungültig oder zu viele")
    cake["fills"] = {}
    for k, v in fills.items():
        m = FILL_KEY_RE.fullmatch(k) if isinstance(k, str) else None
        if not m or m.group(1) not in parts:
            raise ValueError(f"Unbekannter Teil: {str(k)[:30]}")
        cake["fills"][k] = _hex(v, f"Farbe für {k}")

    page_parts = set(o.get("pageParts", {}))
    page = raw.get("page") or {}
    if not isinstance(page, dict):
        raise ValueError("Seitenfarben: ungültig")
    cake["page"] = {}
    for k, v in page.items():
        if k not in page_parts:
            raise ValueError(f"Unbekannte Seitenfarbe: {str(k)[:30]}")
        cake["page"][k] = _hex(v, f"Seitenfarbe {k}")

    stickers, fonts = ids("stickers"), ids("fonts")
    items = raw.get("items") or []
    if not isinstance(items, list) or len(items) > MAX_CAKE_ITEMS:
        raise ValueError(f"Zu viele Elemente (max. {MAX_CAKE_ITEMS})")
    cake["items"] = []
    stroke_numbers = 0
    for it in items:
        if not isinstance(it, dict):
            raise ValueError("Element: ungültig")
        t = it.get("t")
        base = {"t": t, "c": _hex(it.get("c"), "Elementfarbe")}
        if t == "sticker":
            if it.get("k") not in stickers:
                raise ValueError("Unbekannter Sticker")
            base.update(k=it["k"], x=_num(it.get("x"), -50, 370, "x"), y=_num(it.get("y"), 0, 380, "y"),
                        s=_num(it.get("s", 1), 0.2, 8, "Grösse"), r=_num(it.get("r", 0), -360, 360, "Drehung"))
        elif t == "text":
            if it.get("f") not in fonts:
                raise ValueError("Unbekannte Schrift")
            base.update(text=_text(it.get("text"), 40, "Text"), f=it["f"],
                        x=_num(it.get("x"), -50, 370, "x"), y=_num(it.get("y"), 0, 380, "y"),
                        s=_num(it.get("s", 18), 4, 120, "Schriftgrösse"), r=_num(it.get("r", 0), -360, 360, "Drehung"))
            if it.get("o") not in (None, ""):
                base["o"] = _hex(it["o"], "Randfarbe")
        elif t == "stroke":
            pts = it.get("p")
            if not isinstance(pts, list) or len(pts) < 4 or len(pts) % 2 or len(pts) > MAX_STROKE_NUMBERS:
                raise ValueError("Pinselstrich: ungültig oder zu lang")
            stroke_numbers += len(pts)
            if stroke_numbers > MAX_ALL_STROKE_NUMBERS:
                raise ValueError("Zu viele Pinselstriche")
            base.update(p=[_num(v, -50, 380, "Punkt") for v in pts], w=_num(it.get("w", 3), 0.5, 30, "Pinselbreite"))
        else:
            raise ValueError("Unbekanntes Element")
        cake["items"].append(base)
    if len(json.dumps(cake, ensure_ascii=True)) > MAX_CAKE_JSON:
        raise ValueError("Die Torte ist zu gross (zu viele Pinselstriche?)")
    return cake


def cake_path(cid):
    return os.path.join(CAKES_DIR, f"{cid}.json") if DESIGN_ID_RE.fullmatch(cid or "") else None


def load_cake(cid):
    p = cake_path(cid)
    if not p or not os.path.isfile(p) or os.path.islink(p):
        return None
    try:
        with open(p, encoding="utf-8", errors="replace") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def list_cakes():
    out = []
    try:
        names = os.listdir(CAKES_DIR)
    except OSError:
        return out
    for fn in names:
        cid = fn[:-5] if fn.endswith(".json") else ""
        data = load_cake(cid) if DESIGN_ID_RE.fullmatch(cid) else None
        if data:
            out.append({"id": cid, "name": str(data.get("name") or cid)[:60], "data": data,
                        "mtime": os.path.getmtime(os.path.join(CAKES_DIR, fn))})
    out.sort(key=lambda c: -c["mtime"])
    return out


def new_cake_id(name):
    base = slugify(name) or "torte"
    if base in ("vorschau",):
        base = f"{base}-torte"
    cid, n = base, 2
    while os.path.exists(os.path.join(CAKES_DIR, f"{cid}.json")):
        cid = f"{base[:36]}-{n}"
        n += 1
    return cid


def save_cake_file(cid, cake):
    os.makedirs(CAKES_DIR, exist_ok=True)
    write_atomic(cake_path(cid), json.dumps(cake, ensure_ascii=True, separators=(",", ":")) + "\n")


def builtin_ids():
    """The built-in design "Klassisch" (site/ in the repo)."""
    return ["default"]


def design_dir(design_id):
    if design_id == "default":
        return DEFAULT_DESIGN_DIR
    if not DESIGN_ID_RE.match(design_id or ""):
        return None
    return os.path.join(DESIGNS_DIR, design_id)


def is_builtin(design_id):
    return design_id in builtin_ids()


def list_designs():
    out = []
    ids = builtin_ids()
    if os.path.isdir(DESIGNS_DIR):
        ids += sorted(d for d in os.listdir(DESIGNS_DIR) if DESIGN_ID_RE.match(d) and d not in ids
                      and os.path.isfile(os.path.join(DESIGNS_DIR, d, "index.html")))
    builtins = set(builtin_ids())
    for did in ids:
        folder = design_dir(did)
        m = read_manifest(folder)
        name = m.get("name") if isinstance(m.get("name"), str) else did
        desc = m.get("description") if isinstance(m.get("description"), str) else ""
        author = m.get("author") if isinstance(m.get("author"), str) else ""
        try:
            mtime = datetime.fromtimestamp(os.path.getmtime(os.path.join(folder, "index.html")))
        except OSError:
            mtime = None
        out.append({"id": did, "name": name[:60], "description": desc[:300], "author": author[:60],
                    "builtin": did in builtins, "mtime": mtime})
    return out


SCRIPT_TAG_RE = re.compile(r"<script\b([^<>]*)>", re.I)
SRC_ATTR_RE = re.compile(r"\bsrc\s*=", re.I)
SCRIPT_BODY_RE = re.compile(r"\s*(?!</script)\S", re.I)


def inline_script(index):
    """True if a <script> without src= has content. Linear time: each tag
    match stops at the next "<", whitespace runs are scanned once."""
    for m in SCRIPT_TAG_RE.finditer(index):
        if not SRC_ATTR_RE.search(m.group(1)) and SCRIPT_BODY_RE.match(index, m.end()):
            return True
    return False


def lint_design(folder):
    """Warnings for things the site's Content-Security-Policy will block."""
    warns = []
    index = read_text(os.path.join(folder, "index.html"))
    if inline_script(index):
        warns.append("index.html enthält Inline-<script>: wird von der CSP blockiert. Code in eine .js-Datei auslagern.")
    if re.search(r"<style[\s>]", index, re.I):
        warns.append("index.html enthält <style>: wird von der CSP blockiert. CSS in eine .css-Datei auslagern.")
    if re.search(r"\sstyle\s*=", index, re.I):
        warns.append("index.html enthält style=\"…\"-Attribute: werden von der CSP blockiert.")
    if re.search(r"\son[a-z]+\s*=", index, re.I):
        warns.append("index.html enthält Event-Handler wie onclick=\"…\": werden von der CSP blockiert, addEventListener verwenden.")
    for m in re.finditer(r"""(?:src|href)\s*=\s*["']?(https?://[^"'\s>]+)""", index, re.I):
        if "__DOMAIN__" not in m.group(1):
            warns.append(f"Externe Adresse {m.group(1)[:80]}: externe Dateien werden blockiert, alles muss im Zip liegen.")
            break
    for root, _, files in os.walk(folder):
        for fn in files:
            if fn.endswith(".css"):
                css = read_text(os.path.join(root, fn))
                if re.search(r"""(@import\s+(url\()?\s*["']?https?:|url\(\s*["']?https?:)""", css, re.I):
                    warns.append(f"{fn} lädt externe Dateien (z. B. Google Fonts): werden blockiert, Schriften ins Zip legen.")
    return warns


def extract_design(data, filename):
    """Validate a design zip and unpack it into DESIGNS_DIR/<id>.
    Returns (design_id, warnings). Raises DesignError."""
    if len(data) > MAX_ZIP:
        raise DesignError(f"Die Zip-Datei ist grösser als {mb(MAX_ZIP)}.")
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise DesignError("Das ist keine gültige Zip-Datei.")

    warns = []
    entries = []
    for info in zf.infolist():
        name = info.filename
        if info.is_dir():
            continue
        if "\\" in name or name.startswith("/") or "\x00" in name:
            raise DesignError(f"Ungültiger Pfad im Zip: {name!r}")
        parts = name.split("/")
        if any(p in ("", ".", "..") for p in parts):
            raise DesignError(f"Ungültiger Pfad im Zip: {name!r}")
        if "__MACOSX" in parts or parts[-1] in IGNORED_ZIP_NAMES:
            continue
        if any(p.startswith(".") for p in parts):
            warns.append(f"Versteckte Datei übersprungen: {name}")
            continue
        if stat.S_ISLNK(info.external_attr >> 16):
            raise DesignError(f"Symlinks sind nicht erlaubt: {name}")
        if info.flag_bits & 0x1:
            raise DesignError("Verschlüsselte Zip-Dateien werden nicht unterstützt.")
        bad = [p for p in parts if not ZIP_PART_RE.match(p)]
        if bad:
            raise DesignError(f"Dateiname mit unerlaubten Zeichen: {name!r} (nur A–Z, a–z, 0–9, Punkt, - und _; keine Leerzeichen/Umlaute)")
        ext = parts[-1].rsplit(".", 1)[-1].lower() if "." in parts[-1] else ""
        if ext not in ALLOWED_DESIGN_EXT:
            raise DesignError(f"Dateityp nicht erlaubt: {name} (erlaubt: {', '.join(sorted(ALLOWED_DESIGN_EXT))})")
        entries.append((parts, info))

    if not entries:
        raise DesignError("Das Zip ist leer.")
    if len(entries) > MAX_ZIP_FILES:
        raise DesignError(f"Zu viele Dateien im Zip (max. {MAX_ZIP_FILES}).")

    # A zipped folder: strip the single top-level directory.
    if not any(len(p) == 1 and p[0] == "index.html" for p, _ in entries):
        tops = {p[0] for p, _ in entries}
        if len(tops) == 1 and all(len(p) > 1 for p, _ in entries):
            entries = [(p[1:], i) for p, i in entries]
    if not any(len(p) == 1 and p[0] == "index.html" for p, _ in entries):
        raise DesignError("index.html fehlt (muss im Zip ganz oben liegen oder in genau einem Ordner).")

    seen = set()
    for p, _ in entries:
        key = "/".join(p).lower()
        if key in seen:
            raise DesignError(f"Doppelter Dateiname (Gross-/Kleinschreibung): {'/'.join(p)}")
        seen.add(key)

    os.makedirs(DESIGNS_DIR, exist_ok=True)
    tmp = tempfile.mkdtemp(dir=DESIGNS_DIR, prefix=".upload-")
    try:
        total = 0
        for parts, info in entries:
            dest = os.path.join(tmp, *parts)
            if not os.path.abspath(dest).startswith(tmp + os.sep):
                raise DesignError(f"Ungültiger Pfad im Zip: {'/'.join(parts)}")
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            size = 0
            with zf.open(info) as src, open(dest, "wb") as out:
                while True:
                    chunk = src.read(65536)
                    if not chunk:
                        break
                    size += len(chunk)
                    total += len(chunk)
                    if size > MAX_ZIP_MEMBER:
                        raise DesignError(f"Datei zu gross: {'/'.join(parts)} (max. {mb(MAX_ZIP_MEMBER)})")
                    if total > MAX_ZIP_TOTAL:
                        raise DesignError(f"Entpackt grösser als {mb(MAX_ZIP_TOTAL)}.")
                    out.write(chunk)
            os.chmod(dest, 0o640)

        with open(os.path.join(tmp, "index.html"), "rb") as f:
            try:
                f.read().decode("utf-8")
            except UnicodeDecodeError:
                raise DesignError("index.html muss UTF-8-kodiert sein.")

        manifest = {}
        if os.path.isfile(os.path.join(tmp, "design.json")):
            try:
                manifest = json.loads(read_text(os.path.join(tmp, "design.json")))
            except (ValueError, UnicodeDecodeError) as e:
                raise DesignError(f"design.json ist kein gültiges JSON: {e}")
            if not isinstance(manifest, dict):
                raise DesignError("design.json muss ein JSON-Objekt sein ({ … }).")
            bg = manifest.get("icon_background")
            if bg is not None and not (isinstance(bg, str) and re.fullmatch(r"#[0-9A-Fa-f]{6}", bg)):
                raise DesignError('design.json: "icon_background" muss eine Farbe wie "#d3dece" sein.')

        did = manifest.get("id") if isinstance(manifest.get("id"), str) else ""
        if did and not DESIGN_ID_RE.match(did):
            raise DesignError('design.json: "id" darf nur a–z, 0–9 und - enthalten (max. 40 Zeichen), z. B. "mein-design".')
        if not did:
            stem = os.path.basename(filename or "").rsplit(".", 1)[0]
            did = slugify(stem) or "design-" + datetime.now().strftime("%Y%m%d%H%M%S")
            if did.startswith("design-") and stem.lower().startswith("design-"):
                did = did[len("design-"):] or did
        if is_builtin(did):
            raise DesignError(f'Die Id "{did}" gehört zu einem eingebauten Design. Bitte "id" in design.json oder den Zip-Namen ändern.')
        if not DESIGN_ID_RE.match(did):
            raise DesignError(f"Ungültige Design-Id {did!r}.")

        warns += lint_design(tmp)
        return did, tmp, warns
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise


def install_design(tmp, did):
    """Move the unpacked design into place. The previous version (if any) is
    kept aside; returns its path for undo_install()/finish_install()."""
    final = os.path.join(DESIGNS_DIR, did)
    old = None
    if os.path.exists(final):
        old = tempfile.mkdtemp(dir=DESIGNS_DIR, prefix=".old-")
        os.rmdir(old)
        os.rename(final, old)
    os.rename(tmp, final)
    os.chmod(final, 0o750)
    return old


def undo_install(did, old):
    """Publishing failed: put the previous version back (or remove a new design)."""
    final = os.path.join(DESIGNS_DIR, did)
    shutil.rmtree(final, ignore_errors=True)
    if old:
        os.rename(old, final)


def finish_install(old):
    if old:
        shutil.rmtree(old, ignore_errors=True)


def migrate_designs():
    """Tidy up after a crash or an update: remove half-finished uploads, and
    if the active design no longer exists (e.g. a built-in design that was
    removed from the repo), switch back to "Klassisch" and say so."""
    if os.path.isdir(DESIGNS_DIR):
        for did in sorted(os.listdir(DESIGNS_DIR)):
            if did.startswith((".upload-", ".old-")):
                shutil.rmtree(os.path.join(DESIGNS_DIR, did), ignore_errors=True)
    if not os.path.isfile(SITE_ENV):
        return
    active = parse_env(read_text(SITE_ENV)).get("DESIGN") or "default"
    folder = design_dir(active)
    if active != "default" and not (folder and os.path.isfile(os.path.join(folder, "index.html"))):
        write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), {"DESIGN": "default"}))
        add_notice(f"Das Design „{active}“ gibt es nicht mehr. Die Seite verwendet jetzt wieder „Klassisch“.")
        log(f"active design {active} not found, switched to default")


def test_build(folder):
    out = tempfile.mkdtemp(prefix="design-test-")
    try:
        return run_script([os.path.join(REPO_DIR, "scripts", "build.sh"), os.path.join(out, "site")],
                          {"BIRTHDAY_DESIGN_DIR": folder}, timeout=180)
    finally:
        shutil.rmtree(out, ignore_errors=True)


def make_tree_public(root):
    """nginx (www-data) must read the preview; the service umask is 027."""
    os.chmod(root, 0o755)
    for base, dirs, files in os.walk(root):
        for d in dirs:
            os.chmod(os.path.join(base, d), 0o755)
        for f in files:
            os.chmod(os.path.join(base, f), 0o644)


def old_build(path, now):
    """A .build-* folder older than any build can take (timeout 180 s) is a leftover."""
    try:
        return now - os.path.getmtime(path) > 600
    except OSError:
        return True


def clean_previews(keep=None):
    if not os.path.isdir(PREVIEW_ROOT):
        return
    now = time.time()
    for name in os.listdir(PREVIEW_ROOT):
        path = os.path.join(PREVIEW_ROOT, name)
        try:
            old = now - os.path.getmtime(path) > PREVIEW_MAX_AGE
        except OSError:
            continue
        if name.startswith(".build-") and not old_build(path, now):
            continue                       # a preview being built right now
        if name != keep and (old or name.startswith(".") or not DESIGN_ID_RE.match(name)):
            shutil.rmtree(path, ignore_errors=True)


_LAST_CLEAN = [0.0]


def clean_previews_now_and_then():
    """Old previews are removed at most once an hour (from the dashboard)."""
    now = time.time()
    if now - _LAST_CLEAN[0] < 3600:
        return
    _LAST_CLEAN[0] = now
    try:
        clean_previews()
    except OSError:
        pass


def remove_preview(did):
    if DESIGN_ID_RE.match(did or ""):
        shutil.rmtree(os.path.join(PREVIEW_ROOT, did), ignore_errors=True)


def build_preview(did, overrides=None, custom=None, texts=None):
    """Build design `did` with the current texts/photo into PREVIEW_ROOT/<did>/.
    `overrides` are unsaved site.env values (e.g. cake style) for this preview
    only: they go into a temporary copy of site.env. `custom` is an unsaved
    painted cake (already validated). Returns (ok, log)."""
    folder = design_dir(did)
    os.makedirs(PREVIEW_ROOT, exist_ok=True)
    tmp = tempfile.mkdtemp(dir=PREVIEW_ROOT, prefix=".build-")
    try:
        out = os.path.join(tmp, "site")
        extra = {"BIRTHDAY_DESIGN_DIR": folder, "BIRTHDAY_PREVIEW": "1"}
        if overrides:
            env_copy = os.path.join(tmp, "site.env")
            write_atomic(env_copy, update_env(read_text(SITE_ENV), overrides), 0o600)
            extra.update({"SITE_ENV": env_copy, "BIRTHDAY_CONFIG_DIR": STATE_DIR})
        if custom is not None:
            cake_file = os.path.join(tmp, "cake.json")
            write_atomic(cake_file, json.dumps(custom, ensure_ascii=True, separators=(",", ":")), 0o600)
            extra["BIRTHDAY_CUSTOM_CAKE_FILE"] = cake_file
        if texts is not None:
            texts_file = os.path.join(tmp, "texts.json")
            write_atomic(texts_file, json.dumps(texts, ensure_ascii=False), 0o600)
            extra["BIRTHDAY_TEXTS_FILE"] = texts_file
        ok, log_out = run_script([os.path.join(REPO_DIR, "scripts", "build.sh"), out], extra, timeout=180)
        if not ok:
            return False, log_out
        make_tree_public(out)
        final = os.path.join(PREVIEW_ROOT, did)
        old = None
        if os.path.exists(final):
            old = os.path.join(tmp, "old")
            os.rename(final, old)
        os.rename(out, final)
        os.utime(final)
        return True, log_out
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
        clean_previews(keep=did)


def zip_design(did):
    folder = design_dir(did)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for root, dirs, files in os.walk(folder):
            dirs[:] = sorted(d for d in dirs if not d.startswith("."))
            for fn in sorted(files):
                if fn.startswith("."):
                    continue
                full = os.path.join(root, fn)
                if os.path.islink(full) or not os.path.isfile(full):
                    continue
                zf.write(full, os.path.relpath(full, folder))
        if os.path.isfile(DESIGNS_GUIDE) and not os.path.exists(os.path.join(folder, "DESIGNS.md")):
            zf.write(DESIGNS_GUIDE, "DESIGNS.md")
    return buf.getvalue()


# ---------------------------------------------------------------------------
# Page content beyond site.env: photos, music, page texts, visits
# ---------------------------------------------------------------------------

PHOTO_ID_RE = re.compile(r"[a-z0-9]{8,32}")
TEXT_ID_RE = re.compile(r"[a-z0-9_]{1,40}")
LANG_NAMES = {"de": "Deutsch", "en": "English"}
MUSIC_TYPES = {"mp3": "audio/mpeg", "m4a": "audio/mp4", "ogg": "audio/ogg"}
TIMEZONES = ["Europe/Zurich", "Europe/Berlin", "Europe/Vienna", "Europe/Paris", "Europe/Rome",
             "Europe/Amsterdam", "Europe/London", "Europe/Madrid", "Europe/Lisbon", "Europe/Athens",
             "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles",
             "Asia/Dubai", "Asia/Bangkok", "Asia/Tokyo", "Australia/Sydney", "UTC"]
NOTIFY_URL_RE = re.compile(r"https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?\Z")


def magick():
    for c in ("magick", "convert", "convert-im7.q16", "convert-im6.q16"):
        found = shutil.which(c)
        if found:
            return found
    return None


def process_photo(data, max_px=1600):
    """Upright, at most max_px on the long side, a JPEG without any metadata
    (no EXIF/GPS/camera data). Returns (jpeg_bytes, width, height)."""
    ext = image_ext(data)
    if not ext:
        raise ValueError("Nur JPG, PNG oder WebP (iPhone-Fotos vorher als JPG exportieren, HEIC geht nicht).")
    im = magick()
    if not im:
        raise ValueError("ImageMagick fehlt im Container (apt install imagemagick).")
    fmt = "jpeg" if ext == "jpg" else ext   # explicit decoder: no format guessing
    with tempfile.TemporaryDirectory(prefix="photo-") as tmp:
        src, dst = os.path.join(tmp, "in"), os.path.join(tmp, "out.jpg")
        with open(src, "wb") as f:
            f.write(data)
        try:
            r = subprocess.run([im, f"{fmt}:{src}[0]", "-auto-orient", "-resize", f"{max_px}x{max_px}>",
                                "-strip", "-interlace", "Plane", "-quality", "84", f"jpeg:{dst}"],
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120)
            if r.returncode != 0 or not os.path.isfile(dst):
                raise ValueError("Das Bild konnte nicht gelesen werden. " + r.stdout.decode("utf-8", "replace")[-300:])
            size = subprocess.run([im, f"jpeg:{dst}", "-format", "%w %h", "info:"],
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60)
        except subprocess.TimeoutExpired:
            raise ValueError("Das Bild ist zu gross zum Verarbeiten.")
        m = re.fullmatch(rb"\s*(\d+) (\d+)\s*", size.stdout or b"")
        w, h = (int(m.group(1)), int(m.group(2))) if m else (0, 0)
        with open(dst, "rb") as f:
            return f.read(), w, h


def has_metadata(jpeg):
    head = jpeg[:262144]
    return b"Exif\x00\x00" in head or b"http://ns.adobe.com/xap" in head


def photo_file(pid):
    return os.path.join(PHOTOS_DIR, f"{pid}.jpg")


def load_photos():
    try:
        data = json.loads(read_text(PHOTOS_JSON) or "{}")
    except ValueError:
        data = {}
    items = []
    for it in data.get("items", []) if isinstance(data, dict) else []:
        if not isinstance(it, dict) or not PHOTO_ID_RE.fullmatch(str(it.get("id", ""))):
            continue
        if not os.path.isfile(photo_file(it["id"])):
            continue
        w, h = it.get("w"), it.get("h")
        items.append({"id": it["id"], "caption": str(it.get("caption") or "")[:200],
                      "w": w if isinstance(w, int) else 0, "h": h if isinstance(h, int) else 0})
    return items[:MAX_PHOTOS]


def save_photos(items):
    """Write photos.json; photo files that are no longer listed are removed."""
    os.makedirs(PHOTOS_DIR, exist_ok=True)
    write_atomic(PHOTOS_JSON, json.dumps({"items": items}, ensure_ascii=False, indent=1) + "\n")
    keep = {f"{it['id']}.jpg" for it in items}
    for fn in os.listdir(PHOTOS_DIR):
        if fn.endswith(".jpg") and fn not in keep:
            os.unlink(os.path.join(PHOTOS_DIR, fn))


def migrate_photo():
    """The single photo.* from earlier versions becomes the first photo of the list."""
    if os.path.exists(PHOTOS_JSON):
        return
    src, _ = find_image("photo")
    if not src:
        return
    with open(src, "rb") as f:
        jpg, w, h = process_photo(f.read())
    pid = secrets.token_hex(6)
    os.makedirs(PHOTOS_DIR, exist_ok=True)
    write_atomic(photo_file(pid), jpg)
    caption = parse_env(read_text(SITE_ENV)).get("PHOTO_CAPTION", "")
    save_photos([{"id": pid, "caption": caption, "w": w, "h": h}])
    for ext in ("jpg", "jpeg", "png", "webp"):
        try:
            os.unlink(os.path.join(STATE_DIR, f"photo.{ext}"))
        except FileNotFoundError:
            pass
    if caption:
        write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), {"PHOTO_CAPTION": ""}))
    log("moved photo.* into the photo list (photos/)")


def music_ext(data):
    if data[:3] == b"ID3" or (len(data) > 2 and data[0] == 0xFF and (data[1] & 0xE0) == 0xE0):
        return "mp3"
    if data[4:8] == b"ftyp":
        return "m4a"
    if data[:4] == b"OggS":
        return "ogg"
    return None


def find_music():
    for ext in MUSIC_TYPES:
        p = os.path.join(STATE_DIR, f"music.{ext}")
        if os.path.isfile(p) and not os.path.islink(p):
            return p, ext
    return None, None


# -- page texts (designs with texts.json) -----------------------------------

def texts_spec(did):
    """texts.json of a design, cleaned up; None if the design has none."""
    folder = design_dir(did)
    if not folder:
        return None
    try:
        spec = json.loads(read_text(os.path.join(folder, "texts.json")) or "null")
    except ValueError:
        return None
    if not isinstance(spec, dict) or not isinstance(spec.get("texts"), list):
        return None
    langs = [x for x in spec.get("languages") or ["de"] if isinstance(x, str) and re.fullmatch(r"[a-z]{2}", x)]
    texts = [t for t in spec["texts"] if isinstance(t, dict) and isinstance(t.get("id"), str)
             and TEXT_ID_RE.fullmatch(t["id"])]
    return {"languages": langs or ["de"], "texts": texts}


def text_default(t, lang, langs):
    v = t.get(lang)
    if not isinstance(v, str) or not v:
        v = t.get(langs[0])
    return v if isinstance(v, str) else ""


def text_field(t, key):
    """A label/hint of a texts.json entry: a string or {"de": …, "en": …}."""
    v = t.get(key)
    if isinstance(v, dict):
        v = v.get("de") or next((x for x in v.values() if isinstance(x, str)), "")
    return v.strip() if isinstance(v, str) else ""


def text_multiline(t, langs):
    return bool(t.get("multiline")) or any("\n" in text_default(t, lang, langs) for lang in langs)


def texts_path(did):
    return os.path.join(TEXTS_DIR, f"{did}.json") if DESIGN_ID_RE.match(did or "") else None


def load_text_overrides(did):
    p = texts_path(did)
    try:
        data = json.loads(read_text(p) or "{}") if p else {}
    except ValueError:
        return {}
    if not isinstance(data, dict):
        return {}
    return {k: v for k, v in data.items() if isinstance(k, str) and isinstance(v, str)}


def clean_text(val, multiline):
    val = SEPARATORS_RE.sub("\n", (val or "").replace("\r\n", "\n").replace("\r", "\n"))
    val = CONTROL_RE.sub("", val.replace("\t", " "))
    if multiline:
        return "\n".join(line.rstrip() for line in val.split("\n")).strip()
    return re.sub(r"\s+", " ", val).strip()


# -- visits (the page's beacon, only with NOTIFY=on) ------------------------

VISIT_EVENTS = {"open": "Seite geöffnet", "wait": "Seite geöffnet, Countdown lief noch",
                "letter": "Brief geöffnet", "wish": "Wunsch-Kerze angezündet"}
VISIT_LOCK = threading.Lock()
LAST_PUSH = {}


def device_kind(ua):
    for needle, name in (("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android"), ("Macintosh", "Mac"),
                         ("Windows", "Windows"), ("CrOS", "Chromebook"), ("Linux", "Linux")):
        if needle in (ua or ""):
            return name
    return "Gerät"


def local_zone(cfg=None):
    name = (cfg if cfg is not None else parse_env(read_text(SITE_ENV))).get("TIMEZONE") or "Europe/Zurich"
    try:
        return ZoneInfo(name) if ZoneInfo else None
    except Exception:
        return None


def fmt_time(ts, cfg=None):
    tz = local_zone(cfg)
    dt = datetime.fromtimestamp(ts, tz) if tz else datetime.fromtimestamp(ts)
    return f"{('Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So')[dt.weekday()]} {dt:%d.%m.%Y, %H:%M}"


def load_visits():
    try:
        data = json.loads(read_text(VISITS_FILE) or "[]")
    except ValueError:
        return []
    return [v for v in data if isinstance(v, dict) and isinstance(v.get("t"), int)
            and v.get("e") in VISIT_EVENTS][-300:] if isinstance(data, list) else []


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A push goes to exactly the URL the admin entered: a redirect would
    turn the POST into a GET to wherever the server points (even http://)."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


PUSH_OPENER = urllib.request.build_opener(_NoRedirect)


def push_notification(url, message):
    """ntfy-style push: POST the message as text. Returns (ok, detail)."""
    try:
        req = urllib.request.Request(url, data=message.encode("utf-8"), method="POST", headers={
            "Title": "Geburtstagsseite", "Tags": "tada", "Content-Type": "text/plain; charset=utf-8"})
        with PUSH_OPENER.open(req, timeout=8) as r:
            return 200 <= r.status < 300, f"HTTP {r.status}"
    except Exception as exc:
        log(f"push to {urllib.parse.urlsplit(url).netloc} failed: {exc!r}")
        return False, str(exc)[:200]


def record_visit(secret, event, ua, own_device=False):
    """The page's beacon (/<secret>/__seen.gif through nginx). Counts only with
    NOTIFY=on and the right secret; the admin's own browsers don't count."""
    if event not in VISIT_EVENTS or own_device:
        return
    cfg = parse_env(read_text(SITE_ENV))
    want = cfg.get("SECRET") or ""
    if cfg.get("NOTIFY") != "on" or not want or not hmac.compare_digest(secret.encode(), want.encode()):
        return
    now = int(time.time())
    url, push = cfg.get("NOTIFY_URL") or "", False
    with VISIT_LOCK:
        visits = load_visits()
        if any(v["e"] == event and now - v["t"] < 120 for v in visits[-20:]):
            return
        visits.append({"t": now, "e": event, "d": device_kind(ua)})
        write_atomic(VISITS_FILE, json.dumps(visits[-300:]), 0o600)
        if url and NOTIFY_URL_RE.match(url) and now - LAST_PUSH.get(event, 0) > 600:
            LAST_PUSH[event] = now
            push = True
    if push:
        msg = f"🎉 {VISIT_EVENTS[event]} ({device_kind(ua)}, {fmt_time(now, cfg)})"
        threading.Thread(target=push_notification, args=(url, msg), daemon=True).start()


# ---------------------------------------------------------------------------
# Rollback, version history and backups
# ---------------------------------------------------------------------------

# Every file of the page content, relative to STATE_DIR.
STATE_REL_RE = re.compile(
    r"(site\.env|letter\.txt|(photo|signature)\.(jpg|jpeg|png|webp)|music\.(mp3|m4a|ogg)"
    r"|photos/photos\.json|photos/[a-z0-9]{8,32}\.jpg|texts/[a-z0-9][a-z0-9-]{0,39}\.json"
    r"|cakes/[a-z0-9][a-z0-9-]{0,39}\.json)")
VERSION_ID_RE = re.compile(r"\d{8}-\d{6}-\d{6}")
HISTORY_KEEP = 25
BACKUP_FORMAT = 1
MAX_RESTORE_TOTAL = 150 * 1024 * 1024
STORED_EXT = {"jpg", "jpeg", "png", "webp", "gif", "avif", "mp3", "m4a", "ogg", "mp4", "webm", "woff", "woff2"}


def managed_paths():
    """The page content in STATE_DIR: what the rollback of a failed publish,
    a version and a backup cover (paths may not exist)."""
    paths = {SITE_ENV, LETTER_FILE}
    for base in ("photo", "signature"):
        for ext in ("jpg", "jpeg", "png", "webp"):
            paths.add(os.path.join(STATE_DIR, f"{base}.{ext}"))
    for ext in MUSIC_TYPES:
        paths.add(os.path.join(STATE_DIR, f"music.{ext}"))
    for sub in (PHOTOS_DIR, TEXTS_DIR, CAKES_DIR):
        if os.path.isdir(sub) and not os.path.islink(sub):
            paths.update(os.path.join(sub, fn) for fn in os.listdir(sub))
    return {p for p in paths if STATE_REL_RE.fullmatch(os.path.relpath(p, STATE_DIR))}


class Snapshot:
    """Hard links of the page content (cheap, even for photos and music), so a
    failed publish can put everything back exactly as it was."""

    def __init__(self, extra=()):
        self.dir = tempfile.mkdtemp(dir=STATE_DIR, prefix=".snap-")
        self.extra = {p for p in extra if p}
        self.files = set()
        for p in managed_paths() | self.extra:
            if os.path.isfile(p) and not os.path.islink(p):
                rel = os.path.relpath(p, STATE_DIR)
                dst = os.path.join(self.dir, rel)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                try:
                    os.link(p, dst)
                except OSError:
                    shutil.copy2(p, dst)
                self.files.add(rel)

    def restore(self):
        for p in managed_paths() | self.extra:
            if os.path.relpath(p, STATE_DIR) not in self.files and os.path.lexists(p):
                os.unlink(p)
        for rel in self.files:
            src, dst = os.path.join(self.dir, rel), os.path.join(STATE_DIR, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            tmp = dst + ".restore"
            try:
                os.link(src, tmp)
            except OSError:
                shutil.copy2(src, tmp)
            os.replace(tmp, dst)

    def close(self):
        shutil.rmtree(self.dir, ignore_errors=True)


def version_files():
    """rel path -> sha256 of the content as it is now. Blobs are stored once
    (a photo that doesn't change costs nothing in later versions). Of the
    painted cakes only the live one belongs to the page."""
    live = parse_env(read_text(SITE_ENV)).get("CAKE_CUSTOM") or ""
    files = {}
    for p in sorted(managed_paths()):
        rel = os.path.relpath(p, STATE_DIR)
        if rel.startswith("cakes/") and rel != f"cakes/{live}.json":
            continue
        if not os.path.isfile(p) or os.path.islink(p):
            continue
        with open(p, "rb") as f:
            data = f.read()
        digest = hashlib.sha256(data).hexdigest()
        blob = os.path.join(HISTORY_DIR, "blobs", digest)
        if not os.path.exists(blob):
            write_atomic(blob, data, 0o600)
        files[rel] = digest
    return files


def list_versions():
    d = os.path.join(HISTORY_DIR, "versions")
    out = []
    for fn in sorted(os.listdir(d), reverse=True) if os.path.isdir(d) else []:
        vid = fn[:-5]
        if not fn.endswith(".json") or not VERSION_ID_RE.fullmatch(vid):
            continue
        try:
            m = json.loads(read_text(os.path.join(d, fn)))
        except ValueError:
            continue
        if isinstance(m, dict) and isinstance(m.get("files"), dict) and isinstance(m.get("time"), int):
            out.append({"id": vid, "time": m["time"], "note": str(m.get("note", ""))[:160], "files": m["files"]})
    return out


def record_version(note):
    try:
        files = version_files()
        versions = list_versions()
        if versions and versions[0]["files"] == files:
            return
        now = datetime.now()
        vid = now.strftime("%Y%m%d-%H%M%S-%f")
        write_atomic(os.path.join(HISTORY_DIR, "versions", f"{vid}.json"),
                     json.dumps({"time": int(now.timestamp()), "note": note, "files": files},
                                ensure_ascii=False) + "\n", 0o600)
        versions = list_versions()
        for v in versions[HISTORY_KEEP:]:
            os.unlink(os.path.join(HISTORY_DIR, "versions", f"{v['id']}.json"))
        used = {h for v in versions[:HISTORY_KEEP] for h in v["files"].values()}
        blobs = os.path.join(HISTORY_DIR, "blobs")
        for fn in os.listdir(blobs) if os.path.isdir(blobs) else []:
            if fn not in used:
                os.unlink(os.path.join(blobs, fn))
    except OSError as exc:
        log(f"version history not updated: {exc!r}")


def replace_content(files, keep_env):
    """Make the page content exactly `files` (rel path -> bytes). site.env keeps
    the current values of `keep_env`. Painted cakes not in `files` stay: they
    are also the editor's drafts."""
    cur = parse_env(read_text(SITE_ENV))
    for p in managed_paths():
        rel = os.path.relpath(p, STATE_DIR)
        if rel not in files and not rel.startswith("cakes/") and os.path.lexists(p):
            os.unlink(p)
    for rel, data in files.items():
        if rel == "site.env":
            keep = {k: cur[k] for k in keep_env if cur.get(k)}
            data = update_env(data.decode("utf-8", "replace"), keep).encode("utf-8")
        write_atomic(os.path.join(STATE_DIR, rel), data)


def version_content(v):
    files = {}
    for rel, digest in v["files"].items():
        if STATE_REL_RE.fullmatch(rel) and re.fullmatch(r"[0-9a-f]{64}", str(digest)):
            with open(os.path.join(HISTORY_DIR, "blobs", digest), "rb") as f:
                files[rel] = f.read()
    return files


def make_backup(include_designs):
    """Zip of the page content (and uploaded designs) in a temp file.
    Never included: the admin password, sessions, visits, version history."""
    tmp = tempfile.TemporaryFile()
    with zipfile.ZipFile(tmp, "w") as zf:
        def add(path, arc):
            ext = arc.rsplit(".", 1)[-1].lower()
            zf.write(path, arc, compress_type=zipfile.ZIP_STORED if ext in STORED_EXT else zipfile.ZIP_DEFLATED)
        meta = {"app": "birthday", "format": BACKUP_FORMAT, "designs": bool(include_designs),
                "created": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        zf.writestr("backup.json", json.dumps(meta, indent=1) + "\n", compress_type=zipfile.ZIP_DEFLATED)
        for p in sorted(managed_paths()):
            if os.path.isfile(p) and not os.path.islink(p):
                add(p, os.path.relpath(p, STATE_DIR))
        if include_designs and os.path.isdir(DESIGNS_DIR):
            builtins = set(builtin_ids())
            for did in sorted(os.listdir(DESIGNS_DIR)):
                folder = os.path.join(DESIGNS_DIR, did)
                if not DESIGN_ID_RE.match(did) or did in builtins or os.path.islink(folder) or not os.path.isdir(folder):
                    continue
                for root, dirs, fns in os.walk(folder):
                    dirs[:] = sorted(d for d in dirs if not os.path.islink(os.path.join(root, d)))
                    for fn in sorted(fns):
                        full = os.path.join(root, fn)
                        if os.path.isfile(full) and not os.path.islink(full):
                            add(full, "designs/" + os.path.relpath(full, DESIGNS_DIR))
    size = tmp.tell()
    tmp.seek(0)
    return tmp, size


def read_backup(data):
    """Check a backup zip. Returns (files, designs, skipped): files is
    rel path -> bytes, designs is id -> {path: bytes}. Raises DesignError."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
        if len(zf.infolist()) > MAX_BACKUP_FILES:
            raise DesignError(f"Das Backup hat mehr als {MAX_BACKUP_FILES} Dateien.")
        # Read backup.json with a cap: a crafted zip could inflate it to gigabytes.
        with zf.open("backup.json") as f:
            raw = f.read(MAX_BACKUP_META + 1)
        if len(raw) > MAX_BACKUP_META:
            raise DesignError("backup.json im Backup ist zu gross.")
        meta = json.loads(raw)
    except (zipfile.BadZipFile, KeyError, ValueError):
        raise DesignError("Das ist kein Backup der Geburtstagsseite (backup.json fehlt).")
    if not isinstance(meta, dict) or meta.get("app") != "birthday" or meta.get("format") != BACKUP_FORMAT:
        raise DesignError("Unbekanntes Backup-Format.")
    files, designs, skipped, total = {}, {}, [], 0
    builtins = set(builtin_ids())
    for info in zf.infolist():
        name = info.filename
        if info.is_dir() or name == "backup.json":
            continue
        if stat.S_ISLNK(info.external_attr >> 16) or info.flag_bits & 0x1:
            raise DesignError(f"Ungültiger Eintrag im Backup: {name!r}")
        m = re.fullmatch(r"designs/([a-z0-9][a-z0-9-]{0,39})/(.+)", name)
        design_ok = False
        if m and m.group(1) not in builtins:
            parts = m.group(2).split("/")
            ext = parts[-1].rsplit(".", 1)[-1].lower() if "." in parts[-1] else ""
            design_ok = (all(ZIP_PART_RE.match(p) and not p.startswith(".") for p in parts)
                         and ext in ALLOWED_DESIGN_EXT)
        if not STATE_REL_RE.fullmatch(name) and not design_ok:
            skipped.append(name)
            continue
        with zf.open(info) as f:
            content = f.read(MAX_ZIP_MEMBER + 1)
        if len(content) > MAX_ZIP_MEMBER:
            raise DesignError(f"Datei im Backup zu gross: {name}")
        total += len(content)
        if total > MAX_RESTORE_TOTAL:
            raise DesignError(f"Das Backup ist entpackt grösser als {mb(MAX_RESTORE_TOTAL)}.")
        if design_ok:
            designs.setdefault(m.group(1), {})[m.group(2)] = content
        else:
            files[name] = content
    if "site.env" not in files:
        raise DesignError("Im Backup fehlt site.env.")
    for did in [d for d, fs in designs.items() if "index.html" not in fs]:
        skipped.append(f"designs/{did}/ (ohne index.html)")
        del designs[did]
    for rel in [r for r in files if r.startswith("photos/") and r.endswith(".jpg") and has_metadata(files[r])]:
        files[rel] = process_photo(files[rel])[0]   # never publish metadata from an edited backup
    return files, designs, skipped


def install_designs_from(designs):
    """Unpack the designs of a backup. Returns [(id, previous version)] for
    finish_install()/undo_install()."""
    done = []
    try:
        for did, fs in sorted(designs.items()):
            tmp = tempfile.mkdtemp(dir=DESIGNS_DIR, prefix=".upload-")
            for rel, content in fs.items():
                dest = os.path.join(tmp, *rel.split("/"))
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with open(dest, "wb") as f:
                    f.write(content)
            done.append((did, install_design(tmp, did)))
    except BaseException:
        for did, old in reversed(done):
            undo_install(did, old)
        raise
    return done


# ---------------------------------------------------------------------------
# Start-up housekeeping (also run by publish_site before a build: --migrate)
# ---------------------------------------------------------------------------

def prepare_dirs():
    for d in (STATE_DIR, DESIGNS_DIR, ADMIN_DIR, CAKES_DIR, TEXTS_DIR, PHOTOS_DIR, HISTORY_DIR):
        os.makedirs(d, exist_ok=True)
    os.chmod(ADMIN_DIR, 0o700)


def migrate_state():
    prepare_dirs()
    for fn in os.listdir(STATE_DIR):
        if fn.startswith(".snap-"):
            shutil.rmtree(os.path.join(STATE_DIR, fn), ignore_errors=True)
    with STATE_LOCK:
        migrate_designs()
        try:
            migrate_photo()
        except (ValueError, OSError) as exc:
            log(f"photo not moved into the photo list: {exc}")
        if os.path.isfile(SITE_ENV) and not list_versions():
            record_version("Ausgangszustand")


# ---------------------------------------------------------------------------
# Request parsing helpers
# ---------------------------------------------------------------------------

class Form:
    def __init__(self):
        self.fields = {}
        self.files = {}   # name -> (filename, bytes), the first file of that field
        self.multi = {}   # name -> [(filename, bytes), ...]

    def get(self, name, default=""):
        return self.fields.get(name, default)


def parse_body(ctype, body):
    form = Form()
    ctype = ctype or ""
    if ctype.startswith("application/x-www-form-urlencoded"):
        for k, v in urllib.parse.parse_qsl(body.decode("utf-8", "replace"), keep_blank_values=True):
            form.fields[k] = v
    elif ctype.startswith("multipart/form-data"):
        msg = email.parser.BytesParser(policy=email.policy.HTTP).parsebytes(
            b"Content-Type: " + ctype.encode("latin-1") + b"\r\n\r\n" + body)
        if not msg.is_multipart():
            return form
        for part in msg.iter_parts():
            name = part.get_param("name", header="content-disposition")
            if not name:
                continue
            payload = part.get_payload(decode=True) or b""
            filename = part.get_filename()
            if filename is not None:
                if payload:
                    form.files.setdefault(name, (filename, payload))
                    form.multi.setdefault(name, []).append((filename, payload))
            else:
                form.fields[name] = payload.decode("utf-8", "replace")
    return form


def image_ext(data):
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if len(data) > 12 and data[0:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


IMAGE_ORDER = {"signature": ("png", "jpg", "jpeg", "webp")}   # same order as lib.sh


def find_image(base):
    for ext in IMAGE_ORDER.get(base, ("jpg", "jpeg", "png", "webp")):
        p = os.path.join(STATE_DIR, f"{base}.{ext}")
        if os.path.isfile(p):
            return p, ext
    return None, None


# ---------------------------------------------------------------------------
# HTML
# ---------------------------------------------------------------------------

def e(s):
    return html.escape(str(s if s is not None else ""), quote=True)


def css_version():
    try:
        return str(int(os.path.getmtime(os.path.join(STATIC_DIR, "admin.css"))))
    except OSError:
        return "0"


def static_version(name):
    try:
        return str(int(os.path.getmtime(os.path.join(STATIC_DIR, name))))
    except OSError:
        return "0"


def page(title, body, wide=False, scripts=()):
    return f"""<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>{e(title)} · Geburtstagsseite</title>
<link rel="stylesheet" href="/admin/static/admin.css?v={css_version()}">
</head>
<body>
<main class="wrap{' wide' if wide else ''}">
{body}
</main>
{''.join(f'<script src="/admin/static/{n}?v={static_version(n)}" defer></script>' for n in scripts)}
</body>
</html>
"""


def flash_html(items):
    out = []
    for kind, text, detail in items:
        d = ""
        if detail:
            d = f'<details><summary>Details</summary><pre>{e(detail[-6000:])}</pre></details>'
        out.append(f'<div class="flash {e(kind)}" role="status"><p>{e(text)}</p>{d}</div>')
    return "\n".join(out)


def auth_card(title, intro, fields, action, button, error="", info=""):
    err = f'<div class="flash error" role="alert"><p>{e(error)}</p></div>' if error else ""
    if info:
        err = f'<div class="flash warn" role="status"><p>{e(info)}</p></div>' + err
    return page(title, f"""
<section class="card auth">
  <p class="kicker">Geburtstagsseite</p>
  <h1>{e(title)}</h1>
  <p class="muted">{intro}</p>
  {err}
  <form method="post" action="{e(action)}">
    {fields}
    <button type="submit" class="primary">{e(button)}</button>
  </form>
</section>""")


def setup_page(error=""):
    fields = f"""
    <label>Setup-Code
      <input name="code" required autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX">
    </label>
    <label>Neues Passwort <span class="muted">(mind. {PASSWORD_MIN} Zeichen)</span>
      <input type="password" name="password" required minlength="{PASSWORD_MIN}" maxlength="200" autocomplete="new-password">
    </label>
    <label>Passwort wiederholen
      <input type="password" name="password2" required minlength="{PASSWORD_MIN}" maxlength="200" autocomplete="new-password">
    </label>"""
    intro = ("Erste Anmeldung: Leg jetzt dein Passwort fest. Den Setup-Code zeigt <code>install.sh</code> "
             "am Ende an, oder im Container: <code>cat /var/lib/birthday/admin/setup-code</code>")
    return auth_card("Admin einrichten", intro, fields, "/admin/setup", "Passwort festlegen", error)


def login_page(error="", info="", next_url=""):
    nxt = f'<input type="hidden" name="next" value="{e(next_url)}">' if next_url else ""
    fields = nxt + """
    <label>Passwort
      <input type="password" name="password" required autocomplete="current-password" autofocus>
    </label>"""
    return auth_card("Anmelden", "Admin-Konsole der Geburtstagsseite.", fields, "/admin/login", "Anmelden", error, info)


def cake_section(csrf, cfg, active):
    o = cake_options()
    styles, palettes, scopes = o.get("styles", []), o.get("palettes", []), o.get("scopes", [])
    if not styles or not palettes:
        return ""
    cur_style, cur_pal, cur_scope = cake_choice(cfg)

    def options(items, cur):
        return "".join(f'<option value="{e(i["id"])}"{" selected" if i["id"] == cur else ""}>{e(i["name"])}</option>'
                       for i in items)

    scope_html = "".join(
        f'<label class="check"><input type="radio" name="PALETTE_SCOPE" value="{e(sc["id"])}"'
        f'{" checked" if sc["id"] == cur_scope else ""}> {e(sc["name"])}</label>' for sc in scopes)
    hidden = set(filter(None, (cfg.get("HIDE_DECOR") or "").split(",")))
    own = parse_colors(cfg.get("CUSTOM_COLORS"))
    decor = o.get("decor", [])
    decor_html = "".join(
        f'<label class="check"><input type="checkbox" name="decor_{e(d["id"])}" value="1"'
        f'{"" if d["id"] in hidden else " checked"}> {e(d["name"])}</label>' for d in decor)
    colors_html = "".join(
        f'<div class="color-row" data-key="{e(c["id"])}" data-from="{e(c["from"])}">'
        f'<input type="checkbox" name="use_{e(c["id"])}" value="1" id="use_{e(c["id"])}"{" checked" if c["id"] in own else ""}>'
        f'<input type="color" name="color_{e(c["id"])}" value="{e(own.get(c["id"]) or color_from(cur_pal, c["from"]))}"'
        f' aria-label="{e(c["name"])}">'
        f'<label for="use_{e(c["id"])}">{e(c["name"])}</label></div>'
        for c in o.get("colors", []))
    note = ""
    if active != "default":
        note = ('<label class="check"><input type="checkbox" name="activate_default" value="1" checked> '
                'Design „Klassisch“ aktivieren <span class="muted">(Tortenform und Farben gibt es nur dort; '
                f'gerade aktiv: <code>{e(active)}</code>)</span></label>')
    combos = len(styles) * len(palettes)
    live_cake = load_cake(cfg.get("CAKE_CUSTOM") or "") if cfg.get("CAKE_CUSTOM") else None
    if live_cake:
        note += ('<p class="flash warn small"><span>Gerade ist deine gemalte Torte '
                 f'„{e(live_cake.get("name") or cfg.get("CAKE_CUSTOM"))}“ live. „Speichern &amp; veröffentlichen“ hier '
                 'schaltet zurück auf die gewählte Tortenform.</span></p>')
    return f"""
<section class="card cake-card" id="torte">
  <h2>Torte &amp; Farben <span class="muted small">(Design „Klassisch“)</span></h2>
  <div class="cake-pick">
    <div class="cake-stage" id="cake-stage" data-candles="{e(cfg.get('CANDLES', '5'))}" aria-hidden="true"></div>
    <form method="post" action="/admin/cake" class="cake-form" id="cake-form">
      {csrf}
      <label>Tortenform
        <select name="CAKE_STYLE" id="sel-style">{options(styles, cur_style)}</select>
      </label>
      <p class="muted small" id="style-desc"></p>
      <label>Farbpalette
        <select name="PALETTE" id="sel-palette">{options(palettes, cur_pal)}</select>
      </label>
      <fieldset class="scope"><legend>Farben gelten für</legend>{scope_html}</fieldset>
      <details class="opt-group"{' open' if hidden else ''}>
        <summary>Deko <span class="muted" id="decor-count">({len(decor) - len(hidden)} von {len(decor)} an)</span></summary>
        <div class="opt-body"><input type="hidden" name="decor_form" value="1">{decor_html}</div>
      </details>
      <details class="opt-group" id="own-colors"{' open' if own else ''}>
        <summary>Eigene Farben <span class="muted" id="own-count">({len(own)} angepasst)</span></summary>
        <div class="opt-body">
          <p class="muted small">Häkchen setzen und Farbe wählen. Ohne Häkchen gilt die Farbe der Palette.
          Seitenfarben (Hintergrund, Schrift …) gelten auch bei „Nur die Torte“.</p>
          <div class="color-grid">{colors_html}</div>
          <button type="button" class="link-btn" id="colors-reset" hidden>Alle eigenen Farben zurücksetzen</button>
        </div>
      </details>
      {note}
      <div class="row">
        <button class="primary">Speichern &amp; veröffentlichen</button>
        <button formaction="/admin/cake/preview" formtarget="_blank">Vorschau dieser Auswahl</button>
      </div>
    </form>
  </div>

  <div class="gallery" id="gallery" hidden>
    <p class="muted small">Galerie: antippen übernimmt die Auswahl oben (noch nicht gespeichert).</p>
    <details class="g-group" data-kind="styles">
      <summary>Alle Tortenformen <span class="muted">({len(styles)}, in der gewählten Palette)</span></summary>
      <div class="g-grid"></div>
    </details>
    <details class="g-group" data-kind="palettes">
      <summary>Alle Farbpaletten <span class="muted">({len(palettes)}, mit der gewählten Tortenform)</span></summary>
      <div class="g-grid"></div>
    </details>
    <details class="g-group" data-kind="all">
      <summary>Alle Kombinationen <span class="muted">({combos}, nach Tortenform)</span></summary>
      <div class="g-sub"></div>
    </details>
  </div>
  <noscript><p class="muted small">Die Galerie braucht JavaScript.</p></noscript>
  <script src="/admin/design-assets/options.js?v={css_version()}"></script>
  <script src="/admin/design-assets/cake.js?v={css_version()}"></script>
  <script src="/admin/static/gallery.js?v={css_version()}"></script>
</section>
"""


def custom_cakes_section(csrf, cfg):
    cakes = list_cakes()
    live = cfg.get("CAKE_CUSTOM") or ""
    design_default = (cfg.get("DESIGN") or "default") == "default"
    rows = []
    for c in cakes:
        is_live = c["id"] == live
        badge = '<span class="badge">live</span>' if is_live and design_default else (
            '<span class="badge off">live, aber anderes Design aktiv</span>' if is_live else "")
        when = datetime.fromtimestamp(c["mtime"]).strftime("%d.%m.%Y %H:%M")
        actions = [f'<a class="button" href="/admin/editor/?cake={e(c["id"])}">Bearbeiten</a>']
        if not (is_live and design_default):
            actions.append(f'<form method="post" action="/admin/cakes/live">{csrf}<input type="hidden" name="id" value="{e(c["id"])}">'
                           '<button class="primary">Live schalten</button></form>')
        if not is_live:
            actions.append(f'<form method="post" action="/admin/cakes/delete">{csrf}<input type="hidden" name="id" value="{e(c["id"])}">'
                           '<button class="danger">Löschen</button></form>')
        data = json.dumps(c["data"], ensure_ascii=True, separators=(",", ":"))
        rows.append(f"""
      <li class="ct">
        <div class="ct-thumb" data-cake="{e(data)}" aria-hidden="true"></div>
        <div class="ct-info"><h3>{e(c['name'])} {badge}</h3><p class="muted small">gespeichert {when}</p></div>
        <div class="actions">{''.join(actions)}</div>
      </li>""")
    listing = f'<ul class="cts">{"".join(rows)}</ul>' if rows else \
        '<p class="muted">Noch keine gemalte Torte. Im Editor malst du eine Torte mit Farbeimer, Pinsel, Stickern und Text.</p>'
    return f"""
<section class="card" id="eigene-torten">
  <div class="card-head">
    <h2>Eigene Torten</h2>
    <a class="button primary" href="/admin/editor/">Neue Torte malen</a>
  </div>
  {listing}
</section>
"""


def editor_page(sess, query):
    cfg = parse_env(read_text(SITE_ENV))
    style_id, pal_id, scope = cake_choice(cfg)
    cid = (query.get("cake") or [""])[0]
    if cid and load_cake(cid) is None:
        cid = ""
    o = cake_options()
    opts = lambda items, cur: "".join(
        f'<option value="{e(i["id"])}"{" selected" if i["id"] == cur else ""}>{e(i["name"])}</option>' for i in items)
    saved = "".join(f'<li><a href="/admin/editor/?cake={e(c["id"])}">{e(c["name"])}</a></li>' for c in list_cakes())
    candles = cfg.get("CANDLES", "5")
    body = f"""
<header class="top">
  <div>
    <p class="kicker">Geburtstagsseite</p>
    <h1>Torten-Editor</h1>
  </div>
  <a class="button" href="/admin/?tab=torte#eigene-torten">Zurück</a>
</header>
<div class="flash" id="ed-msg" role="status" hidden><p></p></div>
<noscript><div class="flash error"><p>Der Editor braucht JavaScript.</p></div></noscript>

<div class="ed" id="editor" data-csrf="{e(sess['csrf'])}" data-cake="{e(cid)}" data-live="{e(cfg.get('CAKE_CUSTOM', ''))}"
     data-candles="{e(candles)}" data-style="{e(style_id)}" data-palette="{e(pal_id)}" data-scope="{e(scope)}" hidden>

  <div class="ed-bar" role="toolbar" aria-label="Werkzeuge">
    <div class="ed-group">
      <button type="button" class="tool" data-tool="bucket" title="Farbeimer (B)">🪣<span>Eimer</span></button>
      <button type="button" class="tool" data-tool="picker" title="Pipette (I)">💧<span>Pipette</span></button>
      <button type="button" class="tool" data-tool="move" title="Auswählen & verschieben (V)">✋<span>Verschieben</span></button>
      <button type="button" class="tool" data-tool="brush" title="Pinsel (P)">🖌️<span>Pinsel</span></button>
      <button type="button" class="tool" data-tool="sticker" title="Sticker (S)">⭐<span>Sticker</span></button>
      <button type="button" class="tool" data-tool="text" title="Text (T)">🔤<span>Text</span></button>
    </div>
    <div class="ed-group seg" role="group" aria-label="Eimer füllt">
      <button type="button" class="mode" data-mode="parts" title="Ein Klick färbt einen ganzen Teil">Ganze Teile</button>
      <button type="button" class="mode" data-mode="single" title="Ein Klick färbt eine einzelne Form: ein Blütenblatt, eine Kerze, ein Streusel">Einzeln</button>
    </div>
    <div class="ed-group">
      <input type="color" id="ed-color-bar" value="#e05a7a" aria-label="Aktuelle Farbe" title="Aktuelle Farbe">
      <button type="button" id="ed-undo" title="Rückgängig (Strg+Z)">↶<span>Zurück</span></button>
      <button type="button" id="ed-redo" title="Wiederholen (Strg+Y)">↷<span>Vor</span></button>
    </div>
  </div>

  <div class="ed-main">
    <div class="ed-stage">
      <div class="pm" id="pm" data-page="bg">
        <div class="pm-head"><span class="pm-kicker" data-page="ink">Für dich</span><span class="pm-title" data-page="ink">Wünsch dir etwas.</span></div>
        <div class="pm-cake" id="ed-cake"></div>
        <div class="pm-row">
          <div class="pm-env" data-page="envelope"><span class="pm-flap" data-page="envelope"></span><span class="pm-seal" data-page="accent"></span></div>
          <div class="pm-letter" data-page="paper"><span class="pm-rule" data-page="accent"></span><span class="pm-text" data-page="ink">Alles Gute!</span><span class="pm-lines" data-page="ink"></span></div>
        </div>
      </div>
      <p class="ed-hint muted small" id="ed-hint"></p>
    </div>

    <aside class="ed-side">
      <div class="ed-panel">
        <h2>Farbe</h2>
        <div class="ed-color">
          <input type="color" id="ed-color" value="#e05a7a" aria-label="Aktuelle Farbe">
          <div class="ed-swatches" id="ed-swatches" aria-label="Farben der Palette"></div>
        </div>
        <p class="muted small">Zuletzt benutzt</p>
        <div class="ed-swatches" id="ed-recent"></div>
      </div>

      <div class="ed-panel" data-panel="brush">
        <h2>Pinsel</h2>
        <label>Breite <input type="range" id="ed-brush" min="1" max="16" step="0.5" value="3"></label>
        <p class="muted small">Mit gedrückter Maus oder dem Finger auf die Torte malen.</p>
      </div>

      <div class="ed-panel" data-panel="sticker">
        <h2>Sticker</h2>
        <div class="ed-stickers" id="ed-stickers"></div>
        <p class="muted small">Antippen setzt den Sticker auf die Torte, dann mit „Verschieben“ platzieren.</p>
      </div>

      <div class="ed-panel" data-panel="text">
        <h2>Text</h2>
        <label>Text <input id="ed-text" maxlength="40" value="Alles Gute!" autocomplete="off"></label>
        <label>Schrift <select id="ed-font">{opts(o.get("fonts", []), "script")}</select></label>
        <label class="check"><input type="checkbox" id="ed-outline" checked> Zuckerguss-Rand</label>
        <button type="button" class="primary" id="ed-text-add">Text auf die Torte</button>
      </div>

      <div class="ed-panel" id="ed-sel" hidden>
        <h2>Ausgewählt: <span id="ed-sel-name"></span></h2>
        <label id="ed-sel-text-l">Text <input id="ed-sel-text" maxlength="40" autocomplete="off"></label>
        <label id="ed-sel-font-l">Schrift <select id="ed-sel-font">{opts(o.get("fonts", []), "")}</select></label>
        <label>Grösse <input type="range" id="ed-sel-size" min="0.3" max="5" step="0.05"></label>
        <label id="ed-sel-rot-l">Drehung <input type="range" id="ed-sel-rot" min="-180" max="180" step="1"></label>
        <div class="row">
          <button type="button" id="ed-sel-color">Aktuelle Farbe</button>
          <button type="button" id="ed-sel-up" title="Nach vorne">Nach vorne</button>
          <button type="button" id="ed-sel-down" title="Nach hinten">Nach hinten</button>
          <button type="button" class="danger" id="ed-sel-del">Löschen</button>
        </div>
      </div>

      <details class="ed-panel" id="ed-base">
        <summary>Grundlage &amp; Deko</summary>
        <label>Tortenform <select id="ed-style">{opts(o.get("styles", []), style_id)}</select></label>
        <label>Farbpalette <select id="ed-palette">{opts(o.get("palettes", []), pal_id)}</select></label>
        <fieldset class="scope"><legend>Palette gilt für</legend>
          <label class="check"><input type="radio" name="ed-scope" value="page"> Ganze Seite</label>
          <label class="check"><input type="radio" name="ed-scope" value="cake"> Nur die Torte</label>
        </fieldset>
        <fieldset class="scope"><legend>Deko</legend><div id="ed-decor"></div></fieldset>
        <button type="button" class="danger" id="ed-reset">Alle Farben &amp; Elemente entfernen</button>
      </details>

      <div class="ed-panel">
        <h2>Speichern</h2>
        <label>Name <input id="ed-name" maxlength="60" placeholder="z. B. Mias Torte" autocomplete="off"></label>
        <div class="row">
          <button type="button" class="primary" id="ed-save">Speichern</button>
          <button type="button" id="ed-copy">Als Kopie</button>
          <button type="button" id="ed-preview">Vorschau</button>
          <button type="button" id="ed-live">Live schalten</button>
        </div>
        <p class="muted small" id="ed-state"></p>
        {f'<p class="muted small">Gespeicherte Torten:</p><ul class="ed-saved">{saved}</ul>' if saved else ''}
      </div>
    </aside>
  </div>
</div>

<form method="post" action="/admin/cakes/preview" target="_blank" id="ed-preview-form" hidden>
  <input type="hidden" name="csrf" value="{e(sess['csrf'])}">
  <input type="hidden" name="cake" id="ed-preview-cake">
</form>
<script src="/admin/design-assets/options.js?v={css_version()}"></script>
<script src="/admin/design-assets/cake.js?v={css_version()}"></script>
<script src="/admin/static/editor.js?v={css_version()}"></script>
"""
    return page("Torten-Editor", body, wide=True)


TABS = [("start", "Übersicht"), ("texte", "Texte"), ("medien", "Fotos & Musik"), ("torte", "Torte"),
        ("design", "Design"), ("extras", "Extras"), ("system", "System")]
TAB_IDS = {t for t, _ in TABS}

# POST route -> tab to return to (and to log in again to after an expired session).
ROUTE_TABS = {
    "/admin/settings": "texte", "/admin/texts": "texte",
    "/admin/photos": "medien", "/admin/photos/add": "medien", "/admin/signature": "medien",
    "/admin/signature/delete": "medien", "/admin/music": "medien", "/admin/music/delete": "medien",
    "/admin/cake": "torte", "/admin/cake/preview": "torte", "/admin/cakes/live": "torte",
    "/admin/cakes/delete": "torte", "/admin/cakes/preview": "torte",
    "/admin/design/upload": "design", "/admin/design/activate": "design", "/admin/design/delete": "design",
    "/admin/design/preview": "design",
    "/admin/reveal": "extras", "/admin/notify": "extras", "/admin/notify/test": "extras", "/admin/visits/clear": "extras",
    "/admin/history/restore": "system", "/admin/backup/restore": "system", "/admin/link": "system",
    "/admin/server": "system", "/admin/password": "system",
}


def tab_url(tab):
    return f"/admin/?tab={tab}" if tab in TAB_IDS and tab != "start" else "/admin/"


def safe_next(tab):
    return tab if tab in TAB_IDS else ""


def error_page(title, msg, detail=""):
    d = f'<details><summary>Details</summary><pre>{e(detail[-4000:])}</pre></details>' if detail else ""
    return page(title, f"""
<section class="card">
  <p class="kicker">Geburtstagsseite</p>
  <h1>{e(title)}</h1>
  <p>{e(msg)}</p>
  {d}
  <p><a class="button" href="/admin/">Zur Admin-Konsole</a></p>
</section>""")


def sel(cur, val):
    return " selected" if cur == val else ""


def chk(on):
    return " checked" if on else ""


def status_rows(c):
    cfg = c["cfg"]
    o = cake_options()
    names = {x.get("id"): x.get("name", x.get("id")) for x in o.get("styles", []) + o.get("palettes", [])}
    if cfg.get("CAKE_CUSTOM"):
        cake = load_cake(cfg["CAKE_CUSTOM"]) or {}
        cake_txt = f"Eigene Torte „{cake.get('name') or cfg['CAKE_CUSTOM']}“"
    else:
        cake_txt = f"{names.get(cfg.get('CAKE_STYLE') or 'klassisch', cfg.get('CAKE_STYLE') or 'klassisch')} · " \
                   f"{names.get(cfg.get('PALETTE') or 'salbei', cfg.get('PALETTE') or 'salbei')}"
    design = next((d for d in list_designs() if d["id"] == c["active"]), None)
    letter = read_text(LETTER_FILE)
    words = len(letter.split())
    brief = f"{words} Wörter" if words else ("nur kurze Nachricht" if cfg.get("MESSAGE") else "leer")
    photos = load_photos()
    n = len(photos) or (1 if find_image("photo")[0] else 0)
    foto = "keins" if not n else ("1 Foto" if n == 1 else f"{n} Fotos als Diashow")
    music, _ = find_music()
    musik = "keine" if not music else ("an" if (cfg.get("MUSIC") or "on") == "on" else "hochgeladen, aber aus")
    reveal = reveal_time(cfg)
    if not reveal:
        count = "aus"
    elif reveal > time.time():
        count = f"bis {fmt_time(reveal, cfg)}"
    else:
        count = "abgelaufen, Seite ist offen"
    visits = load_visits()
    besuch = "aus"
    if cfg.get("NOTIFY") == "on":
        besuch = f"an · zuletzt {fmt_time(visits[-1]['t'], cfg)}" if visits else "an · noch keine"
    lang = LANG_NAMES.get(cfg.get("PAGE_LANG") or "de", cfg.get("PAGE_LANG") or "de")
    return [
        ("Design", design["name"] if design else c["active"], "design"),
        ("Torte", cake_txt, "torte"),
        ("Brief", brief, "texte"),
        ("Sprache", lang, "texte"),
        ("Fotos", foto, "medien"),
        ("Musik", musik, "medien"),
        ("Countdown", count, "extras"),
        ("Besuche", besuch, "extras"),
    ]


def reveal_time(cfg):
    v = cfg.get("REVEAL_AT") or ""
    try:
        return datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp() if v else None
    except ValueError:
        return None


def visits_list(visits, cfg, limit):
    if not visits:
        return '<p class="muted">Noch keine Besuche.</p>'
    rows = "".join(f'<li><span class="v-e">{e(VISIT_EVENTS[v["e"]])}</span>'
                   f'<span class="v-t">{e(fmt_time(v["t"], cfg))} · {e(v.get("d", ""))}</span></li>'
                   for v in reversed(visits[-limit:]))
    return f'<ul class="visits">{rows}</ul>'


def tab_start(c):
    cfg = c["cfg"]
    rows = "".join(f'<li><a href="{tab_url(tab)}"><span class="st-k">{e(k)}</span>'
                   f'<span class="st-v">{e(v)}</span></a></li>' for k, v, tab in status_rows(c))
    versions = list_versions()[:4]
    hist = "".join(f'<li><span class="v-e">{e(v["note"] or "Änderung")}</span>'
                   f'<span class="v-t">{e(fmt_time(v["time"], cfg))}</span></li>' for v in versions)
    visits = ""
    if cfg.get("NOTIFY") == "on" or load_visits():
        visits = f"""
<section class="card">
  <div class="card-head"><h2>Letzte Besuche</h2><a href="{tab_url('extras')}">Alle</a></div>
  {visits_list(load_visits(), cfg, 5)}
</section>"""
    return f"""
<section class="card">
  <h2>Auf einen Blick</h2>
  <ul class="status">{rows}</ul>
</section>
{visits}
<section class="card two">
  <div>
    <h2>Teilen</h2>
    <p>Schick den Link oben dem Geburtstagskind, zum Beispiel per Nachricht, oder zeig den <strong>QR-Code</strong>
    (lässt sich auch als Bild speichern und auf eine Karte drucken).</p>
    <p class="muted small">Tipp: Mit einem Countdown unter <a href="{tab_url('extras')}">Extras</a> bleibt die Seite
    bis zum Geburtstag verdeckt, auch wenn der Link schon verschickt ist.</p>
  </div>
  <div>
    <div class="card-head"><h2>Zuletzt geändert</h2><a href="{tab_url('system')}">Verlauf</a></div>
    {f'<ul class="visits">{hist}</ul>' if hist else '<p class="muted">Noch keine Änderungen.</p>'}
  </div>
</section>"""


def tab_texte(c):
    cfg, csrf = c["cfg"], c["csrf"]
    letter = read_text(LETTER_FILE)
    did = (c["query"].get("design") or [c["active"]])[0]
    if not texts_spec(did):
        did = c["active"]
    return f"""
<section class="card">
  <h2>Brief &amp; Namen</h2>
  <form method="post" action="/admin/settings" class="grid" data-draft="brief">
    {csrf}
    <label>Name des Geburtstagskinds <span class="muted">(„Alles Gute, …!“)</span>
      <input name="HER_NAME" value="{e(cfg.get('HER_NAME', ''))}" required maxlength="60">
    </label>
    <label>Dein Name <span class="muted">(Unterschrift)</span>
      <input name="YOUR_NAME" value="{e(cfg.get('YOUR_NAME', ''))}" required maxlength="60">
    </label>
    <label>Kerzen <span class="muted">(1–15)</span>
      <input type="number" name="CANDLES" value="{e(cfg.get('CANDLES', ''))}" min="1" max="15" required>
    </label>
    <label class="full">Kurze Nachricht <span class="muted">(oben im Brief, optional)</span>
      <textarea name="MESSAGE" rows="3" maxlength="1000">{e(env_to_textarea(cfg.get('MESSAGE', '')))}</textarea>
    </label>
    <label class="full">Langer Brief <span class="muted">(optional; Leerzeile = neuer Absatz)</span>
      <textarea name="LETTER" rows="14" maxlength="20000" class="letter-input">{e(letter)}</textarea>
      <span class="counter muted small" data-count-for="LETTER"></span>
    </label>
    <label class="full">P.S. <span class="muted">(optional, klappt beim Antippen auf)</span>
      <textarea name="PS" rows="2" maxlength="500">{e(env_to_textarea(cfg.get('PS', '')))}</textarea>
    </label>
    <div class="full actions-row"><button class="primary">Speichern &amp; veröffentlichen</button>
      <span class="muted small draft-note" hidden>Entwurf im Browser gesichert</span></div>
  </form>
</section>
{texts_card(c, did)}"""


def texts_card(c, did):
    csrf, cfg = c["csrf"], c["cfg"]
    spec = texts_spec(did)
    others = [d for d in list_designs() if d["id"] != did and texts_spec(d["id"])]
    switch = ""
    if others:
        opts = "".join(f'<option value="{e(d["id"])}">{e(d["name"])}</option>' for d in others)
        switch = f"""
  <form method="get" action="/admin/" class="inline small-form">
    <input type="hidden" name="tab" value="texte">
    <label class="inline-label">Texte eines anderen Designs bearbeiten
      <select name="design">{opts}</select></label>
    <button>Öffnen</button>
  </form>"""
    if not spec:
        return f"""
<section class="card">
  <h2>Seitentexte</h2>
  <p class="muted">Das aktive Design hat keine bearbeitbaren Seitentexte (keine <code>texts.json</code>).
  Wie man sie hinzufügt, steht in der <a href="/admin/help/designs" target="_blank" rel="noopener">Design-Anleitung</a>.</p>
  {switch}
</section>"""
    lang = cfg.get("PAGE_LANG") or "de"
    if lang not in spec["languages"]:
        lang = spec["languages"][0]
    over = load_text_overrides(did)
    groups = {}
    for t in spec["texts"]:
        groups.setdefault(text_field(t, "group") or "Allgemein", []).append(t)
    fieldsets = []
    for gi, (group, items) in enumerate(groups.items()):
        fields = []
        for t in items:
            tid, default = t["id"], text_default(t, lang, spec["languages"])
            val = over.get(tid, "")
            hint = text_field(t, "hint")
            label = f'{e(text_field(t, "label") or tid)}{f" <span class=muted>({e(hint)})</span>" if hint else ""}'
            if text_multiline(t, spec["languages"]):
                rows = min(6, max(2, default.count("\n") + 2))
                ctl = (f'<textarea name="t_{e(tid)}" rows="{rows}" maxlength="{MAX_TEXT}" '
                       f'placeholder="{e(default)}">{e(val)}</textarea>')
            else:
                ctl = f'<input name="t_{e(tid)}" value="{e(val)}" maxlength="{MAX_TEXT}" placeholder="{e(default)}">'
            fields.append(f'<label class="full{" changed" if val else ""}">{label}{ctl}</label>')
        fieldsets.append(f"""
    <details class="opt-group full"{' open' if gi == 0 else ''}>
      <summary>{e(group)} <span class="muted small">{sum(1 for t in items if over.get(t["id"]))}/{len(items)} geändert</span></summary>
      <div class="grid">{''.join(fields)}</div>
    </details>""")
    langs = "".join(f'<option value="{e(x)}"{sel(lang, x)}>{e(LANG_NAMES.get(x, x))}</option>' for x in spec["languages"])
    design_name = next((d["name"] for d in list_designs() if d["id"] == did), did)
    note = "" if did == c["active"] else f'<p class="flash warn small">Du bearbeitest die Texte von „{e(design_name)}“, das gerade nicht aktiv ist.</p>'
    return f"""
<section class="card">
  <div class="card-head"><h2>Seitentexte</h2><span class="muted small">Design: {e(design_name)}</span></div>
  <p class="muted small">Jeder Text auf der Seite lässt sich ändern. Leeres Feld = Standardtext (grau).
  <code>{{name}}</code> wird zum Namen des Geburtstagskinds, <code>{{from}}</code> zu deinem.</p>
  {note}
  <form method="post" action="/admin/texts" class="grid" data-draft="texts-{e(did)}">
    {csrf}
    <input type="hidden" name="design" value="{e(did)}">
    <label>Sprache der Seite
      <select name="PAGE_LANG">{langs}</select>
    </label>
    <label class="check full"><input type="checkbox" name="KICKERS" value="on"{chk(cfg.get("KICKERS") == "on")}>
      Kleine Zeilen über den Überschriften anzeigen <span class="muted">(Begrüssung über der Torte, „Zum Geburtstag“, „Ein Wunsch“)</span></label>
    <label class="check full"><input type="checkbox" name="WISH" value="on"{chk(cfg.get("WISH") == "on")}>
      Wunsch-Kerze nach dem Brief anbieten <span class="muted">(Knopf „Wünsch dir etwas“ unter dem Brief)</span></label>
    {''.join(fieldsets)}
    <div class="full actions-row">
      <button class="primary" name="action" value="save">Speichern &amp; veröffentlichen</button>
      <button name="action" value="preview" formtarget="_blank">Vorschau</button>
      <button class="danger" name="action" value="reset" data-confirm="Alle Seitentexte dieses Designs auf Standard zurücksetzen?">Alle zurücksetzen</button>
    </div>
  </form>
  {switch}
</section>"""


def tab_medien(c):
    cfg, csrf = c["cfg"], c["csrf"]
    photos = load_photos()
    ts = str(int(time.time()))
    cards = []
    for i, p in enumerate(photos):
        cards.append(f"""
      <li class="ph">
        <img src="/admin/file/photos/{e(p['id'])}.jpg?t={ts}" alt="Foto {i + 1}" loading="lazy" width="{p['w'] or 160}" height="{p['h'] or 120}">
        <label>Bildunterschrift <input name="cap_{e(p['id'])}" value="{e(p['caption'])}" maxlength="100"></label>
        <div class="ph-actions">
          <button name="action" value="up:{e(p['id'])}" aria-label="Nach vorne"{' disabled' if i == 0 else ''}>←</button>
          <button name="action" value="down:{e(p['id'])}" aria-label="Nach hinten"{' disabled' if i == len(photos) - 1 else ''}>→</button>
          <button class="danger" name="action" value="delete:{e(p['id'])}" data-confirm="Dieses Foto entfernen?">Entfernen</button>
        </div>
      </li>""")
    photo_list = (f"""
  <form method="post" action="/admin/photos">
    {csrf}
    <ol class="photos">{''.join(cards)}</ol>
    <label class="check"><input type="checkbox" name="PHOTO_AUTOPLAY" value="on"{chk(cfg.get('PHOTO_AUTOPLAY') == 'on')}>
      Diashow blättert von selbst weiter <span class="muted">(alle 5 Sekunden, ab 2 Fotos)</span></label>
    <button class="primary" name="action" value="save">Bildunterschriften speichern</button>
  </form>""" if photos else '<p class="muted">Noch keine Fotos.</p>')
    sig, _ = find_image("signature")
    sig_prev = (f'<img class="preview sig" src="/admin/file/signature?t={ts}" alt="Aktuelle Unterschrift">' if sig
                else '<p class="muted">Keine Unterschrift: dein Name erscheint in Schreibschrift.</p>')
    sig_del = (f'<form method="post" action="/admin/signature/delete">{csrf}<button class="danger">Unterschrift entfernen</button></form>'
               if sig else "")
    music, mext = find_music()
    music_on = (cfg.get("MUSIC") or "on") == "on"
    music_box = (f"""
    <audio controls preload="none" src="/admin/file/music?t={ts}"></audio>
    <form method="post" action="/admin/music" class="inline">
      {csrf}
      <label class="check"><input type="checkbox" name="MUSIC" value="on"{chk(music_on)}> Musik auf der Seite</label>
      <button class="primary">Speichern</button>
    </form>
    <form method="post" action="/admin/music/delete">{csrf}<button class="danger" data-confirm="Musik löschen?">Musik löschen</button></form>"""
                 if music else '<p class="muted">Keine Musik.</p>')
    return f"""
<section class="card">
  <div class="card-head"><h2>Fotos</h2><span class="muted small">{len(photos)}/{MAX_PHOTOS}</span></div>
  <p class="muted small">Ein Foto erscheint als Polaroid im Brief, ab zwei Fotos als Diashow zum Wischen.
  Beim Hochladen werden sie verkleinert und alle Metadaten (GPS, Kamera) entfernt.</p>
  {photo_list}
  <form method="post" action="/admin/photos/add" enctype="multipart/form-data" class="upload">
    {csrf}
    <label>Fotos hinzufügen <span class="muted">(JPG, PNG oder WebP; mehrere auf einmal, zusammen max. {mb(MAX_BODY)})</span>
      <input type="file" name="file" accept="image/jpeg,image/png,image/webp" multiple required>
    </label>
    <button class="primary">Hochladen</button>
  </form>
</section>

<section class="card two">
  <div>
    <h2>Unterschrift</h2>
    {sig_prev}
    <form method="post" action="/admin/signature" enctype="multipart/form-data">
      {csrf}
      <label>Bild deiner Unterschrift <span class="muted">(auf weissem Papier, eng zugeschnitten, max. {mb(MAX_SIGNATURE)})</span>
        <input type="file" name="file" accept="image/jpeg,image/png,image/webp" required>
      </label>
      <button class="primary">Hochladen</button>
    </form>
    {sig_del}
  </div>
  <div>
    <h2>Musik</h2>
    <p class="muted small">Läuft leise im Hintergrund, sobald die Seite angetippt wird; unten rechts lässt sie sich
    ausschalten.{f' Aktuell: <code>music.{e(mext)}</code>.' if music else ''}</p>
    {music_box}
    <form method="post" action="/admin/music" enctype="multipart/form-data">
      {csrf}
      <input type="hidden" name="MUSIC" value="on">
      <label>{'Andere ' if music else ''}Musik hochladen <span class="muted">(MP3, M4A oder OGG, max. {mb(MAX_MUSIC)})</span>
        <input type="file" name="file" accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,.mp3,.m4a,.ogg" required>
      </label>
      <button class="primary">Hochladen</button>
    </form>
  </div>
</section>"""


def tab_torte(c):
    return cake_section(c["csrf"], c["cfg"], c["active"]) + custom_cakes_section(c["csrf"], c["cfg"])


def tab_design(c):
    csrf, active = c["csrf"], c["active"]
    cards = []
    for d in list_designs():
        is_active = d["id"] == active
        badge = '<span class="badge">aktiv</span>' if is_active else ""
        meta = []
        if d["builtin"]:
            meta.append("eingebaut")
        if d["author"]:
            meta.append(f"von {e(d['author'])}")
        if d["mtime"] and not d["builtin"]:
            meta.append(f"hochgeladen {d['mtime']:%d.%m.%Y %H:%M}")
        if texts_spec(d["id"]):
            meta.append("Texte bearbeitbar")
        actions = [f'<form method="post" action="/admin/design/preview" target="_blank">{csrf}'
                   f'<input type="hidden" name="id" value="{e(d["id"])}"><button>Vorschau</button></form>']
        if not is_active:
            actions.append(f'<form method="post" action="/admin/design/activate">{csrf}'
                           f'<input type="hidden" name="id" value="{e(d["id"])}"><button class="primary">Aktivieren</button></form>')
        actions.append(f'<a class="button" href="/admin/design/download/{e(d["id"])}.zip">Herunterladen</a>')
        if not d["builtin"] and not is_active:
            actions.append(f'<form method="post" action="/admin/design/delete">{csrf}'
                           f'<input type="hidden" name="id" value="{e(d["id"])}">'
                           f'<button class="danger" data-confirm="Design „{e(d["name"])}“ löschen?">Löschen</button></form>')
        cards.append(f"""
      <li class="design{' active' if is_active else ''}">
        <div>
          <h3>{e(d['name'])} {badge}</h3>
          <p class="muted small"><code>{e(d['id'])}</code>{' · ' + ' · '.join(meta) if meta else ''}</p>
          {f'<p class="small">{e(d["description"])}</p>' if d['description'] else ''}
        </div>
        <div class="actions">{''.join(actions)}</div>
      </li>""")
    return f"""
<section class="card">
  <h2>Design</h2>
  <ul class="designs">{''.join(cards)}</ul>
  <form method="post" action="/admin/design/upload" enctype="multipart/form-data" class="upload">
    {csrf}
    <label>Neues Design als Zip <span class="muted">(max. {mb(MAX_ZIP)}; gleiche Id ersetzt das bestehende)</span>
      <input type="file" name="file" accept=".zip,application/zip" required>
    </label>
    <label class="check"><input type="checkbox" name="activate" value="1"> Gleich aktivieren <span class="muted">(sonst erst ansehen mit „Vorschau“)</span></label>
    <button class="primary">Hochladen</button>
  </form>
  <p class="muted small">„Vorschau“ zeigt das Design mit deinen aktuellen Texten und Fotos in einem neuen Tab,
  nur für dich (angemeldet); der geheime Link bleibt unverändert.
  Wie ein Design-Zip aufgebaut sein muss: <a href="/admin/help/designs" target="_blank" rel="noopener">Anleitung (DESIGNS.md)</a>.
  Tipp: „Herunterladen“ beim Design „Klassisch“ liefert eine fertige Vorlage.</p>
</section>"""


def tab_extras(c):
    cfg, csrf = c["cfg"], c["csrf"]
    tzname = cfg.get("TIMEZONE") or "Europe/Zurich"
    zones = TIMEZONES if tzname in TIMEZONES else [tzname, *TIMEZONES]
    tz_opts = "".join(f'<option value="{e(z)}"{sel(tzname, z)}>{e(z.replace("_", " "))}</option>' for z in zones)
    reveal = reveal_time(cfg)
    local = ""
    if reveal:
        tz = local_zone(cfg)
        local = (datetime.fromtimestamp(reveal, tz) if tz else datetime.fromtimestamp(reveal)).strftime("%Y-%m-%dT%H:%M")
    state = ""
    if reveal and reveal > time.time():
        state = f'<p class="flash ok small">Die Seite ist verdeckt bis {e(fmt_time(reveal, cfg))}.</p>'
    elif reveal:
        state = '<p class="flash warn small">Der Zeitpunkt ist vorbei: Die Seite ist offen.</p>'
    notify_on = cfg.get("NOTIFY") == "on"
    visits = load_visits()
    return f"""
<section class="card">
  <h2>Countdown</h2>
  <p class="muted small">Bis zum gewählten Zeitpunkt zeigt die Seite nur einen Countdown, danach öffnet sie sich
  von selbst. So kannst du den Link schon vorher verschicken. (Wer den Quelltext liest, sieht den Inhalt trotzdem:
  eine Überraschung, kein Schloss.)</p>
  {state}
  <form method="post" action="/admin/reveal" class="grid">
    {csrf}
    <label class="check full"><input type="checkbox" name="enabled" value="1"{chk(bool(reveal))}> Countdown verwenden</label>
    <label>Öffnet am <input type="datetime-local" name="REVEAL_LOCAL" value="{e(local)}"></label>
    <label>Zeitzone <select name="TIMEZONE">{tz_opts}</select></label>
    <label class="full">Text über dem Countdown <span class="muted">(optional, Standard: „Gleich ist es so weit …“)</span>
      <input name="REVEAL_TEXT" value="{e(cfg.get('REVEAL_TEXT', ''))}" maxlength="120" placeholder="Gleich ist es so weit …">
    </label>
    <div class="full actions-row"><button class="primary">Speichern &amp; veröffentlichen</button></div>
  </form>
</section>

<section class="card">
  <h2>Besuche</h2>
  <p class="muted small">Zeigt hier an, wann die Seite geöffnet wurde, wann der Brief aufging und wann die Wunsch-Kerze
  angezündet wurde. Gespeichert werden nur Zeit, Ereignis und Gerätetyp (keine IP-Adressen); deine eigenen Besuche
  aus diesem Browser zählen nicht.</p>
  <form method="post" action="/admin/notify" class="grid">
    {csrf}
    <label class="check full"><input type="checkbox" name="NOTIFY" value="on"{chk(notify_on)}> Besuche erfassen</label>
    <label class="full">Push-Nachricht aufs Handy <span class="muted">(optional, z. B. mit der App ntfy:
      <code>https://ntfy.sh/ein-langes-geheimes-thema</code>)</span>
      <input name="NOTIFY_URL" value="{e(cfg.get('NOTIFY_URL', ''))}" maxlength="300" spellcheck="false" placeholder="https://ntfy.sh/…">
    </label>
    <div class="full actions-row">
      <button class="primary">Speichern &amp; veröffentlichen</button>
      <button formaction="/admin/notify/test"{'' if cfg.get('NOTIFY_URL') else ' disabled'}>Test-Nachricht senden</button>
    </div>
  </form>
  <h3>Verlauf</h3>
  {visits_list(visits, cfg, 30)}
  {f'<form method="post" action="/admin/visits/clear">{csrf}<button class="danger" data-confirm="Liste der Besuche leeren?">Liste leeren</button></form>' if visits else ''}
</section>"""


def tab_system(c):
    cfg, csrf = c["cfg"], c["csrf"]
    versions = list_versions()
    rows = []
    for i, v in enumerate(versions):
        btn = ('<span class="badge">aktuell</span>' if i == 0 else
               f'<form method="post" action="/admin/history/restore">{csrf}<input type="hidden" name="id" value="{e(v["id"])}">'
               f'<button data-confirm="Stand vom {e(fmt_time(v["time"], cfg))} wiederherstellen und veröffentlichen?">Wiederherstellen</button></form>')
        rows.append(f'<li><div><span class="v-e">{e(v["note"] or "Änderung")}</span>'
                    f'<span class="v-t">{e(fmt_time(v["time"], cfg))} · {len(v["files"])} Dateien</span></div>{btn}</li>')
    hist = f'<ul class="versions">{"".join(rows)}</ul>' if rows else '<p class="muted">Noch keine Versionen.</p>'
    return f"""
<section class="card">
  <h2>Verlauf</h2>
  <p class="muted small">Nach jeder Änderung wird der Stand gesichert (Texte, Brief, Fotos, Unterschrift, Musik, Seitentexte,
  aktive Torte; die letzten {HISTORY_KEEP}). Wiederherstellen veröffentlicht den alten Stand; der geheime Link und die
  Domain bleiben, wie sie jetzt sind. Hochgeladene Designs gehören nicht dazu.</p>
  {hist}
</section>

<section class="card two">
  <div>
    <h2>Backup herunterladen</h2>
    <p class="muted small">Alles, was die Seite ausmacht, als Zip: zum Aufbewahren oder für einen Umzug auf einen
    neuen Server. Ohne Admin-Passwort und ohne Besuche. Enthält den geheimen Link, also gut aufbewahren.</p>
    <form method="get" action="/admin/backup.zip">
      <label class="check"><input type="checkbox" name="designs" value="1" checked> Hochgeladene Designs mitsichern</label>
      <button class="primary">Backup herunterladen</button>
    </form>
  </div>
  <div>
    <h2>Backup einspielen</h2>
    <p class="muted small">Ersetzt Texte, Brief, Fotos, Musik und Einstellungen durch die aus dem Backup und
    veröffentlicht sie (vorher wird der jetzige Stand im Verlauf gesichert). Die NPM-IP dieses Servers bleibt.</p>
    <form method="post" action="/admin/backup/restore" enctype="multipart/form-data">
      {csrf}
      <label>Backup-Datei <span class="muted">(Zip, max. {mb(MAX_BODY)})</span>
        <input type="file" name="file" accept=".zip,application/zip" required>
      </label>
      <button class="danger" data-confirm="Den jetzigen Stand durch das Backup ersetzen?">Einspielen</button>
    </form>
  </div>
</section>

<section class="card two">
  <div>
    <h2>Geheimer Link</h2>
    <p class="muted small">Wer den Link hat, sieht die Seite. Ein neuer Link macht den alten sofort ungültig
    (auch gedruckte QR-Codes).</p>
    <form method="post" action="/admin/link" class="inline">
      {csrf}
      <label class="check"><input type="checkbox" name="confirm" value="1" required> Alter Link soll nicht mehr funktionieren</label>
      <button class="danger">Neuen Link erzeugen</button>
    </form>
  </div>
  <div>
    <h2>Server</h2>
    <form method="post" action="/admin/server">
      {csrf}
      <label>Domain <span class="muted">(ohne https://, für Link und Vorschaubild)</span>
        <input name="DOMAIN" value="{e(c['domain'])}" required maxlength="253" spellcheck="false">
      </label>
      <button class="primary">Speichern</button>
    </form>
    <p class="muted small">NPM-IP: <code>{e(cfg.get('NPM_IP', ''))}</code>. Sie steuert Firewall und nginx und lässt sich nur im
    Container ändern: <code>nano /var/lib/birthday/site.env</code>, dann <code>/opt/birthday/scripts/install.sh</code>.</p>
  </div>
</section>

<section class="card">
  <h2>Passwort ändern</h2>
  <form method="post" action="/admin/password" class="grid">
    {csrf}
    <label class="full">Aktuelles Passwort
      <input type="password" name="current" required autocomplete="current-password">
    </label>
    <label>Neues Passwort <span class="muted">(mind. {PASSWORD_MIN} Zeichen)</span>
      <input type="password" name="password" required minlength="{PASSWORD_MIN}" maxlength="200" autocomplete="new-password">
    </label>
    <label>Wiederholen
      <input type="password" name="password2" required minlength="{PASSWORD_MIN}" maxlength="200" autocomplete="new-password">
    </label>
    <div class="full"><button class="primary">Passwort ändern</button></div>
  </form>
  <p class="muted small">Passwort vergessen? Im Container <code>/opt/birthday/scripts/admin-reset.sh</code> ausführen.</p>
</section>"""


TAB_RENDER = {"start": tab_start, "texte": tab_texte, "medien": tab_medien, "torte": tab_torte,
              "design": tab_design, "extras": tab_extras, "system": tab_system}


def notices_html(csrf):
    out = []
    for i, text in enumerate(notices()):
        out.append(f'<div class="flash warn" role="status"><p>{e(text)}</p>'
                   f'<form method="post" action="/admin/notice/dismiss">{csrf}<input type="hidden" name="i" value="{i}">'
                   f'<button class="link-btn">Ausblenden</button></form></div>')
    bad = [p for p in (SITE_ENV, LETTER_FILE) if p in NOT_UTF8]
    if bad:
        out.append('<div class="flash warn" role="status"><p>'
                   + e(", ".join(os.path.basename(p) for p in bad))
                   + " war nicht als UTF-8 gespeichert und wurde als Windows-1252 gelesen. Einmal speichern, "
                     "dann ist es repariert (Umlaute prüfen).</p></div>")
    return "\n".join(out)


def dashboard(sess, query=None):
    query = query or {}
    tab = (query.get("tab") or ["start"])[0]
    if tab not in TAB_IDS:
        tab = "start"
    clean_previews_now_and_then()
    cfg = parse_env(read_text(SITE_ENV))
    read_text(LETTER_FILE)   # notices the encoding of the letter
    csrf = f'<input type="hidden" name="csrf" value="{e(sess["csrf"])}">'
    domain, secret = cfg.get("DOMAIN", ""), cfg.get("SECRET", "")
    link = f"https://{domain}/{secret}/" if domain and secret else ""
    c = {"sess": sess, "csrf": csrf, "cfg": cfg, "domain": domain, "link": link, "query": query,
         "active": cfg.get("DESIGN") or "default"}
    flashes = flash_html(sess["flash"])
    sess["flash"] = []
    current = ' aria-current="page"'
    nav = "".join(f'<a href="{tab_url(t)}"{current if t == tab else ""}>{e(label)}</a>' for t, label in TABS)
    if link:
        bar = f"""
<section class="statusbar" aria-label="Live-Link">
  <div class="sb-link"><span class="sb-label"><span class="dot" aria-hidden="true"></span>Live</span>
    <a class="sb-url" href="{e(link)}" target="_blank" rel="noopener noreferrer">{e(link)}</a></div>
  <div class="sb-actions">
    <button type="button" class="js-copy" data-copy="{e(link)}">Kopieren</button>
    <button type="button" class="js-qr" data-qr="{e(link)}">QR-Code</button>
    <a class="button" href="{e(link)}" target="_blank" rel="noopener noreferrer">Öffnen</a>
  </div>
</section>"""
    else:
        bar = '<section class="statusbar"><p class="muted">Noch kein Link: Domain unter System eintragen.</p></section>'
    label = dict(TABS)[tab]
    body = f"""
<header class="top">
  <div>
    <p class="kicker">Geburtstagsseite</p>
    <h1>Admin</h1>
  </div>
  <form method="post" action="/admin/logout">{csrf}<button>Abmelden</button></form>
</header>
{bar}
<nav class="tabs" aria-label="Bereiche">{nav}</nav>
<div class="session-note flash warn" role="alert" hidden><p>Deine Sitzung ist abgelaufen. Ungespeicherte Texte sind im Browser
gesichert. <a href="/admin/?tab={tab}" target="_blank" rel="noopener">In neuem Tab anmelden</a>, dann hier nochmal speichern.</p></div>
{flashes}
{notices_html(csrf)}
{TAB_RENDER[tab](c)}
<dialog class="qr-dialog" id="qr-dialog" aria-labelledby="qr-title">
  <h2 id="qr-title">QR-Code zur Seite</h2>
  <div class="qr-box" id="qr-box"></div>
  <p class="muted small qr-link">{e(link)}</p>
  <div class="actions-row">
    <a class="button primary" id="qr-png" download="geburtstag-qr.png" href="#">Als Bild speichern</a>
    <button type="button" class="js-close">Schliessen</button>
  </div>
</dialog>"""
    return page(f"{label} · Admin", body, wide=True, scripts=("qr.js", "admin.js"))


# ---------------------------------------------------------------------------
# HTTP handler
# ---------------------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    server_version = "birthday-admin"
    sys_version = ""
    timeout = 180

    # -- plumbing -----------------------------------------------------------

    def log_message(self, fmt, *args):
        try:
            msg = fmt % args
        except (TypeError, ValueError):
            msg = str(fmt)
        log(f"{self.client_ip()} {msg}")

    def client_ip(self):
        # headers is not set yet when a malformed request line is logged.
        headers = getattr(self, "headers", None)
        ip = headers.get("X-Real-IP") if headers is not None else None
        return ip or (self.client_address[0] if self.client_address else "-")

    def send(self, status, body=b"", ctype="text/html; charset=utf-8", headers=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (headers.items() if isinstance(headers, dict) else headers or ()):
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def redirect(self, location=None, cookie=None):
        if location is None:   # back to the tab the form was on
            location = tab_url(ROUTE_TABS.get(urllib.parse.urlsplit(self.path).path, ""))
        headers = [("Location", location)]
        for c in ([cookie] if isinstance(cookie, str) else cookie or ()):
            headers.append(("Set-Cookie", c))
        self.send(HTTPStatus.SEE_OTHER, b"", "text/plain", headers)

    def cookie_header(self, token, clear=False, name=COOKIE_NAME, max_age=None, path="/admin/"):
        parts = [f"{name}={'' if clear else token}", f"Path={path}", "HttpOnly", "SameSite=Strict"]
        if COOKIE_SECURE:
            parts.append("Secure")
        if clear:
            parts.append("Max-Age=0")
        elif max_age:
            parts.append(f"Max-Age={max_age}")
        return "; ".join(parts)

    def login_cookies(self, token):
        """The session cookie plus a long-lived "known device" cookie: a browser
        that logged in before is not affected by the global failure limit."""
        return [self.cookie_header(token),
                self.cookie_header(device_token(), name=DEVICE_COOKIE, max_age=DEVICE_MAX_AGE, path="/")]

    def cookie(self, name):
        raw = self.headers.get("Cookie", "")
        for item in raw.split(";"):
            k, _, v = item.strip().partition("=")
            if k == name:
                return v
        return ""

    def token(self):
        return self.cookie(COOKIE_NAME)

    def known_device(self):
        return device_ok(self.cookie(DEVICE_COOKIE))

    def session(self):
        return SESSIONS.get(self.token())

    def not_found(self):
        self.send(HTTPStatus.NOT_FOUND, "Nicht gefunden", "text/plain; charset=utf-8")

    def same_origin(self):
        """Reject requests a browser marks as coming from another site.
        (With Referrer-Policy no-referrer, browsers send "Origin: null" for
        our own forms, so null/missing is accepted; the CSRF token and the
        SameSite=Strict cookie protect everything behind the login.)"""
        if self.headers.get("Sec-Fetch-Site", "same-origin") not in ("same-origin", "none"):
            return False
        origin = self.headers.get("Origin")
        if not origin or origin == "null":
            return True
        return urllib.parse.urlsplit(origin).netloc == self.headers.get("Host", "")

    # -- GET ----------------------------------------------------------------

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        try:
            self.route_get()
        except Exception as exc:  # a crash would close the connection: 502 at nginx
            log(f"error in GET {self.path[:200]!r}: {exc!r}")
            try:
                self.send(HTTPStatus.INTERNAL_SERVER_ERROR, error_page(
                    "Unerwarteter Fehler", "Die Seite konnte nicht angezeigt werden.", repr(exc)))
            except Exception:
                pass

    def route_get(self):
        url = urllib.parse.urlsplit(self.path)
        path, query = url.path, urllib.parse.parse_qs(url.query)
        if path == "/admin/static/admin.css":
            return self.serve_file(os.path.join(STATIC_DIR, "admin.css"), "text/css; charset=utf-8", cache=True)
        if path == "/admin/":
            if not is_configured():
                ensure_setup_code()
                return self.send(HTTPStatus.OK, setup_page())
            sess = self.session()
            if not sess:
                info = ("Deine Sitzung war abgelaufen, bitte neu anmelden. Ungespeicherte Texte "
                        "sind im Browser gesichert und werden nach der Anmeldung angeboten."
                        if query.get("expired") else "")
                return self.send(HTTPStatus.OK, login_page(info=info, next_url=safe_next(query.get("tab", [""])[0])))
            return self.send(HTTPStatus.OK, dashboard(sess, query))

        if path == "/admin/_auth":  # nginx auth_request for /admin/preview/
            ok = is_configured() and self.session() is not None
            return self.send(HTTPStatus.NO_CONTENT if ok else HTTPStatus.UNAUTHORIZED, b"", "text/plain")
        if path == "/admin/_ping":  # keep-alive while someone is typing in the console
            ok = is_configured() and self.session() is not None
            return self.send(HTTPStatus.NO_CONTENT if ok else HTTPStatus.UNAUTHORIZED, b"", "text/plain")
        if path == "/admin/_seen":  # visit beacon of the live page (nginx: /<secret>/__seen.gif)
            record_visit(query.get("s", [""])[0], query.get("e", [""])[0], self.headers.get("User-Agent", ""),
                         own_device=self.known_device())
            return self.send(HTTPStatus.NO_CONTENT, b"", "text/plain")

        sess = self.session() if is_configured() else None
        if not sess:
            return self.redirect("/admin/")
        m = re.fullmatch(r"/admin/file/photos/([a-z0-9]{8,32})\.jpg", path)
        if m:
            return self.serve_file(photo_file(m.group(1)), "image/jpeg")
        if path == "/admin/file/music":
            p, ext = find_music()
            return self.serve_file(p, MUSIC_TYPES[ext]) if p else self.not_found()
        if path == "/admin/backup.zip":
            return self.get_backup(query)
        if path in ("/admin/file/photo", "/admin/file/signature"):
            p, ext = find_image(path.rsplit("/", 1)[-1])
            if not p:
                return self.not_found()
            return self.serve_file(p, IMAGE_TYPES[ext])
        if path == "/admin/design-assets/options.js":
            js = "window.BDAY_OPTIONS = " + json.dumps(cake_options(), ensure_ascii=False) + ";\n"
            return self.send(HTTPStatus.OK, js, "text/javascript; charset=utf-8")
        if path == "/admin/design-assets/cake.js":
            return self.serve_file(os.path.join(DEFAULT_DESIGN_DIR, "cake.js"), "text/javascript; charset=utf-8")
        m = re.fullmatch(r"/admin/design-assets/fonts/([a-z0-9-]+\.woff2)", path)
        if m:
            return self.serve_file(os.path.join(DEFAULT_DESIGN_DIR, "fonts", m.group(1)), "font/woff2", cache=True)
        if path in ("/admin/static/gallery.js", "/admin/static/editor.js", "/admin/static/admin.js", "/admin/static/qr.js"):
            return self.serve_file(os.path.join(STATIC_DIR, path.rsplit("/", 1)[-1]), "text/javascript; charset=utf-8")
        if path == "/admin/editor/":
            return self.send(HTTPStatus.OK, editor_page(sess, query))
        if path == "/admin/editor":
            return self.redirect("/admin/editor/")
        m = re.fullmatch(r"/admin/api/cakes/([a-z0-9-]+)", path)
        if m:
            data = load_cake(m.group(1))
            if data is None:
                return self.send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Torte nicht gefunden."})
            return self.send_json(HTTPStatus.OK, {"ok": True, "id": m.group(1), "cake": data})
        if path == "/admin/help/designs":
            return self.serve_file(DESIGNS_GUIDE, "text/plain; charset=utf-8")
        m = re.fullmatch(r"/admin/design/download/([a-z0-9-]+)\.zip", path)
        if m:
            did = m.group(1)
            folder = design_dir(did)
            if not folder or not os.path.isfile(os.path.join(folder, "index.html")):
                return self.not_found()
            data = zip_design(did)
            return self.send(HTTPStatus.OK, data, "application/zip",
                             {"Content-Disposition": f'attachment; filename="design-{did}.zip"'})
        return self.not_found()

    def serve_file(self, path, ctype, cache=False):
        try:
            with open(path, "rb") as f:
                data = f.read()
        except OSError:
            return self.not_found()
        headers = {"Cache-Control": "max-age=86400"} if cache else None
        self.send(HTTPStatus.OK, data, ctype, headers)

    # -- POST ---------------------------------------------------------------

    def send_json(self, status, obj):
        self.send(status, json.dumps(obj, ensure_ascii=True), "application/json; charset=utf-8")

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            return self.send(HTTPStatus.LENGTH_REQUIRED, "Content-Length fehlt", "text/plain; charset=utf-8")
        public = path in ("/admin/setup", "/admin/login")
        api = path.startswith("/admin/api/")
        # Nothing is read or parsed for anonymous clients except the tiny
        # setup/login forms; everything else needs a valid session first.
        if length < 0 or length > (LOGIN_BODY_MAX if public else MAX_BODY):
            return self.send(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Zu gross", "text/plain; charset=utf-8")
        if not self.same_origin():
            return self.send(HTTPStatus.FORBIDDEN, "Ungültige Herkunft", "text/plain; charset=utf-8")
        if public:
            form = parse_body(self.headers.get("Content-Type"), self.rfile.read(length))
            return self.post_setup(form) if path == "/admin/setup" else self.post_login(form)

        sess = self.session() if is_configured() else None
        if not sess:
            if api:
                return self.send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "Nicht mehr angemeldet. Bitte in einem neuen Tab neu anmelden und nochmal speichern."})
            tab = ROUTE_TABS.get(path, "")
            return self.redirect("/admin/?expired=1" + (f"&tab={tab}" if tab else ""))
        body = self.rfile.read(length)
        if api:
            token = self.headers.get("X-CSRF-Token", "")
            if not hmac.compare_digest(token.encode(), sess["csrf"].encode()):
                return self.send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Sitzung abgelaufen, bitte Seite neu laden."})
            try:
                data = json.loads(body.decode("utf-8")) if body else {}
            except (ValueError, UnicodeDecodeError):
                return self.send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Ungültige Daten."})
            try:
                return self.api_post(path, sess, data)
            except Exception as exc:  # never leak a traceback
                log(f"error in {path}: {exc!r}")
                return self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": "Unerwarteter Fehler, nichts geändert."})
        form = parse_body(self.headers.get("Content-Type"), body)
        if not hmac.compare_digest(form.get("csrf").encode(), sess["csrf"].encode()):
            return self.send(HTTPStatus.FORBIDDEN, "Sitzung abgelaufen, bitte Seite neu laden.", "text/plain; charset=utf-8")

        routes = {
            "/admin/logout": self.post_logout,
            "/admin/settings": self.post_settings,
            "/admin/server": self.post_server,
            "/admin/link": self.post_link,
            "/admin/photos": self.post_photos,
            "/admin/photos/add": self.post_photos_add,
            "/admin/music": self.post_music,
            "/admin/music/delete": self.post_music_delete,
            "/admin/texts": self.post_texts,
            "/admin/reveal": self.post_reveal,
            "/admin/notify": self.post_notify,
            "/admin/notify/test": self.post_notify_test,
            "/admin/visits/clear": self.post_visits_clear,
            "/admin/notice/dismiss": self.post_notice_dismiss,
            "/admin/history/restore": self.post_history_restore,
            "/admin/backup/restore": self.post_backup_restore,
            "/admin/signature": self.post_signature,
            "/admin/signature/delete": lambda s, f: self.post_delete_image(s, "signature"),
            "/admin/design/upload": self.post_design_upload,
            "/admin/design/activate": self.post_design_activate,
            "/admin/design/delete": self.post_design_delete,
            "/admin/design/preview": self.post_design_preview,
            "/admin/cake": self.post_cake,
            "/admin/cake/preview": self.post_cake_preview,
            "/admin/cakes/live": self.post_cakes_live,
            "/admin/cakes/delete": self.post_cakes_delete,
            "/admin/cakes/preview": self.post_cakes_preview,
            "/admin/password": self.post_password,
        }
        handler = routes.get(path)
        if not handler:
            return self.not_found()
        try:
            handler(sess, form)
        except Exception as exc:  # report, never leak a traceback page
            log(f"error in {path}: {exc!r}")
            sess["flash"].append(("error", "Unerwarteter Fehler, nichts geändert.", repr(exc)))
            self.redirect()

    def throttle_key(self):
        """Failures are counted per IP. A known device (signed cookie) gets its
        own counter, so others behind the same IP (Cloudflare edge, CGNAT)
        can't lock the owner out."""
        ip = self.client_ip()
        return f"{ip}#known" if self.known_device() else ip

    def attempt(self, render):
        """Count a password/code attempt before checking it (so parallel
        guesses can't pass the limit). Returns the stamp for THROTTLE.success,
        or None after answering 429."""
        wait, stamp = THROTTLE.attempt(self.throttle_key(), trusted=self.known_device())
        if wait:
            self.send(HTTPStatus.TOO_MANY_REQUESTS,
                      render(f"Zu viele Fehlversuche. Bitte in {wait // 60 + 1} Minuten nochmal versuchen."))
            return None
        return stamp

    def post_setup(self, form):
        if is_configured():
            return self.redirect("/admin/")
        stamp = self.attempt(setup_page)
        if stamp is None:
            return
        code = ensure_setup_code() or ""
        pw, pw2 = form.get("password"), form.get("password2")
        if not hmac.compare_digest(norm_code(form.get("code")).encode(), norm_code(code).encode()):
            time.sleep(0.5)
            return self.send(HTTPStatus.FORBIDDEN, setup_page("Setup-Code stimmt nicht."))
        THROTTLE.success(self.throttle_key(), stamp)
        err = password_problem(pw, pw2)
        if err:
            return self.send(HTTPStatus.BAD_REQUEST, setup_page(err))
        with STATE_LOCK:
            if is_configured():
                return self.redirect("/admin/")
            save_password(pw)
            try:
                os.unlink(SETUP_CODE_FILE)
            except FileNotFoundError:
                pass
        SESSIONS.drop_all()   # sessions from before a password reset never come back
        log(f"admin password set from {self.client_ip()}")
        token = SESSIONS.create()
        SESSIONS.get(token)["flash"].append(("ok", "Passwort gespeichert. Willkommen!", ""))
        self.redirect("/admin/", self.login_cookies(token))

    def post_login(self, form):
        nxt = safe_next(form.get("next"))
        if not is_configured():
            return self.redirect("/admin/")
        stamp = self.attempt(lambda msg: login_page(msg, next_url=nxt))
        if stamp is None:
            return
        if not check_password(form.get("password")):
            log(f"failed login from {self.client_ip()}")
            time.sleep(0.5)
            return self.send(HTTPStatus.FORBIDDEN, login_page("Falsches Passwort.", next_url=nxt))
        THROTTLE.success(self.throttle_key(), stamp)
        old = self.token()
        if old:
            SESSIONS.drop(old)
        token = SESSIONS.create()
        self.redirect(tab_url(nxt), self.login_cookies(token))

    def post_logout(self, sess, form):
        SESSIONS.drop(self.token())
        self.redirect("/admin/", self.cookie_header("", clear=True))

    def post_password(self, sess, form):
        stamp = self.attempt(lambda msg: error_page("Zu viele Fehlversuche", msg))
        if stamp is None:
            return
        if not check_password(form.get("current")):
            sess["flash"].append(("error", "Aktuelles Passwort stimmt nicht.", ""))
            return self.redirect(tab_url("system"))
        THROTTLE.success(self.throttle_key(), stamp)
        err = password_problem(form.get("password"), form.get("password2"))
        if err:
            sess["flash"].append(("error", err, ""))
            return self.redirect()
        with STATE_LOCK:
            save_password(form.get("password"))
        SESSIONS.drop_all_except(self.token())
        sess["flash"].append(("ok", "Passwort geändert. Andere Sitzungen wurden abgemeldet.", ""))
        self.redirect()

    # -- content ------------------------------------------------------------

    def report(self, sess, ok, out, success_msg):
        if ok:
            link = ""
            m = re.search(r"Site deployed to .*\(version ([^)]+)\)", out)
            if m:
                link = f" (Version {m.group(1)})"
            sess["flash"].append(("ok", success_msg + link, ""))
        else:
            sess["flash"].append(("error", "Die Seite konnte nicht gebaut werden, nichts wurde geändert.", out))
        self.redirect()

    def post_settings(self, sess, form):
        vals = {
            "HER_NAME": clean_line(form.get("HER_NAME")),
            "YOUR_NAME": clean_line(form.get("YOUR_NAME")),
            "CANDLES": form.get("CANDLES").strip(),
            "MESSAGE": textarea_to_env(form.get("MESSAGE")),
            "PS": textarea_to_env(form.get("PS")),
        }
        letter = SEPARATORS_RE.sub("\n", form.get("LETTER").replace("\r\n", "\n").replace("\r", "\n")).strip()
        errors = []
        if not vals["HER_NAME"] or len(vals["HER_NAME"]) > 60:
            errors.append("Name des Geburtstagskinds: 1–60 Zeichen.")
        if not vals["YOUR_NAME"] or len(vals["YOUR_NAME"]) > 60:
            errors.append("Dein Name: 1–60 Zeichen.")
        if not re.fullmatch(r"\d{1,2}", vals["CANDLES"]) or not 1 <= int(vals["CANDLES"]) <= 15:
            errors.append("Kerzen: eine Zahl von 1 bis 15.")
        else:
            vals["CANDLES"] = str(int(vals["CANDLES"]))
        if len(env_to_textarea(vals["MESSAGE"])) > 1000:
            errors.append("Nachricht: max. 1000 Zeichen.")
        if len(env_to_textarea(vals["PS"])) > 500:
            errors.append("P.S.: max. 500 Zeichen.")
        if len(letter) > 20000:
            errors.append("Brief: max. 20 000 Zeichen.")
        if CONTROL_RE.sub("", letter.replace("\t", "")) != letter.replace("\t", ""):
            errors.append("Brief enthält unerlaubte Steuerzeichen.")
        if any(not env_value_ok(v) for v in vals.values()):
            errors.append("Unerlaubte Steuerzeichen in einem Feld.")
        if errors:
            sess["flash"].append(("error", " ".join(errors), ""))
            return self.redirect()

        def mutate():
            write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), vals))
            if letter:
                write_atomic(LETTER_FILE, letter + "\n")
            elif os.path.exists(LETTER_FILE):
                os.unlink(LETTER_FILE)

        ok, out = change_and_publish(mutate, note="Brief & Namen geändert")
        self.report(sess, ok, out, "Gespeichert und veröffentlicht.")

    def post_server(self, sess, form):
        domain = form.get("DOMAIN").strip().lower()
        domain = re.sub(r"^https?://", "", domain).rstrip("/")
        if not DOMAIN_RE.match(domain) or len(domain) > 253:
            sess["flash"].append(("error", "Domain: nur den Hostnamen, z. B. geburtstag.example.ch.", ""))
            return self.redirect()
        ok, out = change_and_publish(lambda: write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), {"DOMAIN": domain})), note="Domain geändert")
        self.report(sess, ok, out, "Domain gespeichert.")

    def post_link(self, sess, form):
        if form.get("confirm") != "1":
            sess["flash"].append(("error", "Bitte bestätigen, dass der alte Link ungültig werden soll.", ""))
            return self.redirect()
        secret = new_secret()
        assert SECRET_RE.match(secret)
        ok, out = change_and_publish(lambda: write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), {"SECRET": secret})), note="Neuer geheimer Link")
        self.report(sess, ok, out, "Neuer Link erzeugt, der alte funktioniert nicht mehr.")

    def save_image(self, sess, base, data, limit):
        ext = image_ext(data)
        if not ext:
            sess["flash"].append(("error", "Nur JPG, PNG oder WebP (iPhone-Fotos vorher als JPG exportieren, HEIC geht nicht).", ""))
            return False
        if len(data) > limit:
            sess["flash"].append(("error", f"Datei zu gross (max. {mb(limit)}).", ""))
            return False

        def mutate():
            for old in ("jpg", "jpeg", "png", "webp"):
                p = os.path.join(STATE_DIR, f"{base}.{old}")
                if os.path.exists(p):
                    os.unlink(p)
            write_atomic(os.path.join(STATE_DIR, f"{base}.{ext}"), data)
        return mutate

    def post_signature(self, sess, form):
        upload = form.files.get("file")
        if not upload:
            sess["flash"].append(("error", "Bitte eine Bilddatei wählen.", ""))
            return self.redirect()
        mutate = self.save_image(sess, "signature", upload[1], MAX_SIGNATURE)
        if not mutate:
            return self.redirect()
        ok, out = change_and_publish(mutate, note="Unterschrift hochgeladen")
        self.report(sess, ok, out, "Unterschrift gespeichert.")

    def post_delete_image(self, sess, base):
        def mutate():
            for ext in ("jpg", "jpeg", "png", "webp"):
                p = os.path.join(STATE_DIR, f"{base}.{ext}")
                if os.path.exists(p):
                    os.unlink(p)
        ok, out = change_and_publish(mutate, note="Foto entfernt" if base == "photo" else "Unterschrift entfernt")
        self.report(sess, ok, out, "Foto entfernt." if base == "photo" else "Unterschrift entfernt.")

    # -- page texts, photos, music ------------------------------------------

    def post_texts(self, sess, form):
        did = form.get("design")
        spec = texts_spec(did)
        if not spec:
            sess["flash"].append(("error", "Dieses Design hat keine bearbeitbaren Texte.", ""))
            return self.redirect()
        lang = form.get("PAGE_LANG")
        if lang not in spec["languages"]:
            lang = spec["languages"][0]
        kickers = "on" if form.get("KICKERS") == "on" else "off"
        wish = "on" if form.get("WISH") == "on" else "off"
        action = form.get("action") or "save"
        over = {}
        if action != "reset":
            for t in spec["texts"]:
                val = clean_text(form.get(f"t_{t['id']}"), text_multiline(t, spec["languages"]))[:MAX_TEXT]
                if val and val != text_default(t, lang, spec["languages"]):
                    over[t["id"]] = val
        data = json.dumps(over, ensure_ascii=False, indent=1) + "\n"
        if action == "preview":
            with STATE_LOCK:
                ok, out = build_preview(did, overrides={"PAGE_LANG": lang, "KICKERS": kickers, "WISH": wish}, texts=over)
            if not ok:
                return self.send(HTTPStatus.INTERNAL_SERVER_ERROR, preview_error_page(did, out))
            return self.redirect(f"/admin/preview/{did}/")

        def mutate():
            path = texts_path(did)
            if over:
                write_atomic(path, data)
            elif os.path.exists(path):
                os.unlink(path)
            write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), {"PAGE_LANG": lang, "KICKERS": kickers, "WISH": wish}))
        ok, out = change_and_publish(mutate, note="Seitentexte zurückgesetzt" if action == "reset" else "Seitentexte geändert")
        self.report(sess, ok, out, "Seitentexte zurückgesetzt." if action == "reset" else
                    f"Seitentexte gespeichert ({len(over)} geändert).")

    def post_photos(self, sess, form):
        action, _, pid = (form.get("action") or "save").partition(":")
        if action in ("up", "down", "delete") and not any(it["id"] == pid for it in load_photos()):
            sess["flash"].append(("error", "Foto nicht gefunden.", ""))
            return self.redirect()
        msg = {"up": "Reihenfolge gespeichert.", "down": "Reihenfolge gespeichert.",
               "delete": "Foto entfernt."}.get(action, "Bildunterschriften gespeichert.")
        autoplay = "on" if form.get("PHOTO_AUTOPLAY") == "on" else "off"

        def mutate():
            # Read the list again under STATE_LOCK: another request may have
            # added photos since, and save_photos deletes unlisted files.
            items = load_photos()
            for it in items:
                cap = form.fields.get(f"cap_{it['id']}")
                if cap is not None:
                    it["caption"] = clean_line(cap)[:100]
            idx = next((i for i, it in enumerate(items) if it["id"] == pid), None)
            if idx is not None:
                if action == "up" and idx > 0:
                    items[idx - 1], items[idx] = items[idx], items[idx - 1]
                elif action == "down" and idx < len(items) - 1:
                    items[idx + 1], items[idx] = items[idx], items[idx + 1]
                elif action == "delete":
                    del items[idx]
            save_photos(items)
            write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), {"PHOTO_AUTOPLAY": autoplay}))
        ok, out = change_and_publish(mutate, note=msg.rstrip("."))
        self.report(sess, ok, out, msg)

    def post_photos_add(self, sess, form):
        uploads = form.multi.get("file", [])
        items = load_photos()
        if not uploads:
            sess["flash"].append(("error", "Bitte mindestens ein Foto wählen.", ""))
            return self.redirect()
        room = MAX_PHOTOS - len(items)
        if room <= 0:
            sess["flash"].append(("error", f"Es sind schon {MAX_PHOTOS} Fotos da. Erst eins entfernen.", ""))
            return self.redirect()
        new, errors = [], []
        for name, data in uploads[:room]:
            try:
                new.append((secrets.token_hex(6), *process_photo(data)))
            except ValueError as exc:
                errors.append(f"{name}: {exc}")
        if len(uploads) > room:
            errors.append(f"Nur {room} Foto(s) übernommen: höchstens {MAX_PHOTOS}.")
        for err in errors:
            sess["flash"].append(("error", err, ""))
        if not new:
            return self.redirect()

        def mutate():
            # Fresh list under STATE_LOCK (a parallel upload may have finished).
            current = load_photos()
            take = new[:max(0, MAX_PHOTOS - len(current))]
            os.makedirs(PHOTOS_DIR, exist_ok=True)
            for pid, jpg, w, h in take:
                write_atomic(photo_file(pid), jpg)
            save_photos(current + [{"id": pid, "caption": "", "w": w, "h": h} for pid, _, w, h in take])
        ok, out = change_and_publish(mutate, note=f"{len(new)} Foto(s) hinzugefügt")
        self.report(sess, ok, out, "Foto hinzugefügt." if len(new) == 1 else f"{len(new)} Fotos hinzugefügt.")

    def post_music(self, sess, form):
        upload = form.files.get("file")
        on = "on" if form.get("MUSIC") == "on" else "off"
        ext = None
        if upload:
            data = upload[1]
            ext = music_ext(data)
            if not ext:
                sess["flash"].append(("error", "Nur MP3, M4A (AAC) oder OGG.", ""))
                return self.redirect()
            if len(data) > MAX_MUSIC:
                sess["flash"].append(("error", f"Datei zu gross (max. {mb(MAX_MUSIC)}).", ""))
                return self.redirect()

        def mutate():
            if ext:
                for old in MUSIC_TYPES:
                    p = os.path.join(STATE_DIR, f"music.{old}")
                    if os.path.exists(p):
                        os.unlink(p)
                write_atomic(os.path.join(STATE_DIR, f"music.{ext}"), upload[1])
            write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), {"MUSIC": on}))
        note = "Musik hochgeladen" if ext else ("Musik eingeschaltet" if on == "on" else "Musik ausgeschaltet")
        ok, out = change_and_publish(mutate, note=note)
        self.report(sess, ok, out, note + ".")

    def post_music_delete(self, sess, form):
        def mutate():
            for ext in MUSIC_TYPES:
                p = os.path.join(STATE_DIR, f"music.{ext}")
                if os.path.exists(p):
                    os.unlink(p)
        ok, out = change_and_publish(mutate, note="Musik gelöscht")
        self.report(sess, ok, out, "Musik gelöscht.")

    # -- extras -------------------------------------------------------------

    def post_reveal(self, sess, form):
        tzname = form.get("TIMEZONE").strip() or "Europe/Zurich"
        tz = None
        if tzname != "UTC" and re.fullmatch(r"[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}", tzname) and ZoneInfo:
            try:
                tz = ZoneInfo(tzname)
            except Exception:   # unknown zone or no tzdata
                tz = None
        if tz is None and tzname != "UTC":
            sess["flash"].append(("error", f"Unbekannte Zeitzone „{tzname}“ (fehlt das Paket tzdata?).", ""))
            return self.redirect()
        vals = {"TIMEZONE": tzname, "REVEAL_TEXT": clean_line(form.get("REVEAL_TEXT"))[:120], "REVEAL_AT": ""}
        if form.get("enabled") == "1":
            try:
                local = datetime.strptime(form.get("REVEAL_LOCAL").strip(), "%Y-%m-%dT%H:%M")
            except ValueError:
                sess["flash"].append(("error", "Bitte Datum und Uhrzeit für den Countdown angeben.", ""))
                return self.redirect()
            aware = local.replace(tzinfo=tz or timezone.utc)
            vals["REVEAL_AT"] = aware.isoformat(timespec="minutes")
            if aware.timestamp() < time.time():
                sess["flash"].append(("warn", "Dieser Zeitpunkt ist schon vorbei: Die Seite ist sofort offen.", ""))
        ok, out = change_and_publish(lambda: write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), vals)),
                                     note="Countdown eingestellt" if vals["REVEAL_AT"] else "Countdown aus")
        self.report(sess, ok, out, "Countdown gespeichert." if vals["REVEAL_AT"] else "Countdown ausgeschaltet.")

    def notify_values(self, sess, form):
        url = form.get("NOTIFY_URL").strip()
        if url and (not NOTIFY_URL_RE.match(url) or len(url) > 300):
            sess["flash"].append(("error", "Push-Adresse: eine https://-Adresse wie https://ntfy.sh/mein-thema.", ""))
            return None
        return {"NOTIFY": "on" if form.get("NOTIFY") == "on" else "off", "NOTIFY_URL": url}

    def post_notify(self, sess, form):
        vals = self.notify_values(sess, form)
        if vals is None:
            return self.redirect()
        ok, out = change_and_publish(lambda: write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), vals)),
                                     note="Besuche " + ("erfassen" if vals["NOTIFY"] == "on" else "aus"))
        self.report(sess, ok, out, "Gespeichert: Besuche werden " + ("erfasst." if vals["NOTIFY"] == "on" else "nicht erfasst."))

    def post_notify_test(self, sess, form):
        vals = self.notify_values(sess, form)
        if vals is None or not vals["NOTIFY_URL"]:
            if vals is not None:
                sess["flash"].append(("error", "Erst eine Push-Adresse eintragen.", ""))
            return self.redirect()
        ok, detail = push_notification(vals["NOTIFY_URL"], "🎂 Test von deiner Geburtstagsseite: Push-Nachrichten funktionieren.")
        sess["flash"].append(("ok", "Test-Nachricht gesendet." , "") if ok else
                             ("error", "Test-Nachricht ging nicht raus (Adresse und Internetzugang des Containers prüfen).", detail))
        self.redirect()

    def post_visits_clear(self, sess, form):
        with VISIT_LOCK:
            try:
                os.unlink(VISITS_FILE)
            except FileNotFoundError:
                pass
        sess["flash"].append(("ok", "Liste der Besuche geleert.", ""))
        self.redirect()

    def post_notice_dismiss(self, sess, form):
        items = notices()
        try:
            del items[int(form.get("i"))]
        except (ValueError, IndexError):
            pass
        write_atomic(os.path.join(ADMIN_DIR, NOTICES_FILE_NAME), json.dumps(items, ensure_ascii=False), 0o600)
        self.redirect()

    # -- history and backup -------------------------------------------------

    def post_history_restore(self, sess, form):
        vid = form.get("id")
        v = next((x for x in list_versions() if x["id"] == vid), None)
        if not v:
            sess["flash"].append(("error", "Diese Version gibt es nicht mehr.", ""))
            return self.redirect()
        try:
            files = version_content(v)
        except OSError as exc:
            sess["flash"].append(("error", "Diese Version ist unvollständig und lässt sich nicht wiederherstellen.", repr(exc)))
            return self.redirect()
        when = fmt_time(v["time"])
        ok, out = change_and_publish(lambda: replace_content(files, ("SECRET", "DOMAIN", "NPM_IP")),
                                     note=f"Stand vom {when} wiederhergestellt")
        self.report(sess, ok, out, f"Stand vom {when} wiederhergestellt und veröffentlicht.")

    def get_backup(self, query):
        tmp, size = make_backup(query.get("designs", [""])[0] == "1")
        try:
            name = f"geburtstag-backup-{datetime.now():%Y-%m-%d}.zip"
            self.send_response(HTTPStatus.OK)
            for k, v in (("Content-Type", "application/zip"), ("Content-Length", str(size)),
                         ("Content-Disposition", f'attachment; filename="{name}"'),
                         ("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff")):
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                shutil.copyfileobj(tmp, self.wfile, 1024 * 1024)
        finally:
            tmp.close()

    def post_backup_restore(self, sess, form):
        upload = form.files.get("file")
        if not upload:
            sess["flash"].append(("error", "Bitte eine Backup-Datei wählen.", ""))
            return self.redirect()
        try:
            files, designs, skipped = read_backup(upload[1])
        except (DesignError, ValueError) as exc:
            sess["flash"].append(("error", f"Backup abgelehnt: {exc}", ""))
            return self.redirect()
        with STATE_LOCK:
            record_version("Stand vor dem Einspielen eines Backups")
            installed = install_designs_from(designs)
            ok, out = change_and_publish(lambda: replace_content(files, ("NPM_IP",)), note="Backup eingespielt")
            for did, old in installed:
                if ok:
                    finish_install(old)
                else:
                    undo_install(did, old)
        if skipped:
            sess["flash"].append(("warn", f"{len(skipped)} unbekannte Datei(en) im Backup übersprungen.", "\n".join(skipped[:50])))
        extra = f" (mit {len(designs)} Design(s))" if designs else ""
        self.report(sess, ok, out, f"Backup eingespielt und veröffentlicht{extra}.")

    # -- designs ------------------------------------------------------------

    def post_design_upload(self, sess, form):
        upload = form.files.get("file")
        if not upload:
            sess["flash"].append(("error", "Bitte eine Zip-Datei wählen.", ""))
            return self.redirect()
        filename, data = upload
        with STATE_LOCK:
            try:
                did, tmp, warns = extract_design(data, filename)
            except DesignError as exc:
                sess["flash"].append(("error", f"Design abgelehnt: {exc}", ""))
                return self.redirect()
            try:
                ok, out = test_build(tmp)
                if not ok:
                    sess["flash"].append(("error", "Design abgelehnt: Testbau fehlgeschlagen.", out))
                    return self.redirect()
                old = install_design(tmp, did)
            finally:
                shutil.rmtree(tmp, ignore_errors=True)
            for w in warns:
                sess["flash"].append(("warn", w, ""))
            active = (parse_env(read_text(SITE_ENV)).get("DESIGN") or "default")
            if form.get("activate") == "1" or active == did:
                # Same lock: the old version stays aside until the new one is live.
                ok, out = change_and_publish(
                    lambda: write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), {"DESIGN": did})),
                    note=f"Design „{did}“ hochgeladen")
                if ok:
                    finish_install(old)
                else:
                    undo_install(did, old)
                return self.report(sess, ok, out, f"Design „{did}“ hochgeladen und aktiviert.")
            finish_install(old)
        sess["flash"].append(("ok", f"Design „{did}“ hochgeladen. Mit „Vorschau“ ansehen, mit „Aktivieren“ live schalten.", ""))
        self.redirect()

    def post_design_activate(self, sess, form):
        did = form.get("id")
        folder = design_dir(did)
        if not folder or not os.path.isfile(os.path.join(folder, "index.html")):
            sess["flash"].append(("error", "Design nicht gefunden.", ""))
            return self.redirect()
        ok, out = change_and_publish(lambda: write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), {"DESIGN": did})),
                                     note=f"Design „{did}“ aktiviert")
        self.report(sess, ok, out, f"Design „{did}“ ist jetzt aktiv.")

    def cake_values(self, form):
        o = cake_options()
        vals = {"CAKE_STYLE": form.get("CAKE_STYLE"), "PALETTE": form.get("PALETTE"),
                "PALETTE_SCOPE": form.get("PALETTE_SCOPE") or "page"}
        ok = (any(x.get("id") == vals["CAKE_STYLE"] for x in o.get("styles", []))
              and any(x.get("id") == vals["PALETTE"] for x in o.get("palettes", []))
              and any(x.get("id") == vals["PALETTE_SCOPE"] for x in o.get("scopes", [])))
        # Deko: a checkbox per decoration, unticked = hidden.
        vals["HIDE_DECOR"] = ",".join(d["id"] for d in o.get("decor", [])
                                      if form.get("decor_form") == "1" and form.get(f"decor_{d['id']}") != "1")
        # Own colours: only the ticked ones, each a #rrggbb.
        own = []
        for c in o.get("colors", []):
            if form.get(f"use_{c['id']}") == "1":
                v = form.get(f"color_{c['id']}").strip().lower()
                if not HEX_RE.match(v):
                    ok = False
                own.append(f"{c['id']}={v}")
        vals["CUSTOM_COLORS"] = ";".join(own)
        vals["CAKE_CUSTOM"] = ""   # previews/saves of a style never show a painted cake
        return vals if ok else None

    def post_cake(self, sess, form):
        vals = self.cake_values(form)
        if not vals:
            sess["flash"].append(("error", "Unbekannte Tortenform oder Farbpalette.", ""))
            return self.redirect(tab_url("torte"))
        if form.get("activate_default") == "1":
            vals["DESIGN"] = "default"
        ok, out = change_and_publish(lambda: write_atomic(SITE_ENV, update_env(read_text(SITE_ENV), vals)), note="Torte & Farben geändert")
        o = cake_options()
        name = lambda kind, i: next((x["name"] for x in o.get(kind, []) if x["id"] == i), i)
        self.report(sess, ok, out, f"Torte „{name('styles', vals['CAKE_STYLE'])}“ in „{name('palettes', vals['PALETTE'])}“ ist live.")

    def post_cake_preview(self, sess, form):
        vals = self.cake_values(form)
        if not vals:
            return self.send(HTTPStatus.BAD_REQUEST, preview_error_page("default", "Unbekannte Tortenform oder Farbpalette."))
        with STATE_LOCK:
            ok, out = build_preview("default", vals)
        if not ok:
            return self.send(HTTPStatus.INTERNAL_SERVER_ERROR, preview_error_page("default", out))
        self.redirect("/admin/preview/default/")

    # -- painted cakes (editor) ------------------------------------------------

    def api_post(self, path, sess, data):
        if path == "/admin/api/cakes/save":
            return self.api_cake_save(data)
        m = re.fullmatch(r"/admin/api/cakes/([a-z0-9-]+)/live", path)
        if m:
            ok, msg, out = self.cake_go_live(m.group(1))
            return self.send_json(HTTPStatus.OK if ok else HTTPStatus.CONFLICT, {"ok": ok, "message": msg, "log": out[-4000:] if not ok else ""})
        return self.send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Unbekannte Aktion."})

    def api_cake_save(self, data):
        try:
            cake = clean_cake(data.get("cake"))
        except ValueError as exc:
            return self.send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Nicht gespeichert: {exc}"})
        cid = data.get("id") if isinstance(data.get("id"), str) else ""
        with STATE_LOCK:
            if data.get("copy") or not cid or not load_cake(cid):
                if len(list_cakes()) >= MAX_CAKES:
                    return self.send_json(HTTPStatus.CONFLICT, {"ok": False, "error": f"Maximal {MAX_CAKES} Torten. Lösche zuerst eine im Dashboard."})
                cid = new_cake_id(cake["name"])
            cfg = parse_env(read_text(SITE_ENV))
            live = cfg.get("CAKE_CUSTOM") == cid
            if not live:
                save_cake_file(cid, cake)
                return self.send_json(HTTPStatus.OK, {"ok": True, "id": cid, "message": f"„{cake['name']}“ gespeichert."})
        # The live cake: save and republish together (rolled back on failure).
        ok, out = change_and_publish(lambda: save_cake_file(cid, cake), extra_paths=[cake_path(cid)],
                                     note=f"Eigene Torte „{cake['name']}“ gespeichert")
        if ok:
            return self.send_json(HTTPStatus.OK, {"ok": True, "id": cid, "message": f"„{cake['name']}“ gespeichert und veröffentlicht."})
        return self.send_json(HTTPStatus.CONFLICT, {"ok": False, "id": cid, "error": "Die Seite konnte nicht gebaut werden, nichts wurde geändert.", "log": out[-4000:]})

    def cake_go_live(self, cid):
        data = load_cake(cid)
        if data is None:
            return False, "Torte nicht gefunden.", ""
        ok, out = change_and_publish(lambda: write_atomic(
            SITE_ENV, update_env(read_text(SITE_ENV), {"CAKE_CUSTOM": cid, "DESIGN": "default"})),
            note=f"Eigene Torte „{cid}“ live")
        name = str(data.get("name") or cid)
        if ok:
            return True, f"„{name}“ ist jetzt live.", out
        return False, "Die Seite konnte nicht gebaut werden, nichts wurde geändert.", out

    def post_cakes_live(self, sess, form):
        ok, msg, out = self.cake_go_live(form.get("id"))
        sess["flash"].append(("ok" if ok else "error", msg, "" if ok else out))
        self.redirect(tab_url("torte") + "#eigene-torten")

    def post_cakes_delete(self, sess, form):
        cid = form.get("id")
        with STATE_LOCK:
            live = parse_env(read_text(SITE_ENV)).get("CAKE_CUSTOM") == cid
            data = load_cake(cid)
            if data is None:
                sess["flash"].append(("error", "Torte nicht gefunden.", ""))
            elif live:
                sess["flash"].append(("error", "Die Torte ist gerade live. Schalte zuerst eine andere Torte oder Tortenform live.", ""))
            else:
                os.unlink(cake_path(cid))
                sess["flash"].append(("ok", f"„{data.get('name') or cid}“ gelöscht.", ""))
        self.redirect(tab_url("torte") + "#eigene-torten")

    def post_cakes_preview(self, sess, form):
        try:
            cake = clean_cake(json.loads(form.get("cake") or "null"))
        except (ValueError, TypeError) as exc:
            return self.send(HTTPStatus.BAD_REQUEST, preview_error_page("default", f"Die Torte ist ungültig: {exc}"))
        with STATE_LOCK:
            ok, out = build_preview("default", {"DESIGN": "default", "CAKE_CUSTOM": "vorschau"}, custom=cake)
        if not ok:
            return self.send(HTTPStatus.INTERNAL_SERVER_ERROR, preview_error_page("default", out))
        self.redirect("/admin/preview/default/")

    def post_design_preview(self, sess, form):
        did = form.get("id")
        folder = design_dir(did)
        if not folder or not os.path.isfile(os.path.join(folder, "index.html")):
            return self.not_found()
        with STATE_LOCK:
            ok, out = build_preview(did)
        if not ok:
            return self.send(HTTPStatus.INTERNAL_SERVER_ERROR, preview_error_page(did, out))
        self.redirect(f"/admin/preview/{did}/")

    def post_design_delete(self, sess, form):
        did = form.get("id")
        with STATE_LOCK:
            active = parse_env(read_text(SITE_ENV)).get("DESIGN") or "default"
            folder = design_dir(did)
            if is_builtin(did) or not folder or not os.path.isdir(folder):
                sess["flash"].append(("error", "Das eingebaute Design „Klassisch“ kann nicht gelöscht werden.", ""))
            elif did == active:
                sess["flash"].append(("error", "Das aktive Design kann nicht gelöscht werden. Erst ein anderes aktivieren.", ""))
            else:
                shutil.rmtree(folder)
                remove_preview(did)
                sess["flash"].append(("ok", f"Design „{did}“ gelöscht.", ""))
        self.redirect()


def preview_error_page(did, out):
    return page("Vorschau fehlgeschlagen", f"""
<section class="card">
  <p class="kicker">Vorschau</p>
  <h1>Vorschau von „{e(did)}“ fehlgeschlagen</h1>
  <p>Das Design lässt sich mit den aktuellen Einstellungen nicht bauen. Die Live-Seite ist unverändert.</p>
  <details open><summary>Details</summary><pre>{e(out[-6000:])}</pre></details>
  <p><a class="button" href="/admin/">Zurück zur Admin-Konsole</a></p>
</section>""")


def password_problem(pw, pw2):
    if len(pw) < PASSWORD_MIN:
        return f"Das Passwort muss mindestens {PASSWORD_MIN} Zeichen lang sein."
    if len(pw) > 200:
        return "Das Passwort ist zu lang (max. 200 Zeichen)."
    if pw != pw2:
        return "Die Passwörter stimmen nicht überein."
    return ""


def cli(argv):
    """Used by the install scripts (run as the service user)."""
    cmd = argv[0]
    if cmd == "--setup-code":       # print the setup code while no password is set
        prepare_dirs()
        code = ensure_setup_code(announce=False)
        if code:
            print(code)
        return 0
    if cmd == "--reset-password":   # forget the password, print a new setup code
        prepare_dirs()
        for p in (AUTH_FILE, SETUP_CODE_FILE):
            try:
                os.unlink(p)
            except FileNotFoundError:
                pass
        print(ensure_setup_code(announce=False))
        return 0
    if cmd == "--migrate":          # housekeeping after an update, before a build
        migrate_state()
        return 0
    print("usage: server.py [--setup-code | --reset-password | --migrate]", file=sys.stderr)
    return 2


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    os.umask(0o027)
    if argv:
        return cli(argv)
    migrate_state()
    try:
        clean_previews()
    except OSError:
        pass
    if not os.path.isfile(SITE_ENV):
        log(f"warning: {SITE_ENV} not found; run scripts/install.sh first")
    ensure_setup_code()
    host, _, port = LISTEN.rpartition(":")
    httpd = ThreadingHTTPServer((host or "127.0.0.1", int(port)), Handler)
    httpd.daemon_threads = True
    log(f"birthday-admin listening on {LISTEN} (state {STATE_DIR})")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
