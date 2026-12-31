'use strict';
// Backs up the game disc in the console's drive as a disc image on the PC.
// The whole layout is worked out from the file list first, so each file can be
// written straight to its place in the image as it arrives.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { join } = require('./ftp');
const { openXiso, xbeInfo, SECTOR, MAGIC } = require('./xiso');

const ROOT = 33, PAD = 0x10000, MAX_XBE = 64 << 20;
const sectors = n => Math.ceil(n / SECTOR);
const upper = s => s.replace(/[a-z]/g, c => c.toUpperCase());
// The Xbox finds files by binary search on upper-case names, so the order matters.
const order = (a, b) => { const x = upper(a.name), y = upper(b.name); return x < y ? -1 : x > y ? 1 : 0; };

// Places the entries of one folder. The middle entry comes first because the search
// starts at the beginning of the table; no entry may cross a sector.
function place(entries) {
  entries.sort(order);
  let end = 0;
  const put = (lo, hi) => {
    if (lo >= hi) return 0;
    const e = entries[(lo + hi) >> 1], len = (14 + e.name.length + 3) & ~3;
    if (sectors(end + 1) !== sectors(end + len)) end = sectors(end) * SECTOR;
    e.at = end; end += len;
    e.left = put(lo, (lo + hi) >> 1); e.right = put(((lo + hi) >> 1) + 1, hi);
    return e.at / 4;
  };
  put(0, entries.length);
  if (end / 4 >= 0xFFFF) throw new Error('A folder on this disc has too many files');
  return Math.max(1, sectors(end)) * SECTOR;
}

// files: [{ rel, size }], dirs: [rel]. Returns the image size, the parts that are not
// file contents, and where each file goes.
function plan(files, dirs, now = Date.now()) {
  const folders = new Map([['', []]]);
  for (const d of dirs) folders.set(d, []);
  const add = (rel, e) => {
    const cut = rel.lastIndexOf('/'), parent = folders.get(cut < 0 ? '' : rel.slice(0, cut)); e.name = rel.slice(cut + 1);
    if (!parent || !e.name || e.name.length > 255) throw new Error(`The disc has a name XTP cannot store: ${rel}`);
    parent.push(e);
  };
  for (const d of dirs) add(d, { dir: d });
  for (const f of files) add(f.rel, { file: f, size: f.size });
  let next = ROOT; const tables = new Map();
  for (const [d, entries] of folders) { const size = place(entries); tables.set(d, { sector: next, size }); next += size / SECTOR; }
  const where = new Map();
  for (const f of files) { where.set(f, f.size ? next : 0); next += sectors(f.size); }

  const vd = Buffer.alloc(SECTOR);
  MAGIC.copy(vd, 0); vd.writeUInt32LE(ROOT, 20); vd.writeUInt32LE(tables.get('').size, 24);
  vd.writeBigUInt64LE(BigInt(now) * 10000n + 116444736000000000n, 28); MAGIC.copy(vd, 0x7EC);
  const head = [[32 * SECTOR, vd]];
  for (const [d, entries] of folders) {
    const t = tables.get(d), b = Buffer.alloc(t.size, 0xFF);
    for (const e of entries) {
      const to = e.file ? { sector: where.get(e.file), size: e.size } : tables.get(e.dir);
      b.writeUInt16LE(e.left, e.at); b.writeUInt16LE(e.right, e.at + 2);
      b.writeUInt32LE(to.sector, e.at + 4); b.writeUInt32LE(to.size, e.at + 8);
      b[e.at + 12] = e.file ? 0x20 : 0x10; b[e.at + 13] = e.name.length; b.write(e.name, e.at + 14, 'latin1');
    }
    head.push([t.sector * SECTOR, b]);
  }
  return { size: Math.ceil(next * SECTOR / PAD) * PAD, head, files: files.map(f => ({ rel: f.rel, size: f.size, offset: where.get(f) * SECTOR })) };
}

// Tells discs apart. The file list alone is not enough: versions of one game can share it.
const print = (w, xbe) => crypto.createHash('sha1').update([...w.files.map(f => `${f.rel}|${f.size}`), ...w.dirs].sort().join('\n')).update(xbe || '').digest('hex');

// Reads the disc in drive D, or a game folder on one of the other drives.
async function listDisc(c, quiet, folder) {
  const d = !folder && (await c.list('/', quiet)).find(e => /^D:?$/i.test(e.name)), root = folder || `/${d ? d.name : 'D'}`;
  let w;
  try { w = await c.walk(root, quiet); }
  catch (e) { if (c.closed || folder) throw e; throw new Error('No disc could be read. Put a game disc in the Xbox, close the tray and give it a few seconds.'); }
  if (!w.files.length && !folder) throw new Error('No disc could be read. Put a game disc in the Xbox, close the tray and give it a few seconds.');
  const x = w.files.find(f => /^default\.xbe$/i.test(f.rel));
  if (!x) throw new Error(folder ? 'This folder has no default.xbe, so it is not a complete game' : 'This is not an Xbox game disc: it has no default.xbe.');
  const xbe = x.size <= MAX_XBE ? await c.read(join(root, x.rel), quiet, MAX_XBE) : null;
  return { root, ...w, xbe, id: print(w, xbe) };
}

// Looks at the disc in the drive and reads the game's name from its default.xbe.
async function readDisc(c, folder) {
  const { xbe, ...w } = await listDisc(c, false, folder), info = xbe && await xbeInfo((at, n) => xbe.subarray(at, at + n));
  return { ...w, folder, title: info?.title || '', titleId: info?.titleId || '', image: plan(w.files, w.dirs) };
}

async function room(dest, size) {
  const s = await fsp.statfs(path.dirname(dest)).catch(() => null), free = s && s.bavail * s.bsize;
  const gb = n => `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (free != null && free < size) throw new Error(`This backup needs ${gb(size)}, but that drive has ${gb(free)} free`);
}

// A queue job that fills the image. It works on a .xtp-part file, which only gets the
// final name once every file has arrived and the image reads back correctly.
function backupJob(disc, dest) {
  const part = `${dest}.${crypto.randomBytes(3).toString('hex')}.xtp-part`, { image } = disc;
  const discard = () => fsp.rm(part, { force: true }).catch(() => {});
  return {
    type: 'backup', name: disc.title || path.basename(dest), target: dest, part, disc: disc.folder ? null : disc.id, discard,
    files: image.files.filter(f => f.size).map(f => ({ ...f, remote: join(disc.root, f.rel) })),
    // Runs before the first file and before every retry: the disc may have been changed.
    begin: async (client, job) => {
      if (!fs.existsSync(part)) job.index = 0;
      if (job.index < job.files.length && (await listDisc(client, true, disc.folder)).id !== disc.id) throw new Error(disc.folder ? 'This game has changed on the Xbox since the copy began. Start the copy again.' : 'A different disc is in the Xbox now. Put the first one back and press Retry.');
      if (job.index) return;
      await room(dest, image.size);
      const fh = await fsp.open(part, 'w');
      try {
        // Taking the full size now shows at once if the drive cannot hold it.
        await fh.truncate(image.size).catch(e => { throw new Error(`Windows could not make a ${(image.size / 1024 ** 3).toFixed(1)} GB file there (${e.code}). A drive formatted as FAT32 cannot hold files of 4 GB or more.`); });
        for (const [at, b] of image.head) await fh.write(b, 0, b.length, at);
      } catch (e) { await fh.close(); await discard(); throw e; }
      await fh.close();
    },
    finish: async () => {
      const got = await openXiso(part), list = l => l.map(f => `${f.rel}|${f.size}|${f.size ? f.offset : 0}`).sort().join('\n');
      if (list(got.files) !== list(image.files) || got.dirs.length !== disc.dirs.length) throw new Error('The finished image did not read back correctly');
      await fsp.rename(part, dest);
    },
    cleanup: discard
  };
}

// A file name Windows accepts, and one that is not taken yet: "Halo 2", "Halo 2 (2)".
function suggest(dir, title, safe) {
  const base = safe((title || 'Xbox game').replace(/\s*[:\\/]\s*/g, ' - ').replace(/[\u2122\u00ae\u00a9]/g, '').trim());
  for (let i = 1; ; i++) { const p = path.join(dir, `${base}${i > 1 ? ` (${i})` : ''}.iso`); if (!fs.existsSync(p)) return p; }
}

module.exports = { plan, readDisc, backupJob, suggest };
