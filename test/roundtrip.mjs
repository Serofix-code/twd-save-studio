// node test/roundtrip.mjs <folder with saves>
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import * as T from '../js/telltale.js';
T.setInflateRaw(async b => new Uint8Array(zlib.inflateRawSync(b)));
const dir = process.argv[2]; let fails = 0, ok = 0;
const eq = T.bytesEqual;
async function checkMeta(name, orig, rebuilt) {
  const a = await T.readMeta(orig), b = await T.readMeta(rebuilt);
  for (const s of ['default', 'debug', 'async']) {
    // async of bundles may be padded to the compression window in the original
    const A = a.sections[s], B = b.sections[s];
    const same = eq(A.slice(0, B.length), B) && A.slice(B.length).every(x => x === 0); // originals may carry zero padding from compression
    if (!same) { console.log('  MISMATCH', name, s, A.length, B.length); return false; }
  }
  return true;
}
for (const f of fs.readdirSync(dir).sort()) {
  const p = path.join(dir, f); if (!fs.statSync(p).isFile()) continue;
  const bytes = new Uint8Array(fs.readFileSync(p)); if (!bytes.length) continue;
  if (/_(autosave|checkpoint\d+)\.bundle$|^prefs\.prop$/.test(f)) { console.log('skip', f, '(game state, never edited)'); continue; }
  try {
    let good = true;
    if (f.endsWith('.bundle')) {
      const b = await T.parseBundle(bytes);
      good = await checkMeta(f, bytes, T.buildBundle(b));
      for (const e of b.entries) {
        if (T.typeName(e.type) !== 'PropertySet') continue;
        const { meta, ps } = await T.parsePropFile(e.data);
        good = (await checkMeta(f + ':' + T.hex(e.name), e.data, T.buildPropFile(ps, meta))) && good;
      }
    } else if (f.endsWith('.prop')) {
      const { meta, ps } = await T.parsePropFile(bytes); good = await checkMeta(f, bytes, T.buildPropFile(ps, meta));
    } else if (f.endsWith('.estore')) {
      const s = await T.parseEventStore(bytes); good = await checkMeta(f, bytes, T.buildEventStore(s));
    } else if (f.endsWith('.epage')) {
      const s = await T.parseEventPage(bytes); good = await checkMeta(f, bytes, T.buildEventPage(s));
    } else continue;
    if (good) ok++; else fails++;
    console.log(good ? 'ok  ' : 'FAIL', f);
  } catch (e) { fails++; console.log('ERR ', f, e.message); }
}
console.log(`\n${ok} ok, ${fails} failed`); process.exit(fails ? 1 : 0);
