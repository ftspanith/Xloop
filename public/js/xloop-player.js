(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.XloopPlayer = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const HLS_SCRIPT = 'https://cdn.jsdelivr.net/npm/hls.js@1.7.5/dist/hls.min.js';
  // Matroska support lives only in Shaka's experimental complete build. Use it
  // for DASH too, so switching to MKV never reuses a non-experimental Shaka global.
  const SHAKA_SCRIPT = 'https://cdn.jsdelivr.net/npm/shaka-player@5.4.0/dist/shaka-player.experimental.js';
  const scriptLoads = new Map();
  let activePlayer = null;

  function inferType(url, suppliedType) {
    const explicit = String(suppliedType || '').toLowerCase().trim();
    if (['mp4', 'webm', 'hls', 'dash', 'mkv'].includes(explicit)) return explicit;
    const pathname = String(url || '').split(/[?#]/, 1)[0].toLowerCase();
    if (pathname.endsWith('.m3u8')) return 'hls';
    if (pathname.endsWith('.mpd')) return 'dash';
    if (pathname.endsWith('.webm')) return 'webm';
    if (/\.(?:mkv|mka)$/.test(pathname)) return 'mkv';
    if (/\.(mp4|m4v|mov)$/.test(pathname)) return 'mp4';
    return '';
  }

  function normalizeSources(input, baseUrl) {
    const base = baseUrl || (typeof location !== 'undefined' ? location.href : 'https://xloop.invalid/');
    if (!Array.isArray(input)) return [];
    return input.slice(0, 12).map(function (raw, index) {
      if (!raw || typeof raw !== 'object') return null;
      const rawUrl = String(raw.url || raw.src || '').trim();
      if (!rawUrl || rawUrl.length > 2048) return null;

      let parsed;
      try {
        parsed = new URL(rawUrl, base);
      } catch (_) {
        return null;
      }
      const localHttp = parsed.protocol === 'http:' &&
        /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(parsed.hostname);
      if ((parsed.protocol !== 'https:' && !localHttp) || parsed.username || parsed.password) return null;

      const type = inferType(parsed.href, raw.type);
      if (!type) return null;

      const subtitles = (Array.isArray(raw.subtitles) ? raw.subtitles : []).slice(0, 12)
        .map(function (track) {
          if (!track || typeof track !== 'object' || !track.url) return null;
          try {
            const trackUrl = new URL(String(track.url), base);
            const trackLocalHttp = trackUrl.protocol === 'http:' &&
              /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(trackUrl.hostname);
            if ((trackUrl.protocol !== 'https:' && !trackLocalHttp) || trackUrl.username || trackUrl.password) return null;
            return {
              label: String(track.label || track.language || 'Subtitle').slice(0, 48),
              language: String(track.language || 'und').slice(0, 12),
              url: trackUrl.href,
              isDefault: track.default === true
            };
          } catch (_) {
            return null;
          }
        }).filter(Boolean);

      return {
        id: String(raw.id || 'source-' + (index + 1)).slice(0, 64),
        label: String(raw.label || raw.quality || ('Source ' + (index + 1))).slice(0, 64),
        url: parsed.href,
        type: type,
        quality: String(raw.quality || '').slice(0, 24),
        language: String(raw.language || '').slice(0, 32),
        continuityId: String(raw.continuityId || '').slice(0, 96),
        speedMbps: Math.max(0, Number(raw.speedMbps) || 0),
        contentLength: Math.max(0, Number(raw.contentLength) || 0),
        rangeSupported: raw.rangeSupported === true,
        host: String(raw.host || '').slice(0, 128),
        durationSeconds: Number.isFinite(Number(raw.durationSeconds)) && Number(raw.durationSeconds) > 0
          ? Number(raw.durationSeconds) : null,
        subtitles: subtitles
      };
    }).filter(Boolean);
  }

  function hashSourceIdentity(value) {
    const text = String(value || '');
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function resolvedMediaType(item) {
    const mime = String(item && item.contentType || '').split(';')[0].trim().toLowerCase();
    if (mime === 'video/mp4' || mime === 'application/mp4') return 'mp4';
    if (mime === 'video/webm') return 'webm';
    if (/^(?:video|audio)\/(?:x-)?matroska$/.test(mime) || mime === 'application/x-matroska') return 'mkv';
    if (/^(?:video\/x-msvideo|video\/mpeg|video\/mp2t|application\/ogg)$/i.test(mime)) return '';

    const fileValue = String(item && (item.filename || item.resolvedUrl || item.url) || '');
    let pathname = fileValue;
    try { pathname = new URL(fileValue).pathname; } catch (_) {}
    pathname = pathname.split(/[?#]/, 1)[0].toLowerCase();
    if (/\.(?:mp4|m4v|mov)$/.test(pathname)) return 'mp4';
    if (pathname.endsWith('.webm')) return 'webm';
    if (/\.(?:mkv|mka)$/.test(pathname)) return 'mkv';
    return '';
  }

  function normalizeResolvedSources(payload, originalUrl, filenameHint) {
    if (!payload || payload.verified !== true) return [];
    const fallbackFilename = String(payload.filename || filenameHint || '').trim();
    const entries = [payload].concat(Array.isArray(payload.mirrors) ? payload.mirrors : [])
      .map(entry => entry && typeof entry === 'object'
        ? { ...entry, filename: String(entry.filename || fallbackFilename).trim() }
        : entry)
      .filter(entry => entry && entry.verified === true)
      .sort((a, b) =>
        (Number(b.speedMbps) || 0) - (Number(a.speedMbps) || 0)
        || (Number(a.probeDurationMs) || 0) - (Number(b.probeDurationMs) || 0)
      );
    const identityKey = entry => {
      const type = resolvedMediaType(entry);
      const filename = String(entry && entry.filename || '').trim().toLowerCase();
      const length = Number(entry && entry.contentLength) || 0;
      return type && filename && length > 0 ? type + '|' + filename + '|' + length : 'unique|' + String(entry && (entry.resolvedUrl || entry.url) || '');
    };
    const identityCounts = new Map();
    entries.forEach(entry => {
      const key = identityKey(entry);
      identityCounts.set(key, (identityCounts.get(key) || 0) + 1);
    });
    entries.sort((a, b) =>
      (identityCounts.get(identityKey(b)) || 0) - (identityCounts.get(identityKey(a)) || 0)
      || (Number(b.speedMbps) || 0) - (Number(a.speedMbps) || 0)
      || (Number(a.probeDurationMs) || 0) - (Number(b.probeDurationMs) || 0)
    );
    const first = entries[0];
    const firstType = resolvedMediaType(first);
    const firstFilename = String(first && first.filename || '').trim().toLowerCase();
    const firstLength = Number(first && first.contentLength) || 0;
    const continuityId = firstFilename && firstLength > 0
      ? 'resolver-' + hashSourceIdentity(firstFilename + '|' + firstLength + '|' + firstType)
      : '';
    const seen = new Set();

    const sources = entries.map(function (entry, index) {
      if (!entry || entry.verified !== true) return null;
      const url = String(entry.resolvedUrl || entry.url || '').trim();
      if (!url || url.length > 2048) return null;
      let parsed;
      try { parsed = new URL(url); } catch (_) { return null; }
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || seen.has(parsed.href)) return null;
      seen.add(parsed.href);

      const statusCode = Number(entry.statusCode) || 0;
      const supportsRange = entry.rangeSupported === true || statusCode === 206;
      if (!supportsRange) return null;
      const type = resolvedMediaType(entry);
      if (!type) return null;

      const filename = String(entry.filename || '').trim().toLowerCase();
      const contentLength = Number(entry.contentLength) || 0;
      const sameFile = Boolean(
        continuityId &&
        type === firstType &&
        filename &&
        filename === firstFilename &&
        contentLength > 0 &&
        contentLength === firstLength
      );
      const speedMbps = Math.max(0, Number(entry.speedMbps) || 0);
      const baseLabel = String(entry.optionLabel || entry.server || entry.host || ('Verified source ' + (index + 1))).slice(0, 54);
      const speedText = speedMbps > 0 ? ' · ' + Math.round(speedMbps) + ' Mbps' : '';
      return {
        id: String(entry.option || entry.optionLabel || ('resolved-' + (index + 1))).slice(0, 64),
        label: (baseLabel + speedText).slice(0, 64),
        url: parsed.href,
        type,
        quality: String(entry.quality || '').slice(0, 24),
        language: String(entry.language || '').slice(0, 32),
        continuityId: sameFile ? continuityId : '',
        speedMbps,
        contentLength,
        rangeSupported: true,
        host: String(entry.host || parsed.hostname).slice(0, 128),
        durationSeconds: null,
        subtitles: []
      };
    }).filter(Boolean);

    return normalizeSources(sources);
  }

  // Combines resolver results from several provider pages and their internal
  // Cloud/Fast/Instant/Index mirrors. Only verified, range-enabled media is
  // eligible; the fastest candidate becomes primary.
  function normalizeResolvedSourceResults(results, originalUrl, filenameHint) {
    const unique = new Map();
    (Array.isArray(results) ? results.slice(0, 3) : []).forEach(function (result) {
      if (!result || result.verified !== true || !result.resolvedUrl) return;
      const fallbackFilename = String(result.filename || filenameHint || '').trim();
      const add = function (entry) {
        if (!entry || entry.verified !== true) return;
        const url = String(entry.resolvedUrl || entry.url || '').trim();
        if (!url || unique.has(url)) return;
        unique.set(url, {
          ...entry,
          filename: String(entry.filename || fallbackFilename).trim()
        });
      };
      add(result);
      (Array.isArray(result.mirrors) ? result.mirrors : []).forEach(add);
    });

    const candidates = [...unique.values()]
      .filter(entry => entry.verified === true
        && (entry.rangeSupported === true || Number(entry.statusCode) === 206)
        && Boolean(resolvedMediaType({
          ...entry,
          filename: String(entry.filename || filenameHint || '').trim()
        })));
    const identityKey = entry => {
      const type = resolvedMediaType(entry);
      const filename = String(entry && (entry.filename || filenameHint) || '').trim().toLowerCase();
      const length = Number(entry && entry.contentLength) || 0;
      return type && filename && length > 0 ? type + '|' + filename + '|' + length : 'unique|' + String(entry && entry.resolvedUrl || '');
    };
    const identityCounts = new Map();
    candidates.forEach(entry => {
      const key = identityKey(entry);
      identityCounts.set(key, (identityCounts.get(key) || 0) + 1);
    });
    candidates.sort((a, b) =>
      (identityCounts.get(identityKey(b)) || 0) - (identityCounts.get(identityKey(a)) || 0)
      || (Number(b.speedMbps) || 0) - (Number(a.speedMbps) || 0)
      || (Number(a.probeDurationMs) || 0) - (Number(b.probeDurationMs) || 0)
    );
    if (!candidates.length) return [];
    const primary = candidates[0];
    return normalizeResolvedSources({
      ...primary,
      filename: String(primary.filename || filenameHint || '').trim(),
      mirrors: candidates.slice(1)
    }, originalUrl || primary.resolvedUrl, filenameHint);
  }

  function isCompatibleFailover(first, second) {
    if (!first || !second || !first.continuityId || first.continuityId !== second.continuityId) return false;
    // Keep protocol/timeline handling consistent; do not jump between arbitrary
    // MP4/HLS/DASH encodings merely because their durations look similar.
    if (!first.type || first.type !== second.type) return false;
    if (first.durationSeconds && second.durationSeconds &&
        Math.abs(first.durationSeconds - second.durationSeconds) > 1.5) return false;
    return true;
  }

  function formatTime(value) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const rest = total % 60;
    return hours
      ? hours + ':' + String(minutes).padStart(2, '0') + ':' + String(rest).padStart(2, '0')
      : minutes + ':' + String(rest).padStart(2, '0');
  }

  function loadScript(url, globalName) {
    if (typeof document === 'undefined') return Promise.reject(new Error('Player scripts require a browser.'));
    if (globalName && window[globalName]) return Promise.resolve(window[globalName]);
    if (scriptLoads.has(url)) return scriptLoads.get(url);

    const promise = new Promise(function (resolve, reject) {
      const script = document.createElement('script');
      script.src = url;
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.onload = function () {
        if (globalName && !window[globalName]) {
          reject(new Error('The playback engine did not initialize.'));
          return;
        }
        resolve(globalName ? window[globalName] : true);
      };
      script.onerror = function () {
        scriptLoads.delete(url);
        reject(new Error('Could not load the playback engine. Check the network and try again.'));
      };
      document.head.appendChild(script);
    });
    scriptLoads.set(url, promise);
    return promise;
  }

  function setNotice(state, message, kind) {
    if (!state || !state.notice) return;
    state.notice.textContent = message || '';
    state.notice.hidden = !message;
    state.notice.classList.toggle('is-error', kind === 'error');
    state.notice.classList.toggle('is-success', kind === 'success');
  }

  function setLoading(state, loading) {
    if (!state || !state.loading) return;
    state.loading.hidden = !loading;
  }

  function destroyEngines(state) {
    if (!state) return;
    if (state.hls) {
      try { state.hls.destroy(); } catch (_) {}
      state.hls = null;
    }
    if (state.shaka) {
      const instance = state.shaka;
      state.shaka = null;
      try {
        const result = instance.destroy();
        if (result && typeof result.catch === 'function') result.catch(function () {});
      } catch (_) {}
    }
  }

  function updateTime(state) {
    const video = state.video;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const current = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    state.currentTime.textContent = formatTime(current);
    state.duration.textContent = formatTime(duration);
    state.seek.max = duration > 0 ? String(duration) : '0';
    if (!state.seeking) state.seek.value = duration > 0 ? String(current) : '0';

    let bufferedEnd = 0;
    try {
      if (video.buffered && video.buffered.length) {
        bufferedEnd = video.buffered.end(video.buffered.length - 1);
      }
    } catch (_) {}
    state.buffered.style.width = duration > 0
      ? Math.min(100, Math.max(0, bufferedEnd / duration * 100)) + '%' : '0%';
  }

  function updatePlayButton(state) {
    const playing = state.video && !state.video.paused && !state.video.ended;
    state.playButton.textContent = playing ? 'Ⅱ' : '▶';
    state.playButton.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    state.centerPlay.textContent = playing ? 'Ⅱ' : '▶';
    state.centerPlay.hidden = playing;
  }

  function rebuildSubtitleMenu(state, source) {
    state.video.querySelectorAll('track').forEach(function (track) { track.remove(); });
    state.subtitleSelect.innerHTML = '';
    const off = document.createElement('option');
    off.value = '-1';
    off.textContent = 'Subtitles off';
    state.subtitleSelect.appendChild(off);

    (source.subtitles || []).forEach(function (subtitle, index) {
      const track = document.createElement('track');
      track.kind = 'subtitles';
      track.label = subtitle.label;
      track.srclang = subtitle.language || 'und';
      track.src = subtitle.url;
      track.default = subtitle.isDefault;
      state.video.appendChild(track);

      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = subtitle.label;
      state.subtitleSelect.appendChild(option);
    });
    state.subtitleSelect.hidden = !source.subtitles || !source.subtitles.length;
    state.subtitleSelect.value = '-1';
  }


  function trackLabel(track, index, kind) {
    const label = String(track && (track.label || track.language || track.originalLanguage) || '').trim();
    const language = String(track && (track.language || track.originalLanguage) || '').trim();
    const codec = String(track && (track.codecs || track.codec || track.mimeType) || '').trim();
    const channels = Number(track && track.channelsCount) || 0;
    const width = Number(track && track.width) || 0;
    const height = Number(track && track.height) || 0;
    const frameRate = Number(track && track.frameRate) || 0;
    if (kind === 'audio') {
      return [label || language || ('Audio ' + (index + 1)), channels ? channels + ' ch' : '', codec]
        .filter(Boolean).join(' · ');
    }
    if (kind === 'video') {
      const resolution = width && height ? width + '×' + height : '';
      const fps = frameRate ? Math.round(frameRate * 100) / 100 + ' fps' : '';
      return [label || resolution || ('Video ' + (index + 1)), resolution && label ? resolution : '', fps, codec]
        .filter(Boolean).join(' · ');
    }
    return [label || language || ('Subtitle ' + (index + 1)), track && track.kind ? track.kind : '', codec]
      .filter(Boolean).join(' · ');
  }

  function appendOption(select, value, label, selected) {
    const option = document.createElement('option');
    option.value = String(value);
    option.textContent = label;
    option.selected = selected === true;
    select.appendChild(option);
  }

  async function refreshShakaTrackMenus(state, player, token) {
    if (!state || !player || state.closed || (token != null && token !== state.loadToken)) return;
    const refreshId = (state.chapterRefreshId || 0) + 1;
    state.chapterRefreshId = refreshId;

    const audioTracks = typeof player.getAudioTracks === 'function' ? player.getAudioTracks() : [];
    const videoTracks = typeof player.getVideoTracks === 'function' ? player.getVideoTracks() : [];
    const textTracks = typeof player.getTextTracks === 'function' ? player.getTextTracks() : [];
    state.shakaAudioTracks = Array.isArray(audioTracks) ? audioTracks : [];
    state.shakaVideoTracks = Array.isArray(videoTracks) ? videoTracks : [];
    state.shakaTextTracks = Array.isArray(textTracks) ? textTracks : [];

    state.audioSelect.innerHTML = '';
    state.shakaAudioTracks.forEach(function (track, index) {
      appendOption(state.audioSelect, index, trackLabel(track, index, 'audio'), track.active === true);
    });
    state.audioSelect.hidden = state.shakaAudioTracks.length < 2;

    state.videoSelect.innerHTML = '';
    appendOption(state.videoSelect, 'auto', 'Auto quality', true);
    state.shakaVideoTracks.forEach(function (track, index) {
      appendOption(state.videoSelect, index, trackLabel(track, index, 'video'), track.active === true);
    });
    state.videoSelect.hidden = state.shakaVideoTracks.length < 2;
    const activeVideoIndex = state.shakaVideoTracks.findIndex(function (track) { return track.active === true; });
    state.videoSelect.value = activeVideoIndex >= 0 ? String(activeVideoIndex) : 'auto';

    state.subtitleSelect.innerHTML = '';
    appendOption(state.subtitleSelect, '-1', 'Subtitles off', !state.shakaTextTracks.some(function (track) { return track.active; }));
    state.shakaTextTracks.forEach(function (track, index) {
      appendOption(state.subtitleSelect, index, trackLabel(track, index, 'text'), track.active === true);
    });
    state.subtitleSelect.hidden = state.shakaTextTracks.length === 0;
    const activeTextIndex = state.shakaTextTracks.findIndex(function (track) { return track.active === true; });
    state.subtitleSelect.value = activeTextIndex >= 0 ? String(activeTextIndex) : '-1';

    const chapterTracks = typeof player.getChaptersTracks === 'function'
      ? player.getChaptersTracks() : [];
    const chapters = [];
    const seen = new Set();
    for (const track of (Array.isArray(chapterTracks) ? chapterTracks : [])) {
      if (state.closed || (token != null && token !== state.loadToken) || state.shaka !== player ||
          state.chapterRefreshId !== refreshId) return;
      const language = String(track && track.language || 'und');
      let entries = [];
      try {
        if (typeof player.getChaptersAsync === 'function') {
          entries = await player.getChaptersAsync(language);
        }
      } catch (_) {}
      for (const entry of (Array.isArray(entries) ? entries : [])) {
        const startTime = Math.max(0, Number(entry && entry.startTime) || 0);
        const title = String(entry && entry.title || 'Chapter').trim().slice(0, 120);
        const identity = language + '|' + startTime.toFixed(3) + '|' + title;
        if (!seen.has(identity)) {
          seen.add(identity);
          chapters.push({ title, startTime, language });
        }
      }
    }
    if (state.closed || (token != null && token !== state.loadToken) || state.shaka !== player ||
        state.chapterRefreshId !== refreshId) return;

    state.shakaChapters = chapters.sort((a, b) => a.startTime - b.startTime);
    state.chapterSelect.innerHTML = '';
    appendOption(state.chapterSelect, '-1', 'Chapters', true);
    state.shakaChapters.forEach(function (chapter, index) {
      const language = chapter.language && chapter.language !== 'und' ? chapter.language + ' · ' : '';
      appendOption(
        state.chapterSelect,
        index,
        formatTime(chapter.startTime) + ' · ' + language + chapter.title,
        false
      );
    });
    state.chapterSelect.hidden = state.shakaChapters.length === 0;
  }

  function subtitleMimeType(url) {
    let pathname = String(url || '').split(/[?#]/, 1)[0].toLowerCase();
    try { pathname = new URL(url).pathname.toLowerCase(); } catch (_) {}
    if (pathname.endsWith('.srt')) return 'application/x-subrip';
    if (/\.(?:ass|ssa)$/.test(pathname)) return 'text/x-ssa';
    return 'text/vtt';
  }

  function showFatalError(state, message) {
    setLoading(state, false);
    setNotice(state, message || 'This stream could not be played.', 'error');
    state.centerPlay.hidden = true;
    if (state.retryButton) state.retryButton.hidden = false;
  }

  function noteStreamProgress(state) {
    if (!state || state.closed || !state.video) return;
    const current = Number(state.video.currentTime) || 0;
    const moved = Math.abs(current - (Number(state.lastMediaTime) || 0)) >= 0.15;
    const hasData = state.video.readyState >= 3;
    if (moved || hasData) {
      state.lastMediaTime = current;
      state.lastProgressAt = Date.now();
      state.recoveryAttempts = 0;
    }
  }

  function stopRecoveryWatchdog(state) {
    if (!state || !state.watchdogTimer) return;
    window.clearInterval(state.watchdogTimer);
    state.watchdogTimer = null;
  }

  function recoverStalledStream(state, reason) {
    if (!state || state.closed || state.changingSource || state.recoveryPending || !state.source) return false;
    state.recoveryPending = true;
    const resumeAt = Number.isFinite(state.video.currentTime) ? state.video.currentTime : 0;
    if ((state.recoveryAttempts || 0) < 1) {
      state.recoveryAttempts = (state.recoveryAttempts || 0) + 1;
      state.lastProgressAt = Date.now();
      setLoading(state, true);
      setNotice(state, "Connection interrupted. Reconnecting from " + formatTime(resumeAt) + "…", "success");
      startSource(state, state.index, { resumeAt: resumeAt, automatic: true })
        .finally(function () {
          state.recoveryPending = false;
          if (!state.closed) state.lastProgressAt = Date.now();
        });
      return true;
    }
    state.recoveryPending = false;
    return failover(state, reason || "The stream stopped responding. Trying a verified backup source…");
  }

  function startRecoveryWatchdog(state) {
    stopRecoveryWatchdog(state);
    state.lastProgressAt = Date.now();
    state.lastMediaTime = Number(state.video.currentTime) || 0;
    state.recoveryAttempts = 0;
    state.watchdogTimer = window.setInterval(function () {
      if (!state || state.closed || !state.source || state.changingSource ||
          state.video.paused || state.video.ended || state.video.seeking || state.seeking) return;
      const current = Number(state.video.currentTime) || 0;
      if (Math.abs(current - (Number(state.lastMediaTime) || 0)) >= 0.15) {
        state.lastMediaTime = current;
        state.lastProgressAt = Date.now();
        state.recoveryAttempts = 0;
        return;
      }
      if (Date.now() - (state.lastProgressAt || Date.now()) >= 13000) {
        recoverStalledStream(state, "The stream remained stalled. Trying a compatible backup source…");
      }
    }, 3000);
  }

  function updateMirrorPill(state) {
    if (!state || !state.mirrorPill) return;
    const source = state.source || state.sources[state.index] || state.sources[0];
    if (!source) {
      state.mirrorPill.hidden = true;
      return;
    }
    const backups = state.sources.filter((candidate, index) =>
      index !== state.index
      && !state.failedSources.has(index)
      && isCompatibleFailover(source, candidate)
    ).length;
    const speed = Number(source.speedMbps) > 0
      ? (Number(source.speedMbps) / 8).toFixed(1) + ' MB/s'
      : 'verified source';
    state.mirrorPill.textContent = speed + ' · ' + backups + ' backup mirror' + (backups === 1 ? '' : 's') + ' ready';
    state.mirrorPill.hidden = false;
  }

  function preconnectBackupSources(state) {
    if (!state || !document.head || !Array.isArray(state.sources)) return;
    const primary = state.sources[state.index >= 0 ? state.index : 0];
    if (!primary || !primary.continuityId) return;
    let warmed = 0;
    state.sources.forEach(function (source, index) {
      if (index === state.index || warmed >= 2 || !isCompatibleFailover(primary, source)) return;
      try {
        const origin = new URL(source.url).origin;
        if (state.preconnectedOrigins.has(origin)) return;
        state.preconnectedOrigins.add(origin);
        const hint = document.createElement('link');
        hint.rel = 'preconnect';
        hint.href = origin;
        hint.crossOrigin = 'anonymous';
        hint.dataset.xloopMirrorPreconnect = '1';
        document.head.appendChild(hint);
        state.preconnectNodes.push(hint);
        warmed += 1;
      } catch (_) {}
    });
  }

  function findBackup(state, failedIndex) {
    const failed = state.sources[failedIndex];
    if (!failed || !failed.continuityId) return -1;
    for (let index = 0; index < state.sources.length; index += 1) {
      if (index === failedIndex || state.failedSources.has(index)) continue;
      if (isCompatibleFailover(failed, state.sources[index])) return index;
    }
    return -1;
  }

  function failover(state, reason) {
    if (!state || state.closed || state.failoverPending) return false;
    const failedIndex = state.index;
    state.failedSources.add(failedIndex);
    const nextIndex = findBackup(state, failedIndex);
    if (nextIndex < 0) {
      showFatalError(state, reason || 'The stream failed. No compatible backup source is configured.');
      return false;
    }
    state.failoverPending = true;
    const currentTime = Number.isFinite(state.video.currentTime) ? state.video.currentTime : 0;
    updateMirrorPill(state);
    setNotice(state, 'Stream interrupted. Switching to a compatible backup…', 'success');
    startSource(state, nextIndex, { resumeAt: currentTime, automatic: true })
      .catch(function (error) {
        showFatalError(state, error.message || 'The backup source could not be loaded.');
      })
      .finally(function () { state.failoverPending = false; });
    return true;
  }

  async function attachSource(state, source, token) {
    const video = state.video;
    if (source.type === 'mp4' || source.type === 'webm') {
      video.src = source.url;
      video.load();
      return;
    }

    if (source.type === 'hls') {
      const Hls = await loadScript(HLS_SCRIPT, 'Hls');
      if (state.closed || token !== state.loadToken) return;
      if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: 30,
          maxBufferLength: 30,
          maxMaxBufferLength: 60,
          capLevelToPlayerSize: true,
          startLevel: -1
        });
        state.hls = hls;
        hls.on(Hls.Events.ERROR, function (_event, data) {
          if (!data || !data.fatal || state.closed || token !== state.loadToken) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !state.networkRetried) {
            state.networkRetried = true;
            hls.startLoad();
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !state.mediaRetried) {
            state.mediaRetried = true;
            hls.recoverMediaError();
            return;
          }
          recoverStalledStream(state, 'The HLS stream failed. Trying a compatible backup…');
        });
        hls.loadSource(source.url);
        hls.attachMedia(video);
        return;
      }
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = source.url;
        video.load();
        return;
      }
      throw new Error('This browser does not support HLS playback.');
    }

    if (source.type === 'dash' || source.type === 'mkv') {
      const shaka = await loadScript(SHAKA_SCRIPT, 'shaka');
      if (state.closed || token !== state.loadToken) return;
      if (shaka.polyfill && shaka.polyfill.installAll) shaka.polyfill.installAll();
      if (!shaka.Player || !shaka.Player.isBrowserSupported()) {
        throw new Error('This browser does not support DASH playback.');
      }
      const player = new shaka.Player(video);
      // Keep a larger forward cushion for high-bitrate files while retaining
      // only a small rolling window behind the playhead (not the whole file).
      player.configure({
        streaming: {
          bufferingGoal: 45,
          rebufferingGoal: 8,
          bufferBehind: 30
        }
      });
      state.shaka = player;
      player.addEventListener('error', function () {
        if (!state.closed && token === state.loadToken) {
          const message = source.type === 'mkv'
            ? 'The MKV stream could not be decoded. Check its codecs, Cues index, byte-range access and CORS permissions.'
            : 'The DASH stream failed. Trying a compatible backup…';
          recoverStalledStream(state, message);
        }
      });
      const refreshTracks = function () {
        if (!state.closed && token === state.loadToken) refreshShakaTrackMenus(state, player, token);
      };
      player.addEventListener('trackschanged', refreshTracks);
      player.addEventListener('variantchanged', refreshTracks);
      player.addEventListener('audiotrackschanged', refreshTracks);
      player.addEventListener('textchanged', refreshTracks);
      const mimeType = source.type === 'mkv' ? 'video/x-matroska' : 'application/dash+xml';
      await player.load(source.url, null, mimeType);
      if (state.closed || token !== state.loadToken) return;
      for (const subtitle of (source.subtitles || [])) {
        try {
          await player.addTextTrackAsync(
            subtitle.url,
            subtitle.language || 'und',
            'subtitles',
            subtitleMimeType(subtitle.url),
            null,
            subtitle.label || 'External subtitle',
            false
          );
        } catch (_) {
          // An unavailable sidecar must not make the main video unplayable.
        }
      }
      refreshShakaTrackMenus(state, player, token);
      if (source.type === 'mkv') {
        const warnings = [];
        if (!state.shakaAudioTracks.length) {
          warnings.push('No browser-compatible audio track was found; DTS, DTS-HD and TrueHD may need conversion to AAC, AC-3 or E-AC-3.');
        }
        if (!state.shakaTextTracks.length) {
          warnings.push('No browser-playable text subtitles were detected; image subtitles such as PGS or VobSub may need conversion to SRT or ASS.');
        }
        state.trackWarning = warnings.join(' ');
        if (state.trackWarning) setNotice(state, state.trackWarning, 'error');
      }
      return;
    }

    throw new Error('Unsupported media format.');
  }

  async function startSource(state, index, options) {
    const opts = options || {};
    if (state.closed || !state.sources[index]) return;
    const previousSource = state.sources[state.index];
    const nextSource = state.sources[index];
    const canResume = opts.resumeAt != null &&
      (previousSource && (previousSource === nextSource ||
        isCompatibleFailover(previousSource, nextSource)));
    const resumeAt = canResume ? Math.max(0, Number(opts.resumeAt) || 0) : 0;
    const token = ++state.loadToken;
    state.lastProgressAt = Date.now();
    state.recoveryPending = false;
    if (state.retryButton) state.retryButton.hidden = true;

    // Suppress the expected media error emitted while unloading the previous
    // source. Genuine failures are handled after the new source is attached.
    state.changingSource = true;
    window.clearTimeout(state.waitingTimer);
    state.waitingTimer = null;
    destroyEngines(state);
    state.index = index;
    state.source = nextSource;
    updateMirrorPill(state);
    preconnectBackupSources(state);
    state.networkRetried = false;
    state.mediaRetried = false;
    state.trackWarning = '';
    state.video.pause();
    state.video.removeAttribute('src');
    state.video.load();
    state.sourceSelect.value = String(index);
    state.shakaAudioTracks = [];
    state.shakaVideoTracks = [];
    state.shakaTextTracks = [];
    state.shakaChapters = [];
    state.chapterRefreshId = (state.chapterRefreshId || 0) + 1;
    state.chapterSelect.innerHTML = '';
    state.chapterSelect.hidden = true;
    if (nextSource.type === 'mkv' || nextSource.type === 'dash') {
      state.video.querySelectorAll('track').forEach(function (track) { track.remove(); });
      state.audioSelect.innerHTML = '';
      state.videoSelect.innerHTML = '';
      state.audioSelect.hidden = true;
      state.videoSelect.hidden = true;
      state.subtitleSelect.innerHTML = '';
      state.subtitleSelect.hidden = true;
    } else {
      rebuildSubtitleMenu(state, nextSource);
      state.audioSelect.hidden = true;
      state.videoSelect.hidden = true;
    }
    setNotice(state, opts.automatic ? 'Backup selected. Restoring playback position…' : '', opts.automatic ? 'success' : '');
    setLoading(state, true);
    state.stage.dataset.sourceType = nextSource.type;

    try {
      await attachSource(state, nextSource, token);
      if (state.closed || token !== state.loadToken) return;
      state.changingSource = false;

      const restore = function () {
        if (state.closed || token !== state.loadToken) return;
        if (resumeAt > 0 && Number.isFinite(state.video.duration)) {
          state.video.currentTime = Math.min(resumeAt, Math.max(0, state.video.duration - 0.25));
        }
        setLoading(state, false);
        updateTime(state);
      };
      if (state.video.readyState >= 1) restore();
      else state.video.addEventListener('loadedmetadata', restore, { once: true });

      state.video.play().catch(function () {
        setLoading(state, false);
        state.centerPlay.hidden = false;
        setNotice(state, 'Ready to play. Tap Play to start the stream.', 'success');
      });
    } catch (error) {
      if (state.closed || token !== state.loadToken) return;
      state.changingSource = false;
      setLoading(state, false);
      if (opts.automatic) {
        state.failedSources.add(index);
        const backupIndex = findBackup(state, index);
        if (backupIndex >= 0) {
          await startSource(state, backupIndex, { resumeAt: resumeAt, automatic: true });
          return;
        }
      }
      const detail = nextSource.type === 'mkv'
        ? 'This MKV could not be played in this browser. Its codecs may be unsupported (DTS, DTS-HD and TrueHD are not supported by the direct MKV path), or the file may lack Cues, byte-range access or CORS. A compatible HLS rendition may be required.'
        : (error.message || 'The stream could not be loaded.');
      showFatalError(state, detail);
    }
  }

  function buildPlayerMarkup() {
    return [
      '<div class="xlp-player" tabindex="0" aria-label="Xloop video player">',
        '<div class="xlp-stage">',
          '<video class="xlp-video" playsinline preload="metadata" disablepictureinpicture></video>',
          '<div class="xlp-title-overlay" data-player-title></div>',
          '<div class="xlp-mirror-pill" data-mirror-pill role="status" aria-live="polite" hidden></div>',
          '<div class="xlp-loading" aria-live="polite"><span class="xlp-spinner"></span><span>Preparing stream…</span></div>',
          '<div class="xlp-notice" role="status" aria-live="polite" hidden></div>',
          '<button class="xlp-retry" data-retry type="button" hidden>Retry stream</button>',
          '<button class="xlp-center-play" type="button" aria-label="Play">▶</button>',
          '<div class="xlp-gesture-hud" data-gesture-hud aria-live="polite" hidden><span class="xlp-gesture-icon" data-gesture-icon>☼</span><span class="xlp-gesture-label" data-gesture-label>Brightness</span><span class="xlp-gesture-meter"><i data-gesture-meter></i></span><b data-gesture-value>100%</b></div>',
          '<div class="xlp-skip-flash" data-skip-flash aria-live="polite" hidden></div>',
          '<div class="xlp-controls">',
            '<input class="xlp-seek" data-seek type="range" min="0" max="0" value="0" step="0.1" aria-label="Seek video">',
            '<div class="xlp-buffered"><span></span></div>',
            '<div class="xlp-control-row">',
              '<div class="xlp-control-group">',
                '<button class="xlp-control xlp-play" data-play type="button" aria-label="Play">▶</button>',
                '<button class="xlp-control xlp-skip" data-rewind type="button" aria-label="Back 10 seconds"><span class="xlp-skip-glyph" aria-hidden="true">↶</span><small>10</small></button>',
                '<button class="xlp-control xlp-skip" data-forward type="button" aria-label="Forward 10 seconds"><span class="xlp-skip-glyph" aria-hidden="true">↷</span><small>10</small></button>',
                '<button class="xlp-control" data-mute type="button" aria-label="Mute">⌁</button>',
                '<input class="xlp-volume" data-volume type="range" min="0" max="1" value="1" step="0.05" aria-label="Volume">',
                '<span class="xlp-time"><span data-current>0:00</span> / <span data-duration>0:00</span></span>',
              '</div>',
              '<div class="xlp-control-group xlp-control-right">',
                '<select class="xlp-select" data-source aria-label="Stream source"></select>',
                '<select class="xlp-select" data-audio aria-label="Audio track" hidden></select>',
                '<select class="xlp-select" data-video aria-label="Video track" hidden></select>',
                '<select class="xlp-select" data-subtitles aria-label="Subtitles" hidden></select>',
                '<select class="xlp-select" data-chapters aria-label="Chapters" hidden></select>',
                '<select class="xlp-select" data-speed aria-label="Playback speed">',
                  '<option value="0.75">0.75×</option><option value="1" selected>1×</option>',
                  '<option value="1.25">1.25×</option><option value="1.5">1.5×</option>',
                  '<option value="1.75">1.75×</option><option value="2">2×</option>',
                '</select>',
                '<button class="xlp-control" data-pip type="button" aria-label="Picture in picture">▣</button>',
                '<button class="xlp-control" data-fullscreen type="button" aria-label="Fullscreen">⛶</button>',
              '</div>',
            '</div>',
          '</div>',
        '</div>',
      '</div>'
    ].join('');
  }

  function attachControls(state) {
    const video = state.video;
    const clearWaitingTimer = function () {
      window.clearTimeout(state.waitingTimer);
      state.waitingTimer = null;
    };
    const scheduleWaitingRecovery = function () {
      if (state.closed || state.changingSource || video.paused || video.seeking || (video.currentTime || 0) < 0.5) return;
      if (state.waitingTimer) return;
      state.waitingTimer = window.setTimeout(function () {
        state.waitingTimer = null;
        if (state.closed || state.changingSource || video.paused || video.seeking) return;
        const backupIndex = findBackup(state, state.index);
        if (backupIndex >= 0) {
          failover(state, 'Playback buffer ran low. Switching to a pre-checked mirror…');
        } else {
          recoverStalledStream(state, 'Playback is still stalled. Reconnecting the verified source…');
        }
      }, 4800);
    };
    const togglePlay = function () {
      if (video.paused) {
        video.play().catch(function () { setNotice(state, 'Playback was blocked. Tap Play again.', 'error'); });
      } else {
        video.pause();
      }
    };

    state.playButton.addEventListener('click', togglePlay);
    state.centerPlay.addEventListener('click', togglePlay);
    const showSkipFeedback = function (amount) {
      if (!state.skipFlash) return;
      state.skipFlash.textContent = amount < 0 ? '↶ 10 seconds' : '10 seconds ↷';
      state.skipFlash.hidden = false;
      state.skipFlash.classList.remove('is-visible');
      void state.skipFlash.offsetWidth;
      state.skipFlash.classList.add('is-visible');
      window.clearTimeout(state.skipTimer);
      state.skipTimer = window.setTimeout(function () {
        if (state.skipFlash) {
          state.skipFlash.classList.remove('is-visible');
          state.skipFlash.hidden = true;
        }
      }, 650);
    };
    state.rewindButton.addEventListener('click', function () {
      video.currentTime = Math.max(0, (video.currentTime || 0) - 10);
      showSkipFeedback(-10);
    });
    state.forwardButton.addEventListener('click', function () {
      video.currentTime = Math.min(video.duration || Infinity, (video.currentTime || 0) + 10);
      showSkipFeedback(10);
    });
    video.addEventListener('click', togglePlay);
    video.addEventListener('play', function () { updatePlayButton(state); });
    video.addEventListener('pause', function () { updatePlayButton(state); });
    video.addEventListener('timeupdate', function () { updateTime(state); noteStreamProgress(state); });
    video.addEventListener('durationchange', function () { updateTime(state); });
    video.addEventListener('progress', function () { updateTime(state); state.lastProgressAt = Date.now(); });
    video.addEventListener('loadedmetadata', function () { updateTime(state); noteStreamProgress(state); });
    video.addEventListener('playing', function () {
      clearWaitingTimer();
      setLoading(state, false);
      setNotice(state, state.trackWarning || '', state.trackWarning ? 'error' : '');
      updatePlayButton(state);
      noteStreamProgress(state);
      if (state.retryButton) state.retryButton.hidden = true;
    });
    video.addEventListener('waiting', function () { setLoading(state, true); if (!state.lastProgressAt) state.lastProgressAt = Date.now(); scheduleWaitingRecovery(); });
    video.addEventListener('stalled', function () { setLoading(state, true); if (!state.lastProgressAt) state.lastProgressAt = Date.now(); scheduleWaitingRecovery(); });
    video.addEventListener('canplay', function () { clearWaitingTimer(); setLoading(state, false); noteStreamProgress(state); });
    video.addEventListener('error', function () {
      if (!state.closed && !state.changingSource && state.source && !state.failoverPending) {
        recoverStalledStream(state, 'This stream failed. Reconnecting or switching to a verified backup…');
      }
    });

    state.seek.addEventListener('input', function () {
      state.seeking = true;
      state.currentTime.textContent = formatTime(Number(state.seek.value));
    });
    state.seek.addEventListener('change', function () {
      if (Number.isFinite(video.duration)) video.currentTime = Number(state.seek.value);
      state.seeking = false;
      updateTime(state);
    });
    state.volume.addEventListener('input', function () {
      video.volume = Math.max(0, Math.min(1, Number(state.volume.value)));
      video.muted = video.volume === 0;
      state.muteButton.textContent = video.muted ? '×' : '⌁';
    });
    state.muteButton.addEventListener('click', function () {
      video.muted = !video.muted;
      state.muteButton.textContent = video.muted ? '×' : '⌁';
    });

    const showGestureHud = function (kind, value) {
      if (!state.gestureHud) return;
      const percent = Math.round(Math.max(0, Math.min(1, value)) * 100);
      state.gestureHud.dataset.kind = kind;
      state.gestureIcon.textContent = kind === 'brightness' ? '☼' : (percent === 0 ? '◌' : '◖');
      state.gestureLabel.textContent = kind === 'brightness' ? 'Brightness' : 'Volume';
      state.gestureValue.textContent = percent + '%';
      state.gestureMeter.style.width = percent + '%';
      state.gestureHud.hidden = false;
      state.gestureHud.classList.remove('is-visible');
      void state.gestureHud.offsetWidth;
      state.gestureHud.classList.add('is-visible');
      window.clearTimeout(state.hudTimer);
      state.hudTimer = window.setTimeout(function () {
        if (state.gestureHud) {
          state.gestureHud.classList.remove('is-visible');
          state.gestureHud.hidden = true;
        }
      }, 900);
    };
    const gestureStart = function (event) {
      if (event.pointerType !== 'touch' || !event.isPrimary) return;
      const rect = state.stage.getBoundingClientRect();
      if (!rect.width || event.clientY > rect.bottom - 105) return;
      state.gesture = {
        id: event.pointerId,
        kind: event.clientX < rect.left + rect.width / 2 ? 'brightness' : 'volume',
        startY: event.clientY,
        startValue: event.clientX < rect.left + rect.width / 2
          ? state.brightness : (video.muted ? 0 : video.volume),
        moved: false
      };
    };
    const gestureMove = function (event) {
      const gesture = state.gesture;
      if (!gesture || gesture.id !== event.pointerId) return;
      const delta = (gesture.startY - event.clientY) / Math.max(180, state.stage.clientHeight);
      if (Math.abs(delta) < 0.025 && !gesture.moved) return;
      gesture.moved = true;
      const value = Math.max(0, Math.min(1, gesture.startValue + delta));
      if (gesture.kind === 'brightness') {
        state.brightness = value;
        video.style.filter = 'brightness(' + (0.55 + value * 0.9).toFixed(2) + ')';
      } else {
        video.volume = value;
        video.muted = value === 0;
        state.volume.value = String(value);
        state.muteButton.textContent = video.muted ? '×' : '⌁';
      }
      showGestureHud(gesture.kind, value);
      event.preventDefault();
    };
    const gestureEnd = function (event) {
      if (state.gesture && state.gesture.id === event.pointerId) state.gesture = null;
    };
    state.stage.addEventListener('pointerdown', gestureStart, { passive: true });
    state.stage.addEventListener('pointermove', gestureMove, { passive: false });
    state.stage.addEventListener('pointerup', gestureEnd);
    state.stage.addEventListener('pointercancel', gestureEnd);
    state.speedSelect.addEventListener('change', function () {
      video.playbackRate = Number(state.speedSelect.value) || 1;
    });
    state.sourceSelect.addEventListener('change', function () {
      const nextIndex = Number(state.sourceSelect.value);
      if (!Number.isInteger(nextIndex) || !state.sources[nextIndex] || nextIndex === state.index) return;
      const currentTime = video.currentTime || 0;
      const playing = !video.paused;
      startSource(state, nextIndex, {
        resumeAt: isCompatibleFailover(state.source, state.sources[nextIndex]) ? currentTime : 0,
        automatic: false
      }).then(function () {
        if (playing) video.play().catch(function () {});
      });
    });
    state.subtitleSelect.addEventListener('change', function () {
      const selected = Number(state.subtitleSelect.value);
      if (state.shaka) {
        const track = selected >= 0 ? state.shakaTextTracks[selected] : null;
        state.shaka.selectTextTrack(track || null);
        return;
      }
      Array.from(video.textTracks || []).forEach(function (track, index) {
        track.mode = selected >= 0 && index === selected ? 'showing' : 'disabled';
      });
    });
    state.audioSelect.addEventListener('change', function () {
      if (!state.shaka) return;
      const track = state.shakaAudioTracks[Number(state.audioSelect.value)];
      if (track) state.shaka.selectAudioTrack(track, 2);
    });
    state.videoSelect.addEventListener('change', function () {
      if (!state.shaka) return;
      if (state.videoSelect.value === 'auto') {
        state.shaka.configure({ abr: { enabled: true } });
        return;
      }
      const track = state.shakaVideoTracks[Number(state.videoSelect.value)];
      if (!track) return;
      state.shaka.configure({ abr: { enabled: false } });
      state.shaka.selectVideoTrack(track, true, 2);
    });
    state.chapterSelect.addEventListener('change', function () {
      const index = Number(state.chapterSelect.value);
      const chapter = state.shakaChapters && state.shakaChapters[index];
      if (!chapter) return;
      video.currentTime = chapter.startTime;
      if (video.paused) video.play().catch(function () {});
    });
    state.pipButton.addEventListener('click', function () {
      if (document.pictureInPictureElement) {
        document.exitPictureInPicture().catch(function () {});
      } else if (video.requestPictureInPicture) {
        video.requestPictureInPicture().catch(function () {});
      }
    });
    state.fullscreenButton.addEventListener('click', function () {
      const target = state.stage;
      if (document.fullscreenElement) document.exitFullscreen().catch(function () {});
      else if (target.requestFullscreen) target.requestFullscreen().catch(function () {});
    });

    state.retryButton.addEventListener('click', function () {
      if (state.closed || !state.source) return;
      state.failedSources.delete(state.index);
      state.recoveryAttempts = 0;
      state.recoveryPending = false;
      state.retryButton.hidden = true;
      const resumeAt = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      startSource(state, state.index, { resumeAt: resumeAt, automatic: true });
    });

    state.container.addEventListener('keydown', function (event) {
      if (event.target && /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(event.target.tagName)) return;
      if (event.key === ' ' || event.key === 'k') {
        event.preventDefault();
        togglePlay();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        video.currentTime = Math.max(0, (video.currentTime || 0) - 10);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        video.currentTime = Math.min(video.duration || Infinity, (video.currentTime || 0) + 10);
      } else if (event.key.toLowerCase() === 'm') {
        video.muted = !video.muted;
      } else if (event.key.toLowerCase() === 'f') {
        state.fullscreenButton.click();
      }
    });
  }

  function close() {
    if (!activePlayer) return;
    const state = activePlayer;
    activePlayer = null;
    state.closed = true;
    state.loadToken += 1;
    stopRecoveryWatchdog(state);
    window.clearTimeout(state.waitingTimer);
    (state.preconnectNodes || []).forEach(node => { try { node.remove(); } catch (_) {} });
    state.preconnectNodes = [];
    window.clearTimeout(state.hudTimer);
    window.clearTimeout(state.skipTimer);
    destroyEngines(state);
    try {
      state.video.pause();
      state.video.removeAttribute('src');
      state.video.querySelectorAll('track').forEach(function (track) { track.remove(); });
      state.video.load();
    } catch (_) {}
    if (state.modal) {
      state.modal.style.display = 'none';
      state.modal.setAttribute('aria-hidden', 'true');
    }
    if (document.body) document.body.style.overflow = state.previousOverflow || '';
    if (state.wrap) state.wrap.innerHTML = '';
  }

  function open(config) {
    const options = config || {};
    const modal = document.getElementById('watchPlayerModal');
    const wrap = document.getElementById('playerWrap');
    const title = document.getElementById('wpPlayerTitle');
    const sources = normalizeSources(options.sources);
    if (!modal || !wrap || !sources.length) return false;

    close();
    if (title) title.textContent = String(options.title || 'Now playing').slice(0, 160);
    wrap.innerHTML = buildPlayerMarkup();
    modal.style.display = 'flex';
    modal.setAttribute('aria-hidden', 'false');

    const container = wrap.querySelector('.xlp-player');
    const state = {
      modal: modal,
      wrap: wrap,
      container: container,
      stage: wrap.querySelector('.xlp-stage'),
      video: wrap.querySelector('.xlp-video'),
      loading: wrap.querySelector('.xlp-loading'),
      notice: wrap.querySelector('.xlp-notice'),
      centerPlay: wrap.querySelector('.xlp-center-play'),
      titleOverlay: wrap.querySelector('[data-player-title]'),
      mirrorPill: wrap.querySelector('[data-mirror-pill]'),
      playButton: wrap.querySelector('[data-play]'),
      rewindButton: wrap.querySelector('[data-rewind]'),
      forwardButton: wrap.querySelector('[data-forward]'),
      seek: wrap.querySelector('[data-seek]'),
      buffered: wrap.querySelector('.xlp-buffered span'),
      currentTime: wrap.querySelector('[data-current]'),
      duration: wrap.querySelector('[data-duration]'),
      volume: wrap.querySelector('[data-volume]'),
      muteButton: wrap.querySelector('[data-mute]'),
      speedSelect: wrap.querySelector('[data-speed]'),
      sourceSelect: wrap.querySelector('[data-source]'),
      subtitleSelect: wrap.querySelector('[data-subtitles]'),
      audioSelect: wrap.querySelector('[data-audio]'),
      videoSelect: wrap.querySelector('[data-video]'),
      shakaAudioTracks: [],
      shakaVideoTracks: [],
      shakaTextTracks: [],
      shakaChapters: [],
      chapterRefreshId: 0,
      chapterSelect: wrap.querySelector('[data-chapters]'),
      trackWarning: '',
      pipButton: wrap.querySelector('[data-pip]'),
      fullscreenButton: wrap.querySelector('[data-fullscreen]'),
      sources: sources,
      index: -1,
      source: null,
      hls: null,
      shaka: null,
      loadToken: 0,
      failedSources: new Set(),
      failoverPending: false,
      networkRetried: false,
      mediaRetried: false,
      recoveryAttempts: 0,
      recoveryPending: false,
      watchdogTimer: null,
      lastProgressAt: Date.now(),
      lastMediaTime: 0,
      retryButton: wrap.querySelector('[data-retry]'),
      seeking: false,
      closed: false,
      changingSource: false,
      previousOverflow: document.body ? document.body.style.overflow : '',
      waitingTimer: null,
      preconnectNodes: [],
      preconnectedOrigins: new Set()
    };
    activePlayer = state;
    if (state.titleOverlay) state.titleOverlay.textContent = String(options.title || 'Now playing').slice(0, 160);
    updateMirrorPill(state);
    preconnectBackupSources(state);

    state.video.controls = false;
    state.video.poster = String(options.poster || '');
    state.video.setAttribute('playsinline', '');
    state.video.setAttribute('preload', 'metadata');
    if (state.video.poster) state.video.setAttribute('poster', state.video.poster);

    sources.forEach(function (source, index) {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = source.label + (source.quality ? ' · ' + source.quality : '');
      state.sourceSelect.appendChild(option);
    });
    state.sourceSelect.hidden = sources.length < 2;
    document.body.style.overflow = 'hidden';

    attachControls(state);
    startRecoveryWatchdog(state);
    updatePlayButton(state);
    const closeButton = document.getElementById('closePlayerBtn');
    if (closeButton) closeButton.focus({ preventScroll: true });

    if (options.autoplay === false) {
      state.video.poster = String(options.poster || '');
      setLoading(state, false);
      setNotice(state, 'Ready to play. Tap Play to start.', 'success');
      state.index = 0;
      state.source = sources[0];
      state.sourceSelect.value = '0';
      rebuildSubtitleMenu(state, sources[0]);
      return attachSource(state, sources[0], ++state.loadToken).then(function () { return true; });
    }
    startSource(state, 0, { automatic: false });
    return true;
  }

  return {
    open: open,
    close: close,
    normalizeSources: normalizeSources,
    normalizeResolvedSources: normalizeResolvedSources,
    normalizeResolvedSourceResults: normalizeResolvedSourceResults,
    inferType: inferType,
    isCompatibleFailover: isCompatibleFailover,
    formatTime: formatTime
  };
});