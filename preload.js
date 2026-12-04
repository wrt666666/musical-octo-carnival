const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  selectMusicFolder: () => ipcRenderer.invoke('music:select-folder'),
  getLibrary: () => ipcRenderer.invoke('music:get-library'),
  scanLibrary: (folderPath) => ipcRenderer.invoke('music:scan-library', folderPath),
  filePathToUrl: (filePath) => ipcRenderer.invoke('music:file-path-to-url', filePath),

  getTrackCover: (filePath) => ipcRenderer.invoke('music:get-track-cover', filePath),
  getTrackLyrics: (filePath) => ipcRenderer.invoke('music:get-track-lyrics', filePath),

  getPlaylists: () => ipcRenderer.invoke('music:get-playlists'),
  setActivePlaylist: (playlistId) => ipcRenderer.invoke('music:set-active-playlist', playlistId),
  createPlaylist: (name) => ipcRenderer.invoke('music:create-playlist', name),
  deletePlaylist: (playlistId) => ipcRenderer.invoke('music:delete-playlist', playlistId),
  addTrackToPlaylist: (filePath, playlistId) =>
    ipcRenderer.invoke('music:add-track-to-playlist', filePath, playlistId),
  removeTrackFromPlaylist: (filePath, playlistId) =>
    ipcRenderer.invoke('music:remove-track-from-playlist', filePath, playlistId),

  youtubeStatus: () => ipcRenderer.invoke('music:youtube-status'),
  youtubeConnect: (creds) => ipcRenderer.invoke('music:youtube-connect', creds),
  youtubeSync: () => ipcRenderer.invoke('music:youtube-sync'),

  onScanProgress: (callback) => {
    ipcRenderer.on('music:scan-progress', (_event, data) => callback(data));
  }
});

