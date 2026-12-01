// High-level save-slot model for The Walking Dead: The Telltale Definitive Series.
// Knows where each season keeps its choices and how to change them.
import * as T from './telltale.js';
const { PS } = T;

export const SEASONS = {
  wd1: { title: 'Season 1 + 400 Days', short: 'S1', metaParent: 'metadata_slot_s1.prop', episodes: [101, 102, 103, 104, 105, 106], kind: 'text' },
  wd2: { title: 'Season 2', short: 'S2', metaParent: 'metadata_slot_s2.prop', episodes: [201, 202, 203, 204, 205], kind: 'events' },
  wd3: { title: 'A New Frontier', short: 'S3', metaParent: 'metadata_slot_s3.prop', episodes: [301, 302, 303, 304, 305], kind: 'events' },
  wd4: { title: 'The Final Season', short: 'S4', metaParent: 'metadata_slot_s4.prop', episodes: [401, 402, 403, 404], kind: 'events' },
  wdm: { title: 'Michonne', short: 'M', metaParent: 'metadata_slot_sm.prop', episodes: [101, 102, 103], kind: 'events' },
};
export const SEASON_ORDER = ['wd1', 'wd2', 'wd3', 'wd4', 'wdm'];

// Season 1 text choices that also exist as dialog-node events in later seasons' logs.
// value -> whether the linked event should be present.
const S1_EVENT_LINKS = [
  { text: 'DougCarley Saved', event: 'Episode 101 - Saved Doug', when: v => v === 'doug' },
  { text: 'Left Lilly', event: 'Episode 103 - Left Lilly', when: v => v === 'true' },
  { text: 'Clementine Shot Lee', event: 'Episode 105 - Killed Lee', when: v => v === 'true' },
];

let CATALOG = null;
let CHOICE_INDEX = null; // key -> merged event choice
export function setCatalog(cat) {
  CATALOG = cat; CHOICE_INDEX = new Map();
  for (const s of cat.seasons) {
    if (s.kind !== 'events') continue;
    for (const c of s.choices) {
      const id = (s.id === 'wdm' ? 'wdm:' : '') + c.key;
      const prev = CHOICE_INDEX.get(id);
      if (!prev) { CHOICE_INDEX.set(id, { ...structuredClone(c), id, origin: s.id === 'wdm' ? 'wdm' : c.origin }); continue; }
      // merge alternatives seen in different episodes' tables
      if (c.alts) { prev.alts = prev.alts || []; for (const a of c.alts) if (!prev.alts.some(x => x.join() === a.join())) prev.alts.push(a); }
      if (c.options) { prev.options = prev.options || {}; for (const [o, alts] of Object.entries(c.options)) { const l = prev.options[o] = prev.options[o] || []; for (const a of alts) if (!l.some(x => x.join() === a.join())) l.push(a); } }
    }
  }
}
export function catalog() { return CATALOG; }
export function episodeTitle(season, num) {
  const s = CATALOG.seasons.find(x => x.id === season);
  const e = s && s.episodes.find(x => x.num === num);
  return e ? e.title : (CATALOG.episodeTitles[String(num)] || 'Episode ' + num);
}
export function s1TextChoices() { return CATALOG.seasons.find(s => s.id === 'wd1').choices; }

/** Event-based choices relevant to a slot of the given season (its own + those imported from earlier seasons). */
export function eventChoicesFor(season) {
  // A slot shows what its own season reads (including imports from earlier seasons)
  // plus every choice made in that season (some are only read by the next season).
  const own = new Set((CATALOG.seasons.find(x => x.id === season) || { choices: [] }).choices.map(c => (season === 'wdm' ? 'wdm:' : '') + c.key));
  const out = [];
  for (const c of CHOICE_INDEX.values()) if (own.has(c.id) || c.origin === season) out.push(c);
  return out.sort((a, b) => (a.origin === b.origin ? (a.episode - b.episode) || a.label.localeCompare(b.label) : a.origin.localeCompare(b.origin)));
}

// ---------------------------------------------------------------- folder scanning
const SLOT_RE = /^(wd[1-4m])_saveslot(\d+)\.bundle$/i;
const STORE_RE = /^_(wd[1-4m])_saveslot(\d+)_id\.estore$/i;
const PAGE_RE = /^_(wd[1-4m])_saveslot(\d+)_id_page(\d+)\.epage$/i;
const AUTO_RE = /^_(wd[1-4m])_saveslot(\d+)_(autosave|checkpoint\d+)\.bundle$/i;

/** files: Map(fileName -> Uint8Array). Returns slot objects sorted by season/slot. */
export async function loadSlots(files) {
  const slots = new Map();
  const slotOf = (season, num) => {
    season = season.toLowerCase(); const k = season + ':' + num;
    if (!slots.has(k)) slots.set(k, { season, num: Number(num), pages: [], autosaves: [], files: {}, dirty: new Set(), errors: [] });
    return slots.get(k);
  };
  for (const [name, bytes] of files) {
    let m;
    if ((m = SLOT_RE.exec(name))) { const s = slotOf(m[1], m[2]); s.files.bundle = name; s.bundleBytes = bytes; }
    else if ((m = STORE_RE.exec(name))) { const s = slotOf(m[1], m[2]); s.files.store = name; s.storeBytes = bytes; }
    else if ((m = PAGE_RE.exec(name))) { slotOf(m[1], m[2]).pages.push({ name, bytes }); }
    else if ((m = AUTO_RE.exec(name))) { slotOf(m[1], m[2]).autosaves.push(name); }
  }
  for (const s of slots.values()) await openSlot(s);
  return [...slots.values()].sort((a, b) => SEASON_ORDER.indexOf(a.season) - SEASON_ORDER.indexOf(b.season) || a.num - b.num);
}

async function openSlot(s) {
  s.info = SEASONS[s.season];
  try {
    if (s.bundleBytes && s.bundleBytes.length) {
      s.bundle = await T.parseBundle(s.bundleBytes);
      const meta = await T.bundleGetProp(s.bundle, 'metadata_slot.prop');
      if (meta) { s.metaPs = meta.prop.ps; s.metaMeta = meta.prop.meta; }
      const ch = await T.bundleGetProp(s.bundle, 'choices.prop');
      if (ch) { s.choicesPs = ch.prop.ps; s.choicesMeta = ch.prop.meta; }
      const s1 = await T.bundleGetProp(s.bundle, 'season1.prop');
      if (s1) { s.season1Ps = s1.prop.ps; s.season1Meta = s1.prop.meta; }
    }
  } catch (e) { s.errors.push('Slot file: ' + e.message); }
  try {
    if (s.storeBytes && s.storeBytes.length) s.store = await T.parseEventStore(s.storeBytes);
  } catch (e) { s.errors.push('Event log: ' + e.message); }
  for (const p of s.pages) {
    try { p.parsed = p.bytes.length ? await T.parseEventPage(p.bytes) : null; } catch (e) { s.errors.push(p.name + ': ' + e.message); }
  }
  indexEvents(s);
}

function indexEvents(s) {
  s.nodes = new Map(); // sym -> count
  const add = ev => { if (T.isDialogNodeEvent(ev)) { const v = T.dialogNodeOf(ev); s.nodes.set(v, (s.nodes.get(v) || 0) + 1); } };
  if (s.store && s.store.store.current) s.store.store.current.events.forEach(add);
  for (const p of s.pages) if (p.parsed) p.parsed.page.events.forEach(add);
}

// ---------------------------------------------------------------- reading state
export function slotName(s) { return `${s.info.title} - slot ${s.num}`; }

export function completedEpisodes(s) {
  const ps = s.metaPs; if (!ps) return [];
  return s.info.episodes.filter((ep, i) => {
    const k1 = `Completed Episode ${i + 1}`, k2 = `Completed Episode ${ep}`;
    return PS.get(ps, k1) === true || PS.get(ps, k2) === true;
  });
}

function completedKey(s, ep) {
  const i = s.info.episodes.indexOf(ep) + 1;
  // Season 2 uses the episode number ("Completed Episode 201"); the others count 1..n.
  return s.season === 'wd2' ? `Completed Episode ${ep}` : `Completed Episode ${i}`;
}

export function hasText(s) { return s.season === 'wd1' ? !!s.metaPs : !!s.season1Ps; }
export function hasEvents(s) { return s.season !== 'wd1'; }

/** Current value of a Season 1 text choice in this slot (S1 slot or the Season 1 import inside a S2 slot). */
export function getText(s, c) {
  if (s.season === 'wd1') return PS.get(s.metaPs || T.newPropertySet(), `Persistent - ${c.episode} - ${c.key}`);
  if (s.season1Ps) return PS.get(s.season1Ps, c.key);
  return undefined;
}

const altPresent = (s, alt) => alt.every(g => s.nodes.has(T.guidSymbol(g)));
/** Event choice state: for flags true/false, for option choices the option name (or null). */
export function getEvent(s, c) {
  if (c.alts) return c.alts.some(a => altPresent(s, a));
  for (const [o, alts] of Object.entries(c.options)) if (alts.some(a => altPresent(s, a))) return o;
  return null;
}

// ---------------------------------------------------------------- editing
const snake = x => String(x).toLowerCase().replace(/ /g, '_');

export function setText(s, c, value) {
  if (s.season === 'wd1') {
    s.metaPs = s.metaPs || T.newPropertySet([s.info.metaParent]);
    PS.set(s.metaPs, `Persistent - ${c.episode} - ${c.key}`, 'String', value);
    s.choicesPs = s.choicesPs || { version: 2, flags: 0, parents: [], groups: [] };
    setTrackerEntry(s.choicesPs, `Episode ${c.episode}`, c.key, value);
    s.dirty.add('bundle');
  } else if (s.season1Ps) {
    PS.set(s.season1Ps, c.key, 'String', value);
    setTrackerEntry(s.season1Ps, `ChoiceTracker - ${c.episode}`, c.key, value);
    s.dirty.add('bundle');
  } else return;
  // keep later-season event logs consistent with the text value
  if (hasEvents(s)) for (const l of S1_EVENT_LINKS) if (l.text === c.key) {
    const ec = CHOICE_INDEX.get(l.event); if (ec) setEvent(s, ec, l.when(value));
  }
}

function setTrackerEntry(ps, mapKey, key, value) {
  let map = PS.get(ps, mapKey);
  if (!Array.isArray(map)) { map = []; PS.set(ps, mapKey, 'Map<String,bool>', map); }
  const prefix = snake(key) + ' - ';
  for (let i = map.length - 1; i >= 0; i--) if (map[i][0].startsWith(prefix)) map.splice(i, 1);
  map.push([prefix + snake(value), true]);
  map.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

/** Set an event-based choice. value: true/false for flags, option name for multi-choice. */
export function setEvent(s, c, value) {
  ensureStore(s);
  const remove = new Set(), add = [];
  if (c.alts) {
    c.alts.flat().forEach(g => remove.add(T.guidSymbol(g)));
    if (value) add.push(...c.alts[0]);
  } else {
    for (const alts of Object.values(c.options)) alts.flat().forEach(g => remove.add(T.guidSymbol(g)));
    if (value != null && c.options[value]) add.push(...c.options[value][0]);
  }
  const addSyms = add.map(g => T.guidSymbol(g));
  addSyms.forEach(x => remove.delete(x));
  removeNodes(s, remove);
  for (const sym of addSyms) if (!s.nodes.has(sym)) appendNode(s, sym);
  indexEvents(s);
}

function ensureStore(s) {
  if (!s.store) {
    s.store = { meta: null, store: { version: 0, session: BigInt(Math.floor(Date.now() / 1000)), pages: [], name: `_${s.season}_saveslot${s.num}_id.estore`, lastId: 0, pageSize: 0x8000, hasCurrent: false, current: null } };
    s.files.store = s.files.store || `_${s.season}_saveslot${s.num}_id.estore`;
  }
  const st = s.store.store;
  if (!st.current) st.current = { version: 0, session: st.session, name: '', events: [] };
}

function removeNodes(s, syms) {
  if (!syms.size) return;
  const keep = ev => !(T.isDialogNodeEvent(ev) && syms.has(T.dialogNodeOf(ev)));
  const cur = s.store.store.current;
  if (cur) { const n = cur.events.length; cur.events = cur.events.filter(keep); if (cur.events.length !== n) s.dirty.add('store'); }
  for (const p of s.pages) if (p.parsed) {
    const n = p.parsed.page.events.length; p.parsed.page.events = p.parsed.page.events.filter(keep);
    if (p.parsed.page.events.length !== n) { p.dirty = true; s.dirty.add('pages'); }
  }
}

function appendNode(s, sym) {
  const st = s.store.store;
  const template = st.current.events.find(T.isDialogNodeEvent);
  st.lastId += 1;
  st.current.events.push(T.makeDialogNodeEvent(st.lastId, sym, template ? template.raw[template.raw.length - 1] : 0x0a));
  s.nodes.set(sym, 1);
  s.dirty.add('store');
}

export function setCompleted(s, ep, done) {
  s.metaPs = s.metaPs || T.newPropertySet([s.info.metaParent]);
  const key = completedKey(s, ep);
  if (done) PS.set(s.metaPs, key, 'bool', true); else PS.remove(s.metaPs, key);
  const eps = completedEpisodes(s);
  if (s.season === 'wd1') PS.set(s.metaPs, 'progress', 'int32', eps.length);
  if (s.season === 'wd3' || s.season === 'wd4' || s.season === 'wdm') {
    PS.set(s.metaPs, 'Episodes Completed', 'int32', eps.length);
    PS.set(s.metaPs, 'Last Episode Finished', 'int32', eps.length ? s.info.episodes.indexOf(eps[eps.length - 1]) + 1 : 0);
  }
  s.dirty.add('bundle');
}

/** Make the slot start the given episode from its beginning (ignores mid-episode autosaves). */
export function startFresh(s, nextEp) {
  s.metaPs = s.metaPs || T.newPropertySet([s.info.metaParent]);
  PS.set(s.metaPs, 'Latest Save', 'String', '');
  const cur = PS.find(s.metaPs, 'Episode in Progress');
  const idx = s.info.episodes.indexOf(nextEp) + 1;
  if (cur && cur.type === 'int32') cur.entry.value = idx;
  else if (s.season === 'wd4' || s.season === 'wdm' || s.season === 'wd3') PS.set(s.metaPs, 'Episode in Progress', 'int32', idx);
  else PS.set(s.metaPs, 'Episode in Progress', 'String', (s.season === 'wd1' ? 'WalkingDead' : 'WalkingDead') + nextEp);
  s.dirty.add('bundle');
}
export function latestSave(s) { return s.metaPs ? PS.get(s.metaPs, 'Latest Save', '') : ''; }

/** Raw metadata view for the advanced editor. */
export function metadataEntries(s, dict) {
  if (!s.metaPs) return [];
  return PS.entries(s.metaPs).filter(e => !Array.isArray(e.value)).map(e => ({ ...e, name: dict.get(e.key) || T.hex(e.key) }));
}
export function setMetadata(s, key, type, value) { PS.set(s.metaPs, key, type, value); s.dirty.add('bundle'); }

// ---------------------------------------------------------------- new slots
export function createSlot(season, num, existing) {
  const s = { season, num, pages: [], autosaves: [], files: { bundle: `${season}_saveslot${num}.bundle` }, dirty: new Set(['bundle']), errors: [], isNew: true };
  s.info = SEASONS[season];
  s.bundle = T.newBundle();
  s.metaPs = T.newPropertySet([s.info.metaParent]);
  PS.set(s.metaPs, 'Latest Serial', 'int32', 1);
  PS.set(s.metaPs, 'Latest Save', 'String', '');
  if (season === 'wd1') {
    PS.set(s.metaPs, 'progress', 'int32', 0);
    s.choicesPs = { version: 2, flags: 0, parents: [], groups: [] };
    for (const c of s1TextChoices()) setText(s, c, c.options[0] === 'true' ? 'false' : c.options[0]);
  }
  if (season === 'wd2') {
    // Season 2 carries a copy of the Season 1 decisions; take them from an existing S1 slot when there is one.
    s.season1Ps = { version: 2, flags: 0, parents: [], groups: [] };
    const src = existing && existing.find(x => x.season === 'wd1' && x.metaPs);
    for (const c of s1TextChoices()) {
      const v = src ? getText(src, c) : undefined;
      PS.set(s.season1Ps, c.key, 'String', v ?? (c.options[0] === 'true' ? 'false' : c.options[0]));
      setTrackerEntry(s.season1Ps, `ChoiceTracker - ${c.episode}`, c.key, v ?? (c.options[0] === 'true' ? 'false' : c.options[0]));
    }
  }
  if (season !== 'wd1') { ensureStore(s); s.dirty.add('store'); }
  s.nodes = new Map();
  if (season === 'wd2') for (const l of S1_EVENT_LINKS) { const ec = CHOICE_INDEX.get(l.event); const c = s1TextChoices().find(x => x.key === l.text); if (ec && c) setEvent(s, ec, l.when(getText(s, c))); }
  startFresh(s, s.info.episodes[0]);
  return s;
}

// ---------------------------------------------------------------- output
/** Returns Map(fileName -> Uint8Array) of files that changed. */
export function changedFiles(s) {
  const out = new Map();
  if (s.dirty.has('bundle')) {
    if (s.metaPs) T.bundleSetProp(s.bundle, 'metadata_slot.prop', s.metaPs, s.metaMeta);
    if (s.choicesPs) T.bundleSetProp(s.bundle, 'choices.prop', s.choicesPs, s.choicesMeta);
    if (s.season1Ps) T.bundleSetProp(s.bundle, 'season1.prop', s.season1Ps, s.season1Meta);
    out.set(s.files.bundle, T.buildBundle(s.bundle));
  }
  if (s.dirty.has('store') && s.store) out.set(s.files.store, T.buildEventStore(s.store));
  if (s.dirty.has('pages')) for (const p of s.pages) if (p.dirty) out.set(p.name, T.buildEventPage(p.parsed));
  return out;
}
export function isDirty(s) { return s.dirty.size > 0; }
export function markClean(s, written) {
  s.dirty.clear(); s.isNew = false;
  for (const p of s.pages) p.dirty = false;
  if (written && written.has(s.files.bundle)) s.bundleBytes = written.get(s.files.bundle);
}

/** Symbol -> readable name dictionary for metadata keys. */
export function buildDictionary() {
  const names = ['Latest Serial', 'Latest Save', 'progress', 'Episode in Progress', 'Episodes Completed', 'Last Episode Finished',
    'Generated Choices ID', 'Slot Name', 'Saved Game Date', 'Persistent - Game Logic Is Set'];
  for (let i = 1; i <= 6; i++) names.push(`Completed Episode ${i}`);
  for (const s of Object.values(SEASONS)) for (const e of s.episodes) names.push(`Completed Episode ${e}`, `WalkingDead${e}`);
  for (const c of s1TextChoices()) names.push(c.key, `Persistent - ${c.episode} - ${c.key}`, `Episode ${c.episode}`, `ChoiceTracker - ${c.episode}`);
  return new Map(names.map(n => [T.crc64(n), n]));
}
