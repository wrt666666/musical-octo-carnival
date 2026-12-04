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

  nowPlayingTitle: document.getElementById('nowPlayingTitle'),
  nowPlayingSub: document.getElementById('nowPlayingSub'),

  btnPrev: document.getElementById('btnPrev'),
  btnPlayPause: document.getElementById('btnPlayPause'),
  btnNext: document.getElementById('btnNext'),

  timeCurrent: document.getElementById('timeCurrent'),
  timeTotal: document.getElementById('timeTotal'),
  progress: document.getElementById('progress'),

  volume: document.getElementById('volume'),
  volumeValue: document.getElementById('volumeValue'),

  overlay: document.getElementById('overlay'),
  overlaySub: document.getElementById('overlaySub'),
  overlayBarFill: document.getElementById('overlayBarFill'),
  overlayPath: document.getElementById('overlayPath')
};

const audio = document.getElementById('audio');

let allTracks = [];
let filteredTracks = [];
let currentTrackId = null;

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
  if (!q) {
    filteredTracks = [...allTracks];
  } else {
    filteredTracks = allTracks.filter((t) => {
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
  els.btnPlayPause.textContent = audio.paused ? '播放' : '暂停';
}

function getIndexInFiltered(trackId) {
  return filteredTracks.findIndex((t) => t.id === trackId);
}

async function playTrack(trackId) {
  const track = allTracks.find((t) => t.id === trackId);
  if (!track) return;

  currentTrackId = trackId;
  renderTracks();

  els.nowPlayingTitle.textContent = track.title;
  els.nowPlayingSub.textContent = `${track.artist || '未知歌手'}${track.album ? ' - ' + track.album : ''}`;

  updatePlayPauseButton();

  audio.src = await window.electronAPI.filePathToUrl(track.path);
  await audio.play();
  updatePlayPauseButton();
}

async function togglePlayPause() {
  if (!currentTrackId && filteredTracks.length) {
    await playTrack(filteredTracks[0].id);
    return;
  }

  if (audio.paused) {
    await audio.play();
  } else {
    audio.pause();
  }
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
    const dur = audio.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    audio.currentTime = pct * dur;
  });

  els.volume.addEventListener('input', () => {
    const v = Number(els.volume.value);
    audio.volume = v;
    els.volumeValue.textContent = `${Math.round(v * 100)}%`;
  });
}

async function loadLibrary() {
  const lib = await window.electronAPI.getLibrary();
  allTracks = Array.isArray(lib?.tracks) ? lib.tracks : [];
  filteredTracks = [...allTracks];
  renderTracks();

  if (!filteredTracks.length) {
    els.nowPlayingTitle.textContent = '未播放';
    els.nowPlayingSub.textContent = '选择歌曲开始播放';
  }
}

async function scanAndRefresh(folderPath) {
  setOverlayVisible(true);
  setOverlayProgress({ done: 0, total: 0, currentPath: '', ok: true });

  try {
    await window.electronAPI.scanLibrary(folderPath);
    await loadLibrary();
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
}

(async function init() {
  audio.volume = Number(els.volume.value);
  els.volumeValue.textContent = `${Math.round(audio.volume * 100)}%`;

  wirePlayer();
  wireScanProgress();
  wireUI();

  await loadLibrary();
  applyFilter();
})();

