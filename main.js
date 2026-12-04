const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const Store = require('electron-store');
const mm = require('music-metadata');

const store = new Store({
  name: 'electron-music',
  defaults: {
    library: {
      folderPath: null,
      tracks: []
    }
  }
});

const AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.flac',
  '.wav',
  '.aiff',
  '.m4a',
  '.aac',
  '.ogg',
  '.oga',
  '.opus',
  '.wma'
]);

function isAudioFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return AUDIO_EXTENSIONS.has(ext);
}

async function* walkDir(rootDir) {
  const entries = await fs.promises.readdir(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      yield* walkDir(fullPath);
      continue;
    }
    if (entry.isFile() && isAudioFile(fullPath)) {
      yield fullPath;
    }
  }
}

async function getAllAudioFiles(folderPath) {
  const out = [];
  for await (const filePath of walkDir(folderPath)) {
    out.push(filePath);
  }
  return out;
}

function normalizeText(s) {
  return (s ?? '').toString().trim();
}

async function scanLibrary(folderPath, onProgress) {
  const allFiles = await getAllAudioFiles(folderPath);
  const total = allFiles.length;
  const tracks = [];

  let scanned = 0;
  for (const filePath of allFiles) {
    scanned += 1;

    let metadata;
    try {
      metadata = await mm.parseFile(filePath, { duration: true });
    } catch (e) {
      onProgress?.({ done: scanned, total, currentPath: filePath, ok: false });
      continue;
    }

    const common = metadata.common || {};
    const format = metadata.format || {};

    const title = normalizeText(common.title) || path.basename(filePath, path.extname(filePath));
    const artist = normalizeText(common.artist);
    const album = normalizeText(common.album);
    const duration = typeof format.duration === 'number' ? Math.round(format.duration) : 0;

    tracks.push({
      id: filePath,
      title,
      artist,
      album,
      duration,
      path: filePath
    });

    onProgress?.({ done: scanned, total, currentPath: filePath, ok: true });
  }

  tracks.sort((a, b) => {
    const aKey = `${a.artist} ${a.title}`.toLowerCase();
    const bKey = `${b.artist} ${b.title}`.toLowerCase();
    return aKey.localeCompare(bKey);
  });

  return tracks;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 720,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();

  ipcMain.handle('music:select-folder', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: '选择音乐文件夹'
    });
    if (result.canceled) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('music:get-library', async () => {
    return store.get('library');
  });

  ipcMain.handle('music:file-path-to-url', async (_event, filePath) => {
    return pathToFileURL(filePath).href;
  });

  ipcMain.handle('music:scan-library', async (event, folderPath) => {
    if (!folderPath || !fs.existsSync(folderPath)) {
      throw new Error('Invalid folder path');
    }

    const tracks = await scanLibrary(folderPath, (p) => {
      event.sender.send('music:scan-progress', p);
    });

    store.set('library', { folderPath, tracks });
    return { folderPath, tracks };
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

