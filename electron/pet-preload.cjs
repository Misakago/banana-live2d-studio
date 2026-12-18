'use strict';

const { contextBridge, ipcRenderer } = require('electron');
let playbackSeq = 0;

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

contextBridge.exposeInMainWorld('petAPI', {
  schedulePlaybackCheck(callback, delay) {
    const id = ++playbackSeq;
    const unsubscribe = subscribe('pet:playback-due', (due) => {
      if (due !== id) return;
      unsubscribe();
      callback();
    });
    ipcRenderer.send('pet:playback-deadline', id, delay);
    return () => {
      unsubscribe();
      if (id === playbackSeq) ipcRenderer.send('pet:playback-deadline', id, null);
    };
  },
  setMousePassthrough(passthrough, ctrlUnlockArmed) {
    ipcRenderer.send('pet:set-passthrough', Boolean(passthrough), Boolean(ctrlUnlockArmed));
  },
  startDrag() {
    ipcRenderer.send('pet:drag-start');
  },
  dragMove() {
    ipcRenderer.send('pet:drag-move');
  },
  endDrag() {
    ipcRenderer.send('pet:drag-end');
  },
  wheelZoom(deltaY) {
    ipcRenderer.send('pet:wheel-zoom', Number(deltaY) || 0);
  },
  startResize() {
    ipcRenderer.send('pet:resize-start');
  },
  resizeMove() {
    ipcRenderer.send('pet:resize-move');
  },
  endResize() {
    ipcRenderer.send('pet:resize-end');
  },
  resetBounds() {
    ipcRenderer.send('pet:reset-bounds');
  },
  setVisible(visible) {
    ipcRenderer.send('pet:set-visible', Boolean(visible));
  },
  setClickThroughLocked(locked) {
    ipcRenderer.send('pet:set-locked', Boolean(locked));
  },
  getMainState() {
    return ipcRenderer.invoke('pet:get-main-state');
  },
  showContextMenu() {
    ipcRenderer.send('pet:show-context-menu');
  },
  closePet() {
    ipcRenderer.send('pet:close');
  },
  syncTrayState(payload) {
    ipcRenderer.send('pet:sync-tray', payload);
  },
  onCursorTick(cb) {
    return subscribe('pet:cursor-tick', cb);
  },
  onMainAction(cb) {
    return subscribe('pet:main-action', cb);
  },
});
