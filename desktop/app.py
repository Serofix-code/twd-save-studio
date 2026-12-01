"""TWD Save Studio desktop app.

Wraps the web editor in a native window (Edge WebView2 through pywebview)
and adds what a browser page cannot do:
  * finds the save folder and the game install by itself and loads the saves
    as soon as the window opens,
  * saves straight back into the folder (with a backup of every file first),
  * shows the game's own decision artwork, read from the local install.
"""
import base64
import ctypes
import datetime
import io
import json
import os
import re
import shutil
import sys
import threading
import uuid

import webview

APP_NAME = 'TWD Save Studio'
GAME_DIR_NAME = 'The Walking Dead The Telltale Definitive Series'
SAVE_SUBDIR = os.path.join('Telltale Games', 'The Walking Dead Definitive')
SAVE_NAME_RE = re.compile(
    r'^(?:(wd[1-4m])_saveslot\d+\.bundle'
    r'|_wd[1-4m]_saveslot\d+_id\.estore'
    r'|_wd[1-4m]_saveslot\d+_id_page\d+\.epage'
    r'|_wd[1-4m]_saveslot\d+_(?:autosave|checkpoint\d+)\.bundle'
    r'|[\w .-]+\.prop)$', re.I)
BACKUP_DIR = 'TWD Save Studio backups'


def resource_root():
    if getattr(sys, 'frozen', False):
        return os.path.join(sys._MEIPASS, 'web')
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def app_data_dir():
    base = os.environ.get('LOCALAPPDATA') or os.path.expanduser('~')
    path = os.path.join(base, APP_NAME)
    os.makedirs(path, exist_ok=True)
    return path


# ------------------------------------------------------------- detection --

def documents_folder():
    """The real Documents folder, including OneDrive redirection."""
    try:
        class GUID(ctypes.Structure):
            _fields_ = [('a', ctypes.c_uint32), ('b', ctypes.c_uint16), ('c', ctypes.c_uint16), ('d', ctypes.c_ubyte * 8)]
        u = uuid.UUID('{FDD39AD0-238F-46AF-ADB4-6C85480369C7}')  # FOLDERID_Documents
        g = GUID(u.fields[0], u.fields[1], u.fields[2], (ctypes.c_ubyte * 8)(*u.bytes[8:]))
        p = ctypes.c_wchar_p()
        if ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(g), 0, None, ctypes.byref(p)) == 0:
            path = p.value
            ctypes.windll.ole32.CoTaskMemFree(p)
            return path
    except Exception:
        pass
    return os.path.join(os.path.expanduser('~'), 'Documents')


def find_save_dirs():
    candidates = [os.path.join(documents_folder(), SAVE_SUBDIR),
                  os.path.join(os.path.expanduser('~'), 'Documents', SAVE_SUBDIR),
                  os.path.join(os.path.expanduser('~'), 'OneDrive', 'Documents', SAVE_SUBDIR)]
    seen, out = set(), []
    for c in candidates:
        k = os.path.normcase(os.path.abspath(c))
        if k not in seen and os.path.isdir(c):
            seen.add(k)
            out.append(c)
    return out


def steam_libraries():
    roots = []
    try:
        import winreg
        for hive, key, val in ((winreg.HKEY_CURRENT_USER, r'Software\Valve\Steam', 'SteamPath'),
                               (winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\WOW6432Node\Valve\Steam', 'InstallPath')):
            try:
                with winreg.OpenKey(hive, key) as k:
                    roots.append(winreg.QueryValueEx(k, val)[0])
            except OSError:
                pass
    except ImportError:
        pass
    roots.append(r'C:\Program Files (x86)\Steam')
    libs = []
    for r in roots:
        r = os.path.normpath(r)
        if r not in libs:
            libs.append(r)
        vdf = os.path.join(r, 'steamapps', 'libraryfolders.vdf')
        try:
            with open(vdf, encoding='utf-8', errors='replace') as f:
                for m in re.finditer(r'"path"\s+"([^"]+)"', f.read()):
                    p = os.path.normpath(m.group(1).replace('\\\\', '\\'))
                    if p not in libs:
                        libs.append(p)
        except OSError:
            pass
    return libs


def is_game_dir(path):
    return bool(path) and os.path.isfile(os.path.join(path, 'Archives', 'WDC_pc_Menu_txmesh.ttarch2'))


def find_game_dir():
    for lib in steam_libraries():
        p = os.path.join(lib, 'steamapps', 'common', GAME_DIR_NAME)
        if is_game_dir(p):
            return p
    return None


# ------------------------------------------------------------------- API --

class Api:
    def __init__(self):
        self._window = None
        self._data_dir = app_data_dir()
        self._settings_path = os.path.join(self._data_dir, 'settings.json')
        self._settings = self._load_settings()
        self._cache_dir = os.path.join(self._data_dir, 'images')
        self._img_lock = threading.Lock()
        self._archives = {}
        self._image_index = None

    # settings
    def _load_settings(self):
        try:
            with open(self._settings_path, encoding='utf-8') as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    def _save_settings(self):
        tmp = self._settings_path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(self._settings, f, indent=1)
        os.replace(tmp, self._settings_path)

    # folders
    def detect(self):
        saves = self._settings.get('saveDir')
        if not (saves and os.path.isdir(saves)):
            found = find_save_dirs()
            saves = found[0] if found else None
        game = self._settings.get('gameDir')
        if not is_game_dir(game):
            game = find_game_dir()
        return {'saveDir': saves, 'gameDir': game, 'images': bool(game), 'version': APP_VERSION}

    def choose_save_folder(self):
        start = self._settings.get('saveDir') or os.path.join(documents_folder(), 'Telltale Games')
        res = self._window.create_file_dialog(webview.FOLDER_DIALOG, directory=start if os.path.isdir(start) else '')
        if not res:
            return None
        path = res[0] if isinstance(res, (list, tuple)) else res
        self._settings['saveDir'] = path
        self._save_settings()
        return path

    def choose_game_folder(self):
        res = self._window.create_file_dialog(webview.FOLDER_DIALOG)
        if not res:
            return None
        path = res[0] if isinstance(res, (list, tuple)) else res
        if not is_game_dir(path):
            return {'error': 'That folder does not contain the game (Archives\\WDC_pc_Menu_txmesh.ttarch2 is missing).'}
        self._settings['gameDir'] = path
        self._save_settings()
        self._archives.clear()
        return path

    def open_folder(self, path):
        if path and os.path.isdir(path):
            os.startfile(path)

    # saves
    def read_saves(self, folder):
        if not folder or not os.path.isdir(folder):
            return {'error': 'Folder not found: %s' % folder}
        files = {}
        for name in sorted(os.listdir(folder)):
            p = os.path.join(folder, name)
            if os.path.isfile(p) and re.search(r'\.(bundle|estore|epage|prop)$', name, re.I) and os.path.getsize(p) < 64 << 20:
                with open(p, 'rb') as f:
                    files[name] = base64.b64encode(f.read()).decode('ascii')
        return {'folder': folder, 'name': os.path.basename(folder), 'files': files}

    def write_saves(self, folder, files):
        """files: {name: base64}. Backs up the current versions, then writes."""
        if not folder or not os.path.isdir(folder):
            return {'error': 'Folder not found: %s' % folder}
        data = {}
        for name, b64 in files.items():
            if os.path.basename(name) != name or not SAVE_NAME_RE.match(name):
                return {'error': 'Refusing to write unexpected file name: %s' % name}
            data[name] = base64.b64decode(b64)
        stamp = datetime.datetime.now().strftime('%Y-%m-%d-%H-%M-%S')
        backup = os.path.join(folder, BACKUP_DIR, stamp)
        os.makedirs(backup, exist_ok=True)
        for name in data:
            src = os.path.join(folder, name)
            if os.path.isfile(src):
                shutil.copy2(src, os.path.join(backup, name))
        for name, b in data.items():
            dst = os.path.join(folder, name)
            tmp = dst + '.twdss-tmp'
            with open(tmp, 'wb') as f:
                f.write(b)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, dst)
            with open(dst, 'rb') as f:
                if f.read() != b:
                    return {'error': 'Verification failed for %s. Your backup is in %s' % (name, backup)}
        return {'ok': True, 'backup': backup, 'backupName': BACKUP_DIR + '/' + stamp, 'count': len(data)}

    # images
    def image(self, name, kind='decision'):
        """Return a PNG data URL for a texture from the local game install."""
        if not re.fullmatch(r'[a-z0-9_]+', name or ''):
            return None
        cutout = kind == 'cutout'
        cached = os.path.join(self._cache_dir, name + ('.png' if cutout else '.jpg'))
        try:
            if not os.path.isfile(cached):
                with self._img_lock:
                    if not os.path.isfile(cached):
                        self._extract(name, kind, cached)
            with open(cached, 'rb') as f:
                mime = 'image/png' if cutout else 'image/jpeg'
                return 'data:%s;base64,%s' % (mime, base64.b64encode(f.read()).decode('ascii'))
        except Exception as e:  # missing texture, unreadable archive, ...
            sys.stderr.write('image %s: %s\n' % (name, e))
            return None

    def _image_info(self):
        if self._image_index is None:
            with open(os.path.join(resource_root(), 'data', 'images.json'), encoding='utf-8') as f:
                self._image_index = json.load(f)['images']
        return self._image_index

    def _extract(self, name, kind, out_path):
        import ttarch
        info = self._image_info().get(name)
        game = self.detect()['gameDir']
        if not info or not game:
            raise LookupError('no source for ' + name)
        arch = self._archives.get(info['archive'])
        if arch is None:
            arch = self._archives[info['archive']] = ttarch.Archive(os.path.join(game, 'Archives', info['archive'] + '.ttarch2'))
        img = ttarch.d3dtx_to_image(arch.get(name + '.d3dtx'))
        cutout = kind == 'cutout'
        if kind == 'mask':  # Season 1 stats art is line art stored in the alpha channel
            from PIL import Image
            a = img.getchannel('A') if img.mode == 'RGBA' else img.convert('L')
            img = Image.composite(Image.new('RGB', img.size, (236, 224, 204)), Image.new('RGB', img.size, (38, 30, 24)), a)
        if cutout:
            box = img.getchannel('A').getbbox() if img.mode == 'RGBA' else None
            if box:
                img = img.crop(box)
        max_side = 520
        if max(img.size) > max_side:
            s = max_side / max(img.size)
            img = img.resize((max(1, round(img.width * s)), max(1, round(img.height * s))), resample=3)
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        buf = io.BytesIO()
        if cutout:
            img.save(buf, 'PNG', optimize=True)
        else:
            img.convert('RGB').save(buf, 'JPEG', quality=86)
        tmp = out_path + '.tmp'
        with open(tmp, 'wb') as f:
            f.write(buf.getvalue())
        os.replace(tmp, out_path)


APP_VERSION = '1.0.0'


def main():
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    api = Api()
    index = os.path.join(resource_root(), 'index.html')
    window = webview.create_window(APP_NAME, url=index + '?desktop=1', js_api=api,
                                   width=1320, height=900, min_size=(900, 600), background_color='#12100e')
    api._window = window
    func = None
    if '--selftest' in sys.argv:  # read-only smoke test used when building releases
        out = sys.argv[sys.argv.index('--selftest') + 1]

        def func():
            import time
            result = {}
            for _ in range(60):
                time.sleep(1)
                try:
                    result = window.evaluate_js(
                        "({slots: document.querySelectorAll('.slot-btn').length,"
                        " thumbs: document.querySelectorAll('.thumb').length,"
                        " loaded: document.querySelectorAll('.thumb.loaded').length,"
                        " status: document.querySelector('#folderStatus').innerText,"
                        " toast: document.querySelector('#toast').innerText})") or {}
                except Exception as e:
                    result = {'error': str(e)}
                if result.get('thumbs') and result.get('loaded') == result.get('thumbs'):
                    break
            with open(out, 'w', encoding='utf-8') as f:
                json.dump(result, f, indent=1)
            window.destroy()
    webview.start(func, http_server=True, private_mode=False, storage_path=os.path.join(api._data_dir, 'webview'),
                  debug='--debug' in sys.argv)


if __name__ == '__main__':
    main()
