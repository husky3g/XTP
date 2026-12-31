'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { plan, readDisc, backupJob, suggest } = require('../src/backup');
const { openXiso } = require('../src/xiso');
const { inspectGame } = require('../src/sources');
const { FtpClient } = require('../src/ftp');
const { Queue } = require('../src/queue');
const { start, makeXbe } = require('./mock-xbox');

const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'xtp-disc-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const finished = q => new Promise(r => q.once('finished', r));
// Finds a file the way the console does: from the table's start, left or right by upper-case name.
function lookup(img, name) {
  let sector = img.readUInt32LE(0x10014), size = img.readUInt32LE(0x10018), found;
  for (const part of name.toUpperCase().split('/')) {
    for (let at = 0; ;) {
      const p = sector * 2048 + at, n = img.toString('latin1', p + 14, p + 14 + img[p + 13]).toUpperCase();
      assert.ok(at + 14 <= size && Math.floor(at / 2048) === Math.floor((at + 13 + img[p + 13]) / 2048), 'entry crosses a sector');
      if (n === part) { found = p; break; }
      at = img.readUInt16LE(p + (part < n ? 0 : 2)) * 4; if (!at) return null;
    }
    sector = img.readUInt32LE(found + 4); size = img.readUInt32LE(found + 8);
  }
  return { sector, size, dir: !!(img[found + 12] & 0x10) };
}
function rebuild(p, contents) {
  const img = Buffer.alloc(p.size); for (const [at, b] of p.head) b.copy(img, at);
  for (const f of p.files) contents.get(f.rel).copy(img, f.offset); return img;
}

test('every file in an image can be found the way the Xbox looks', async t => {
  const contents = new Map(), dirs = ['many', 'empty', 'a', 'a/b'], put = (n, size) => contents.set(n, crypto.randomBytes(size));
  for (let i = 0; i < 900; i++) put(`many/File_${(i * 7919 % 900)}${'x'.repeat(i % 40)}.dat`, i % 5);
  for (const n of ['default.xbe', 'Zed.bin', '_under.bin', 'alpha.bin', 'a/b/exact.bin', 'a/b/caf\u00e9.txt', 'none.bin']) put(n, { 'a/b/exact.bin': 4096, 'none.bin': 0 }[n] ?? 3001);
  const files = [...contents].map(([rel, b]) => ({ rel, size: b.length })), p = plan(files, dirs), img = rebuild(p, contents);
  assert.equal(img.length % 65536, 0); assert.equal(img.toString('latin1', 0x107EC, 0x10800), 'MICROSOFT*XBOX*MEDIA');
  for (const [n, b] of contents) { const f = lookup(img, n); assert.ok(f && !f.dir, n); assert.ok(img.subarray(f.sector * 2048, f.sector * 2048 + f.size).equals(b), n); }
  assert.ok(lookup(img, 'EMPTY').dir); assert.equal(lookup(img, 'missing.bin'), null);
  const used = p.files.filter(f => f.size).map(f => [f.offset, f.offset + f.size]).concat(p.head.map(([at, b]) => [at, at + b.length])).sort((x, y) => x[0] - y[0]);
  used.forEach((u, i) => assert.ok(!i || u[0] >= used[i - 1][1], 'parts overlap'));
  const iso = path.join(tmp(t), 'x.iso'); fs.writeFileSync(iso, img); const r = await openXiso(iso);
  assert.equal(r.files.length, contents.size); assert.deepEqual(r.dirs.sort(), dirs.sort());
});

async function rig(t, extra) {
  const srv = await start(extra), pc = tmp(t), d = path.join(srv.root, 'D');
  const insert = (title, seed = 1) => { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(path.join(d, 'Media', 'empty'), { recursive: true }); fs.writeFileSync(path.join(d, 'default.xbe'), makeXbe(title)); fs.writeFileSync(path.join(d, 'nothing.txt'), ''); for (const n of [1, 2, 3]) fs.writeFileSync(path.join(d, 'Media', `v${n}.bin`), Buffer.alloc(300_000 + n + seed, n * seed)); };
  let c = null; const get = async () => { if (!c || c.closed) { c = new FtpClient({ host: srv.host, port: srv.port, timeout: 4000 }); await c.connect(); } return c; };
  t.after(() => { c?.close(); srv.close(); fs.rmSync(srv.root, { recursive: true, force: true }); });
  return { srv, pc, d, insert, get, q: new Queue(get), dest: path.join(pc, 'Game.iso') };
}
const same = async (iso, d) => { const r = await openXiso(iso), img = fs.readFileSync(iso); assert.equal(r.files.length, 5); for (const f of r.files) assert.ok(img.subarray(f.offset, f.offset + f.size).equals(fs.readFileSync(path.join(d, f.rel))), f.rel); };

test('a disc is copied into an image, over a connection that drops', async t => {
  const r = await rig(t); await assert.rejects(readDisc(await r.get()), /No disc could be read/);
  fs.mkdirSync(r.d); fs.writeFileSync(path.join(r.d, 'movie.vob'), 'x'); await assert.rejects(readDisc(await r.get()), /not an Xbox game disc/);
  r.insert('Halo: Test'); const disc = await readDisc(await r.get()); assert.equal(disc.title, 'Halo: Test');
  r.srv.state.dropNextRetr = 2; r.q.add(backupJob(disc, r.dest)); const j = await finished(r.q);
  assert.equal(j.state, 'done', j.error); await same(r.dest, r.d); assert.equal(r.srv.state.dropNextRetr, 0); assert.deepEqual(fs.readdirSync(r.pc), ['Game.iso']);
  const g = await inspectGame(r.dest); assert.equal(g.title, 'Halo: Test');
});

test('a failed backup resumes, but never with another disc', async t => {
  const r = await rig(t); r.insert('One'); const disc = await readDisc(await r.get());
  r.srv.state.dropNextRetr = 3; const id = r.q.add(backupJob(disc, r.dest)); let j = await finished(r.q);
  assert.equal(j.state, 'failed'); assert.ok(!fs.existsSync(r.dest)); assert.equal(fs.readdirSync(r.pc).length, 1);
  r.insert('Two'); /* same names and sizes */ r.q.retry(id); j = await finished(r.q); assert.match(j.error, /different disc/); assert.ok(!fs.existsSync(r.dest));
  r.insert('One'); r.q.retry(id); j = await finished(r.q); assert.equal(j.state, 'done', j.error); await same(r.dest, r.d); assert.deepEqual(fs.readdirSync(r.pc), ['Game.iso']);
});

test('cancelling, clearing and a full drive leave nothing behind', async t => {
  const r = await rig(t); r.insert('One'); const disc = await readDisc(await r.get()); fs.writeFileSync(r.dest, 'older backup');
  let id = r.q.add(backupJob(disc, r.dest)); r.q.on('change', l => { if (l.some(x => x.id === id && x.phase === 'Receiving')) r.q.cancel(id); });
  assert.equal((await finished(r.q)).state, 'cancelled'); assert.deepEqual(fs.readdirSync(r.pc), ['Game.iso']);
  id = 0; r.srv.state.dropNextRetr = 3; r.q.add(backupJob(disc, r.dest)); assert.equal((await finished(r.q)).state, 'failed'); r.q.clear();
  await new Promise(x => setTimeout(x, 200)); assert.deepEqual(fs.readdirSync(r.pc), ['Game.iso']);
  r.q.add(backupJob({ ...disc, image: { ...disc.image, size: 2 ** 50 } }, r.dest)); assert.match((await finished(r.q)).error, /that drive has .* free/);
  assert.equal(fs.readFileSync(r.dest, 'utf8'), 'older backup');
});

test('cancelling stops at once, even in the middle of a big file', async t => {
  const r = await rig(t); r.insert('One'); const disc = await readDisc(await r.get()); r.srv.state.stallRetr = true;
  const c = await r.get(), id = r.q.add({ ...backupJob(disc, r.dest), begin: null, part: path.join(r.pc, 'x.part') }); fs.writeFileSync(path.join(r.pc, 'x.part'), '');
  await new Promise(x => setTimeout(x, 400)); assert.equal(r.q.jobs[0].state, 'active'); const end = finished(r.q); r.q.cancel(id);
  const j = await Promise.race([end, new Promise(x => setTimeout(x, 3000, null))]); c.data?.destroy(); assert.equal(j?.state, 'cancelled');
});

test('backup names suit Windows and do not replace one another', t => {
  const d = tmp(t), safe = s => s.replace(/[<>"|?*]/g, '_'), n = x => path.basename(suggest(d, x, safe));
  assert.equal(n('Halo: Combat Evolved\u2122'), 'Halo - Combat Evolved.iso'); assert.equal(n(''), 'Xbox game.iso');
  fs.writeFileSync(path.join(d, 'Halo 2.iso'), ''); assert.equal(n('Halo 2'), 'Halo 2 (2).iso');
});
