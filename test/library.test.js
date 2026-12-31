'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const createLibrary = require('../src/library');
const { scanLocal, scanXbox, romFolders } = createLibrary;
const { readDisc, backupJob } = require('../src/backup');
const { openXiso } = require('../src/xiso');
const { FtpClient } = require('../src/ftp');
const { Queue } = require('../src/queue');
const { findFolders } = require('../src/folders');
const { start, makeXbe, makeXiso, makeXpr } = require('./mock-xbox');

const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'xtp-lib-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const put = (root, rel, data = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
const finished = q => new Promise(r => q.once('finished', r));
const art = makeXpr(0x0C, 64, 64, Buffer.alloc(64 * 64 / 2, 0x55));
// An XBE that carries its own picture, the way retail ones do.
function xbeWithArt(title) {
  const b = Buffer.alloc(0x1000 + art.length); makeXbe(title).copy(b); b.writeUInt32LE(1, 0x11C); b.writeUInt32LE(0x10000 + 0x400, 0x120);
  b.writeUInt32LE(0x1000, 0x400 + 0xC); b.writeUInt32LE(art.length, 0x400 + 0x10); b.writeUInt32LE(0x10000 + 0x500, 0x400 + 0x14); b.write('$$XTIMAGE\0', 0x500, 'latin1'); art.copy(b, 0x1000); return b;
}
// A small zip with stored entries.
function makeZip(entries) {
  const table = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ n >>> 1 : n >>> 1; return n >>> 0; }), crc = b => { let c = ~0; for (const x of b) c = table[(c ^ x) & 255] ^ c >>> 8; return ~c >>> 0; };
  const parts = [], dir = []; let at = 0;
  for (const [name, body] of entries) {
    const n = Buffer.from(name), d = Buffer.from(body), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc(d), 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc(d), 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, d); dir.push(c, n); at += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, e]);
}
async function rig(t) {
  const srv = await start(), pc = tmp(t), c = new FtpClient({ host: srv.host, port: srv.port, timeout: 4000 }); await c.connect();
  const q = new Queue(async () => c), dirs = { games: path.join(pc, 'Games'), emulators: path.join(pc, 'Emus') }; Object.values(dirs).forEach(d => fs.mkdirSync(d));
  const lib = createLibrary({ remote: async () => c, host: () => 'x', queue: q, send() {}, log() {}, dir: k => dirs[k], tmpRoot: path.join(pc, 'tmp'), toImage: d => `pic${d.width}` });
  t.after(() => { lib.close(); c.close(); srv.close(); fs.rmSync(srv.root, { recursive: true, force: true }); });
  return { srv, pc, c, q, dirs, lib };
}

test('the PC folder shows game folders and disc images by their real titles', async t => {
  const d = tmp(t);
  put(d, 'hd1/default.xbe', xbeWithArt('Halo: Test')); put(d, 'Shooters/tr2/Default.XBE', makeXbe('Time Test 2')); put(d, 'img.iso', makeXiso({ 'default.xbe': makeXbe('On Disc') }));
  put(d, 'linux.iso', Buffer.alloc(200000)); put(d, 'broken/default.xbe', 'junk'); put(d, 'notes/readme.txt'); put(d, 'a/b/c/default.xbe', makeXbe('Too deep')); put(d, 'x.iso.ab.xtp-part');
  const r = await scanLocal(d, 'games', { toImage: i => `pic${i.width}` });
  assert.deepEqual(r.map(i => [i.title, i.type, i.image]), [['broken', 'folder', null], ['Halo: Test', 'folder', 'pic64'], ['On Disc', 'image', null], ['Time Test 2', 'folder', null]]);
  assert.deepEqual((await scanLocal(path.join(d, 'hd1'), 'games', { self: true })).map(i => i.title), ['Halo: Test']); // a dropped game folder
  assert.deepEqual((await scanLocal(d, 'games', { self: true })).length, 3); // a dropped folder of games
});

test('emulators go by folder name, with zips, and any .xbe counts', async t => {
  const d = tmp(t); put(d, 'NestopiaX/nes.xbe', makeXbe('Generic')); put(d, 'Zsnex.zip', 'x'); put(d, 'roms/mario.zip', 'x'); put(d, 'game.iso', 'x');
  assert.equal((await scanLocal(d, 'homebrew')).length, 3);
  assert.deepEqual((await scanLocal(d, 'emulators')).map(i => [i.title, i.type]), [['mario', 'zip'], ['NestopiaX', 'folder'], ['Zsnex', 'zip']]);
});

test('the Xbox library lists games, collections, images and incomplete folders', async t => {
  const { srv, c, lib } = await rig(t), r = srv.root;
  put(r, 'E/Games/Halo/default.xbe'); put(r, 'E/Games/Halo/TitleImage.xbx', art); put(r, 'F/Games/Sports/Golf/default.xbe'); put(r, 'F/Games/Half Copied/data.bin'); put(r, 'F/Games/Disc.iso', 'abc'); put(r, 'E/Emulators/SNES/zsnex.xbe');
  const g = await lib.load('xbox', 'games', '');
  assert.deepEqual(g.items.map(i => [i.path, i.type, i.image, i.broken]), [['/F/Games/Disc.iso', 'image', null, false], ['/F/Games/Sports/Golf', 'folder', null, false], ['/F/Games/Half Copied', 'folder', null, true], ['/E/Games/Halo', 'folder', 'pic64', false]]);
  assert.deepEqual((await lib.load('xbox', 'games', '/E/Games')).items.length, 1); assert.deepEqual((await lib.load('xbox', 'games', '/E/Missing')).items, []);
  assert.deepEqual((await lib.load('xbox', 'emulators', '')).items.map(i => [i.title, i.broken]), [['SNES', false]]);
  assert.equal(await scanXbox(c, ['/E/Games'], 'games', { cancelled: () => true }), null);
  const f = await findFolders(c); assert.deepEqual(f.filter(x => x.kind === 'homebrew').map(x => [x.path, x.exists]), [['/E/Homebrew', false], ['/F/Homebrew', false]]);
});

test('ROM folders are recognised under their many names', async t => {
  const { srv, c } = await rig(t), m = (e, ...l) => l.forEach(d => fs.mkdirSync(path.join(srv.root, 'E/Emulators', e, d), { recursive: true })), pick = async e => { const [a] = await romFolders(c, '/E/Emulators/' + e); return a.likely && a.name; };
  m('a', 'media', 'saves', 'roms', 'bios'); m('b', 'gbaroms', 'Backgrounds'); m('c', 'skins', 'psxcds', 'assets'); m('d', 'sgenroms', 'Media', 'Roms'); m('e', 'media', 'skins', 'records');
  assert.deepEqual([await pick('a'), await pick('b'), await pick('c'), await pick('d'), await pick('e')], ['roms', 'gbaroms', 'psxcds', 'Roms', false]);
});

test('games, images and zips are sent to the chosen folder', async t => {
  const { srv, pc, q, lib, dirs } = await rig(t), E = p => path.join(srv.root, 'E', p);
  put(dirs.games, 'My Game/default.xbe', makeXbe('A')); put(dirs.games, 'My Game/data/x.bin', 'data'); put(dirs.games, 'd.iso', makeXiso({ 'default.xbe': makeXbe('Disc: One'), m: { 'z.bin': Buffer.from('zz') } }));
  const items = (await lib.load('local', 'games')).items; assert.deepEqual(await lib.taken('/E/Games', items), []);
  await lib.toConsole('games', items, '/E/Games'); await finished(q); await finished(q);
  assert.equal(fs.readFileSync(E('Games/My Game/data/x.bin'), 'utf8'), 'data'); assert.equal(fs.readFileSync(E('Games/Disc_ One/m/z.bin'), 'utf8'), 'zz');
  assert.deepEqual((await lib.taken('/E/Games', items)).sort(), ['Disc_ One', 'My Game']); await assert.rejects(lib.toConsole('games', items, '/E'), /Choose a folder/);
  const zip = path.join(pc, 'NestopiaX 1.3.zip'); fs.writeFileSync(zip, makeZip([['readme.txt', 'hi'], ['Nest/default.xbe', makeXbe('N')], ['Nest/roms/put here.txt', 'x']]));
  await lib.toConsole('emulators', await lib.inspect('emulators', [zip]), '/E/Emulators'); let j = await finished(q); assert.equal(j.state, 'done', j.error);
  assert.deepEqual(fs.readdirSync(E('Emulators/NestopiaX 1.3')).sort(), ['default.xbe', 'roms']); await new Promise(r => setTimeout(r, 200)); assert.deepEqual(fs.readdirSync(path.join(pc, 'tmp')), []);
  fs.writeFileSync(zip, makeZip([['readme.txt', 'hi']])); await lib.toConsole('emulators', await lib.inspect('emulators', [zip]), '/E/Emulators'); j = await finished(q); assert.match(j.error, /no \.xbe program/);
});

test('a game folder on the Xbox can become a disc image', async t => {
  const { srv, pc, c, q } = await rig(t); put(srv.root, 'F/Games/Halo/default.xbe', makeXbe('Halo')); put(srv.root, 'F/Games/Halo/maps/a.map', Buffer.alloc(5000, 3)); put(srv.root, 'F/Games/Bad/x.bin');
  const iso = path.join(pc, 'Halo.iso'); q.add(backupJob(await readDisc(c, '/F/Games/Halo'), iso)); const j = await finished(q); assert.equal(j.state, 'done', j.error);
  assert.deepEqual((await openXiso(iso)).files.map(f => f.rel), ['default.xbe', 'maps/a.map']); await assert.rejects(readDisc(c, '/F/Games/Bad'), /not a complete game/);
});

test('dropped games are copied into the PC folder, but never into themselves', async t => {
  const { pc, q, lib, dirs } = await rig(t); put(pc, 'Elsewhere/G/default.xbe', makeXbe('G')); put(pc, 'Elsewhere/G/d/e.bin', '123'); put(pc, 'default.xbe', makeXbe('Outer'));
  await lib.importLocal('games', await lib.inspect('games', [path.join(pc, 'Elsewhere/G')])); const j = await finished(q); assert.equal(j.state, 'done', j.error); assert.equal(fs.readFileSync(path.join(dirs.games, 'G/d/e.bin'), 'utf8'), '123');
  const n = q.jobs.length; await lib.importLocal('games', (await lib.load('local', 'games')).items); assert.equal(q.jobs.length, n);
  await assert.rejects(lib.importLocal('games', [{ path: pc, title: 'Outer', type: 'folder' }]), /contains your games folder/);
});
