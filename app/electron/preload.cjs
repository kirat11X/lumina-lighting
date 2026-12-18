const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('luminaDesktop', {
  isElectron: true,
  platform: process.platform,
  discoverEsp32: (savedHost) => ipcRenderer.invoke('lumina:discover', savedHost),
  listSerialPorts: () => ipcRenderer.invoke('lumina:listSerialPorts'),
  serialConnect: (port, baudRate) => ipcRenderer.invoke('lumina:serialConnect', port, baudRate),
  serialWrite: (data) => ipcRenderer.invoke('lumina:serialWrite', data),
  serialDisconnect: () => ipcRenderer.invoke('lumina:serialDisconnect'),
  onSerialData: (callback) => {
    const listener = (_event, line) => callback(line);
    ipcRenderer.on('lumina:serial-data', listener);
    return () => ipcRenderer.removeListener('lumina:serial-data', listener);
  },
  onSerialClosed: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('lumina:serial-closed', listener);
    return () => ipcRenderer.removeListener('lumina:serial-closed', listener);
  },
});
