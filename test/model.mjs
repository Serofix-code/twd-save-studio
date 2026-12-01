// node test/model.mjs <save folder>  - reads every slot, prints choices, applies edits, re-reads the result.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import * as T from '../js/telltale.js'; import * as M from '../js/model.js';
T.setInflateRaw(async b => new Uint8Array(zlib.inflateRawSync(b)));
M.setCatalog(JSON.parse(fs.readFileSync(new URL('../data/catalog.json', import.meta.url))));
const dir = process.argv[2];
const files = new Map(fs.readdirSync(dir).filter(f => fs.statSync(path.join(dir, f)).isFile()).map(f => [f, new Uint8Array(fs.readFileSync(path.join(dir, f)))]));
const assert = (c, m) => { if (!c) { console.log('ASSERT FAILED:', m); process.exitCode = 1; } else console.log('  pass:', m); };
let slots = await M.loadSlots(files);
for (const s of slots) {
  const ev = M.hasEvents(s) ? M.eventChoicesFor(s.season) : [];
  const known = ev.filter(c => { const v = M.getEvent(s, c); return v !== false && v !== null; });
  console.log(`${M.slotName(s)}: completed [${M.completedEpisodes(s)}], nodes ${s.nodes.size}, event choices set ${known.length}/${ev.length}, errors ${s.errors.length}`);
  if (s.season === 'wd1' || s.season1Ps) console.log('   S1 text:', M.s1TextChoices().slice(0, 6).map(c => `${c.key}=${M.getText(s, c)}`).join(', '));
  for (const c of known.slice(0, 6)) console.log('   ', c.key, '=>', M.getEvent(s, c));
}
// --- edits
const s1 = slots.find(s => s.season === 'wd1' && s.num === 1);
const doug = M.s1TextChoices().find(c => c.key === 'DougCarley Saved');
M.setText(s1, doug, 'carley'); M.setCompleted(s1, 103, false);
const s2 = slots.find(s => s.season === 'wd2' && s.num === 3);
const water = M.eventChoicesFor('wd2').find(c => c.key === 'Episode 201 - Gave Victor Water');
const rescue = M.eventChoicesFor('wd2').find(c => c.key === 'Episode 201 - Rescue Choice');
const before = M.getEvent(s2, rescue);
M.setEvent(s2, water, false); M.setEvent(s2, rescue, before === 'Pete' ? 'Nick' : 'Pete'); M.setText(s2, doug, 'carley');
const out = new Map([...M.changedFiles(s1), ...M.changedFiles(s2)]);
console.log('changed files:', [...out.keys()].join(', '));
const files2 = new Map(files); for (const [k, v] of out) files2.set(k, v);
slots = await M.loadSlots(files2);
const r1 = slots.find(s => s.season === 'wd1' && s.num === 1), r2 = slots.find(s => s.season === 'wd2' && s.num === 3);
assert(M.getText(r1, doug) === 'carley', 'S1 Doug/Carley now carley');
assert(!M.completedEpisodes(r1).includes(103), 'S1 episode 103 now incomplete');
assert(T.PS.get(r1.choicesPs, 'Episode 101').some(([k]) => k === 'dougcarley_saved - carley'), 'S1 choices.prop tracker updated');
assert(M.getEvent(r2, water) === false, 'S2 Gave Victor Water removed');
assert(M.getEvent(r2, rescue) === (before === 'Pete' ? 'Nick' : 'Pete'), 'S2 rescue choice switched from ' + before);
assert(M.getText(r2, doug) === 'carley', 'S2 imported Season 1 Doug/Carley now carley');
assert(r2.errors.length === 0 && r1.errors.length === 0, 'edited files parse cleanly');
// --- new slots
for (const season of ['wd1', 'wd2', 'wd3', 'wd4', 'wdm']) {
  const n = M.createSlot(season, 9, slots);
  if (season === 'wd1') { for (const ep of n.info.episodes) M.setCompleted(n, ep, true); }
  else { const c = M.eventChoicesFor(season).find(x => x.options) ; M.setEvent(n, c, Object.keys(c.options)[0]); M.setCompleted(n, n.info.episodes[0], true); }
  const o = M.changedFiles(n); const f3 = new Map(files2); for (const [k, v] of o) f3.set(k, v);
  const re = (await M.loadSlots(f3)).find(x => x.season === season && x.num === 9);
  assert(re && re.errors.length === 0 && M.completedEpisodes(re).length >= 1, `new ${season} slot 9 parses (${[...o.keys()].join(', ')})`);
  if (season === 'wd2') assert(M.getText(re, doug) === M.getText(r1, doug), 'new S2 slot copied Season 1 choices');
}
