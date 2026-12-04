const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  selectMusicFolder: () => ipcRenderer.invoke('music:select-folder'),
  getLibrary: () => ipcRenderer.invoke('music:get-library'),
  scanLibrary: (folderPath) => ipcRenderer.invoke('music:scan-library', folderPath),
  filePathToUrl: (filePath) => ipcRenderer.invoke('music:file-path-to-url', filePath),

  onScanProgress: (callback) => {
    ipcRenderer.on('music:scan-progress', (_event, data) => callback(data));
  }
});

