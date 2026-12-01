import * as T from './telltale.js';
import * as M from './model.js';
import { makeZip } from './zip.js';

const REPO_URL = 'https://github.com/Serofix-code/twd-save-studio';
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = { files: new Map(), dir: null, slots: [], current: null, filter: 'all', q: '', snapshot: new Map(), dict: null };

// Desktop app (pywebview): auto-detects folders, saves natively and shows the game's choice artwork.
const DESKTOP = new URLSearchParams(location.search).has('desktop');
const desk = { api: null, info: null, images: null, cache: new Map() };
function desktopApi() {
  return new Promise(res => {
    if (window.pywebview?.api?.detect) return res(window.pywebview.api);
    window.addEventListener('pywebviewready', () => res(window.pywebview.api), { once: true });
  });
}

// ---------------------------------------------------------------- boot
init().catch(e => toast('Could not start: ' + e.message, true));
async function init() {
  $('#repoLink').href = REPO_URL;
  M.setCatalog(await (await fetch('data/catalog.json')).json());
  state.dict = M.buildDictionary();
  $('#openFolder').onclick = openFolder;
  $('#openFiles').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = e => loadFileList(e.target.files, null);
  $('#dirInput').onchange = e => loadFileList(e.target.files, null);
  $('#newSlot').onclick = $('#newSlotHero').onclick = openNewDialog;
  $('#saveFolder').onclick = saveToFolder;
  $('#download').onclick = downloadZip;
  $('#discard').onclick = discard;
  $('#newSeason').innerHTML = M.SEASON_ORDER.map(s => `<option value="${s}">${esc(M.SEASONS[s].title)}</option>`).join('');
  $('#newSeason').onchange = updateNewHint;
  $('#newDialog').addEventListener('close', onNewDialogClose);
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) loadFileList(e.dataTransfer.files, null); });
  window.addEventListener('beforeunload', e => { if (dirtySlots().length) { e.preventDefault(); e.returnValue = ''; } });
  if (!window.showDirectoryPicker) $('#saveFolder').hidden = true;
  if (DESKTOP) await initDesktop();
}

async function initDesktop() {
  document.body.classList.add('desktop');
  desk.api = await desktopApi();
  try { desk.images = await (await fetch('data/images.json')).json(); } catch { desk.images = null; }
  $('#openFolder').onclick = async () => { const p = await desk.api.choose_save_folder(); if (p) await loadDesktop(p); };
  $('#openFiles').hidden = true;
  $('#openFolder').textContent = 'Change save folder';
  desk.info = await desk.api.detect();
  if (desk.info.saveDir) await loadDesktop(desk.info.saveDir, true);
  else { $('#openFolder').textContent = 'Find save folder'; toast('Could not find your save folder automatically. Click "Find save folder".', true); }
  renderFolderStatus();
}

async function loadDesktop(path, auto) {
  const r = await desk.api.read_saves(path);
  if (r.error) { toast(r.error, true); return; }
  const files = new Map(Object.entries(r.files).map(([n, b]) => [n, b64ToBytes(b)]));
  await loadFiles(files, { desktop: true, path: r.folder, name: r.name }, auto);
  $('#openFolder').textContent = 'Change save folder';
}

function renderFolderStatus() {
  if (!DESKTOP) return;
  const el = $('#folderStatus');
  const saves = state.dir?.path;
  const pics = desk.info?.gameDir ? 'Choice pictures come from your game install.' : 'Game folder not found, so choice pictures are off.';
  el.innerHTML = `${saves ? `<b>Save folder</b><br>${esc(saves)} (${state.files.size} files)<br>` : ''}
    <span class="desk-links">${saves ? '<a href="#" data-act="open">Open in Explorer</a> · <a href="#" data-act="reload">Reload</a><br>' : ''}
    ${esc(pics)} ${desk.info?.gameDir ? '' : '<a href="#" data-act="game">Locate game</a>'}</span>`;
  el.querySelectorAll('a[data-act]').forEach(a => a.onclick = async e => {
    e.preventDefault();
    if (a.dataset.act === 'open') desk.api.open_folder(saves);
    if (a.dataset.act === 'reload') await loadDesktop(saves);
    if (a.dataset.act === 'game') {
      const r = await desk.api.choose_game_folder();
      if (r?.error) return toast(r.error, true);
      if (r) { desk.info = await desk.api.detect(); renderFolderStatus(); if (state.current) renderPanel(); }
    }
  });
}

// ---------------------------------------------------------------- choice pictures (desktop)
const hasThumbs = () => DESKTOP && desk.images && desk.info?.gameDir;
function imageFor(id, origin, ep, value) {
  const I = desk.images, e = I.choices[id];
  if (e?.options) { if (e.options[value]) return { name: e.options[value], exact: true }; }
  else if (e?.image) return { name: e.image, exact: true };
  const n = I.episodes[`${origin}|${ep}`] || I.seasons[origin];
  return n ? { name: n, exact: false } : null;
}
function thumbHtml(id, origin, ep, value) {
  if (!hasThumbs()) return '';
  const im = imageFor(id, origin, ep, value); if (!im) return '';
  const kind = desk.images.images[im.name]?.kind || 'decision';
  const tip = im.exact ? "Picture from the game's choice screen" : 'Episode artwork. The game has no picture for this exact choice.';
  return `<div class="thumb ${im.exact ? '' : 'generic'} ${kind}" data-img="${im.name}" data-kind="${kind}" title="${esc(tip)}"></div>`;
}
function hydrateThumbs(root) {
  if (!hasThumbs() || !root) return;
  root.querySelectorAll('.thumb[data-img]:not(.loaded)').forEach(async el => {
    const name = el.dataset.img;
    if (!desk.cache.has(name)) desk.cache.set(name, desk.api.image(name, el.dataset.kind));
    const url = await desk.cache.get(name);
    if (url) { el.style.backgroundImage = `url("${url}")`; el.classList.add('loaded'); } else el.classList.add('missing');
  });
}
function bytesToB64(b) { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); }
function b64ToBytes(s) { const bin = atob(s), out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }

// ---------------------------------------------------------------- loading
async function openFolder() {
  if (!window.showDirectoryPicker) { $('#dirInput').click(); return; }
  let dir;
  try { dir = await window.showDirectoryPicker({ id: 'twd-saves', mode: 'readwrite', startIn: 'documents' }); }
  catch (e) { if (e.name !== 'AbortError') toast(e.message, true); return; }
  const files = new Map();
  for await (const [name, h] of dir.entries()) if (h.kind === 'file' && /\.(bundle|estore|epage|prop)$/i.test(name)) {
    files.set(name, new Uint8Array(await (await h.getFile()).arrayBuffer()));
  }
  await loadFiles(files, dir);
}

async function loadFileList(list, dir) {
  const files = new Map();
  for (const f of list) if (/\.(bundle|estore|epage|prop)$/i.test(f.name)) files.set(f.name, new Uint8Array(await f.arrayBuffer()));
  await loadFiles(files, dir);
}

async function loadFiles(files, dir, auto) {
  if (dirtySlots().length && !confirm('You have unsaved changes. Load another folder and lose them?')) return;
  state.files = files; state.dir = dir;
  state.slots = await M.loadSlots(files);
  state.current = null;
  $('#folderStatus').textContent = dir ? `Folder: ${dir.name} (${files.size} save files)` : `${files.size} save files loaded (download mode)`;
  renderFolderStatus();
  if (!state.slots.length) toast('No Walking Dead save slots found here. Pick the "The Walking Dead Definitive" folder.', true);
  else { toast(`${auto ? 'Found your saves automatically. L' : 'L'}oaded ${state.slots.length} save slot${state.slots.length > 1 ? 's' : ''}.`); selectSlot(state.slots.find(s => s.bundle) || state.slots[0]); }
  renderSlots(); updateSavebar();
  document.getElementById('editor').scrollIntoView();
}

// ---------------------------------------------------------------- slot list
function renderSlots() {
  const list = $('#slotList');
  if (!state.slots.length) { list.innerHTML = '<p class="empty">No saves loaded yet.<br>Use <b>Open save folder</b> above.</p>'; return; }
  let html = '', last = '';
  for (const s of state.slots) {
    if (s.season !== last) { html += `<div class="slot-group">${esc(s.info.title)}</div>`; last = s.season; }
    const done = M.completedEpisodes(s).length, total = s.info.episodes.length;
    const sub = s.isNew ? 'new - not saved yet' : (!s.bundle ? 'event log only' : `${done}/${total} episodes finished`);
    html += `<button class="slot-btn ${s === state.current ? 'active' : ''}" data-k="${s.season}:${s.num}">
      <span class="t">Slot ${s.num}${M.isDirty(s) ? '<span class="dot" title="unsaved changes"></span>' : ''}</span><span class="s">${esc(sub)}</span></button>`;
  }
  list.innerHTML = html;
  list.querySelectorAll('.slot-btn').forEach(b => b.onclick = () => selectSlot(state.slots.find(s => `${s.season}:${s.num}` === b.dataset.k)));
}

function selectSlot(s) {
  state.current = s; state.filter = 'all'; state.q = '';
  if (!state.snapshot.has(s)) state.snapshot.set(s, snapshotOf(s));
  renderSlots(); renderPanel();
}

function snapshotOf(s) {
  const snap = new Map();
  if (M.hasText(s)) for (const c of M.s1TextChoices()) snap.set('t:' + c.key, M.getText(s, c));
  if (M.hasEvents(s)) for (const c of M.eventChoicesFor(s.season)) snap.set('e:' + c.id, M.getEvent(s, c));
  return snap;
}

// ---------------------------------------------------------------- panel
function renderPanel() {
  const s = state.current, p = $('#panel');
  if (!s) { p.innerHTML = ''; return; }
  const done = M.completedEpisodes(s);
  const events = M.hasEvents(s) ? M.eventChoicesFor(s.season) : [];
  const setCount = events.filter(c => { const v = M.getEvent(s, c); return v !== false && v !== null; }).length;
  const files = [s.files.bundle, s.files.store, ...s.pages.map(x => x.name)].filter(Boolean);
  let html = `<div class="panel-head"><div><h2>${esc(s.info.title)} <span style="color:var(--dim)">/ slot ${s.num}</span></h2>
    <div class="files">${files.map(esc).join(' · ') || 'new slot'}</div></div>
    <div class="badges">
      <span class="badge ${done.length ? 'ok' : ''}">${done.length}/${s.info.episodes.length} episodes finished</span>
      ${M.hasEvents(s) ? `<span class="badge">${setCount} of ${events.length} tracked choices set</span>` : ''}
      ${s.isNew ? '<span class="badge warn">new - not saved</span>' : ''}
      ${s.season !== 'wd1' ? '<span class="badge warn" title="Later seasons are edited through the event log. Test in-game and keep your backups.">event log editing</span>' : ''}
    </div></div>`;
  if (s.errors.length) html += `<div class="errors"><b>Some files could not be read.</b> Those parts are not editable.<br>${s.errors.map(esc).join('<br>')}</div>`;

  // episodes
  html += `<section class="card"><h3>Episodes</h3><p class="card-note">Tick the episodes this slot has finished. The game unlocks the next episode from these.</p><div class="episodes">`;
  for (const ep of s.info.episodes) {
    const d = done.includes(ep);
    html += `<label class="ep ${d ? 'done' : ''}"><input type="checkbox" data-ep="${ep}" ${d ? 'checked' : ''} ${s.bundle || s.isNew ? '' : 'disabled'}>
      <span><span class="num">${epLabel(s.season, ep)}</span><br><span class="name">${esc(M.episodeTitle(s.season, ep))}</span></span></label>`;
  }
  const next = s.info.episodes.find(e => !done.includes(e)) || s.info.episodes[s.info.episodes.length - 1];
  const latest = M.latestSave(s);
  html += `</div><div class="fresh">Start next episode fresh:
    <select id="freshEp">${s.info.episodes.map(e => `<option value="${e}" ${e === next ? 'selected' : ''}>${epLabel(s.season, e)} - ${esc(M.episodeTitle(s.season, e))}</option>`).join('')}</select>
    <button class="btn small" id="freshBtn">Apply</button>
    <span>${latest ? `currently resumes from <code>${esc(latest)}</code>` : 'no autosave will be resumed'}</span></div></section>`;

  // Season 1 text choices
  if (M.hasText(s)) {
    const title = s.season === 'wd1' ? 'Season 1 + 400 Days choices' : 'Season 1 choices carried into this slot';
    const note = s.season === 'wd1'
      ? 'These are the decisions Season 1 keeps, and what Season 2 imports from this slot.'
      : 'Season 2 keeps its own copy of your Season 1 decisions. Changing them here changes what Season 2 remembers.';
    html += `<section class="card"><h3>${title}</h3><p class="card-note">${note}</p>`;
    const byEp = group(M.s1TextChoices(), c => c.episode);
    for (const [ep, list] of byEp) {
      html += `<div class="ep-group"><h4>${epLabel('wd1', ep)} · ${esc(M.episodeTitle('wd1', ep))}</h4>`;
      for (const c of list) {
        const v = M.getText(s, c), was = state.snapshot.get(s)?.get('t:' + c.key);
        const opts = [...c.options]; if (v != null && !opts.includes(v)) opts.push(v);
        const th = thumbHtml(c.key, 'wd1', c.episode, v);
        html += `<div class="choice ${v !== was ? 'changed' : ''} ${th ? 'has-thumb' : ''}">${th}<div><div class="label">${esc(c.label)}</div>${c.label !== c.key ? `<div class="sub">${esc(c.key)}</div>` : ''}</div>
          <div class="seg" data-text="${esc(c.key)}">${opts.map(o => `<button data-v="${esc(o)}" class="${o === v ? 'on' : ''}">${esc(pretty(o))}</button>`).join('')}</div></div>`;
      }
      html += `</div>`;
    }
    html += `</section>`;
  }

  // event choices
  if (M.hasEvents(s)) {
    const origins = [...new Set(events.map(c => c.origin))];
    html += `<section class="card"><h3>Choices${origins.length > 1 ? '' : ''}</h3>
      <p class="card-note">Each choice is stored as the dialog node you saw. "Not set" means none of that choice's nodes are in this slot's log.</p>
      <div class="tools">${origins.length > 1 ? ['all', ...origins].map(o => `<button class="chip ${state.filter === o ? 'on' : ''}" data-filter="${o}">${o === 'all' ? 'All' : esc(originName(o, s.season))}</button>`).join('') : ''}
        <input type="text" class="search" id="search" placeholder="Search choices..." value="${esc(state.q)}"></div><div id="choiceList"></div></section>`;
  }

  // advanced
  if (s.metaPs) {
    html += `<section class="card"><details class="adv"><summary>Advanced: raw slot metadata</summary><table class="meta">`;
    for (const e of M.metadataEntries(s, state.dict)) {
      const input = e.type === 'bool' ? `<input type="checkbox" data-meta="${T.hex(e.key)}" data-type="bool" ${e.value ? 'checked' : ''}>`
        : `<input type="${e.type === 'String' ? 'text' : 'number'}" step="any" data-meta="${T.hex(e.key)}" data-type="${e.type}" value="${esc(e.value)}">`;
      html += `<tr><td>${esc(e.name)}</td><td>${esc(e.type)}</td><td>${['int32', 'float', 'bool', 'String'].includes(e.type) ? input : esc(String(e.value))}</td></tr>`;
    }
    html += `</table></details></section>`;
  }
  p.innerHTML = html;
  if (M.hasEvents(s)) renderChoices();
  hydrateThumbs(p);
  bindPanel();
}

function renderChoices() {
  const s = state.current, el = $('#choiceList'); if (!el) return;
  const q = state.q.trim().toLowerCase();
  const list = M.eventChoicesFor(s.season).filter(c => (state.filter === 'all' || c.origin === state.filter) && (!q || c.label.toLowerCase().includes(q)));
  if (!list.length) { el.innerHTML = '<p class="empty">No choices match.</p>'; return; }
  let html = '';
  for (const [key, items] of group(list, c => c.origin + ':' + c.episode)) {
    const c0 = items[0];
    html += `<div class="ep-group"><h4>${epLabel(c0.origin, c0.episode)} · ${esc(M.episodeTitle(c0.origin, c0.episode))}${c0.origin !== s.season ? ` <span style="color:var(--dim)">(${esc(originName(c0.origin, s.season))})</span>` : ''}</h4>`;
    for (const c of items) {
      const v = M.getEvent(s, c), was = state.snapshot.get(s)?.get('e:' + c.id);
      let seg;
      if (c.alts) seg = [[true, 'Yes'], [false, 'No']].map(([x, l]) => `<button data-v="${x}" class="${v === x ? 'on' : ''} ${x ? '' : 'none'}">${l}</button>`).join('');
      else seg = Object.keys(c.options).map(o => `<button data-v="${esc(o)}" class="${v === o ? 'on' : ''}">${esc(pretty(o))}</button>`).join('')
        + `<button data-v="" class="none ${v === null ? 'on' : ''}">Not set</button>`;
      const th = thumbHtml(c.id, c.origin, c.episode, v);
      html += `<div class="choice ${v !== was ? 'changed' : ''} ${th ? 'has-thumb' : ''}">${th}<div><div class="label">${esc(c.label)}</div></div>
        <div class="seg" data-event="${esc(c.id)}">${seg}</div></div>`;
    }
    html += `</div>`;
  }
  el.innerHTML = html;
  hydrateThumbs(el);
  el.querySelectorAll('.seg[data-event]').forEach(seg => seg.querySelectorAll('button').forEach(b => b.onclick = () => {
    const c = M.eventChoicesFor(s.season).find(x => x.id === seg.dataset.event);
    const raw = b.dataset.v;
    M.setEvent(s, c, c.alts ? raw === 'true' : (raw || null));
    changed();
  }));
}

function bindPanel() {
  const s = state.current, p = $('#panel');
  p.querySelectorAll('input[data-ep]').forEach(i => i.onchange = () => { M.setCompleted(s, Number(i.dataset.ep), i.checked); changed(true); });
  const fb = $('#freshBtn'); if (fb) fb.onclick = () => { M.startFresh(s, Number($('#freshEp').value)); changed(true); toast('The slot will start that episode from the beginning.'); };
  p.querySelectorAll('.seg[data-text] button').forEach(b => b.onclick = () => {
    const c = M.s1TextChoices().find(x => x.key === b.parentElement.dataset.text);
    M.setText(s, c, b.dataset.v); changed(true);
  });
  p.querySelectorAll('.chip[data-filter]').forEach(b => b.onclick = () => { state.filter = b.dataset.filter; p.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b)); renderChoices(); });
  const se = $('#search'); if (se) se.oninput = () => { state.q = se.value; renderChoices(); };
  p.querySelectorAll('[data-meta]').forEach(i => i.onchange = () => {
    const key = BigInt(i.dataset.meta), t = i.dataset.type;
    const v = t === 'bool' ? i.checked : t === 'String' ? i.value : t === 'int32' ? Math.trunc(Number(i.value)) : Number(i.value);
    M.setMetadata(s, key, t, v); changed(true);
  });
}

function changed(full) {
  const y = window.scrollY;
  if (full) renderPanel(); else { renderChoices(); }
  renderSlots(); updateSavebar();
  window.scrollTo(0, y);
}

// ---------------------------------------------------------------- saving
const dirtySlots = () => state.slots.filter(M.isDirty);
function collectChanges() {
  const out = new Map();
  for (const s of dirtySlots()) for (const [k, v] of M.changedFiles(s)) out.set(k, v);
  return out;
}
function updateSavebar() {
  const n = dirtySlots().length;
  $('#savebar').hidden = n === 0;
  $('#saveSummary').textContent = `${n} slot${n === 1 ? '' : 's'} with unsaved changes`;
  $('#saveFolder').hidden = !state.dir;
}

async function verify(files) {
  for (const [name, bytes] of files) {
    if (name.endsWith('.bundle')) { const b = await T.parseBundle(bytes); for (const e of b.entries) if (T.typeName(e.type) === 'PropertySet') await T.parsePropFile(e.data); }
    else if (name.endsWith('.estore')) await T.parseEventStore(bytes);
    else if (name.endsWith('.epage')) await T.parseEventPage(bytes);
  }
}

async function saveToFolder() {
  if (!state.dir) return downloadZip();
  let files;
  try { files = collectChanges(); await verify(files); } catch (e) { toast('Not saved: an edited file failed its check (' + e.message + ').', true); return; }
  if (state.dir.desktop) {
    const payload = {}; for (const [n, b] of files) payload[n] = bytesToB64(b);
    const r = await desk.api.write_saves(state.dir.path, payload);
    if (r.error) { toast('Save failed: ' + r.error, true); return; }
    for (const [name, bytes] of files) state.files.set(name, bytes);
    dirtySlots().forEach(s => { M.markClean(s, files); state.snapshot.set(s, snapshotOf(s)); });
    renderSlots(); renderPanel(); updateSavebar(); renderFolderStatus();
    toast(`Saved ${files.size} file${files.size === 1 ? '' : 's'}. Backup: ${r.backupName}`);
    return;
  }
  try {
    if ((await state.dir.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('write permission was not granted');
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const root = await state.dir.getDirectoryHandle('TWD Save Studio backups', { create: true });
    const bak = await root.getDirectoryHandle(stamp, { create: true });
    for (const name of files.keys()) if (state.files.has(name)) await writeFile(bak, name, state.files.get(name));
    for (const [name, bytes] of files) await writeFile(state.dir, name, bytes);
    for (const [name, bytes] of files) state.files.set(name, bytes);
    dirtySlots().forEach(s => { M.markClean(s, files); state.snapshot.set(s, snapshotOf(s)); });
    renderSlots(); renderPanel(); updateSavebar();
    toast(`Saved ${files.size} file${files.size === 1 ? '' : 's'}. Backup: TWD Save Studio backups/${stamp}`);
  } catch (e) { toast('Save failed: ' + e.message, true); }
}
async function writeFile(dir, name, bytes) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable(); await w.write(bytes); await w.close();
}

async function downloadZip() {
  let files;
  try { files = collectChanges(); await verify(files); } catch (e) { toast('Not exported: an edited file failed its check (' + e.message + ').', true); return; }
  const readme = `TWD Save Studio export - ${new Date().toLocaleString()}\r\n\r\n1. Close the game.\r\n2. Back up Documents\\Telltale Games\\The Walking Dead Definitive\r\n3. Copy these files into that folder and replace the existing ones.\r\n4. If Steam Cloud reports a conflict when you launch, keep the LOCAL files.\r\n\r\nFiles:\r\n${[...files.keys()].join('\r\n')}\r\n`;
  const zip = makeZip(new Map([...files, ['README.txt', new TextEncoder().encode(readme)]]));
  const a = document.createElement('a'); a.href = URL.createObjectURL(zip); a.download = 'twd-edited-saves.zip'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`Downloaded ${files.size} edited file${files.size === 1 ? '' : 's'}. Copy them into your save folder.`);
}

async function discard() {
  if (!confirm('Discard all unsaved changes?')) return;
  const keep = state.current && !state.current.isNew ? `${state.current.season}:${state.current.num}` : null;
  state.slots = await M.loadSlots(state.files); state.snapshot.clear();
  state.current = null;
  const s = state.slots.find(x => `${x.season}:${x.num}` === keep) || state.slots[0];
  renderSlots(); updateSavebar(); if (s) selectSlot(s); else $('#panel').innerHTML = '';
}

// ---------------------------------------------------------------- new slot
const NEW_HINTS = {
  wd1: 'Makes a Season 1 slot. Tick the episodes you want finished, pick the choices, and Season 2 can import it.',
  wd2: 'Makes a Season 2 slot. Your Season 1 choices are copied from your first Season 1 slot if one is loaded. Experimental: starting the season in-game and then editing that slot is more reliable.',
  wd3: 'Makes an A New Frontier slot with an empty event log. Experimental: starting the season in-game and then editing that slot is more reliable.',
  wd4: 'Makes a Final Season slot with an empty event log. Experimental: starting the season in-game and then editing that slot is more reliable.',
  wdm: 'Makes a Michonne slot with an empty event log. Experimental.',
};
function updateNewHint() {
  const season = $('#newSeason').value;
  const used = state.slots.filter(s => s.season === season).map(s => s.num);
  let n = 1; while (used.includes(n)) n++;
  $('#newNum').value = n;
  $('#newHint').textContent = NEW_HINTS[season];
}
function openNewDialog() { updateNewHint(); $('#newDialog').showModal(); }
function onNewDialogClose() {
  if ($('#newDialog').returnValue !== 'ok') return;
  const season = $('#newSeason').value, num = Math.max(1, Math.min(99, Number($('#newNum').value) || 1));
  const existing = state.slots.find(s => s.season === season && s.num === num);
  if (existing && !confirm(`${M.SEASONS[season].title} slot ${num} already exists. Replace it with a new empty slot when you save?`)) return;
  const s = M.createSlot(season, num, state.slots);
  if (existing) { s.files.store = existing.files.store || s.files.store; s.pages = []; state.slots.splice(state.slots.indexOf(existing), 1, s); }
  else state.slots.push(s);
  state.slots.sort((a, b) => M.SEASON_ORDER.indexOf(a.season) - M.SEASON_ORDER.indexOf(b.season) || a.num - b.num);
  state.snapshot.set(s, snapshotOf(s));
  selectSlot(s); updateSavebar();
  document.getElementById('editor').scrollIntoView();
  if (!state.dir) toast('New slot created. Use "Download .zip" when you are done, or open your save folder first to save straight into it.');
}

// ---------------------------------------------------------------- helpers
function group(list, keyFn) { const m = new Map(); for (const x of list) { const k = keyFn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; }
function epLabel(season, ep) { return season === 'wdm' ? `Ep ${ep - 100}` : `Ep ${ep}`; }
function originName(o, slotSeason) { return o === slotSeason ? 'This season' : (M.SEASONS[o]?.title || o); }
function pretty(v) {
  if (v === 'true') return 'Yes'; if (v === 'false') return 'No';
  v = String(v).replace(/^inventory - /, '');
  if (/^[a-z]/.test(v) && v.length < 20) v = v.replace(/\b[a-z]/g, ch => ch.toUpperCase());
  return v.replace(/([a-z])([A-Z])/g, '$1 $2');
}
let toastTimer;
function toast(msg, bad) {
  const t = $('#toast'); t.textContent = msg; t.classList.toggle('bad', !!bad); t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), bad ? 7000 : 4200);
}
