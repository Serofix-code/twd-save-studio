"""
Builds data/catalog.json from the game's own persistent.prop files.

Usage:
  1. Extract the persistent.prop file of each season from the game archives
     (WDC_pc_ProjectSeasonN_data.ttarch2), e.g. with ttarchext:
        ttarchext.exe -f "*.prop" 67 WDC_pc_ProjectSeason2_data.ttarch2 out/ProjectSeason2
  2. python tools/build_catalog.py <folder containing ProjectSeason1..4, ProjectSeasonM>

Only the choice *names* and dialog-node IDs are read; no game text or assets are copied.
"""
import json, os, re, struct, sys, zlib

POLY = 0x42F0E1EBA9EA3693
_T = []
for i in range(256):
    c = i << 56
    for _ in range(8):
        c = ((c << 1) ^ POLY) if c & (1 << 63) else (c << 1)
        c &= (1 << 64) - 1
    _T.append(c)


def crc64(s):
    c = 0
    for b in s.lower().encode():
        c = _T[((c >> 56) ^ b) & 0xFF] ^ ((c << 8) & 0xFFFFFFFFFFFFFFFF)
    return c


TYPES = {}
for n in ["int32", "bool", "float", "String", "Symbol", "PropertySet"]:
    TYPES[crc64(n)] = n
for a in ["String", "Symbol", "int32"]:
    TYPES[crc64("DCArray<%s>" % a)] = "DCArray<%s>" % a
    for b in ["String", "bool", "int32"]:
        TYPES[crc64("Map<%s,%s,less<%s>>" % (a, b, a))] = "Map<%s,%s>" % (a, b)


class Reader:
    def __init__(self, b):
        self.b, self.o = b, 0

    def u32(self):
        v = struct.unpack_from("<I", self.b, self.o)[0]; self.o += 4; return v

    def u64(self):
        v = struct.unpack_from("<Q", self.b, self.o)[0]; self.o += 8; return v

    def raw(self, n):
        v = self.b[self.o:self.o + n]; self.o += n; return v

    def string(self):
        return self.raw(self.u32()).decode("latin1")


def meta_default_section(b):
    assert b[:4] == b"6VSM"
    d, dbg, asy, n = struct.unpack_from("<IIII", b, 4)
    p = 20 + 12 * n
    raw = b[p:p + (d & 0x7FFFFFFF)]
    if d & 0x80000000:
        _, cnt = struct.unpack_from("<II", raw, 4)
        offs = struct.unpack_from("<%dQ" % (cnt + 1), raw, 12)
        raw = b"".join(zlib.decompress(raw[offs[i]:offs[i + 1]], -15) for i in range(cnt))
    return raw


def value(r, t):
    n = TYPES.get(t)
    if n == "String": return r.string()
    if n == "int32": return struct.unpack("<i", r.raw(4))[0]
    if n == "bool": return r.raw(1) == b"1"
    if n == "float": return struct.unpack("<f", r.raw(4))[0]
    if n == "Symbol": return r.u64()
    if n == "PropertySet": return propset(r)
    if n and n.startswith("DCArray<"):
        inner = crc64(n[8:-1]); return [value(r, inner) for _ in range(r.u32())]
    if n and n.startswith("Map<"):
        k, v = n[4:-1].split(","); m = {}
        for _ in range(r.u32()):
            kk = value(r, crc64(k)); m[kk] = value(r, crc64(v))
        return m
    raise ValueError("unsupported type %x" % t)


def propset(r):
    r.u32(); r.u32(); start = r.o; size = r.u32()
    for _ in range(r.u32()): r.u64()
    out = {}
    for _ in range(r.u32()):
        t = r.u64()
        for _ in range(r.u32()):
            k = r.u64(); out[k] = value(r, t)
    r.o = start + size
    return out


def load_prop(path):
    return propset(Reader(meta_default_section(open(path, "rb").read())))


def names(*cands):
    return {crc64(c): c for c in cands}


SEASONS = [
    # id, folder, title, episodes (number -> title)
    ("wd1", "ProjectSeason1", "Season 1 + 400 Days", {101: "A New Day", 102: "Starved for Help", 103: "Long Road Ahead",
                                                      104: "Around Every Corner", 105: "No Time Left", 106: "400 Days"}),
    ("wd2", "ProjectSeason2", "Season 2", {201: "All That Remains", 202: "A House Divided", 203: "In Harm's Way",
                                           204: "Amid the Ruins", 205: "No Going Back"}),
    ("wd3", "ProjectSeason3", "A New Frontier", {301: "Ties That Bind - Part I", 302: "Ties That Bind - Part II",
                                                 303: "Above the Law", 304: "Thicker Than Water", 305: "From the Gallows"}),
    ("wd4", "ProjectSeason4", "The Final Season", {401: "Done Running", 402: "Suffer the Children", 403: "Broken Toys",
                                                   404: "Take Us Back"}),
    ("wdm", "ProjectSeasonM", "Michonne", {101: "In Too Deep", 102: "Give No Shelter", 103: "What We Deserve"}),
]
ALL_TITLES = {}
for sid, _, _, eps in SEASONS:
    if sid != "wdm":
        ALL_TITLES.update(eps)

# Season 1 stores choices as text values. Options seen in real saves and in the episode scripts.
S1_OPTIONS = {
    "DougCarley Saved": ["doug", "carley"],
    "ShawnDuck Choice": ["shawn", "duck"],
    "Kill Duck Choice": ["lee", "kenny"],
    "ChristaOmid Choice": ["christa", "omid"],
    "Weapon Choice": ["inventory - spanner", "inventory - monkey wrench", "inventory - spike remover"],
}
S1_LABELS = {
    "DougCarley Saved": "Who Lee saved at the drugstore",
    "ShawnDuck Choice": "Who Lee helped at the farm",
    "Kill Duck Choice": "Who ended Duck's suffering",
    "ChristaOmid Choice": "Who went with Lee / who stayed",
    "Weapon Choice": "Weapon given to Clementine",
    "Clementine Shot Lee": "Clementine shot Lee",
}


def parse_expr(expr):
    """'A | B & C' -> list of alternatives, each a list of GUIDs that must all be present."""
    alts = []
    for alt in expr.split("|"):
        parts = [p.strip().strip("()").upper() for p in alt.split("&")]
        parts = [p for p in parts if re.fullmatch(r"[0-9A-F-]{36}", p)]
        if parts:
            alts.append(parts)
    return alts


def build(root):
    out = {"version": 1, "seasons": []}
    for sid, folder, title, eps in SEASONS:
        prop = load_prop(os.path.join(root, folder, "persistent.prop"))
        season = {"id": sid, "title": title, "episodes": [{"num": n, "title": t} for n, t in eps.items()]}
        if sid == "wd1":
            epnames = names(*["%d" % n for n in range(101, 107)], *["WalkingDead%d" % n for n in range(101, 107)],
                            *["Persistent - %d - Key Names" % n for n in range(101, 107)])
            season["kind"] = "text"
            choices = []
            for k, arr in prop.items():
                key = epnames.get(k, "")
                m = re.search(r"10(\d)", key)
                ep = 100 + int(m.group(1)) if m else None
                for name in arr:
                    choices.append({"key": name, "episode": ep,
                                    "label": S1_LABELS.get(name, name),
                                    "options": S1_OPTIONS.get(name, ["true", "false"])})
            if any(c["episode"] is None for c in choices):
                # fall back: map by known first entries
                firsts = {"DougCarley Saved": 101, "Chopped Leg": 102, "Shot Beatrice": 103,
                          "Killed Zombie Boy": 104, "Cut Off Arm": 105, "Shot Dan": 106}
                cur = None
                for c in choices:
                    cur = firsts.get(c["key"], cur) if c["episode"] is None else c["episode"]
                    c["episode"] = c["episode"] or cur
            season["choices"] = sorted(choices, key=lambda c: c["episode"])
        else:
            season["kind"] = "events"
            keys = {}
            for epk, eprop in prop.items():
                if not isinstance(eprop, dict):
                    continue
                logic = next((v for v in eprop.values() if isinstance(v, dict)), {})
                for lk, lv in logic.items():
                    pass
            # resolve logic key names: they are Symbols, so recover names via the strings in the file
            raw = open(os.path.join(root, folder, "persistent.prop"), "rb").read()
            strings = set(m.decode("latin1") for m in re.findall(rb"[\x20-\x7e]{6,}", raw))
            cand = set()
            for s in strings:
                cand.add(s)
            # Keys are named "Episode NNN - Label"; they are hashed, so we rebuild them from the stats prop text
            symnames = {crc64(s): s for s in cand}
            symnames.update(names("String Value", "Logic Keys"))
            for epk, eprop in prop.items():
                logic = eprop.get(crc64("Logic Keys"), {}) if isinstance(eprop, dict) else {}
                for lk, lv in logic.items():
                    name = KEYNAMES.get(lk) or symnames.get(lk) or ("key_%016x" % lk)
                    entry = keys.setdefault(name, {"key": name})
                    if isinstance(lv, str):
                        entry.setdefault("alts", [])
                        for a in parse_expr(lv):
                            if a not in entry["alts"]:
                                entry["alts"].append(a)
                    elif isinstance(lv, dict):
                        opts = entry.setdefault("options", {})
                        for on, oe in lv.items():
                            lst = opts.setdefault(on, [])
                            for a in parse_expr(oe):
                                if a not in lst:
                                    lst.append(a)
            choices = []
            for name, e in keys.items():
                m = re.match(r"Episode (\d{3}) - (.*)", name)
                num = int(m.group(1)) if m else None
                label = m.group(2) if m else name
                origin = sid
                if sid != "wdm" and num:
                    origin = "wd%d" % (num // 100)
                c = {"key": name, "label": label, "episode": num, "origin": origin}
                if "options" in e:
                    c["options"] = e["options"]
                else:
                    c["alts"] = e["alts"]
                choices.append(c)
            season["choices"] = sorted(choices, key=lambda c: (c["episode"] or 0, c["label"]))
        out["seasons"].append(season)
    out["episodeTitles"] = {str(k): v for k, v in ALL_TITLES.items()}
    return out


KEYNAMES = {}


def load_keynames(path):
    if path and os.path.exists(path):
        for line in open(path, encoding="utf-8"):
            line = line.strip()
            if line:
                KEYNAMES[crc64(line)] = line


if __name__ == "__main__":
    root = sys.argv[1]
    load_keynames(sys.argv[2] if len(sys.argv) > 2 else None)
    cat = build(root)
    dst = os.path.join(os.path.dirname(__file__), "..", "data", "catalog.json")
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(cat, f, indent=1, ensure_ascii=False)
    for s in cat["seasons"]:
        unnamed = sum(1 for c in s["choices"] if c["key"].startswith("key_"))
        print(s["id"], len(s["choices"]), "choices", unnamed, "unnamed")
