function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

const els = {
  btnSelectFolder: document.getElementById('btnSelectFolder'),
  btnRescan: document.getElementById('btnRescan'),
  tracks: document.getElementById('tracks'),
  searchInput: document.getElementById('searchInput'),

  playlistList: document.getElementById('playlistList'),
  newPlaylistName: document.getElementById('newPlaylistName'),
  btnCreatePlaylist: document.getElementById('btnCreatePlaylist'),

  nowPlayingTitle: document.getElementById('nowPlayingTitle'),
  nowPlayingSub: document.getElementById('nowPlayingSub'),

  cover: document.getElementById('cover'),
  lyrics: document.getElementById('lyrics'),

  btnPrev: document.getElementById('btnPrev'),
  btnPlayPause: document.getElementById('btnPlayPause'),
  btnNext: document.getElementById('btnNext'),

  btnAddToPlaylist: document.getElementById('btnAddToPlaylist'),
  btnRemoveFromPlaylist: document.getElementById('btnRemoveFromPlaylist'),

  timeCurrent: document.getElementById('timeCurrent'),
  timeTotal: document.getElementById('timeTotal'),
  progress: document.getElementById('progress'),

  volume: document.getElementById('volume'),
  volumeValue: document.getElementById('volumeValue'),

  overlay: document.getElementById('overlay'),
  overlaySub: document.getElementById('overlaySub'),
  overlayBarFill: document.getElementById('overlayBarFill'),
  overlayPath: document.getElementById('overlayPath'),

  youtubeClientId: document.getElementById('youtubeClientId'),
  youtubeClientSecret: document.getElementById('youtubeClientSecret'),
  btnYouTubeConnect: document.getElementById('btnYouTubeConnect'),
  btnYouTubeSync: document.getElementById('btnYouTubeSync'),
  youtubeStatusText: document.getElementById('youtubeStatusText'),
  youtubeLastSync: document.getElementById('youtubeLastSync')
};

const audio = document.getElementById('audio');

let allTracks = [];
let filteredTracks = [];
let trackById = new Map();
let currentTrackId = null;

let playlistState = null;
let activePlaylistTracks = [];
let currentMode = 'all';

let currentLyrics = [];
let currentLyricIndex = -1;

let currentTrackSource = 'local';

let youtubeInitPromise = null;
const youtube = {
  player: null,
  progressTimer: null,
  lastDuration: 0
};

function getCurrentTrack() {
  if (!currentTrackId) return null;
  return allTracks.find((t) => t.id === currentTrackId) || null;
}

function stopYouTubeProgress() {
  if (youtube.progressTimer) {
    clearInterval(youtube.progressTimer);
    youtube.progressTimer = null;
  }
}

function startYouTubeProgress() {
  if (youtube.progressTimer) return;
  youtube.progressTimer = setInterval(() => {
    if (!youtube.player) return;
    const dur = youtube.player.getDuration?.();
    const cur = youtube.player.getCurrentTime?.();

    if (Number.isFinite(cur)) {
      els.timeCurrent.textContent = formatTime(cur);
    }

    if (Number.isFinite(dur) && dur > 0) {
      if (dur !== youtube.lastDuration) {
        youtube.lastDuration = dur;
        els.timeTotal.textContent = formatTime(dur);
      }
      const pct = cur / dur;
      if (Number.isFinite(pct)) {
        els.progress.value = String(Math.round(Math.max(0, Math.min(1, pct)) * 1000));
      }
    }
  }, 500);
}

function syncPlayPauseButton() {
  const track = getCurrentTrack();
  if (!track) {
    els.btnPlayPause.textContent = '播放';
    return;
  }

  if (track.source === 'youtube') {
    const YT = window.YT;
    if (!YT || !youtube.player) {
      els.btnPlayPause.textContent = '播放';
      return;
    }
    const st = youtube.player.getPlayerState?.();
    const isPlaying = st === YT.PlayerState.PLAYING;
    els.btnPlayPause.textContent = isPlaying ? '暂停' : '播放';
    return;
  }

  els.btnPlayPause.textContent = audio.paused ? '播放' : '暂停';
}

function setVolume(v01) {
  const v = Math.max(0, Math.min(1, v01));
  audio.volume = v;
  els.volume.value = String(v);
  els.volumeValue.textContent = `${Math.round(v * 100)}%`;

  const track = getCurrentTrack();
  if (track?.source === 'youtube' && youtube.player?.setVolume) {
    youtube.player.setVolume(Math.round(v * 100));
  }
}

async function ensureYouTubePlayerReady() {
  if (youtubeInitPromise) return youtubeInitPromise;

  youtubeInitPromise = new Promise((resolve) => {
    const initPlayer = () => {
      if (!window.YT || !window.YT.Player) return;

      youtube.player = new window.YT.Player('youtube-player', {
        width: '1',
        height: '1',
        videoId: '',
        playerVars: {
          autoplay: 0,
          controls: 0,
          disablekb: 1,
          modestbranding: 1,
          rel: 0
        },
        events: {
          onReady: () => resolve(),
          onStateChange: (event) => {
            const YT = window.YT;
            if (!YT) return;
            if (event.data === YT.PlayerState.PLAYING) {
              startYouTubeProgress();
            }
            if (event.data === YT.PlayerState.PAUSED || event.data === YT.PlayerState.ENDED) {
              stopYouTubeProgress();
            }
            syncPlayPauseButton();
            if (event.data === YT.PlayerState.ENDED) {
              nextTrack();
            }
          }
        }
      });
    };

    if (window.YT && window.YT.Player) {
      initPlayer();
      return;
    }

    window.onYouTubeIframeAPIReady = () => {
      initPlayer();
    };

    const exists = document.querySelector('script[data-yt-iframe-api]');
    if (!exists) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      tag.setAttribute('data-yt-iframe-api', '1');
      document.head.appendChild(tag);
    }
  });

  return youtubeInitPromise;
}

async function playYouTubeTrack(track) {
  await ensureYouTubePlayerReady();
  if (!youtube.player) return;

  audio.pause();
  stopYouTubeProgress();
  youtube.lastDuration = 0;
  els.timeCurrent.textContent = '0:00';
  els.timeTotal.textContent = '0:00';
  els.progress.value = '0';

  const videoId = track.path;
  youtube.player.loadVideoById(videoId, 0);
  youtube.player.playVideo();
}

async function playLocalTrack(track) {
  const src = await window.electronAPI.filePathToUrl(track.path);
  audio.src = src;

  const [coverDataUrl, lyricsLines] = await Promise.all([
    window.electronAPI.getTrackCover(track.path),
    window.electronAPI.getTrackLyrics(track.path)
  ]);
  if (coverDataUrl) els.cover.src = coverDataUrl;
  currentLyrics = Array.isArray(lyricsLines) ? lyricsLines : [];
  renderLyricsAtTime(audio.currentTime);

  await audio.play();
}

function setModeAll() {
  currentMode = 'all';
  activePlaylistTracks = [];
  applyFilter();
}

function setModePlaylist() {
  currentMode = 'playlist';
  applyFilter();
}

function renderTracks() {
  els.tracks.innerHTML = '';
  for (const track of filteredTracks) {
    const node = document.createElement('div');
    node.className = 'track';
    if (track.id === currentTrackId) node.classList.add('active');

    const title = document.createElement('div');
    title.className = 'track-title';
    title.textContent = track.title;
    const meta = document.createElement('div');
    meta.className = 'track-meta';
    meta.textContent = `${track.artist || '未知歌手'}${track.album ? ' - ' + track.album : ''}`;

    node.appendChild(title);
    node.appendChild(meta);

    node.addEventListener('click', () => {
      void playTrack(track.id);
    });

    els.tracks.appendChild(node);
  }
}

function applyFilter() {
  const q = (els.searchInput.value || '').trim().toLowerCase();
  const playlistTracks = activePlaylistTracks.map((id) => trackById.get(id)).filter(Boolean);
  const baseTracks = currentMode === 'playlist' && playlistTracks.length
    ? playlistTracks
    : allTracks;

  if (!q) {
    filteredTracks = [...baseTracks];
  } else {
    filteredTracks = baseTracks.filter((t) => {
      const hay = `${t.title} ${t.artist} ${t.album}`.toLowerCase();
      return hay.includes(q);
    });
  }

  renderTracks();
}

function setOverlayVisible(visible) {
  els.overlay.classList.toggle('hidden', !visible);
}

function setOverlayProgress({ done, total, currentPath, ok }) {
  const safeTotal = total || 0;
  const pct = safeTotal ? (done / safeTotal) * 100 : 0;
  els.overlaySub.textContent = `${done} / ${total}`;
  els.overlayBarFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  els.overlayPath.textContent = currentPath ? (ok ? currentPath : `跳过：${currentPath}`) : '';
}

function updatePlayPauseButton() {
  syncPlayPauseButton();
}

function getIndexInFiltered(trackId) {
  return filteredTracks.findIndex((t) => t.id === trackId);
}

async function playTrack(trackId) {
  const track = allTracks.find((t) => t.id === trackId);
  if (!track) return;

  currentTrackId = trackId;
  currentTrackSource = track.source || 'local';
  renderTracks();

  els.nowPlayingTitle.textContent = track.title;
  els.nowPlayingSub.textContent = `${track.artist || '未知歌手'}${track.album ? ' - ' + track.album : ''}`;

  els.cover.src = '';
  els.lyrics.innerHTML = '';
  currentLyrics = [];
  currentLyricIndex = -1;

  stopYouTubeProgress();
  updatePlayPauseButton();

  if (track.source === 'youtube') {
    await playYouTubeTrack(track);
  } else {
    await playLocalTrack(track);
  }

  updatePlayPauseButton();

  refreshPlaylistButtons();
}

async function togglePlayPause() {
  if (!currentTrackId && filteredTracks.length) {
    await playTrack(filteredTracks[0].id);
    return;
  }

  const track = getCurrentTrack();
  if (track?.source === 'youtube') {
    await ensureYouTubePlayerReady();
    if (!youtube.player || !window.YT) return;
    const state = youtube.player.getPlayerState?.();
    if (state === window.YT.PlayerState.PLAYING) youtube.player.pauseVideo();
    else youtube.player.playVideo();
    updatePlayPauseButton();
    return;
  }

  if (audio.paused) await audio.play();
  else audio.pause();
  updatePlayPauseButton();
}

function nextTrack() {
  if (!filteredTracks.length) return;
  const idx = getIndexInFiltered(currentTrackId);
  const nextIdx = idx >= 0 ? (idx + 1) % filteredTracks.length : 0;
  void playTrack(filteredTracks[nextIdx].id);
}

function prevTrack() {
  if (!filteredTracks.length) return;
  const idx = getIndexInFiltered(currentTrackId);
  const prevIdx = idx > 0 ? idx - 1 : filteredTracks.length - 1;
  void playTrack(filteredTracks[prevIdx].id);
}

function wirePlayer() {
  audio.addEventListener('loadedmetadata', () => {
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    els.timeTotal.textContent = formatTime(duration);
  });

  audio.addEventListener('timeupdate', () => {
    els.timeCurrent.textContent = formatTime(audio.currentTime);
    const dur = audio.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    const pct = audio.currentTime / dur;
    els.progress.value = String(Math.round(pct * 1000));

    renderLyricsAtTime(audio.currentTime);
  });

  audio.addEventListener('ended', () => {
    nextTrack();
  });

  audio.addEventListener('play', updatePlayPauseButton);
  audio.addEventListener('pause', updatePlayPauseButton);

  els.btnPlayPause.addEventListener('click', () => {
    void togglePlayPause();
  });

  els.btnNext.addEventListener('click', () => nextTrack());
  els.btnPrev.addEventListener('click', () => prevTrack());

  els.progress.addEventListener('input', () => {
    const pct = Number(els.progress.value) / 1000;
    const track = getCurrentTrack();
    if (track?.source === 'youtube') {
      const dur = youtube.player?.getDuration?.();
      if (!Number.isFinite(dur) || dur <= 0) return;
      youtube.player.seekTo(pct * dur, true);
      return;
    }

    const dur = audio.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    audio.currentTime = pct * dur;
  });

  els.volume.addEventListener('input', () => {
    const v = Number(els.volume.value);
    setVolume(v);
  });

  document.addEventListener('keydown', (e) => {
    const activeTag = document.activeElement?.tagName?.toLowerCase();
    const typing = activeTag === 'input' || activeTag === 'textarea';
    if (typing && e.key !== 'Escape') return;

    if (e.key === ' ') {
      e.preventDefault();
      void togglePlayPause();
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      nextTrack();
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      prevTrack();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setVolume(Math.min(1, audio.volume + 0.05));
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setVolume(Math.max(0, audio.volume - 0.05));
      return;
    }
  });
}

function renderLyricsAtTime(seconds) {
  if (!els.lyrics) return;
  if (!currentLyrics.length) {
    if (els.lyrics.innerHTML !== '暂无歌词') els.lyrics.innerHTML = '<div class="lyric-line">暂无歌词</div>';
    return;
  }

  const tMs = Math.floor(seconds * 1000);
  let idx = -1;
  for (let i = 0; i < currentLyrics.length; i++) {
    if (currentLyrics[i].tMs <= tMs) idx = i;
    else break;
  }

  if (idx === currentLyricIndex && els.lyrics.childElementCount > 0) return;
  currentLyricIndex = idx;

  els.lyrics.innerHTML = '';
  const start = Math.max(0, idx - 4);
  const end = Math.min(currentLyrics.length - 1, idx + 6);
  for (let i = start; i <= end; i++) {
    const node = document.createElement('div');
    node.className = 'lyric-line';
    if (i === idx) node.classList.add('active');
    node.textContent = currentLyrics[i].text;
    els.lyrics.appendChild(node);
  }
}

async function loadLibrary() {
  const lib = await window.electronAPI.getLibrary();
  allTracks = Array.isArray(lib?.tracks) ? lib.tracks : [];
  trackById = new Map(allTracks.map((t) => [t.id, t]));
  filteredTracks = [...allTracks];
  renderTracks();

  if (!filteredTracks.length) {
    els.nowPlayingTitle.textContent = '未播放';
    els.nowPlayingSub.textContent = '选择歌曲开始播放';
  }
}

async function loadPlaylists() {
  playlistState = await window.electronAPI.getPlaylists();
  if (!playlistState) return;
  renderPlaylistList();

  const activeId = playlistState.activePlaylistId ?? 'default';
  const active = playlistState.items?.find((p) => p.id === activeId);
  activePlaylistTracks = (active?.trackIds ?? []).filter((id) => trackById.has(id));
}

function renderPlaylistList() {
  if (!els.playlistList) return;
  els.playlistList.innerHTML = '';
  const items = playlistState?.items ?? [];
  const activeId = playlistState?.activePlaylistId;

  for (const p of items) {
    const node = document.createElement('div');
    node.className = 'track';
    if (p.id === activeId) node.classList.add('active');

    const title = document.createElement('div');
    title.className = 'track-title';
    title.textContent = p.name;

    const meta = document.createElement('div');
    meta.className = 'track-meta';
    meta.textContent = `${(p.trackIds ?? []).length} 首`;

    node.appendChild(title);
    node.appendChild(meta);

    node.addEventListener('click', () => {
      void (async () => {
        await window.electronAPI.setActivePlaylist(p.id);
        playlistState = await window.electronAPI.getPlaylists();
        renderPlaylistList();

        const active = playlistState.items?.find((x) => x.id === p.id);
        activePlaylistTracks = (active?.trackIds ?? []).filter((id) => trackById.has(id));
        setModePlaylist();
        refreshPlaylistButtons();
      })();
    });

    els.playlistList.appendChild(node);
  }
}

async function refreshPlaylistButtons() {
  const activeId = playlistState?.activePlaylistId ?? 'default';
  const active = playlistState?.items?.find((p) => p.id === activeId);
  const hasTrack = !!currentTrackId;
  const inPlaylist = !!(active && hasTrack && (active.trackIds ?? []).includes(currentTrackId));
  els.btnAddToPlaylist.disabled = !hasTrack || !!inPlaylist;
  els.btnRemoveFromPlaylist.disabled = !hasTrack || !inPlaylist;
}

async function addToActivePlaylist(trackId) {
  const activeId = playlistState?.activePlaylistId ?? 'default';
  await window.electronAPI.addTrackToPlaylist(trackId, activeId);
  playlistState = await window.electronAPI.getPlaylists();
  renderPlaylistList();
  refreshPlaylistButtons();
}

async function removeFromActivePlaylist(trackId) {
  const activeId = playlistState?.activePlaylistId ?? 'default';
  await window.electronAPI.removeTrackFromPlaylist(trackId, activeId);
  playlistState = await window.electronAPI.getPlaylists();
  renderPlaylistList();
  refreshPlaylistButtons();

  if (currentMode === 'playlist') {
    const active = playlistState?.items?.find((p) => p.id === activeId);
    activePlaylistTracks = (active?.trackIds ?? []).filter((id) => trackById.has(id));
    setModePlaylist();
  }
}

async function scanAndRefresh(folderPath) {
  setOverlayVisible(true);
  setOverlayProgress({ done: 0, total: 0, currentPath: '', ok: true });

  try {
    await window.electronAPI.scanLibrary(folderPath);
    await loadLibrary();
    await loadPlaylists();
    setModeAll();
  } catch (e) {
    alert(e?.message || String(e));
  } finally {
    setOverlayVisible(false);
  }
}

async function selectAndScan() {
  const folderPath = await window.electronAPI.selectMusicFolder();
  if (!folderPath) return;
  await scanAndRefresh(folderPath);
}

function wireScanProgress() {
  window.electronAPI.onScanProgress((p) => {
    setOverlayProgress(p);
  });
}

function renderYouTubeStatus(status) {
  const connected = !!status?.connected;
  if (els.youtubeStatusText) {
    els.youtubeStatusText.textContent = connected ? '已连接' : '未连接';
  }

  const lastSyncAt = status?.lastSyncAt;
  if (els.youtubeLastSync) {
    if (lastSyncAt) {
      try {
        const d = new Date(lastSyncAt);
        els.youtubeLastSync.textContent = `最近同步：${d.toLocaleString('zh-CN')}`;
      } catch {
        els.youtubeLastSync.textContent = `最近同步：${lastSyncAt}`;
      }
    } else {
      els.youtubeLastSync.textContent = '尚未同步';
    }
  }

  if (els.youtubeClientId) els.youtubeClientId.disabled = connected;
  if (els.youtubeClientSecret) els.youtubeClientSecret.disabled = connected;
  if (els.btnYouTubeConnect) els.btnYouTubeConnect.disabled = connected;
  if (els.btnYouTubeSync) els.btnYouTubeSync.disabled = !connected;
}

async function loadYouTubeStatus() {
  const status = await window.electronAPI.youtubeStatus();
  renderYouTubeStatus(status);
  return status;
}

function wireUI() {
  els.btnSelectFolder.addEventListener('click', () => {
    void selectAndScan();
  });

  els.btnRescan.addEventListener('click', () => {
    const folderPath = null;
    void (async () => {
      const lib = await window.electronAPI.getLibrary();
      if (!lib?.folderPath) {
        alert('请先选择音乐文件夹');
        return;
      }
      await scanAndRefresh(lib.folderPath);
    })();
  });

  els.searchInput.addEventListener('input', () => {
    applyFilter();
  });

  els.btnCreatePlaylist.addEventListener('click', () => {
    const name = (els.newPlaylistName?.value ?? '').trim();
    if (!name) return;
    void (async () => {
      await window.electronAPI.createPlaylist(name);
      els.newPlaylistName.value = '';
      playlistState = await window.electronAPI.getPlaylists();
      renderPlaylistList();
    })();
  });

  els.btnAddToPlaylist.addEventListener('click', () => {
    if (!currentTrackId) return;
    void addToActivePlaylist(currentTrackId);
  });

  els.btnRemoveFromPlaylist.addEventListener('click', () => {
    if (!currentTrackId) return;
    void removeFromActivePlaylist(currentTrackId);
  });

  els.btnYouTubeConnect?.addEventListener('click', () => {
    void (async () => {
      const clientId = (els.youtubeClientId?.value ?? '').trim();
      const clientSecret = (els.youtubeClientSecret?.value ?? '').trim();
      if (!clientId || !clientSecret) {
        alert('请先填写 YouTube Client ID / Client Secret');
        return;
      }

      try {
        els.btnYouTubeConnect.disabled = true;
        await window.electronAPI.youtubeConnect({ clientId, clientSecret });
        await loadYouTubeStatus();
        alert('YouTube 连接成功');
      } catch (e) {
        alert(e?.message || String(e));
      } finally {
        els.btnYouTubeConnect.disabled = false;
        const status = await window.electronAPI.youtubeStatus();
        renderYouTubeStatus(status);
      }
    })();
  });

  els.btnYouTubeSync?.addEventListener('click', () => {
    void (async () => {
      try {
        els.btnYouTubeSync.disabled = true;
        const res = await window.electronAPI.youtubeSync();
        await loadLibrary();
        await loadPlaylists();

        if (currentMode === 'playlist') setModePlaylist();
        else setModeAll();
        applyFilter();

        await loadYouTubeStatus();
        alert(`同步完成：收藏 ${res?.likedCount ?? 0} 首，歌单 ${res?.playlistsCount ?? 0} 个`);
      } catch (e) {
        alert(e?.message || String(e));
      } finally {
        els.btnYouTubeSync.disabled = false;
      }
    })();
  });
}

(async function init() {
  audio.volume = Number(els.volume.value);
  els.volumeValue.textContent = `${Math.round(audio.volume * 100)}%`;

  wirePlayer();
  wireScanProgress();
  wireUI();

  await loadYouTubeStatus();

  await loadLibrary();
  await loadPlaylists();
  setModeAll();
  applyFilter();
})();

