'use strict';

const PLAYBACK_TYPES = new Set(['mp4', 'webm', 'mkv', 'hls', 'dash']);

function inferPlaybackType(url) {
  let pathname = '';
  try { pathname = new URL(String(url || '')).pathname.toLowerCase(); } catch (_) {}
  if (pathname.endsWith('.m3u8')) return 'hls';
  if (pathname.endsWith('.mpd')) return 'dash';
  if (pathname.endsWith('.webm')) return 'webm';
  if (/\.(?:mkv|mka)$/.test(pathname)) return 'mkv';
  if (/\.(mp4|m4v|mov)$/.test(pathname)) return 'mp4';
  return '';
}

function normalizePlaybackSources(input) {
  if (input == null) return [];
  if (!Array.isArray(input)) throw new TypeError('Playback sources must be an array.');
  if (input.length > 12) throw new RangeError('A maximum of 12 playback sources is allowed.');

  return input.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new TypeError('Playback source ' + (index + 1) + ' must be an object.');
    }

    const url = String(raw.url || raw.src || '').trim();
    if (!url) return null;

    let parsed;
    try { parsed = new URL(url); } catch (_) {
      throw new TypeError('Playback source ' + (index + 1) + ' has an invalid URL.');
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw new TypeError('Playback source ' + (index + 1) + ' must use a credential-free HTTPS URL.');
    }
    if (url.length > 2048) throw new RangeError('Playback source URLs must be 2048 characters or fewer.');

    let type = String(raw.type || '').trim().toLowerCase();
    if (type === 'm3u8') type = 'hls';
    if (type === 'mpd') type = 'dash';
    if (type === 'm4v' || type === 'mov') type = 'mp4';
    if (type === 'matroska') type = 'mkv';
    if (!type) type = inferPlaybackType(parsed.href);
    if (!PLAYBACK_TYPES.has(type)) {
      throw new TypeError('Playback source ' + (index + 1) + ' must have type MP4, WebM, MKV, HLS or DASH.');
    }

    const rawDuration = raw.durationSeconds;
    const durationSeconds = rawDuration == null || rawDuration === ''
      ? null
      : Number(rawDuration);
    if (durationSeconds != null && (!Number.isFinite(durationSeconds) || durationSeconds <= 0)) {
      throw new TypeError('Playback source ' + (index + 1) + ' duration must be a positive number of seconds.');
    }

    const subtitles = (Array.isArray(raw.subtitles) ? raw.subtitles : []).slice(0, 12)
      .map((track, trackIndex) => {
        if (!track || typeof track !== 'object') return null;
        const subtitleUrl = String(track.url || '').trim();
        if (!subtitleUrl) return null;
        let subtitle;
        try { subtitle = new URL(subtitleUrl); } catch (_) {
          throw new TypeError('Subtitle ' + (trackIndex + 1) + ' for source ' + (index + 1) + ' has an invalid URL.');
        }
        if (subtitle.protocol !== 'https:' || subtitle.username || subtitle.password || subtitleUrl.length > 2048) {
          throw new TypeError('Subtitle URLs must be credential-free HTTPS URLs of 2048 characters or fewer.');
        }
        return {
          label: String(track.label || track.language || 'Subtitle').trim().slice(0, 48),
          language: String(track.language || 'und').trim().slice(0, 12),
          url: subtitle.href,
          default: track.default === true
        };
      }).filter(Boolean);

    return {
      id: String(raw.id || 'source-' + (index + 1)).slice(0, 64),
      label: String(raw.label || raw.quality || ('Source ' + (index + 1))).trim().slice(0, 64),
      url: parsed.href,
      type,
      quality: String(raw.quality || '').trim().slice(0, 24),
      language: String(raw.language || '').trim().slice(0, 32),
      continuityId: String(raw.continuityId || '').trim().slice(0, 96),
      durationSeconds,
      subtitles
    };
  }).filter(Boolean);
}

module.exports = { inferPlaybackType, normalizePlaybackSources };
