'use strict';
// Backs up the disc in the Xbox to an image on the PC, one disc or a stack of them.
let batch = null, backupJob = 0; // batch counts the discs finished in this run
const closed = async () => { while ($('dialog').open) await new Promise(r => setTimeout(r, 300)); }; // another question may be on screen
function endBatch() {
  if (batch?.count) toast(`${batch.count} ${batch.count === 1 ? 'disc' : 'discs'} backed up`);
  batch = null;
}

const focusMain = f => f.querySelector('.primary').focus(); // so Enter carries on instead of finishing

async function backUp() {
  const b = $('backup');
  for (;;) {
    if (!connected) { toast('Connect to an Xbox first', true); return endBatch(); }
    b.disabled = true; b.textContent = 'Reading disc';
    let disc, problem;
    try { disc = await xtp.discRead(); } catch (e) { problem = e.message; }
    b.disabled = false; b.textContent = 'Back up disc to PC'; await closed();
    if (problem) {
      if (await ask({ title: 'The disc could not be read', ok: 'Try again', cancel: batch ? 'Finish' : 'Cancel', body: [el('p', {}, problem)], onOpen: focusMain })) continue;
      return endBatch();
    }
    if (batch && disc.done) {
      let again = false;
      const yes = await ask({ title: `${disc.title || 'This disc'} is already backed up`, ok: 'Read again', cancel: 'Finish', body: [
        el('p', {}, 'The Xbox still shows this disc. If you have changed it, wait a few seconds and read again. If it stays the same, restart the dashboard and connect again.'),
        el('button', { type: 'button', onclick: () => { again = true; $('dialog').close('ok'); } }, 'Back it up again')], onOpen: focusMain });
      if (!yes) return endBatch();
      if (!again) continue;
    }
    const id = await attempt(() => xtp.discSave()); // asks for the folder and the name
    if (!id) return endBatch();
    backupJob = id; $('tab-queue').click(); jobs.get(id)?.row.scrollIntoView({ block: 'nearest' }); return;
  }
}

$('backup').onclick = async () => {
  if (!connected) return toast('Connect to an Xbox first', true);
  if (batch && backupJob) return toast('A batch backup is running. XTP asks for the next disc when this one is finished.');
  const many = el('input', { type: 'checkbox' });
  if (!await ask({ title: 'Back up a game disc', ok: 'Read disc', body: [
    el('p', {}, 'Put a disc you own in the Xbox and stay at the dashboard. XTP copies its files into a disc image on this PC. A full disc can take a while.'),
    el('label', { className: 'check' }, many, ' Back up several discs, one after another')] })) return;
  batch = many.checked ? { count: 0 } : null; backUp();
};

// A backup cancelled while it was still waiting its turn never starts, so it never finishes either.
xtp.on('queue', list => { if (backupJob && list.find(j => j.id === backupJob)?.state === 'cancelled') { backupJob = 0; endBatch(); } });
xtp.on('finished', async j => {
  if (j.type !== 'backup') return;
  if (j.state === 'done') toast(`${j.name} is backed up to ${j.target}`);
  if (j.id !== backupJob) return;
  backupJob = 0;
  if (!batch) return;
  if (j.state === 'cancelled') return endBatch();
  if (j.state === 'done') batch.count++;
  await closed();
  const ok = j.state === 'done';
  if (await ask({ title: ok ? 'Insert the next disc' : `${j.name} was not backed up`, ok: 'Read disc', cancel: 'Finish', body: [
    el('p', {}, ok ? `${j.name} is finished. Put the next disc in the Xbox, close the tray, then choose Read disc.` : j.error),
    el('p', { className: 'hint' }, ok ? `${batch.count} ${batch.count === 1 ? 'disc' : 'discs'} backed up so far` : 'Clean the disc and put it back to try again, or put in the next one. Then choose Read disc.')], onOpen: focusMain })) backUp();
  else endBatch();
});
