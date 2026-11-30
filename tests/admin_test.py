#!/usr/bin/env python3
"""End-to-end test of the admin console (admin/server.py).

Starts the server against a temporary STATE_DIR / WEB_ROOT, then walks through
setup, login, every form and the design upload checks, and verifies what ends
up in the web root. Needs rsvg-convert, ImageMagick and perl (like the build).

Usage: python3 tests/admin_test.py
"""

import http.cookiejar
from html import unescape
import io
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
import json

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
failures = []


def check(cond, msg):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond:
        failures.append(msg)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


class Client:
    def __init__(self, base):
        self.base = base
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar), NoRedirect())

    def req(self, method, path, data=None, ctype=None, headers=None):
        h = dict(headers or {})
        if ctype:
            h["Content-Type"] = ctype
        r = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with self.opener.open(r, timeout=120) as resp:
                return resp.status, dict(resp.headers), resp.read()
        except urllib.error.HTTPError as err:
            return err.code, dict(err.headers), err.read()

    def get(self, path):
        return self.req("GET", path)

    def post(self, path, fields, files=None, headers=None):
        if files:
            boundary = uuid.uuid4().hex
            buf = io.BytesIO()
            for k, v in fields.items():
                buf.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
            for k, (fn, data) in files.items():
                buf.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"; filename="{fn}"\r\n'
                          f'Content-Type: application/octet-stream\r\n\r\n'.encode())
                buf.write(data)
                buf.write(b"\r\n")
            buf.write(f"--{boundary}--\r\n".encode())
            return self.req("POST", path, buf.getvalue(), f"multipart/form-data; boundary={boundary}", headers)
        return self.req("POST", path, urllib.parse.urlencode(fields).encode(),
                        "application/x-www-form-urlencoded", headers)

    def post_json(self, path, obj, csrf=None, raw=None):
        h = {"X-CSRF-Token": csrf} if csrf else {}
        data = raw if raw is not None else json.dumps(obj).encode()
        st, hd, body = self.req("POST", path, data, "application/json", h)
        try:
            return st, json.loads(body.decode() or "null")
        except ValueError:
            return st, body

    def dashboard(self):
        st, _, body = self.get("/admin/")
        return st, body.decode()

    def csrf(self):
        _, html = self.dashboard()
        m = re.search(r'name="csrf" value="([^"]+)"', html)
        return m.group(1) if m else ""

    def flashes(self, html):
        return [(k, unescape(t)) for k, t in re.findall(r'<div class="flash (\w+)"[^>]*><p>(.*?)</p>', html, re.S)]


def make_zip(files, wrap=None):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, data in files.items():
            zf.writestr((wrap + "/" if wrap else "") + name, data)
    return buf.getvalue()


def env_value(state, key):
    vals = {}
    for line in open(os.path.join(state, "site.env"), encoding="utf-8"):
        m = re.match(r'^\s*([A-Z_]+)\s*=\s*"?(.*?)"?\s*$', line)
        if m:
            vals[m.group(1)] = m.group(2)
    return vals.get(key)


def main():
    tmp = tempfile.mkdtemp(prefix="admin-test-")
    state = os.path.join(tmp, "state")
    web = os.path.join(tmp, "www")
    preview = os.path.join(tmp, "preview")
    os.makedirs(state)
    shutil.copy(os.path.join(REPO, "site.env.example"), os.path.join(state, "site.env"))
    with open(os.path.join(state, "site.env"), "a") as f:
        f.write('SECRET="TestSecretTestSecret1234"\n')

    port = free_port()
    env = dict(os.environ, STATE_DIR=state, WEB_ROOT=web, PREVIEW_ROOT=preview, BIRTHDAY_ADMIN_LISTEN=f"127.0.0.1:{port}",
               BIRTHDAY_ADMIN_INSECURE_COOKIE="1", TMPDIR=tmp)
    srv = subprocess.Popen([sys.executable, "-I", os.path.join(REPO, "admin", "server.py")], env=env,
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    base = f"http://127.0.0.1:{port}"
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(base + "/admin/", timeout=1)
                break
            except Exception:
                time.sleep(0.1)
        run(base, state, web, preview)
    finally:
        srv.send_signal(signal.SIGINT)
        try:
            out = srv.communicate(timeout=5)[0].decode()
        except subprocess.TimeoutExpired:
            srv.kill()
            out = srv.communicate()[0].decode()
        if failures:
            print("---- server log ----\n" + out[-4000:])
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"\n{len(failures)} failure(s)" if failures else "\nAll admin checks passed.")
    sys.exit(1 if failures else 0)


def run(base, state, web, preview):
    c = Client(base)
    secret = "TestSecretTestSecret1234"

    print("Setup:")
    st, html = c.dashboard()
    check(st == 200 and "Admin einrichten" in html, "first visit shows the setup form")
    code = open(os.path.join(state, "admin", "setup-code")).read().strip()
    check(re.fullmatch(r"[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}", code) is not None, f"setup code generated ({code})")
    st, _, _ = c.get("/admin/design/download/default.zip")
    check(st == 303, "protected pages redirect before setup")
    st, _, _ = c.get("/admin/_auth")
    check(st == 401, "preview auth check says 401 before setup")
    st, _, body = c.post("/admin/setup", {"code": "AAAA-BBBB-CCCC", "password": "x" * 12, "password2": "x" * 12})
    check(st == 403 and b"Setup-Code stimmt nicht" in body, "wrong setup code rejected")
    st, _, body = c.post("/admin/setup", {"code": code, "password": "short", "password2": "short"})
    check(st == 400, "too short password rejected")
    st, _, body = c.post("/admin/setup", {"code": code.lower().replace("-", ""), "password": "geheim-geheim",
                                          "password2": "geheim-geheim"})
    check(st == 303, "setup with code (any case, no dashes) + password works")
    check(os.path.exists(os.path.join(state, "admin", "auth.json")), "auth.json written")
    check(not os.path.exists(os.path.join(state, "admin", "setup-code")), "setup code deleted after use")
    check(oct(os.stat(os.path.join(state, "admin", "auth.json")).st_mode)[-3:] == "600", "auth.json is 0600")
    st, html = c.dashboard()
    check(st == 200 and "Speichern &amp; veröffentlichen" in html, "logged in after setup, dashboard shown")
    st, _, _ = c.get("/admin/_auth")
    check(st == 204, "preview auth check says 204 with a session")
    st, _, _ = Client(base).get("/admin/_auth")
    check(st == 401, "preview auth check says 401 without a session")
    st, _, _ = c.post("/admin/setup", {"code": code, "password": "anders-anders", "password2": "anders-anders"})
    st2, html2 = Client(base).dashboard()
    check("Anmelden" in html2 and "Admin einrichten" not in html2, "setup cannot be repeated (login shown)")

    print("Login / sessions:")
    other = Client(base)
    st, _, body = other.post("/admin/login", {"password": "falsch-falsch"})
    check(st == 403, "wrong password rejected")
    st, _, _ = other.post("/admin/login", {"password": "geheim-geheim"})
    check(st == 303, "right password accepted")
    cookie = [ck for ck in other.jar][0]
    check(cookie.path == "/admin/" and cookie.has_nonstandard_attr("HttpOnly"), "cookie path /admin/, HttpOnly")
    st, _, body = c.post("/admin/settings", {"csrf": "wrong", "HER_NAME": "X", "YOUR_NAME": "Y", "CANDLES": "3"})
    check(st == 403, "POST without the right CSRF token rejected")
    st, _, _ = c.post("/admin/logout", {"csrf": c.csrf()}, headers={"Origin": "https://evil.example"})
    check(st == 403, "POST with a foreign Origin rejected")
    st, _, _ = c.post("/admin/logout", {"csrf": c.csrf()}, headers={"Sec-Fetch-Site": "cross-site"})
    check(st == 403, "POST marked Sec-Fetch-Site: cross-site rejected")

    print("Texts:")
    csrf = c.csrf()
    st, _, _ = c.post("/admin/settings", {
        "csrf": csrf, "HER_NAME": "Lea <3", "YOUR_NAME": "Sam", "CANDLES": "07",
        "MESSAGE": "Zeile eins\r\nZeile \"zwei\"", "PS": "Ein P.S.", "LETTER": "Absatz eins.\n\nAbsatz zwei\nmit Umbruch.",
    })
    check(st == 303, "settings saved")
    st, html = c.dashboard()
    check(any(k == "ok" for k, _ in c.flashes(html)), f"success message shown {c.flashes(html)}")
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check("Alles Gute, <span class=\"nowrap\">Lea &lt;3!" in idx, "name HTML-escaped in the published page")
    check('data-candles="7"' in idx, "candles = 7")
    check("Zeile eins<br>Zeile &quot;zwei&quot;" in idx, "message newline -> <br>, quotes escaped")
    check("<p>Absatz eins.</p>" in idx and "Absatz zwei<br>mit Umbruch." in idx, "letter paragraphs published")
    check("Zeile eins\nZeile &quot;zwei&quot;" in html or "Zeile eins\nZeile &quot;zwei&quot;" in html.replace("\r", ""),
          "message shown with real newlines in the form")
    check(env_value(state, "CANDLES") == "7", "site.env updated in place")
    before = open(os.path.join(state, "site.env")).read()
    st, _, _ = c.post("/admin/settings", {"csrf": csrf, "HER_NAME": "", "YOUR_NAME": "Sam", "CANDLES": "99"})
    _, html = c.dashboard()
    check(any(k == "error" for k, _ in c.flashes(html)), "invalid values rejected with a message")
    check(open(os.path.join(state, "site.env")).read() == before, "site.env untouched after invalid input")
    check("# Copy to site.env" in before, "comments in site.env kept")

    print("Photo / signature:")
    png = subprocess.run(["convert", "-size", "300x200", "xc:#c08090", "png:-"], stdout=subprocess.PIPE, check=True).stdout
    jpg = subprocess.run(["convert", "-size", "200x80", "xc:white", "-fill", "black", "-draw", "line 10,40 190,40",
                          "jpg:-"], stdout=subprocess.PIPE, check=True).stdout
    st, _, _ = c.post("/admin/photo", {"csrf": csrf, "PHOTO_CAPTION": "Sommer 2025"}, {"file": ("bild.png", png)})
    check(st == 303 and os.path.exists(os.path.join(state, "photo.png")), "photo uploaded")
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check('class="photo"' in idx and "<figcaption>Sommer 2025</figcaption>" in idx, "photo + caption published")
    check(os.path.exists(os.path.join(web, secret, "photo.jpg")), "photo.jpg in web root")
    st, _, body = c.get("/admin/file/photo")
    check(st == 200 and body == png, "photo preview served to the admin")
    st, _, _ = c.post("/admin/photo", {"csrf": csrf, "PHOTO_CAPTION": ""}, {"file": ("x.heic", b"\x00\x00\x00 ftypheic" + b"0" * 50)})
    _, html = c.dashboard()
    check(any("HEIC" in t for k, t in c.flashes(html) if k == "error"), "non-image (HEIC) rejected")
    check(os.path.exists(os.path.join(state, "photo.png")), "old photo kept after a rejected upload")
    st, _, _ = c.post("/admin/signature", {"csrf": csrf}, {"file": ("sig.jpg", jpg)})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check('class="signature-img" src="signature.jpg' in idx, "signature published")
    st, _, _ = c.post("/admin/photo/delete", {"csrf": csrf})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check(not os.path.exists(os.path.join(state, "photo.png")) and 'class="photo"' not in idx, "photo removed")

    print("Designs:")
    st, h, data = c.get("/admin/design/download/default.zip")
    check(st == 200 and h.get("Content-Type") == "application/zip", "default design downloadable")
    names = zipfile.ZipFile(io.BytesIO(data)).namelist()
    check("index.html" in names and "DESIGNS.md" in names and "fonts/nunito-latin-600-normal.woff2" in names,
          "template zip has index.html, fonts and DESIGNS.md")

    def upload(zbytes, name="test.zip", activate="1"):
        c.post("/admin/design/upload", {"csrf": csrf, "activate": activate}, {"file": (name, zbytes)})
        return c.flashes(c.dashboard()[1])

    def rejected(fl, needle):
        return any(k == "error" and needle in t for k, t in fl)

    check(rejected(upload(b"not a zip"), "keine gültige Zip"), "non-zip rejected")
    check(rejected(upload(make_zip({"style.css": "a{}"})), "index.html fehlt"), "zip without index.html rejected")
    check(rejected(upload(make_zip({"index.html": "x", "../evil.js": "x"})), "Ungültiger Pfad"), "path traversal rejected")
    check(rejected(upload(make_zip({"index.html": "x", "run.sh": "x"})), "Dateityp nicht erlaubt"), "disallowed file type rejected")
    check(rejected(upload(make_zip({"index.html": "x", "mein bild.png": "x"})), "unerlaubten Zeichen"), "space in file name rejected")
    check(rejected(upload(make_zip({"index.html": "x", "design.json": '{"id": "default"}'})), "eingebauten"), "id 'default' reserved")
    check(rejected(upload(make_zip({"index.html": "x"}), "Sternenhimmel.zip"), "eingebauten"), "built-in id (from zip name) reserved")
    check(rejected(upload(make_zip({"index.html": "<p>__NOPE", "og.svg": "<svg"})), "Testbau"), "design that fails the test build rejected")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        info = zipfile.ZipInfo("index.html")
        zf.writestr(info, "x")
        link = zipfile.ZipInfo("link.css")
        link.external_attr = (0o120777 << 16)
        zf.writestr(link, "/etc/passwd")
    check(rejected(upload(buf.getvalue()), "Symlinks"), "symlink rejected")
    big = make_zip({"index.html": "x", "big.txt": b"0" * (21 * 1024 * 1024)})
    check(rejected(upload(big), "zu gross"), f"zip bomb / oversized member rejected ({len(big)} bytes compressed)")
    check(not [d for d in os.listdir(os.path.join(state, "designs"))], "no leftovers after rejected uploads")

    good = make_zip({
        "index.html": ('<!doctype html><html><head><meta charset="utf-8"><title>Neu</title>'
                       '<link rel="stylesheet" href="css/s.css?v=__VERSION__"></head>'
                       '<body data-candles="__CANDLES__"><h1>Hallo __HER_NAME__</h1>__PHOTO__<p>__MESSAGE__</p>'
                       '<div>__LETTER__</div><p>__SIGNATURE__</p><p__PS_HIDDEN__>__PS__</p>'
                       '<script>alert(1)</script></body></html>'),
        "css/s.css": "body{background:url(https://fonts.example/x.png)}",
        "favicon.svg": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>',
        "design.json": '{"id": "eigenes-design", "name": "Eigenes Design", "description": "Test", "icon_background": "#102040"}',
        "__MACOSX/._index.html": "junk",
        ".DS_Store": "junk",
    }, wrap="mein-design")
    fl = upload(good, "whatever.zip")
    check(any(k == "ok" and "eigenes-design" in t for k, t in fl), f"valid design uploaded + activated {fl}")
    check(any(k == "warn" and "Inline-<script>" in t for k, t in fl), "warning for inline script")
    check(any(k == "warn" and "externe" in t for k, t in fl), "warning for external CSS url")
    check(env_value(state, "DESIGN") == "eigenes-design", "DESIGN=eigenes-design in site.env")
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check("<h1>Hallo Lea &lt;3</h1>" in idx and "css/s.css?v=" in idx, "new design published with placeholders filled")
    check(os.path.exists(os.path.join(web, secret, "css", "s.css")), "subfolders copied")
    check(os.path.exists(os.path.join(web, secret, "apple-touch-icon.png")), "apple-touch-icon rendered from favicon.svg")
    check(not os.path.exists(os.path.join(web, secret, "design.json")), "design.json not published")
    check(not os.path.exists(os.path.join(state, "designs", "eigenes-design", "__MACOSX")), "__MACOSX skipped")
    st, html = c.dashboard()
    check("Eigenes Design" in html and '<span class="badge">aktiv</span>' in html, "design listed as active")

    fl = (c.post("/admin/design/delete", {"csrf": csrf, "id": "eigenes-design"}), c.flashes(c.dashboard()[1]))[1]
    check(any(k == "error" for k, _ in fl), "active design cannot be deleted")
    c.post("/admin/design/activate", {"csrf": csrf, "id": "default"})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check(env_value(state, "DESIGN") == "default" and 'id="envelope"' in idx, "switched back to the default design")
    c.post("/admin/design/delete", {"csrf": csrf, "id": "eigenes-design"})
    check(not os.path.exists(os.path.join(state, "designs", "eigenes-design")), "inactive design deleted")
    fl = (c.post("/admin/design/delete", {"csrf": csrf, "id": "default"}), c.flashes(c.dashboard()[1]))[1]
    check(any(k == "error" for k, _ in fl) and os.path.isdir(os.path.join(REPO, "site")), "default design cannot be deleted")
    st, _, _ = c.get("/admin/design/download/..%2F..%2Fetc.zip")
    check(st == 404, "download path traversal -> 404")

    print("Built-in designs / preview:")
    _, html = c.dashboard()
    for name in ("Klassisch", "Sternenhimmel", "Luftballons"):
        check(name in html, f"built-in design {name} listed")
    check(html.count('action="/admin/design/delete"') == 0, "no delete button for built-in designs")
    for did in ("sternenhimmel", "luftballons", "default"):
        st, h, _ = c.post("/admin/design/preview", {"csrf": csrf, "id": did})
        check(st == 303 and h.get("Location") == f"/admin/preview/{did}/", f"preview of {did} built, redirect to /admin/preview/{did}/")
        pidx = os.path.join(preview, did, "index.html")
        check(os.path.isfile(pidx) and "Lea &lt;3" in open(pidx, encoding="utf-8").read(), f"preview of {did} has the current texts")
        check(oct(os.stat(pidx).st_mode)[-3:] == "644" and oct(os.stat(os.path.join(preview, did)).st_mode)[-3:] == "755",
              f"preview of {did} readable by nginx")
        check(os.path.isfile(os.path.join(preview, did, "og.png")), f"preview of {did} has og.png")
    live_before = sorted(os.listdir(web))
    check(env_value(state, "DESIGN") == "default", "preview does not change the active design")
    st, _, _ = c.post("/admin/design/preview", {"csrf": csrf, "id": "../../etc"})
    check(st == 404, "preview of an unknown/invalid id -> 404")
    st, _, _ = c.post("/admin/design/delete", {"csrf": csrf, "id": "luftballons"})
    check(os.path.isdir(os.path.join(REPO, "designs", "luftballons")), "built-in design cannot be deleted")
    c.post("/admin/design/activate", {"csrf": csrf, "id": "luftballons"})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check(env_value(state, "DESIGN") == "luftballons" and 'id="balloons"' in idx, "built-in Luftballons activated and published")
    check(sorted(os.listdir(web)) == live_before, "web root still holds only the secret path")
    c.post("/admin/design/activate", {"csrf": csrf, "id": "default"})

    print("Cake styles / palettes:")
    opts = __import__("json").load(open(os.path.join(REPO, "site", "options.json"), encoding="utf-8"))
    check(len(opts["styles"]) >= 10 and len(opts["palettes"]) >= 15, f"{len(opts['styles'])} styles x {len(opts['palettes'])} palettes")
    _, html = c.dashboard()
    check('id="torte"' in html and 'id="gallery"' in html and html.count('<details class="g-group"') == 3,
          "Torte & Farben section with 3 collapsed gallery groups")
    check("<details class=\"g-group\" open" not in html, "gallery groups closed by default")
    for asset in ("options.js", "cake.js"):
        st, h, body = c.get(f"/admin/design-assets/{asset}")
        check(st == 200 and h.get("Content-Type", "").startswith("text/javascript") and len(body) > 1000, f"admin serves {asset}")
        st, _, _ = Client(base).get(f"/admin/design-assets/{asset}")
        check(st == 303, f"{asset} needs a login")
    st, _, body = c.get("/admin/static/gallery.js")
    check(st == 200 and b"BdayCake" in body, "gallery.js served")
    c.post("/admin/cake", {"csrf": csrf, "CAKE_STYLE": "drip", "PALETTE": "lavendel", "PALETTE_SCOPE": "cake"})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check('data-cake="drip" data-palette="lavendel" data-scope="cake"' in idx, "cake style/palette/scope published")
    check(os.path.isfile(os.path.join(web, secret, "options.js")) and os.path.isfile(os.path.join(web, secret, "cake.js")),
          "options.js + cake.js published")
    check((env_value(state, "CAKE_STYLE"), env_value(state, "PALETTE"), env_value(state, "PALETTE_SCOPE")) == ("drip", "lavendel", "cake"),
          "saved in site.env")
    before = open(os.path.join(state, "site.env")).read()
    c.post("/admin/cake", {"csrf": csrf, "CAKE_STYLE": "gibtsnicht", "PALETTE": "lavendel", "PALETTE_SCOPE": "page"})
    _, html = c.dashboard()
    check(any(k == "error" for k, _ in c.flashes(html)) and open(os.path.join(state, "site.env")).read() == before,
          "unknown style rejected, nothing saved")
    c.post("/admin/cake", {"csrf": csrf, "CAKE_STYLE": "drip", "PALETTE": "x\"><script>", "PALETTE_SCOPE": "page"})
    check(open(os.path.join(state, "site.env")).read() == before, "injection attempt in palette rejected")
    st, h, _ = c.post("/admin/cake/preview", {"csrf": csrf, "CAKE_STYLE": "schleife", "PALETTE": "schokolade", "PALETTE_SCOPE": "page"})
    pidx = os.path.join(preview, "default", "index.html")
    check(st == 303 and h.get("Location") == "/admin/preview/default/", "preview of an unsaved choice")
    check('data-cake="schleife" data-palette="schokolade" data-scope="page"' in open(pidx, encoding="utf-8").read(),
          "preview uses the unsaved choice")
    check("Lea &lt;3" in open(pidx, encoding="utf-8").read(), "preview has the saved texts")
    check(open(os.path.join(state, "site.env")).read() == before and env_value(state, "PALETTE") == "lavendel",
          "preview does not save anything")
    check(not [f for f in os.listdir(preview) if f.startswith(".")], "no temporary files left in the preview root")
    c.post("/admin/design/activate", {"csrf": csrf, "id": "luftballons"})
    _, html = c.dashboard()
    check('name="activate_default"' in html, "with another design active, the cake form offers to switch to Klassisch")
    c.post("/admin/cake", {"csrf": csrf, "CAKE_STYLE": "naked", "PALETTE": "erdbeere", "PALETTE_SCOPE": "page", "activate_default": "1"})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check(env_value(state, "DESIGN") == "default" and 'data-cake="naked"' in idx, "saving the cake switches back to Klassisch")

    print("Decoration / own colours:")
    _, html = c.dashboard()
    check(html.count('name="decor_') - 1 == len(opts["decor"]) and html.count('type="color"') == len(opts["colors"]),
          f"{len(opts['decor'])} decoration switches and {len(opts['colors'])} colour pickers")
    check('id="own-colors">' in html, "own colours collapsed while none are set")
    form = {"csrf": csrf, "CAKE_STYLE": "klassisch", "PALETTE": "salbei", "PALETTE_SCOPE": "page", "decor_form": "1",
            "decor_sprinkles": "1", "decor_gold": "1", "decor_confetti": "1",
            "use_top": "1", "color_top": "#123ABC", "color_bottom": "#ffffff", "use_bg": "1", "color_bg": "#fae0aa"}
    c.post("/admin/cake", form)
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check('data-hide="flowers,letterflower"' in idx, "unticked flowers + letter flower hidden on the page")
    check('data-colors="bg=#fae0aa;top=#123abc"' in idx or 'data-colors="top=#123abc;bg=#fae0aa"' in idx,
          "only ticked own colours published (lower-cased)")
    check(env_value(state, "HIDE_DECOR") == "flowers,letterflower" and "top=#123abc" in (env_value(state, "CUSTOM_COLORS") or ""),
          "saved as HIDE_DECOR / CUSTOM_COLORS")
    _, html = c.dashboard()
    check(re.search(r'name="decor_flowers" value="1">', html) is not None and 'name="decor_sprinkles" value="1" checked' in html,
          "form shows the decoration state")
    check('id="use_top" checked' in html and 'name="color_top" value="#123abc"' in html, "form shows the own colour, ticked")
    check(re.search(r'name="color_drip" value="#[0-9a-f]{6}"', html) is not None, "unticked pickers start at the palette colour")
    before = open(os.path.join(state, "site.env")).read()
    c.post("/admin/cake", dict(form, color_top="red"))
    check(open(os.path.join(state, "site.env")).read() == before, "invalid colour rejected")
    c.post("/admin/cake", dict(form, color_top='#123456";x'))
    check(open(os.path.join(state, "site.env")).read() == before, "injection attempt in a colour rejected")
    c.post("/admin/cake", {"csrf": csrf, "CAKE_STYLE": "klassisch", "PALETTE": "salbei", "PALETTE_SCOPE": "page"})
    check(env_value(state, "HIDE_DECOR") == "" and env_value(state, "CUSTOM_COLORS") == "",
          "a form without the new fields keeps everything on and no own colours")
    st, _, _ = c.post("/admin/cake/preview", form)
    pidx = open(os.path.join(preview, "default", "index.html"), encoding="utf-8").read()
    check('data-hide="flowers,letterflower"' in pidx and env_value(state, "HIDE_DECOR") == "", "preview of decoration/colours without saving")

    print("Painted cakes (editor):")
    st, _, body = c.get("/admin/editor/")
    html = body.decode()
    check(st == 200 and 'id="editor"' in html and "/admin/static/editor.js" in html and 'data-csrf="' in html, "editor page served")
    st, _, js = c.get("/admin/static/editor.js")
    check(st == 200 and b"BdayCake" in js, "editor.js served")
    st, h, font = c.get("/admin/design-assets/fonts/dancing-script-latin-500-normal.woff2")
    check(st == 200 and h.get("Content-Type") == "font/woff2" and len(font) > 1000, "editor fonts served")
    st, _, _ = c.get("/admin/design-assets/fonts/..%2Fsite.env")
    check(st == 404, "font path traversal -> 404")
    anon = Client(base)
    check(anon.get("/admin/editor/")[0] == 303, "editor needs a login")
    st, j = anon.post_json("/admin/api/cakes/save", {"cake": {}}, csrf="x")
    check(st == 401 and j.get("ok") is False, "API save without session -> 401")
    st, j = c.post_json("/admin/api/cakes/save", {"cake": {}})
    check(st == 403, "API save without CSRF header -> 403")
    cake = {
        "name": "Mias Torte", "style": "klassisch", "palette": "lavendel", "scope": "page", "hide": ["confetti", "nope"],
        "fills": {"tier2": "#1D3557", "flowers#0.3": "#ffd166", "sprinkles": "#ef476f", "candles#2": "#ff006e"},
        "page": {"bg": "#fde2e4"},
        "items": [
            {"t": "sticker", "k": "heart", "x": 205.04, "y": 240, "s": 1.2, "r": -10, "c": "#e05a7a", "evil": "<script>"},
            {"t": "text", "text": "Mia\u2028 30", "x": 160, "y": 262, "s": 22, "r": 0, "c": "#ffffff", "f": "script", "o": "#8c4a58"},
            {"t": "stroke", "p": [70, 300, 100, 290, 140, 300], "w": 3, "c": "#ffd166"},
        ],
    }
    st, j = c.post_json("/admin/api/cakes/save", {"cake": cake}, csrf=csrf)
    check(st == 200 and j.get("ok") and j.get("id") == "mias-torte", f"painted cake saved as mias-torte ({j})")
    saved_file = os.path.join(state, "cakes", "mias-torte.json")
    check(os.path.isfile(saved_file), "cake file written")
    st, _, body = c.get("/admin/api/cakes/mias-torte")
    got = json.loads(body)["cake"]
    check(got["fills"]["tier2"] == "#1d3557" and got["hide"] == ["confetti"], "colours normalised, unknown decor dropped")
    check("evil" not in got["items"][0] and got["items"][0]["x"] == 205.0, "unknown item fields dropped, numbers rounded")
    check(got["items"][1]["text"] == "Mia  30", "line separators removed from text")
    bad_cases = {
        "unknown part": {**cake, "fills": {"evil": "#ffffff"}},
        "bad colour": {**cake, "fills": {"tier1": "red"}},
        "bad page colour key": {**cake, "page": {"script": "#ffffff"}},
        "unknown sticker": {**cake, "items": [{"t": "sticker", "k": "bomb", "x": 1, "y": 1, "c": "#ffffff"}]},
        "string number": {**cake, "items": [{"t": "sticker", "k": "heart", "x": "1e9", "y": 1, "c": "#ffffff"}]},
        "empty text": {**cake, "items": [{"t": "text", "text": "\u2028 ", "x": 1, "y": 1, "f": "script", "c": "#ffffff"}]},
        "unknown font": {**cake, "items": [{"t": "text", "text": "x", "x": 1, "y": 1, "f": "comic", "c": "#ffffff"}]},
        "too many items": {**cake, "items": [{"t": "sticker", "k": "heart", "x": 1, "y": 1, "c": "#ffffff"}] * 151},
        "stroke too long": {**cake, "items": [{"t": "stroke", "p": [1] * 2402, "w": 3, "c": "#ffffff"}]},
        "odd stroke": {**cake, "items": [{"t": "stroke", "p": [1, 2, 3], "w": 3, "c": "#ffffff"}]},
        "unknown style": {**cake, "style": "../../etc"},
        "no name": {**cake, "name": "  "},
        "not a dict": [1, 2, 3],
    }
    for label, bad in bad_cases.items():
        st, j = c.post_json("/admin/api/cakes/save", {"cake": bad}, csrf=csrf)
        check(st == 400 and j.get("ok") is False, f"rejected: {label}")
    st, j = c.post_json("/admin/api/cakes/save", None, csrf=csrf, raw=b"{not json")
    check(st == 400, "invalid JSON body -> 400")
    check(sorted(os.listdir(os.path.join(state, "cakes"))) == ["mias-torte.json"], "no files from rejected saves")
    st, j = c.post_json("/admin/api/cakes/save", {"cake": cake, "id": "mias-torte", "copy": True}, csrf=csrf)
    check(j.get("ok") and j.get("id") == "mias-torte-2", "save as copy -> mias-torte-2")

    st, j = c.post_json("/admin/api/cakes/mias-torte/live", {}, csrf=csrf)
    check(st == 200 and j.get("ok"), f"painted cake put live ({j.get('message')})")
    check(env_value(state, "CAKE_CUSTOM") == "mias-torte" and env_value(state, "DESIGN") == "default", "site.env: CAKE_CUSTOM + DESIGN")
    cj = open(os.path.join(web, secret, "custom.js"), encoding="utf-8").read()
    check(cj.startswith("window.BDAY_CUSTOM = {") and "Mias Torte" in cj and "<script>" not in cj, "custom.js published with the cake")
    st, j = c.post_json("/admin/api/cakes/save", {"cake": {**cake, "name": "Mias Torte v2"}, "id": "mias-torte"}, csrf=csrf)
    check(j.get("ok") and "veröffentlicht" in j.get("message", ""), "saving the live cake republishes it")
    check("Mias Torte v2" in open(os.path.join(web, secret, "custom.js"), encoding="utf-8").read(), "live custom.js updated")
    _, html = c.dashboard()
    check('id="eigene-torten"' in html and html.count('class="ct-thumb"') == 2, "dashboard lists both painted cakes")
    check("Gerade ist deine gemalte Torte" in html, "Torte & Farben says a painted cake is live")
    c.post("/admin/cakes/delete", {"csrf": csrf, "id": "mias-torte"})
    check(os.path.isfile(saved_file), "the live cake cannot be deleted")
    c.post("/admin/cakes/delete", {"csrf": csrf, "id": "mias-torte-2"})
    check(not os.path.exists(os.path.join(state, "cakes", "mias-torte-2.json")), "other cake deleted")

    before = open(os.path.join(state, "site.env")).read()
    st, h, _ = c.post("/admin/cakes/preview", {"csrf": csrf, "cake": json.dumps({**cake, "name": "Ungespeichert"})})
    pjs = open(os.path.join(preview, "default", "custom.js"), encoding="utf-8").read()
    check(st == 303 and h.get("Location") == "/admin/preview/default/" and "Ungespeichert" in pjs, "preview of an unsaved painted cake")
    check(open(os.path.join(state, "site.env")).read() == before, "preview saved nothing")
    st, _, body = c.post("/admin/cakes/preview", {"csrf": csrf, "cake": "{\"name\": 1}"})
    check(st == 400, "preview of an invalid cake -> 400")

    c.post("/admin/cake", {"csrf": csrf, "CAKE_STYLE": "drip", "PALETTE": "minze", "PALETTE_SCOPE": "page"})
    check(env_value(state, "CAKE_CUSTOM") == "" and
          open(os.path.join(web, secret, "custom.js"), encoding="utf-8").read().strip() == "window.BDAY_CUSTOM = null;",
          "Torte & Farben switches back to a style (custom.js = null)")
    c.post("/admin/cakes/live", {"csrf": csrf, "id": "mias-torte"})
    check(env_value(state, "CAKE_CUSTOM") == "mias-torte", "dashboard 'Live schalten' works")
    c.post("/admin/cake", {"csrf": csrf, "CAKE_STYLE": "klassisch", "PALETTE": "salbei", "PALETTE_SCOPE": "page"})

    print("Anonymous request bodies:")
    st, _, _ = Client(base).req("POST", "/admin/login", b"a=&" * 7000, "application/x-www-form-urlencoded")
    check(st == 413, "login body over 16 KB refused before parsing")
    st, _, _ = Client(base).req("POST", "/admin/design/upload", b"a=&" * 100000, "application/x-www-form-urlencoded")
    check(st == 303, "anonymous POST to a protected route is redirected without parsing")

    print("Link / domain:")
    c.post("/admin/link", {"csrf": csrf})
    check(env_value(state, "SECRET") == secret, "new link needs the confirmation checkbox")
    c.post("/admin/link", {"csrf": csrf, "confirm": "1"})
    new = env_value(state, "SECRET")
    check(new != secret and re.fullmatch(r"[A-Za-z0-9]{24}", new or "") is not None, "new secret generated")
    check(sorted(os.listdir(web)) == [new], "old secret path removed from the web root")
    c.post("/admin/server", {"csrf": csrf, "DOMAIN": "https://Neu.Example.ch/"})
    check(env_value(state, "DOMAIN") == "neu.example.ch", "domain normalised and saved")
    idx = open(os.path.join(web, new, "index.html"), encoding="utf-8").read()
    check(f"https://neu.example.ch/{new}/og.png" in idx, "og:image uses the new domain and link")

    print("Password change / throttling:")
    c.post("/admin/password", {"csrf": csrf, "current": "falsch-falsch", "password": "neues-passwort", "password2": "neues-passwort"})
    _, html = c.dashboard()
    check(any(k == "error" for k, _ in c.flashes(html)), "password change needs the current password")
    c.post("/admin/password", {"csrf": csrf, "current": "geheim-geheim", "password": "neues-passwort", "password2": "neues-passwort"})
    _, html = c.dashboard()
    check("Speichern &amp; veröffentlichen" in html, "own session survives the password change")
    _, html = other.dashboard()
    check("Anmelden" in html, "other sessions logged out after the password change")
    third = Client(base)
    st, _, _ = third.post("/admin/login", {"password": "neues-passwort"})
    check(st == 303, "login with the new password")
    attacker = Client(base)
    codes = [attacker.post("/admin/login", {"password": f"rate-{i}-xxxx"}, headers={"X-Real-IP": "203.0.113.9"})[0]
             for i in range(7)]
    check(codes[:4].count(403) == 4 and codes[-1] == 429, f"login throttled after 5 failures per IP ({codes})")
    st, _, _ = attacker.post("/admin/login", {"password": "neues-passwort"}, headers={"X-Real-IP": "203.0.113.9"})
    check(st == 429, "even the right password is refused while throttled")
    st, _, _ = Client(base).post("/admin/login", {"password": "neues-passwort"}, headers={"X-Real-IP": "198.51.100.7"})
    check(st == 303, "other IPs can still log in")

    st, _, _ = c.post("/admin/logout", {"csrf": csrf})
    _, html = c.dashboard()
    check("Anmelden" in html, "logout works")


if __name__ == "__main__":
    main()
