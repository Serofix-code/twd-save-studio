"""Build TWD Save Studio.exe (Windows).

    python -m pip install -r desktop/requirements.txt
    python desktop/build.py

The result is dist/TWD Save Studio.exe: one file, no install needed.
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def make_icon(path):
    from PIL import Image, ImageDraw
    size = 256
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((8, 8, size - 8, size - 8), radius=48, fill=(22, 20, 18, 255))
    d.rounded_rectangle((40, 40, size - 40, size - 40), radius=28, fill=(217, 100, 58, 255))
    d.rounded_rectangle((64, 64, size - 64, size - 64), radius=16, fill=(122, 44, 23, 255))
    d.line((92, 168, 92, 88, 132, 88), fill=(255, 232, 214, 255), width=14, joint='curve')
    d.line((132, 128, 164, 168), fill=(255, 232, 214, 255), width=14)
    d.ellipse((120, 80, 172, 136), outline=(255, 232, 214, 255), width=14)
    img.save(path, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])


def main():
    build = os.path.join(ROOT, 'build')
    os.makedirs(build, exist_ok=True)
    icon = os.path.join(build, 'icon.ico')
    make_icon(icon)
    sep = ';' if os.name == 'nt' else ':'
    data = [('index.html', 'web'), ('css', 'web/css'), ('js', 'web/js'), ('data', 'web/data'), ('LICENSE', 'web')]
    args = [sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean', '--onefile', '--windowed',
            '--name', 'TWD Save Studio', '--icon', icon,
            '--paths', HERE, '--hidden-import', 'ttarch',
            '--distpath', os.path.join(ROOT, 'dist'), '--workpath', os.path.join(build, 'pyi'),
            '--specpath', build,
            '--exclude-module', 'tkinter', '--exclude-module', 'matplotlib', '--exclude-module', 'scipy']
    for src, dst in data:
        p = os.path.join(ROOT, src)
        if os.path.exists(p):
            args += ['--add-data', p + sep + dst]
    args.append(os.path.join(HERE, 'app.py'))
    print(' '.join('"%s"' % a if ' ' in a else a for a in args))
    subprocess.check_call(args, cwd=ROOT)


if __name__ == '__main__':
    main()
