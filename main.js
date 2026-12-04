const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const StoreModule = require('electron-store');
const Store = StoreModule?.default ?? StoreModule;
const mm = require('music-metadata');

const store = new Store({
  name: 'electron-music',
  defaults: {
    library: {
      folderPath: null,
      tracks: []
    },
    playlists: {
      activePlaylistId: 'default',
      items: [
        {
          id: 'default',
          name: '我的歌单',
          trackIds: []
        }
      ]
    }
  }
});

const AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.mp4',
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
      const title = normalizeText(path.basename(filePath, path.extname(filePath)));
      tracks.push({
        id: filePath,
        title: title || '未知歌曲',
        artist: '',
        album: '',
        duration: 0,
        path: filePath
      });
      onProgress?.({ done: scanned, total, currentPath: filePath, ok: true });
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

function safeId() {
  return `pl_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function parseLrcTimetagToMs(tag) {
  const m = String(tag).match(/^(\d+):(\d+)(?:\.(\d{1,3}))?$/);
  if (!m) return null;
  const mm = Number(m[1]);
  const ss = Number(m[2]);
  const frac = m[3] ? m[3].padEnd(3, '0') : '0';
  const ms = Number(frac);
  if (!Number.isFinite(mm) || !Number.isFinite(ss) || !Number.isFinite(ms)) return null;
  return (mm * 60 + ss) * 1000 + ms;
}

async function getTrackCoverDataUrl(filePath) {
  try {
    const metadata = await mm.parseFile(filePath, { duration: false, skipCovers: false });
    const cover = mm.selectCover(metadata.common.picture);
    if (!cover || !cover.data || !cover.format) return null;
    const base64 = Buffer.from(cover.data).toString('base64');
    return `data:${cover.format};base64,${base64}`;
  } catch {
    return null;
  }
}

async function getTrackLyricsLines(filePath) {
  const folder = path.dirname(filePath);
  const ext = path.extname(filePath);
  const base = filePath.slice(0, -ext.length);
  const lrcPath = `${base}.lrc`;
  let content = null;

  if (fs.existsSync(lrcPath)) {
    content = await fs.promises.readFile(lrcPath, 'utf8');
  }

  if (!content) {
    const files = await fs.promises.readdir(folder);
    const candidates = files.filter((f) => f.toLowerCase().endsWith('.lrc'));
    if (candidates.length) {
      content = await fs.promises.readFile(path.join(folder, candidates[0]), 'utf8');
    }
  }

  if (!content) return [];

  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const out = [];
  for (const rawLine of lines) {
    const tags = [...rawLine.matchAll(/\[(\d+:\d+(?:\.\d{1,3})?)\]/g)].map((x) => x[1]);
    if (!tags.length) continue;
    const lyricText = rawLine.replace(/\[\d+:\d+(?:\.\d{1,3})?\]/g, '').trim();
    for (const tag of tags) {
      const t = parseLrcTimetagToMs(tag);
      if (t == null) continue;
      out.push({ tMs: t, text: lyricText });
    }
  }

  out.sort((a, b) => a.tMs - b.tMs);
  return out;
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

  ipcMain.handle('music:get-track-cover', async (_event, filePath) => {
    return getTrackCoverDataUrl(filePath);
  });

  ipcMain.handle('music:get-track-lyrics', async (_event, filePath) => {
    return getTrackLyricsLines(filePath);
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

  ipcMain.handle('music:get-playlists', async () => {
    return store.get('playlists');
  });

  ipcMain.handle('music:set-active-playlist', async (_event, playlistId) => {
    const playlists = store.get('playlists');
    if (!playlists?.items?.some((p) => p.id === playlistId)) return playlists;
    playlists.activePlaylistId = playlistId;
    store.set('playlists', playlists);
    return playlists;
  });

  ipcMain.handle('music:create-playlist', async (_event, name) => {
    const playlists = store.get('playlists');
    const safeName = (name ?? '').toString().trim();
    if (!safeName) throw new Error('歌单名称不能为空');
    const item = { id: safeId(), name: safeName, trackIds: [] };
    playlists.items.push(item);
    store.set('playlists', playlists);
    return item;
  });

  ipcMain.handle('music:delete-playlist', async (_event, playlistId) => {
    const playlists = store.get('playlists');
    playlists.items = playlists.items.filter((p) => p.id !== playlistId);
    if (playlists.activePlaylistId === playlistId) {
      playlists.activePlaylistId = playlists.items[0]?.id ?? 'default';
    }
    if (!playlists.items.length) {
      playlists.items = [{ id: 'default', name: '我的歌单', trackIds: [] }];
      playlists.activePlaylistId = 'default';
    }
    store.set('playlists', playlists);
    return playlists;
  });

  ipcMain.handle('music:add-track-to-playlist', async (_event, filePath, playlistId) => {
    const playlists = store.get('playlists');
    const target = playlists.items.find((p) => p.id === playlistId);
    if (!target) throw new Error('歌单不存在');
    if (!target.trackIds.includes(filePath)) target.trackIds.push(filePath);
    store.set('playlists', playlists);
    return target;
  });

  ipcMain.handle('music:remove-track-from-playlist', async (_event, filePath, playlistId) => {
    const playlists = store.get('playlists');
    const target = playlists.items.find((p) => p.id === playlistId);
    if (!target) throw new Error('歌单不存在');
    target.trackIds = target.trackIds.filter((id) => id !== filePath);
    store.set('playlists', playlists);
    return target;
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

