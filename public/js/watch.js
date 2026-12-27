let currentPlaybackTitle = '';
let currentPlaybackPoster = '';
let activeStreamPickerItems = [];
let selectedStreamFileIndex = -1;

function buildStreamFileItems(downloads, titlePlaybackSources) {
  const items = [];
  const topSources = window.XloopPlayer
    ? window.XloopPlayer.normalizeSources(titlePlaybackSources || [])
    : [];
  if (topSources.length) {
    items.push({
      id: "title-stream",
      title: "Configured stream",
      filename: "Configured stream",
      label: "Main stream",
      quality: "",
      size: "",
      codec: "",
      audio: "",
      languages: "",
      episode: "",
      directSources: topSources,
      links: []
    });
  }

  const seenLinks = new Set();
  (Array.isArray(downloads) ? downloads : []).forEach((download, index) => {
    if (!download || typeof download !== "object") return;
    const rawLinks = Array.isArray(download.links) ? download.links : [];
    const links = rawLinks.map(link => {
      if (!link || typeof link !== "object") return null;
      const url = normalizeDownloadHttpUrl(link.url || link.href);
      if (!url || seenLinks.has(url)) return null;
      seenLinks.add(url);
      let host = String(link.host || link.label || "").trim();
      if (!host) {
        try { host = new URL(url).hostname.replace(/^www\./i, ""); } catch (_) {}
      }
      return { url, host: host.slice(0, 64) || "Provider" };
    }).filter(Boolean);

    const directSources = window.XloopPlayer
      ? window.XloopPlayer.normalizeSources(download.playbackSources || [])
      : [];
    if (!links.length && !directSources.length) return;

    const filename = String(download.filename || download.title || download.name || "Video file").trim();
    const season = Number(download.season) || 0;
    const episode = Number(download.episode) || 0;
    const episodeLabel = season && episode
      ? "S" + String(season).padStart(2, "0") + "E" + String(episode).padStart(2, "0")
      : (season && (download.isSeasonPack || !episode) ? "Season " + season + " pack" : "");
    const qualityMatch = filename.match(/\b(4320p|2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|8k|4k)\b/i);
    const quality = String(download.quality || (qualityMatch && qualityMatch[1]) || "").trim();
    const languageInfo = detectDownloadLanguageInfo(download);
    const languageText = languageInfo.languages.length
      ? languageInfo.languages.join(" / ")
      : (languageInfo.languageType || "");
    const audio = buildAudioDisplayTag(download, download.audio);
    const codec = String(download.codec || "").trim();
    const metadata = [quality, download.size, codec, audio, languageText].filter(Boolean).join(" · ");
    const providerText = links.map(link => link.host).filter(Boolean).join(", ");
    items.push({
      id: "download-" + index,
      title: episodeLabel ? episodeLabel + " · " + filename : filename,
      filename,
      label: filename,
      quality,
      size: String(download.size || "").trim(),
      codec,
      audio,
      languages: languageText,
      episode: episodeLabel,
      metadata,
      providerText,
      directSources,
      links
    });
  });
  return items;
}

function closeStreamFilePicker() {
  const picker = document.getElementById("wpStreamPicker");
  if (!picker) return;
  picker.hidden = true;
  picker.setAttribute("aria-hidden", "true");
  document.body.classList.remove("wp-stream-picker-open");
}

function selectedStreamItem() {
  if (!Number.isInteger(selectedStreamFileIndex)) return null;
  return activeStreamPickerItems[selectedStreamFileIndex] || null;
}

function renderStreamFileList() {
  const list = document.getElementById("wpStreamFileList");
  const search = document.getElementById("wpStreamSearch");
  if (!list) return;
  const query = String(search && search.value || "").trim().toLowerCase();
  const matches = [];
  activeStreamPickerItems.forEach((item, index) => {
    const searchable = [
      item.title, item.filename, item.quality, item.size, item.codec,
      item.audio, item.languages, item.providerText, item.episode
    ].join(" ").toLowerCase();
    if (!query || searchable.includes(query)) matches.push(index);
  });
  const visible = matches.slice(0, 80);
  if (selectedStreamFileIndex < 0 || !matches.includes(selectedStreamFileIndex)) {
    selectedStreamFileIndex = visible.length ? visible[0] : -1;
  }
  if (!visible.length) {
    list.innerHTML = '<div class="wp-stream-empty">No matching stream files found.</div>';
  } else {
    list.innerHTML = visible.map(index => {
      const item = activeStreamPickerItems[index];
      const checked = selectedStreamFileIndex === index ? " checked" : "";
      const safeTitle = escapeDownloadAttribute(item.title);
      const safeMeta = escapeDownloadAttribute(item.metadata || "Media file");
      const safeProviders = escapeDownloadAttribute(
        item.providerText || (item.directSources.length ? "Configured stream" : "Verified source")
      );
      return '<label class="wp-stream-file-option' + (checked ? ' is-selected' : '') + '">' +
        '<input type="radio" name="wpStreamFileChoice" value="' + index + '"' + checked + '>' +
        '<span class="wp-stream-file-copy">' +
          '<strong>' + safeTitle + '</strong>' +
          '<span>' + safeMeta + '</span>' +
          '<small>' + safeProviders + '</small>' +
        '</span>' +
      '</label>';
    }).join("");
  }
  const count = document.getElementById("wpStreamFileCount");
  if (count) {
    count.textContent = matches.length > 80
      ? matches.length + " files · showing first 80; search to narrow"
      : matches.length + (matches.length === 1 ? " file available" : " files available");
  }
  list.querySelectorAll('input[name="wpStreamFileChoice"]').forEach(radio => {
    radio.addEventListener("change", () => {
      selectedStreamFileIndex = Number(radio.value);
      renderStreamFileList();
      refreshStreamProviderChoices();
    });
  });
  refreshStreamProviderChoices();
}

const MAX_STREAM_PROVIDER_PROBES = 3;

function refreshStreamProviderChoices() {
  const provider = document.getElementById("wpStreamProvider");
  const start = document.getElementById("wpStreamStart");
  const item = selectedStreamItem();
  if (!provider || !start) return;
  provider.innerHTML = "";
  if (!item) {
    provider.hidden = true;
    start.disabled = true;
    return;
  }
  if (item.links.length) {
    const automatic = document.createElement("option");
    automatic.value = "auto";
    automatic.textContent = "Auto · fastest verified";
    provider.appendChild(automatic);
  }
  if (item.directSources.length) {
    const option = document.createElement("option");
    option.value = "direct";
    option.textContent = "Configured stream";
    provider.appendChild(option);
  }
  item.links.forEach((link, index) => {
    const option = document.createElement("option");
    option.value = "link:" + index;
    option.textContent = link.host || ("Provider " + (index + 1));
    provider.appendChild(option);
  });
  provider.hidden = item.directSources.length + item.links.length === 0;
  if (item.links.length) provider.value = "auto";
  else if (!provider.hidden && item.directSources.length) provider.value = "direct";
  start.disabled = item.directSources.length + item.links.length === 0;
  start.textContent = item.links.length ? "Find fastest & stream" : "Start streaming";
}

function openStreamFilePicker(items) {
  const picker = document.getElementById("wpStreamPicker");
  if (!picker) return;
  activeStreamPickerItems = Array.isArray(items) ? items.slice(0, 2000) : [];
  selectedStreamFileIndex = activeStreamPickerItems.length ? 0 : -1;
  const search = document.getElementById("wpStreamSearch");
  if (search) search.value = "";
  renderStreamFileList();
  const status = document.getElementById("wpStreamStatus");
  if (status) status.textContent = "Auto checks up to 3 provider pages in parallel, then ranks their verified mirrors.";
  picker.hidden = false;
  picker.setAttribute("aria-hidden", "false");
  document.body.classList.add("wp-stream-picker-open");
  const start = document.getElementById("wpStreamStart");
  if (start) start.focus({ preventScroll: true });
}

async function resolveStreamProviderLink(link, signal) {
  try {
    const response = await fetch("/api/downloads/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: link.url }),
      signal,
      cache: "no-store"
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.resolvedUrl) {
      const error = new Error(payload.message || ("Resolver returned HTTP " + response.status + "."));
      error.code = payload.code || "RESOLUTION_FAILED";
      error.retryAfterSeconds = Number(payload.retryAfterSeconds) || 0;
      error.providerStatusCode = Number(payload.providerStatusCode) || 0;
      error.sourceUrl = link.url;
      error.providerLabel = link.host;
      throw error;
    }
    return { link, payload };
  } catch (error) {
    if (error && !error.sourceUrl) error.sourceUrl = link.url;
    if (error && !error.providerLabel) error.providerLabel = link.host;
    throw error;
  }
}

async function startSelectedStream() {
  const item = selectedStreamItem();
  const provider = document.getElementById("wpStreamProvider");
  const start = document.getElementById("wpStreamStart");
  const status = document.getElementById("wpStreamStatus");
  const setPickerStatus = message => {
    if (status) status.textContent = message;
  };

  if (!item) {
    setPickerStatus("Choose a file before starting the stream.");
    return;
  }
  if (!provider || !start) {
    setPickerStatus("The stream controls did not load correctly. Close the picker and reopen it.");
    return;
  }
  if (!window.XloopPlayer) {
    setPickerStatus("The XLOOP player script did not load. Refresh the page and try again.");
    updateDownloadResolveOverlay("The player component failed to load. Refresh the watch page and retry.", true);
    return;
  }
  if (start.disabled) {
    setPickerStatus("This file has no available playback source. Choose another file.");
    return;
  }

  const choice = String(provider.value || "auto");
  if (choice === "direct" && item.directSources.length) {
    const opened = window.XloopPlayer.open({
      title: [currentPlaybackTitle, item.episode, item.filename].filter(Boolean).join(" — "),
      poster: currentPlaybackPoster,
      sources: item.directSources
    });
    if (opened) {
      closeStreamFilePicker();
      setPickerStatus("Player opened.");
    } else {
      setPickerStatus("The configured stream could not be opened. Check its URL and format.");
      updateDownloadResolveOverlay("The configured stream could not be opened in this browser.", true);
    }
    return;
  }

  const manualMatch = choice.match(/^link:(\d+)$/);
  const manualLink = manualMatch ? item.links[Number(manualMatch[1])] : null;
  const candidateLinks = manualLink
    ? [manualLink]
    : item.links.slice(0, MAX_STREAM_PROVIDER_PROBES);
  if (!candidateLinks.length) {
    setPickerStatus("No provider links are available for this file.");
    return;
  }

  start.disabled = true;
  start.classList.add("is-loading");
  start.textContent = candidateLinks.length > 1 ? "Testing sources…" : "Resolving source…";
  setPickerStatus(
    candidateLinks.length > 1
      ? "Testing " + candidateLinks.length + " provider pages in parallel. Each provider checks its published Cloud, Fast, Instant and Index mirrors."
      : "Resolving the selected provider and checking its verified mirrors…"
  );

  let controller;
  let timeout;
  let resolutionLinks = candidateLinks;
  try {
    controller = new AbortController();
    timeout = window.setTimeout(() => controller.abort(), 75000);
    const settled = await Promise.allSettled(
      candidateLinks.map(link => resolveStreamProviderLink(link, controller.signal))
    );
    const resolved = settled
      .filter(result => result.status === "fulfilled")
      .map(result => result.value);
    const failures = settled
      .filter(result => result.status === "rejected")
      .map(result => result.reason);
    if (!resolved.length) {
      const challenge = failures.find(error => error && error.code === "PROVIDER_INTERACTION_REQUIRED");
      const rateLimit = failures.find(error => error && (
        error.code === "PROVIDER_RATE_LIMITED" || error.code === "RATE_LIMITED"
        || (error.code === "UPSTREAM_STATUS" && Number(error.providerStatusCode) === 429)
      ));
      const selectedError = challenge || rateLimit || failures[0] || new Error("No provider returned a verified file.");
      selectedError.sourceUrl = selectedError.sourceUrl || candidateLinks[0].url;
      throw selectedError;
    }

    const payloads = resolved.map(result => result.payload);
    const sources = window.XloopPlayer.normalizeResolvedSourceResults(
      payloads,
      resolved[0].link.url,
      item.filename
    );
    const fastestPayload = payloads.slice().sort((a, b) =>
      (Number(b.speedMbps) || 0) - (Number(a.speedMbps) || 0)
    )[0];

    if (!sources.length) {
      showVerifiedDownload(fastestPayload);
      updateDownloadResolveOverlay(
        "A verified file link was found, but it is not a browser-playable range stream. The verified download is available.",
        true
      );
      setPickerStatus("The fastest verified destination is download-only in this browser. Choose another file or use Download.");
      return;
    }

    const primary = sources[0];
    const backupCount = sources.filter((source, index) =>
      index > 0 && window.XloopPlayer.isCompatibleFailover(primary, source)
    ).length;
    const speedLabel = Number(primary.speedMbps) > 0
      ? (Number(primary.speedMbps) / 8).toFixed(1) + " MB/s"
      : "verified";
    const challengeCount = failures.filter(error => error && error.code === "PROVIDER_INTERACTION_REQUIRED").length;
    const failedCount = failures.length;
    const suffix = challengeCount
      ? " · " + challengeCount + " provider(s) need manual verification"
      : (failedCount ? " · " + failedCount + " other source(s) unavailable" : "");
    setPickerStatus(
      "Fastest: " + primary.label + " · " + speedLabel + " · "
      + backupCount + " same-file backup mirror(s) ready" + suffix
    );

    const opened = window.XloopPlayer.open({
      title: [currentPlaybackTitle, item.episode, item.filename].filter(Boolean).join(" — "),
      poster: currentPlaybackPoster,
      sources,
      streamSummary: {
        testedProviderPages: candidateLinks.length,
        resolvedProviderPages: resolved.length,
        backupMirrors: backupCount,
        primarySpeedMbps: Number(primary.speedMbps) || 0
      }
    });
    if (!opened) {
      setPickerStatus("The file was verified, but the player rejected this source. Choose another file.");
      showVerifiedDownload(fastestPayload);
      updateDownloadResolveOverlay("The file was verified, but this browser could not open it. The verified download remains available.", true);
      return;
    }
    closeStreamFilePicker();
    updateDownloadResolveOverlay("", false);
  } catch (error) {
    const isProviderRateLimited = error && (
      error.code === "PROVIDER_RATE_LIMITED" ||
      error.code === "RATE_LIMITED" ||
      (error.code === "UPSTREAM_STATUS" && Number(error.providerStatusCode) === 429)
    );
    const retryWait = Math.max(0, Number(error && error.retryAfterSeconds) || 0);
    const waitLabel = retryWait > 0 ? (" Wait " + retryWait + " seconds before retrying.") : " Wait a little before retrying.";
    const message = error && error.name === "AbortError"
      ? "Provider resolution timed out. Retry the selected file."
      : isProviderRateLimited
        ? "This provider is temporarily rate-limiting requests." + waitLabel
        : (error && error.message) || "The stream could not be resolved.";
    const failedLink = candidateLinks.find(link => link.url === (error && error.sourceUrl)) || candidateLinks[0];
    if (failedLink) setDownloadResolveAction("dlResolveOriginalLink", failedLink.url, "Open original provider page");
    if (error && error.code === "PROVIDER_INTERACTION_REQUIRED") {
      const manualStep = document.getElementById("dlResolveManualStep");
      const manualInput = document.getElementById("dlResolveGeneratedUrl");
      if (manualStep) manualStep.hidden = false;
      if (manualInput) manualInput.value = "";
      updateDownloadResolveOverlay(
        "This provider requires its normal on-site Generate Link step. Complete it yourself on the provider page; XLOOP will only verify the URL and will not automate gate or ad interactions.",
        true
      );
    } else {
      updateDownloadResolveOverlay("Could not start this stream (" + message + "). Choose another verified provider or retry.", true);
    }
    setPickerStatus(isProviderRateLimited
      ? ("Provider rate limit. " + (retryWait > 0 ? ("Retry in " + retryWait + "s.") : "Wait before retrying.") + " You can also choose another provider.")
      : "This source failed. Select another provider or file and retry.");
  } finally {
    window.clearTimeout(timeout);
    start.disabled = false;
    start.classList.remove("is-loading");
    start.textContent = item.links.length ? "Find fastest & stream" : "Start streaming";
  }
}

document.getElementById("wpStreamPickerClose")?.addEventListener("click", closeStreamFilePicker);
document.getElementById("wpStreamPickerBackdrop")?.addEventListener("click", closeStreamFilePicker);
document.getElementById("wpStreamSearch")?.addEventListener("input", renderStreamFileList);
document.getElementById("wpStreamStart")?.addEventListener("click", startSelectedStream);
document.addEventListener("keydown", event => {
  if (event.key === "Escape") closeStreamFilePicker();
});


function inferSeasonPackEpisodeCount(download) {
  const explicitStart = Number(download?.seasonStart) || 0;
  const explicitEnd = Number(download?.seasonEnd) || 0;
  if (explicitStart > 0 && explicitEnd >= explicitStart) return explicitEnd - explicitStart + 1;

  const source = [download?.filename, download?.title, download?.name].filter(Boolean).join(' ');
  const range = source.match(/\bE0*(\d+)\s*[-–]\s*E?0*(\d+)\b/i)
    || source.match(/\bEP(?:ISODE)?\s*0*(\d+)\s*[-–]\s*(?:EP(?:ISODE)?\s*)?0*(\d+)\b/i);
  if (range) {
    const start = Number(range[1]);
    const end = Number(range[2]);
    if (start > 0 && end >= start && end - start < 500) return end - start + 1;
  }
  return Math.max(0, Number(download?.episodeCount || download?.packEpisodeCount) || 0);
}

function getSeasonEpisodeAvailability(season) {
  const eps = season?.eps || {};
  const packs = season?.packs || [];
  const episodeNumbers = Object.keys(eps).map(Number).filter(n => Number.isFinite(n) && n > 0);
  const individualCount = episodeNumbers.length;
  const packEpisodeCount = packs.reduce((max, pack) => Math.max(max, inferSeasonPackEpisodeCount(pack)), 0);
  const highestIndividualEpisode = episodeNumbers.length ? Math.max(...episodeNumbers) : 0;
  const availableCount = Math.max(individualCount, highestIndividualEpisode, packEpisodeCount);
  const totalCount = Math.max(Number(season?.tmdbCount) || 0, highestIndividualEpisode, packEpisodeCount);
  return {
    individualCount,
    packEpisodeCount,
    availableCount,
    totalCount,
    hasPack: packs.length > 0,
    packCount: packs.length,
  };
}

document.addEventListener('DOMContentLoaded', async () => {
  const params = new URLSearchParams(window.location.search);
  const id   = params.get('id');
  const type = params.get('type') || 'movie';

  if (!id) {
    document.getElementById('wpCard').innerHTML = '<h2 style="text-align:center;padding:60px;">Content not found</h2>';
    return;
  }

  try {
    let res  = await fetch(`/api/${type === 'movie' ? 'movies' : 'series'}/${id}`);
    let data = await res.json();
    if (!res.ok || !data || data.message || !data.title) {
      // Fallback: try the alternate endpoint in case type parameter was mismatched
      const altType = type === 'movie' ? 'series' : 'movies';
      try {
        const altRes = await fetch(`/api/${altType}/${id}`);
        if (altRes.ok) {
          const altData = await altRes.json();
          if (altData && altData.title) data = altData;
        }
      } catch (_) {}
    }
    if (!data || !data.title) {
      document.getElementById('wpCard').innerHTML = '<h2 style="text-align:center;padding:60px;">Content not found</h2>';
      const sp = document.getElementById('wpSpinner');
      if (sp) sp.remove();
      return;
    }
    document.title = `${data.title} — XLOOP`;
    // Share previews use stored XLOOP metadata; download/render data remains untouched.
    const actualShareType = dataType => (dataType === 'series' || dataType === 'anime') ? 'video.tv_show' : 'video.movie';
    const shareDescription = data.description || (data.year ? data.title + ' (' + data.year + ') on XLOOP.' : data.title + ' on XLOOP.');
    const setShareMeta = (selector, key, keyValue, value) => {
      let node = document.head.querySelector(selector);
      if (!node) { node = document.createElement('meta'); node.setAttribute(key, keyValue); document.head.appendChild(node); }
      node.setAttribute('content', String(value || ''));
    };
    setShareMeta('meta[name="description"]', 'name', 'description', shareDescription.slice(0, 300));
    setShareMeta('meta[property="og:title"]', 'property', 'og:title', data.title + ' — XLOOP');
    setShareMeta('meta[property="og:description"]', 'property', 'og:description', shareDescription.slice(0, 300));
    setShareMeta('meta[property="og:image"]', 'property', 'og:image', data.backdrop || data.poster || '');
    setShareMeta('meta[property="og:type"]', 'property', 'og:type', actualShareType(data.type || type));
    setShareMeta('meta[property="og:site_name"]', 'property', 'og:site_name', 'XLOOP');
    setShareMeta('meta[property="og:url"]', 'property', 'og:url', window.location.href);
    setShareMeta('meta[name="twitter:card"]', 'name', 'twitter:card', 'summary_large_image');
    setShareMeta('meta[name="twitter:title"]', 'name', 'twitter:title', data.title + ' — XLOOP');
    setShareMeta('meta[name="twitter:description"]', 'name', 'twitter:description', shareDescription.slice(0, 300));
    setShareMeta('meta[name="twitter:image"]', 'name', 'twitter:image', data.backdrop || data.poster || '');
    let canonical = document.head.querySelector('link[rel="canonical"]');
    if (!canonical) { canonical = document.createElement('link'); canonical.rel = 'canonical'; document.head.appendChild(canonical); }
    canonical.href = window.location.href;

    // ── Backdrop ─────────────────────────────────────────────────
    const bgUrl = data.backdrop || data.poster || '';
    currentPlaybackTitle = String(data.title || '');
    currentPlaybackPoster = String(bgUrl || '');
    if (bgUrl) {
      document.getElementById('wpHeroBg').style.backgroundImage = `url('${bgUrl}')`;
    }

    // ── Build cinematic layout ───────────────────────────────────
    const genreText = (data.genre || []).join(' · ');

    const starRating = data.rating
      ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="#f5c518" style="vertical-align:-2px"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg> ${data.rating}`
      : '';

    const downloads = data.downloads || [];
    const configuredPlaybackSources = window.XloopPlayer
      ? window.XloopPlayer.normalizeSources(data.playbackSources)
      : [];
    // Legacy streamEmbed values that are real media files/manifests can use the
    // native player automatically. Non-media embeds keep the original iframe path.
    const directEmbedSources = window.XloopPlayer && data.streamEmbed
      ? window.XloopPlayer.normalizeSources([{
          url: data.streamEmbed,
          label: 'Primary stream',
          continuityId: ''
        }])
      : [];
    const playbackSources = configuredPlaybackSources.length
      ? configuredPlaybackSources
      : directEmbedSources;
    const streamFileItems = buildStreamFileItems(downloads, playbackSources);
    const actualType = String(data.type || type).toLowerCase();
    const isEpisodicContent = actualType === 'series' || actualType === 'anime';
    const availableLanguageLabels = getAvailableLanguageLabels(downloads);

    let displayQuality = data.quality || '';
    if (!displayQuality || displayQuality === 'HD') {
      const QR = ['4K','1080p','720p','480p','360p'];
      for (const dl of downloads) {
        const fn = (dl.filename || dl.quality || '').toUpperCase();
        const found = QR.find(q => fn.includes(q) || fn.includes(q.replace('K','160P').replace('p','P')));
        if (found && found !== 'HD') { displayQuality = found; break; }
      }
      displayQuality = displayQuality || 'HD';
    }

    const descText  = data.description || '';
    const descShort = descText.length > 240 ? descText.slice(0, 240).trimEnd() + '…' : descText;
    const runtimeLabel = data.duration || (data.runtimeMinutes
      ? (Math.floor(data.runtimeMinutes / 60)
        ? Math.floor(data.runtimeMinutes / 60) + 'h' + (data.runtimeMinutes % 60 ? ' ' + (data.runtimeMinutes % 60) + 'm' : '')
        : data.runtimeMinutes + ' min')
      : '');
    const certificationLabel = data.certification || data.cbfcRating || '';

    const cardHtml = `
      <div class="wp-cinema">

        <!-- ── Left: text only (no poster here, poster is on cards) ── -->
        <div class="wp-cinema-left">
          <div class="wp-cinema-text">
            ${genreText ? `<div class="wp-genre-dots">${genreText}</div>` : ''}
            <h1 class="wp-title">${data.title}</h1>

            <div class="wp-actions">
              ${streamFileItems.length ? `
              <button class="wp-btn-play wp-btn-stream" id="wpStreamOpen" type="button" aria-haspopup="dialog">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                Stream
              </button>` : ''}
            </div>

            <div class="wp-meta-inline">
              ${data.year     ? `<span class="wp-mi">${data.year}</span>` : ''}
              ${runtimeLabel ? `<span class="wp-mi">${runtimeLabel}</span>` : ''}
              ${certificationLabel ? `<span class="wp-mi wp-mi-badge">CBFC ${certificationLabel}</span>` : ''}
              ${starRating    ? `<span class="wp-mi wp-mi-star">${starRating}</span>` : ''}
              ${displayQuality? `<span class="wp-mi wp-mi-badge">${displayQuality}</span>` : ''}
            </div>

            ${descShort ? `<p class="wp-desc">${descShort}</p>` : ''}

            <a class="wp-btn-list" href="#similarGrid">Explore similar titles <span aria-hidden="true">↓</span></a>
          </div>
        </div>

        <!-- ── Right: floating info panel ── -->
        <div class="wp-side-panel">
          ${[runtimeLabel ? `<div class="wp-side-row"><span class="wp-side-label">Runtime</span><span class="wp-side-val">${runtimeLabel}</span></div>` : '',
             availableLanguageLabels.length ? `<div class="wp-side-row"><span class="wp-side-label">Available Languages</span><span class="wp-side-val">${availableLanguageLabels.join(' · ')}</span></div>` : '',
             data.year ? `<div class="wp-side-row"><span class="wp-side-label">Release Year</span><span class="wp-side-val">${data.year}</span></div>` : '',
             displayQuality ? `<div class="wp-side-row"><span class="wp-side-label">Quality</span><span class="wp-side-val">${displayQuality}</span></div>` : '',
             data.rating ? `<div class="wp-side-row"><span class="wp-side-label">Rating</span><span class="wp-side-val">${data.rating} / 10</span></div>` : '',
              data.isIMAX ? `<div class="wp-side-row"><span class="wp-side-label">Format</span><span class="wp-side-val">IMAX</span></div>` : '',
              data.aspectRatio ? `<div class="wp-side-row"><span class="wp-side-label">Screen Ratio</span><span class="wp-side-val">${data.aspectRatio}</span></div>` : '',
              certificationLabel ? `<div class="wp-side-row"><span class="wp-side-label">CBFC</span><span class="wp-side-val">${certificationLabel}</span></div>` : ''
          ].filter(Boolean).join('')}
        </div>
      </div>

      <!-- downloadSection kept for series episode use only -->
    `;


    document.getElementById('wpCard').innerHTML = cardHtml;
    const streamOpenButton = document.getElementById('wpStreamOpen');
    if (streamOpenButton) {
      streamOpenButton.addEventListener('click', () => openStreamFilePicker(streamFileItems));
    }
    document.getElementById('wpSpinner') && document.getElementById('wpSpinner').remove();

    // ── For series: show episodes ─────────────────────────────
    if (isEpisodicContent) {
      loadEpisodes(downloads, bgUrl, '', actualType, data._id, data.title);
    } else if (downloads.length > 0) {
      // Show title information first. Parsing and laying out a large list of
      // mirrors is deferred until the browser has had a chance to paint.
      const dlSection = document.createElement('div');
      dlSection.id = 'downloadSection';
      dlSection.className = 'wp-inline-downloads';
      document.getElementById('wpBelow').prepend(dlSection);
      renderDownloadSectionWithSkeleton(
        dlSection,
        '<div class="wp-download-heading"><span class="wp-section-kicker">AVAILABLE FILES</span><div class="wp-dl-title">Download Links</div></div>',
        downloads,
        '',
        actualType,
        true
      );
    }

    // Reuse the title record already fetched above; recommendations do not need
    // another full detail request for the same item.
    rememberXloopTaste(data);
    loadSimilar(type, id, data);

  } catch (err) {
    console.error(err);
    document.getElementById('wpCard').innerHTML = '<h2 style="text-align:center;padding:60px;">Failed to load content</h2>';
  }
});

// Detect languages from the actual Telegram download record only.
// Never use TMDB/OMDb original-language metadata as an availability signal.
const DOWNLOAD_LANGUAGE_MAP = [
  { re: /\b(?:telugu|tel|tl)\b|తెలుగు/i, label: 'Telugu' },
  { re: /\b(?:tamil|tam|tk)\b|தமிழ்/i, label: 'Tamil' },
  { re: /\b(?:hindi|hin)\b|हिन्दी|हिंदी/i, label: 'Hindi' },
  { re: /\b(?:malayalam|mal|ml)\b|മലയാളം/i, label: 'Malayalam' },
  { re: /\b(?:kannada|kan|kn)\b|ಕನ್ನಡ/i, label: 'Kannada' },
  { re: /\b(?:bengali|ben|bang|bn)\b|বাংলা/i, label: 'Bengali' },
  { re: /\b(?:english|eng)\b/i, label: 'English' },
  { re: /\b(?:marathi|mar)\b|मराठी/i, label: 'Marathi' },
  { re: /\b(?:punjabi|pun|pan)\b|ਪੰਜਾਬੀ/i, label: 'Punjabi' },
  { re: /\b(?:japanese|jpn|jap)\b/i, label: 'Japanese' },
  { re: /\b(?:korean|kor)\b/i, label: 'Korean' },
  { re: /\b(?:chinese|chi|zho|mandarin|cantonese)\b/i, label: 'Chinese' },
  { re: /\b(?:arabic|ara)\b|عربي|عربى/i, label: 'Arabic' },
  { re: /\b(?:turkish|tur)\b/i, label: 'Turkish' },
  { re: /\b(?:spanish|spa)\b/i, label: 'Spanish' },
  { re: /\b(?:french|fre|fra)\b/i, label: 'French' },
  { re: /\b(?:german|ger|deu)\b/i, label: 'German' },
  { re: /\b(?:portuguese|por)\b/i, label: 'Portuguese' },
  { re: /\b(?:russian|rus)\b/i, label: 'Russian' },
  { re: /\b(?:italian|ita)\b/i, label: 'Italian' },
  { re: /\b(?:dutch|nld|dut)\b/i, label: 'Dutch' },
  { re: /\b(?:polish|pol)\b/i, label: 'Polish' },
  { re: /\b(?:thai|tha)\b/i, label: 'Thai' },
  { re: /\b(?:vietnamese|vie)\b/i, label: 'Vietnamese' },
  { re: /\b(?:indonesian|ind|bahasa)\b/i, label: 'Indonesian' },
  { re: /\b(?:malay|msa)\b/i, label: 'Malay' },
  { re: /\b(?:filipino|tagalog|tgl)\b/i, label: 'Filipino' },
  { re: /\b(?:persian|farsi|fas|per)\b/i, label: 'Persian' },
  { re: /\b(?:hebrew|heb)\b/i, label: 'Hebrew' },
  { re: /\b(?:greek|ell|gre)\b/i, label: 'Greek' },
  { re: /\b(?:ukrainian|ukr)\b/i, label: 'Ukrainian' },
  { re: /\b(?:urdu|urd)\b|اردو/i, label: 'Urdu' },
  { re: /\b(?:nepali|nep)\b/i, label: 'Nepali' },
  { re: /\b(?:sinhala|sin)\b/i, label: 'Sinhala' },
  { re: /\b(?:gujarati|guj)\b|ગુજરાતી/i, label: 'Gujarati' },
  { re: /\b(?:odia|oriya|ori)\b|ଓଡ଼ିଆ/i, label: 'Odia' },
  { re: /\b(?:assamese|asm)\b|অসমীয়া/i, label: 'Assamese' },
  { re: /\b(?:bhojpuri|bho)\b/i, label: 'Bhojpuri' },
  { re: /\b(?:swedish|swe)\b/i, label: 'Swedish' },
  { re: /\b(?:norwegian|nor)\b/i, label: 'Norwegian' },
  { re: /\b(?:danish|dan)\b/i, label: 'Danish' },
  { re: /\b(?:finnish|fin)\b/i, label: 'Finnish' },
  { re: /\b(?:czech|ces|cze)\b/i, label: 'Czech' },
  { re: /\b(?:hungarian|hun)\b/i, label: 'Hungarian' },
  { re: /\b(?:romanian|ron|rum)\b/i, label: 'Romanian' },
  { re: /\b(?:bulgarian|bul)\b/i, label: 'Bulgarian' },
  { re: /\b(?:croatian|hrv)\b/i, label: 'Croatian' },
  { re: /\b(?:serbian|srp)\b/i, label: 'Serbian' },
  { re: /\b(?:swahili|swa)\b/i, label: 'Swahili' },
];

function detectDownloadLanguageInfo(dl) {
  const languageText = [dl.filename || '', dl.tags || '', dl.language || ''].join(' ');
  const languages = [];
  for (const { re, label } of DOWNLOAD_LANGUAGE_MAP) {
    if (re.test(languageText) && !languages.includes(label)) languages.push(label);
  }
  const hasMultiMarker = /\b(?:multi(?:[.\s_-]?audio)?|tri[.\s_-]?audio)\b/i.test(languageText);
  const hasDualMarker = /\b(?:dual(?:[.\s_-]?audio)?|bilingual)\b/i.test(languageText);
  const storedType = ['Single', 'Dual', 'Multi'].includes(dl.languageType) ? dl.languageType : '';
  const languageType = hasMultiMarker || languages.length >= 3 ? 'Multi'
    : hasDualMarker || languages.length === 2 ? 'Dual'
    : languages.length === 1 ? 'Single' : storedType;
  return { languages, languageType };
}

function getAvailableLanguageLabels(downloads) {
  const labels = new Set();
  for (const dl of downloads || []) {
    const info = detectDownloadLanguageInfo(dl || {});
    if (info.languageType === 'Multi' || info.languages.length >= 3) labels.add('MULTi');
    else if (info.languageType === 'Dual' || info.languages.length === 2) labels.add('DUAL');
    else if (info.languages.length === 1) labels.add(info.languages[0]);
  }
  return [...labels];
}

function formatDownloadLanguageLabel(languageType, lang) {
  // Multi is intentionally branded as MULTi; never append the same label twice.
  if (languageType === 'Multi') return 'MULTi';
  if (languageType === 'Dual') return 'DUAL';
  return lang || '';
}

function normalizeAudioDisplayLabel(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  return raw
    .replace(/\bDDPA\b/ig, 'DDP Atmos')
    .replace(/E[.\s_-]?AC[.\s_-]?3/ig, 'DDP')
    .replace(/\bDDP\+?/ig, 'DDP')
    .replace(/\bDD\+|\bDD[.\s_-]+PLUS/ig, 'DDP')
    .replace(/DOLBY[.\s_-]*DIGITAL[.\s_-]*PLUS/ig, 'DDP')
    .replace(/AC[.\s_-]?3/ig, 'DD')
    .replace(/DOLBY[.\s_-]*DIGITAL/ig, 'DD')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectAudioChannelsForDisplay(download) {
  const stored = String(download?.audioChannels || '').trim();
  const layouts = /^(?:11\.1\.8|9\.1\.8|9\.1\.6|9\.1\.4|7\.2\.4|7\.2\.2|7\.1\.8|7\.1\.6|7\.1\.4|7\.1\.2|5\.2\.4|5\.1\.6|5\.1\.4|5\.1\.2|3\.1\.2|7\.2|5\.2|7\.1|7\.0|6\.1|6\.0|5\.1|5\.0|4\.1|4\.0|3\.1|3\.0|2\.1|2\.0|1\.0)$/;
  if (layouts.test(stored)) return stored;
  const technicalText = [download?.filename || '', download?.tags || ''].join(' ')
    .replace(/(?<=(?:DD[P+]?|DDPA|EAC3|AC3|DTS|AAC|FLAC|OPUS|TRUEHD|L?PCM|ATMOS)[.\s_\-]*\d)_([01])(?=\b|_)/ig, '.$1');
  const match = technicalText.match(/(?<!\d)(11\.1\.8|9\.1\.8|9\.1\.6|9\.1\.4|7\.2\.4|7\.2\.2|7\.1\.8|7\.1\.6|7\.1\.4|7\.1\.2|5\.2\.4|5\.1\.6|5\.1\.4|5\.1\.2|3\.1\.2|7\.2|5\.2|7\.1|7\.0|6\.1|6\.0|5\.1|5\.0|4\.1|4\.0|3\.1|3\.0|2\.1|2\.0|1\.0)(?!\d)/i);
  if (match) return match[1];
  if (/\b8CH\b/i.test(technicalText)) return '7.1';
  if (/\b6CH\b/i.test(technicalText)) return '5.1';
  if (/\b(?:STEREO|2CH)\b/i.test(technicalText)) return '2.0';
  if (/\b(?:MONO|1CH)\b/i.test(technicalText)) return '1.0';
  return '';
}
function buildAudioDisplayTag(download, audioValue) {
  const tracks = Array.isArray(download?.audioTracks) ? download.audioTracks : [];
  const explicitTrackLabels = tracks.map(track => {
    const codec = normalizeAudioDisplayLabel(track?.codec);
    if (!codec) return '';
    const channels = detectAudioChannelsForDisplay({ audioChannels: track?.channels || '' });
    const language = String(track?.language || '').trim();
    return codec
      + (channels ? ' + ' + channels : '')
      + (language ? ' (' + language + ')' : '');
  }).filter(Boolean);
  const uniqueTrackLabels = [...new Set(explicitTrackLabels)];
  if (uniqueTrackLabels.length >= 2) return uniqueTrackLabels.join(' / ');

  const audio = normalizeAudioDisplayLabel(audioValue || download?.audio);
  if (!audio) return '';
  const channels = detectAudioChannelsForDisplay(download);
  return channels ? audio + ' + ' + channels : audio;
}

function formatAudioCardLabel(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const parts = raw.split(' + ');
  const codec = (parts.shift() || '').trim();
  const channels = parts.join(' + ');
  const labels = {
    'DDP Atmos':'Dolby Atmos', 'DDP':'Dolby Digital Plus', 'DD':'Dolby Digital',
    'TrueHD Atmos':'Dolby Atmos', 'TrueHD':'Dolby TrueHD',
    'DTS-HD MA':'DTS-HD Master Audio', 'DTS-HD HRA':'DTS-HD High Resolution Audio'
  };
  return (labels[codec] || codec) + (channels ? ' ' + channels : '');
}

function buildTechnicalMetadataTags(info, download) {
  const dl = download || {};
  const videoParts = [
    info?.hdr,
    info?.source,
    info?.codec,
    String(dl.bitDepth || '').trim(),
  ].filter(Boolean);
  if (dl.isIMAX || /\bIMAX\b/i.test(dl.filename || '')) videoParts.push('IMAX');
  if (dl.aspectRatio) videoParts.push('AR ' + dl.aspectRatio);
  const audioTag = buildAudioDisplayTag(dl, info?.audio);
  const parts = [...videoParts];
  if (audioTag) parts.push(audioTag);
  if ((videoParts.length || audioTag) && info?.platform) parts.push(info.platform);
  return parts.join(' · ');
}

function escapeDownloadAttribute(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function normalizeDownloadHttpUrl(value) {
  const raw = String(value || '').trim();
  if (!/^https?:\/\//i.test(raw)) return '';
  try {
    const parsed = new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
    return parsed.href;
  } catch (_) {
    return '';
  }
}

const DOWNLOAD_RESOLVER_DOMAINS = [
  'gdflix.vip', 'gdflix.io', 'gdflix.dev', 'gdflix.to', 'gdflix.one',
  'gdflix.link', 'gdflix.net', 'gdflix.dad', 'gdflix.cfd', 'gdflix.life',
  'gdflix.rest', 'gdflix.me', 'gdflix.xyz', 'gdflix.lol', 'gdflix.live',
  'gdflix.art', 'gdflix.click', 'gdflix.space', 'gdflix.fit', 'gdflix.cam',
  'gdlink.dev',
  'hubcloud.foo', 'hubcloud.one', 'hubcloud.art', 'hubcloud.cx',
  'hubcloud.lol', 'hubcloud.bz', 'hubcloud.club', 'hubcloud.in',
  'hubcloud.to', 'hubcloud.work', 'hubcloud.zone', 'hubcloud.dev',
  'hubcloud.me', 'hubcloud.best', 'hubcloud.ist', 'hubcloud.mov',
  'hubcloud.dad', 'hubcloud.fit', 'hubcloud.vip', 'hubcloud.cam',
  'hubcloud.day', 'hubcloud.lat', 'hubcloud.ink',
  'drivehub.dev', 'drivehub.to', 'drivehub.in', 'drivehub.online',
  'drivehub.cfd', 'drivehub.vip',
  'tmbcloud.dev', 'tmbcloud.online', 'tmbcloud.cloud', 'tmbcloud.lol',
  'drivenext.cfd', 'drivenext.store',
  '4x4tools.cfd',
  // Public Bypass.City supported shortlink hosts. Keep aligned with
  // utils/bypass-city.js so downloads from these pages use the backend adapter.
  'adshnk.com', 'adshrink.it', 'shrink-service.it', 'adfoc.us',
  'boost.ink', 'bst.gg', 'bst.wtf', 'booo.st', 'boost.fusedgt.com',
  'empebau.eu', 'is.gd', 'leasurepartment.xyz', 'letsboost.net', 'mboost.me',
  'linkvertise.com', 'linkvertise.download', 'linkvertise.net',
  'link-center.net', 'link-target.net', 'link-hub.net', 'link-to.net',
  'direct-link.net', 'file-link.net', 'rekonise.com', 'rkns.link',
  'shorte.st', 'sh.st', 'gestyy.com', 'destyy.com',
  'social-unlock.com', 'socialwolvez.com', 'sub1s.com', 'sub2get.com',
  'subtolink.com', 'sub2unlock.com', 'unlocknow.net', 'v.gd', 'justpaste.it',
  'loot-link.com', 'loot-link.co', 'loot-link.org', 'loot-link.net', 'loot-link.info',
  'loot-links.com', 'loot-links.co', 'loot-links.org', 'loot-links.net', 'loot-links.info',
  'lootlinks.com', 'lootlinks.co', 'lootlinks.org', 'lootlinks.net', 'lootlinks.info',
  'lootdest.com', 'lootdest.co', 'lootdest.org', 'lootdest.net', 'lootdest.info',
  'links-loot.com', 'links-loot.co', 'linksloot.com', 'linksloot.co',
  // AdLinkFly hidden-form providers (normal forms only; challenge pages stop).
  'gplinks.co', 'gplinks.in', 'gplinks.io', 'gplinks.pro', 'gplinks.com',
  'shrinkme.io', 'shrinkme.us', 'shrinkme.site', 'shrinkme.cc',
  'shrinkme.vip', 'shrinkme.dev', 'shrinkme.ink', 'shrinkme.click',
  'droplink.co', 'rocklinks.in', 'lksfy.in', 'lksfy.com',
  'linkshortify.in', 'linkshortify.com', 'vplink.in', 'arolinks.com',
  'ouo.io', 'ouo.press', 'linkspy.cc', '1shortlink.com', '1short.io',
];
const DOWNLOAD_RESOLVER_HOST_CACHE = new Map();

function isGdflixResolverUrl(value) {
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return false;
    const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (DOWNLOAD_RESOLVER_HOST_CACHE.has(hostname)) return DOWNLOAD_RESOLVER_HOST_CACHE.get(hostname);
    let matched = hostname === 'itsfriday.apexes.workers.dev';
    if (!matched) {
      for (const domain of DOWNLOAD_RESOLVER_DOMAINS) {
        if (hostname === domain || hostname.endsWith('.' + domain)) {
          matched = true;
          break;
        }
      }
    }
    if (DOWNLOAD_RESOLVER_HOST_CACHE.size > 256) DOWNLOAD_RESOLVER_HOST_CACHE.clear();
    DOWNLOAD_RESOLVER_HOST_CACHE.set(hostname, matched);
    return matched;
  } catch (_) {
    return false;
  }
}

// ── Flat-list download section ─────────────────────────────────────────────────
function buildDownloadSection(rawDownloads, fallbackLang, mediaType) {
  if (!rawDownloads || rawDownloads.length === 0) return '';

  const toMB = s => { if (!s) return 0; const n = parseFloat(s); return /GB/i.test(s) ? n*1024 : (n||0); };

  function normalizeSourceLabel(value) {
    const s = String(value || '').toUpperCase()
      .replace(/\.(?:MKV|MP4|M4V|WEBM|AVI|MOV|TS|M2TS|ISO)$/i, '');
    if (/\bREMUX\b/.test(s)) return 'REMUX';
    if (/\b(?:BLU[.\s_-]?RAY|BLURAY|BDRIP|BRRIP|BD[ ._-]?(?:25|50)|BDMV)\b/.test(s)) return 'BluRay';
    if (/\bDVD[.\s_-]?9\b/.test(s)) return 'DVD9';
    if (/\bDVD[.\s_-]?5\b/.test(s)) return 'DVD5';
    if (/\bWEB[.\s_-]?DL\b|\bWEBDL\b/.test(s)) return 'WEB-DL';
    if (/\bWEB[.\s_-]?RIP\b|\bWEBRIP\b/.test(s)) return 'WEBRip';
    if (/\bHDTV\b/.test(s)) return 'HDTV';
    if (/\bPDTV\b/.test(s)) return 'PDTV';
    if (/\bDSAT\b|\bSAT[._\s-]?RIP\b|\bSATRIP\b/.test(s)) return 'SATRip';
    if (/\bHDRIP\b|\bHD[.\s_-]?RIP\b/.test(s)) return 'HDRip';
    if (/\bDVDRIP\b|\bDVD\b/.test(s)) return 'DVD';
    if (/\bDVDSCR\b|\bDVD[._-]?SCR\b/.test(s)) return 'DVDScr';
    if (/\bHDCAM\b/.test(s)) return 'HDCAM';
    if (/\b(?:CAMRIP|CAM)\b/.test(s)) return 'CAM';
    if (/\bHDTS\b/.test(s)) return 'HDTS';
    if (/\b(?:TELESYNC|TS)\b/.test(s)) return 'TS';
    if (/\b(?:TELECINE|TC)\b/.test(s)) return 'TC';
    if (/\bR5\b/.test(s)) return 'R5';
    if (/\bVHS[._\s-]?RIP\b|\bVHSRIP\b/.test(s)) return 'VHSRip';
    if (/\bPPV\b/.test(s)) return 'PPV';
    return '';
  }

  // ─ Per-file metadata detection ───────────────────────────────────────────
  function parseDlInfo(dl) {
    const fn   = dl.filename || '';
    const tags = (dl.tags || '').toLowerCase();


    const languageInfo = detectDownloadLanguageInfo(dl);
    const detectedLangs = languageInfo.languages;
    const languageType = languageInfo.languageType;
    const isMulti = languageType === 'Multi';
    // Keep each download row compact on mobile: names for Single, type only for Dual/Multi.
    const langLabel = languageType === 'Multi' ? 'MULTi'
      : languageType === 'Dual' ? 'DUAL'
      : detectedLangs.length ? detectedLangs[0] : '';

    let res = dl.quality || 'HD';
    // Override from filename if filename has explicit quality token
    if (/4320p|\b8k\b/i.test(fn) || /\b8k\b/i.test(tags)) res = '8K';
    else if (/2160p|\b4k\b|\buhd\b/i.test(fn) || /\b4k\b/i.test(tags)) res = '4K';
    else if (/1440p|\b2k\b|\bqhd\b/i.test(fn)) res = '1440p';
    else if (/1080p|\bBD[._-]?(?:50|25)\b|\bBDMV\b/i.test(fn)) res = '1080p';
    else if (/720p/i.test(fn))  res = '720p';
    else if (/576p/i.test(fn))  res = '576p';
    else if (/540p/i.test(fn))  res = '540p';
    else if (/480p/i.test(fn))  res = '480p';
    else if (/360p/i.test(fn))  res = '360p';
    else if (/240p/i.test(fn))  res = '240p';
    // dl.quality already set above as fallback when filename has no quality

    // HDR: DB-stored field first, then detect from filename
    let hdr = dl.hdr || '';
    if (!hdr) {
      const hasDV = /\bdolby[\s._-]*vision\b|\bdovi\b|(?:^|[.\s_\-+|(\[])dv(?=$|[.\s_\-+|)\]])/i.test(fn);
      const hasHDR10P = /hdr10\+|hdr10p/i.test(fn);
      const hasHDR10 = !hasHDR10P && /\bhdr10\b/i.test(fn);
      const hasHDR = !hasHDR10P && !hasHDR10 && /\bhdr\b/i.test(fn);
      if (hasDV && hasHDR10P) hdr = 'Dolby Vision + HDR10+';
      else if (hasDV && hasHDR10) hdr = 'Dolby Vision + HDR10';
      else if (hasDV) hdr = 'DV';
      else if (hasHDR10P) hdr = 'HDR10+';
      else if (hasHDR10) hdr = 'HDR10';
      else if (hasHDR) hdr = 'HDR';
      else if (/\bhlg\b/i.test(fn)) hdr = 'HLG';
      else if (/\bsdr\b/i.test(fn)) hdr = 'SDR';
    }

    // Codec: DB-stored field first, then detect from filename
    let codec = dl.codec || '';
    if (!codec || codec === 'Other') {
      codec = '';
      if      (/\bvvc\b|h\.?266|x266/i.test(fn)) codec = 'VVC';
      else if (/\bav1\b/i.test(fn))             codec = 'AV1';
      else if (/\bvp9\b/i.test(fn))             codec = 'VP9';
      else if (/\bvp8\b/i.test(fn))             codec = 'VP8';
      else if (/hevc|h\.?265|x265/i.test(fn))   codec = 'HEVC';
      else if (/\bavc\b|h\.?264|x264/i.test(fn)) codec = 'AVC';
      else if (/\bprores\b/i.test(fn))          codec = 'ProRes';
      else if (/\bvc[._-]?1\b/i.test(fn))       codec = 'VC-1';
      else if (/\bmpeg[._-]?2\b/i.test(fn))     codec = 'MPEG-2';
      else if (/\bmpeg[._-]?4\b/i.test(fn))     codec = 'MPEG-4';
      else if (/\bxvid\b/i.test(fn))            codec = 'Xvid';
      else if (/\bdivx\b/i.test(fn))            codec = 'DivX';
    }
    // Normalize stored codec values
    if (codec && /hevc|h\.265|x265/i.test(codec))      codec = 'HEVC';
    else if (codec && /avc|h\.264|x264/i.test(codec))  codec = 'AVC';
    else if (codec && /av1/i.test(codec))               codec = 'AV1';

    // Normalize source labels in legacy rows and infer missing values from filenames.
    let source = normalizeSourceLabel(fn) || normalizeSourceLabel(dl.source) || normalizeSourceLabel(tags);

    // Audio: preserve stored metadata first, then recognize common release-codec aliases.
    let audio = dl.audio || '';
    if (!audio) {
      const hasDDPA = /\bddp[.\s_-]*a(?:tmos)?(?=\d|[.\s_\-+)]|$)/i.test(fn);
      if (/truehd/i.test(fn)) audio = /\batmos\b/i.test(fn) ? 'TrueHD Atmos' : 'TrueHD';
      else if (/dts[:.\s_-]?x\b/i.test(fn)) audio = 'DTS:X';
      else if (/dts[.\s_-]?hd[.\s_-]?ma\b|dts[.\s_-]?hd[.\s_-]?master[.\s_-]*audio\b/i.test(fn)) audio = 'DTS-HD MA';
      else if (/dts[.\s_-]?hd[.\s_-]?(?:hra|hr)\b|dts[.\s_-]?hd[.\s_-]*high[.\s_-]*resolution[.\s_-]*audio\b/i.test(fn)) audio = 'DTS-HD HRA';
      else if (/dts[.\s_-]?hd\b/i.test(fn)) audio = 'DTS-HD';
      else if (/dts[.\s_-]?es\b/i.test(fn)) audio = 'DTS-ES';
      else if (/dts[.\s_-]?96[.\s_-]?24\b/i.test(fn)) audio = 'DTS 96/24';
      else if (/dts[.\s_-]?express\b/i.test(fn)) audio = 'DTS Express';
      else if (/dolby[.\s_-]*digital[.\s_-]*ex|\bdd[.\s_-]*ex\b/i.test(fn)) audio = 'DD-EX';
      else if (/e[.\s_-]?ac[.\s_-]?3[.\s_-]*joc\b|\bddp[.\s_-]*joc\b/i.test(fn)) audio = 'EAC3 JOC';
      else if (hasDDPA || /e[.\s_-]?ac[.\s_-]?3|\bddp\+?|\bdd\+|dolby[.\s_-]*digital[.\s_-]*plus/i.test(fn)) audio = (hasDDPA || /\batmos\b/i.test(fn)) ? 'DDP Atmos' : 'DDP';
      else if (/\bdts\b/i.test(fn)) audio = 'DTS';
      else if (/\bac[.\s_-]?3\b|\bdd(?=\d|[.\s_\-+)]|$)|dolby[.\s_-]*digital/i.test(fn)) audio = 'DD';
      else if (/\bac[.\s_-]?4\b/i.test(fn)) audio = 'AC4';
      else if (/\bmpeg[.\s_-]*h(?:[.\s_-]*3d)?\b/i.test(fn)) audio = 'MPEG-H';
      else if (/\bauro[.\s_-]?3d\b/i.test(fn)) audio = 'Auro-3D';
      else if (/\bhe[.\s_-]?aac[.\s_-]?v?2\b|\bheaacv?2\b/i.test(fn)) audio = 'HE-AAC v2';
      else if (/\bhe[.\s_-]?aac\b|\bheaac\b/i.test(fn)) audio = 'HE-AAC';
      else if (/\baac[.\s_-]?lc\b/i.test(fn)) audio = 'AAC-LC';
      else if (/\baac\b/i.test(fn)) audio = 'AAC';
      else if (/\bflac\b/i.test(fn)) audio = 'FLAC';
      else if (/\bopus\b/i.test(fn)) audio = 'Opus';
      else if (/\balac\b/i.test(fn)) audio = 'ALAC';
      else if (/\blpcm\b/i.test(fn)) audio = 'LPCM';
      else if (/\bpcm\b/i.test(fn)) audio = 'PCM';
      else if (/\bvorbis\b/i.test(fn)) audio = 'Vorbis';
      else if (/\bmp3\b|mpeg[.\s_-]*1[.\s_-]*layer[.\s_-]*iii/i.test(fn)) audio = 'MP3';
      else if (/\bmp2\b|mpeg[.\s_-]*1[.\s_-]*layer[.\s_-]*ii/i.test(fn)) audio = 'MP2';
      else if (/\bmlp\b/i.test(fn)) audio = 'MLP';
      else if (/\bwma[.\s_-]*lossless\b/i.test(fn)) audio = 'WMA Lossless';
      else if (/\bwma[.\s_-]*pro\b/i.test(fn)) audio = 'WMA Pro';
      else if (/\bwma\b/i.test(fn)) audio = 'WMA';
      else if (/\batrac(?:3(?:plus)?|advanced[.\s_-]*lossless)?\b/i.test(fn)) audio = 'ATRAC';
      else if (/\bdra\b/i.test(fn)) audio = 'DRA';
      else if (/\brealaudio\b|\breal[.\s_-]*audio\b/i.test(fn)) audio = 'RealAudio';
      else if (/\bspeex\b/i.test(fn)) audio = 'Speex';
      else if (/\bamr[.\s_-]*(?:wb|nb)\b/i.test(fn)) audio = fn.match(/\bamr[.\s_-]*(?:wb|nb)\b/i)[0].replace(/[.\s_-]+/g, '-').toUpperCase();
    }


    let platform = '';
    if      (/ nf[.\- ]|netflix/i.test(fn))                  platform = 'NF';
    else if (/ amzn[.\- ]|amazon/i.test(fn))                  platform = 'AMZ';
    else if (/ dsnp[.\- ]|disney|hotstar|jio/i.test(fn))      platform = 'Jio·Hot';
    else if (/ mmax[.\- ]|\bmax\b/i.test(fn))                 platform = 'MAX';
    else if (/ aha[.\- ]/i.test(fn))                          platform = 'AHA';
    else if (/ zee[.\- ]|zee5/i.test(fn))                     platform = 'ZEE5';
    else if (/ sny[.\- ]|sonyliv/i.test(fn))                  platform = 'Sony';
    else if (/ atv[.\- ]|appletv|apple/i.test(fn))            platform = 'ATV';

    // ── DB-stored field fallbacks (when filename is absent or too short to parse) ─
    if (!codec  && dl.codec && dl.codec !== 'Other') codec = dl.codec;
    if (!audio  && dl.audio)  audio  = dl.audio;
    if (!hdr    && dl.hdr)    hdr    = dl.hdr;
    if (!source && dl.source) source = dl.source;
    // Normalize codec stored values
    if (codec && /hevc|h\.265|x265/i.test(codec))      codec = 'HEVC';
    else if (codec && /avc|h\.264|x264/i.test(codec))  codec = 'AVC';
    else if (codec && /av1/i.test(codec))               codec = 'AV1';

    return { lang: langLabel, languages: detectedLangs, languageType, languageCount: detectedLangs.length, res, hdr, codec, source, audio, platform, isMulti,
             season: dl.season || null, episode: dl.episode || null };
  }

  // ─ Flatten all (dl, link) → individual rows — one row per URL ─────────────
  // Each URL is shown as its own download row.
  // Filename is displayed on each row so different file variants are distinguishable.
  const rows = [];
  const seenUrls = new Set();
  const HOST_RANK = {
    'GDFlix':0,'GDFLix':0,'HubCloud':1,'FilePress':2,'DTFlix':3,'TMBCloud':4,
    'DriveNext':5,'FileBee':6,'AppDrive':7,'BuzzHeavier':8,'PixelDrain':9,
    'StreamTape':10,'MixDrop':11,'DoodStream':12,'1Fichier':13,'CatBox':14,
    'Direct':15,'Download':99
  };

  rawDownloads.forEach(dl => {
    if (!dl.links || dl.links.length === 0) return;
    const info = parseDlInfo(dl);

    const techTags = buildTechnicalMetadataTags(info, dl);

    // Cleaned display filename (strip inline size bracket — size shown separately)
    let displayName = (dl.filename || '').trim();
    if (dl.size) displayName = displayName.replace(/\s*\[[\d.,]+ ?(GB|MB)\]\s*/gi, '').trim();

    dl.links.forEach(link => {
      const url = normalizeDownloadHttpUrl(link.url);
      if (!url || seenUrls.has(url)) return;
      seenUrls.add(url);
      // Resolve host from stored field or classify from URL
      let hostLabel = link.host || '';
      if (!hostLabel || hostLabel === 'Direct') {
        try {
          const hn = new URL(url).hostname.toLowerCase();
          if (/gdflix/.test(hn))      hostLabel = 'GDFlix';
          else if (/hubcloud/.test(hn)) hostLabel = 'HubCloud';
          else if (/filepress|fpgo/.test(hn)) hostLabel = 'FilePress';
          else if (/filebee/.test(hn)) hostLabel = 'FileBee';
          else if (/drivenext/.test(hn)) hostLabel = 'DriveNext';
          else if (/4x4tools/.test(hn))  hostLabel = '4x4DL';
          else if (/tmbcloud/.test(hn))  hostLabel = 'TMBCloud';
          else if (/appdrive/.test(hn)) hostLabel = 'AppDrive';
          else if (/drivehub/.test(hn)) hostLabel = 'DriveHub';
          else if (/pixeldrain/.test(hn)) hostLabel = 'PixelDrain';
          else if (/streamtape/.test(hn)) hostLabel = 'StreamTape';
          else if (/mixdrop/.test(hn)) hostLabel = 'MixDrop';
          else if (/doodstream|dood\./.test(hn)) hostLabel = 'DoodStream';
          else if (/buzzheavier/.test(hn)) hostLabel = 'BuzzHeavier';
          else if (/1fichier/.test(hn)) hostLabel = '1Fichier';
          else if (/catbox/.test(hn)) hostLabel = 'CatBox';
          else if (/krakenfiles/.test(hn)) hostLabel = 'KrakenFiles';
          else hostLabel = hostLabel || 'Direct';
        } catch(_) { hostLabel = hostLabel || 'Direct'; }
      }
      rows.push({
        quality:     info.res,
        size:        dl.size || '',
        host:        hostLabel,
        url,
        filename:    dl.filename || '',
        displayName,
        techTags,
        hdr:         info.hdr,
        source:      info.source,
        codec:       info.codec,
        audioTag:    buildAudioDisplayTag(dl, info.audio),
        bitDepth:    String(dl.bitDepth || '').trim(),
        platform:    info.platform,
        lang:        info.lang,
        languages:   info.languages || [],
        languageType: info.languageType,
        languageCount: info.languageCount,
        isMulti:     info.isMulti,
        isRepack:    !!dl.isRepack || /\bre[\s._-]?pack\b/i.test(String(dl.releaseType || '') + ' ' + (dl.filename || '')),
        releaseType: dl.releaseType || '',
        isIMAX:      !!dl.isIMAX || /\bIMAX\b/i.test(String(dl.filename || '')),
        aspectRatio: dl.aspectRatio || '',
        sourceDate:  dl.sourceDate || dl.date || '',
        rank:        HOST_RANK[hostLabel] ?? 99,
        season:      dl.season,
        episode:     dl.episode,
        isSeasonPack: !!dl.isSeasonPack || (dl.season != null && dl.episode == null),
      });
    });
  });

  if (rows.length === 0) return '';

  // ─ Sort: episode → resolution → numeric size desc → language → host ───────
  const Q_ORDER = {'8K':0,'4K':1,'2160p':1,'1440p':2,'1080p':3,'720p':4,'576p':5,'540p':6,'480p':7,'360p':8,'240p':9,'HD':10};

  // Language priority is deliberately a tie-breaker, not a primary grouping.
  // This lets larger Telugu/Hindi files rank above smaller MULTI files.
  const LANG_ORDER = { 'multi':0, 'telugu':1, 'tamil':2, 'hindi':3, 'malayalam':4, 'kannada':5 };
  function langPriority(lang, languageType) {
    if (!lang) return 99;
    const l = String(lang).toLowerCase();
    if (languageType === 'Multi' || languageType === 'Dual' || /multi|dual|4-in-1|5-in-1/i.test(l)) return 0;
    for (const [key, val] of Object.entries(LANG_ORDER)) { if (l.includes(key)) return val; }
    return 99;
  }

  // Convert every supported file-size unit to bytes before comparing.
  // Unsuffixed legacy values and numeric values retain the old MB interpretation.
  function telegramDateToMs(value) {
    if (!value) return 0;
    const raw = String(value).trim();
    if (/^\d{10,13}$/.test(raw)) {
      const numeric = Number(raw);
      return numeric < 1e12 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function sizeToBytes(value) {
    if (value == null || value === '') return 0;
    if (typeof value === 'number') {
      return Number.isFinite(value) && value > 0 ? value * 1024 ** 2 : 0;
    }

    const normalized = String(value).replace(/,/g, '').trim();
    const match = normalized.match(/(\d+(?:\.\d+)?)\s*(TB|TIB|GB|GIB|MB|MIB|KB|KIB|BYTES?|B)?/i);
    if (!match) return 0;

    const amount = Number(match[1]);
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    const unit = (match[2] || 'MB').toUpperCase();
    const power = unit.startsWith('T') ? 4
      : unit.startsWith('G') ? 3
      : unit.startsWith('M') ? 2
      : unit.startsWith('K') ? 1 : 0;
    return amount * (1024 ** power);
  }

  // Prepare sort keys once instead of parsing dates, sizes and language labels
  // repeatedly from inside the O(n log n) comparison callback.
  rows.forEach(row => {
    row._sortSeasonEpisode = (Number(row.season) || 0) * 1000 + (Number(row.episode) || 0);
    row._sortQuality = Q_ORDER[row.quality] ?? 9;
    row._sortSourceDate = telegramDateToMs(row.sourceDate);
    row._sortSizeBytes = sizeToBytes(row.size);
    row._sortLanguage = langPriority(row.lang, row.languageType);
  });

  rows.sort((a, b) => {
    // 1. Preserve season/episode ordering for series.
    if ((a.season != null || b.season != null) && a._sortSeasonEpisode !== b._sortSeasonEpisode) {
      return a._sortSeasonEpisode - b._sortSeasonEpisode;
    }
    // 2. Keep resolution tiers intact: 4K > 1080p > 720p ...
    if (a._sortQuality !== b._sortQuality) return a._sortQuality - b._sortQuality;
    // 3. Keep a same-resolution repack ahead of its older main/original release.
    if (a.isRepack !== b.isRepack) return a.isRepack ? -1 : 1;
    // Within repacks of this resolution, prefer the newest Telegram upload.
    if (a.isRepack && b.isRepack && a._sortSourceDate !== b._sortSourceDate) {
      return b._sortSourceDate - a._sortSourceDate;
    }
    // 4. Compare actual byte counts first within a release class.
    if (a._sortSizeBytes !== b._sortSizeBytes) return b._sortSizeBytes - a._sortSizeBytes;
    // 5. Language is only used when file sizes tie.
    if (a._sortLanguage !== b._sortLanguage) return a._sortLanguage - b._sortLanguage;
    // 6. Retain the existing provider preference as the final tie-breaker.
    return a.rank - b.rank;
  });

  // ─ Filter pills (quality order: 4K > 1080p > 720p > 480p > 360p > HD) ──────
  const Q_PILL_ORDER = ['8K','4K','2160p','1440p','1080p','720p','576p','540p','480p','360p','240p','HD'];
  const quals = [...new Set(rows.map(r => r.quality))]
    .sort((a, b) => (Q_PILL_ORDER.indexOf(a) < 0 ? 99 : Q_PILL_ORDER.indexOf(a)) - (Q_PILL_ORDER.indexOf(b) < 0 ? 99 : Q_PILL_ORDER.indexOf(b)));
  const pillsHtml = quals.length > 1
    ? `<div class="dl-filter-pills">
        <button class="dl-pill active" data-filter="all" onclick="dlFilter(this,'all')">All</button>
        ${quals.map(q=>`<button class="dl-pill" data-filter="${escapeDownloadAttribute(q)}" onclick="dlFilter(this,this.dataset.filter)">${escapeDownloadAttribute(q)}</button>`).join('')}
       </div>`
    : '';

  // ─ HDR badge palette ─────────────────────────────────────────────────────
  const HDR_COLORS = {
    'Dolby Vision + HDR10+':{bg:'rgba(168,85,247,0.18)', border:'rgba(168,85,247,0.45)', text:'#c084fc'},
    'Dolby Vision + HDR10': {bg:'rgba(168,85,247,0.16)', border:'rgba(168,85,247,0.42)', text:'#c084fc'},
    'Dolby Vision + HDR':   {bg:'rgba(168,85,247,0.15)', border:'rgba(168,85,247,0.4)',  text:'#c084fc'},
    'Dolby Vision':         {bg:'rgba(168,85,247,0.15)', border:'rgba(168,85,247,0.4)',  text:'#c084fc'},
    'DV':    {bg:'rgba(168,85,247,0.15)',  border:'rgba(168,85,247,0.4)',  text:'#c084fc'},
    'HDR10+':{bg:'rgba(245,158,11,0.15)',  border:'rgba(245,158,11,0.4)',  text:'#fbbf24'},
    'HDR10': {bg:'rgba(59,130,246,0.15)',  border:'rgba(59,130,246,0.4)',  text:'#60a5fa'},
    'HDR':   {bg:'rgba(59,130,246,0.10)',  border:'rgba(59,130,246,0.3)',  text:'#93c5fd'},
    'HLG':   {bg:'rgba(16,185,129,0.12)',  border:'rgba(16,185,129,0.35)', text:'#34d399'},
    'SDR':   {bg:'rgba(107,114,128,0.15)', border:'rgba(107,114,128,0.4)', text:'#9ca3af'},
  };

  // ─ Build metadata-first file cards grouped by resolution. ─
  const QUALITY_DESCRIPTIONS = {
    '8K':'8K Ultra HD', '4K':'Ultra HD', '2160p':'Ultra HD',
    '1440p':'QHD', '1080p':'Full HD', '720p':'HD',
    '576p':'SD', '540p':'SD', '480p':'SD', '360p':'SD', '240p':'SD', 'HD':'HD'
  };
  const qualityCounts = rows.reduce((counts, row) => {
    const key = row.quality || 'HD';
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {});
  const isSeriesDownloadList = ['series', 'anime', 'tv'].includes(String(mediaType || '').toLowerCase());
  const rowsHtml = rows.map((row, index) => {
    const copyText = `${row.displayName}${row.size ? ` - [${row.size}]` : ''}\n${row.url}\n\n~janiXloop`;
    const escapedCopy = escapeDownloadAttribute(copyText);
    const escapedUrl = escapeDownloadAttribute(row.url);
    const resolverAttrs = isGdflixResolverUrl(row.url) ? ' data-resolve-download="true"' : '';

    const safeQuality = escapeDownloadAttribute(row.quality);
    const safeHost = escapeDownloadAttribute(row.host);
    const safeSize = escapeDownloadAttribute(row.size);
    const safeHdr = escapeDownloadAttribute(String(row.hdr || '').replace(/^DV$/i, 'Dolby Vision'));
    const safeTechTags = escapeDownloadAttribute(row.techTags);
    const safeSource = escapeDownloadAttribute(String(row.source || '').replace(/^BluRay$/i, 'Blu-ray'));
    const safeCodec = escapeDownloadAttribute(row.codec || '');
    const safeBitDepth = escapeDownloadAttribute(row.bitDepth || '');
    const safePlatform = escapeDownloadAttribute(row.platform || '');
    const safeAspectRatio = escapeDownloadAttribute(row.aspectRatio || '');
    const safeAudio = escapeDownloadAttribute(formatAudioCardLabel(row.audioTag));
    const languageNames = Array.isArray(row.languages) ? row.languages : [];
    const languageSummary = languageNames.length
      ? languageNames.slice(0, 3).join(', ') + (languageNames.length > 3 ? ' +' + (languageNames.length - 3) : '')
      : (row.lang || '');
    const safeLanguages = escapeDownloadAttribute(languageSummary);
    const startsQualityGroup = index === 0 || rows[index - 1].quality !== row.quality;
    const endsQualityGroup = index === rows.length - 1 || rows[index + 1].quality !== row.quality;
    const description = QUALITY_DESCRIPTIONS[row.quality] || 'Video';
    const groupStart = startsQualityGroup
      ? `<section class="dl-quality-group" data-quality-group="${safeQuality}">
          <div class="dl-quality-heading">
            <span class="dl-quality-chip">${safeQuality}</span>
            <span class="dl-quality-description">${escapeDownloadAttribute(description)}</span>
            <span class="dl-meta-separator" aria-hidden="true">·</span>
            <span class="dl-quality-count">${qualityCounts[row.quality]} ${qualityCounts[row.quality] === 1 ? 'file' : 'files'}</span>
          </div>
          <div class="dl-rows-list">`
      : '';
    const groupEnd = endsQualityGroup ? '</div></section>' : '';

    const hdrC   = row.hdr && HDR_COLORS[row.hdr] ? HDR_COLORS[row.hdr] : null;
    const hdrBadge = row.hdr
      ? `<span class="dl-row-hdr"${hdrC ? ` style="background:${hdrC.bg};border:1px solid ${hdrC.border};color:${hdrC.text}"` : ''}>${safeHdr}</span>`
      : '';
    const sourceIcon = /WEB/i.test(row.source || '')
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.2 18.5h11.4a4.4 4.4 0 0 0 .5-8.8 6.2 6.2 0 0 0-11.8-1.1 4.9 4.9 0 0 0-.1 9.9Z"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.2"/><circle cx="12" cy="12" r="3.1"/><path d="M12 2.8v6.1M21.2 12h-6.1M12 21.2v-6.1M2.8 12h6.1"/></svg>';
    const sourceBadge = safeSource
      ? `<span class="dl-source-mark"><span class="dl-source-icon">${sourceIcon}</span>${safeSource}</span>`
      : '';
    const audioBadge = safeAudio
      ? `<span class="dl-row-audio"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3Z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>${safeAudio}</span>`
      : '';
    const imaxBadge = row.isIMAX ? '<span class="dl-row-feature">IMAX</span>' : '';

    const seBadge = (row.season || row.episode)
      ? `<span class="dl-row-se">${escapeDownloadAttribute(row.season ? 'S' + String(row.season).padStart(2,'0') : '')}${escapeDownloadAttribute(row.episode ? 'E' + String(row.episode).padStart(2,'0') : '')}</span>`
      : '';

    const langText = formatDownloadLanguageLabel(row.languageType, row.lang);
    const langBadge = langText
      ? `<span class="dl-row-lang">${escapeDownloadAttribute(langText)}</span>`
      : '';
    const repackBadge = row.isRepack
      ? '<span class="dl-row-feature" title="Repack release">REPACK</span>'
      : '';
    const secondaryParts = [
      row.size ? `<strong class="dl-meta-size">${safeSize}</strong>` : '',
      safeCodec ? `<span class="dl-meta-item">${safeCodec}</span>` : '',
      safeBitDepth ? `<span class="dl-meta-item">${safeBitDepth}-bit</span>` : '',
      safeAspectRatio ? `<span class="dl-meta-item">AR ${safeAspectRatio}</span>` : '',
      safeLanguages ? `<span class="dl-meta-language">${safeLanguages}</span>` : '',
      safePlatform ? `<span class="dl-meta-platform">${safePlatform}</span>` : '',
      safeHost ? `<span class="dl-meta-host">${safeHost}</span>` : ''
    ].filter(Boolean).join('<span class="dl-meta-separator" aria-hidden="true">·</span>');

    return `
      ${groupStart}
      <div class="dl-row" data-quality="${safeQuality}" data-size-mb="${toMB(row.size).toFixed(2)}">
        <div class="dl-row-info">
          <div class="dl-row-primary">
            ${seBadge}${sourceBadge}${hdrBadge}${audioBadge}${imaxBadge}${repackBadge}
          </div>
          ${secondaryParts ? `<div class="dl-row-secondary">${secondaryParts}</div>` : ''}
        </div>
        <div class="dl-row-actions">
          <button class="dl-copy-btn" title="Copy link" data-copy-text="${escapedCopy}" onclick="copyLink(this,this.dataset.copyText)">
            <svg class="icon-copy" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
            <svg class="icon-check" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="display:none" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>
          </button>
          <a href="${escapedUrl}" target="_blank" rel="noopener noreferrer" class="dl-download-btn"${resolverAttrs} aria-label="Download ${escapeDownloadAttribute(row.displayName || row.quality || 'file')}">
            <svg class="dl-download-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/></svg>
            <span class="dl-download-label">Download</span>
            <span class="dl-button-spinner" aria-hidden="true"></span>
          </a>
        </div>
      </div>
      ${groupEnd}`;
  }).join('');

  const copyAllButtonHtml = isSeriesDownloadList ? '' :
    '<button class="wp-copy-all-btn dl-copy-all-btn" type="button" onclick="copyAllDownloadLinks(this)">Copy All</button>';
  const sizeSortHtml = `
    <div class="dl-size-sort-controls" role="group" aria-label="Sort download links by file size">
      <button class="dl-size-sort-btn" type="button" data-size-sort="largest" aria-pressed="false" onclick="dlSortBySize(this,'largest')" title="Largest files first">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12M3.5 9.5 8 14l4.5-4.5"/></svg><span>Largest</span>
      </button>
      <button class="dl-size-sort-btn" type="button" data-size-sort="smallest" aria-pressed="false" onclick="dlSortBySize(this,'smallest')" title="Smallest files first">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 14V2M3.5 6.5 8 2l4.5 4.5"/></svg><span>Smallest</span>
      </button>
    </div>`;

  return `
    <div class="dl-list-wrap">
      <div class="dl-list-toolbar">
        <span class="dl-found-count"><span class="dl-found-label">AVAILABLE DOWNLOADS</span><strong>${rows.length}</strong><span>${rows.length !== 1 ? 'links' : 'link'}</span></span>
        <div class="dl-list-toolbar-actions">
          ${copyAllButtonHtml}
          ${sizeSortHtml}
          ${pillsHtml}
        </div>
      </div>
      <div class="dl-rows-list">
        ${rowsHtml}
      </div>
    </div>`;
}



function buildDownloadSkeletonMarkup(rowCount = 3) {
  const count = Math.max(2, Math.min(5, Number(rowCount) || 3));
  const rows = Array.from({ length: count }, () => `
    <div class="dl-skeleton-row" aria-hidden="true">
      <div class="dl-skeleton-copy">
        <span class="dl-skeleton-shape dl-skeleton-source"></span>
        <span class="dl-skeleton-shape dl-skeleton-meta"></span>
        <span class="dl-skeleton-shape dl-skeleton-host"></span>
      </div>
      <div class="dl-skeleton-actions">
        <span class="dl-skeleton-shape dl-skeleton-copy-icon"></span>
        <span class="dl-skeleton-shape dl-skeleton-download-icon"></span>
      </div>
    </div>
  `).join('');

  return `
    <div class="dl-skeleton-wrap" role="status" aria-label="Loading download links">
      <div class="dl-skeleton-toolbar" aria-hidden="true">
        <div class="dl-skeleton-count">
          <span class="dl-skeleton-shape dl-skeleton-kicker"></span>
          <span class="dl-skeleton-shape dl-skeleton-count-number"></span>
        </div>
        <div class="dl-skeleton-toolbar-actions">
          <span class="dl-skeleton-shape dl-skeleton-copy-all"></span>
          <span class="dl-skeleton-shape dl-skeleton-filter"></span>
          <span class="dl-skeleton-shape dl-skeleton-filter"></span>
        </div>
      </div>
      <div class="dl-skeleton-group" aria-hidden="true">
        <div class="dl-skeleton-quality-heading">
          <span class="dl-skeleton-shape dl-skeleton-quality"></span>
          <span class="dl-skeleton-shape dl-skeleton-quality-label"></span>
          <span class="dl-skeleton-shape dl-skeleton-quality-count"></span>
        </div>
        <div class="dl-skeleton-rows">${rows}</div>
      </div>
    </div>
  `;
}

function renderDownloadSectionWithSkeleton(container, headingHtml, downloads, fallbackLang, mediaType, useIdle = false) {
  if (!container) return;
  const token = (container._downloadRenderToken || 0) + 1;
  container._downloadRenderToken = token;
  container.style.display = 'block';
  container.innerHTML = headingHtml + buildDownloadSkeletonMarkup(3);

  const render = () => {
    if (!container.isConnected || container._downloadRenderToken !== token) return;
    const html = buildDownloadSection(downloads || [], fallbackLang || '', mediaType || '');
    if (container._downloadRenderToken !== token) return;

    container.querySelector('.dl-skeleton-wrap')?.remove();
    if (html) {
      const content = document.createElement('div');
      content.className = 'dl-rendered-content';
      content.innerHTML = html;
      container.appendChild(content);
      animateDownloadRowsIn(container);
    } else {
      container.insertAdjacentHTML('beforeend', '<p class="dl-modal-empty">No download links available</p>');
    }
  };

  if (useIdle && typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(render, { timeout: 900 });
  } else if (typeof window.requestAnimationFrame === 'function') {
    // Two frames ensure the skeleton is painted before the parsing/build task.
    window.requestAnimationFrame(() => window.requestAnimationFrame(render));
  } else {
    window.setTimeout(render, 32);
  }
}

function animateDownloadRowsIn(container) {
  if (!container || !container.isConnected) return;
  const reduceMotion = window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion || typeof Element.prototype.animate !== 'function') return;

  // Keep the entrance choreography short and bounded; never animate hundreds
  // of rows at once. Opacity + transform stay on the compositor.
  const rows = Array.from(container.querySelectorAll('.dl-row')).slice(0, 12);
  rows.forEach((row, index) => {
    if (row.dataset.dlEntered === 'true') return;
    row.dataset.dlEntered = 'true';
    row.animate(
      [
        { opacity: 0, transform: 'translate3d(0, 7px, 0) scale(.995)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' }
      ],
      {
        duration: 235,
        delay: Math.min(index, 7) * 14,
        easing: 'cubic-bezier(.2,.8,.2,1)',
        fill: 'backwards'
      }
    );
  });
}

window.toggleAccordion = (i) => {
  const acc = document.getElementById(`dl-acc-${i}`);
  if (!acc) return;
  acc.classList.toggle('open');
};

// ── Quality filter for flat download list ─────────────────────────
window.dlFilter = (btn, quality) => {
  const list = btn.closest('.dl-list-wrap');
  if (!list) return;

  btn.closest('.dl-filter-pills').querySelectorAll('.dl-pill').forEach(p => {
    const active = p === btn;
    p.classList.toggle('active', active);
    p.setAttribute('aria-pressed', String(active));
  });

  const reduceMotion = window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canAnimate = !reduceMotion && typeof Element.prototype.animate === 'function';

  list.querySelectorAll('.dl-quality-group').forEach(group => {
    const previousAnimation = group._dlQualityAnimation;
    const wasAnimating = Boolean(previousAnimation);
    if (previousAnimation) {
      previousAnimation.cancel();
      group._dlQualityAnimation = null;
    }

    const shouldShow = quality === 'all' || group.dataset.qualityGroup === quality;
    if (shouldShow) {
      const wasHidden = group.hidden;
      group.hidden = false;
      if (canAnimate && (wasHidden || wasAnimating)) {
        const animation = group.animate(
          [
            { opacity: 0, transform: 'translate3d(0, 7px, 0) scale(.996)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' }
          ],
          { duration: 195, easing: 'cubic-bezier(.2,.8,.2,1)' }
        );
        group._dlQualityAnimation = animation;
        animation.onfinish = () => {
          if (group._dlQualityAnimation === animation) group._dlQualityAnimation = null;
        };
        animation.oncancel = () => {
          if (group._dlQualityAnimation === animation) group._dlQualityAnimation = null;
        };
      }
    } else if (!group.hidden) {
      if (canAnimate) {
        const animation = group.animate(
          [
            { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
            { opacity: 0, transform: 'translate3d(0, -4px, 0) scale(.997)' }
          ],
          { duration: 145, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' }
        );
        group._dlQualityAnimation = animation;
        animation.onfinish = () => {
          if (group._dlQualityAnimation !== animation) return;
          group.hidden = true;
          group._dlQualityAnimation = null;
          animation.cancel();
        };
        animation.oncancel = () => {
          if (group._dlQualityAnimation === animation) group._dlQualityAnimation = null;
        };
      } else {
        group.hidden = true;
      }
    }
  });
};

// Sort files by size inside each resolution group while keeping 4K / 1080p / 720p sections.
window.dlSortBySize = (btn, direction) => {
  const list = btn.closest('.dl-list-wrap');
  if (!list) return;

  list.querySelectorAll('.dl-size-sort-btn').forEach(button => {
    const active = button === btn;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });

  const descending = direction === 'largest';
  const reduceMotion = window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canAnimateSort = !reduceMotion &&
    typeof Element.prototype.animate === 'function';

  list.querySelectorAll('.dl-quality-group > .dl-rows-list').forEach(rowsList => {
    const rows = Array.from(rowsList.querySelectorAll(':scope > .dl-row'));
    const shouldAnimate = canAnimateSort && rows.length > 1 && rows.length <= 36;

    // FLIP: batch the old measurements, move the nodes in one fragment,
    // then animate transform only. No height or shadow interpolation.
    const firstTops = shouldAnimate
      ? new Map(rows.map(row => {
          if (row._dlSortAnimation) {
            row._dlSortAnimation.cancel();
            row._dlSortAnimation = null;
          }
          return [row, row.getBoundingClientRect().top];
        }))
      : null;

    rows.sort((a, b) => {
      const sizeA = Number(a.dataset.sizeMb) || 0;
      const sizeB = Number(b.dataset.sizeMb) || 0;
      return descending ? sizeB - sizeA : sizeA - sizeB;
    });

    const fragment = document.createDocumentFragment();
    rows.forEach(row => fragment.appendChild(row));
    rowsList.appendChild(fragment);

    if (!shouldAnimate) return;
    rows.forEach(row => {
      const firstTop = firstTops.get(row);
      const lastTop = row.getBoundingClientRect().top;
      const deltaY = firstTop - lastTop;
      if (Math.abs(deltaY) < 1) return;

      const animation = row.animate(
        [
          { transform: `translate3d(0, ${deltaY}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' }
        ],
        { duration: 245, easing: 'cubic-bezier(.2,.8,.2,1)' }
      );
      row._dlSortAnimation = animation;
      animation.onfinish = () => {
        if (row._dlSortAnimation === animation) row._dlSortAnimation = null;
      };
      animation.oncancel = () => {
        if (row._dlSortAnimation === animation) row._dlSortAnimation = null;
      };
    });
  });
};

// ── Download Modal open / close ────────────────────────────────────
window.openDownloadModal = () => {
  const overlay = document.getElementById('dlModalOverlay');
  if (!overlay) return;
  overlay.classList.add('active');
  document.body.style.overflow = 'hidden';
};

window.closeDownloadModal = () => {
  const overlay = document.getElementById('dlModalOverlay');
  if (!overlay) return;
  overlay.classList.remove('active');
  document.body.style.overflow = '';
};


// ── Copy link to clipboard ─────────────────────────────────────────
window.copyLink = (btn, text) => {
  navigator.clipboard.writeText(text).then(() => {
    const iconCopy  = btn.querySelector('.icon-copy');
    const iconCheck = btn.querySelector('.icon-check');
    if (iconCopy)  iconCopy.style.display  = 'none';
    if (iconCheck) iconCheck.style.display = 'block';
    btn.classList.add('copied');
    setTimeout(() => {
      if (iconCopy)  iconCopy.style.display  = 'block';
      if (iconCheck) iconCheck.style.display = 'none';
      btn.classList.remove('copied');
    }, 2000);
  }).catch(() => {
    // Fallback for older browsers
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity  = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    btn.classList.add('copied');
    setTimeout(() => btn.classList.remove('copied'), 2000);
  });
};




async function copyTextToClipboard(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {}

  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  field.style.pointerEvents = 'none';
  document.body.appendChild(field);
  field.focus();
  field.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch (_) {}
  field.remove();
  return copied;
}

function showCopyAllFeedback(button, copied, count) {
  if (!button) return;
  const originalLabel = button.dataset.defaultLabel || button.textContent.trim() || 'Copy All';
  button.dataset.defaultLabel = originalLabel;
  button.disabled = true;
  button.classList.toggle('is-copied', copied);
  button.classList.toggle('copy-failed', !copied);
  button.textContent = copied ? `Copied ${count}` : 'Copy failed';
  window.setTimeout(() => {
    button.textContent = originalLabel;
    button.classList.remove('is-copied', 'copy-failed');
    button.disabled = false;
  }, 1800);
}

window.copyAllDownloadLinks = async button => {
  const list = button && button.closest('.dl-list-wrap');
  if (!list) return;
  const entries = Array.from(list.querySelectorAll('.dl-rows-list .dl-row .dl-copy-btn'))
    .map(copyButton => copyButton.dataset.copyText || '')
    .filter(Boolean)
    .map(entry => entry.replace(/\n\n~janiXloop\s*$/i, ''));
  if (!entries.length) return;
  const copied = await copyTextToClipboard(entries.join('\n\n') + '\n\n~janiXloop');
  showCopyAllFeedback(button, copied, entries.length);
};

// Stream selection is handled by the single title-level picker above.

// ── GDFlix resolution: animate in place and only navigate to a verified file ─
let activeDownloadResolutions = 0;
let downloadOverlayToken = 0;

function updateDownloadResolveOverlay(message, visible) {
  const overlay = document.getElementById('dlResolveOverlay');
  const messageEl = document.getElementById('dlResolveMessage');
  if (messageEl && message) messageEl.textContent = message;
  if (!overlay) return;
  overlay.classList.toggle('active', Boolean(visible));
  overlay.setAttribute('aria-hidden', visible ? 'false' : 'true');
  if (visible) overlay.classList.add('is-visible');
  else overlay.classList.remove('is-visible');
}

function setDownloadResolveAction(id, url, label) {
  const action = document.getElementById(id);
  if (!action) return;
  if (!url) {
    action.hidden = true;
    action.removeAttribute('href');
    return;
  }
  action.href = url;
  action.textContent = label;
  action.hidden = false;
}


function showVerifiedDownload(payload) {
  const resolvedUrl = normalizeDownloadHttpUrl(payload && payload.resolvedUrl);
  if (!resolvedUrl || new URL(resolvedUrl).protocol !== 'https:') {
    throw new Error('The resolver returned an invalid destination.');
  }
  setDownloadResolveAction('dlResolveOpenLink', resolvedUrl, 'Open verified direct download');
  const copyButton = document.getElementById('dlResolveCopyLink');
  if (copyButton) copyButton.hidden = false;
  const resolveCard = document.querySelector('.dl-resolve-card');
  if (resolveCard) resolveCard.classList.add('is-success');
  const resolveTitle = document.querySelector('.dl-resolve-title');
  if (resolveTitle) resolveTitle.textContent = 'Your download is ready!';
  updateDownloadResolveOverlay('Verified ' + (payload.optionLabel || 'download') + ' link is ready. You can open it or copy it to share.', true);
}

const resolveDismissButton = document.getElementById('dlResolveDismiss');
if (resolveDismissButton) {
  resolveDismissButton.addEventListener('click', () => updateDownloadResolveOverlay('', false));
}

document.addEventListener('click', async event => {
  const link = event.target && event.target.closest
    ? event.target.closest('a.dl-download-btn[data-resolve-download]')
    : null;
  if (!link || event.defaultPrevented || (event.button != null && event.button !== 0)
      || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  // Stop the original provider navigation before doing anything async.
  // This keeps the user on the watch page while the button/overlay animates.
  event.preventDefault();
  if (link.dataset.resolving === 'true') return;

  const originalUrl = normalizeDownloadHttpUrl(link.href);
  if (!originalUrl) {
    updateDownloadResolveOverlay('This GDFlix link is not a valid HTTP(S) URL.', true);
    return;
  }

  link.dataset.resolving = 'true';
  link.classList.add('dl-resolving');
  link.setAttribute('aria-busy', 'true');
  const label = link.querySelector('.dl-download-label');
  if (label) label.textContent = 'Generating…';

  const resolveCard = document.querySelector('.dl-resolve-card');
  if (resolveCard) resolveCard.classList.remove('is-success');
  const resolveTitle = document.querySelector('.dl-resolve-title');
  if (resolveTitle) resolveTitle.textContent = 'Generating download link';
  setDownloadResolveAction('dlResolveOpenLink', '', '');
  const copyButton = document.getElementById('dlResolveCopyLink');
  if (copyButton) copyButton.hidden = true;
  setDownloadResolveAction('dlResolveOriginalLink', '', '');
  activeDownloadResolutions += 1;
  downloadOverlayToken += 1;
  const thisToken = downloadOverlayToken;
  updateDownloadResolveOverlay('Checking published download mirrors and Index Links…', true);

  let keepOverlayOpen = false;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 75_000);
    let response;
    try {
      response = await fetch('/api/downloads/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: originalUrl }),
        signal: controller.signal,
        cache: 'no-store',
      });
    } finally {
      clearTimeout(timeout);
    }

    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.resolvedUrl) {
      const failure = new Error(payload.message || ('The resolver returned HTTP ' + response.status + '.'));
      failure.code = payload.code || 'RESOLUTION_FAILED';
      throw failure;
    }

    showVerifiedDownload(payload);
  } catch (error) {
    const message = error && error.name === 'AbortError'
      ? 'Resolution timed out. Please retry this file.'
      : (error && error.message) || 'The download destination could not be verified.';

    setDownloadResolveAction(
      'dlResolveOriginalLink',
      originalUrl,
      error && error.code === 'PROVIDER_INTERACTION_REQUIRED'
        ? 'Open provider page to complete Generate Link'
        : 'Open original provider page manually'
    );
    keepOverlayOpen = true;
    if (error && error.code === 'PROVIDER_INTERACTION_REQUIRED') {
      const manualStep = document.getElementById('dlResolveManualStep');
      const manualInput = document.getElementById('dlResolveGeneratedUrl');
      if (manualStep) manualStep.hidden = false;
      if (manualInput) manualInput.value = '';
      updateDownloadResolveOverlay(
        'The provider requires its normal on-site Generate Link step. Open the provider page in a new tab, complete that step yourself, then paste the resulting URL here. XLOOP will only verify the pasted URL; it will not automate ad clicks or bypass the gate.',
        true
      );
      return;
    }
    updateDownloadResolveOverlay(
      'Direct link could not be verified (' + message + '). The original provider page is still available.',
      true
    );
  } finally {
    activeDownloadResolutions = Math.max(0, activeDownloadResolutions - 1);
    delete link.dataset.resolving;
    link.classList.remove('dl-resolving');
    link.removeAttribute('aria-busy');
    if (label) label.textContent = 'Download';

    // Keep the verified-link actions available until the user closes the popup.
    // This avoids hiding Copy/Open before the user can tap them.
  }
}, true);

// ── Open video player modal ────────────────────────────────────────
window.openPlayer = (src, title) => {
  if (src && typeof src === 'object' && window.XloopPlayer) {
    return window.XloopPlayer.open({
      title: src.title || title || '',
      poster: src.poster || '',
      sources: src.sources || []
    });
  }
  const modal   = document.getElementById('watchPlayerModal');
  const wrap    = document.getElementById('playerWrap');
  const titleEl = document.getElementById('wpPlayerTitle');
  modal.style.display = 'flex';
  titleEl.textContent = title || '';
  wrap.innerHTML = `<iframe src="${src}" allowfullscreen></iframe>`;
  document.body.style.overflow = 'hidden';
};

document.getElementById('closePlayerBtn')?.addEventListener('click', () => {
  if (document.querySelector('#playerWrap .xlp-player') && window.XloopPlayer) {
    window.XloopPlayer.close();
    return;
  }
  const modal = document.getElementById('watchPlayerModal');
  if (modal) modal.style.display = 'none';
  document.body.style.overflow = '';
  const iframe = document.querySelector('#playerWrap iframe');
  if (iframe) iframe.src = iframe.src;
});

// ── Load episodes for TV series ───────────────────────────────────
async function loadEpisodes(downloads, fallbackImg, language, type, id, seriesTitle) {
  document.getElementById('episodeSection').style.display = 'block';

  // Build the first season list from stored records without waiting for TMDB.
  // Remote season counts are merged in after the initial page render.
  const seasons = {};

  // Map available downloads — SEPARATE packs from individual episodes
  if (downloads) {
    downloads.forEach(dl => {
      // Read the real season from the filename if the DB season is wrong
      const s = dl.season || 1;
      const downloadYear = Number(dl.fileYear || dl.seasonYear) || null;
      if (!seasons[s]) seasons[s] = { tmdbCount: 0, name: `Season ${s}`, year: downloadYear, eps: {}, packs: [] };
      else if (!seasons[s].year && downloadYear) seasons[s].year = downloadYear;
      
      // A row explicitly marked as a pack, or without an episode number, is a pack.
      if (dl.isSeasonPack === true || dl.episode == null) {
        seasons[s].packs.push(dl);
      } else {
        const e = dl.episode;
        if (!seasons[s].eps[e]) {
          seasons[s].eps[e] = { season: s, episode: e, title: `Episode ${e}`, downloads: [] };
        }
        seasons[s].eps[e].downloads.push(dl);
      }
    });
  }

  const seasonTabs  = document.getElementById('seasonTabs');
  const episodeGrid = document.getElementById('episodeGrid');
  const sortedSeasons = Object.keys(seasons).sort((a, b) => a - b);
  // Preserve the original interaction: list seasons first; only reveal episode
  // and pack download buttons after the user explicitly selects a season.
  let currentSeason = null;
  let activeEpKey = null;

  function updateEpCountBadge() {
    const badge = document.getElementById('seasonEpCountBadge');
    if (!badge) return;
    const sd = seasons[currentSeason];
    const availability = getSeasonEpisodeAvailability(sd);
    if (availability.individualCount === 0 && availability.hasPack) {
      badge.innerHTML = '<span class="wp-season-status-pack">Season Pack available</span>';
    } else if (availability.individualCount > 0) {
      const color = availability.individualCount >= availability.totalCount ? '#79c98a' : 'var(--accent)';
      const packText = availability.hasPack
        ? ` · ${availability.packCount} pack${availability.packCount > 1 ? 's' : ''}`
        : '';
      badge.innerHTML = `<span style="color:${color};">${availability.individualCount}/${availability.totalCount} episodes available${packText}</span>`;
    } else {
      badge.innerHTML = '';
    }
  }

  function renderSeasons() {
    if (!seasonTabs) return;
    const html = Object.keys(seasons).sort((a, b) => a - b).map((s, idx) => {
      const delay = (idx * 0.04).toFixed(2);
      const isActive = s == currentSeason ? 'active' : '';
      const sd = seasons[s];
      const availability = getSeasonEpisodeAvailability(sd);
      const countLabel = availability.totalCount > 0
        ? `${availability.individualCount}/${availability.totalCount}`
        : '';
      const countColor = availability.individualCount > 0 &&
        availability.individualCount >= availability.totalCount
          ? 'is-complete'
          : (availability.individualCount > 0 ? 'is-partial' : 'is-empty');
      const countBadge = countLabel
        ? `<span class="season-count-badge ${countColor}">${countLabel}</span>`
        : '';

      return `
        <button class="season-btn ${isActive}" style="animation-delay:${delay}s" onclick="selectSeason(${s})" aria-pressed="${isActive ? 'true' : 'false'}">
          <span class="season-btn-label">Season ${s}${sd.year ? ' · ' + sd.year : ''}</span>
          <span class="season-btn-badges">${countBadge}</span>
        </button>
      `;
    }).join('');
    seasonTabs.innerHTML = html;
  }

  function renderEpisodes() {
    const sd = seasons[currentSeason];
    const downloadedEpNums = Object.keys(sd.eps).map(Number);
    const maxDownloaded = downloadedEpNums.length > 0 ? Math.max(...downloadedEpNums) : 0;
    const totalEps = Math.max(sd.tmdbCount || 0, maxDownloaded);
    
    let html = '';

    // Show Season Pack button at the top if we have one
    if (sd.packs && sd.packs.length > 0) {
      html += `
        <button class="ep-btn pack-btn" onclick="selectSeasonPack(${currentSeason})" title="Season Pack Download">
          <span>Season Pack</span>
          <span class="ep-pack-subline">${sd.packs.length} file${sd.packs.length > 1 ? 's' : ''}</span>
        </button>`;
    }

    // Show individual episode buttons
    let hasButtons = false;
    for (let i = 1; i <= totalEps; i++) {
      const isAvailable = !!sd.eps[i];
      if (!isAvailable) continue;
      
      hasButtons = true;
      const delay = ((i-1) * 0.03).toFixed(2);
      const key = `${currentSeason}_${i}`;
      const isActive = activeEpKey === key ? 'active' : '';

      html += `
      <button class="ep-btn ${isActive}" style="animation-delay:${delay}s" onclick="selectEpisode(${currentSeason}, ${i})">
        Episode ${i}
      </button>`;
    }
    
    if (!hasButtons && (!sd.packs || sd.packs.length === 0)) {
       html = '<p style="padding: 20px; color: var(--text2); font-size: 0.9em; text-align: center; width: 100%;">No download links have been uploaded for this season yet.</p>';
    }
    
    episodeGrid.innerHTML = html;
    updateEpCountBadge();
  }

  window.selectSeason = (s) => {
    const seasonKey = String(s);
    if (!Object.prototype.hasOwnProperty.call(seasons, seasonKey)) return;

    currentSeason = seasonKey;
    activeEpKey = null;
    const episodeSection = document.getElementById('episodeSection');
    if (episodeSection) episodeSection.classList.add('season-selected');

    const previousDownloadSection = document.getElementById('downloadSection');
    if (previousDownloadSection) previousDownloadSection.style.display = 'none';

    renderSeasons();
    renderEpisodes();
  };
  
  window.selectSeasonPack = (s) => {
    const sd = seasons[s];
    if (!sd || !sd.packs || !sd.packs.length) return;
    
    let dlSection = document.getElementById('downloadSection');
    if (!dlSection) {
      dlSection = document.createElement('div');
      dlSection.id = 'downloadSection';
      dlSection.className = 'wp-inline-downloads';
      document.getElementById('episodeSection').after(dlSection);
    }
    
    renderDownloadSectionWithSkeleton(
      dlSection,
      '<div class="wp-dl-title">Downloads: Season ' + s + ' — Full Season Pack</div>',
      sd.packs,
      language,
      type
    );
    dlSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  

  // Copy every unique source link across all seasons, episodes, and season packs.
  const copyAllSeriesButton = document.getElementById('copyAllSeriesLinks');
  function collectAllSeriesCopyEntries() {
    const entries = [];
    const seen = new Set();
    const appendDownloads = (records, seasonNumber, episodeNumber, isPack) => {
      (records || []).forEach(dl => {
        (dl.links || []).forEach(link => {
          const url = normalizeDownloadHttpUrl(link.url);
          if (!url || seen.has(url)) return;
          seen.add(url);
          const location = isPack
            ? `Season ${seasonNumber} Pack`
            : `S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(2, '0')}`;
          const filename = String(dl.filename || location).trim();
          const label = `${location} · ${filename}${dl.size ? ` - [${dl.size}]` : ''}`;
          entries.push(`${label}\n${url}`);
        });
      });
    };

    sortedSeasons.forEach(seasonNumber => {
      const season = seasons[seasonNumber];
      (season.packs || []).forEach(pack => appendDownloads([pack], seasonNumber, null, true));
      Object.keys(season.eps || {}).map(Number).sort((a, b) => a - b).forEach(episodeNumber => {
        appendDownloads(season.eps[episodeNumber].downloads, seasonNumber, episodeNumber, false);
      });
    });
    return entries;
  }

  if (copyAllSeriesButton) {
    const totalSeriesLinks = collectAllSeriesCopyEntries().length;
    copyAllSeriesButton.hidden = totalSeriesLinks === 0;
    copyAllSeriesButton.dataset.defaultLabel = 'Copy All Series';
    copyAllSeriesButton.onclick = async () => {
      const entries = collectAllSeriesCopyEntries();
      if (!entries.length) return;
      const copied = await copyTextToClipboard(entries.join('\n\n') + '\n\n~janiXloop');
      showCopyAllFeedback(copyAllSeriesButton, copied, entries.length);
    };
  }

  window.selectEpisode = (s, e) => {
    activeEpKey = `${s}_${e}`;
    renderEpisodes();
    
    const epData = seasons[s].eps[e];
    let dlSection = document.getElementById('downloadSection');
    if (!dlSection) {
      dlSection = document.createElement('div');
      dlSection.id = 'downloadSection';
      dlSection.className = 'wp-inline-downloads';
      document.getElementById('episodeSection').after(dlSection);
    }
    
    renderDownloadSectionWithSkeleton(
      dlSection,
      '<div class="wp-dl-title">Downloads: Season ' + s + ' Episode ' + e + '</div>',
      epData.downloads,
      language,
      type
    );
    dlSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Initial page load intentionally shows seasons only. Episode/pack
  // buttons are populated by selectSeason() after a deliberate tap.
  renderSeasons();
  episodeGrid.innerHTML = '';
  const episodeStatus = document.getElementById('seasonEpCountBadge');
  if (episodeStatus) episodeStatus.textContent = '';

  // Enrich counts and add seasons that have no local files yet, without delaying
  // the first usable season list behind a third-party TMDB round trip.
  fetch(`/api/series/${id}/tmdb-data`)
    .then(response => response.ok ? response.json() : { seasons: [] })
    .then(tmdbData => {
      let changed = false;
      (Array.isArray(tmdbData.seasons) ? tmdbData.seasons : []).forEach(ts => {
        const seasonNumber = Number(ts.seasonNumber);
        if (!seasonNumber || seasonNumber === 0) return;
        const existing = seasons[seasonNumber];
        if (!existing) {
          seasons[seasonNumber] = {
            tmdbCount: Number(ts.episodeCount) || 0,
            name: ts.name || `Season ${seasonNumber}`,
            year: Number(ts.year) || null,
            eps: {},
            packs: [],
          };
          changed = true;
          return;
        }
        const nextCount = Number(ts.episodeCount) || 0;
        const nextYear = Number(ts.year) || null;
        if (existing.tmdbCount !== nextCount) {
          existing.tmdbCount = nextCount;
          changed = true;
        }
        if (!existing.year && nextYear) {
          existing.year = nextYear;
          changed = true;
        }
      });
      if (changed) {
        renderSeasons();
        if (currentSeason != null) renderEpisodes();
      }
      if (!Object.keys(seasons).length) {
        document.getElementById('episodeSection').style.display = 'none';
      }
    })
    .catch(error => {
      console.warn('[XLOOP seasons] TMDB counts unavailable:', error.message);
      if (!Object.keys(seasons).length) {
        document.getElementById('episodeSection').style.display = 'none';
      }
    });
}

function readXloopTasteProfile() {
  try {
    const part = document.cookie.split(';').map(value => value.trim())
      .find(value => value.startsWith('xloop_taste_v1='));
    if (!part) return { g: {}, l: {}, r: [] };
    const parsed = JSON.parse(decodeURIComponent(part.slice('xloop_taste_v1='.length)));
    return {
      g: parsed.g && typeof parsed.g === 'object' ? parsed.g : {},
      l: parsed.l && typeof parsed.l === 'object' ? parsed.l : {},
      r: Array.isArray(parsed.r) ? parsed.r.filter(value => /^[a-f\\d]{24}$/i.test(String(value))).slice(0, 18) : [],
    };
  } catch (_) {
    return { g: {}, l: {}, r: [] };
  }
}

function rememberXloopTaste(item) {
  if (!item || !item._id) return;
  const profile = readXloopTasteProfile();
  const decay = source => Object.fromEntries(Object.entries(source)
    .map(([name, weight]) => [String(name).slice(0, 48), Math.max(0, Math.min(50, Number(weight) * .94))])
    .filter(([, weight]) => weight >= .35));
  profile.g = decay(profile.g);
  profile.l = decay(profile.l);

  const add = (target, value, amount) => {
    const label = String(value || '').trim().slice(0, 48);
    if (label) target[label] = Math.min(50, (Number(target[label]) || 0) + amount);
  };
  [...new Set((Array.isArray(item.genre) ? item.genre : []).map(String).map(value => value.trim()).filter(Boolean))]
    .slice(0, 6).forEach(genre => add(profile.g, genre, 3));

  const languages = [
    item.originalLanguage,
    ...(Array.isArray(item.languages) ? item.languages : []),
    ...String(item.language || '').split(/[,|/·]+/),
  ].map(value => String(value || '').trim()).filter(Boolean);
  [...new Set(languages)].slice(0, 5).forEach(language => add(profile.l, language, 1.5));

  profile.r = [String(item._id), ...profile.r.filter(value => String(value) !== String(item._id))].slice(0, 16);
  const encoded = () => encodeURIComponent(JSON.stringify({ v: 1, g: profile.g, l: profile.l, r: profile.r }));
  let value = encoded();
  while (value.length > 3000 && profile.r.length > 5) {
    profile.r.pop();
    value = encoded();
  }
  if (value.length > 3000) {
    const topG = Object.entries(profile.g).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const topL = Object.entries(profile.l).sort((a, b) => b[1] - a[1]).slice(0, 4);
    value = encodeURIComponent(JSON.stringify({ v: 1, g: Object.fromEntries(topG), l: Object.fromEntries(topL), r: profile.r.slice(0, 6) }));
  }
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = 'xloop_taste_v1=' + value + '; Max-Age=15552000; Path=/; SameSite=Lax' + secure;
}

// ── Load similar content slider ───────────────────────────────────
const REGIONAL_LANGS = ['Telugu', 'Tamil', 'Hindi', 'Malayalam', 'Kannada', 'Bengali', 'Marathi', 'Punjabi'];

async function loadSimilar(type, currentId, initialData) {
  const similarGrid = document.getElementById('similarGrid');
  const freshGrid = document.getElementById('freshSuggestionsGrid');
  const freshSection = document.getElementById('freshSuggestionsSection');
  const similarSubtitle = document.getElementById('similarSubheading');
  const personalSubtitle = document.getElementById('freshSuggestionsSubheading');
  const setLoading = target => {
    if (!target) return;
    if (typeof showCardSkeletons === 'function') showCardSkeletons(target, 6);
    else target.innerHTML = '<div class="spinner"></div>';
  };

  if (freshSection) freshSection.hidden = false;
  setLoading(similarGrid);
  setLoading(freshGrid);

  try {
    let selfData = initialData;
    if (!selfData || !selfData.title) {
      const selfRes = await fetch(`/api/${type === 'movie' ? 'movies' : 'series'}/${encodeURIComponent(currentId)}`);
      selfData = await selfRes.json();
      if (!selfRes.ok || !selfData || !selfData.title) throw new Error('Could not load recommendation context');
    }

    const response = await fetch(`/api/recommendations/${encodeURIComponent(currentId)}`, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) throw new Error('Recommendations API HTTP ' + response.status);
    const payload = await response.json();
    const similarItems = Array.isArray(payload.similar) ? payload.similar : [];
    const personalItems = Array.isArray(payload.personalized) ? payload.personalized : [];
    const genres = Array.isArray(payload.basedOn?.genres) ? payload.basedOn.genres : [];
    const personalGenres = Array.isArray(payload.basedOn?.personalGenres) ? payload.basedOn.personalGenres : [];

    if (similarSubtitle) {
      similarSubtitle.textContent = genres.length
        ? 'Shared genres: ' + genres.slice(0, 3).join(' · ') + '  ·  TMDB story matches'
        : 'Story and theme matches from the XLOOP catalogue';
    }
    if (personalSubtitle) {
      personalSubtitle.textContent = personalGenres.length
        ? 'Based on your interests: ' + personalGenres.slice(0, 4).join(' · ')
        : 'Building your taste profile from titles you explore on this device';
    }

    const renderItems = (target, items, emptyMessage) => {
      if (!target) return;
      target.innerHTML = items.length
        ? items.slice(0, 14).map((item, index) =>
            typeof createCard === 'function'
              ? createCard(item, item.type || type, index)
              : '<a class="card" href="/watch.html?id=' + encodeURIComponent(item._id) +
                '&type=' + encodeURIComponent(item.type || type) + '">' +
                '<img class="card-img" src="' + (item.poster || item.posterFallback || '') + '" alt="">' +
                '<div class="card-info"><div class="card-title">' + (item.title || '') +
                '</div><div class="card-sub">' + (item.year || '') + ' · ' +
                (item.rating || 'N/A') + '</div></div></a>'
          ).join('')
        : '<div class="empty-state">' + emptyMessage + '</div>';
    };

    renderItems(similarGrid, similarItems, 'No close genre or story matches are available yet.');
    renderItems(freshGrid, personalItems, 'Explore a few more titles and your personal picks will improve.');
    if (freshSection) freshSection.hidden = personalItems.length === 0;
    if (typeof activateLazyImages === 'function') activateLazyImages();
  } catch (error) {
    console.error('[XLOOP recommendations]', error);
    if (similarGrid) similarGrid.innerHTML = '<div class="empty-state">Recommendations are temporarily unavailable.</div>';
    if (freshSection) freshSection.hidden = true;
  }
}

// User-assisted continuation for providers that require an on-site Generate Link step.
const generatedVerifyButton = document.getElementById('dlResolveGeneratedVerify');
if (generatedVerifyButton) {
  generatedVerifyButton.addEventListener('click', async () => {
    const input = document.getElementById('dlResolveGeneratedUrl');
    const errorEl = document.getElementById('dlResolveGeneratedError');
    const rawUrl = String(input && input.value || '').trim();
    if (!rawUrl) {
      if (errorEl) errorEl.textContent = 'Paste the generated URL first.';
      return;
    }
    let parsed;
    try {
      parsed = new URL(rawUrl);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Invalid URL');
    } catch (_) {
      if (errorEl) errorEl.textContent = 'Enter a valid HTTP(S) URL.';
      return;
    }
    generatedVerifyButton.disabled = true;
    if (errorEl) errorEl.textContent = '';
    updateDownloadResolveOverlay('Verifying the URL you pasted…', true);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 75_000);
    try {
      const response = await fetch('/api/downloads/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: parsed.href, mode: 'generated' }),
        signal: controller.signal,
        cache: 'no-store',
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.resolvedUrl) throw new Error(payload.message || ('The resolver returned HTTP ' + response.status + '.'));
      showVerifiedDownload(payload);
      if (errorEl) errorEl.textContent = '';
    } catch (error) {
      const detail = error && error.message || 'The URL is not a verified direct file yet.';
      if (errorEl) errorEl.textContent = detail + ' Complete any remaining provider step and paste the next generated URL.';
      updateDownloadResolveOverlay('That URL did not pass final file verification. You can paste the next URL shown by the provider.', true);
    } finally {
      clearTimeout(timeout);
      generatedVerifyButton.disabled = false;
    }
  });
}
