(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.XloopPlayer = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const HLS_SCRIPT = 'https://cdn.jsdelivr.net/npm/hls.js@1.7.5/dist/hls.min.js';
  const SHAKA_SCRIPT = 'https://cdn.jsdelivr.net/npm/shaka-player@5.4.0/dist/shaka-player.experimental.js';
  const scriptLoads = new Map();
  let activePlayer = null;

  function inferType(url, suppliedType) {
    const explicit = String(suppliedType || '').toLowerCase().trim();
    if (['mp4', 'webm', 'mkv', 'hls', 'dash'].includes(explicit)) return explicit;
    const pathname = String(url || '').split(/[?#]/, 1)[0].toLowerCase();
    if (pathname.endsWith('.m3u8')) return 'hls';
    if (pathname.endsWith('.mpd')) return 'dash';
    if (pathname.endsWith('.webm')) return 'webm';
    if (pathname.endsWith('.mkv')) return 'mkv';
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
        durationSeconds: Number.isFinite(Number(raw.durationSeconds)) && Number(raw.durationSeconds) > 0
          ? Number(raw.durationSeconds) : null,
        audioInfo: String(raw.audioInfo || '').slice(0, 160),
        videoInfo: String(raw.videoInfo || '').slice(0, 120),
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
    if (mime === 'video/x-matroska' || mime === 'application/x-matroska') return 'mkv';
    if (/^(?:video\/x-msvideo|video\/mpeg|video\/mp2t|application\/ogg)$/i.test(mime)) return '';

    const fileValue = String(item && (item.filename || item.resolvedUrl || item.url) || '');
    let pathname = fileValue;
    try { pathname = new URL(fileValue).pathname; } catch (_) {}
    pathname = pathname.split(/[?#]/, 1)[0].toLowerCase();
    if (/\.(?:mp4|m4v|mov)$/.test(pathname)) return 'mp4';
    if (pathname.endsWith('.webm')) return 'webm';
    if (pathname.endsWith('.mkv')) return 'mkv';
    return '';
  }

  function normalizeResolvedSources(payload, originalUrl) {
    if (!payload || payload.verified !== true) return [];
    const entries = [payload].concat(Array.isArray(payload.mirrors) ? payload.mirrors : []);
    const first = entries[0];
    const firstType = resolvedMediaType(first);
    const firstFilename = String(first && first.filename || '').trim().toLowerCase();
    const firstLength = Number(first && first.contentLength) || 0;
    const continuityId = firstFilename && firstLength > 0
      ? 'resolver-' + hashSourceIdentity(originalUrl || first.resolvedUrl || firstFilename)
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
      return {
        id: String(entry.option || entry.optionLabel || ('resolved-' + (index + 1))).slice(0, 64),
        label: String(entry.optionLabel || entry.server || entry.host || ('Verified source ' + (index + 1))).slice(0, 64),
        url: parsed.href,
        type,
        quality: String(entry.quality || '').slice(0, 24),
        language: String(entry.language || '').slice(0, 32),
        continuityId: sameFile ? continuityId : '',
        durationSeconds: null,
        subtitles: []
      };
    }).filter(Boolean);

    return normalizeSources(sources);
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

  function setTrackStatus(state, message) {
    if (!state || !state.trackStatus) return;
    state.trackStatus.textContent = message || '';
    state.trackStatus.hidden = !message;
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

  function resetSelect(select, placeholder, includeOff) {
    if (!select) return;
    select.innerHTML = '';
    if (includeOff) {
      const option = document.createElement('option');
      option.value = '-1';
      option.textContent = placeholder;
      select.appendChild(option);
    }
    select.hidden = true;
  }

  function describeAudioTrack(track, index) {
    const parts = [
      track.label,
      track.language,
      track.channelsCount ? String(track.channelsCount) + ' ch' : '',
      track.codecs || track.codec || ''
    ].filter(Boolean);
    return (parts.join(' · ') || ('Audio ' + (index + 1))).slice(0, 100);
  }

  function describeVideoTrack(track, index) {
    const resolution = track.height ? String(track.height) + 'p' : (track.width && track.height ? track.width + '×' + track.height : '');
    const parts = [
      track.label,
      resolution,
      track.frameRate ? String(Math.round(track.frameRate * 10) / 10) + ' fps' : '',
      track.hdr || '',
      track.codecs || ''
    ].filter(Boolean);
    return (parts.join(' · ') || ('Video ' + (index + 1))).slice(0, 100);
  }

  function describeTextTrack(track, index) {
    const parts = [
      track.label,
      track.language,
      track.kind,
      track.forced ? 'Forced' : ''
    ].filter(Boolean);
    return (parts.join(' · ') || ('Subtitle ' + (index + 1))).slice(0, 100);
  }

  async function syncShakaTrackMenus(state, token) {
    const player = state && state.shaka;
    if (!player || state.closed || token !== state.loadToken) return;
    const refreshId = (state.trackMenuRefreshId || 0) + 1;
    state.trackMenuRefreshId = refreshId;

    state.shakaAudioTracks = (player.getAudioTracks ? player.getAudioTracks() : []) || [];
    state.shakaVideoTracks = (player.getVideoTracks ? player.getVideoTracks() : []) || [];
    state.shakaTextTracks = ((player.getTextTracks ? player.getTextTracks() : []) || [])
      .filter(track => track && track.kind !== 'chapters' && track.kind !== 'metadata');
    const nativeTextTracks = Array.from(state.video.textTracks || []);
    state.subtitleChoices = [
      ...state.shakaTextTracks.map(track => ({ engine: 'shaka', track })),
      ...nativeTextTracks.map((track, index) => ({ engine: 'native', track, index }))
    ];

    const trackWarnings = [];
    if (state.source && state.source.type === 'mkv') {
      if (/DTS|TRUEHD/i.test(state.source.audioInfo || '')) {
        trackWarnings.push(state.shakaAudioTracks.length
          ? 'Release metadata indicates DTS/TrueHD; playback depends on the browser decoder. If there is no sound, this audio needs AAC/Opus conversion.'
          : 'DTS/DTS-HD/TrueHD audio is not browser-compatible here. A server-side AAC/Opus conversion is required.');
      } else if (!state.shakaAudioTracks.length) {
        trackWarnings.push('No browser-compatible audio track was detected. DTS/DTS-HD/TrueHD tracks need AAC/Opus conversion.');
      }
      if (!state.subtitleChoices.length) {
        trackWarnings.push('No browser-readable text subtitles were detected. PGS/VobSub image subtitles need conversion to SRT/WebVTT or burn-in.');
      }
    }
    setTrackStatus(state, trackWarnings.join(' '));

    resetSelect(state.audioSelect, 'Audio', false);
    state.shakaAudioTracks.forEach((track, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = describeAudioTrack(track, index);
      if (track.active) option.selected = true;
      state.audioSelect.appendChild(option);
    });
    state.audioSelect.hidden = !state.shakaAudioTracks.length;
    if (state.shakaAudioTracks.length && !state.shakaAudioTracks.some(track => track.active)) {
      state.audioSelect.value = '0';
    }

    resetSelect(state.videoSelect, 'Video', false);
    state.shakaVideoTracks.forEach((track, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = describeVideoTrack(track, index);
      if (track.active) option.selected = true;
      state.videoSelect.appendChild(option);
    });
    state.videoSelect.hidden = state.shakaVideoTracks.length < 2;
    if (state.shakaVideoTracks.length && !state.shakaVideoTracks.some(track => track.active)) {
      state.videoSelect.value = '0';
    }

    resetSelect(state.subtitleSelect, 'Subtitles off', true);
    state.subtitleChoices.forEach((choice, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = choice.engine === 'shaka'
        ? describeTextTrack(choice.track, index)
        : describeTextTrack(choice.track, index) + ' · External';
      if ((choice.engine === 'shaka' && choice.track.active) ||
          (choice.engine === 'native' && choice.track.mode === 'showing')) option.selected = true;
      state.subtitleSelect.appendChild(option);
    });
    state.subtitleSelect.hidden = !state.subtitleChoices.length;
    const activeTextIndex = state.subtitleChoices.findIndex(choice =>
      (choice.engine === 'shaka' && choice.track.active) ||
      (choice.engine === 'native' && choice.track.mode === 'showing')
    );
    state.subtitleSelect.value = activeTextIndex >= 0 ? String(activeTextIndex) : '-1';

    const chapterTracks = (player.getChaptersTracks ? player.getChaptersTracks() : []) || [];
    const chapterItems = [];
    for (const chapterTrack of chapterTracks) {
      if (state.closed || token !== state.loadToken || state.trackMenuRefreshId !== refreshId) return;
      const language = String(chapterTrack.language || 'und');
      let chapters = [];
      try {
        chapters = await player.getChaptersAsync(language);
      } catch (_) {}
      chapters.forEach(chapter => {
        chapterItems.push({
          title: String(chapter.title || 'Chapter'),
          startTime: Math.max(0, Number(chapter.startTime) || 0),
          language
        });
      });
    }
    if (state.closed || token !== state.loadToken || state.trackMenuRefreshId !== refreshId) return;

    state.shakaChapters = chapterItems;
    resetSelect(state.chapterSelect, 'Chapters', true);
    chapterItems.forEach((chapter, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = formatTime(chapter.startTime) + ' · ' +
        (chapter.language && chapter.language !== 'und' ? chapter.language + ' · ' : '') +
        chapter.title;
      state.chapterSelect.appendChild(option);
    });
    state.chapterSelect.hidden = !chapterItems.length;
  }

  function showFatalError(state, message) {
    setLoading(state, false);
    setNotice(state, message || 'This stream could not be played.', 'error');
    state.centerPlay.hidden = true;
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
          failover(state, 'The HLS stream failed. Trying a compatible backup…');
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
        throw new Error('This browser does not support the required MediaSource playback engine.');
      }
      const player = new shaka.Player(video);
      state.shaka = player;
      player.addEventListener('error', function () {
        if (!state.closed && token === state.loadToken) {
          const reason = source.type === 'mkv'
            ? 'MKV playback failed. Check byte-range/CORS access and Matroska Cues. DTS/TrueHD audio or PGS/VobSub subtitles may need server conversion.'
            : 'The DASH stream failed. Trying a compatible backup…';
          failover(state, reason);
        }
      });
      player.addEventListener('trackschanged', function () { syncShakaTrackMenus(state, token); });
      player.addEventListener('audiotrackschanged', function () { syncShakaTrackMenus(state, token); });
      player.addEventListener('textchanged', function () { syncShakaTrackMenus(state, token); });
      player.addEventListener('variantchanged', function () { syncShakaTrackMenus(state, token); });
      try {
        await player.load(source.url, null, source.type === 'mkv' ? 'video/x-matroska' : undefined);
      } catch (error) {
        if (source.type !== 'mkv') throw error;
        const audioHint = /DTS|TRUEHD/i.test(source.audioInfo || '')
          ? ' This release is tagged DTS/TrueHD; a server-side AAC/Opus audio conversion is required for broad browser support.'
          : ' DTS/DTS-HD/TrueHD may still require server-side AAC/Opus conversion.';
        throw new Error('This MKV could not be direct-played. It needs a Matroska Cues index, HTTP byte-range and CORS access, and browser-supported video/audio codecs.' + audioHint);
      }
      // Track menus are populated in parallel; chapter metadata must not delay
      // the first video frame on large MKV files.
      syncShakaTrackMenus(state, token);
      if (source.type === 'mkv') {
        const audioTracks = player.getAudioTracks ? player.getAudioTracks() : [];
        const textTracks = player.getTextTracks ? player.getTextTracks() : [];
        if (!audioTracks.length) {
          setNotice(state, 'No browser-compatible audio track was detected. DTS/DTS-HD/TrueHD usually needs server-side AAC/Opus conversion.', 'error');
        } else if (!textTracks.length) {
          setNotice(state, 'No browser-compatible embedded text subtitles were detected. PGS/VobSub image subtitles need conversion or an external text subtitle.', 'success');
        }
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
      (previousSource && isCompatibleFailover(previousSource, nextSource));
    const resumeAt = canResume ? Math.max(0, Number(opts.resumeAt) || 0) : 0;
    const token = ++state.loadToken;

    // Suppress the expected media error emitted while unloading the previous
    // source. Genuine failures are handled after the new source is attached.
    state.changingSource = true;
    destroyEngines(state);
    state.index = index;
    state.source = nextSource;
    state.networkRetried = false;
    state.mediaRetried = false;
    state.video.pause();
    state.video.removeAttribute('src');
    state.video.load();
    state.sourceSelect.value = String(index);
    rebuildSubtitleMenu(state, nextSource);
    state.shakaAudioTracks = [];
    state.shakaVideoTracks = [];
    state.shakaTextTracks = [];
    state.subtitleChoices = [];
    state.shakaChapters = [];
    resetSelect(state.audioSelect, 'Audio', false);
    resetSelect(state.videoSelect, 'Video', false);
    resetSelect(state.chapterSelect, 'Chapters', true);
    state.audioSelect.hidden = true;
    state.videoSelect.hidden = true;
    state.chapterSelect.hidden = true;
    setTrackStatus(state, '');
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
      showFatalError(state, error.message || 'The stream could not be loaded.');
    }
  }

  function buildPlayerMarkup() {
    return [
      '<div class="xlp-player" tabindex="0" aria-label="Xloop video player">',
        '<div class="xlp-stage">',
          '<video class="xlp-video" playsinline preload="metadata" disablepictureinpicture></video>',
          '<div class="xlp-loading" aria-live="polite"><span class="xlp-spinner"></span><span>Preparing stream…</span></div>',
          '<div class="xlp-notice" role="status" aria-live="polite" hidden></div>',
          '<div class="xlp-track-status" data-track-status role="status" aria-live="polite" hidden></div>',
          '<button class="xlp-center-play" type="button" aria-label="Play">▶</button>',
          '<div class="xlp-controls">',
            '<input class="xlp-seek" data-seek type="range" min="0" max="0" value="0" step="0.1" aria-label="Seek video">',
            '<div class="xlp-buffered"><span></span></div>',
            '<div class="xlp-control-row">',
              '<div class="xlp-control-group">',
                '<button class="xlp-control xlp-play" data-play type="button" aria-label="Play">▶</button>',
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
    const togglePlay = function () {
      if (video.paused) {
        video.play().catch(function () { setNotice(state, 'Playback was blocked. Tap Play again.', 'error'); });
      } else {
        video.pause();
      }
    };

    state.playButton.addEventListener('click', togglePlay);
    state.centerPlay.addEventListener('click', togglePlay);
    video.addEventListener('click', togglePlay);
    video.addEventListener('play', function () { updatePlayButton(state); });
    video.addEventListener('pause', function () { updatePlayButton(state); });
    video.addEventListener('timeupdate', function () { updateTime(state); });
    video.addEventListener('durationchange', function () { updateTime(state); });
    video.addEventListener('progress', function () { updateTime(state); });
    video.addEventListener('loadedmetadata', function () { updateTime(state); });
    video.addEventListener('playing', function () {
      setLoading(state, false);
      setNotice(state, '', '');
      updatePlayButton(state);
    });
    video.addEventListener('waiting', function () { setLoading(state, true); });
    video.addEventListener('stalled', function () { setLoading(state, true); });
    video.addEventListener('canplay', function () { setLoading(state, false); });
    video.addEventListener('error', function () {
      if (!state.closed && !state.changingSource && state.source && !state.failoverPending) {
        failover(state, 'This stream is unavailable. No compatible backup source could be selected.');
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
    state.audioSelect.addEventListener('change', function () {
      const selected = Number(state.audioSelect.value);
      const track = state.shakaAudioTracks && state.shakaAudioTracks[selected];
      if (state.shaka && track) state.shaka.selectAudioTrack(track);
    });
    state.videoSelect.addEventListener('change', function () {
      const selected = Number(state.videoSelect.value);
      const track = state.shakaVideoTracks && state.shakaVideoTracks[selected];
      if (state.shaka && track) state.shaka.selectVideoTrack(track, true);
    });
    state.subtitleSelect.addEventListener('change', function () {
      const selected = Number(state.subtitleSelect.value);
      if (state.shaka) {
        Array.from(video.textTracks || []).forEach(track => { track.mode = 'disabled'; });
        const choice = selected >= 0 && state.subtitleChoices
          ? state.subtitleChoices[selected] : null;
        if (choice && choice.engine === 'shaka') {
          state.shaka.selectTextTrack(choice.track);
        } else {
          state.shaka.selectTextTrack(null);
          if (choice && choice.engine === 'native' && choice.track) choice.track.mode = 'showing';
        }
        return;
      }
      Array.from(video.textTracks || []).forEach(function (track, index) {
        track.mode = selected >= 0 && index === selected ? 'showing' : 'disabled';
      });
    });
    state.chapterSelect.addEventListener('change', function () {
      const selected = Number(state.chapterSelect.value);
      const chapter = state.shakaChapters && state.shakaChapters[selected];
      if (chapter) video.currentTime = chapter.startTime;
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
      trackStatus: wrap.querySelector('[data-track-status]'),
      centerPlay: wrap.querySelector('.xlp-center-play'),
      playButton: wrap.querySelector('[data-play]'),
      seek: wrap.querySelector('[data-seek]'),
      buffered: wrap.querySelector('.xlp-buffered span'),
      currentTime: wrap.querySelector('[data-current]'),
      duration: wrap.querySelector('[data-duration]'),
      volume: wrap.querySelector('[data-volume]'),
      muteButton: wrap.querySelector('[data-mute]'),
      speedSelect: wrap.querySelector('[data-speed]'),
      sourceSelect: wrap.querySelector('[data-source]'),
      audioSelect: wrap.querySelector('[data-audio]'),
      videoSelect: wrap.querySelector('[data-video]'),
      subtitleSelect: wrap.querySelector('[data-subtitles]'),
      chapterSelect: wrap.querySelector('[data-chapters]'),
      shakaAudioTracks: [],
      shakaVideoTracks: [],
      shakaTextTracks: [],
      subtitleChoices: [],
      shakaChapters: [],
      trackMenuRefreshId: 0,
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
      seeking: false,
      closed: false,
      changingSource: false,
      previousOverflow: document.body ? document.body.style.overflow : ''
    };
    activePlayer = state;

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
    inferType: inferType,
    isCompatibleFailover: isCompatibleFailover,
    formatTime: formatTime
  };
});