// Telltale Tool (The Walking Dead: The Telltale Definitive Series) save-file library.
// Reads and writes MetaStream v6 files: ResourceBundle (.bundle), PropertySet (.prop),
// EventStorage (.estore) and EventStoragePage (.epage).
// Runs in browsers and in Node (tests). No dependencies.

// ---------------------------------------------------------------- CRC64 symbols
const POLY = 0x42F0E1EBA9EA3693n;
const MASK = 0xFFFFFFFFFFFFFFFFn;
const CRC_TABLE = (() => {
  const t = new Array(256);
  for (let i = 0; i < 256; i++) {
    let c = BigInt(i) << 56n;
    for (let j = 0; j < 8; j++) c = (c & (1n << 63n)) ? ((c << 1n) ^ POLY) & MASK : (c << 1n) & MASK;
    t[i] = c;
  }
  return t;
})();
const textEncoder = new TextEncoder();
const latin1 = new TextDecoder('latin1');

/** Telltale Symbol hash: CRC64 (ECMA-182) of the lower-cased string. */
export function crc64(str) {
  const bytes = textEncoder.encode(String(str).toLowerCase());
  let c = 0n;
  for (const b of bytes) c = CRC_TABLE[Number(((c >> 56n) ^ BigInt(b)) & 0xFFn)] ^ ((c << 8n) & MASK);
  return c;
}

/** Symbol used in event logs for a dialog node GUID. */
export function guidSymbol(guid) {
  return crc64('{' + guid.toLowerCase().replace(/[{}]/g, '') + '}');
}

// ---------------------------------------------------------------- type names
const TYPE_NAMES = new Map();
function regType(name, alias) { TYPE_NAMES.set(crc64(name), alias || name); }
['int32', 'bool', 'float', 'String', 'Symbol', 'Flags', 'Vector2', 'Vector3', 'Handle<PropertySet>', 'PropertySet',
  'ResourceBundle', 'SaveGame', 'EventStorage', 'EventStoragePage', 'EventStorage::PageEntry', 'EventLoggerEvent',
  'uint32', 'int64', 'uint64', 'Color', 'Quaternion', 'Vector4', 'double'].forEach(n => regType(n));
const BASIC = ['int32', 'bool', 'float', 'String', 'Symbol', 'Flags', 'Vector2', 'Vector3', 'Handle<PropertySet>', 'PropertySet', 'uint32', 'uint64', 'int64'];
for (const a of BASIC) {
  regType(`DCArray<${a}>`);
  regType(`Set<${a},less<${a}>>`, `Set<${a}>`);
  for (const b of BASIC) regType(`Map<${a},${b},less<${a}>>`, `Map<${a},${b}>`);
}
const TYPE_IDS = new Map([...TYPE_NAMES].map(([k, v]) => [v, k]));
export function typeName(sym) { return TYPE_NAMES.get(sym) || ('0x' + sym.toString(16)); }
export function typeId(name) {
  const id = TYPE_IDS.get(name);
  if (id === undefined) throw new Error('unknown type ' + name);
  return id;
}

// ---------------------------------------------------------------- byte IO
export class Reader {
  constructor(bytes, off = 0) {
    this.b = bytes; this.o = off;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  get left() { return this.b.length - this.o; }
  u8() { return this.b[this.o++]; }
  u32() { const v = this.dv.getUint32(this.o, true); this.o += 4; return v; }
  i32() { const v = this.dv.getInt32(this.o, true); this.o += 4; return v; }
  f32() { const v = this.dv.getFloat32(this.o, true); this.o += 4; return v; }
  f64() { const v = this.dv.getFloat64(this.o, true); this.o += 8; return v; }
  u64() { const v = this.dv.getBigUint64(this.o, true); this.o += 8; return v; }
  raw(n) { if (this.o + n > this.b.length) throw new Error('read past end'); const v = this.b.slice(this.o, this.o + n); this.o += n; return v; }
  str() { return latin1.decode(this.raw(this.u32())); }
}

export class Writer {
  constructor() { this.buf = new Uint8Array(256); this.len = 0; this.symbols = 0; }
  ensure(n) {
    if (this.len + n <= this.buf.length) return;
    let cap = this.buf.length * 2; while (cap < this.len + n) cap *= 2;
    const nb = new Uint8Array(cap); nb.set(this.buf.subarray(0, this.len)); this.buf = nb;
  }
  dv() { return new DataView(this.buf.buffer); }
  u8(v) { this.ensure(1); this.buf[this.len++] = v; }
  u32(v) { this.ensure(4); this.dv().setUint32(this.len, v >>> 0, true); this.len += 4; }
  i32(v) { this.ensure(4); this.dv().setInt32(this.len, v, true); this.len += 4; }
  f32(v) { this.ensure(4); this.dv().setFloat32(this.len, v, true); this.len += 4; }
  f64(v) { this.ensure(8); this.dv().setFloat64(this.len, v, true); this.len += 8; }
  u64(v) { this.ensure(8); this.dv().setBigUint64(this.len, BigInt.asUintN(64, v), true); this.len += 8; }
  sym(v) { this.u64(v); this.symbols++; }
  raw(bytes) { this.ensure(bytes.length); this.buf.set(bytes, this.len); this.len += bytes.length; }
  str(s) { const b = latin1Encode(s); this.u32(b.length); this.raw(b); }
  /** Telltale "block": u32 size (including itself) followed by content. */
  block(fn) { const at = this.len; this.u32(0); fn(); this.dv().setUint32(at, this.len - at, true); }
  bytes() { return this.buf.slice(0, this.len); }
}
function latin1Encode(s) {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xFF;
  return b;
}

// ---------------------------------------------------------------- compression
let inflateRawImpl = async (bytes) => {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
};
/** Override the raw-deflate decoder (Node tests use zlib). */
export function setInflateRaw(fn) { inflateRawImpl = fn; }

async function readTTCZ(bytes) {
  const r = new Reader(bytes);
  const magic = latin1.decode(r.raw(4));
  if (magic !== 'ZCTT') throw new Error('Unsupported compressed block ' + magic + ' (encrypted saves are not supported)');
  r.u32(); // window size
  const n = r.u32();
  const offs = []; for (let i = 0; i <= n; i++) offs.push(Number(r.u64()));
  const parts = [];
  for (let i = 0; i < n; i++) parts.push(await inflateRawImpl(bytes.slice(offs[i], offs[i + 1])));
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---------------------------------------------------------------- MetaStream v6
/** Parse a MSV6 stream. Returns { versions:[{type,crc}], sections:{default,debug,async} }. */
export async function readMeta(bytes) {
  const r = new Reader(bytes);
  const magic = latin1.decode(r.raw(4));
  if (magic !== '6VSM') throw new Error('Not a Telltale MetaStream v6 file (magic ' + JSON.stringify(magic) + ')');
  const sizes = [r.u32(), r.u32(), r.u32()];
  const n = r.u32();
  const versions = [];
  for (let i = 0; i < n; i++) versions.push({ type: r.u64(), crc: r.u32() });
  const out = [];
  for (const s of sizes) {
    const compressed = (s & 0x80000000) !== 0, size = s & 0x7FFFFFFF;
    const raw = r.raw(size);
    out.push(compressed ? await readTTCZ(raw) : raw);
  }
  return { versions, sections: { default: out[0], debug: out[1], async: out[2] }, compressed: sizes.map(s => (s >>> 31) === 1) };
}

/** Write a MSV6 stream (uncompressed, which the game accepts). */
export function writeMeta({ versions, sections }) {
  const w = new Writer();
  w.raw(latin1Encode('6VSM'));
  w.u32(sections.default.length); w.u32(sections.debug.length); w.u32(sections.async.length);
  w.u32(versions.length);
  for (const v of versions) { w.u64(v.type); w.u32(v.crc); }
  w.raw(sections.default); w.raw(sections.debug); w.raw(sections.async);
  return w.bytes();
}

// Default version CRCs for the classes that appear in save headers.
export const VERSION_CRC = {
  PropertySet: 0x21f2bcc9, Flags: 0x0527d6bf, Symbol: 0xb539b0ff, ResourceBundle: 0x5a585c97,
  EventStorage: 0xd8d22cb9, 'EventStorage::PageEntry': 0xb59b0682, EventStoragePage: 0x739ce237, EventLoggerEvent: 0x2e4af103,
};
function versionsFor(names) { return names.map(n => ({ type: typeId(n), crc: VERSION_CRC[n] })); }

// ---------------------------------------------------------------- PropertySet
// A PropertySet keeps groups in file order so an unedited file re-serialises byte for byte.
// ps = { version, flags, parents:[sym], groups:[{type, entries:[{key, value}]}] }
// Values: int32/float -> number, bool -> boolean, String -> string, Symbol/Handle -> BigInt,
// PropertySet -> ps, DCArray/Set -> array, Map -> array of [k, v] pairs.

function readValue(r, tname) {
  switch (tname) {
    case 'int32': return r.i32();
    case 'uint32': case 'Flags': return r.u32();
    case 'float': return r.f32();
    case 'bool': return r.u8() === 0x31;
    case 'String': return r.str();
    case 'Symbol': case 'Handle<PropertySet>': case 'uint64': case 'int64': return r.u64();
    case 'Vector2': return [r.f32(), r.f32()];
    case 'Vector3': return [r.f32(), r.f32(), r.f32()];
    case 'PropertySet': return readPropertySet(r);
  }
  let m;
  if ((m = /^(DCArray|Set)<(.+)>$/.exec(tname))) {
    const n = r.u32(), a = []; for (let i = 0; i < n; i++) a.push(readValue(r, m[2])); return a;
  }
  if ((m = /^Map<([^,]+),(.+)>$/.exec(tname))) {
    const n = r.u32(), a = []; for (let i = 0; i < n; i++) { const k = readValue(r, m[1]); a.push([k, readValue(r, m[2])]); } return a;
  }
  throw new Error('Unsupported property type ' + tname);
}

function writeValue(w, tname, v) {
  switch (tname) {
    case 'int32': return w.i32(v);
    case 'uint32': case 'Flags': return w.u32(v);
    case 'float': return w.f32(v);
    case 'bool': return w.u8(v ? 0x31 : 0x30);
    case 'String': return w.str(v);
    case 'Symbol': case 'Handle<PropertySet>': return w.sym(v);
    case 'uint64': case 'int64': return w.u64(v);
    case 'Vector2': case 'Vector3': return v.forEach(x => w.f32(x));
    case 'PropertySet': return writePropertySet(w, v);
  }
  let m;
  if ((m = /^(DCArray|Set)<(.+)>$/.exec(tname))) { w.u32(v.length); v.forEach(x => writeValue(w, m[2], x)); return; }
  if ((m = /^Map<([^,]+),(.+)>$/.exec(tname))) { w.u32(v.length); v.forEach(([k, x]) => { writeValue(w, m[1], k); writeValue(w, m[2], x); }); return; }
  throw new Error('Unsupported property type ' + tname);
}

export function readPropertySet(r) {
  const version = r.u32(), flags = r.u32();
  const start = r.o, size = r.u32(), end = start + size;
  const parents = []; for (let n = r.u32(); n > 0; n--) parents.push(r.u64());
  const groups = [];
  for (let nt = r.u32(); nt > 0; nt--) {
    const type = r.u64(), tname = typeName(type), entries = [];
    for (let n = r.u32(); n > 0; n--) { const key = r.u64(); entries.push({ key, value: readValue(r, tname) }); }
    groups.push({ type, entries });
  }
  if (r.o !== end) throw new Error('PropertySet size mismatch');
  return { version, flags, parents, groups };
}

export function writePropertySet(w, ps) {
  w.u32(ps.version); w.u32(ps.flags);
  w.block(() => {
    w.u32(ps.parents.length); ps.parents.forEach(p => w.sym(p));
    const groups = ps.groups.filter(g => g.entries.length);
    w.u32(groups.length);
    for (const g of groups) {
      const tname = typeName(g.type);
      w.sym(g.type); w.u32(g.entries.length);
      for (const e of g.entries) { w.sym(e.key); writeValue(w, tname, e.value); }
    }
  });
}

export async function parsePropFile(bytes) {
  const meta = await readMeta(bytes);
  return { meta, ps: readPropertySet(new Reader(meta.sections.default)) };
}

export function buildPropFile(ps, meta) {
  const w = new Writer(); writePropertySet(w, ps);
  return writeMeta({
    versions: meta ? meta.versions : versionsFor(['PropertySet', 'Flags', 'Symbol']),
    sections: { default: w.bytes(), debug: new Uint8Array(4 * w.symbols), async: new Uint8Array(0) },
  });
}

export function newPropertySet(parents = []) { return { version: 2, flags: 0x100, parents: parents.map(p => typeof p === 'bigint' ? p : crc64(p)), groups: [] }; }

/** Helpers to treat a PropertySet like a keyed map. Keys may be strings (hashed) or BigInt symbols. */
export const PS = {
  sym(k) { return typeof k === 'bigint' ? k : crc64(k); },
  find(ps, key) {
    const s = PS.sym(key);
    for (const g of ps.groups) for (const e of g.entries) if (e.key === s) return { group: g, entry: e, type: typeName(g.type) };
    return null;
  },
  get(ps, key, dflt) { const f = PS.find(ps, key); return f ? f.entry.value : dflt; },
  set(ps, key, tname, value) {
    const s = PS.sym(key), f = PS.find(ps, s);
    if (f && f.type === tname) { f.entry.value = value; return; }
    if (f) f.group.entries.splice(f.group.entries.indexOf(f.entry), 1);
    const t = typeId(tname);
    let g = ps.groups.find(x => x.type === t);
    if (!g) { g = { type: t, entries: [] }; ps.groups.push(g); }
    g.entries.push({ key: s, value });
  },
  remove(ps, key) {
    const f = PS.find(ps, key);
    if (f) f.group.entries.splice(f.group.entries.indexOf(f.entry), 1);
    return !!f;
  },
  entries(ps) { const out = []; for (const g of ps.groups) for (const e of g.entries) out.push({ key: e.key, value: e.value, type: typeName(g.type) }); return out; },
};

// ---------------------------------------------------------------- ResourceBundle (.bundle)
// bundle = { meta, version, entries:[{ label:Uint8Array(16), name:sym, type:sym, data:Uint8Array }] }
export async function parseBundle(bytes) {
  const meta = await readMeta(bytes);
  const r = new Reader(meta.sections.default);
  const version = r.u32(), n = r.u32(), entries = [];
  for (let i = 0; i < n; i++) {
    const off = r.u32(), size = r.u32(), label = r.raw(16), name = r.u64(), type = r.u64();
    entries.push({ label, name, type, data: meta.sections.async.slice(off, off + size) });
  }
  return { meta, version, entries };
}

export function buildBundle(bundle) {
  const w = new Writer(), parts = [];
  w.u32(bundle.version ?? 1); w.u32(bundle.entries.length);
  let off = 0;
  for (const e of bundle.entries) {
    w.u32(off); w.u32(e.data.length); w.raw(e.label); w.sym(e.name); w.sym(e.type);
    parts.push(e.data); off += e.data.length;
  }
  const asyncSec = new Uint8Array(off); let o = 0;
  for (const p of parts) { asyncSec.set(p, o); o += p.length; }
  return writeMeta({
    versions: bundle.meta ? bundle.meta.versions : versionsFor(['ResourceBundle', 'Symbol']),
    sections: { default: w.bytes(), debug: new Uint8Array(4 * w.symbols), async: asyncSec },
  });
}

export function bundleLabel(fileName) {
  const b = new Uint8Array(16); const s = latin1Encode(fileName.slice(0, 15)); b.set(s); return b;
}
export function bundleFind(bundle, fileName) { const s = crc64(fileName); return bundle.entries.find(e => e.name === s) || null; }

/** Read a PropertySet stored inside a bundle. Returns { entry, prop:{meta, ps} } or null. */
export async function bundleGetProp(bundle, fileName) {
  const e = bundleFind(bundle, fileName);
  if (!e) return null;
  return { entry: e, prop: await parsePropFile(e.data) };
}
export function bundleSetProp(bundle, fileName, ps, meta) {
  const data = buildPropFile(ps, meta);
  let e = bundleFind(bundle, fileName);
  if (!e) { e = { label: bundleLabel(fileName), name: crc64(fileName), type: typeId('PropertySet'), data }; bundle.entries.push(e); }
  else e.data = data;
}
export function newBundle() { return { meta: null, version: 1, entries: [] }; }

// ---------------------------------------------------------------- EventStorage (.estore / .epage)
// event = { id, severity, raw:Uint8Array }   (raw = block body after the size field)
// Decoded helpers expose { tag, valueSym } for the common one-item "Executing Dialog Node" events.
export const TAG_DIALOG_NODE = crc64('Executing Dialog Node');

function readEvent(r) {
  const id = r.u32(), severity = r.u32();
  const size = r.u32();
  return { id, severity, raw: r.raw(size - 4) };
}
function writeEvent(w, ev) {
  w.u32(ev.id); w.u32(ev.severity); w.u32(ev.raw.length + 4); w.raw(ev.raw);
  w.symbols += eventSymbolCount(ev);
}
/** Decode the items inside an event. Returns [{key, kind, value}] or null if the layout is unknown. */
export function eventItems(ev) {
  try {
    const r = new Reader(ev.raw);
    const n = r.u32(); const items = [];
    for (let i = 0; i < n; i++) {
      r.u32(); // reserved (0)
      const key = r.u64(); const a = r.u32(); const kind = r.u8();
      let value;
      if (kind === 0) value = r.u64(); else if (kind === 2) value = r.f64(); else if (kind === 1) value = r.u64(); else return null;
      items.push({ key, kind, value, a });
    }
    return items;
  } catch { return null; }
}
function eventSymbolCount(ev) {
  const items = eventItems(ev);
  if (!items) return 0;
  return items.reduce((n, it) => n + 1 + (it.kind === 0 ? 1 : 0), 0);
}
export function isDialogNodeEvent(ev) {
  const it = eventItems(ev);
  return !!(it && it.length === 1 && it[0].key === TAG_DIALOG_NODE && it[0].kind === 0);
}
export function dialogNodeOf(ev) { const it = eventItems(ev); return it && it[0].value; }
/** Build a new "Executing Dialog Node" event for a node symbol. */
export function makeDialogNodeEvent(id, nodeSym, trailing = 0x0a) {
  const w = new Writer();
  w.u32(1); w.u32(0); w.u64(TAG_DIALOG_NODE); w.u32(1); w.u8(0); w.u64(nodeSym); w.u8(trailing);
  return { id, severity: 10, raw: w.bytes() };
}

function readPage(r) {
  const version = r.u32(), session = r.u64();
  const nameStart = r.o, nameSize = r.u32(); const name = r.str();
  if (r.o !== nameStart + nameSize) throw new Error('EventStoragePage name block mismatch');
  const events = []; for (let n = r.u32(); n > 0; n--) events.push(readEvent(r));
  return { version, session, name, events };
}
function writePage(w, p) {
  w.u32(p.version); w.u64(p.session);
  w.block(() => w.str(p.name));
  w.u32(p.events.length); p.events.forEach(e => writeEvent(w, e));
}

/** .epage file */
export async function parseEventPage(bytes) {
  const meta = await readMeta(bytes);
  const r = new Reader(meta.sections.default);
  const page = readPage(r);
  if (r.left) page.tail = r.raw(r.left);
  return { meta, page };
}
export function buildEventPage({ meta, page }) {
  const w = new Writer(); writePage(w, page); if (page.tail) w.raw(page.tail);
  return writeMeta({ versions: meta.versions, sections: { default: w.bytes(), debug: new Uint8Array(4 * w.symbols), async: new Uint8Array(0) } });
}

/** .estore file: index of pages + the current (in-memory) page. */
export async function parseEventStore(bytes) {
  const meta = await readMeta(bytes);
  const r = new Reader(meta.sections.default);
  const st = { version: r.u32(), session: r.u64(), pages: [] };
  const pStart = r.o, pSize = r.u32();
  for (let n = r.u32(); n > 0; n--) {
    const bs = r.o, bsz = r.u32(); const handle = r.u64(); if (r.o !== bs + bsz) throw new Error('PageEntry block mismatch');
    st.pages.push({ handle, maxId: r.u32() });
  }
  if (r.o !== pStart + pSize) throw new Error('EventStorage page list mismatch');
  const nStart = r.o, nSize = r.u32(); st.name = r.str(); if (r.o !== nStart + nSize) throw new Error('EventStorage name mismatch');
  st.lastId = r.u32(); st.pageSize = r.u32();
  st.hasCurrent = r.u8() === 0x31;
  if (st.hasCurrent) st.current = readPage(r);
  if (r.left) st.tail = r.raw(r.left);
  return { meta, store: st };
}
export function buildEventStore({ meta, store }) {
  const w = new Writer();
  w.u32(store.version); w.u64(store.session);
  w.block(() => {
    w.u32(store.pages.length);
    for (const p of store.pages) { w.block(() => w.sym(p.handle)); w.u32(p.maxId); }
  });
  w.block(() => w.str(store.name));
  w.u32(store.lastId); w.u32(store.pageSize);
  const has = !!store.current;
  w.u8(has ? 0x31 : 0x30);
  if (has) writePage(w, store.current);
  if (store.tail) w.raw(store.tail);
  let versions = meta ? meta.versions.slice() : versionsFor(['EventStorage']);
  const need = ['EventStorage'];
  if (store.pages.length) need.push('EventStorage::PageEntry');
  if (has) need.push('EventStoragePage', 'EventLoggerEvent');
  if (has || store.pages.length) need.push('Symbol');
  for (const n of need) if (!versions.some(v => v.type === typeId(n))) versions.push({ type: typeId(n), crc: VERSION_CRC[n] });
  return writeMeta({ versions, sections: { default: w.bytes(), debug: new Uint8Array(4 * w.symbols), async: new Uint8Array(0) } });
}

// ---------------------------------------------------------------- misc
export function hex(sym) { return '0x' + BigInt.asUintN(64, sym).toString(16).padStart(16, '0'); }
export function bytesEqual(a, b) { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
