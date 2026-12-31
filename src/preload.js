'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const CALLS = ['init', 'donate', 'settings', 'scan', 'connect', 'disconnect', 'remoteList', 'remoteMkdir', 'remoteRename', 'remoteRemove',
  'localList', 'localMkdir', 'localOpen', 'upload', 'download', 'pickGame', 'inspectGame', 'sendGame', 'folders',
  'queueCancel', 'queueRetry', 'queueClear', 'storeApps', 'storeVersions', 'storeInstall', 'storeSave',
  'savesLoad', 'savesToPc', 'savesToXbox', 'savesInspect', 'savesImport', 'savesRemove', 'savesPath', 'savesShow', 'savesDrag', 'savesOpenFolder',
  'musicLoad', 'musicToXbox', 'musicToPc', 'musicBetter', 'musicInspect', 'musicImport', 'musicRemove', 'musicRename', 'musicShow', 'musicDrag', 'musicOpenFolder',
  'musicSync', 'musicSyncPreview', 'musicSyncSet', 'musicSyncNow', 'musicChoose', 'updateCheck', 'updateInstall', 'discRead', 'discSave',
  'libraryLoad', 'libraryInspect', 'libraryTaken', 'libraryToXbox', 'libraryToPc', 'libraryImport', 'libraryChoose', 'libraryOpen', 'libraryShow', 'libraryTrash', 'libraryDrag', 'romFolders', 'romChoose', 'romPick', 'romsToPc'];
const EVENTS = ['log', 'queue', 'finished', 'scan', 'saves', 'music', 'musicsync', 'musicskip', 'dropfail', 'update', 'library'];

const api = {};
for (const c of CALLS) api[c] = async (...a) => {
  const r = await ipcRenderer.invoke(c, ...a);
  if (r.error) throw new Error(r.error);
  return r.value;
};
api.on = (name, fn) => { if (EVENTS.includes(name)) ipcRenderer.on(name, (_e, v) => fn(v)); };
let dragged = 0;
addEventListener('dragenter', () => { dragged = Date.now(); }, true);
// Waits for the main process on purpose: archive programs delete their files once the drop ends.
api.dropPaths = files => {
  const paths = files.map(f => webUtils.getPathForFile(f)).filter(Boolean);
  return paths.length ? ipcRenderer.sendSync('drop-paths', paths, dragged) : [];
};
contextBridge.exposeInMainWorld('xtp', api);
