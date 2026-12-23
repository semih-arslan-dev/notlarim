# -*- coding: utf-8 -*-
"""Notlarım.exe'nin kendini kurması, güncellemesi, kaldırması ve Windows açılışında başlaması.

Yalnız exe olarak çalışırken kullanılır; Notlarim.pyw ile çalıştırma bundan etkilenmez.
Testte gerçek klasörlere dokunmamak için: NOTLARIM_DIR, NOTLARIM_PROGRAM_DIR, NOTLARIM_SHORTCUT_DIR, NOTLARIM_PORT.
"""
import base64
import ctypes
import os
import shutil
import sqlite3
import subprocess
import sys
import time
import urllib.request

import app

FROZEN = bool(getattr(sys, "frozen", False))
LOCAL = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
PROG_DIR = os.environ.get("NOTLARIM_PROGRAM_DIR") or os.path.join(LOCAL, "Programs", "Notlarim")
PROG_EXE = os.path.join(PROG_DIR, "Notlarim.exe")
TEST_DIR = os.environ.get("NOTLARIM_SHORTCUT_DIR")
UNINST_KEY = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Notlarim"
NO_WINDOW = 0x08000000


def message(text, flags=0x40):
    if TEST_DIR:
        app.log.info("Mesaj: %s", text)
        return 0
    return ctypes.windll.user32.MessageBoxW(None, text, app.APP_NAME, flags)


def powershell(script):
    enc = base64.b64encode(script.encode("utf-16-le")).decode()
    return subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", enc],
                          creationflags=NO_WINDOW, capture_output=True, timeout=60)


def ps_quote(s):
    return "'" + s.replace("'", "''") + "'"


# ---------------------------------------------------------------- kısayollar
def folder(csidl, test_name):
    if TEST_DIR:
        return os.path.join(TEST_DIR, test_name)
    buf = ctypes.create_unicode_buffer(520)
    ctypes.windll.shell32.SHGetFolderPathW(None, csidl, None, 0, buf)
    return buf.value


def desktop_link():
    return os.path.join(folder(0x10, "Masaustu"), "Notlarım.lnk")


def menu_link():
    return os.path.join(folder(0x02, "Baslat"), "Notlarım.lnk")


def startup_link():
    return os.path.join(folder(0x07, "Baslangic"), "Notlarım (arka plan).lnk")


def make_shortcut(lnk, args=""):
    """WScript.Shell dosya adındaki Türkçe harfi bozabilir: önce ASCII adla kaydet, sonra adlandır."""
    os.makedirs(os.path.dirname(lnk), exist_ok=True)
    tmp = os.path.join(os.path.dirname(lnk), "Notlarim_gecici.lnk")
    powershell(f"$s=(New-Object -ComObject WScript.Shell).CreateShortcut({ps_quote(tmp)}); "
               f"$s.TargetPath={ps_quote(PROG_EXE)}; $s.Arguments={ps_quote(args)}; "
               f"$s.WorkingDirectory={ps_quote(PROG_DIR)}; $s.IconLocation={ps_quote(PROG_EXE + ',0')}; "
               f"$s.Description='Notlarım - not alma uygulaması'; $s.Save()")
    if not os.path.isfile(tmp):
        return False
    os.replace(tmp, lnk)
    return True


def shortcut_args(lnk):
    if not os.path.isfile(lnk):
        return ""
    tmp = os.path.join(app.DATA_DIR, "kisayol_oku.lnk")
    try:
        shutil.copyfile(lnk, tmp)
        r = powershell(f"$s=(New-Object -ComObject WScript.Shell).CreateShortcut({ps_quote(tmp)}); "
                       "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s.Arguments))")
        return base64.b64decode(r.stdout.strip() or b"").decode("utf-8", "replace")
    except (OSError, ValueError, subprocess.SubprocessError):
        return ""
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def startup_enabled():
    return os.path.isfile(startup_link())


def set_startup(on):
    if on:
        if not make_shortcut(startup_link(), "--no-browser"):
            raise app.ApiError(500, "Başlangıç kısayolu oluşturulamadı")
    elif startup_enabled():
        os.remove(startup_link())


# ---------------------------------------------------------------- eski (Python'lu) sürümün notları
def old_data_dir():
    for lnk in (desktop_link(), startup_link()):
        parts = shortcut_args(lnk).split('"')
        if len(parts) > 1 and parts[1].lower().endswith("notlarim.pyw"):
            d = os.path.join(os.path.dirname(parts[1]), "data")
            if os.path.isfile(os.path.join(d, "notlar.db")):
                return d
    return None


def copy_old_data(src):
    """Eski notları kopyalar; eski klasöre yazmaz. Veritabanı en son yerine konur, yarım kopya kalmaz."""
    for name, dst in (("images", app.IMG_DIR), ("dosyalar", app.FILE_DIR)):
        if os.path.isdir(os.path.join(src, name)):
            shutil.copytree(os.path.join(src, name), dst, dirs_exist_ok=True)
    tmp = app.DB_PATH + ".kopya"
    if os.path.exists(tmp):
        os.remove(tmp)
    a, b = sqlite3.connect(os.path.join(src, "notlar.db")), sqlite3.connect(tmp)
    try:
        a.backup(b)
    finally:
        a.close()
        b.close()
    os.replace(tmp, app.DB_PATH)
    app.log.info("Eski sürümün notları kopyalandı: %s", src)


# ---------------------------------------------------------------- kurulum / kaldırma
def stop_running():
    """Çalışan Notlarım'ı düzgünce kapatır. Kapı başka bir programdaysa ya da kapanmazsa False."""
    if not app.port_in_use():
        return True
    try:
        with urllib.request.urlopen(app.URL + "api/state", timeout=5) as r:
            if b'"templates"' not in r.read():
                return False
        urllib.request.urlopen(urllib.request.Request(app.URL + "api/shutdown", data=b"{}", method="POST"), timeout=5).read()
    except OSError:
        return False
    end = time.time() + 15
    while time.time() < end:
        if not app.port_in_use():
            return True
        time.sleep(0.3)
    return False


def installed():
    return os.path.normcase(os.path.abspath(sys.executable)) == os.path.normcase(os.path.abspath(PROG_EXE))


def register():
    if TEST_DIR:
        return
    import winreg
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, UNINST_KEY) as k:
        for n, v in {"DisplayName": app.APP_NAME, "DisplayVersion": app.VERSION, "Publisher": app.APP_NAME,
                     "DisplayIcon": PROG_EXE, "InstallLocation": PROG_DIR,
                     "UninstallString": f'"{PROG_EXE}" --kaldir'}.items():
            winreg.SetValueEx(k, n, 0, winreg.REG_SZ, v)
        for n in ("NoModify", "NoRepair"):
            winreg.SetValueEx(k, n, 0, winreg.REG_DWORD, 1)


def install():
    old = None if os.path.exists(app.DB_PATH) else old_data_dir()
    if not stop_running():
        message("Notlarım kurulamadı: çalışan eski sürüm kapatılamadı ya da 8765 numaralı bağlantı noktasını başka "
                "bir program kullanıyor.\n\nNotlarım açıksa ayarlar menüsünden tamamen kapatıp yeniden deneyin.", 0x10)
        return
    os.makedirs(PROG_DIR, exist_ok=True)
    for i in range(60):
        try:
            shutil.copy2(sys.executable, PROG_EXE)
            break
        except PermissionError:
            if i == 59:
                raise
            time.sleep(0.25)
    if old:
        copy_old_data(old)
    make_shortcut(desktop_link())
    make_shortcut(menu_link())
    if startup_enabled():
        set_startup(True)  # eski kayıt yeni programı göstersin
    register()
    app.log.info("Kuruldu: %s (sürüm %s)", PROG_EXE, app.VERSION)
    # Yeni kopya kendi geçici klasörünü açmalı; yoksa bu süreç kapanınca dosyaları silinir.
    env = {k: v for k, v in os.environ.items() if not k.startswith(("_PYI", "_MEIPASS"))}
    env["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
    subprocess.Popen([PROG_EXE] + [a for a in sys.argv[1:] if a == "--no-browser"], env=env, cwd=PROG_DIR, close_fds=True)


def uninstall():
    if message("Notlarım bu bilgisayardan kaldırılsın mı?\n\nNotlarınız silinmez; şu klasörde kalır:\n" + app.DATA_DIR,
               0x4 | 0x20) == 7:
        return
    stop_running()
    for lnk in (desktop_link(), menu_link(), startup_link()):
        if os.path.isfile(lnk):
            os.remove(lnk)
    if not TEST_DIR:
        import winreg
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, UNINST_KEY)
        except OSError:
            pass
    message("Notlarım kaldırıldı. Notlarınız saklandı.")
    # Çalışan exe kendini silemez: kapandıktan sonra yalnız program dosyasını sil, klasör boşsa kaldır.
    subprocess.Popen(f'cmd /c ping 127.0.0.1 -n 5 >nul & del /q "{PROG_EXE}" & rmdir "{PROG_DIR}"',
                     creationflags=NO_WINDOW, cwd=os.environ.get("TEMP") or "C:\\")


def handled():
    """Exe açılışında kurulum ya da kaldırma yapıldıysa True döner; uygulama başlatılmaz."""
    if not FROZEN:
        return False
    if "--kaldir" in sys.argv:
        uninstall()
        return True
    if installed():
        return False
    try:
        install()
    except Exception as e:
        app.log.exception("Kurulum hatası")
        message(f"Notlarım kurulamadı: {e}", 0x10)
    return True
