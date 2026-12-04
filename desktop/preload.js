const { contextBridge, ipcRenderer } = require('electron');

function readArg(prefix) {
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  if (!hit) {
    return '';
  }
  try {
    return decodeURIComponent(hit.slice(prefix.length));
  } catch {
    return hit.slice(prefix.length);
  }
}

const version = readArg('--tq-version=');
const initialPath = readArg('--tq-initial-path=');

contextBridge.exposeInMainWorld('tqDesktop', {
  isDesktop: true,
  platform: process.platform,
  version,
  initialPath,
  openPath: (filePath) => ipcRenderer.invoke('tq:open-path', filePath),
  showItemInFolder: (filePath) => ipcRenderer.invoke('tq:show-in-folder', filePath),
  pickFolder: (currentApiPath) => ipcRenderer.invoke('tq:pick-folder', currentApiPath),
  onNavigate: (callback) => {
    if (typeof callback !== 'function') {
      return () => {};
    }
    const listener = (_event, page) => callback(page);
    ipcRenderer.on('tq:navigate', listener);
    return () => ipcRenderer.removeListener('tq:navigate', listener);
  },
});
