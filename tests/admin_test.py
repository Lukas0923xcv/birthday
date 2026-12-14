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
            for k, (fn, data) in (files.items() if isinstance(files, dict) else files):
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

    def dashboard(self, tab=None):
        st, _, body = self.get("/admin/" if tab is None else f"/admin/?tab={tab}")
        return st, body.decode()

    def dashboard_all(self):
        """All tabs of the console in one string (flash messages come with the first)."""
        st, html = self.dashboard()
        for tab in ("texte", "medien", "torte", "design", "extras", "system"):
            html += self.dashboard(tab)[1]
        return st, html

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
    st, html = c.dashboard_all()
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
    st, html = c.dashboard_all()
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
    cookie = [ck for ck in other.jar if ck.name == "bday_admin"][0]
    check(cookie.path == "/admin/" and cookie.has_nonstandard_attr("HttpOnly"), "cookie path /admin/, HttpOnly")
    dev = [ck for ck in other.jar if ck.name == "bday_dev"]
    check(len(dev) == 1 and dev[0].path == "/" and dev[0].has_nonstandard_attr("HttpOnly")
          and dev[0].expires and dev[0].expires > time.time() + 300 * 86400, "known-device cookie set (path /, long-lived)")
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
    st, html = c.dashboard_all()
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
    _, html = c.dashboard_all()
    check(any(k == "error" for k, _ in c.flashes(html)), "invalid values rejected with a message")
    check(open(os.path.join(state, "site.env")).read() == before, "site.env untouched after invalid input")
    check("# Copy to site.env" in before, "comments in site.env kept")

    print("Photos / signature:")
    png = subprocess.run(["convert", "-size", "300x200", "xc:#c08090", "png:-"], stdout=subprocess.PIPE, check=True).stdout
    jpg = subprocess.run(["convert", "-size", "200x80", "xc:white", "-fill", "black", "-draw", "line 10,40 190,40",
                          "jpg:-"], stdout=subprocess.PIPE, check=True).stdout
    # A JPEG with an EXIF block (like a phone photo with GPS data).
    tiff = b"II*\x00\x08\x00\x00\x00\x00\x00\x00\x00\x00\x00"
    app1 = b"Exif\x00\x00" + tiff
    exif_jpg = jpg[:2] + b"\xff\xe1" + (len(app1) + 2).to_bytes(2, "big") + app1 + jpg[2:]
    st, _, _ = c.post("/admin/photos/add", {"csrf": csrf}, [("file", ("bild.png", png)), ("file", ("handy.jpg", exif_jpg))])
    photos = json.load(open(os.path.join(state, "photos", "photos.json")))["items"]
    check(st == 303 and len(photos) == 2, f"two photos uploaded at once ({len(photos)})")
    stored = [open(os.path.join(state, "photos", p["id"] + ".jpg"), "rb").read() for p in photos]
    check(all(b[:3] == b"\xff\xd8\xff" and b"Exif" not in b for b in stored), "stored as JPEG without EXIF")
    check(photos[0]["w"] == 300 and photos[0]["h"] == 200, "photo size recorded")
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check('class="bday-photos" data-count="2"' in idx and idx.count('class="bday-slide"') == 2, "two photos become a slideshow")
    check(all(os.path.exists(os.path.join(web, secret, "photos", p["id"] + ".jpg")) for p in photos), "photos published")
    check('<link rel="stylesheet" href="extras.css?v=' in idx and '<script src="extras.js?v=' in idx
          and os.path.exists(os.path.join(web, secret, "extras.js")), "extras (slideshow script) added to the page")
    check(b"Exif" not in open(os.path.join(web, secret, "photos", photos[1]["id"] + ".jpg"), "rb").read(),
          "published photo has no EXIF")
    st, _, body = c.get(f"/admin/file/photos/{photos[0]['id']}.jpg")
    check(st == 200 and body == stored[0], "photo preview served to the admin")
    ids = [p["id"] for p in photos]
    st, _, _ = c.post("/admin/photos", {"csrf": csrf, f"cap_{ids[0]}": "Sommer <2025>", f"cap_{ids[1]}": "Am See",
                                        "PHOTO_AUTOPLAY": "on", "action": f"down:{ids[0]}"})
    photos = json.load(open(os.path.join(state, "photos", "photos.json")))["items"]
    check([p["id"] for p in photos] == ids[::-1], "photo moved back")
    check([p["caption"] for p in photos] == ["Am See", "Sommer <2025>"], "captions saved with the move")
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check("<figcaption>Sommer &lt;2025&gt;</figcaption>" in idx, "caption escaped on the page")
    cfgjs = open(os.path.join(web, secret, "extras-config.js"), encoding="utf-8").read()
    check('"autoplay": true' in cfgjs, "slideshow autoplay switched on")
    st, _, _ = c.post("/admin/photos/add", {"csrf": csrf}, {"file": ("x.heic", b"\x00\x00\x00 ftypheic" + b"0" * 50)})
    _, html = c.dashboard()
    check(any("HEIC" in t for k, t in c.flashes(html) if k == "error"), "non-image (HEIC) rejected")
    check(len(json.load(open(os.path.join(state, "photos", "photos.json")))["items"]) == 2, "photos kept after a rejected upload")
    st, _, _ = c.post("/admin/photos", {"csrf": csrf, "action": f"delete:{ids[1]}"})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check('class="bday-photos"' not in idx and idx.count('class="photo"') == 1, "one photo left: a polaroid again")
    check(not os.path.exists(os.path.join(state, "photos", ids[1] + ".jpg")), "deleted photo file removed")
    check("extras.js" not in idx, "no extras on the page when none is in use")
    st, _, _ = c.post("/admin/signature", {"csrf": csrf}, {"file": ("sig.jpg", exif_jpg)})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check('class="signature-img" src="signature.jpg' in idx, "signature published")
    check(b"Exif" not in open(os.path.join(web, secret, "signature.jpg"), "rb").read(), "published signature has no EXIF")
    st, _, _ = c.post("/admin/photos", {"csrf": csrf, "action": f"delete:{ids[0]}"})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check('class="photo"' not in idx, "last photo removed")
    # Two tabs uploading at the same time: neither upload may drop the other's photos.
    import concurrent.futures
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        list(pool.map(lambda i: c.post("/admin/photos/add", {"csrf": csrf}, {"file": (f"p{i}.png", png)}), range(3)))
    photos = json.load(open(os.path.join(state, "photos", "photos.json")))["items"]
    check(len(photos) == 3 and all(os.path.exists(os.path.join(state, "photos", p["id"] + ".jpg")) for p in photos),
          f"parallel uploads keep each other's photos ({len(photos)} of 3)")
    for p in photos:
        c.post("/admin/photos", {"csrf": csrf, "action": f"delete:{p['id']}"})
    check(json.load(open(os.path.join(state, "photos", "photos.json")))["items"] == [], "parallel test photos removed again")

    print("Designs:")
    st, h, data = c.get("/admin/design/download/default.zip")
    check(st == 200 and h.get("Content-Type") == "application/zip", "default design downloadable")
    names = zipfile.ZipFile(io.BytesIO(data)).namelist()
    check("index.html" in names and "DESIGNS.md" in names and "fonts/nunito-latin-600-normal.woff2" in names,
          "template zip has index.html, fonts and DESIGNS.md")

    def upload(zbytes, name="test.zip", activate="1"):
        c.post("/admin/design/upload", {"csrf": csrf, "activate": activate}, {"file": (name, zbytes)})
        return c.flashes(c.dashboard_all()[1])

    def rejected(fl, needle):
        return any(k == "error" and needle in t for k, t in fl)

    check(rejected(upload(b"not a zip"), "keine gültige Zip"), "non-zip rejected")
    check(rejected(upload(make_zip({"style.css": "a{}"})), "index.html fehlt"), "zip without index.html rejected")
    check(rejected(upload(make_zip({"index.html": "x", "../evil.js": "x"})), "Ungültiger Pfad"), "path traversal rejected")
    check(rejected(upload(make_zip({"index.html": "x", "run.sh": "x"})), "Dateityp nicht erlaubt"), "disallowed file type rejected")
    check(rejected(upload(make_zip({"index.html": "x", "mein bild.png": "x"})), "unerlaubten Zeichen"), "space in file name rejected")
    check(rejected(upload(make_zip({"index.html": "x", "design.json": '{"id": "default"}'})), "eingebauten"), "id 'default' reserved")
    check(rejected(upload(make_zip({"index.html": "x"}), "Default.zip"), "eingebauten"), "built-in id (from zip name) reserved")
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
    st, html = c.dashboard_all()
    check("Eigenes Design" in html and '<span class="badge">aktiv</span>' in html, "design listed as active")

    fl = (c.post("/admin/design/delete", {"csrf": csrf, "id": "eigenes-design"}), c.flashes(c.dashboard_all()[1]))[1]
    check(any(k == "error" for k, _ in fl), "active design cannot be deleted")
    c.post("/admin/design/activate", {"csrf": csrf, "id": "default"})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check(env_value(state, "DESIGN") == "default" and 'id="envelope"' in idx, "switched back to the default design")
    c.post("/admin/design/delete", {"csrf": csrf, "id": "eigenes-design"})
    check(not os.path.exists(os.path.join(state, "designs", "eigenes-design")), "inactive design deleted")
    fl = (c.post("/admin/design/delete", {"csrf": csrf, "id": "default"}), c.flashes(c.dashboard_all()[1]))[1]
    check(any(k == "error" for k, _ in fl) and os.path.isdir(os.path.join(REPO, "site")), "default design cannot be deleted")
    st, _, _ = c.get("/admin/design/download/..%2F..%2Fetc.zip")
    check(st == 404, "download path traversal -> 404")

    print("Built-in design / preview:")
    _, html = c.dashboard_all()
    check("Klassisch" in html and html.count('class="design') >= 1, "built-in design Klassisch listed")
    check(html.count('action="/admin/design/delete"') == 0, "no delete button for the built-in design")
    # a second (uploaded) design with its own page texts, used below
    zweites = make_zip({
        "index.html": '<!doctype html><html lang="__LANG__"><head><title>__T_HELLO__ __HER_NAME__</title></head>'
                      '<body id="zweites"><p>__T_HELLO__</p>__PHOTO__</body></html>',
        "texts.json": json.dumps({"languages": ["de", "en"], "texts": [{"id": "hello", "label": "Gruss", "de": "Hallo", "en": "Hello"}]}),
        "design.json": json.dumps({"id": "zweites", "name": "Zweites Design"})})
    st, _, _ = c.post("/admin/design/upload", {"csrf": csrf}, {"file": ("zweites.zip", zweites)})
    check(os.path.isfile(os.path.join(state, "designs", "zweites", "index.html")), "second design uploaded")
    for did in ("zweites", "default"):
        st, h, _ = c.post("/admin/design/preview", {"csrf": csrf, "id": did})
        check(st == 303 and h.get("Location") == f"/admin/preview/{did}/", f"preview of {did} built, redirect to /admin/preview/{did}/")
        pidx = os.path.join(preview, did, "index.html")
        check(os.path.isfile(pidx) and "Lea &lt;3" in open(pidx, encoding="utf-8").read(), f"preview of {did} has the current texts")
        check(oct(os.stat(pidx).st_mode)[-3:] == "644" and oct(os.stat(os.path.join(preview, did)).st_mode)[-3:] == "755",
              f"preview of {did} readable by nginx")
        if did == "default":
            check(os.path.isfile(os.path.join(preview, did, "og.png")), f"preview of {did} has og.png")
    live_before = sorted(os.listdir(web))
    check(env_value(state, "DESIGN") == "default", "preview does not change the active design")
    st, _, _ = c.post("/admin/design/preview", {"csrf": csrf, "id": "../../etc"})
    check(st == 404, "preview of an unknown/invalid id -> 404")
    st, _, _ = c.post("/admin/design/delete", {"csrf": csrf, "id": "default"})
    check(os.path.isfile(os.path.join(REPO, "site", "index.html")), "built-in design cannot be deleted")
    c.post("/admin/design/activate", {"csrf": csrf, "id": "zweites"})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check(env_value(state, "DESIGN") == "zweites" and 'id="zweites"' in idx and "<p>Hallo</p>" in idx,
          "uploaded design activated and published with its texts")
    check(sorted(os.listdir(web)) == live_before, "web root still holds only the secret path")
    c.post("/admin/design/activate", {"csrf": csrf, "id": "default"})

    print("Cake styles / palettes:")
    opts = __import__("json").load(open(os.path.join(REPO, "site", "options.json"), encoding="utf-8"))
    check(len(opts["styles"]) >= 10 and len(opts["palettes"]) >= 15, f"{len(opts['styles'])} styles x {len(opts['palettes'])} palettes")
    _, html = c.dashboard_all()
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
    _, html = c.dashboard_all()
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
    c.post("/admin/design/activate", {"csrf": csrf, "id": "zweites"})
    _, html = c.dashboard_all()
    check('name="activate_default"' in html, "with another design active, the cake form offers to switch to Klassisch")
    c.post("/admin/cake", {"csrf": csrf, "CAKE_STYLE": "naked", "PALETTE": "erdbeere", "PALETTE_SCOPE": "page", "activate_default": "1"})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check(env_value(state, "DESIGN") == "default" and 'data-cake="naked"' in idx, "saving the cake switches back to Klassisch")

    print("Decoration / own colours:")
    _, html = c.dashboard_all()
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
    _, html = c.dashboard_all()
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
    _, html = c.dashboard_all()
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

    secret = new

    print("Music:")
    mp3 = b"ID3\x04\x00\x00\x00\x00\x00\x00" + b"\xff\xfb\x90\x00" + b"\x00" * 4000
    st, _, _ = c.post("/admin/music", {"csrf": csrf, "MUSIC": "on"}, {"file": ("lied.mp3", mp3)})
    check(st == 303 and os.path.exists(os.path.join(state, "music.mp3")), "music uploaded")
    check(open(os.path.join(web, secret, "music.mp3"), "rb").read() == mp3, "music published")
    cfgjs = open(os.path.join(web, secret, "extras-config.js"), encoding="utf-8").read()
    check('"music": "music.mp3?v=' in cfgjs, "page knows the music")
    st, h, body = c.get("/admin/file/music")
    check(st == 200 and h.get("Content-Type") == "audio/mpeg" and body == mp3, "music playable in the console")
    c.post("/admin/music", {"csrf": csrf})
    check(env_value(state, "MUSIC") == "off" and not os.path.exists(os.path.join(web, secret, "music.mp3")),
          "music switched off: not on the page")
    c.post("/admin/music", {"csrf": csrf, "MUSIC": "on"}, {"file": ("x.wav", b"RIFF0000WAVEfmt " + b"0" * 100)})
    _, html = c.dashboard()
    check(any("MP3" in t for k, t in c.flashes(html) if k == "error"), "other audio formats rejected")
    c.post("/admin/music/delete", {"csrf": csrf})
    check(not os.path.exists(os.path.join(state, "music.mp3")), "music deleted")

    print("Countdown:")
    st, _, _ = c.post("/admin/reveal", {"csrf": csrf, "enabled": "1", "REVEAL_LOCAL": "2099-12-24T00:00",
                                        "TIMEZONE": "Europe/Zurich", "REVEAL_TEXT": "Bald, {name}!"})
    check(env_value(state, "REVEAL_AT") == "2099-12-24T00:00+01:00", f"time stored with offset ({env_value(state, 'REVEAL_AT')})")
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    head = idx.split("</head>")[0]
    check('<script src="extras-config.js?v=' in head and "extras.css" in head, "countdown config loads in <head>")
    cfgjs = open(os.path.join(web, secret, "extras-config.js"), encoding="utf-8").read()
    check('"reveal": "2099-12-24T00:00+01:00"' in cfgjs and "Bald, {name}!" in cfgjs and "bday-locked" in cfgjs,
          "countdown in the page config")
    _, html = c.dashboard("extras")
    check('value="2099-12-24T00:00"' in html and "verdeckt bis" in html, "console shows the countdown")
    c.post("/admin/reveal", {"csrf": csrf, "REVEAL_LOCAL": "2099-12-24T00:00", "TIMEZONE": "Europe/Zurich"})
    check(env_value(state, "REVEAL_AT") == "", "countdown switched off")
    c.post("/admin/reveal", {"csrf": csrf, "enabled": "1", "REVEAL_LOCAL": "morgen", "TIMEZONE": "Europe/Zurich"})
    _, html = c.dashboard()
    check(any(k == "error" for k, _ in c.flashes(html)) and env_value(state, "REVEAL_AT") == "", "invalid date rejected")
    c.post("/admin/reveal", {"csrf": csrf, "enabled": "1", "REVEAL_LOCAL": "2099-01-01T00:00", "TIMEZONE": "Mars/Base"})
    _, html = c.dashboard()
    check(any("Zeitzone" in t for k, t in c.flashes(html) if k == "error"), "unknown time zone rejected")

    print("Visits:")
    beacon = Client(base)
    ua = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"}
    st, _, _ = beacon.req("GET", f"/admin/_seen?s={secret}&e=open", headers=ua)
    check(st == 204 and not os.path.exists(os.path.join(state, "admin", "visits.json")), "visits not recorded while off")
    c.post("/admin/notify", {"csrf": csrf, "NOTIFY": "on", "NOTIFY_URL": "http://ntfy.sh/x"})
    check(env_value(state, "NOTIFY") in ("", None, "off"), "push address must be https://")
    c.post("/admin/notify", {"csrf": csrf, "NOTIFY": "on", "NOTIFY_URL": ""})
    check(env_value(state, "NOTIFY") == "on", "visits switched on")
    check('"notify": true' in open(os.path.join(web, secret, "extras-config.js"), encoding="utf-8").read(), "page sends visits")
    beacon.req("GET", f"/admin/_seen?s={secret}&e=open", headers=ua)
    beacon.req("GET", f"/admin/_seen?s={secret}&e=open", headers=ua)
    beacon.req("GET", f"/admin/_seen?s={secret}&e=letter", headers=ua)
    beacon.req("GET", "/admin/_seen?s=WrongSecretWrongSecret&e=wish", headers=ua)
    beacon.req("GET", f"/admin/_seen?s={secret}&e=bogus", headers=ua)
    c.req("GET", f"/admin/_seen?s={secret}&e=wish", headers=ua)   # the admin's own browser
    visits = json.load(open(os.path.join(state, "admin", "visits.json")))
    check([v["e"] for v in visits] == ["open", "letter"] and visits[0]["d"] == "iPhone",
          f"visits recorded once, wrong secret / own browser ignored ({[v['e'] for v in visits]})")
    _, html = c.dashboard()
    check("Brief geöffnet" in html and "iPhone" in html, "overview lists the visits")
    c.post("/admin/visits/clear", {"csrf": csrf})
    check(not os.path.exists(os.path.join(state, "admin", "visits.json")), "visits cleared")
    c.post("/admin/notify", {"csrf": csrf})
    check(env_value(state, "NOTIFY") == "off", "visits switched off again")
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check("extras.js" not in idx, "no extras left on the page")

    print("Line separators / encodings:")
    c.post("/admin/settings", {"csrf": csrf, "HER_NAME": "Lea ", "YOUR_NAME": "Sam", "CANDLES": "7",
                               "MESSAGE": "erste Zeile zweite Zeile", "PS": "P\u0085S", "LETTER": "A B"})
    raw = open(os.path.join(state, "site.env"), encoding="utf-8").read()
    check(not any(ch in raw for ch in "  \u0085"), "no line separators reach site.env")
    check(env_value(state, "MESSAGE") == "erste Zeile\\nzweite Zeile" and env_value(state, "HER_NAME") == "Lea",
          "separators become line breaks / are dropped")
    c.post("/admin/server", {"csrf": csrf, "DOMAIN": "geburtstag.example.com"})
    _, html = c.dashboard()
    check(any(k == "ok" for k, _ in c.flashes(html)), "later saves keep working")
    with open(os.path.join(state, "letter.txt"), "wb") as f:
        f.write("Liebe Grüsse".encode("cp1252"))
    st, html = c.dashboard()
    check(st == 200 and "Windows-1252" in html, "letter in Windows-1252: console works and says so")
    _, html = c.dashboard("texte")
    check("Liebe Grüsse" in html, "letter shown correctly")
    c.post("/admin/settings", {"csrf": csrf, "HER_NAME": "Lea", "YOUR_NAME": "Sam", "CANDLES": "7",
                               "MESSAGE": "Hallo", "PS": "", "LETTER": "Liebe Grüsse"})
    check(open(os.path.join(state, "letter.txt"), encoding="utf-8").read().strip() == "Liebe Grüsse", "saving repairs it")
    _, html = c.dashboard()
    check("Windows-1252" not in html, "warning gone after saving")

    print("Page texts:")
    _, html = c.dashboard("texte")
    check("Seitentexte" in html and 'name="t_envelope_hint"' in html and 'placeholder="Tippe, um ihn zu öffnen"' in html,
          "page texts of the active design listed with the default as placeholder")
    st, _, _ = c.post("/admin/texts", {"csrf": csrf, "design": "default", "PAGE_LANG": "de", "action": "save",
                                       "t_envelope_hint": "Mach auf, {name} <3", "t_wish_open": "Wünsch dir etwas",
                                       "t_title": "Zeile 1\r\nZeile 2"})
    over = json.load(open(os.path.join(state, "texts", "default.json")))
    check(over == {"envelope_hint": "Mach auf, {name} <3", "title": "Zeile 1\nZeile 2"},
          f"only changed texts stored ({over})")
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check("Mach auf, Lea &lt;3" in idx and "Zeile 1<br>Zeile 2" in idx, "own texts published ({name} filled in, escaped)")
    check('data-kickers="off"' in idx and env_value(state, "KICKERS") == "off", "lines above the headings off by default")
    check('name="KICKERS"' in html and 'name="KICKERS" value="on" checked' not in html, "kicker switch shown, unticked")
    check('data-wish="off"' in idx and env_value(state, "WISH") == "off", "wish candle off by default")
    check('name="WISH"' in html and 'name="WISH" value="on" checked' not in html, "wish switch shown, unticked")
    check(not os.path.exists(os.path.join(web, secret, "texts.json")), "texts.json itself is not published")
    st, h, _ = c.post("/admin/texts", {"csrf": csrf, "design": "default", "PAGE_LANG": "en", "action": "preview",
                                       "t_envelope_hint": "Preview only"})
    pidx = open(os.path.join(preview, "default", "index.html"), encoding="utf-8").read()
    check(st == 303 and h.get("Location") == "/admin/preview/default/" and '<html lang="en"' in pidx
          and "Preview only" in pidx and "Make a wish." not in idx, "preview shows unsaved texts, live page unchanged")
    check(env_value(state, "PAGE_LANG") in (None, "", "de"), "preview doesn't change the language")
    c.post("/admin/texts", {"csrf": csrf, "design": "default", "PAGE_LANG": "en", "action": "save"})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check('<html lang="en"' in idx and "Make a wish." in idx and "Tap to open" in idx, "English page")
    check(env_value(state, "PAGE_LANG") == "en", "language saved")
    c.post("/admin/texts", {"csrf": csrf, "design": "default", "PAGE_LANG": "en", "KICKERS": "on", "WISH": "on", "action": "save"})
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check('data-kickers="on"' in idx and env_value(state, "KICKERS") == "on", "lines above the headings switched on")
    check('data-wish="on"' in idx and env_value(state, "WISH") == "on", "wish candle switched on")
    _, html = c.dashboard("texte")
    check('name="KICKERS" value="on" checked' in html, "kicker switch ticked after saving")
    c.post("/admin/texts", {"csrf": csrf, "design": "default", "PAGE_LANG": "de", "action": "reset", "t_title": "x"})
    check(not os.path.exists(os.path.join(state, "texts", "default.json")), "reset removes all own texts")
    _, html = c.dashboard("texte&design=zweites")
    check('name="design" value="zweites"' in html and 'name="t_hello"' in html and "nicht aktiv" in html,
          "texts of another design editable")
    c.post("/admin/texts", {"csrf": csrf, "design": "nope", "action": "save"})
    _, html = c.dashboard()
    check(any(k == "error" for k, _ in c.flashes(html)), "unknown design rejected")

    print("Version history:")
    versions = sorted(os.listdir(os.path.join(state, "history", "versions")))
    check(len(versions) >= 5, f"every change recorded a version ({len(versions)})")
    _, html = c.dashboard("system")
    check(html.count('action="/admin/history/restore"') == min(len(versions), 25) - 1, "versions listed with restore buttons")
    c.post("/admin/settings", {"csrf": csrf, "HER_NAME": "Mia", "YOUR_NAME": "Sam", "CANDLES": "7",
                               "MESSAGE": "Hallo", "PS": "", "LETTER": "Neuer Brief"})
    c.post("/admin/link", {"csrf": csrf, "confirm": "1"})
    new_secret = env_value(state, "SECRET")
    vid = None
    for fn in sorted(os.listdir(os.path.join(state, "history", "versions")), reverse=True):
        m = json.load(open(os.path.join(state, "history", "versions", fn)))
        blob = m["files"].get("site.env")
        if blob and re.search(r'(?m)^HER_NAME="?Lea"?$', open(os.path.join(state, "history", "blobs", blob), encoding="utf-8").read()):
            vid = fn[:-5]
            break
    st, _, _ = c.post("/admin/history/restore", {"csrf": csrf, "id": vid or "x"})
    check(env_value(state, "HER_NAME") == "Lea" and "Liebe Grüsse" in open(os.path.join(state, "letter.txt"), encoding="utf-8").read(),
          "older version restored")
    check(env_value(state, "SECRET") == new_secret and os.path.isdir(os.path.join(web, new_secret)),
          "restoring keeps the current secret link")
    secret = new_secret
    idx = open(os.path.join(web, secret, "index.html"), encoding="utf-8").read()
    check("Lea" in idx and "Liebe Grüsse" in idx, "restored version published")

    print("Backup:")
    st, h, data = c.get("/admin/backup.zip?designs=1")
    names = zipfile.ZipFile(io.BytesIO(data)).namelist() if st == 200 else []
    check(st == 200 and "backup.json" in names and "site.env" in names and "letter.txt" in names, f"backup downloaded ({len(names)} files)")
    check(not any(n.startswith(("admin/", "history/")) for n in names), "backup has no password, sessions or history")
    uploaded = [d for d in os.listdir(os.path.join(state, "designs")) if not d.startswith(".")]
    check(any(n.startswith("designs/") for n in names) == bool(uploaded), f"uploaded designs included ({uploaded})")
    c.post("/admin/settings", {"csrf": csrf, "HER_NAME": "Zoe", "YOUR_NAME": "Sam", "CANDLES": "3",
                               "MESSAGE": "", "PS": "", "LETTER": ""})
    env_path = os.path.join(state, "site.env")
    text = re.sub(r'(?m)^NPM_IP=.*$', 'NPM_IP="10.9.8.7"', open(env_path, encoding="utf-8").read())
    open(env_path, "w", encoding="utf-8").write(text)
    st, _, _ = c.post("/admin/backup/restore", {"csrf": csrf}, {"file": ("backup.zip", data)})
    check(env_value(state, "HER_NAME") == "Lea" and os.path.exists(os.path.join(state, "letter.txt")), "backup restored")
    check(env_value(state, "NPM_IP") == "10.9.8.7", "this server's NPM_IP kept")
    _, html = c.dashboard()
    check(any("Backup eingespielt" in t for k, t in c.flashes(html) if k == "ok"), "restore reported")
    bad = make_zip({"site.env": "HER_NAME=x\n"})
    c.post("/admin/backup/restore", {"csrf": csrf}, {"file": ("x.zip", bad)})
    _, html = c.dashboard()
    check(any("backup.json" in t for k, t in c.flashes(html) if k == "error"), "zip without backup.json rejected")
    bomb = make_zip({"backup.json": json.dumps({"app": "birthday", "format": 1}) + " " * (2 * 1024 * 1024)})
    c.post("/admin/backup/restore", {"csrf": csrf}, {"file": ("bomb.zip", bomb)})
    _, html = c.dashboard()
    check(any("zu gross" in t for k, t in c.flashes(html) if k == "error"), "oversized backup.json rejected before parsing")
    evil = make_zip({"backup.json": json.dumps({"app": "birthday", "format": 1}), "site.env": open(env_path).read(),
                     "../../etc/x": "no", "admin/auth.json": "{}", "designs/default/index.html": "x"})
    c.post("/admin/backup/restore", {"csrf": csrf}, {"file": ("evil.zip", evil)})
    _, html = c.dashboard()
    check(any(k == "warn" and "übersprungen" in t for k, t in c.flashes(html)), "unknown entries skipped, not written")
    check(json.load(open(os.path.join(state, "admin", "auth.json"))).get("hash"), "password file untouched")

    print("Expired session:")
    gone = Client(base)
    st, h, _ = gone.post("/admin/settings", {"csrf": "x", "HER_NAME": "X"})
    check(st == 303 and h.get("Location") == "/admin/?expired=1&tab=texte", f"expired session -> login with a note ({h.get('Location')})")
    st, _, body = gone.get("/admin/?expired=1&tab=texte")
    check(b"Sitzung war abgelaufen" in body and b'name="next" value="texte"' in body, "login page explains and keeps the tab")
    st, h, _ = gone.post("/admin/login", {"password": "geheim-geheim", "next": "texte"})
    check(st == 303 and h.get("Location") == "/admin/?tab=texte", "back on the same tab after logging in")
    st, h, _ = Client(base).post("/admin/login", {"password": "geheim-geheim", "next": "//evil.example"})
    check(h.get("Location") == "/admin/", "next only accepts known tabs")
    st, _, _ = gone.get("/admin/_ping")
    check(st == 204, "keep-alive ping with a session")
    st, _, _ = Client(base).get("/admin/_ping")
    check(st == 401, "keep-alive ping without a session")

    print("Design re-upload rollback / missing design:")
    v1 = make_zip({"index.html": "<!doctype html><title>v1 __HER_NAME__</title>",
                   "design.json": json.dumps({"id": "roll", "name": "Roll v1"})})
    c.post("/admin/design/upload", {"csrf": csrf, "activate": "1"}, {"file": ("roll.zip", v1)})
    check(env_value(state, "DESIGN") == "roll", "design v1 live")
    os.rename(web, web + ".bak")
    open(web, "w").write("not a folder")   # the deploy (not the test build) fails
    v2 = make_zip({"index.html": "<!doctype html><title>v2</title>", "design.json": json.dumps({"id": "roll", "name": "Roll v2"})})
    c.post("/admin/design/upload", {"csrf": csrf}, {"file": ("roll.zip", v2)})
    os.unlink(web)
    os.rename(web + ".bak", web)
    _, html = c.dashboard()
    check(any(k == "error" for k, _ in c.flashes(html)), "failed publish reported")
    check("Roll v1" in open(os.path.join(state, "designs", "roll", "design.json")).read(),
          "failed publish after a re-upload keeps the old version")
    check(not [d for d in os.listdir(os.path.join(state, "designs")) if d.startswith(".")], "no leftovers in designs/")
    c.post("/admin/design/activate", {"csrf": csrf, "id": "default"})
    text = open(env_path, encoding="utf-8").read()
    open(env_path, "w", encoding="utf-8").write(re.sub(r'(?m)^DESIGN=.*$', 'DESIGN="gibts-nicht-mehr"', text))
    r = subprocess.run([sys.executable, "-I", os.path.join(REPO, "admin", "server.py"), "--migrate"],
                       env=dict(os.environ, STATE_DIR=state, WEB_ROOT=web, PREVIEW_ROOT=preview), capture_output=True, text=True)
    check(r.returncode == 0 and env_value(state, "DESIGN") == "default", "a missing active design falls back to Klassisch")
    _, html = c.dashboard()
    check("„gibts-nicht-mehr“ gibt es nicht mehr" in html, "the console explains the fall-back")
    c.post("/admin/notice/dismiss", {"csrf": csrf, "i": "0"})
    _, html = c.dashboard()
    check("gibt es nicht mehr" not in html, "notice can be dismissed")
    c.post("/admin/design/activate", {"csrf": csrf, "id": "default"})

    print("Password change / throttling:")
    c.post("/admin/password", {"csrf": csrf, "current": "falsch-falsch", "password": "neues-passwort", "password2": "neues-passwort"})
    _, html = c.dashboard_all()
    check(any(k == "error" for k, _ in c.flashes(html)), "password change needs the current password")
    c.post("/admin/password", {"csrf": csrf, "current": "geheim-geheim", "password": "neues-passwort", "password2": "neues-passwort"})
    _, html = c.dashboard_all()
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
    st, _, _ = third.post("/admin/login", {"password": "neues-passwort"}, headers={"X-Real-IP": "203.0.113.9"})
    check(st == 303, "a known device behind the throttled IP (Cloudflare, CGNAT) can still log in")

    st, _, _ = c.post("/admin/logout", {"csrf": csrf})
    _, html = c.dashboard_all()
    check("Anmelden" in html, "logout works")

    print("Throttling: parallel guesses, global limit, known devices:")
    import concurrent.futures
    def guess(i):
        return Client(base).post("/admin/login", {"password": f"parallel-{i}-xxxx"}, headers={"X-Real-IP": "203.0.113.50"})[0]
    with concurrent.futures.ThreadPoolExecutor(12) as pool:
        codes = list(pool.map(guess, range(12)))
    check(codes.count(403) <= 5 and codes.count(429) >= 7, f"parallel guesses can't pass the per-IP limit ({sorted(codes)})")
    for n in range(6):
        for i in range(5):
            Client(base).post("/admin/login", {"password": f"spread-{n}-{i}"}, headers={"X-Real-IP": f"198.18.0.{n + 1}"})
    st, _, _ = Client(base).post("/admin/login", {"password": "neues-passwort"}, headers={"X-Real-IP": "198.18.1.1"})
    check(st == 429, "after 30 failures from many IPs, unknown browsers wait")
    st, _, _ = third.post("/admin/login", {"password": "neues-passwort"}, headers={"X-Real-IP": "198.18.1.2"})
    check(st == 303, "a browser that logged in before (device cookie) can still log in")
    forged = Client(base)
    forged.jar.set_cookie(http.cookiejar.Cookie(0, "bday_dev", "abc.0123456789abcdef0123456789abcdef", None, False,
                                                "127.0.0.1", False, False, "/", True, False, None, False, None, None, {}))
    st, _, _ = forged.post("/admin/login", {"password": "neues-passwort"}, headers={"X-Real-IP": "198.18.1.3"})
    check(st == 429, "a forged device cookie doesn't help")

    print("Command line (install scripts):")
    env = dict(os.environ, STATE_DIR=state, WEB_ROOT=web, PREVIEW_ROOT=preview)
    srv_py = os.path.join(REPO, "admin", "server.py")
    r = subprocess.run([sys.executable, "-I", srv_py, "--setup-code"], env=env, capture_output=True, text=True)
    check(r.returncode == 0 and r.stdout.strip() == "", "--setup-code prints nothing once a password is set")
    r = subprocess.run([sys.executable, "-I", srv_py, "--reset-password"], env=env, capture_output=True, text=True)
    code = r.stdout.strip()
    check(re.fullmatch(r"[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}", code) is not None
          and not os.path.exists(os.path.join(state, "admin", "auth.json")), "--reset-password forgets the password, prints a code")
    r = subprocess.run([sys.executable, "-I", srv_py, "--setup-code"], env=env, capture_output=True, text=True)
    check(r.stdout.strip() == code, "--setup-code prints the same code again")
    st, _, _ = third.post("/admin/setup", {"code": code, "password": "drittes-passwort", "password2": "drittes-passwort"},
                          headers={"X-Real-IP": "198.18.1.4"})
    check(st == 303, "setup after a reset works for a known device despite the global limit")
    st, html = c.dashboard()
    check("Anmelden" in html or "Admin einrichten" not in html and st == 200 and "Abmelden" not in html,
          "sessions from before the reset are gone")


if __name__ == "__main__":
    main()
