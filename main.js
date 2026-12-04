const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const express = require('express');
const { google } = require('googleapis');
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
          name: '鎴戠殑姝屽崟',
          trackIds: []
        }
      ]
    },
    youtube: {
      connected: false,
      oauth: {
        clientId: null,
        clientSecret: null,
        refreshToken: null
      },
      lastSyncAt: null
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
        title: title || '鏈煡姝屾洸',
        artist: '',
        album: '',
        duration: 0,
        path: filePath,
        source: 'local'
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
      path: filePath,
      source: 'local'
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

function parseIsoDurationToSeconds(iso) {
  if (!iso || typeof iso !== 'string') return 0;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/);
  if (!m) return 0;
  const h = m[1] ? Number(m[1]) : 0;
  const min = m[2] ? Number(m[2]) : 0;
  const s = m[3] ? Number(m[3]) : 0;
  const total = h * 3600 + min * 60 + s;
  return Number.isFinite(total) ? Math.round(total) : 0;
}

function safeTrackFilePath(filePath) {
  if (!filePath) return null;
  if (String(filePath).startsWith('yt:')) return null;
  return filePath;
}

async function getTrackCoverDataUrl(filePath) {
  const realPath = safeTrackFilePath(filePath);
  if (!realPath || !fs.existsSync(realPath)) return null;

  try {
    const metadata = await mm.parseFile(realPath, { duration: false, skipCovers: false });
    const cover = mm.selectCover(metadata.common.picture);
    if (!cover || !cover.data || !cover.format) return null;
    const base64 = Buffer.from(cover.data).toString('base64');
    return `data:${cover.format};base64,${base64}`;
  } catch {
    return null;
  }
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

async function getTrackLyricsLines(filePath) {
  const realPath = safeTrackFilePath(filePath);
  if (!realPath || !fs.existsSync(realPath)) return [];

  const folder = path.dirname(realPath);
  const ext = path.extname(realPath);
  const base = realPath.slice(0, -ext.length);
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

async function youtubeConnect({ clientId, clientSecret }) {
  if (!clientId || !clientSecret) throw new Error('YouTube OAuth 凭据缺失');

  store.set('youtube', {
    ...(store.get('youtube') || {}),
    connected: false,
    oauth: {
      clientId,
      clientSecret,
      refreshToken: store.get('youtube')?.oauth?.refreshToken ?? null
    }
  });

  const appServer = express();
  const port = 3000;
  const server = await new Promise((resolve, reject) => {
    const s = appServer.listen(port, '127.0.0.1', () => resolve(s));
    s.on('error', (err) => reject(err));
  });

  const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
  const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, redirectUri);

  const scopes = ['https://www.googleapis.com/auth/youtube.readonly'];
  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: scopes
  });

  const codeResult = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('YouTube 登录超时')), 2 * 60 * 1000);

    appServer.get('/oauth2callback', async (req, res) => {
      clearTimeout(timeout);
      const code = req.query.code;
      res.set('Content-Type', 'text/html');
      res.send('<html><body>登录完成，可以关闭此窗口回到软件。</body></html>');
      resolve(code ? { code } : {});
    });

    const win = new BrowserWindow({
      width: 900,
      height: 700,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false
      }
    });

    win.loadURL(authUrl);
    win.on('closed', () => {
      clearTimeout(timeout);
    });
  });

  const code = codeResult?.code;
  if (!code) throw new Error('YouTube 授权码获取失败');

  const { tokens } = await oauth2Client.getToken(code);
  const refreshToken = tokens?.refresh_token;
  if (!refreshToken) throw new Error('YouTube refresh_token 获取失败');

  store.set('youtube', {
    ...(store.get('youtube') || {}),
    connected: true,
    oauth: {
      clientId,
      clientSecret,
      refreshToken
    },
    lastSyncAt: store.get('youtube')?.lastSyncAt ?? null
  });

  try {
    server.close();
  } catch {
    // ignore
  }

  return { connected: true };
}

async function youtubeFetchAllLikedVideos(oauth2Client, maxItems = 200) {
  const youtube = google.youtube({ version: 'v3', auth: oauth2Client });
  const out = [];
  let pageToken;
  let count = 0;

  while (count < maxItems) {
    const res = await youtube.videos.list({
      part: ['snippet', 'contentDetails'],
      myRating: 'like',
      maxResults: 50,
      pageToken
    });

    const items = res.data?.items ?? [];
    for (const it of items) {
      const videoId = it.id;
      const snippet = it.snippet || {};
      if (snippet.categoryId !== '10') continue;
      const duration = parseIsoDurationToSeconds(it.contentDetails?.duration);
      out.push({
        id: `yt:${videoId}`,
        title: snippet.title || videoId,
        artist: snippet.channelTitle || '',
        album: '',
        duration,
        path: videoId,
        source: 'youtube'
      });
    }

    count += items.length;
    pageToken = res.data?.nextPageToken;
    if (!pageToken || !items.length) break;
  }

  return out;
}

async function youtubeFetchAllMyPlaylists(oauth2Client, maxPlaylists = 20) {
  const youtube = google.youtube({ version: 'v3', auth: oauth2Client });
  const out = [];
  let pageToken;
  let count = 0;

  while (count < maxPlaylists) {
    const res = await youtube.playlists.list({
      part: ['snippet'],
      mine: true,
      maxResults: 50,
      pageToken
    });

    const items = res.data?.items ?? [];
    for (const it of items) {
      out.push({
        playlistId: it.id,
        name: it.snippet?.title || it.id
      });
    }

    count += items.length;
    pageToken = res.data?.nextPageToken;
    if (!pageToken || !items.length) break;
  }

  return out;
}

async function youtubeFetchPlaylistVideoIds(oauth2Client, playlistId, maxItems = 150) {
  const youtube = google.youtube({ version: 'v3', auth: oauth2Client });
  const out = [];
  let pageToken;
  let count = 0;

  while (count < maxItems) {
    const res = await youtube.playlistItems.list({
      part: ['snippet'],
      playlistId,
      maxResults: 50,
      pageToken
    });

    const items = res.data?.items ?? [];
    for (const it of items) {
      const id = it.snippet?.resourceId?.videoId;
      if (id) out.push(id);
    }

    count += items.length;
    pageToken = res.data?.nextPageToken;
    if (!pageToken || !items.length) break;
  }

  return out;
}

async function youtubeFetchVideosByIds(oauth2Client, videoIds) {
  if (!videoIds?.length) return [];
  const youtube = google.youtube({ version: 'v3', auth: oauth2Client });
  const out = [];
  const uniqueIds = [...new Set(videoIds)].filter(Boolean);

  for (let i = 0; i < uniqueIds.length; i += 50) {
    const chunk = uniqueIds.slice(i, i + 50);
    const res = await youtube.videos.list({
      part: ['snippet', 'contentDetails'],
      id: chunk.join(',')
    });

    const items = res.data?.items ?? [];
    for (const it of items) {
      const videoId = it.id;
      const snippet = it.snippet || {};
      if (snippet.categoryId !== '10') continue;
      const duration = parseIsoDurationToSeconds(it.contentDetails?.duration);
      out.push({
        id: `yt:${videoId}`,
        title: snippet.title || videoId,
        artist: snippet.channelTitle || '',
        album: '',
        duration,
        path: videoId,
        source: 'youtube'
      });
    }
  }

  return out;
}

async function youtubeSyncLibraryAndPlaylists() {
  const youtubeState = store.get('youtube');
  if (!youtubeState?.oauth?.refreshToken) throw new Error('YouTube 未连接');

  const cfg = youtubeState?.oauth;
  const oauth2Client = new google.auth.OAuth2(cfg.clientId, cfg.clientSecret, '');
  oauth2Client.setCredentials({ refresh_token: cfg.refreshToken });

  const likedTracks = await youtubeFetchAllLikedVideos(oauth2Client, 200);
  const myPlaylists = await youtubeFetchAllMyPlaylists(oauth2Client, 20);

  const existingLibrary = store.get('library') || { tracks: [], folderPath: null };
  const keepNonYoutube = (existingLibrary.tracks || []).filter((t) => t?.source !== 'youtube');

  const youtubeTracksMap = new Map();
  for (const t of likedTracks) youtubeTracksMap.set(t.id, t);

  const youtubePlaylistItems = [];
  for (const pl of myPlaylists) {
    const videoIds = await youtubeFetchPlaylistVideoIds(oauth2Client, pl.playlistId, 150);
    const tracks = await youtubeFetchVideosByIds(oauth2Client, videoIds);
    for (const t of tracks) youtubeTracksMap.set(t.id, t);

    youtubePlaylistItems.push({
      id: `ytpl:${pl.playlistId}`,
      name: `YouTube: ${pl.name}`,
      trackIds: tracks.map((t) => t.id)
    });
  }

  const likedPlaylistItem = {
    id: 'ytliked',
    name: 'YouTube 收藏(Like)',
    trackIds: likedTracks.map((t) => t.id)
  };

  const allYoutubeTracks = [...youtubeTracksMap.values()];
  const mergedTracks = [...keepNonYoutube, ...allYoutubeTracks];
  store.set('library', {
    ...(existingLibrary || {}),
    tracks: mergedTracks
  });

  const existingPlaylists = store.get('playlists') || { activePlaylistId: 'default', items: [] };
  const keepLocalPlaylistItems = (existingPlaylists.items || []).filter((it) => {
    if (!it?.id) return false;
    return it.id !== 'ytliked' && !String(it.id).startsWith('ytpl:');
  });

  const newItems = [likedPlaylistItem, ...youtubePlaylistItems, ...keepLocalPlaylistItems];
  const active = newItems.some((it) => it.id === existingPlaylists.activePlaylistId)
    ? existingPlaylists.activePlaylistId
    : 'default';

  store.set('playlists', {
    ...existingPlaylists,
    items: newItems,
    activePlaylistId: active
  });

  store.set('youtube', {
    ...(store.get('youtube') || {}),
    lastSyncAt: new Date().toISOString()
  });

  return {
    likedCount: likedTracks.length,
    playlistsCount: myPlaylists.length,
    tracksAdded: allYoutubeTracks.length
  };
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

app.whenReady().then(() => {
  createWindow();

  ipcMain.handle('music:select-folder', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Select music folder'
    });
    if (result.canceled) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('music:get-library', async () => {
    return store.get('library');
  });

  ipcMain.handle('music:file-path-to-url', async (_event, filePath) => {
    const realPath = safeTrackFilePath(filePath);
    if (!realPath) return null;
    return pathToFileURL(realPath).href;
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

    const existing = store.get('library') || { tracks: [], folderPath: null };
    const keepNonLocal = (existing.tracks || []).filter((t) => t?.source !== 'local');
    const merged = [...keepNonLocal, ...tracks];

    store.set('library', { folderPath, tracks: merged });
    return { folderPath, tracks: merged };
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
    if (!safeName) throw new Error('姝屽崟鍚嶇О涓嶈兘涓虹┖');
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
      playlists.items = [{ id: 'default', name: '鎴戠殑姝屽崟', trackIds: [] }];
      playlists.activePlaylistId = 'default';
    }
    store.set('playlists', playlists);
    return playlists;
  });

  ipcMain.handle('music:add-track-to-playlist', async (_event, filePath, playlistId) => {
    const playlists = store.get('playlists');
    const target = playlists.items.find((p) => p.id === playlistId);
    if (!target) throw new Error('姝屽崟涓嶅瓨鍦?');
    if (!target.trackIds.includes(filePath)) target.trackIds.push(filePath);
    store.set('playlists', playlists);
    return target;
  });

  ipcMain.handle('music:remove-track-from-playlist', async (_event, filePath, playlistId) => {
    const playlists = store.get('playlists');
    const target = playlists.items.find((p) => p.id === playlistId);
    if (!target) throw new Error('姝屽崟涓嶅瓨鍦?');
    target.trackIds = target.trackIds.filter((id) => id !== filePath);
    store.set('playlists', playlists);
    return target;
  });

  ipcMain.handle('music:youtube-status', async () => {
    const yt = store.get('youtube') || {};
    return { ...yt, connected: !!yt?.oauth?.refreshToken };
  });

  ipcMain.handle('music:youtube-connect', async (_event, creds) => {
    return youtubeConnect(creds || {});
  });

  ipcMain.handle('music:youtube-sync', async () => {
    return youtubeSyncLibraryAndPlaylists();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

