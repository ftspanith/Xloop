/**
 * public/js/cleaner-autopaste.js
 * Shared Filename Cleaner + Auto-Paste + Format Detection helper across XLOOP Admin Portal.
 */
(function (global) {
  'use strict';

  const HANDOFF_KEY = 'xloop_cleaner_handoff';
  const MAX_HANDOFF_AGE_MS = 10 * 60 * 1000;

  // Canonical format/codec/audio/HDR/source detection tables (aligned with utils/parser.js)
  const XloopFormats = {
    QUALITY_RE: /\b(8K|4320p|4K|UHD|2160p|2K|QHD|1440p|1080p|720p|576p|540p|480p|360p|240p|BD50|BD25|BDMV|HD|SD)\b/i,
    CODEC_RE:   /\b(VVC|H\.?266|x266|AV1|VP9|VP8|HEVC|H\.?265|x265|H265|AVC|H\.?264|x264|H264|MPEG[.\-_]?2|MPEG[.\-_]?4|Xvid|DivX|ProRes|Theora|VC[.\-_]?1|WMV|CineForm|DNxHR)\b/i,
    HDR_RE:     /\b(DOLBY[\s._-]?VISION|DOVI|DV|HDR10\+|HDR10P|HDR10|HDR|HLG|SDR)\b/i,
    AUDIO_RE:   /\b(TRUEHD[\s._-]*ATMOS|ATMOS|TRUEHD|DTS[:.\s_-]?X|DTS[.\s_-]?HD[.\s_-]?(?:MA|HRA|Master[\s._-]*Audio)?|DTS[.\s_-]?ES|DTS[.\s_-]?96[./_-]?24|DTS[.\s_-]?Express|DTS|E[.\s_-]?AC[.\s_-]?3(?:[.\s_-]*JOC)?|DDPA|DDP\+?|DD\+|DOLBY[.\s_-]*DIGITAL(?:[.\s_-]*PLUS|[\s._-]*EX)?|AC[.\s_-]?3|AC[.\s_-]?4|MPEG[.\s_-]?H|AURO[.\s_-]?3D|HE[.\s_-]?AAC(?:\s*v?2)?|AAC[.\s_-]?LC|AAC|FLAC|Opus|ALAC|LPCM|PCM|Vorbis|MP3|MP2|MLP|WMA(?:[\s._-]*(?:Pro|Lossless))?|DD(?=\d|[.\s_-]|$))\b/i,
    SOURCE_RE:  /\b(Blu[.\s_-]?Ray[\s._-]*REMUX|REMUX|Blu[.\s_-]?Ray|BluRay|BDRip|BRRip|BD[.\s_-]?(?:25|50)|BDMV|WEB[.\s_-]?DL|WEBDL|WEB[.\s_-]?RIP|WEBRip|HDTV|PDTV|SATRip|HDRip|DVDRip|DVDScr|DVD[.\s_-]?9|DVD[.\s_-]?5|DVD|HDCAM|CAMRip|CAM|HDTS|TS|TC|R5|VHSRip|PPV)\b/i,
    CHANNEL_RE: /(?<!\d)(11\.1\.8|9\.1\.8|9\.1\.6|9\.1\.4|7\.2\.4|7\.2\.2|7\.1\.8|7\.1\.6|7\.1\.4|7\.1\.2|5\.2\.4|5\.1\.6|5\.1\.4|5\.1\.2|3\.1\.2|7\.2|5\.2|7\.1|7\.0|6\.1|6\.0|5\.1|5\.0|4\.1|4\.0|3\.1|3\.0|2\.1|2\.0|1\.0)(?!\d)/i,
    BITDEPTH_RE:/\b(8|10|12|14|16)\s*-?\s*bit\b/i,
    BITRATE_RE: /\b(\d{2,5})\s*(?:kbps|kb\/s|kbit\/s)\b/i,
    FPS_RE:     /\b(60|120|144|240)\s*fps\b/i,

    normQuality(raw) {
      const s = String(raw || '').toUpperCase();
      if (/(?:4320P|7680X4320|\b8K\b)/.test(s)) return '8K';
      if (/(?:2160P|3840X2160|\b4K\b|\bUHD\b)/.test(s)) return '4K';
      if (/(?:1440P|2560X1440|\b2K\b|\bQHD\b)/.test(s)) return '1440p';
      if (/1080P|\bBD[._-]?(?:50|25)\b|\bBDMV\b/.test(s)) return '1080p';
      if (/720P/.test(s)) return '720p';
      if (/576P/.test(s)) return '576p';
      if (/540P/.test(s)) return '540p';
      if (/480P/.test(s)) return '480p';
      if (/360P/.test(s)) return '360p';
      if (/240P/.test(s)) return '240p';
      if (/\bSD\b/.test(s)) return 'SD';
      return 'HD';
    },

    normCodec(raw) {
      const s = String(raw || '').toUpperCase();
      if (/VVC|H\.?266|X266/.test(s)) return 'VVC';
      if (/\bAV1\b/.test(s)) return 'AV1';
      if (/\bVP9\b/.test(s)) return 'VP9';
      if (/\bVP8\b/.test(s)) return 'VP8';
      if (/HEVC|H\.?265|X265|H265/.test(s)) return 'HEVC';
      if (/AVC|H\.?264|X264|H264/.test(s)) return 'H.264';
      if (/PRORES/.test(s)) return 'ProRes';
      if (/VC[._-]?1/.test(s)) return 'VC-1';
      if (/MPEG[._-]?2/.test(s)) return 'MPEG-2';
      if (/MPEG[._-]?4/.test(s)) return 'MPEG-4';
      if (/XVID/.test(s)) return 'Xvid';
      if (/DIVX/.test(s)) return 'DivX';
      return 'Other';
    },

    normHDR(raw) {
      const s = String(raw || '').toUpperCase();
      const hasDV = /\bDOLBY[\s._-]*VISION\b|\bDOVI\b|(?:^|[.\s_\-+|(\[])DV(?=$|[.\s_\-+|)\]])/.test(s);
      const has10P = /HDR10\+|HDR10P/.test(s);
      const has10 = !has10P && /\bHDR10\b/.test(s);
      const hasHDR = !has10P && !has10 && /\bHDR\b/.test(s);
      if (hasDV && has10P) return 'Dolby Vision + HDR10+';
      if (hasDV && has10) return 'Dolby Vision + HDR10';
      if (hasDV && hasHDR) return 'Dolby Vision + HDR';
      if (hasDV) return 'Dolby Vision';
      if (has10P) return 'HDR10+';
      if (has10) return 'HDR10';
      if (hasHDR) return 'HDR';
      if (/\bHLG\b/.test(s)) return 'HLG';
      if (/\bSDR\b/.test(s)) return 'SDR';
      return null;
    },

    normAudio(raw) {
      const s = String(raw || '').toUpperCase();
      const hasDDPA = /\bDDP[.\s_-]*A(?:TMOS)?(?=\d|[.\s_\-+)]|$)/.test(s);
      const hasAtmos = hasDDPA || /ATMOS/.test(s);
      let codec = null;
      if (/TRUEHD/.test(s)) codec = 'TrueHD';
      else if (/DTS[:.\s_-]?X\b/.test(s)) codec = 'DTS:X';
      else if (/DTS[.\s_-]?HD[.\s_-]?(?:MA|MASTER)/.test(s)) codec = 'DTS-HD MA';
      else if (/DTS[.\s_-]?HD[.\s_-]?(?:HRA|HR)/.test(s)) codec = 'DTS-HD HRA';
      else if (/DTS[.\s_-]?HD/.test(s)) codec = 'DTS-HD';
      else if (/DTS[.\s_-]?ES/.test(s)) codec = 'DTS-ES';
      else if (/^DTS|\bDTS\b/.test(s)) codec = 'DTS';
      else if (/E[.\s_-]?AC[.\s_-]?3[.\s_-]*JOC|DDP[.\s_-]*JOC/.test(s)) codec = 'EAC3 JOC';
      else if (hasDDPA || /E[.\s_-]?AC[.\s_-]?3|DDP\+?|DD\+|DOLBY[.\s_-]*DIGITAL[.\s_-]*PLUS/.test(s)) codec = 'EAC3';
      else if (/\bAC[.\s_-]?3\b|\bDD(?=\d|[.\s_-]|$)|DOLBY[.\s_-]*DIGITAL/.test(s)) codec = 'DD';
      else if (/AC[.\s_-]?4/.test(s)) codec = 'AC4';
      else if (/HE[.\s_-]?AAC.*V?2/.test(s)) codec = 'HE-AAC v2';
      else if (/HE[.\s_-]?AAC/.test(s)) codec = 'HE-AAC';
      else if (/AAC[.\s_-]?LC/.test(s)) codec = 'AAC-LC';
      else if (/AAC/.test(s)) codec = 'AAC';
      else if (/FLAC/.test(s)) codec = 'FLAC';
      else if (/OPUS/.test(s)) codec = 'Opus';
      else if (/LPCM/.test(s)) codec = 'LPCM';
      else if (/PCM/.test(s)) codec = 'PCM';
      else if (/VORBIS/.test(s)) codec = 'Vorbis';
      else if (/MP3/.test(s)) codec = 'MP3';
      if (hasAtmos) return codec ? `${codec} Atmos` : 'Atmos';
      return codec;
    },

    normSource(raw) {
      const s = String(raw || '').toUpperCase().replace(/\.(MKV|MP4|AVI|MOV|TS|M2TS|ISO)$/i, '');
      const hasBD = /\b(?:BLU[.\s_-]?RAY|BLURAY|BDRIP|BRRIP|BD[ ._-]?(?:25|50)|BDMV)\b/.test(s);
      if (/\bREMUX\b/.test(s) && hasBD) return 'BluRay REMUX';
      if (/\bREMUX\b/.test(s)) return 'REMUX';
      if (hasBD) return 'BluRay';
      if (/\bWEB[.\s_-]?DL\b|\bWEBDL\b/.test(s)) return 'WEB-DL';
      if (/\bWEB[.\s_-]?RIP\b|\bWEBRIP\b/.test(s)) return 'WEBRip';
      if (/\bHDTV\b/.test(s)) return 'HDTV';
      if (/\bHDRIP\b|\bHD[.\s_-]?RIP\b/.test(s)) return 'HDRip';
      if (/\bDVD[.\s_-]?9\b/.test(s)) return 'DVD9';
      if (/\bDVD[.\s_-]?5\b/.test(s)) return 'DVD5';
      if (/\bDVDRIP\b|\bDVD\b/.test(s)) return 'DVD';
      if (/\b(?:HDCAM|CAMRIP|CAM)\b/.test(s)) return 'CAM';
      return null;
    },

    detectHost(url) {
      const u = String(url || '').toLowerCase();
      if (/(?:^|[/.])(gdtot|extralink|neolinks|gtlinks|gplinks|softurl|urllinkshort|arolinks|vplink|anyshorturl|minifyurls|shrinkme|ouo|droplink)\./.test(u)) return 'Shortlink';
      if (/gdflix|gdlink/.test(u)) return 'GDFlix';
      if (/hubcloud|drivehub/.test(u)) return 'HubCloud';
      if (/tmbcloud/.test(u)) return 'TMBCloud';
      if (/filepress|fpgo/.test(u)) return 'FilePress';
      if (/dtflix|dotflix/.test(u)) return 'DTFlix';
      if (/drivenext/.test(u)) return 'DriveNext';
      if (/appdrive/.test(u)) return 'AppDrive';
      if (/filebee/.test(u)) return 'FileBee';
      if (/pixeldrain/.test(u)) return 'PixelDrain';
      if (/buzzheavier/.test(u)) return 'BuzzHeavier';
      if (/streamtape/.test(u)) return 'StreamTape';
      if (/mixdrop/.test(u)) return 'MixDrop';
      if (/dood/.test(u)) return 'DoodStream';
      if (/1fichier/.test(u)) return '1Fichier';
      if (/catbox/.test(u)) return 'CatBox';
      if (/gofile/.test(u)) return 'GoFile';
      if (/terabox/.test(u)) return 'TeraBox';
      if (/drive\.google/.test(u)) return 'Google Drive';
      return 'Download';
    },
  };

  function getAuthToken() {
    return localStorage.getItem('xloop_admin_token') || '';
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function copyText(text, btn) {
    const applyCopied = () => {
      if (!btn) return;
      const orig = btn.innerHTML;
      btn.classList.add('copied');
      btn.textContent = '✓ Copied';
      setTimeout(() => {
        btn.classList.remove('copied');
        btn.innerHTML = orig;
      }, 1500);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(applyCopied).catch(() => fallbackCopy(text, applyCopied));
    }
    fallbackCopy(text, applyCopied);
    return Promise.resolve();
  }

  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;left:-9999px;';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (_) {}
    document.body.removeChild(ta);
    if (done) done();
  }

  async function callCleanerApi(payload) {
    const token = getAuthToken();
    const res = await fetch('/api/scrape/filename-cleaner', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        if (typeof global.logout === 'function') global.logout();
      }
      throw new Error(data.error || data.message || `HTTP ${res.status}`);
    }
    return data;
  }

  async function autoPasteClipboard(textareaEl, onAfterPaste) {
    if (!textareaEl) return false;
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      textareaEl.focus();
      if (typeof global.showToast === 'function') {
        global.showToast('Press Ctrl+V / Cmd+V in the box to paste from clipboard', true);
      }
      return false;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) {
        if (typeof global.showToast === 'function') global.showToast('Clipboard is empty!', true);
        return false;
      }
      textareaEl.value = text.trim();
      textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
      if (typeof onAfterPaste === 'function') await onAfterPaste(text.trim());
      return true;
    } catch (_) {
      textareaEl.focus();
      if (typeof global.showToast === 'function') {
        global.showToast('Clipboard permission blocked — press Ctrl+V / Cmd+V in the box', true);
      }
      return false;
    }
  }

  function saveCleanerHandoff(payload) {
    try {
      localStorage.setItem(HANDOFF_KEY, JSON.stringify({
        ...payload,
        savedAt: Date.now(),
      }));
    } catch (_) {}
  }

  function consumeCleanerHandoff() {
    try {
      const params = new URLSearchParams(global.location.search);
      if (params.get('from') !== 'cleaner') return null;
      const raw = localStorage.getItem(HANDOFF_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      localStorage.removeItem(HANDOFF_KEY);
      if (!parsed || (Date.now() - Number(parsed.savedAt || 0)) > MAX_HANDOFF_AGE_MS) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  // Convert cleaner JSON + cleanedFilenames into Quick-Paste text preserving exact sizes & URLs
  function buildCleanedQuickPasteText(data) {
    const fns = Array.isArray(data?.cleanedFilenames) ? data.cleanedFilenames : [];
    const items = Array.isArray(data?.json) ? data.json : [];
    const chunks = [];
    for (let i = 0; i < Math.max(fns.length, items.length); i++) {
      const fn = fns[i] || '';
      const entry = items[i] || {};
      const urls = (entry.links || []).map(l => l && l.url).filter(Boolean);
      const sizeSuffix = entry.size ? ` - [${entry.size}]` : '';
      const lines = [];
      if (fn) lines.push(`${fn}${sizeSuffix}`);
      urls.forEach(u => lines.push(u));
      if (lines.length) chunks.push(lines.join('\n'));
    }
    return chunks.join('\n\n');
  }

  function renderCleanerPreviewPanel(container, data, options = {}) {
    if (!container) return;
    const fns = Array.isArray(data?.cleanedFilenames) ? data.cleanedFilenames : [];
    const jsonArr = Array.isArray(data?.json) ? data.json : [];
    if (!fns.length && !jsonArr.length) {
      container.style.display = 'none';
      container.innerHTML = '';
      return;
    }

    const jsonStr = JSON.stringify(jsonArr, null, 2);
    const metaLine = [
      data.title ? `Title: ${data.title}` : '',
      data.year ? `Year: ${data.year}` : '',
      `${fns.length} version${fns.length === 1 ? '' : 's'}`,
    ].filter(Boolean).join(' · ');

    container.style.display = 'block';
    container.innerHTML = `
      <div style="margin-top:14px;background:rgba(15,23,42,0.55);border:1px solid rgba(99,179,237,0.28);border-radius:12px;padding:14px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <div style="font-size:0.78rem;font-weight:700;color:#93c5fd;">✦ Cleaned Output · ${escapeHtml(metaLine)}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn-secondary btn-sm cleaner-copy-all-fn" style="font-size:0.72rem;padding:4px 10px;">Copy All Filenames</button>
            <button type="button" class="btn-secondary btn-sm cleaner-copy-json" style="font-size:0.72rem;padding:4px 10px;">Copy JSON</button>
            ${typeof options.onFillForm === 'function' ? '<button type="button" class="btn-primary btn-sm cleaner-fill-form" style="font-size:0.72rem;padding:4px 10px;">Fill Form & JSON</button>' : ''}
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px;">
          ${fns.map((fn, idx) => `
            <div style="display:flex;align-items:center;gap:8px;background:rgba(0,0,0,0.35);border:1px solid rgba(255,255,255,0.07);border-radius:8px;padding:6px 10px;">
              <code style="flex:1;font-size:0.74rem;color:#e2e8f0;word-break:break-all;">${escapeHtml(fn)}</code>
              <button type="button" class="btn-secondary btn-sm cleaner-copy-one" data-idx="${idx}" style="font-size:0.68rem;padding:3px 9px;flex-shrink:0;">Copy</button>
            </div>
          `).join('')}
        </div>
        <details>
          <summary style="cursor:pointer;font-size:0.75rem;color:rgba(255,255,255,0.6);font-weight:600;">View XLOOP JSON Array</summary>
          <pre style="margin:8px 0 0;padding:10px;background:#0a0a0f;border:1px solid rgba(255,255,255,0.08);border-radius:8px;font-size:0.72rem;color:#93c5fd;white-space:pre-wrap;word-break:break-word;max-height:240px;overflow:auto;">${escapeHtml(jsonStr)}</pre>
        </details>
      </div>
    `;

    container.querySelector('.cleaner-copy-all-fn')?.addEventListener('click', (e) => copyText(fns.join('\n'), e.currentTarget));
    container.querySelector('.cleaner-copy-json')?.addEventListener('click', (e) => copyText(jsonStr, e.currentTarget));
    container.querySelectorAll('.cleaner-copy-one').forEach(btn => {
      btn.addEventListener('click', () => copyText(fns[Number(btn.dataset.idx)] || '', btn));
    });
    if (typeof options.onFillForm === 'function') {
      container.querySelector('.cleaner-fill-form')?.addEventListener('click', () => options.onFillForm(data));
    }
  }

  /**
   * Wire auto-paste, cleaner preview, and cleaner handoff onto any Quick Paste card.
   */
  function wireQuickPasteCleaner(opts = {}) {
    const textarea = document.getElementById(opts.textareaId || 'quick-paste-text');
    if (!textarea) return;

    const actionsRow = textarea.nextElementSibling;
    const statusEl = document.getElementById(opts.statusId || 'quick-paste-status');

    // Create preview container inside quick-paste card
    let previewEl = document.getElementById('quick-paste-cleaner-preview');
    if (!previewEl && actionsRow) {
      previewEl = document.createElement('div');
      previewEl.id = 'quick-paste-cleaner-preview';
      previewEl.style.display = 'none';
      actionsRow.parentNode.insertBefore(previewEl, actionsRow.nextSibling);
    }

    // Add toolbar controls right above or inside actionsRow
    if (actionsRow && !actionsRow.dataset.cleanerWired) {
      actionsRow.dataset.cleanerWired = '1';
      actionsRow.style.flexWrap = 'wrap';

      const pasteBtn = document.createElement('button');
      pasteBtn.type = 'button';
      pasteBtn.className = 'btn btn-secondary btn-secondary-action';
      pasteBtn.style.cssText = 'font-size:0.8rem;padding:8px 13px;';
      pasteBtn.textContent = '📋 Auto-Paste';

      const cleanBtn = document.createElement('button');
      cleanBtn.type = 'button';
      cleanBtn.className = 'btn btn-secondary btn-secondary-action';
      cleanBtn.style.cssText = 'font-size:0.8rem;padding:8px 13px;';
      cleanBtn.textContent = '✦ Clean & Preview JSON';

      const openCleanerLink = document.createElement('a');
      openCleanerLink.href = '/admin/cleaner.html';
      openCleanerLink.className = 'btn btn-secondary btn-secondary-action';
      openCleanerLink.style.cssText = 'font-size:0.8rem;padding:8px 12px;text-decoration:none;';
      openCleanerLink.textContent = '↗ Full Cleaner';

      const autoLabel = document.createElement('label');
      autoLabel.style.cssText = 'display:inline-flex;align-items:center;gap:6px;font-size:0.75rem;color:rgba(255,255,255,0.65);cursor:pointer;margin:0;text-transform:none;letter-spacing:0;font-weight:600;';
      const autoCheck = document.createElement('input');
      autoCheck.type = 'checkbox';
      autoCheck.checked = true;
      autoCheck.style.cssText = 'width:15px;height:15px;margin:0;min-height:0;';
      autoLabel.appendChild(autoCheck);
      autoLabel.appendChild(document.createTextNode('Auto-clean on paste'));

      actionsRow.insertBefore(pasteBtn, actionsRow.firstChild);
      actionsRow.appendChild(cleanBtn);
      actionsRow.appendChild(openCleanerLink);
      actionsRow.appendChild(autoLabel);

      const runClean = async (autoFill) => {
        const raw = textarea.value.trim();
        if (!raw) {
          if (statusEl) statusEl.textContent = 'Paste some text first!';
          return null;
        }
        // If user pasted JSON array directly into Quick Paste, populate form/JSON cleanly
        if (/^\s*\[/.test(raw)) {
          try {
            const parsedJson = JSON.parse(raw);
            if (Array.isArray(parsedJson) && parsedJson.length && typeof opts.onApplyJson === 'function') {
              opts.onApplyJson({ json: parsedJson, cleanedFilenames: [] });
              if (statusEl) {
                statusEl.textContent = `✓ Loaded ${parsedJson.length} JSON version(s) into form!`;
                statusEl.style.color = '#10b981';
              }
              return null;
            }
          } catch (_) {}
        }
        try {
          if (statusEl) {
            statusEl.textContent = ' ✦ Cleaning & detecting formats...';
            statusEl.style.color = '#93c5fd';
          }
          const data = await callCleanerApi({ rawText: raw });
          renderCleanerPreviewPanel(previewEl, data, {
            onFillForm: (d) => {
              if (typeof opts.onApplyCleaned === 'function') opts.onApplyCleaned(d);
            },
          });
          if (autoFill && typeof opts.onApplyCleaned === 'function') {
            opts.onApplyCleaned(data);
          }
          if (statusEl) {
            statusEl.textContent = data.cleanedFilenames?.length
              ? `✓ Cleaned ${data.cleanedFilenames.length} version(s) — JSON ready!`
              : 'No downloadable filenames detected.';
            statusEl.style.color = data.cleanedFilenames?.length ? '#10b981' : '#f59e0b';
          }
          return data;
        } catch (err) {
          if (statusEl) {
            statusEl.textContent = `Cleaner error: ${err.message}`;
            statusEl.style.color = '#f87171';
          }
          return null;
        }
      };

      pasteBtn.addEventListener('click', () => autoPasteClipboard(textarea, () => runClean(true)));
      cleanBtn.addEventListener('click', () => runClean(true));
      textarea.addEventListener('paste', () => {
        if (!autoCheck.checked) return;
        setTimeout(() => runClean(true), 30);
      });
    }

    // Consume ?from=cleaner handoff if arriving from Cleaner page
    const handoff = consumeCleanerHandoff();
    if (handoff) {
      const pasteText = buildCleanedQuickPasteText(handoff) || handoff.rawText || '';
      if (pasteText) textarea.value = pasteText;
      renderCleanerPreviewPanel(previewEl, handoff, {
        onFillForm: (d) => {
          if (typeof opts.onApplyCleaned === 'function') opts.onApplyCleaned(d);
        },
      });
      if (typeof opts.onApplyCleaned === 'function') opts.onApplyCleaned(handoff);
      if (statusEl && handoff.cleanedFilenames?.length) {
        statusEl.textContent = `✓ Loaded ${handoff.cleanedFilenames.length} cleaned version(s) from Filename Cleaner!`;
        statusEl.style.color = '#10b981';
      }
    }
  }

  global.XloopFormats = XloopFormats;
  global.XloopCleaner = {
    HANDOFF_KEY,
    callCleanerApi,
    autoPasteClipboard,
    saveCleanerHandoff,
    consumeCleanerHandoff,
    buildCleanedQuickPasteText,
    renderCleanerPreviewPanel,
    wireQuickPasteCleaner,
    copyText,
    escapeHtml,
  };
})(window);
