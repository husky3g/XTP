'use strict';
// The Games, Emulators and Homebrew libraries: what is on the console, and what is in the
// folder the user chose on this PC.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { join } = require('./ftp');
const { cleanName } = require('./fatx');
const { openXiso, readXbe, readXbeArt } = require('./xiso');
const { walkLocal, toXbox, fromPath } = require('./sources');
const { findFolders } = require('./folders');
const { unzip } = require('./store');
const { decodeXpr } = require('./saves');

const IMAGE = /\.(iso|xiso)$/i, XBE = /\.xbe$/i, MAIN = /^default\.xbe$/i, ART = /^titleimage\.xbx$/i;
const KINDS = ['games', 'emulators', 'homebrew'];
const bare = n => n.replace(/(\.xiso)?\.(iso|xiso|zip)$/i, '');
// Emulators name their ROM folders differently: roms, gbaroms, sgenroms, psxcds.
const ROMS = /rom|cds?$|^(isos?|games|discs?|carts?)$/i;

const runs = (kind, names) => names.some(n => (kind === 'games' ? MAIN : XBE).test(n));

// Lists the games or emulators in a folder on this PC, looking one folder deeper for collections.
async function scanLocal(root, kind, { cache = new Map(), toImage = () => null, self = false } = {}) {
  const out = []; let seen = 0;
  const art = (buf) => { try { const d = buf && decodeXpr(buf); return d ? toImage(d) : null; } catch { return null; } };
  async function add(p, name, type, st, xbe, offset) {
    const key = `${p}|${st.size}|${st.mtimeMs}`; let v = cache.get(key);
    if (!v) {
      const info = xbe && await readXbe(xbe, offset).catch(() => null);
      v = { title: info?.title || bare(name), titleId: info?.titleId || '', image: xbe ? art(await readXbeArt(xbe, offset).catch(() => null)) : null }; cache.set(key, v);
    }
    // Emulators and homebrew often carry a made-up title, so their folder name says more.
    out.push({ path: p, name, type, size: type === 'folder' ? 0 : st.size, ...v, title: kind === 'games' ? v.title : bare(name) });
  }
  async function file(p, name) {
    if (kind !== 'games' && /\.zip$/i.test(name)) return add(p, name, 'zip', await fsp.stat(p));
    if (kind !== 'games' || !IMAGE.test(name)) return;
    const xbe = (await openXiso(p)).files.find(f => MAIN.test(f.rel)); // not every .iso is an Xbox game
    if (xbe) await add(p, name, 'image', await fsp.stat(p), p, xbe.offset);
  }
  async function folder(p, name, depth) {
    if (++seen > 3000) return;
    const list = await fsp.readdir(p, { withFileTypes: true }), names = list.filter(e => e.isFile()).map(e => e.name);
    if (depth && runs(kind, names)) {
      const xbe = path.join(p, names.find(n => MAIN.test(n)) || names.find(n => XBE.test(n)));
      return add(p, name, 'folder', await fsp.stat(xbe), xbe, 0);
    }
    for (const e of list) {
      const full = path.join(p, e.name);
      try { if (e.isFile()) await file(full, e.name); else if (e.isDirectory() && depth < 2) await folder(full, e.name, depth + 1); } catch { /* unreadable or not a game: leave it out */ }
    }
  }
  if ((await fsp.stat(root)).isDirectory()) await folder(root, path.basename(root), self ? 1 : 0);
  else await file(root, path.basename(root)).catch(() => {});
  return out.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
}

// Lists what is in the console's folders. Games there go by their folder name: reading
// every title would mean fetching each game's whole default.xbe.
async function scanXbox(c, folders, kind, { quiet, cache = new Map(), toImage = () => null, onProgress, cancelled = () => false } = {}) {
  const out = [];
  const list = p => c.list(p, true).catch(e => { if (c.closed) throw e; return []; });
  async function add(dir, e, inside) {
    const p = join(dir, e.name), pic = inside.find(f => !f.dir && ART.test(f.name)), key = pic && `${p}|${pic.size}`;
    if (pic && !cache.has(key)) { let v = null; try { const d = decodeXpr(await c.read(join(p, pic.name), true)); v = d ? toImage(d) : null; } catch (err) { if (c.closed) throw err; } cache.set(key, v); }
    out.push({ path: p, dir, name: e.name, title: e.name, type: 'folder', size: 0, image: pic ? cache.get(key) : null, broken: !runs(kind, inside.filter(f => !f.dir).map(f => f.name)) });
  }
  for (const [n, dir] of folders.entries()) {
    const top = await list(dir);
    for (const [i, e] of top.entries()) {
      if (cancelled()) return null;
      if (!quiet) onProgress?.((n + i / top.length) / folders.length);
      if (!e.dir) { if (kind === 'games' && IMAGE.test(e.name)) out.push({ path: join(dir, e.name), dir, name: e.name, title: bare(e.name), type: 'image', size: e.size, image: null, broken: false }); continue; }
      const inside = await list(join(dir, e.name));
      if (runs(kind, inside.filter(f => !f.dir).map(f => f.name))) { await add(dir, e, inside); continue; }
      let found = 0; // perhaps a folder of games
      for (const s of inside.filter(f => f.dir).slice(0, 60)) { const deep = await list(join(join(dir, e.name), s.name)); if (runs(kind, deep.filter(f => !f.dir).map(f => f.name))) { found++; await add(join(dir, e.name), s, deep); } }
      if (!found) await add(dir, e, inside);
    }
  }
  return out.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
}

// The folders inside an emulator, the likeliest ROM folder first.
async function romFolders(c, emu) {
  const names = (await c.list(emu, true)).filter(e => e.dir).map(e => e.name), rank = n => /^roms?$/i.test(n) ? 0 : /rom/i.test(n) ? 1 : ROMS.test(n) ? 2 : 3;
  return names.map(n => ({ path: join(emu, n), name: n, likely: rank(n) < 3 })).sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

// Unpacks a zip when its turn comes, then sends the folder inside that holds the program.
function fromZip(zip, tmp, kind) {
  return async ({ signal, phase }) => {
    await fsp.rm(tmp, { recursive: true, force: true }); await fsp.mkdir(tmp, { recursive: true });
    phase('Unpacking'); await unzip(zip, tmp, { signal });
    let at = [tmp];
    for (let depth = 0; depth < 4 && at.length; depth++) {
      const next = [];
      for (const d of at) {
        const l = await fsp.readdir(d, { withFileTypes: true });
        if (runs(kind, l.filter(e => e.isFile()).map(e => e.name))) { const w = await walkLocal(d); return toXbox(w.files, w.dirs); }
        next.push(...l.filter(e => e.isDirectory()).map(e => path.join(d, e.name)));
      }
      at = next;
    }
    throw new Error(`This zip has no ${kind === 'games' ? 'default.xbe' : '.xbe program'} in it`);
  };
}

module.exports = function createLibrary({ remote, host, queue, send, log, dir, tmpRoot, toImage }) {
  const local = { games: new Map(), emulators: new Map(), homebrew: new Map() }, pics = new Map(), run = {}, watchers = {};
  let picsHost = null;
  const known = kind => { if (!KINDS.includes(kind)) throw new Error('Unknown library'); return kind; };

  async function load(side, kind, where, quiet) {
    known(kind); const id = side + kind, mine = run[id] = (run[id] || 0) + 1, stale = () => mine !== run[id];
    if (side === 'local') {
      const d = dir(kind); if (!d) return { items: [], dir: '' };
      if (!fs.existsSync(d)) return { items: [], dir: d, missing: true };
      watch(kind); const items = await scanLocal(d, kind, { cache: local[kind], toImage });
      return stale() ? { stale: true } : { items, dir: d };
    }
    const c = await remote(); if (picsHost !== host()) { picsHost = host(); pics.clear(); }
    const folders = await findFolders(c), usual = folders.filter(f => f.kind === kind && f.exists).map(f => f.path);
    const items = await scanXbox(c, where ? [where] : usual, kind, { quiet, cache: pics, toImage, cancelled: stale, onProgress: done => send('library', { kind, done }) });
    return items ? { items, folders } : { stale: true };
  }

  // Tells the window when something is moved in or out of the PC folder by any program.
  function watch(kind) {
    const d = dir(kind), w = watchers[kind]; if (w?.dir === d) return;
    w?.fs?.close(); clearTimeout(w?.timer); const n = watchers[kind] = { dir: d };
    try {
      n.fs = fs.watch(d, { recursive: true }, (_e, f) => {
        if (f && (String(f).split(/[\\/]/).length > 3 || /\.xtp-part$/i.test(String(f)))) return; // deep inside a game, or still arriving
        clearTimeout(n.timer); n.timer = setTimeout(() => send('library', { kind, changed: true }), 900);
      });
      n.fs.on('error', () => { n.fs?.close(); if (watchers[kind] === n) delete watchers[kind]; });
    } catch (e) { delete watchers[kind]; log('error', `Cannot watch ${d}: ${e.message}`); }
  }

  // Finds games or emulators in what was dropped.
  async function inspect(kind, paths) {
    known(kind); const out = [];
    for (const p of paths) {
      if (/\.zip$/i.test(p) && (await fsp.stat(p)).isFile()) out.push({ path: p, name: path.basename(p), title: bare(path.basename(p)), type: 'zip', size: (await fsp.stat(p)).size, image: null });
      else out.push(...await scanLocal(p, kind, { self: true }));
    }
    return out;
  }

  // The name a folder will have on the console.
  const target = (item, name) => cleanName(name || (item.type === 'folder' ? item.name : item.title));

  async function taken(where, items) {
    const c = await remote(), cut = where.lastIndexOf('/');
    if (cut > 0 && !(await c.list(where.slice(0, cut))).some(e => e.dir && e.name.toLowerCase() === where.slice(cut + 1).toLowerCase())) return [];
    const have = new Set((await c.list(where)).map(e => e.name.toLowerCase()));
    return items.map(i => target(i, i.as)).filter(n => have.has(n.toLowerCase()));
  }

  async function toConsole(kind, items, where) {
    known(kind);
    if (where.split('/').filter(Boolean).length < 2) throw new Error('Choose a folder on one of the Xbox drives, such as E:\\Games');
    for (const i of items) {
      const to = join(where, target(i, i.as)), name = i.title;
      if (i.type === 'zip') {
        const tmp = path.join(tmpRoot, `zip-${Date.now()}${Math.random().toString(36).slice(2, 6)}`);
        queue.add({ type: 'game', name, target: to, prepare: fromZip(i.path, tmp, kind), cleanup: () => fs.rm(tmp, { recursive: true, force: true }, () => {}) }); continue;
      }
      let src;
      if (i.type === 'image') { const x = await openXiso(i.path); x.files.forEach(f => { f.path = i.path; }); src = toXbox(x.files, x.dirs); }
      else src = await fromPath(i.path);
      if (src.renamed) log('status', `${name}: ${src.renamed} name(s) shortened or changed to suit the Xbox drive`);
      queue.add({ type: 'game', name, target: to, files: src.files, dirs: src.dirs });
    }
  }

  // Copies dropped games into the PC folder.
  async function importLocal(kind, items) {
    const d = dir(known(kind)); if (!d) throw new Error('Choose a folder on this PC first');
    for (const i of items) {
      if (path.resolve(i.path).toLowerCase().startsWith(path.resolve(d).toLowerCase() + path.sep)) continue; // already there
      if (path.resolve(d).toLowerCase().startsWith(path.resolve(i.path).toLowerCase() + path.sep)) throw new Error(`${i.title} contains your ${kind} folder, so it cannot be copied into it`);
      const folder = i.type === 'folder', w = folder ? await walkLocal(i.path) : { files: [{ rel: path.basename(i.path), path: i.path, size: i.size }], dirs: [] };
      queue.add({ type: 'copy', name: i.title, target: folder ? path.join(d, path.basename(i.path)) : d, dirs: w.dirs, files: w.files.map(f => ({ rel: f.rel, size: f.size, open: () => fs.createReadStream(f.path) })) });
    }
  }

  return { load, inspect, taken, toConsole, importLocal, close: () => Object.values(watchers).forEach(w => { clearTimeout(w.timer); w.fs?.close(); }) };
};
Object.assign(module.exports, { scanLocal, scanXbox, romFolders, fromZip });
