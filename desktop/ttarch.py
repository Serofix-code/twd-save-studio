"""Read textures out of the game's own .ttarch2 archives.

Nothing from the game is shipped with TWD Save Studio. The desktop app
uses this module to pull the decision images from the copy of the game
installed on the user's PC and caches them as PNG files.

Archive layout (Telltale Tool, The Walking Dead: Definitive Series):
  "ECTT" u32 chunkSize u32 chunkCount u64 offsets[chunkCount + 1]
  Every chunk is Blowfish encrypted (Telltale's "version 7" variant) and,
  unless it is exactly chunkSize bytes long, deflate compressed.
  The decompressed stream is a "4ATT" table of contents followed by the
  name table and the file data.
"""
import os
import struct
import zlib

import numpy as np

GAME_KEY = bytes([
    0x96, 0xCA, 0x99, 0x9F, 0x8D, 0xDA, 0x9A, 0x87, 0xD7, 0xCD, 0xD9, 0xBB, 0x93, 0xD1,
    0xBE, 0xC0, 0xD7, 0x91, 0x71, 0xDC, 0x9E, 0xD9, 0x8D, 0xD0, 0xD1, 0x8C, 0xD8, 0xC3,
    0xA0, 0xB0, 0xC6, 0x95, 0xC3, 0x9C, 0x93, 0xBB, 0xCC, 0xCC, 0xA7, 0xD3, 0xB9, 0xD9,
    0xD9, 0xD0, 0x8E, 0x93, 0xBE, 0xDA, 0xAE, 0xD1, 0x8D, 0x77, 0xD5, 0xD3, 0xA3,
])

M32 = 0xFFFFFFFF


# ---------------------------------------------------------------- Blowfish --

def _pi_words(count):
    """The first `count` 32-bit words of the fractional hex digits of pi.

    Blowfish's initial P-array and S-boxes are exactly these digits, so
    computing them avoids pasting 4 KB of constants.
    """
    bits = count * 32 + 64
    one = 1 << bits

    def atan_inv(x):  # atan(1/x) scaled by `one`
        total, term, n, sign = 0, one // x, 1, 1
        x2 = x * x
        while term:
            total += sign * (term // n)
            term //= x2
            n += 2
            sign = -sign
        return total

    pi = 16 * atan_inv(5) - 4 * atan_inv(239)
    frac = (pi - 3 * one) >> 64
    return [(frac >> (32 * (count - 1 - i))) & M32 for i in range(count)]


class Blowfish7:
    """Telltale's Blowfish variant used by ttarch2 version 7 archives."""

    def __init__(self, key):
        words = _pi_words(18 + 1024)
        P = words[:18]
        S = [words[18 + 256 * i: 18 + 256 * (i + 1)] for i in range(4)]
        v = S[0][118]  # the variant's one change to the tables
        S[0][118] = ((v & 0xFF) << 24) | ((v & 0xFF00) << 8) | ((v >> 8) & 0xFF00) | (v >> 24)
        self.P, self.S = P, S
        j = 0
        for i in range(18):
            data = 0
            for _ in range(4):
                data = ((data << 8) | key[j]) & M32
                j = (j + 1) % len(key)
            P[i] ^= data
        l = r = 0
        for i in range(0, 18, 2):
            l, r = self._encipher(l, r)
            P[i], P[i + 1] = l, r
        for s in S:
            for i in range(0, 256, 2):
                l, r = self._encipher(l, r)
                s[i], s[i + 1] = l, r
        # Round keys for decryption, in the order the variant uses them.
        order = {4: 2, 3: 1, 2: 4}
        self.dec_keys = [P[order.get(i, i)] for i in range(17, 1, -1)]
        self.final_r, self.final_l = P[3], P[0]
        self.nS = [np.array(s, dtype=np.uint32) for s in S]

    def _f(self, x):
        S = self.S
        return ((((S[0][x >> 24] + S[1][(x >> 16) & 0xFF]) & M32) ^ S[2][(x >> 8) & 0xFF]) + S[3][x & 0xFF]) & M32

    def _encipher(self, l, r):  # standard Blowfish, used for the key schedule
        P = self.P
        for i in range(16):
            l ^= P[i]
            r ^= self._f(l)
            l, r = r, l
        l, r = r, l
        return l ^ P[17], r ^ P[16]

    def decrypt(self, data):
        """Decrypt whole 8-byte blocks; a trailing partial block is left as is."""
        n = len(data) // 8 * 8
        if not n:
            return bytes(data)
        w = np.frombuffer(bytes(data[:n]), dtype='<u4').reshape(-1, 2)
        l, r = w[:, 0].astype(np.uint32), w[:, 1].astype(np.uint32)
        s0, s1, s2, s3 = self.nS
        for k in self.dec_keys:
            l = l ^ np.uint32(k)
            f = ((s0[l >> 24] + s1[(l >> 16) & 0xFF]) ^ s2[(l >> 8) & 0xFF]) + s3[l & 0xFF]
            r = r ^ f
            l, r = r, l
        l, r = r, l
        r = r ^ np.uint32(self.final_r)
        l = l ^ np.uint32(self.final_l)
        out = np.empty((len(l), 2), dtype='<u4')
        out[:, 0], out[:, 1] = l, r
        return out.tobytes() + bytes(data[n:])


_CIPHER = None


def cipher():
    global _CIPHER
    if _CIPHER is None:
        _CIPHER = Blowfish7(GAME_KEY)
    return _CIPHER


# ----------------------------------------------------------------- Archive --

class Archive:
    def __init__(self, path):
        self.path = path
        self.f = open(path, 'rb')
        magic = self.f.read(4)
        if magic[0:1].islower():  # eCTT / zCTT carry a compressor id
            if struct.unpack('<I', self.f.read(4))[0] != 0:
                raise ValueError('Oodle-compressed archives are not supported')
            magic = magic.upper()
        if magic not in (b'ECTT', b'ZCTT'):
            raise ValueError('not a ttarch2 archive: %r' % magic)
        self.encrypted = magic == b'ECTT'
        self.chunk_size, count = struct.unpack('<II', self.f.read(8))
        self.offsets = struct.unpack('<%dQ' % (count + 1), self.f.read(8 * (count + 1)))
        self._cache = {}
        self._read_toc()

    def close(self):
        self.f.close()

    def _chunk(self, i):
        c = self._cache.get(i)
        if c is not None:
            return c
        start, end = self.offsets[i], self.offsets[i + 1]
        self.f.seek(start)
        raw = self.f.read(end - start)
        if self.encrypted:
            raw = cipher().decrypt(raw)
        if len(raw) == self.chunk_size:
            c = raw
        else:
            try:
                c = zlib.decompress(raw)
            except zlib.error:
                c = zlib.decompress(raw, -15)
        if len(self._cache) > 64:
            self._cache.clear()
        self._cache[i] = c
        return c

    def read(self, pos, size):
        out = bytearray()
        cs = self.chunk_size
        while size > 0:
            i, o = divmod(pos, cs)
            part = self._chunk(i)[o:o + size]
            if not part:
                raise EOFError('read past end of archive')
            out += part
            pos += len(part)
            size -= len(part)
        return bytes(out)

    def _read_toc(self):
        head = self.read(0, 16)
        pos = 4
        if head[:4] == b'3ATT':
            pos += 4
        elif head[:4] != b'4ATT':
            raise ValueError('unknown archive table %r' % head[:4])
        names_size, files = struct.unpack_from('<II', head, pos)
        pos += 8
        info = self.read(pos, files * 28)
        names_off = pos + files * 28
        names = self.read(names_off, names_size)
        self.base = names_off + names_size
        self.files = {}
        for i in range(files):
            _h, off, size, _z, blk, noff = struct.unpack_from('<QQIIHH', info, i * 28)
            p = blk * 0x10000 + noff
            name = names[p:names.index(b'\0', p)].decode('latin-1')
            self.files[name.lower()] = (off, size)

    def get(self, name):
        off, size = self.files[name.lower()]
        return self.read(self.base + off, size)


# ----------------------------------------------------------------- Texture --

def _meta_sections(b):
    """Split a MetaStream v6 file into its default / debug / async sections."""
    if b[:4] != b'6VSM':
        raise ValueError('not a MetaStream v6 file')
    sizes = struct.unpack_from('<III', b, 4)
    n = struct.unpack_from('<I', b, 16)[0]
    p = 20 + 12 * n
    out = []
    for sz in sizes:
        packed, sz = sz >> 31, sz & 0x7FFFFFFF
        raw = b[p:p + sz]
        p += sz
        if packed:  # ZCTT chunked deflate
            cnt = struct.unpack_from('<I', raw, 8)[0]
            offs = struct.unpack_from('<%dQ' % (cnt + 1), raw, 12)
            raw = b''.join(zlib.decompress(raw[offs[i]:offs[i + 1]], -15) for i in range(cnt))
        out.append(raw)
    return out


# T3SurfaceFormat -> (Pillow bcn decoder id or None, bytes per 4x4 block / pixel, mode)
FORMATS = {
    0x40: (1, 8, 'RGBA'),    # BC1 / DXT1
    0x41: (2, 16, 'RGBA'),   # BC2 / DXT3
    0x42: (3, 16, 'RGBA'),   # BC3 / DXT5
    0x43: (4, 8, 'L'),       # BC4
    0x44: (5, 16, 'RGB'),    # BC5
    0x00: (None, 4, 'RGBA'), # ARGB8 (stored BGRA)
}


def texture_info(d):
    """Parse the start of a T3Texture default section."""
    p = 4  # version
    for _ in range(2):  # sampler state block, platform block
        p += struct.unpack_from('<I', d, p)[0]
    for _ in range(2):  # name, import name (blocks around a String)
        p += struct.unpack_from('<I', d, p)[0]
    p += 4 + 1  # import scale, "has alpha" bool
    mips, w, h, depth, layers, fmt = struct.unpack_from('<6I', d, p)
    return dict(mips=mips, width=w, height=h, format=fmt)


def d3dtx_to_image(b):
    from PIL import Image
    d, _dbg, pixels = _meta_sections(b)
    info = texture_info(d)
    w, h, fmt = info['width'], info['height'], info['format']
    if fmt not in FORMATS:
        raise ValueError('unsupported texture format 0x%x' % fmt)
    dec, unit, mode = FORMATS[fmt]
    if dec is None:
        size = w * h * unit
        img = Image.frombytes('RGBA', (w, h), pixels[-size:], 'raw', 'BGRA')
    else:
        bw, bh = (w + 3) // 4, (h + 3) // 4
        size = bw * bh * unit  # mips are stored smallest first: the full image is last
        img = Image.frombytes(mode, (bw * 4, bh * 4), pixels[-size:], 'bcn', dec)
        if (bw * 4, bh * 4) != (w, h):
            img = img.crop((0, 0, w, h))
    return img


def extract_png(archive, name, out_path, max_width=640):
    img = d3dtx_to_image(archive.get(name))
    if img.width > max_width:
        img = img.resize((max_width, round(img.height * max_width / img.width)))
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    tmp = out_path + '.tmp'
    img.save(tmp, 'PNG', optimize=True)
    os.replace(tmp, out_path)
    return out_path
