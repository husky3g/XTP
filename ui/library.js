'use strict';
// The Games, Emulators and Homebrew tabs: what is on the console beside a folder on this PC.
const WORDS = { games: ['game', 'games'], emulators: ['emulator', 'emulators'], homebrew: ['app', 'apps'] }, HEAD = { games: 'Games', emulators: 'Emulators', homebrew: 'Homebrew' };
const xpath = p => p.replace(/^\/([^/:]+):?/, '$1:').replace(/\//g, '\\') + (/^\/[^/]+$/.test(p) ? '\\' : ''); // "/E/Games" as "E:\Games"
const plainName = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const pcName = p => p.split(/[\\/]/).pop();

class LibraryShelf {
  constructor(kind, side) {
    this.kind = kind; this.side = side; this.xbox = side === 'xbox'; this.items = []; this.sel = new Set(); this.folders = []; this.where = ''; this.dir = ''; this.loaded = this.loading = this.again = false; this.last = '';
    this.root = $(`${kind}-${side}`); this.count = el('span', { className: 'hint' }); this.bar = el('progress', { max: 1, hidden: true });
    this.copy = el('button', { onclick: () => this.send(this.picked()) }, this.xbox ? 'Copy to PC' : 'Send to Xbox');
    this.del = el('button', { className: 'danger', onclick: () => this.remove() }, 'Delete');
    this.filter = el('input', { type: 'search', placeholder: 'Filter', 'aria-label': `Filter ${WORDS[kind][1]}`, oninput: () => this.draw() });
    this.body = el('div', { className: 'shelf' });
    const games = kind === 'games', extra = !games ? [] : this.xbox ? [el('button', { id: 'backup' }, 'Back up disc to PC')] : [el('button', { id: 'sendgame', title: 'Send a disc image or a game folder from anywhere on this PC', onclick: sendGameFile }, 'Send another')];
    this.place = this.xbox ? el('select', { 'aria-label': 'Folder on the Xbox', onchange: () => this.pickPlace() }) : el('span', { className: 'hint where' });
    this.root.append(el('div', { className: 'tools' }, el('h2', {}, `${HEAD[kind]} on ${this.xbox ? 'Xbox' : 'this PC'}`), this.count, this.copy, ...extra, this.del, el('button', { onclick: () => this.load() }, 'Refresh')),
      el('div', { className: 'placebar' }, this.place, ...(this.xbox ? [] : [el('button', { id: `choose-${kind}`, onclick: () => this.choose() }, 'Choose folder'), this.open = el('button', { onclick: () => attempt(() => xtp.libraryOpen(kind)) }, 'Open folder')]), this.filter), this.bar, this.body);
    this.bindDrop(); this.draw();
  }
  get other() { return shelves[this.kind][this.xbox ? 'pc' : 'xbox']; }
  picked() { return this.items.filter(i => this.sel.has(i.path)); }
  reset() { if (!this.xbox) return this.mark(); this.items = []; this.sel.clear(); this.folders = []; this.loaded = false; this.last = ''; this.draw(); }

  async load(quiet) {
    if (this.xbox && !connected) return this.reset();
    if (this.loading) { this.again = true; return; }
    this.loading = true; if (!this.loaded) this.draw();
    if (!quiet && this.xbox) { this.bar.hidden = false; this.bar.value = 0; }
    const who = connected;
    try {
      const r = await xtp.libraryLoad(this.side, this.kind, this.where, !!quiet);
      if (!r.stale && (!this.xbox || who === connected)) {
        if (this.xbox) this.folders = r.folders; else { this.dir = r.dir; this.missing = r.missing; }
        const next = JSON.stringify(r); this.loaded = true;
        if (next !== this.last) { this.last = next; this.items = r.items; const have = new Set(r.items.map(i => i.path)); this.sel = new Set([...this.sel].filter(p => have.has(p))); }
      }
    } catch (e) { if (!quiet) toast(e.message, true); }
    this.loading = false; this.bar.hidden = true; this.draw();
    if (this.again) { this.again = false; this.load(true); }
  }

  drawPlace() {
    if (!this.xbox) {
      this.place.textContent = this.dir || 'No folder chosen'; this.place.title = this.dir; this.open.disabled = !this.dir;
      return;
    }
    const usual = this.folders.filter(f => f.exists && f.kind === this.kind).map(f => f.path), rest = this.folders.filter(f => f.exists && f.kind !== this.kind).map(f => f.path);
    const known = [...usual, ...rest]; if (this.where && !known.includes(this.where)) known.push(this.where);
    this.place.replaceChildren(el('option', { value: '' }, usual.length > 1 ? `All ${this.kind} folders` : usual.length ? xpath(usual[0]) : `${HEAD[this.kind]} folders`), ...known.filter(p => usual.length > 1 || p !== usual[0]).map(p => el('option', { value: p }, xpath(p))), el('option', { value: '*' }, 'Another folder'));
    this.place.value = this.where && known.includes(this.where) && !(usual.length === 1 && this.where === usual[0]) ? this.where : ''; this.place.disabled = !connected;
  }
  async pickPlace() {
    let to = this.place.value;
    if (to === '*') {
      const input = el('input', { value: xpath(this.where || defaultDir(this.kind)), spellcheck: false, required: true });
      if (!await ask({ title: `Show ${this.kind} from`, ok: 'Show', body: [el('label', {}, 'Folder on the Xbox', input)] })) return this.drawPlace();
      to = tidyDir(input.value);
    }
    this.where = to; settings[`${this.kind}Place`] = to; xtp.settings({ [`${this.kind}Place`]: to }); this.sel.clear(); this.loaded = false; this.items = []; this.load();
  }
  async choose() {
    if (!await attempt(() => xtp.libraryChoose(this.kind))) return false;
    this.sel.clear(); this.loaded = false; await this.load(); return true;
  }

  // A game without its own picture borrows the one from its saves.
  picture(i) {
    if (i.image) return i.image;
    const n = plainName(i.title); return n && [...xboxSaves.titles, ...pcSaves.titles].find(t => t.image && plainName(t.name) === n)?.image;
  }
  draw() {
    this.drawPlace();
    const top = this.body.scrollTop, q = this.filter.value.trim().toLowerCase(), list = this.items.filter(i => `${i.title} ${i.name}`.toLowerCase().includes(q)), n = this.items.length, word = WORDS[this.kind];
    this.filter.hidden = n < 9 && !q; this.count.textContent = n ? `${n} ${word[n === 1 ? 0 : 1]}` : '';
    const empty = this.loading ? `Looking for ${word[1]}` : q && n ? 'Nothing matches the filter.' : this.xbox
      ? connected ? `No ${word[1]} were found here. Drop some from this PC to add them.` : `Connect to an Xbox to see its ${word[1]}.`
      : !this.dir ? `Choose the folder where you keep your ${this.kind}. XTP shows the ${this.kind === 'games' ? 'game folders and disc images' : `${word[0]} folders and zips`} in it.`
        : this.missing ? `${this.dir} cannot be found. Reconnect its drive or choose another folder.` : `No ${word[1]} in this folder yet. Drag them from the Xbox side, or drop them from Explorer.`;
    this.body.replaceChildren(list.length ? el('div', { className: 'tiles' }, ...list.map(i => this.tile(i))) : el('div', { className: 'empty' }, empty));
    this.body.scrollTop = top; this.mark();
  }
  tile(i) {
    const pic = this.picture(i), where = this.xbox && !this.where && this.folders.filter(f => f.exists && f.kind === this.kind).length > 1 ? `${xpath(i.dir)}` : '';
    const what = i.broken ? 'Incomplete' : { folder: this.xbox ? where || 'Folder' : 'Folder', image: `Disc image, ${fmt(i.size)}`, zip: `Zip, ${fmt(i.size)}` }[i.type];
    const n = el('button', { className: 'tile', draggable: true, title: `${i.title}\n${this.xbox ? xpath(i.path) : i.path}${i.broken ? `\nThis folder has no ${this.kind === 'games' ? 'default.xbe' : 'program'}, so it will not start.` : ''}`,
      onclick: e => { if (e.ctrlKey) this.sel.has(i.path) ? this.sel.delete(i.path) : this.sel.add(i.path); else if (e.shiftKey && this.anchor) this.range(i.path); else this.sel = new Set([i.path]); if (!e.shiftKey) this.anchor = i.path; this.mark(); this.chosen(); },
      ondblclick: () => this.xbox && this.kind === 'emulators' ? viewRoms(i) : this.send(this.picked()),
      onkeydown: e => { if (e.key === 'Delete') this.remove(); },
      oncontextmenu: e => { e.preventDefault(); if (!this.sel.has(i.path)) { this.sel = new Set([i.path]); this.mark(); } this.menu(e.clientX, e.clientY); },
      ondragstart: e => {
        if (!this.sel.has(i.path)) { this.sel = new Set([i.path]); this.mark(); }
        if (!this.xbox) { e.preventDefault(); xtp.libraryDrag(this.picked().map(x => x.path)); } // real files, so Explorer accepts them too
        else { e.dataTransfer.setData(`text/xtp-${this.kind}`, 'xbox'); e.dataTransfer.effectAllowed = 'copy'; }
      } }, pic ? el('img', { className: 'savepic', src: pic, alt: '', draggable: false }) : el('span', { className: 'savepic blank letters' }, i.title.split(/[\s_-]+/).filter(w => /^\w/.test(w)).slice(0, 2).map(w => w[0].toUpperCase()).join('')), el('b', {}, i.title), el('small', {}, what));
    n.dataset.key = i.path; return n;
  }
  range(to) {
    const keys = [...this.body.querySelectorAll('.tile')].map(n => n.dataset.key), a = keys.indexOf(this.anchor), b = keys.indexOf(to);
    this.sel = new Set(keys.slice(Math.min(a, b), Math.max(a, b) + 1));
  }
  mark() {
    for (const n of this.body.querySelectorAll('.tile')) { const on = this.sel.has(n.dataset.key); n.classList.toggle('sel', on); n.setAttribute('aria-pressed', on); }
    this.copy.disabled = !this.sel.size || !connected; this.del.disabled = !this.sel.size;
  }
  chosen() { if (this.xbox && this.kind === 'emulators' && this.sel.size === 1) showRoms(this.picked()[0]); }

  async menu(x, y) {
    const p = this.picked(), one = p.length === 1, folders = p.some(i => i.type === 'folder' && !i.broken), del = ['Delete', () => this.remove(), false, true];
    if (this.xbox) return showMenu(x, y, [...(this.kind === 'emulators' ? [['View ROMs', () => viewRoms(p[0]), !one], ['Add ROMs', () => { viewRoms(p[0]).then(addRoms); }, !one]] : []),
      ...(this.kind === 'games' && folders ? [['Copy to PC as a folder', () => this.toPc(p, 'folder')], ['Copy to PC as a disc image (.iso)', () => this.toPc(p, 'iso')]] : [['Copy to PC', () => this.toPc(p, 'folder')]]),
      ['Rename', () => this.rename(p[0]), !one], ['Show in Files', () => { $('tab-files').click(); remote.open(p[0].dir); }, !one], del]);
    const dirs = connected ? (await attempt(() => xtp.folders()) || []).filter(f => f.kind === this.kind) : [];
    showMenu(x, y, [...dirs.sort((a, b) => b.exists - a.exists).map(f => [`Send to ${xpath(f.path)}${f.exists ? '' : ' (new folder)'}`, () => sendToXbox(this.kind, p, f.path)]), [connected ? 'Send to another folder' : 'Send to Xbox', () => sendToXbox(this.kind, p), !connected],
      ['Show in Explorer', () => attempt(() => xtp.libraryShow(p[0].path)), !one], del]);
  }

  // Drag and the button ask how to copy; the right-click menu already says.
  async send(items) {
    if (!items.length || !connected) return;
    if (!this.xbox) return sendToXbox(this.kind, items);
    if (this.kind !== 'games' || !items.some(i => i.type === 'folder')) return this.toPc(items, 'folder');
    const as = el('select', {}, el('option', { value: 'folder' }, 'Game folder'), el('option', { value: 'iso' }, 'Disc image (.iso)')); as.value = LibraryShelf.as || 'folder';
    if (!await ask({ title: items.length === 1 ? `Copy ${items[0].title} to this PC` : `Copy ${items.length} games to this PC`, ok: 'Copy', body: [el('label', {}, 'Copy as', as)] })) return;
    LibraryShelf.as = as.value; this.toPc(items, as.value);
  }
  async toPc(items, as) {
    if (!this.other.dir && !await this.other.choose()) return;
    const have = new Set(this.other.items.map(i => pcName(i.path).toLowerCase())), clash = as === 'iso' ? [] : items.filter(i => have.has(i.name.toLowerCase()));
    if (clash.length && !await askReplace('this PC', clash.map(i => i.title))) return;
    if (as === 'iso') toast(`Reading ${items.length === 1 ? items[0].title : `${items.length} games`}`);
    await attempt(() => xtp.libraryToPc(this.kind, items, as));
  }
  async rename(i) {
    const n = await askName('Rename', i.name, 'Rename');
    if (n && n !== i.name) { await attempt(() => xtp.remoteRename(i.dir, i.name, n)); this.load(true); }
  }
  async remove() {
    const p = this.picked(); if (!p.length) return;
    const what = p.length === 1 ? p[0].title : `${p.length} ${WORDS[this.kind][1]}`, roms = this.xbox && this.kind === 'emulators' ? ` Any ROMs inside ${p.length === 1 ? 'it' : 'them'} are deleted too.` : '';
    if (!await ask({ title: `Delete ${this.kind}?`, ok: 'Delete', danger: true, body: [el('p', {}, this.xbox ? `${what} will be deleted from the Xbox.${roms} This cannot be undone.` : `${what} will be moved to the Recycle Bin.`)] })) return;
    if (this.xbox) await attempt(async () => { for (const i of p) await xtp.remoteRemove(i.dir, [{ name: i.name, dir: i.type === 'folder' }]); }); else await attempt(() => xtp.libraryTrash(p.map(i => i.path)));
    this.load(true); if (this.xbox && this.kind === 'emulators') showRoms(null);
  }

  bindDrop() {
    const type = `text/xtp-${this.kind}`, roms = e => !this.xbox && this.kind === 'emulators' && e.dataTransfer.types.includes('text/xtp');
    this.root.ondragover = e => {
      if (!(e.dataTransfer.types.includes(type) ? !this.xbox : roms(e) || e.dataTransfer.types.includes('Files'))) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; this.root.classList.add('drop');
    };
    this.root.ondragleave = e => { if (!this.root.contains(e.relatedTarget)) this.root.classList.remove('drop'); };
    this.root.ondrop = e => {
      e.preventDefault(); this.root.classList.remove('drop');
      if (e.dataTransfer.types.includes(type)) return this.xbox ? undefined : this.other.send(this.other.picked());
      if (roms(e)) return romPane.opts.send(romPane.selected());
      this.receive(xtp.dropPaths([...e.dataTransfer.files]));
    };
  }
  async receive(paths) {
    if (!paths.length) return;
    if (this.xbox && !connected) return toast('Connect to an Xbox first', true);
    const found = await attempt(() => xtp.libraryInspect(this.kind, paths)); if (!found) return;
    if (!found.length) return toast(this.kind === 'games' ? 'No Xbox games were found in what you dropped' : this.kind === 'homebrew' ? 'No Xbox apps were found in what you dropped' : 'No emulators were found in what you dropped. To add ROMs, drop them on the ROMs panel.', true);
    if (this.xbox) return sendToXbox(this.kind, found, this.where && this.where !== '*' ? this.where : undefined, true);
    if (!this.dir && !await this.choose()) return;
    const mine = this.dir.toLowerCase() + '\\', fresh = found.filter(i => !i.path.toLowerCase().startsWith(mine)), have = new Set(this.items.map(i => pcName(i.path).toLowerCase())), clash = fresh.filter(i => have.has(pcName(i.path).toLowerCase()));
    if (!fresh.length || (clash.length && !await askReplace('this PC', clash.map(i => i.title)))) return;
    attempt(() => xtp.libraryImport(this.kind, fresh));
  }
}
const askReplace = (place, names) => ask({ title: `Replace files on ${place}?`, ok: 'Replace', body: [el('p', {}, `${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''} already ${names.length === 1 ? 'exists' : 'exist'} there. Files with the same name will be replaced.`)] });

// Sends to a folder already picked from a menu, or asks which drive and folder to use.
async function sendToXbox(kind, items, where, confirm) {
  if (!connected) return toast('Connect to an Xbox first', true);
  if (!where || confirm) {
    if (kind === 'games' && items.length === 1 && items[0].type !== 'zip') return offerGame(items[0].path, where);
    const dest = await destination(kind, items.reduce((n, i) => n + i.size, 0), where), one = items.length === 1;
    const name = one ? el('input', { value: items[0].type === 'folder' ? pcName(items[0].path) : items[0].title, maxLength: 42, required: true, spellcheck: false }) : null;
    if (!await ask({ title: one ? items[0].title : `Send ${items.length} ${WORDS[kind][1]} to the Xbox`, ok: 'Send to Xbox', body: [...(one ? [] : [el('p', { className: 'hint' }, items.map(i => i.title).slice(0, 6).join(', ') + (items.length > 6 ? ` and ${items.length - 6} more` : ''))]), ...dest.nodes, one ? el('label', {}, 'Folder name', name) : null].filter(Boolean) })) return;
    where = dest.value(); remember(where, DEST[kind]); if (one) items = [{ ...items[0], as: name.value }];
  }
  const clash = await attempt(() => xtp.libraryTaken(where, items)); if (!clash) return;
  if (clash.length && !await askReplace('the Xbox', clash)) return;
  attempt(() => xtp.libraryToXbox(kind, items, where));
}

// ---- ROMs of the chosen emulator ----
let emulator = null, romToken = 0, romsReady = false;
const romSelect = el('select', { 'aria-label': 'ROMs folder', onchange: () => { if (emulator && romSelect.value) { xtp.romChoose(emulator.path, romSelect.value); romPane.open(romSelect.value); } } });
const romPane = new Pane('roms', 'ROMs', {
  sendLabel: 'Copy to PC', empty: () => !connected ? 'Connect to an Xbox to see its emulators.' : !emulator ? 'Choose an emulator on the Xbox to see its ROMs.' : !romsReady ? 'Looking for ROMs' : !romPane.path ? 'XTP did not recognise a ROMs folder in this emulator. Choose it above.' : 'No ROMs here yet. Drop them from Explorer to add them.',
  list: async p => { if (!emulator) throw new Error('Choose an emulator first'); p = tidyDir(p); const items = await xtp.remoteList(p); return { path: p, parent: p.toLowerCase().startsWith(emulator.path.toLowerCase() + '/') ? p.slice(0, p.lastIndexOf('/')) : null, items }; },
  child: (p, f) => rjoin(p, f.name), mkdir: (p, n) => xtp.remoteMkdir(p, n),
  send: s => s.length && attempt(() => xtp.romsToPc(romPane.path, s.map(({ name, dir, size }) => ({ name, dir, size })))),
  dropFiles: p => sendPaths(p, romPane),
  remove: async s => {
    if (!s.length || !await ask({ title: 'Delete ROMs?', ok: 'Delete', danger: true, body: [el('p', {}, `${s.length === 1 ? s[0].name : `${s.length} items`} will be deleted from the Xbox. This cannot be undone.`)] })) return;
    await attempt(() => xtp.remoteRemove(romPane.path, s.map(({ name, dir }) => ({ name, dir })))); romPane.open(romPane.path);
  },
  rename: async s => { if (s.length !== 1) return; const n = await askName('Rename', s[0].name, 'Rename'); if (n && n !== s[0].name) { await attempt(() => xtp.remoteRename(romPane.path, s[0].name, n)); romPane.open(romPane.path); } },
  menu: s => [['Add ROMs', addRoms, !romPane.path], ['Copy to PC', () => romPane.opts.send(s), !s.length], ['Rename', () => romPane.opts.rename(s), s.length !== 1], ['Refresh', () => romPane.open(romPane.path), !romPane.path], ['Delete', () => romPane.opts.remove(s), !s.length, true]]
});
romPane.root.querySelector('.tools').insertBefore(el('button', { id: 'addroms', onclick: addRoms }, 'Add ROMs'), romPane.action); romPane.drives.append(romSelect); romSelect.hidden = true;

async function showRoms(e) {
  const mine = ++romToken; emulator = e; romsReady = false; Object.assign(romPane, { path: '', items: [], parent: null }); romPane.sel.clear(); romPane.input.value = '';
  romPane.root.querySelector('h2').textContent = e ? `ROMs: ${e.title}` : 'ROMs'; romSelect.hidden = true; romPane.draw(); if (!e) return;
  const r = await attempt(() => xtp.romFolders(e.path)); if (!r || mine !== romToken) return;
  const pick = r.folders.find(f => f.path === r.chosen) || r.folders.find(f => f.likely);
  romSelect.replaceChildren(...(pick ? [] : [el('option', { value: '' }, 'Choose the ROMs folder')]), ...r.folders.map(f => el('option', { value: f.path }, f.name))); romSelect.value = pick ? pick.path : ''; romSelect.hidden = !r.folders.length;
  romsReady = true; if (pick) await romPane.open(pick.path); else romPane.draw();
}
async function viewRoms(e) { shelves.emulators.xbox.sel = new Set([e.path]); shelves.emulators.xbox.mark(); $('tab-emulators').click(); if (emulator?.path !== e.path || !romPane.path) await showRoms(e); romPane.rows.focus(); }
async function addRoms() {
  if (!connected || !romPane.path) return toast(emulator ? 'Choose the ROMs folder first' : 'Choose an emulator on the Xbox first', true);
  sendPaths(await attempt(() => xtp.romPick()) || [], romPane);
}

const shelves = {}; for (const k of ['games', 'emulators', 'homebrew']) shelves[k] = { xbox: new LibraryShelf(k, 'xbox'), pc: new LibraryShelf(k, 'pc') };
function openLibrary(kind) { const s = shelves[kind]; if (!s) return; if (!s.pc.loaded) s.pc.load(); if (!s.xbox.loaded) s.xbox.load(); }
function resetLibrary() { for (const s of Object.values(shelves)) { s.xbox.reset(); s.pc.mark(); } showRoms(null); for (const k in shelves) if (connected && !$(k).hidden) shelves[k].xbox.load(); }
xtp.on('library', m => { const s = shelves[m.kind]; if (m.changed) s.pc.load(true); else s.xbox.bar.value = m.done; });
xtp.on('finished', j => {
  if (j.state !== 'done') return;
  if (['download', 'backup', 'copy'].includes(j.type)) { for (const s of Object.values(shelves)) if (s.pc.dir && j.target.toLowerCase().startsWith(s.pc.dir.toLowerCase())) s.pc.load(true); return; }
  if (romPane.path && j.type === 'upload' && j.target.startsWith(romPane.path)) romPane.open(romPane.path);
  if (['game', 'store'].includes(j.type)) for (const s of Object.values(shelves)) if (s.xbox.loaded) s.xbox.load(true);
});
