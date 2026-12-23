# -*- coding: utf-8 -*-
"""
Notlarım - kendi bilgisayarında çalışan not alma uygulaması.

Sadece Python standart kütüphanesini kullanır. Veriler bu klasördeki
"data" klasöründe (SQLite veritabanı + resimler + yedekler) saklanır,
internete hiçbir şey gönderilmez.

Çalıştırma:  Notlarim.pyw dosyasına çift tıklayın
             (ya da konsolda:  python app.py)
"""
import base64
import datetime as dt
import html as H
import json
import logging
import os
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
import zipfile
from contextlib import contextmanager
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from urllib.parse import parse_qs, quote, unquote, urlparse

APP_NAME = "Notlarım"
VERSION = "1.0"
HOST = "127.0.0.1"
PORT = int(os.environ.get("NOTLARIM_PORT", "8765"))
URL = f"http://{HOST}:{PORT}/"

APP_DIR = os.path.dirname(os.path.abspath(__file__))
FROZEN = bool(getattr(sys, "frozen", False))   # Notlarim.exe olarak mı çalışıyor
STATIC_DIR = os.path.join(getattr(sys, "_MEIPASS", APP_DIR), "static")
# Exe'de veriler kullanıcının uygulama verileri klasöründe, Notlarim.pyw ile çalışınca bu klasörün içinde durur.
DATA_DIR = os.environ.get("NOTLARIM_DIR") or (
    os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "Notlarim") if FROZEN
    else os.path.join(APP_DIR, "data"))
IMG_DIR = os.path.join(DATA_DIR, "images")
FILE_DIR = os.path.join(DATA_DIR, "dosyalar")   # not ekleri (PDF, Word, Excel...)
BACKUP_DIR = os.path.join(DATA_DIR, "yedekler")
DB_PATH = os.path.join(DATA_DIR, "notlar.db")

VERSION_INTERVAL_MS = 10 * 60 * 1000   # en fazla 10 dakikada bir sürüm sakla
MAX_VERSIONS = 50                      # not başına saklanan sürüm
MAX_BACKUPS = 20                       # saklanan yedek dosyası
AUTO_BACKUP_HOURS = 20                 # otomatik yedek aralığı
TRASH_DAYS = 30                        # çöp kutusunda kalma süresi
MAX_UPLOAD = 25 * 1024 * 1024
MAX_JSON = 30 * 1024 * 1024

for _d in (DATA_DIR, IMG_DIR, FILE_DIR, BACKUP_DIR):
    os.makedirs(_d, exist_ok=True)

logging.basicConfig(
    filename=os.path.join(DATA_DIR, "uygulama.log"),
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    encoding="utf-8",
)
log = logging.getLogger("notlarim")

STOP = threading.Event()
SERVER = None
BACKUP_LOCK = threading.Lock()
EVENTS = []            # hatırlatıcı olayları (arayüz bildirimleri için)
EVENTS_LOCK = threading.Lock()


def now_ms():
    return int(time.time() * 1000)


# ---------------------------------------------------------------- yardımcılar
_FOLD = str.maketrans("çğıöşüâîû", "cgiosuaiu")


def fold(s):
    """Türkçe karakterleri sadeleştirip küçük harfe çevirir (arama için).
    Karakter sayısını korur, böylece özet konumları orijinal metinle eşleşir."""
    s = (s or "").replace("İ", "i").replace("I", "ı").lower()
    return s.translate(_FOLD)


def html_to_text(html):
    s = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", html or "")
    s = re.sub(r"(?i)<br\s*/?>|</(p|div|li|h\d|tr|blockquote|pre)>", "\n", s)
    s = re.sub(r"<[^>]+>", " ", s)
    s = H.unescape(s)
    return re.sub(r"[ \t\r\f\v]+", " ", s).strip()


def count_todos(html):
    total = done = 0
    for m in re.finditer(r'(?is)<ul[^>]*class="[^"]*checklist[^"]*"[^>]*>(.*?)</ul>', html or ""):
        for li in re.finditer(r"(?i)<li([^>]*)>", m.group(1)):
            total += 1
            if "done" in li.group(1):
                done += 1
    return total - done, total


def safe_name(s, n=80):
    s = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", s or "").strip(" .")
    return (s or "Adsiz_not")[:n]


def norm_tags(lst):
    out, seen = [], set()
    for t in lst or []:
        t = re.sub(r"\s+", " ", str(t)).strip().lstrip("#").strip()[:40]
        if t and fold(t) not in seen:
            seen.add(fold(t))
            out.append(t)
    return out[:30]


def terms_of(q):
    return [t for t in re.findall(r"\w+", fold(q)) if t][:12]


def fts_query(terms):
    return " AND ".join('"%s"*' % t for t in terms)


def make_snippet(text, terms, n=170):
    text = re.sub(r"\s+", " ", text or "").strip()
    if terms:
        f = fold(text)
        pos = -1
        for t in terms:
            p = f.find(t)
            if p >= 0 and (pos < 0 or p < pos):
                pos = p
        if pos > 50:
            return "…" + text[pos - 40:pos - 40 + n]
    return text[:n]


class ApiError(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code, self.msg = code, msg


# ---------------------------------------------------------------- veritabanı
@contextmanager
def db():
    c = sqlite3.connect(DB_PATH, timeout=15)
    c.row_factory = sqlite3.Row
    try:
        yield c
        c.commit()
    except Exception:
        c.rollback()
        raise
    finally:
        c.close()


SCHEMA = """
CREATE TABLE IF NOT EXISTS folders(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, sort INTEGER DEFAULT 0, created INTEGER);
CREATE TABLE IF NOT EXISTS notes(
  id INTEGER PRIMARY KEY, title TEXT DEFAULT '', html TEXT DEFAULT '', text TEXT DEFAULT '',
  folder_id INTEGER, pinned INTEGER DEFAULT 0, favorite INTEGER DEFAULT 0, color TEXT DEFAULT '',
  todo_open INTEGER DEFAULT 0, todo_total INTEGER DEFAULT 0,
  remind_at INTEGER, reminded INTEGER DEFAULT 0,
  created INTEGER, updated INTEGER, deleted_at INTEGER);
CREATE TABLE IF NOT EXISTS note_tags(note_id INTEGER, tag TEXT, PRIMARY KEY(note_id, tag));
CREATE TABLE IF NOT EXISTS versions(
  id INTEGER PRIMARY KEY, note_id INTEGER, title TEXT, html TEXT, saved_at INTEGER);
CREATE TABLE IF NOT EXISTS templates(id INTEGER PRIMARY KEY, name TEXT, html TEXT, created INTEGER);
CREATE INDEX IF NOT EXISTS ix_versions_note ON versions(note_id, saved_at);
CREATE INDEX IF NOT EXISTS ix_tags_tag ON note_tags(tag);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(title, body, tags, tokenize='unicode61');
"""

CHK = '<ul class="checklist">%s</ul>'


def _li(items):
    return "".join("<li>%s</li>" % H.escape(i) for i in items)


DEFAULT_TEMPLATES = [
    ("Servis Kaydı",
     "<h2>Müşteri / Cihaz Bilgileri</h2>"
     "<table><tbody>"
     "<tr><th>Müşteri</th><td><br></td></tr><tr><th>Telefon</th><td><br></td></tr>"
     "<tr><th>Cihaz / Model</th><td><br></td></tr><tr><th>Seri No</th><td><br></td></tr>"
     "<tr><th>Geliş tarihi</th><td><br></td></tr><tr><th>Garanti</th><td><br></td></tr>"
     "</tbody></table>"
     "<h2>Arıza</h2><p><br></p>"
     "<h2>Yapılan İşlemler</h2>" + CHK % _li(
         ["Cihaz teslim alındı", "Arıza tespiti yapıldı", "Parça siparişi verildi",
          "Onarım tamamlandı", "Test edildi", "Müşteriye bilgi verildi", "Cihaz teslim edildi"]) +
     "<h2>Notlar</h2><p><br></p>"),
    ("Toplantı Notu",
     "<p><b>Tarih:</b> <br></p><p><b>Katılımcılar:</b> <br></p>"
     "<h2>Gündem</h2><ol><li><br></li></ol>"
     "<h2>Konuşulanlar</h2><p><br></p>"
     "<h2>Alınan Kararlar</h2><ul><li><br></li></ul>"
     "<h2>Aksiyonlar</h2>" + CHK % "<li><br></li>"),
    ("Günlük Plan",
     "<h2>Bugünün Öncelikleri</h2>" + CHK % "<li><br></li><li><br></li><li><br></li>" +
     "<h2>Diğer İşler</h2>" + CHK % "<li><br></li>" +
     "<h2>Notlar</h2><p><br></p><h2>Yarın İçin</h2><p><br></p>"),
    ("Sorun Çözüm Rehberi",
     "<p><b>Program / Ekran:</b> <br></p>"
     "<h2>Sorun</h2><p><br></p><h2>Belirti / Hata Mesajı</h2><blockquote><br></blockquote>"
     "<h2>Çözüm Adımları</h2><ol><li><br></li></ol>"
     "<h2>Dikkat Edilecekler</h2><ul><li><br></li></ul>"),
]

WELCOME_HTML = (
    "<p>Notlarım'a hoş geldiniz! Bu not size uygulamayı tanıtır, okuduktan sonra silebilirsiniz.</p>"
    "<h2>Hızlı başlangıç</h2>" + CHK % (
        '<li class="done">Uygulamayı açın</li>'
        "<li>Sol taraftan bir klasör oluşturun (Klasörler yanındaki ＋)</li>"
        "<li>Bir nota etiket ekleyin (üstteki “＋ etiket” kutusu)</li>"
        "<li>Bir ekran görüntüsünü doğrudan nota yapıştırın (Ctrl+V)</li>"
        "<li>⏰ düğmesiyle bir hatırlatıcı kurun</li>") +
    "<h2>Yazarken kısayollar</h2><table><tbody>"
    "<tr><th>Yazın + boşluk</th><th>Sonuç</th></tr>"
    "<tr><td>- veya *</td><td>Madde listesi</td></tr>"
    "<tr><td>1.</td><td>Numaralı liste</td></tr>"
    "<tr><td>[]</td><td>Yapılacaklar listesi</td></tr>"
    "<tr><td># / ## / ###</td><td>Başlık</td></tr>"
    "<tr><td>&gt;</td><td>Alıntı</td></tr>"
    "<tr><td>```</td><td>Kod bloğu</td></tr>"
    "</tbody></table>"
    "<h2>Klavye kısayolları</h2><ul>"
    "<li><b>Alt+N</b> yeni not, <b>Ctrl+K</b> arama, <b>Ctrl+S</b> hemen kaydet</li>"
    "<li><b>Ctrl+Enter</b> yapılacak maddesini işaretle / kaldır</li>"
    "<li><b>Tab / Shift+Tab</b> liste girintisi, tabloda sonraki hücre</li>"
    "<li><b>Ctrl+tık</b> bağlantıyı aç</li></ul>"
    "<h2>Güvenlik</h2><p>Notlar her gün otomatik yedeklenir (💾 Yedekler). Silinen notlar 30 gün "
    "çöp kutusunda kalır; her not için ⋯ menüsünden <b>Sürüm geçmişi</b>ne ulaşabilirsiniz.</p>"
)


def init_db():
    with db() as c:
        c.execute("PRAGMA journal_mode=WAL")
        c.executescript(SCHEMA)
        if c.execute("SELECT count(*) FROM templates").fetchone()[0] == 0:
            for name, html in DEFAULT_TEMPLATES:
                c.execute("INSERT INTO templates(name,html,created) VALUES(?,?,?)", (name, html, now_ms()))
        if c.execute("SELECT count(*) FROM notes").fetchone()[0] == 0:
            t = now_ms()
            o, tot = count_todos(WELCOME_HTML)
            cur = c.execute(
                "INSERT INTO notes(title,html,text,pinned,todo_open,todo_total,created,updated) "
                "VALUES(?,?,?,?,?,?,?,?)",
                ("Notlarım'a hoş geldiniz 👋", WELCOME_HTML, html_to_text(WELCOME_HTML), 1, o, tot, t, t))
            c.execute("INSERT INTO note_tags(note_id,tag) VALUES(?,?)", (cur.lastrowid, "rehber"))
            fts_update(c, cur.lastrowid)


def fts_update(c, nid):
    r = c.execute("SELECT title,text FROM notes WHERE id=?", (nid,)).fetchone()
    c.execute("DELETE FROM notes_fts WHERE rowid=?", (nid,))
    if r:
        tags = " ".join(t[0] for t in c.execute("SELECT tag FROM note_tags WHERE note_id=?", (nid,)))
        c.execute("INSERT INTO notes_fts(rowid,title,body,tags) VALUES(?,?,?,?)",
                  (nid, fold(r["title"]), fold(r["text"]), fold(tags)))


def note_dict(c, nid):
    r = c.execute("SELECT * FROM notes WHERE id=?", (nid,)).fetchone()
    if not r:
        raise ApiError(404, "Not bulunamadı")
    d = dict(r)
    d.pop("text", None)
    d["tags"] = [t[0] for t in c.execute("SELECT tag FROM note_tags WHERE note_id=? ORDER BY rowid", (nid,))]
    return d


def set_tags(c, nid, tags):
    c.execute("DELETE FROM note_tags WHERE note_id=?", (nid,))
    for t in norm_tags(tags):
        c.execute("INSERT OR IGNORE INTO note_tags(note_id,tag) VALUES(?,?)", (nid, t))


def snapshot(c, nid, title, html, force=False):
    if not (title or html):
        return
    last = c.execute("SELECT max(saved_at) FROM versions WHERE note_id=?", (nid,)).fetchone()[0]
    t = now_ms()
    if force or last is None or t - last >= VERSION_INTERVAL_MS:
        c.execute("INSERT INTO versions(note_id,title,html,saved_at) VALUES(?,?,?,?)", (nid, title, html, t))
        c.execute("DELETE FROM versions WHERE note_id=? AND id NOT IN "
                  "(SELECT id FROM versions WHERE note_id=? ORDER BY saved_at DESC LIMIT ?)",
                  (nid, nid, MAX_VERSIONS))


def purge_note(c, nid):
    for sql in ("DELETE FROM notes WHERE id=?", "DELETE FROM note_tags WHERE note_id=?",
                "DELETE FROM versions WHERE note_id=?", "DELETE FROM notes_fts WHERE rowid=?"):
        c.execute(sql, (nid,))


def cleanup_images():
    """Hiçbir notta, sürümde ya da şablonda kullanılmayan resimleri siler."""
    try:
        used = set()
        with db() as c:
            for sql in ("SELECT html FROM notes", "SELECT html FROM versions", "SELECT html FROM templates"):
                for (h,) in c.execute(sql):
                    used.update(re.findall(r"/images/([\w\-]+\.\w+)", h or ""))
        cutoff = time.time() - 3600  # yeni yüklenmiş (henüz kaydedilmemiş) resimlere dokunma
        for f in os.listdir(IMG_DIR):
            p = os.path.join(IMG_DIR, f)
            if f not in used and os.path.getmtime(p) < cutoff:
                os.remove(p)
    except Exception:
        log.exception("Resim temizliği başarısız")


def purge_old_trash():
    cutoff = now_ms() - TRASH_DAYS * 86400 * 1000
    with db() as c:
        ids = [r[0] for r in c.execute(
            "SELECT id FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < ?", (cutoff,))]
        for nid in ids:
            purge_note(c, nid)
    if ids:
        cleanup_images()


# ---------------------------------------------------------------- yedekleme
def list_backups():
    out = []
    for f in os.listdir(BACKUP_DIR):
        if f.startswith("yedek_") and f.endswith(".zip"):
            p = os.path.join(BACKUP_DIR, f)
            out.append({"name": f, "size": os.path.getsize(p), "time": int(os.path.getmtime(p) * 1000)})
    out.sort(key=lambda x: x["time"], reverse=True)
    return out


def make_backup(kind="elle"):
    with BACKUP_LOCK:
        name = "yedek_%s_%s.zip" % (dt.datetime.now().strftime("%Y-%m-%d_%H-%M-%S"), kind)
        path = os.path.join(BACKUP_DIR, name)
        tmp = os.path.join(BACKUP_DIR, ".tmp_%s.db" % uuid.uuid4().hex)
        try:
            src, dst = sqlite3.connect(DB_PATH), sqlite3.connect(tmp)
            src.backup(dst)
            dst.close()
            src.close()
            with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
                z.write(tmp, "notlar.db")
                for f in os.listdir(IMG_DIR):
                    z.write(os.path.join(IMG_DIR, f), "images/" + f)
                for d in os.listdir(FILE_DIR):
                    dp = os.path.join(FILE_DIR, d)
                    if os.path.isdir(dp):
                        for f in os.listdir(dp):
                            z.write(os.path.join(dp, f), "dosyalar/%s/%s" % (d, f))
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)
        for old in list_backups()[MAX_BACKUPS:]:
            try:
                os.remove(os.path.join(BACKUP_DIR, old["name"]))
            except OSError:
                pass
        log.info("Yedek alındı: %s", name)
        return name


def restore_backup(name):
    if not re.fullmatch(r"yedek_[\w\-]+\.zip", name or ""):
        raise ApiError(400, "Geçersiz yedek adı")
    path = os.path.join(BACKUP_DIR, name)
    if not os.path.isfile(path):
        raise ApiError(404, "Yedek bulunamadı")
    make_backup("geri-yukleme-oncesi")
    tmp = os.path.join(BACKUP_DIR, ".restore_%s.db" % uuid.uuid4().hex)
    try:
        with zipfile.ZipFile(path) as z:
            with z.open("notlar.db") as fsrc, open(tmp, "wb") as fdst:
                shutil.copyfileobj(fsrc, fdst)
            for info in z.infolist():
                m = re.fullmatch(r"images/([\w\-]+\.\w+)", info.filename)
                if m and not os.path.exists(os.path.join(IMG_DIR, m.group(1))):
                    with z.open(info) as fsrc, open(os.path.join(IMG_DIR, m.group(1)), "wb") as fdst:
                        shutil.copyfileobj(fsrc, fdst)
                m = re.fullmatch(r"dosyalar/([0-9a-f]{32})/([^/\\]+)", info.filename)
                if m and m.group(2) == safe_name(m.group(2), 120):
                    dp = os.path.join(FILE_DIR, m.group(1))
                    if not os.path.exists(os.path.join(dp, m.group(2))):
                        os.makedirs(dp, exist_ok=True)
                        with z.open(info) as fsrc, open(os.path.join(dp, m.group(2)), "wb") as fdst:
                            shutil.copyfileobj(fsrc, fdst)
        with BACKUP_LOCK:
            src, dst = sqlite3.connect(tmp), sqlite3.connect(DB_PATH)
            src.backup(dst)
            dst.close()
            src.close()
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    log.info("Yedekten geri yüklendi: %s", name)


def backup_loop():
    while not STOP.is_set():
        try:
            b = list_backups()
            if not b or now_ms() - b[0]["time"] > AUTO_BACKUP_HOURS * 3600 * 1000:
                make_backup("otomatik")
        except Exception:
            log.exception("Otomatik yedek başarısız")
        STOP.wait(3600)


# ---------------------------------------------------------------- hatırlatıcı
def win_toast(title, body):
    xml = (
        '<toast scenario="reminder"><visual><binding template="ToastGeneric">'
        "<text>%s</text><text>%s</text></binding></visual>"
        '<actions><action content="Tamam" arguments="dismiss" activationType="system"/></actions>'
        "<audio src=\"ms-winsoundevent:Notification.Reminder\"/></toast>"
    ) % (H.escape(title), H.escape(body))
    ps = (
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null\n"
        "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null\n"
        "$x = New-Object Windows.Data.Xml.Dom.XmlDocument\n"
        "$x.LoadXml([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('%s')))\n"
        "$t = New-Object Windows.UI.Notifications.ToastNotification $x\n"
        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("
        "'{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($t)\n"
    ) % base64.b64encode(xml.encode("utf-8")).decode()
    enc = base64.b64encode(ps.encode("utf-16-le")).decode()
    try:
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", enc],
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), timeout=30)
    except Exception:
        log.exception("Windows bildirimi gösterilemedi")


def reminder_loop():
    while not STOP.is_set():
        try:
            with db() as c:
                due = c.execute(
                    "SELECT id,title,text FROM notes WHERE remind_at IS NOT NULL AND reminded=0 "
                    "AND deleted_at IS NULL AND remind_at<=?", (now_ms(),)).fetchall()
                for r in due:
                    c.execute("UPDATE notes SET reminded=1 WHERE id=?", (r["id"],))
            for r in due:
                title = r["title"] or "Adsız not"
                with EVENTS_LOCK:
                    EVENTS.append({"ts": now_ms(), "note_id": r["id"], "title": title})
                    del EVENTS[:-50]
                body = re.sub(r"\s+", " ", r["text"] or "").strip()[:180] or "Hatırlatma zamanı geldi."
                threading.Thread(target=win_toast, args=("⏰ " + title, body), daemon=True).start()
        except Exception:
            log.exception("Hatırlatıcı kontrolü başarısız")
        STOP.wait(20)


# ---------------------------------------------------------------- dışa aktarma
EXPORT_CSS = """
body{font-family:'Segoe UI',Arial,sans-serif;font-size:11pt;line-height:1.55;color:#1f2328;max-width:820px;margin:32px auto;padding:0 24px}
h1{font-size:22pt;margin:0 0 4px}h2{font-size:15pt;margin:18px 0 6px}h3{font-size:12.5pt}
.meta{color:#6b7280;font-size:9.5pt;margin-bottom:18px;border-bottom:1px solid #e5e7eb;padding-bottom:10px}
img{max-width:100%}table{border-collapse:collapse;margin:8px 0}td,th{border:1px solid #c9ccd1;padding:5px 9px;vertical-align:top}
th{background:#f3f4f6;text-align:left}blockquote{border-left:3px solid #c9ccd1;margin:8px 0;padding:2px 12px;color:#4b5563}
pre{background:#f3f4f6;padding:10px;border-radius:6px;white-space:pre-wrap;font-family:Consolas,monospace;font-size:10pt}
ul.checklist{list-style:none;padding-left:6px}ul.checklist li.done{color:#6b7280;text-decoration:line-through}
mark{background:#fff3a3}
@media print{body{margin:0;max-width:none}}
"""


def inline_images(html):
    def rep(m):
        fp = os.path.join(IMG_DIR, m.group(2))
        if not os.path.isfile(fp):
            return m.group(0)
        ext = m.group(2).rsplit(".", 1)[-1].lower()
        mime = {"jpg": "image/jpeg", "jpeg": "image/jpeg"}.get(ext, "image/" + ext)
        with open(fp, "rb") as f:
            return '%sdata:%s;base64,%s"' % (m.group(1), mime, base64.b64encode(f.read()).decode())
    return re.sub(r'(src=")/images/([\w\-]+\.(?:png|jpe?g|gif|webp|bmp))"', rep, html or "")


def checklist_marks(html):
    def ck(m):
        inner = re.sub(r"(?i)<li([^>]*)>",
                       lambda x: "<li%s>%s" % (x.group(1), "☑ " if "done" in x.group(1) else "☐ "),
                       m.group(2))
        return m.group(1) + inner + "</ul>"
    return re.sub(r'(?is)(<ul[^>]*class="[^"]*checklist[^"]*"[^>]*>)(.*?)</ul>', ck, html or "")


def standalone_html(note, mode, folder_name=""):
    title = note["title"] or "Adsız not"
    body = inline_images(note["html"])
    if mode == "doc":
        body = checklist_marks(body)
    meta = []
    if folder_name:
        meta.append("📁 " + H.escape(folder_name))
    if note.get("tags"):
        meta.append(" ".join("#" + H.escape(t) for t in note["tags"]))
    meta.append("Son düzenleme: " + dt.datetime.fromtimestamp(note["updated"] / 1000).strftime("%d.%m.%Y %H:%M"))
    script = "<script>window.onload=function(){setTimeout(function(){window.print()},300)}</script>" if mode == "print" else ""
    head_extra = ('<meta name="ProgId" content="Word.Document">' if mode == "doc" else "")
    return ('<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8">%s<title>%s</title><style>%s</style></head>'
            '<body><h1>%s</h1><div class="meta">%s</div>%s%s</body></html>') % (
        head_extra, H.escape(title), EXPORT_CSS, H.escape(title), " · ".join(meta), body, script)


class HtmlToMd(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.s = ""
        self.lists = []
        self.quote = 0
        self.pre = False
        self.hrefs = []
        self.row = None
        self.cell = None
        self.rows = 0

    def nl(self, n=1):
        if self.cell is not None:
            self.cell.append(" ")
            return
        if not self.s:
            return
        have = len(self.s) - len(self.s.rstrip("\n"))
        if have < n:
            self.s += "\n" * (n - have)

    def w(self, t):
        if not t:
            return
        if self.cell is not None:
            self.cell.append(t)
            return
        if (not self.s or self.s.endswith("\n")) and self.quote:
            self.s += "> " * self.quote
        self.s += t

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        cls = a.get("class") or ""
        if tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
            self.nl(2)
            self.w("#" * int(tag[1]) + " ")
        elif tag == "p":
            self.nl(1 if self.lists else 2)
        elif tag == "div":
            self.nl(1)
        elif tag == "br":
            if self.cell is not None:
                self.cell.append(" ")
            else:
                self.s += "\n"
        elif tag in ("b", "strong"):
            self.w("**")
        elif tag in ("i", "em"):
            self.w("*")
        elif tag in ("s", "strike", "del"):
            self.w("~~")
        elif tag == "code" and not self.pre:
            self.w("`")
        elif tag == "pre":
            self.nl(2)
            self.w("```\n")
            self.pre = True
        elif tag == "blockquote":
            self.nl(2)
            self.quote += 1
        elif tag in ("ul", "ol"):
            self.nl(1)
            self.lists.append(["check" if "checklist" in cls else tag, 0])
        elif tag == "li":
            self.nl(1)
            if self.lists:
                lst = self.lists[-1]
                lst[1] += 1
                ind = "  " * (len(self.lists) - 1)
                if lst[0] == "ol":
                    self.w("%s%d. " % (ind, lst[1]))
                elif lst[0] == "check":
                    self.w(ind + ("- [x] " if "done" in cls else "- [ ] "))
                else:
                    self.w(ind + "- ")
        elif tag == "a":
            self.hrefs.append(a.get("href") or "")
            self.w("[")
        elif tag == "img":
            self.w("![%s](%s)" % (a.get("alt") or "", a.get("src") or ""))
        elif tag == "hr":
            self.nl(2)
            self.w("---")
            self.nl(2)
        elif tag == "table":
            self.nl(2)
            self.rows = 0
        elif tag == "tr":
            self.row = []
        elif tag in ("td", "th"):
            self.cell = []

    def handle_endtag(self, tag):
        if tag in ("h1", "h2", "h3", "h4", "h5", "h6", "p"):
            self.nl(1 if (tag == "p" and self.lists) else 2)
        elif tag == "div":
            self.nl(1)
        elif tag in ("b", "strong"):
            self.w("**")
        elif tag in ("i", "em"):
            self.w("*")
        elif tag in ("s", "strike", "del"):
            self.w("~~")
        elif tag == "code" and not self.pre:
            self.w("`")
        elif tag == "pre":
            self.pre = False
            self.nl(1)
            self.w("```")
            self.nl(2)
        elif tag == "blockquote":
            self.quote = max(0, self.quote - 1)
            self.nl(2)
        elif tag in ("ul", "ol"):
            if self.lists:
                self.lists.pop()
            self.nl(1 if self.lists else 2)
        elif tag == "a":
            self.w("](%s)" % (self.hrefs.pop() if self.hrefs else ""))
        elif tag in ("td", "th"):
            if self.row is not None and self.cell is not None:
                self.row.append(re.sub(r"\s+", " ", "".join(self.cell)).strip().replace("|", "\\|"))
            self.cell = None
        elif tag == "tr":
            if self.row:
                self.nl(1)
                self.w("| " + " | ".join(self.row) + " |")
                if self.rows == 0:
                    self.nl(1)
                    self.w("|" + "---|" * len(self.row))
                self.rows += 1
            self.row = None
        elif tag == "table":
            self.nl(2)

    def handle_data(self, d):
        if self.pre:
            self.s += d
            return
        d = re.sub(r"\s+", " ", d)
        if self.cell is None and (not self.s or self.s.endswith("\n") or self.s.endswith("> ")):
            d = d.lstrip()
        self.w(d)

    def result(self):
        return re.sub(r"\n{3,}", "\n\n", self.s).strip() + "\n"


def to_markdown(note):
    p = HtmlToMd()
    p.feed(inline_images(note["html"]))
    p.close()
    head = "# %s\n\n" % (note["title"] or "Adsız not")
    if note.get("tags"):
        head += " ".join("#" + t.replace(" ", "_") for t in note["tags"]) + "\n\n"
    return head + p.result()


# ---------------------------------------------------------------- API işlevleri
def h_state(h, q):
    with db() as c:
        one = lambda sql, *a: c.execute(sql, a).fetchone()[0]
        alive = "deleted_at IS NULL"
        counts = {
            "all": one(f"SELECT count(*) FROM notes WHERE {alive}"),
            "favorites": one(f"SELECT count(*) FROM notes WHERE {alive} AND favorite=1"),
            "todo": one(f"SELECT count(*) FROM notes WHERE {alive} AND todo_open>0"),
            "reminders": one(f"SELECT count(*) FROM notes WHERE {alive} AND remind_at IS NOT NULL AND reminded=0"),
            "trash": one("SELECT count(*) FROM notes WHERE deleted_at IS NOT NULL"),
            "nofolder": one(f"SELECT count(*) FROM notes WHERE {alive} AND folder_id IS NULL"),
        }
        folders = [dict(r) for r in c.execute(
            "SELECT f.id,f.name,(SELECT count(*) FROM notes n WHERE n.folder_id=f.id AND n.deleted_at IS NULL) "
            "AS count FROM folders f")]
        folders.sort(key=lambda f: fold(f["name"]))
        tags = [{"tag": r[0], "count": r[1]} for r in c.execute(
            "SELECT t.tag,count(*) FROM note_tags t JOIN notes n ON n.id=t.note_id "
            "WHERE n.deleted_at IS NULL GROUP BY t.tag")]
        tags.sort(key=lambda t: fold(t["tag"]))
        templates = [dict(r) for r in c.execute("SELECT id,name FROM templates")]
        templates.sort(key=lambda t: fold(t["name"]))
    h.send_json({"counts": counts, "folders": folders, "tags": tags, "templates": templates, "now": now_ms(),
                 "exe": FROZEN, "version": VERSION})


def h_list(h, q):
    view = q.get("view", "all")
    folder = q.get("folder")
    tag = q.get("tag")
    sort = q.get("sort", "updated")
    terms = terms_of(q.get("q", ""))
    where = ["n.deleted_at IS NOT NULL" if view == "trash" else "n.deleted_at IS NULL"]
    args = []
    if view == "favorites":
        where.append("n.favorite=1")
    elif view == "todo":
        where.append("n.todo_open>0")
    elif view == "reminders":
        where.append("n.remind_at IS NOT NULL")
    if folder not in (None, ""):
        if folder == "0":
            where.append("n.folder_id IS NULL")
        else:
            where.append("n.folder_id=?")
            args.append(int(folder))
    if tag:
        where.append("n.id IN (SELECT note_id FROM note_tags WHERE tag=?)")
        args.append(tag)
    with db() as c:
        ranks = None
        if terms:
            ranks = {r[0]: r[1] for r in c.execute(
                "SELECT rowid, bm25(notes_fts, 10.0, 1.0, 6.0) FROM notes_fts WHERE notes_fts MATCH ?",
                (fts_query(terms),))}
            if not ranks:
                return h.send_json([])
            where.append("n.id IN (%s)" % ",".join(str(int(k)) for k in ranks))
        rows = c.execute(
            "SELECT n.id,n.title,n.text,n.folder_id,n.pinned,n.favorite,n.color,n.todo_open,n.todo_total,"
            "n.remind_at,n.reminded,n.created,n.updated,n.deleted_at,"
            "(SELECT group_concat(tag, char(31)) FROM note_tags t WHERE t.note_id=n.id) AS tags "
            "FROM notes n WHERE " + " AND ".join(where), args).fetchall()
    items = []
    for r in rows:
        d = dict(r)
        d["snippet"] = make_snippet(d.pop("text"), terms)
        d["tags"] = d["tags"].split("\x1f") if d["tags"] else []
        items.append(d)
    if view == "trash":
        items.sort(key=lambda x: -(x["deleted_at"] or 0))
    elif view == "reminders":
        items.sort(key=lambda x: (x["reminded"], x["remind_at"] if not x["reminded"] else -x["remind_at"]))
    elif ranks is not None:
        items.sort(key=lambda x: (-x["pinned"], ranks.get(x["id"], 0)))
    else:
        if sort == "title":
            items.sort(key=lambda x: fold(x["title"] or "~"))
        elif sort == "created":
            items.sort(key=lambda x: -(x["created"] or 0))
        else:
            items.sort(key=lambda x: -(x["updated"] or 0))
        items.sort(key=lambda x: -x["pinned"])
    h.send_json(items)


def h_get(h, q, nid):
    with db() as c:
        h.send_json(note_dict(c, int(nid)))


def h_create(h, q):
    b = h.read_json()
    t = now_ms()
    title = str(b.get("title") or "")
    html = str(b.get("html") or "")
    with db() as c:
        if b.get("template_id"):
            tr = c.execute("SELECT name,html FROM templates WHERE id=?", (int(b["template_id"]),)).fetchone()
            if tr:
                html = tr["html"]
                title = title or "%s – %s" % (tr["name"], dt.datetime.now().strftime("%d.%m.%Y"))
        folder = b.get("folder_id")
        folder = int(folder) if folder else None
        o, tot = count_todos(html)
        cur = c.execute(
            "INSERT INTO notes(title,html,text,folder_id,todo_open,todo_total,created,updated) VALUES(?,?,?,?,?,?,?,?)",
            (title, html, html_to_text(html), folder, o, tot, t, t))
        nid = cur.lastrowid
        set_tags(c, nid, b.get("tags"))
        fts_update(c, nid)
        h.send_json(note_dict(c, nid))


def h_update(h, q, nid):
    nid = int(nid)
    b = h.read_json()
    with db() as c:
        old = c.execute("SELECT * FROM notes WHERE id=?", (nid,)).fetchone()
        if not old:
            raise ApiError(404, "Not bulunamadı")
        sets, args = [], []
        content = False
        if ("title" in b and b["title"] != old["title"]) or ("html" in b and b["html"] != old["html"]):
            snapshot(c, nid, old["title"], old["html"])
        for k in ("title", "html", "text"):
            if k in b and str(b[k]) != (old[k] or ""):
                sets.append(k + "=?")
                args.append(str(b[k]))
                content = True
        for k in ("todo_open", "todo_total"):
            if k in b:
                sets.append(k + "=?")
                args.append(int(b[k] or 0))
        for k in ("pinned", "favorite"):
            if k in b:
                sets.append(k + "=?")
                args.append(1 if b[k] else 0)
        if "color" in b:
            sets.append("color=?")
            args.append(str(b["color"] or "")[:20])
        if "folder_id" in b:
            sets.append("folder_id=?")
            args.append(int(b["folder_id"]) if b["folder_id"] else None)
        if "remind_at" in b:
            sets.append("remind_at=?")
            args.append(int(b["remind_at"]) if b["remind_at"] else None)
            sets.append("reminded=0")
        if "tags" in b:
            set_tags(c, nid, b["tags"])
            content = True
        if content:
            sets.append("updated=?")
            args.append(now_ms())
        if sets:
            c.execute("UPDATE notes SET %s WHERE id=?" % ",".join(sets), args + [nid])
        if content:
            fts_update(c, nid)
        h.send_json(note_dict(c, nid))


def h_delete(h, q, nid):
    nid = int(nid)
    with db() as c:
        if q.get("permanent") == "1":
            purge_note(c, nid)
        else:
            c.execute("UPDATE notes SET deleted_at=? WHERE id=?", (now_ms(), nid))
    if q.get("permanent") == "1":
        cleanup_images()
    h.send_json({"ok": True})


def h_restore(h, q, nid):
    with db() as c:
        c.execute("UPDATE notes SET deleted_at=NULL WHERE id=?", (int(nid),))
        h.send_json(note_dict(c, int(nid)))


def h_duplicate(h, q, nid):
    t = now_ms()
    with db() as c:
        o = c.execute("SELECT * FROM notes WHERE id=?", (int(nid),)).fetchone()
        if not o:
            raise ApiError(404, "Not bulunamadı")
        cur = c.execute(
            "INSERT INTO notes(title,html,text,folder_id,color,todo_open,todo_total,created,updated) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            ((o["title"] or "Adsız not") + " (kopya)", o["html"], o["text"], o["folder_id"], o["color"],
             o["todo_open"], o["todo_total"], t, t))
        new = cur.lastrowid
        set_tags(c, new, [r[0] for r in c.execute("SELECT tag FROM note_tags WHERE note_id=?", (int(nid),))])
        fts_update(c, new)
        h.send_json(note_dict(c, new))


def h_empty_trash(h, q):
    with db() as c:
        for (nid,) in c.execute("SELECT id FROM notes WHERE deleted_at IS NOT NULL").fetchall():
            purge_note(c, nid)
    cleanup_images()
    h.send_json({"ok": True})


def h_versions(h, q, nid):
    with db() as c:
        h.send_json([dict(r) for r in c.execute(
            "SELECT id,title,saved_at,length(html) AS size FROM versions WHERE note_id=? ORDER BY saved_at DESC",
            (int(nid),))])


def h_version_get(h, q, vid):
    with db() as c:
        r = c.execute("SELECT * FROM versions WHERE id=?", (int(vid),)).fetchone()
        if not r:
            raise ApiError(404, "Sürüm bulunamadı")
        h.send_json(dict(r))


def h_version_restore(h, q, vid):
    with db() as c:
        v = c.execute("SELECT * FROM versions WHERE id=?", (int(vid),)).fetchone()
        if not v:
            raise ApiError(404, "Sürüm bulunamadı")
        cur = c.execute("SELECT title,html FROM notes WHERE id=?", (v["note_id"],)).fetchone()
        if not cur:
            raise ApiError(404, "Not bulunamadı")
        snapshot(c, v["note_id"], cur["title"], cur["html"], force=True)
        o, tot = count_todos(v["html"])
        c.execute("UPDATE notes SET title=?,html=?,text=?,todo_open=?,todo_total=?,updated=? WHERE id=?",
                  (v["title"], v["html"], html_to_text(v["html"]), o, tot, now_ms(), v["note_id"]))
        fts_update(c, v["note_id"])
        h.send_json(note_dict(c, v["note_id"]))


def h_folder_create(h, q):
    name = str(h.read_json().get("name") or "").strip()[:80]
    if not name:
        raise ApiError(400, "Klasör adı boş olamaz")
    with db() as c:
        cur = c.execute("INSERT INTO folders(name,created) VALUES(?,?)", (name, now_ms()))
        h.send_json({"id": cur.lastrowid, "name": name})


def h_folder_update(h, q, fid):
    name = str(h.read_json().get("name") or "").strip()[:80]
    if not name:
        raise ApiError(400, "Klasör adı boş olamaz")
    with db() as c:
        c.execute("UPDATE folders SET name=? WHERE id=?", (name, int(fid)))
    h.send_json({"ok": True})


def h_folder_delete(h, q, fid):
    with db() as c:
        c.execute("UPDATE notes SET folder_id=NULL WHERE folder_id=?", (int(fid),))
        c.execute("DELETE FROM folders WHERE id=?", (int(fid),))
    h.send_json({"ok": True})


def h_tag_rename(h, q):
    b = h.read_json()
    old, new = str(b.get("old") or ""), norm_tags([b.get("new")])
    with db() as c:
        ids = [r[0] for r in c.execute("SELECT note_id FROM note_tags WHERE tag=?", (old,))]
        for nid in ids:
            c.execute("DELETE FROM note_tags WHERE note_id=? AND tag=?", (nid, old))
            if new:
                c.execute("INSERT OR IGNORE INTO note_tags(note_id,tag) VALUES(?,?)", (nid, new[0]))
            fts_update(c, nid)
    h.send_json({"ok": True, "count": len(ids)})


def h_template_create(h, q):
    b = h.read_json()
    name = str(b.get("name") or "").strip()[:80]
    if not name:
        raise ApiError(400, "Şablon adı boş olamaz")
    with db() as c:
        cur = c.execute("INSERT INTO templates(name,html,created) VALUES(?,?,?)",
                        (name, str(b.get("html") or ""), now_ms()))
        h.send_json({"id": cur.lastrowid, "name": name})


def h_template_update(h, q, tid):
    name = str(h.read_json().get("name") or "").strip()[:80]
    if not name:
        raise ApiError(400, "Şablon adı boş olamaz")
    with db() as c:
        c.execute("UPDATE templates SET name=? WHERE id=?", (name, int(tid)))
    h.send_json({"ok": True})


def h_template_delete(h, q, tid):
    with db() as c:
        c.execute("DELETE FROM templates WHERE id=?", (int(tid),))
    h.send_json({"ok": True})


def h_upload(h, q):
    ctype = (h.headers.get("Content-Type") or "").split(";")[0].strip().lower()
    ext = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif",
           "image/webp": "webp", "image/bmp": "bmp"}.get(ctype)
    if not ext:
        raise ApiError(400, "Desteklenmeyen resim türü")
    data = h.read_body(MAX_UPLOAD)
    if not data:
        raise ApiError(400, "Boş dosya")
    name = "%s.%s" % (uuid.uuid4().hex, ext)
    with open(os.path.join(IMG_DIR, name), "wb") as f:
        f.write(data)
    h.send_json({"url": "/images/" + name})


def h_export(h, q, nid):
    fmt = q.get("fmt", "html")
    with db() as c:
        note = note_dict(c, int(nid))
        fr = c.execute("SELECT name FROM folders WHERE id=?", (note["folder_id"],)).fetchone() if note["folder_id"] else None
    fname = safe_name(note["title"] or "Adsiz_not")
    if fmt == "md":
        h.send_download(to_markdown(note).encode("utf-8"), "text/markdown; charset=utf-8", fname + ".md")
    elif fmt == "doc":
        h.send_download(standalone_html(note, "doc", fr["name"] if fr else "").encode("utf-8"),
                        "application/msword", fname + ".doc")
    elif fmt == "print":
        h.send_bytes(standalone_html(note, "print", fr["name"] if fr else "").encode("utf-8"),
                     "text/html; charset=utf-8")
    else:
        h.send_download(standalone_html(note, "html", fr["name"] if fr else "").encode("utf-8"),
                        "text/html; charset=utf-8", fname + ".html")


def h_export_all(h, q):
    buf = BytesIO()
    with db() as c:
        folders = {r["id"]: r["name"] for r in c.execute("SELECT id,name FROM folders")}
        ids = [r[0] for r in c.execute("SELECT id FROM notes WHERE deleted_at IS NULL ORDER BY id")]
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for nid in ids:
                n = note_dict(c, nid)
                fname = folders.get(n["folder_id"], "Klasorsuz")
                base = "%s/%s_%d" % (safe_name(fname, 60), safe_name(n["title"] or "Adsiz_not", 70), nid)
                z.writestr(base + ".html", standalone_html(n, "html", folders.get(n["folder_id"], "")))
                z.writestr(base + ".md", to_markdown(n))
    h.send_download(buf.getvalue(), "application/zip",
                    "Notlarim_%s.zip" % dt.datetime.now().strftime("%Y-%m-%d"))


def h_backups(h, q):
    h.send_json({"backups": list_backups(), "folder": BACKUP_DIR})


def h_backup_now(h, q):
    h.send_json({"name": make_backup("elle")})


def h_backup_restore(h, q):
    restore_backup(h.read_json().get("name"))
    h.send_json({"ok": True})


def islerim_dir():
    """Yanda çalışan İşlerim uygulamasının veri klasörü (Belgeler\\Islerim)."""
    if os.environ.get("ISLERIM_DIR"):
        return os.environ["ISLERIM_DIR"]
    import ctypes
    buf = ctypes.create_unicode_buffer(520)
    ctypes.windll.shell32.SHGetFolderPathW(None, 5, None, 0, buf)
    return os.path.join(buf.value, "Islerim")


def h_islerim(h, q):
    """Seçilen kayıtları İşlerim'in Gelen klasörüne bırakır; İşlerim açıkken ya da ilk açılışta alır."""
    d = h.read_json()
    kayitlar = d.get("kayitlar")
    if d.get("ne") not in ("is", "bilgi") or not isinstance(kayitlar, list) or not kayitlar:
        raise ApiError(400, "Gönderilecek kayıt yok")
    kok = islerim_dir()
    if not os.path.isdir(kok):
        raise ApiError(404, "İşlerim bu bilgisayarda bulunamadı. Önce İşlerim'i bir kez açın.")
    gelen = os.path.join(kok, "Gelen")
    os.makedirs(gelen, exist_ok=True)
    yol = os.path.join(gelen, "notlarim_%d.json" % time.time_ns())
    with open(yol + ".tmp", "w", encoding="utf-8") as f:
        json.dump({"ne": d["ne"], "kayitlar": kayitlar}, f, ensure_ascii=False)
    os.replace(yol + ".tmp", yol)
    h.send_json({"adet": len(kayitlar)})


def attach_path(url):
    """'/files/<id>/<ad>' biçimindeki ek adresini diskteki yola çevirir."""
    m = re.fullmatch(r"/files/([0-9a-f]{32})/([^/\\]+)", unquote(str(url or "")))
    if not m:
        raise ApiError(400, "Geçersiz ek")
    fp = os.path.join(FILE_DIR, m.group(1), safe_name(m.group(2), 120))
    if not os.path.isfile(fp):
        raise ApiError(404, "Ek dosyası bulunamadı")
    return fp


def h_attach(h, q):
    name = safe_name(q.get("name") or "dosya", 120)
    data = h.read_body(MAX_UPLOAD)
    if not data:
        raise ApiError(400, "Boş dosya")
    fid = uuid.uuid4().hex
    os.makedirs(os.path.join(FILE_DIR, fid))
    with open(os.path.join(FILE_DIR, fid, name), "wb") as f:
        f.write(data)
    h.send_json({"url": "/files/%s/%s" % (fid, quote(name)), "name": name, "size": len(data)})


def h_open_file(h, q):
    b = h.read_json()
    fp = attach_path(b.get("url"))
    if b.get("folder"):
        subprocess.Popen(["explorer", "/select,", fp])
    else:
        os.startfile(fp)
    h.send_json({"ok": True})


def h_open_folder(h, q):
    path = {"yedekler": BACKUP_DIR, "veri": DATA_DIR}.get(q.get("which"), DATA_DIR)
    os.startfile(path)
    h.send_json({"ok": True})


def h_events(h, q):
    since = int(q.get("since") or 0)
    with EVENTS_LOCK:
        ev = [e for e in EVENTS if e["ts"] > since]
    h.send_json({"events": ev, "now": now_ms()})


def h_startup(h, q):
    """Windows açılışında arka planda başlatma (yalnız exe sürümünde)."""
    if not FROZEN:
        raise ApiError(400, "Bu ayar yalnız kurulu sürümde kullanılabilir")
    import kurulum
    if h.command == "POST":
        kurulum.set_startup(bool(h.read_json().get("on")))
    h.send_json({"on": kurulum.startup_enabled()})


def h_shutdown(h, q):
    h.send_json({"ok": True})
    STOP.set()
    threading.Thread(target=SERVER.shutdown, daemon=True).start()


ROUTES = [
    ("GET", r"/api/state", h_state),
    ("GET", r"/api/notes", h_list),
    ("POST", r"/api/notes", h_create),
    ("GET", r"/api/notes/(\d+)", h_get),
    ("PUT", r"/api/notes/(\d+)", h_update),
    ("DELETE", r"/api/notes/(\d+)", h_delete),
    ("POST", r"/api/notes/(\d+)/restore", h_restore),
    ("POST", r"/api/notes/(\d+)/duplicate", h_duplicate),
    ("GET", r"/api/notes/(\d+)/versions", h_versions),
    ("GET", r"/api/notes/(\d+)/export", h_export),
    ("GET", r"/api/versions/(\d+)", h_version_get),
    ("POST", r"/api/versions/(\d+)/restore", h_version_restore),
    ("POST", r"/api/trash/empty", h_empty_trash),
    ("POST", r"/api/folders", h_folder_create),
    ("PUT", r"/api/folders/(\d+)", h_folder_update),
    ("DELETE", r"/api/folders/(\d+)", h_folder_delete),
    ("POST", r"/api/tags/rename", h_tag_rename),
    ("POST", r"/api/templates", h_template_create),
    ("PUT", r"/api/templates/(\d+)", h_template_update),
    ("DELETE", r"/api/templates/(\d+)", h_template_delete),
    ("POST", r"/api/upload", h_upload),
    ("GET", r"/api/export-all", h_export_all),
    ("GET", r"/api/backups", h_backups),
    ("POST", r"/api/backups", h_backup_now),
    ("POST", r"/api/backups/restore", h_backup_restore),
    ("POST", r"/api/open-folder", h_open_folder),
    ("POST", r"/api/attach", h_attach),
    ("POST", r"/api/open-file", h_open_file),
    ("POST", r"/api/islerim", h_islerim),
    ("GET", r"/api/events", h_events),
    ("GET", r"/api/startup", h_startup),
    ("POST", r"/api/startup", h_startup),
    ("POST", r"/api/shutdown", h_shutdown),
]

STATIC_TYPES = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8", ".svg": "image/svg+xml",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp", ".ico": "image/x-icon",
}
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
       "img-src 'self' data: blob: http: https:; connect-src 'self'; object-src 'none'; base-uri 'none'")
ALLOWED_HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}


class Handler(BaseHTTPRequestHandler):
    server_version = "Notlarim/1.0"

    def log_message(self, fmt, *args):
        pass

    # --- yanıt yardımcıları
    def send_bytes(self, data, ctype, code=200, headers=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def send_json(self, obj, code=200):
        self.send_bytes(json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                        "application/json; charset=utf-8", code, {"Cache-Control": "no-store"})

    def send_download(self, data, ctype, filename):
        ascii_name = re.sub(r"[^\w.\-]", "_", filename.encode("ascii", "ignore").decode()) or "dosya"
        self.send_bytes(data, ctype, headers={
            "Content-Disposition": "attachment; filename=\"%s\"; filename*=UTF-8''%s" % (ascii_name, quote(filename))})

    def read_body(self, limit=MAX_JSON):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise ApiError(413, "İstek çok büyük")
        return self.rfile.read(n) if n else b""

    def read_json(self):
        raw = self.read_body()
        try:
            v = json.loads(raw or b"{}")
        except ValueError:
            raise ApiError(400, "Geçersiz JSON")
        if not isinstance(v, dict):
            raise ApiError(400, "Geçersiz istek")
        return v

    # --- yönlendirme
    def do_GET(self):
        self.dispatch("GET")

    def do_HEAD(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def dispatch(self, method):
        try:
            if self.headers.get("Host", "") not in ALLOWED_HOSTS:
                raise ApiError(403, "Geçersiz istek")
            u = urlparse(self.path)
            path = unquote(u.path)
            q = {k: v[-1] for k, v in parse_qs(u.query).items()}
            if path.startswith("/api/"):
                for m, rx, fn in ROUTES:
                    if m == method:
                        mt = re.fullmatch(rx, path)
                        if mt:
                            return fn(self, q, *mt.groups())
                raise ApiError(404, "Bulunamadı")
            if method != "GET":
                raise ApiError(405, "İzin verilmeyen işlem")
            self.serve_static(path)
        except ApiError as e:
            self.send_json({"error": e.msg}, e.code)
        except (ConnectionError, BrokenPipeError):
            pass
        except Exception as e:
            log.exception("İstek hatası: %s %s", method, self.path)
            try:
                self.send_json({"error": "Sunucu hatası: %s" % e}, 500)
            except Exception:
                pass

    def serve_static(self, path):
        headers = {"Cache-Control": "no-cache"}
        if path in ("/", "/index.html"):
            fp = os.path.join(STATIC_DIR, "index.html")
            headers["Content-Security-Policy"] = CSP
        elif path.startswith("/static/"):
            fp = os.path.normpath(os.path.join(STATIC_DIR, path[len("/static/"):]))
            if not fp.startswith(STATIC_DIR + os.sep):
                raise ApiError(404, "Bulunamadı")
        else:
            m = re.fullmatch(r"/images/([\w\-]+\.(?:png|jpe?g|gif|webp|bmp))", path)
            if not m:
                raise ApiError(404, "Bulunamadı")
            fp = os.path.join(IMG_DIR, m.group(1))
            headers = {"Cache-Control": "max-age=31536000, immutable"}
        if not os.path.isfile(fp):
            raise ApiError(404, "Bulunamadı")
        with open(fp, "rb") as f:
            data = f.read()
        self.send_bytes(data, STATIC_TYPES.get(os.path.splitext(fp)[1].lower(), "application/octet-stream"),
                        headers=headers)


# ---------------------------------------------------------------- başlatma
def port_in_use():
    try:
        with socket.create_connection((HOST, PORT), timeout=0.5):
            return True
    except OSError:
        return False


def open_ui():
    """Edge/Chrome'u uygulama penceresi olarak açar; bulunamazsa varsayılan tarayıcıyı kullanır."""
    pf86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
    pf = os.environ.get("ProgramFiles", r"C:\Program Files")
    local = os.environ.get("LOCALAPPDATA", "")
    candidates = [
        os.path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
        os.path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
        os.path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
        os.path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
        os.path.join(local, "Google", "Chrome", "Application", "chrome.exe"),
    ]
    for exe in candidates:
        if exe and os.path.isfile(exe):
            try:
                subprocess.Popen([exe, "--app=" + URL, "--window-size=1440,900"])
                return
            except OSError:
                pass
    import webbrowser
    webbrowser.open(URL)


def main():
    no_browser = "--no-browser" in sys.argv
    if port_in_use():
        # Uygulama zaten çalışıyor: sadece pencereyi aç.
        if not no_browser:
            open_ui()
        return
    global SERVER
    init_db()
    purge_old_trash()
    cleanup_images()
    SERVER = ThreadingHTTPServer((HOST, PORT), Handler)
    SERVER.daemon_threads = True
    threading.Thread(target=reminder_loop, daemon=True).start()
    threading.Thread(target=backup_loop, daemon=True).start()
    log.info("%s başlatıldı: %s", APP_NAME, URL)
    print("%s çalışıyor: %s  (kapatmak için Ctrl+C)" % (APP_NAME, URL))
    if not no_browser:
        threading.Timer(0.5, open_ui).start()
    try:
        SERVER.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        STOP.set()
        SERVER.server_close()
        log.info("%s kapatıldı", APP_NAME)


if __name__ == "__main__":
    main()
