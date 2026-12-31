'use strict';
// Drives the real window against the mock console and saves screenshots.
// Run: npx electron test/ui-smoke.js <output folder>
process.env.XTP_TEST = '1';
const { app, BrowserWindow, dialog, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { start, makeXbe, makeXiso, makeSave, makeWav, makeMusic } = require('./mock-xbox');
const { openXiso } = require('../src/xiso');

const out = process.argv[2] || path.join(os.tmpdir(), 'xtp-shots');
const part = process.argv[3] || 'all'; // 'main' or 'library' runs one half
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'xtp-ui-'));
app.setPath('userData', path.join(work, 'profile')); // leaves real settings alone
for (const s of ['disable-backgrounding-occluded-windows', 'disable-renderer-backgrounding', 'disable-background-timer-throttling']) app.commandLine.appendSwitch(s); // halves run side by side cover each other
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) failed++; };

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const pc = path.join(work, 'pc'); fs.mkdirSync(path.join(pc, 'Saves'), { recursive: true });
  fs.writeFileSync(path.join(pc, 'Saves', 'save.dat'), 'x'.repeat(50000)); fs.writeFileSync(path.join(pc, 'notes.txt'), 'hello');
  const iso = path.join(pc, 'demo.iso');
  fs.writeFileSync(iso, makeXiso({ 'default.xbe': makeXbe('Demo Disc'), media: { 'intro.bin': Buffer.alloc(3_000_000, 7) } }));
  const srv = await start({ maxSessions: 1, noDates: true, rawBanner: '220-Client IP: 127.0.0.1\r\n220-\r\n220 UnleashX FTP Server ready.' }); /* as a real console behaves */ fs.mkdirSync(path.join(srv.root, 'E', 'Apps')); fs.writeFileSync(path.join(srv.root, 'E', '<img src=x>'.replace(/[<>]/g, '_')), 'a');
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [iso] });

  const udata = path.join(srv.root, 'E', 'UDATA'), pcSaves = path.join(work, 'PC Saves'), pcMusic = path.join(work, 'PC Music');
  [['58545001', 'Circuit Nomads', [['Career, 42 percent', 0xF9A0], ['Garage backup', 0x07FF], ['Ghost laps', 0xFD20]]], ['58545002', 'Deep Hollow', [['Chapter 3: The Lift', 0x7BEF], ['Autosave', 0x4A1F]]], ['58545003', 'Puck Society', [['Season two', 0x26DF]]]]
    .forEach(([id, title, list]) => list.forEach(([n, c], i) => makeSave(udata, id, title, '0000000000A' + i, n, c)));
  makeSave(pcSaves, '58545004', 'Tin Harbour', 'ABCDEF012345', 'Dock level', 0x9E60);
  const extra = path.join(work, 'drop'); makeSave(extra, '58545005', 'Moth Garden', 'AAAABBBBCCCC', 'Night two', 0xC81F);
  fs.mkdirSync(path.join(work, 'profile'), { recursive: true }); fs.writeFileSync(path.join(work, 'profile', 'settings.json'), JSON.stringify({ savesDir: pcSaves, musicDir: pcMusic }));
  const xm = path.join(srv.root, 'E/TDATA/fffe0000/music'), wav = (d, n, hz) => { fs.mkdirSync(path.join(pcMusic, d), { recursive: true }); fs.writeFileSync(path.join(pcMusic, d, n), makeWav(2, hz)); };
  makeMusic(xm, [['Night Drive', [['Low Beams', 201000], ['Exit 14', 187000], ['Toll Road', 243000], ['Wet Asphalt', 222000], ['Cassette Hiss', 95000], ['Off Ramp', 260000], ['Home by Four', 301000]]], ['Skate Session', [['Kickturn', 154000], ['Grip Tape', 178000]]]]);
  wav('Garage Demos', '01 - First Take.wav', 330); wav('Garage Demos', '02 - Second Take.wav', 440); wav('Quiet Hours', '01 - Window Light.wav', 220);
  let link = ''; shell.openExternal = async u => { link = u; };
  let opened = ''; shell.openPath = async p => { opened = p; return ''; };
  const realFetch = globalThis.fetch; // an invented release, so the update check needs no network
  globalThis.fetch = (url, o) => String(url).startsWith('https://api.github.com/') ? Promise.resolve(Response.json({ tag_name: 'v99.0.0', body: '## New in 99\n\n- **Something** new\n\n## Download\n\nhidden', assets: [{ name: 'XTP.exe', size: 111e6, digest: 'sha256:' + '0'.repeat(64), browser_download_url: 'https://github.com/husky3g/XTP/releases/download/v99.0.0/XTP.exe' }] })) : realFetch(url, o);
  require('../src/main');
  await app.whenReady();
  while (!BrowserWindow.getAllWindows()[0]) await sleep(50);
  const w = BrowserWindow.getAllWindows()[0], errors = [];
  w.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
  const js = code => w.webContents.executeJavaScript(code, true);
  const until = async (code, ms = 20000) => { for (let t = 0; t < ms; t += 100) { if (await js(`!!(${code})`)) return true; await sleep(100); } return false; };
  const shot = async n => { await sleep(400); fs.writeFileSync(path.join(out, n + '.png'), (await w.webContents.capturePage()).toPNG()); };
  if (w.webContents.isLoading()) await new Promise(r => w.webContents.once('did-finish-load', r));
  await until('settings'); await sleep(300);
  await js(`local.open(${JSON.stringify(pc)})`);
  check('offers a new version', await until(`$('update').textContent === 'Update to 99.0.0'`)); await shot('1-start');
  await js(`$('update').click()`); check('shows what is new', await until(`$('dialog').open && $('dialog').innerText.includes('\u2022 Something new') && !$('dialog').innerText.includes('hidden')`)); await shot('15-update');
  await js(`document.querySelector('#dialog .actions button').click()`);

  await js(`$('host').value='127.0.0.1'; $('port').value='${srv.port}'; $('go').click()`);
  check('connects and lists drives', await until(`drives.length === 6 && remote.items.length === 6`));
  await js(`remote.open('/E')`);
  await js(`local.sel = new Set(local.items.map((f, i) => f.name === 'demo.iso' ? -1 : i).filter(i => i >= 0)); local.mark(); local.action.click()`);
  check('uploads a file and a folder', await until(`document.querySelectorAll('.job.done').length === 2`) && fs.existsSync(path.join(srv.root, 'E/Saves/save.dat')) && fs.existsSync(path.join(srv.root, 'E/notes.txt')));
  await shot('2-files');

  await js(`$('sendgame').click()`); await sleep(200);
  await js(`document.querySelector('#dialog .primary').click()`);
  check('reads the game title from the image', await until(`document.querySelector('#dialog h2')?.textContent === 'Demo Disc'`));
  check('offers the folders on each drive', await js(`[...document.querySelectorAll('#dialog option')].map(o => o.value).join()`) === '/E/Games,/F/Games,/E/Apps,/E/Homebrew,/E/Emulators,/F/Homebrew,/F/Emulators,');
  await js(`(() => { const s = document.querySelector('#dialog select'); s.value = '/F/Games'; s.onchange?.(); s.dispatchEvent(new Event('change')); })()`);
  await shot('3-send-game');
  await js(`document.querySelector('#dialog .primary').click()`);
  check('streams a disc image to the console', await until(`document.querySelectorAll('.job.done').length === 3`) && fs.statSync(path.join(srv.root, 'F/Games/Demo Disc/media/intro.bin')).size === 3_000_000);

  await js(`$('donate').click()`); await sleep(200); check('Donate opens the PayPal page in the browser', link === 'https://www.paypal.com/donate/?hosted_button_id=C8MKC6UF4QZE2');
  check('sidebar footer fits', await js(`[...$('about').children].every(b => b.getBoundingClientRect().right <= document.querySelector('aside').getBoundingClientRect().right)`));
  if (part !== 'library') {
  await js(`$('tab-saves').click()`);
  check('connected console is not called busy', await js(`$('consoles').querySelector('.on').innerText.includes('Connected')`));
  check('shows saves from both sides', await until(`xboxSaves.loaded && xboxSaves.all().length === 6 && pcSaves.all().length === 1`));
  check('shows save and game pictures', await js(`[...document.querySelectorAll('#saves img')].length === 11 && [...document.querySelectorAll('#saves img')].every(i => i.naturalWidth === 64)`));
  await js(`$('savesfolder').click()`); await sleep(300);
  check('Open folder opens the PC saves folder', opened === pcSaves);
  await sleep(4500); await js(`xboxSaves.sel = new Set(['58545001/0000000000A0', '58545001/0000000000A1']); xboxSaves.mark()`); await shot('7-saves');
  await js(`xboxSaves.copy.click()`);
  check('copies saves to the PC and notices them', await until(`pcSaves.all().length === 3 && pcSaves.titles.some(t => t.name === 'Circuit Nomads')`) && fs.existsSync(path.join(pcSaves, '58545001/0000000000A1/game.sav')));
  fs.cpSync(path.join(extra, '58545005'), path.join(pcSaves, '58545005'), { recursive: true });
  check('notices a save moved in by another program', await until(`pcSaves.all().some(s => s.name === 'Night two')`));
  fs.rmSync(path.join(pcSaves, '58545004'), { recursive: true });
  check('notices a save moved out by another program', await until(`!pcSaves.all().some(s => s.name === 'Dock level')`));
  await js(`xboxSaves.receive([${JSON.stringify(extra)}])`);
  check('sends a dropped save to the Xbox', await until(`xboxSaves.all().some(s => s.name === 'Night two' && s.game === 'Moth Garden')`) && fs.existsSync(path.join(udata, '58545005/AAAABBBBCCCC/SaveImage.xbx')) && fs.existsSync(path.join(udata, '58545005/TitleImage.xbx')));
  fs.rmSync(path.join(udata, '58545003'), { recursive: true });
  check('notices a save deleted on the Xbox', await until(`!xboxSaves.all().some(s => s.game === 'Puck Society')`, 25000));
  fs.readdirSync(pcSaves).forEach(d => fs.rmSync(path.join(pcSaves, d), { recursive: true }));
  check('an empty saves folder says so', await until(`$('saves-pc').innerText.includes('No saves here yet')`));
  await js(`$('tab-music').click()`);
  check('shows soundtracks from both sides', await until(`xboxMusic.loaded && pcMusic.loaded && xboxMusic.all().length === 9 && pcMusic.all().length === 3`));
  await js(`$('musicfolder').click()`); await sleep(300); check('Open folder opens the PC music folder', opened === pcMusic);
  await js(`document.querySelector('#music-xbox .gamehead').click()`); await shot('9-music');
  await js(`xboxMusic.sel = new Set(['1|' + xboxMusic.titles[1].songs[0].id]); xboxMusic.mark(); xboxMusic.copy.click()`);
  check('copies a song to the PC', await until(`pcMusic.titles.some(t => t.name === 'Skate Session' && t.songs[0].name === 'Kickturn')`));
  await js(`(() => { const g = pcMusic.titles.find(t => t.name === 'Garage Demos'); pcMusic.sel = new Set(g.songs.map(s => pcMusic.key(g, s))); pcMusic.mark(); pcMusic.copy.click(); })()`);
  check('asks where to add songs', await until(`document.querySelector('#dialog').open && document.querySelector('#dialog h2').textContent === 'Send 2 songs to the Xbox'`));
  await shot('10-send-music'); await js(`document.querySelector('#dialog .primary').click()`);
  check('converts songs and adds a soundtrack', await until(`xboxMusic.titles.some(t => t.name === 'Garage Demos' && t.songs.map(s => s.name).join() === 'First Take,Second Take' && t.songs.every(s => !s.missing && s.ms > 1500))`, 40000));
  await js(`(() => { const t = xboxMusic.titles[0]; xboxMusic.sel = new Set(t.songs.map(s => xboxMusic.key(t, s))); xboxMusic.mark(); xboxMusic.name.click(); })()`); await sleep(200);
  await js(`document.querySelector('#dialog input').value = 'Night Drive II'; document.querySelector('#dialog .primary').click()`);
  check('renames a soundtrack', await until(`xboxMusic.titles[0].name === 'Night Drive II'`));
  await js(`(() => { const t = xboxMusic.titles[1]; xboxMusic.sel = new Set(t.songs.map(s => xboxMusic.key(t, s))); xboxMusic.mark(); xboxMusic.del.click(); })()`); await sleep(200);
  await js(`document.querySelector('#dialog .danger').click()`);
  check('deletes a soundtrack and its files', await until(`xboxMusic.loaded && !xboxMusic.titles.some(t => t.name === 'Skate Session')`)); await sleep(800); check('no leftovers on the Xbox', fs.readdirSync(xm).sort().join() === '0000,0002,ST.DB');
  const lib = path.join(work, 'My Library'), song = (p, hz) => { const f = path.join(lib, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, makeWav(2, hz)); };
  song('Artists/Copper Kites/Long Way Down/01 Harbour.wav', 300); song('Artists/Copper Kites/Long Way Down/02 Signal Fires.wav', 350); song('Artists/Nell Varga/Paper Moons/01 Lantern.wav', 420);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [lib] });
  await js(`$('choosemusic').click()`);
  check('shows the chosen music folder', await until(`$('syncpath').textContent === ${JSON.stringify(lib)} && pcMusic.titles.map(t => t.name).join() === 'Long Way Down,Paper Moons'`));
  await js(`$('syncon').click()`);
  check('asks before the first automatic send', await until(`$('dialog').open && $('dialog').innerText.includes('3 songs will be converted')`)); await shot('12-sync-ask');
  check('nothing is sent before agreeing', !fs.existsSync(path.join(xm, '0003')));
  await js(`document.querySelector('#dialog .primary').click()`);
  check('sends the whole folder by itself', await until(`xboxMusic.titles.some(t => t.name === 'Long Way Down' && t.songs.map(s => s.name).join() === 'Harbour,Signal Fires') && xboxMusic.titles.some(t => t.name === 'Paper Moons') && syncState.state === 'ok'`, 60000));
  song('Artists/Copper Kites/Long Way Down/03 Last Ferry.wav', 500);
  check('sends a song added later by itself', await until(`xboxMusic.titles.some(t => t.name === 'Long Way Down' && t.songs.map(s => s.name).join() === 'Harbour,Signal Fires,Last Ferry') && syncState.state === 'ok'`, 60000)); await sleep(1500); await shot('13-sync');
  const before = fs.readdirSync(path.join(lib, 'Artists/Copper Kites/Long Way Down')).length;
  await js(`(() => { const t = xboxMusic.titles.find(t => t.name === 'Long Way Down'); xboxMusic.send([t]); })()`);
  check('warns when the PC has better copies', await until(`$('dialog').open && $('dialog').innerText.includes('All 3 songs are already')`)); await shot('14-better');
  await js(`document.querySelector('#dialog .primary').click()`); await sleep(800);
  check('skips them by default', !fs.existsSync(path.join(lib, 'Long Way Down')) && fs.readdirSync(path.join(lib, 'Artists/Copper Kites/Long Way Down')).length === before);
  const jobs = await js(`document.querySelectorAll('.job.done').length`);

  await js(`$('tab-store').click()`);
  check('loads the store', await until(`document.querySelectorAll('.card').length > 100`));
  await js(`$('search').value='2H4Ux'; $('search').oninput(); document.querySelector('.card').click()`);
  check('shows app details', await until(`document.querySelector('#detail .primary')`));
  await js(`$('search').value=''; $('search').oninput()`); await sleep(3500);
  await shot('4-store');
  await js(`document.querySelector('#detail .primary').click()`);
  check('installs a store app', await until(`document.querySelectorAll('.job.done').length === ${jobs + 1}`, 60000) && fs.existsSync(path.join(srv.root, 'F/Homebrew/2H4Ux/default.xbe')));
  const apps = path.join(work, 'PC Homebrew'); fs.mkdirSync(apps); dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [apps] }); await js(`$('savetopc').click()`);
  check('saves a store app to the PC', await until(`shelves.homebrew.pc.items.some(i => i.title === '2H4Ux')`, 60000) && fs.existsSync(path.join(apps, '2H4Ux/default.xbe')));
  await js(`$('tab-homebrew').click()`); check('shows installed homebrew', await until(`shelves.homebrew.xbox.items.some(i => i.path === '/F/Homebrew/2H4Ux')`)); await shot('27-homebrew');
  await js(`$('tab-log').click(); $('tab-files').click()`); await js(`remote.open('/E/Games')`); await shot('5-log');

  }
  if (part !== 'main') {
  // Backing up discs: two in one run, with the first still in the drive when the second is asked for.
  const discDir = path.join(srv.root, 'D'), insert = (title, id) => { fs.rmSync(discDir, { recursive: true, force: true }); fs.mkdirSync(path.join(discDir, 'media'), { recursive: true }); fs.writeFileSync(path.join(discDir, 'default.xbe'), makeXbe(title, id)); fs.writeFileSync(path.join(discDir, 'media', 'a.bin'), Buffer.alloc(500_000, id & 255)); };
  const isoDir = path.join(work, 'Backups'); fs.mkdirSync(isoDir); let offered = ''; dialog.showSaveDialog = async (_w, o) => { offered = path.basename(o.defaultPath); return { canceled: false, filePath: path.join(isoDir, offered) }; };
  const press = n => js(`document.querySelector('#dialog .actions button:${n}').click()`), asks = t => until(`$('dialog').open && document.querySelector('#dialog h2').textContent === ${JSON.stringify(t)}`);
  await js(`$('backup').click()`); check('explains the disc backup', await asks('Back up a game disc')); await shot('16-backup'); await js(`document.querySelector('#dialog input').click()`); await press('last-child');
  check('says when there is no disc', await asks('The disc could not be read')); await shot('17-no-disc');
  insert('Circuit Nomads: Night', 0x58545001); await press('last-child');
  check('asks for the next disc', await asks('Insert the next disc') && await js(`document.activeElement.textContent`) === 'Read disc'); await shot('18-next-disc');
  check('names the backup after the game', offered === 'Circuit Nomads - Night.iso' && (await openXiso(path.join(isoDir, offered))).files.length === 2);
  await press('last-child'); check('notices the disc was not changed', await asks('Circuit Nomads: Night is already backed up')); await shot('19-same-disc');
  insert('Deep Hollow', 0x58545002); await press('last-child');
  check('backs up the second disc', await until(`$('dialog').open && $('dialog').innerText.includes('2 discs backed up so far')`) && fs.readdirSync(isoDir).sort().join() === 'Circuit Nomads - Night.iso,Deep Hollow.iso');
  await press('first-child'); check('finishes the batch', await until(`batch === null && !$('dialog').open && !$('backup').disabled`)); await js(`$('tab-queue').click()`); await shot('20-backed-up');

  // Games and emulators.
  const pcGames = path.join(work, 'PC Games'), emus = path.join(work, 'PC Emus'), mk = (p, d = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d); }, X = p => path.join(srv.root, p);
  mk(path.join(pcGames, 'Tin Harbour', 'default.xbe'), makeXbe('Tin Harbour')); fs.copyFileSync(iso, path.join(pcGames, 'demo.iso')); mk(path.join(pcGames, 'Moth Garden', 'default.xbe'), makeXbe('Moth Garden'));
  mk(X('F/Games/Circuit Nomads/default.xbe'), makeXbe('Circuit Nomads')); mk(X('F/Games/Circuit Nomads/a.bin'), Buffer.alloc(9000)); mk(X('E/Games/Deep Hollow/default.xbe')); mk(X('F/Games/Half Copied/a.bin'));
  mk(X('F/Emulators/NestopiaX/default.xbe')); mk(X('F/Emulators/NestopiaX/roms/Placeholder.txt')); fs.mkdirSync(X('F/Emulators/NestopiaX/media')); mk(X('F/Emulators/XboyAdvance/default.xbe')); mk(X('F/Emulators/XboyAdvance/gbaroms/homebrew demo.gba')); mk(X('F/Emulators/Odd One/run.xbe')); fs.mkdirSync(X('F/Emulators/Odd One/things'));
  mk(path.join(emus, 'ZsnexBox', 'default.xbe')); mk(path.join(emus, 'ZsnexBox', 'roms', 'a.txt')); const rom = path.join(work, 'My Homebrew.nes'); mk(rom);
  const pickMenu = async t => { check('menu offers ' + t, await until(`!$('menu').hidden && [...$('menu').children].some(b => b.textContent === ${JSON.stringify(t)} && !b.disabled)`)); await js(`[...$('menu').children].find(b => b.textContent === ${JSON.stringify(t)}).click()`); };
  const right = (s, title) => js(`(() => { const s = ${s}; const i = s.items.find(i => i.title === ${JSON.stringify(title)}); s.sel = new Set([i.path]); s.mark(); s.menu(400, 200); })()`);
  await js(`$('tab-games').click()`); check('lists the games on every drive', await until(`shelves.games.xbox.loaded && ['Circuit Nomads', 'Deep Hollow', 'Demo Disc', 'Half Copied'].every(t => shelves.games.xbox.items.some(i => i.title === t)) && shelves.games.xbox.items.find(i => i.title === 'Half Copied').broken`));
  check('asks for a PC folder first', await js(`$('games-pc').innerText.includes('Choose the folder where you keep your games')`)); await shot('21-games-empty');
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [pcGames] }); await js(`$('choose-games').click()`); check('shows the games in the chosen folder', await until(`shelves.games.pc.items.map(i => i.title).join() === 'Demo Disc,Moth Garden,Tin Harbour'`));
  check('borrows a picture from the saves', await until(`document.querySelectorAll('#games-xbox img').length >= 2`)); await right('shelves.games.pc', 'Tin Harbour'); await until(`!$('menu').hidden`); await shot('22-games');
  await pickMenu('Send to F:\\Games'); check('sends a game to the folder picked from the menu', await until(`shelves.games.xbox.items.some(i => i.path === '/F/Games/Tin Harbour')`) && fs.existsSync(X('F/Games/Tin Harbour/default.xbe')));
  await right('shelves.games.pc', 'Tin Harbour'); await pickMenu('Send to F:\\Games'); check('asks before replacing a game', await asks('Replace files on the Xbox?')); await press('first-child');
  await right('shelves.games.xbox', 'Circuit Nomads'); await pickMenu('Copy to PC as a disc image (.iso)'); check('turns an Xbox game into an image', await until(`shelves.games.pc.items.some(i => i.type === 'image' && i.title === 'Circuit Nomads')`) && fs.existsSync(path.join(pcGames, 'Circuit Nomads.iso')));
  await js(`(() => { const s = shelves.games.xbox; s.sel = new Set(['/E/Games/Deep Hollow']); s.mark(); s.copy.click(); })()`); check('asks how to copy when dragging', await asks('Copy Deep Hollow to this PC')); await shot('23-copy-as'); await press('last-child');
  check('copies a game folder to the PC', await until(`shelves.games.pc.items.some(i => i.title === 'Deep Hollow')`));
  await js(`(() => { const s = shelves.games.xbox; s.place.value = '/E/Games'; s.pickPlace(); })()`); check('shows only the chosen Xbox folder', await until(`shelves.games.xbox.loaded && shelves.games.xbox.items.every(i => i.dir === '/E/Games')`)); await js(`(() => { const s = shelves.games.xbox; s.place.value = ''; s.pickPlace(); })()`);
  await js(`void shelves.games.xbox.receive([${JSON.stringify(path.join(pcGames, 'Moth Garden'))}])`); check('a dropped game asks which drive', await asks('Moth Garden')); await shot('24-send-where'); await press('first-child');
  // Real drag events, from a tile to the other side.
  const drag = (from, to) => js(`(() => { const d = new DataTransfer(), a = ${from}, b = ${to}, ev = t => new DragEvent(t, { dataTransfer: d, bubbles: true, cancelable: true }); a.dispatchEvent(ev('dragstart')); const ok = !b.dispatchEvent(ev('dragover')); if (ok) b.dispatchEvent(ev('drop')); return ok; })()`);
  await until(`shelves.games.xbox.loaded && shelves.games.xbox.items.some(i => i.title === 'Circuit Nomads')`); const tileOf = (s, t) => `[...document.querySelectorAll('#${s} .tile')].find(t => t.textContent.includes('${t}'))`;
  check('the PC side accepts a dragged Xbox game', await drag(tileOf('games-xbox', 'Circuit Nomads'), `$('games-pc')`)); check('and asks folder or image', await asks('Copy Circuit Nomads to this PC')); await press('first-child'); await sleep(200);
  await drag(tileOf('games-xbox', 'Circuit Nomads'), `$('games-xbox')`); await sleep(300); check('dropping an Xbox game on its own side does nothing', await js(`!$('dialog').open && !$('games-xbox').classList.contains('drop')`));
  await js(`$('tab-emulators').click()`); check('lists emulators', await until(`shelves.emulators.xbox.items.map(i => i.title).join() === 'NestopiaX,Odd One,XboyAdvance'`));
  await right('shelves.emulators.xbox', 'XboyAdvance'); await pickMenu('View ROMs'); check('shows the ROMs folder', await until(`romPane.path === '/F/Emulators/XboyAdvance/gbaroms' && romPane.items[0]?.name === 'homebrew demo.gba'`));
  await js(`[...document.querySelectorAll('#emulators-xbox .tile')].find(t => t.textContent.includes('NestopiaX')).click()`); check('follows the chosen emulator', await until(`romPane.path === '/F/Emulators/NestopiaX/roms'`));
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [rom] }); await js(`$('addroms').click()`); check('adds a ROM', await until(`romPane.items.some(i => i.name === 'My Homebrew.nes')`) && fs.existsSync(X('F/Emulators/NestopiaX/roms/My Homebrew.nes')));
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [emus] }); await js(`$('choose-emulators').click()`); await until(`shelves.emulators.pc.items.length === 1`); await shot('25-emulators');
  await right('shelves.emulators.pc', 'ZsnexBox'); await pickMenu('Send to F:\\Emulators'); check('installs an emulator', await until(`shelves.emulators.xbox.items.some(i => i.title === 'ZsnexBox')`) && fs.existsSync(X('F/Emulators/ZsnexBox/roms/a.txt')));
  await js(`[...document.querySelectorAll('#emulators-xbox .tile')].find(t => t.textContent.includes('Odd One')).click()`); check('asks when no ROMs folder is recognised', await until(`$('roms').innerText.includes('did not recognise')`));
  await js(`romSelect.value = '/F/Emulators/Odd One/things'; romSelect.onchange?.(); romSelect.dispatchEvent(new Event('change'))`); check('remembers a chosen ROMs folder', await until(`romPane.path === '/F/Emulators/Odd One/things'`));
  await js(`(() => { const s = shelves.emulators.xbox; s.sel = new Set(['/F/Emulators/Odd One']); s.mark(); s.del.click(); })()`); await sleep(200); await js(`document.querySelector('#dialog .danger').click()`); check('deletes an emulator', await until(`!shelves.emulators.xbox.items.some(i => i.title === 'Odd One')`) && !fs.existsSync(X('F/Emulators/Odd One')));

  }
  w.setSize(1020, 640); await sleep(300); await shot('6-small');
  for (const t of ['games', 'emulators', 'homebrew']) { await js(`$('tab-${t}').click()`); await shot('26-small-' + t); check(t + ' buttons fit at the smallest size', await js(`[...document.querySelectorAll('#${t} .tools button, #${t} .placebar > *')].every(b => b.getBoundingClientRect().right <= b.closest('.pane').getBoundingClientRect().right)`)); }
  await js(`$('tab-saves').click()`); await shot('8-saves-small'); await js(`$('tab-music').click()`); await shot('11-music-small');
  check('music buttons fit at the smallest size', await js(`[...document.querySelectorAll('#music .tools button')].every(b => b.getBoundingClientRect().right <= b.closest('.pane').getBoundingClientRect().right)`)); await js(`$('tab-saves').click()`);
  check('save buttons fit at the smallest size', await js(`[...document.querySelectorAll('#saves .tools button')].every(b => b.getBoundingClientRect().right <= b.closest('.pane').getBoundingClientRect().right)`));
  check('header fits at the smallest size', await js(`document.documentElement.scrollWidth <= innerWidth && $('go').getBoundingClientRect().right < innerWidth`));
  check('asks for a second connection only once', srv.state.refused === 1);
  check('names the dashboard', await js(`$('status').textContent.includes('UnleashX')`));
  await js(`$('go').click()`);
  check('disconnects', await until(`connected === null`));
  check('password is not logged', !(await js(`$('log').textContent`)).includes('PASS xbox'));
  check('no page errors', errors.length === 0); errors.forEach(e => console.log('  ', e));
  srv.close(); console.log(failed ? `${failed} FAILED` : 'ALL PASSED', out); app.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); app.exit(2); });
