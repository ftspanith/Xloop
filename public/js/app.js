// Keep audio formats out of the catalogue's video-codec chips, including legacy data.
function getVisibleVideoCodecs(item) {
  const audioCodec = /^(?:E-?AC-?3|DDP|DD\+?|AC-?3|DTS|TRUEHD|ATMOS|AAC|FLAC|MP3|OPUS|ALAC|L?PCM|VORBIS|AC4|WMA|DOLBY)/i;
  return Array.isArray(item && item.codecs)
    ? item.codecs.filter(codec => {
        const value = String(codec || '').trim();
        return value && !audioCodec.test(value);
      })
    : [];
}

// Helper functions for rendering cards
function getInitials(title) {
  return title.split(' ').slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || '??';
}

function escapeCardHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

// Direct poster URLs only: Google Images result pages are not image assets.
function getSafePosterUrl(value) {
  const candidate = String(value ?? '').trim();
  if (!candidate) return '';
  const lower = candidate.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('data:')) return '';
  let withoutScheme = lower;
  if (withoutScheme.startsWith('https://')) withoutScheme = withoutScheme.slice(8);
  else if (withoutScheme.startsWith('http://')) withoutScheme = withoutScheme.slice(7);
  else if (withoutScheme.startsWith('//')) withoutScheme = withoutScheme.slice(2);
  const slash = withoutScheme.indexOf('/');
  const host = (slash < 0 ? withoutScheme : withoutScheme.slice(0,slash)).replace(/^www[.]/,'');
  const path = slash < 0 ? '/' : withoutScheme.slice(slash);
  if (host.startsWith('google.') && path.startsWith('/imgres')) return '';
  return candidate;
}
function buildCardPosterFallbackHtml(title, options = {}) {
  const label = String(title || 'Untitled');
  const safeTitle = escapeCardHtml(label);
  const initials = escapeCardHtml(getInitials(label));
  const hidden = options.hidden ? 'display:none;' : '';
  const wide = options.wide ? ' wide' : '';
  return '<div class="card-no-poster branded-fallback' + wide + '" role="img" aria-label="Poster unavailable for ' + safeTitle + '" style="' + hidden + 'background:radial-gradient(ellipse at 50% 24%,rgba(229,9,20,.27),transparent 48%),linear-gradient(145deg,#40131d 0%,#1c0c13 56%,#09090d 100%);border-radius:inherit;">' +
    '<div aria-hidden="true" style="position:absolute;top:13px;left:13px;display:flex;align-items:center;gap:7px;color:rgba(255,255,255,.66);font:800 .52rem/1 Arial,sans-serif;letter-spacing:.18em"><span style="display:grid;place-items:center;width:22px;height:22px;border:1px solid rgba(255,255,255,.24);border-radius:7px;background:rgba(255,255,255,.08);color:#fff;font-size:.78rem">X</span><span>XLOOP</span></div>' +
    '<div class="np-initials" aria-hidden="true" style="font-size:clamp(2.4rem,7vw,4.4rem);color:rgba(255,255,255,.2);font-weight:900;letter-spacing:-.08em;text-shadow:0 8px 28px rgba(0,0,0,.25)">' + initials + '</div>' +
    '<div class="np-title" style="max-width:88%;color:rgba(255,255,255,.9);font-size:.76rem;font-weight:750;line-height:1.32">' + safeTitle + '</div>' +
    '<div aria-hidden="true" style="position:absolute;left:13px;right:13px;bottom:13px;color:rgba(255,180,188,.72);font:800 .45rem/1.2 Arial,sans-serif;letter-spacing:.17em;text-align:center">POSTER UNAVAILABLE</div>' +
  '</div>';
}
function dedupeCatalogueItems(items, fallbackType = '') {
  const source = Array.isArray(items) ? items : [];
  const result = [];
  const positions = new Map();
  const score = item => (getSafePosterUrl(item && item.poster) || getSafePosterUrl(item && item.posterFallback) ? 5 : 0) + (Number(item && item.rating) > 0 ? 1 : 0) + (Array.isArray(item && item.genre) ? Math.min(item.genre.length, 3) : 0);
  for (const item of source) {
    let title = String((item && item.title) || '').toLowerCase().trim();
    while (title.includes('  ')) title = title.replace('  ', ' ');
    if (!title) { result.push(item); continue; }
    const type = String((item && item.type) || fallbackType).toLowerCase();
    const year = String((item && (item.year ?? item.releaseYear)) ?? '').trim();
    const key = type + '|' + title + '|' + year;
    if (!positions.has(key)) { positions.set(key, result.length); result.push(item); continue; }
    const index = positions.get(key);
    if (score(item) > score(result[index])) result[index] = item;
  }
  return result;
}
function createCard(item, type, index = 0) {
  const itemType = item.type || type || 'movie';
  const url = `/watch.html?id=${encodeURIComponent(String(item._id || ''))}&type=${encodeURIComponent(itemType)}`;
  const title = escapeCardHtml(item.title || 'Untitled');
  const poster = escapeCardHtml(getSafePosterUrl(item.poster) || getSafePosterUrl(item.posterFallback) || '');
  const rating = Number(item.rating) > 0 ? Number(item.rating).toFixed(1) : '';
  const year = item.year ? escapeCardHtml(item.year) : '';
  const delay = (Math.min(index, 10) * 0.025).toFixed(3);
  const initials = escapeCardHtml(getInitials(String(item.title || 'Untitled')));
  const fallbackPoster = buildCardPosterFallbackHtml(item.title || 'Untitled', { hidden: Boolean(poster) });
  const posterImage = poster ? '<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-src="' + poster + '" alt="' + title + '" class="card-img lazy-img" loading="lazy" onerror="this.style.display=&quot;none&quot;;this.nextElementSibling.style.display=&quot;flex&quot;;" onload="this.classList.add(\'loaded\')">' : '';
  const posterHtml = '<div class="card-poster">' + posterImage + fallbackPoster + '</div>';
  const facts = [rating ? `<span class="card-rating"><b>★</b> ${rating}</span>` : '', year ? `<span class="card-year">${year}</span>` : ''].filter(Boolean).join('<i class="card-fact-dot" aria-hidden="true">·</i>');
  return `<a href="${url}" class="card" style="animation-delay:${delay}s" aria-label="${title}">${posterHtml}<div class="card-info"><div class="card-title">${title}</div><div class="card-sub">${facts}</div></div></a>`;
}

function createWideCard(item, type, index = 0) {
  const url = `/watch.html?id=${item._id}&type=${type}`;
  const delay = (Math.min(index, 10) * 0.025).toFixed(3);
  const img = getSafePosterUrl(item.backdrop) || getSafePosterUrl(item.poster) || '';
  const initials = getInitials(item.title);

  // Bottom info dynamic badges
  let badgesHtml = '';
  
  const visibleWideCodecs = getVisibleVideoCodecs(item);
  if (visibleWideCodecs.length > 0) {
    badgesHtml += visibleWideCodecs.map(c => `<span class="c-badge c-badge-glass c-codec">${c}</span>`).join('');
  }
  
  if (item.languages && item.languages.length > 0) {
    const langs = item.languages.filter(l => l.toLowerCase() !== 'unknown').slice(0, 3);
    badgesHtml += langs.map(l => `<span class="c-badge c-badge-glass c-lang">${l}</span>`).join('');
    const validLangsCount = item.languages.filter(l => l.toLowerCase() !== 'unknown').length;
    if (validLangsCount > 3) badgesHtml += `<span class="c-badge c-badge-glass c-lang">+${validLangsCount-3}</span>`;
  }

  const wideFallback = buildCardPosterFallbackHtml(item.title || 'Untitled', { wide: true, hidden: Boolean(img) });
  const wideImage = img ? '<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-src="' + escapeCardHtml(img) + '" alt="' + escapeCardHtml(item.title || 'Untitled') + '" class="card-img lazy-img" style="aspect-ratio:16/9" onerror="this.style.display=&quot;none&quot;;this.nextElementSibling.style.display=&quot;flex&quot;;" onload="this.classList.add(\'loaded\')">' : '';
  const imgOrPlaceholder = wideImage + wideFallback;

  return `
    <a href="${url}" class="card-wide" style="animation-delay: ${delay}s">
      <div class="card-badge new">NEW</div>
      ${imgOrPlaceholder}
      <div class="card-info">
        <div class="card-title">${item.title}</div>
        <div class="card-sub"><span class="card-star"></span> ${item.rating || 'N/A'} • ${item.genre && item.genre[0] ? item.genre[0] : ''}</div>
        <div class="card-badges-row">${badgesHtml}</div>
      </div>
    </a>
  `;
}

// Shared skeletons keep content geometry stable while API requests are in flight.
function buildCardSkeletons(count = 8) {
  const total = Math.max(1, Math.min(12, Number(count) || 8));
  return Array.from({ length: total }, () =>
    '<div class="card-skeleton" aria-hidden="true">' +
      '<div class="skeleton-poster"></div>' +
      '<div class="skeleton-meta"><span class="skeleton-line"></span><span class="skeleton-line short"></span></div>' +
    '</div>'
  ).join('');
}

function showCardSkeletons(container, count = 8) {
  if (!container) return;
  container.innerHTML = buildCardSkeletons(count);
  container.setAttribute('aria-busy', 'true');
}

// Reuse one observer per page instead of creating a new observer after every render.
let xloopLazyImageObserver = null;
let xloopCardRevealObserver = null;

function activateCardReveals(root = document) {
  const cards = root.querySelectorAll('.card:not(.is-revealed):not(.reveal-pending)');
  if (!cards.length) return;

  if (!('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    cards.forEach(card => card.classList.add('is-revealed'));
    return;
  }

  if (!xloopCardRevealObserver) {
    xloopCardRevealObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        entry.target.classList.remove('reveal-pending');
        entry.target.classList.add('is-revealed');
        xloopCardRevealObserver.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -36px 0px', threshold: 0.04 });
  }

  const revealVariants = [
    {name:'side-left',x:-28,y:7,scale:0.985},
    {name:'side-right',x:28,y:7,scale:0.985},
    {name:'slow-up',x:0,y:23,scale:0.975},
    {name:'soft-fade',x:0,y:12,scale:0.992}
  ];
  cards.forEach((card, index) => {
    const motion = revealVariants[index % revealVariants.length];
    card.style.setProperty('--reveal-index', String(index % 8));
    card.style.setProperty('--xloop-card-from-x', motion.x + 'px');
    card.style.setProperty('--xloop-card-from-y', motion.y + 'px');
    card.style.setProperty('--xloop-card-from-scale', String(motion.scale));
    card.style.setProperty('--xloop-card-delay', (index % 6) * 58 + 'ms');
    card.dataset.xloopReveal = motion.name;
    card.classList.add('reveal-pending');
    xloopCardRevealObserver.observe(card);
  });
}

function activateLazyImages(root = document) {
  const images = root.querySelectorAll('img.lazy-img[data-src]:not([data-lazy-observed])');

  if ('IntersectionObserver' in window) {
    if (!xloopLazyImageObserver) {
      xloopLazyImageObserver = new IntersectionObserver(entries => {
        entries.forEach(entry => {
          if (!entry.isIntersecting) return;
          const img = entry.target;
          const source = img.dataset.src;
          if (source) {
            img.decoding = 'async';
            img.fetchPriority = 'low';
            img.src = source;
          }
          img.removeAttribute('data-src');
          xloopLazyImageObserver.unobserve(img);
        });
      }, { rootMargin: '220px 0px', threshold: 0.01 });
    }

    images.forEach(img => {
      img.dataset.lazyObserved = 'true';
      xloopLazyImageObserver.observe(img);
    });
  } else {
    images.forEach(img => {
      img.decoding = 'async';
      if (img.dataset.src) img.src = img.dataset.src;
      img.removeAttribute('data-src');
    });
  }

  activateCardReveals(root);
}

// Slider logic
function scrollSlider(id, dir) {
  const slider = document.getElementById(id);
  if (slider) slider.scrollBy({ left: dir * 300, behavior: 'smooth' });
}

// Fetch and load data into grid
async function loadGrid(url, containerId, options = {}) {
  const container = document.getElementById(containerId);
  if (!container) return;

  try {
    const res  = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    // Normalise: some endpoints return a bare array, others wrap in {movies}/{series}/{results}
    let items = Array.isArray(data) ? data
              : Array.isArray(data.movies)  ? data.movies
              : Array.isArray(data.series)  ? data.series
              : Array.isArray(data.results) ? data.results
              : [];

    if (items.length === 0) {
      container.innerHTML = '<div class="empty-state">No content found</div>';
      return;
    }

    let html = '';
    items.forEach((item, index) => {
      html += createCard(item, item.type || options.type || 'movie', index);
    });
    container.innerHTML = html;
    activateLazyImages();
  } catch (err) {
    console.error('loadGrid error:', url, err.message);
    container.innerHTML = '<div class="empty-state">Failed to load content</div>';
  }
}

// Homepage specific loads
async function loadHomepage() {
  if (!document.getElementById('heroBg')) return;

  // Paint lightweight placeholders immediately; shelves fill in independently.
  document.querySelectorAll('.xloop-home .slider').forEach(slider => {
    showCardSkeletons(slider, slider.id === 'rankSlider' ? 5 : 6);
  });

  const asArray = payload => Array.isArray(payload) ? payload : Array.isArray(payload?.movies) ? payload.movies : Array.isArray(payload?.series) ? payload.series : Array.isArray(payload?.results) ? payload.results : [];
  async function fetchItems(url) {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return asArray(await response.json());
  }
  async function renderShelf(url, id, type) {
    const target = document.getElementById(id);
    if (!target) return [];
    try {
      const items = await fetchItems(url);
      if (!items.length) {
        target.innerHTML = '<div class="empty-state">Nothing to show here yet.</div>';
        target.setAttribute('aria-busy', 'false');
        return [];
      }
      target.innerHTML = items.map((item, index) => createCard(item, item.type || type, index)).join('');
      target.scrollLeft = 0;
      target.setAttribute('aria-busy', 'false');
      activateLazyImages(target);
      return items;
    } catch (error) {
      console.warn('[XLOOP shelf]', id, error.message);
      target.innerHTML = '<div class="empty-state">Could not load this shelf.</div>';
      target.setAttribute('aria-busy', 'false');
      return [];
    }
  }
  const esc = value => String(value || '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  try {
    let featured = [];
    try { featured = await fetchItems('/api/movies/featured'); } catch (error) { console.warn('[XLOOP hero]', error.message); }

    // Give every hero slide its own valid image URL. Prefer a landscape backdrop,
    // then the title's poster, and skip artwork URLs already assigned to a slide.
    const getHomeArtworkUrl = value => {
      const candidate = getSafePosterUrl(value);
      if (!candidate) return '';
      try {
        const parsed = new URL(candidate, window.location.origin);
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
        return parsed.href;
      } catch (_) {
        return '';
      }
    };
    const usedHeroArtwork = new Set();
    featured = featured.map(item => {
      const candidates = [...new Set([item.backdrop, item.posterFallback, item.poster]
        .map(getHomeArtworkUrl).filter(Boolean))]
        .filter(url => !usedHeroArtwork.has(url));
      if (!candidates.length) return null;
      candidates.forEach(url => usedHeroArtwork.add(url));
      return { ...item, _xloopHeroArtwork: candidates[0], _xloopHeroArtworkCandidates: candidates };
    }).filter(Boolean).slice(0, 6);

    if (featured.length) {
      let current = 0, timer = null;
      const content = document.getElementById('heroContent');
      const dots = document.getElementById('heroDots');
      const heroImages = [
        document.getElementById('heroArtworkA'),
        document.getElementById('heroArtworkB')
      ].filter(Boolean);
      let activeHeroImageIndex = -1;
      let heroImageLoadToken = 0;

      function renderHeroArtwork(item) {
        if (!heroImages.length) return;
        const candidates = item._xloopHeroArtworkCandidates || [item._xloopHeroArtwork].filter(Boolean);
        if (!candidates.length) return;

        const nextIndex = activeHeroImageIndex === 0 ? 1 : 0;
        const incoming = heroImages[nextIndex];
        const outgoing = activeHeroImageIndex >= 0 ? heroImages[activeHeroImageIndex] : null;
        if (!incoming) return;

        const token = ++heroImageLoadToken;
        let candidateIndex = 0;
        incoming.classList.remove('is-active');

        const loadNextCandidate = () => {
          if (token !== heroImageLoadToken) return;
          const url = candidates[candidateIndex++];
          if (!url) return; // Keep the previous image visible if every source fails.

          incoming.onload = () => {
            if (token !== heroImageLoadToken) return;
            incoming.classList.add('is-active');
            if (outgoing) outgoing.classList.remove('is-active');
            activeHeroImageIndex = nextIndex;
          };
          incoming.onerror = loadNextCandidate;
          incoming.decoding = 'async';
          incoming.src = url;
          if (incoming.complete && incoming.naturalWidth > 0) incoming.onload();
        };
        loadNextCandidate();
      }

      function renderHero() {
        const item = featured[current];
        renderHeroArtwork(item);
        content.classList.remove('is-entering');
        content.style.opacity = '0';
        window.requestAnimationFrame(() => {
          const rating = item.rating ? '<span class="rating">★ ' + esc(Number(item.rating).toFixed(1)) + '</span>' : '';
          const year = item.year ? '<span class="hero-meta-year">' + esc(item.year) + '</span>' : '';
          const genre = item.genre && item.genre.length ? '<span class="hero-meta-genre">' + esc(item.genre[0]) + '</span>' : '';
          const type = item.type || 'movie';
          const href = '/watch.html?id=' + encodeURIComponent(item._id) + '&type=' + encodeURIComponent(type);
          const playLabel = item.streamEmbed ? 'Play' : 'Get Links';
          const description = String(item.description || 'Discover this title in the XLOOP library.').slice(0, 190);
          content.innerHTML = '<div class="hero-badge">NOW SHOWING ON XLOOP</div><h1 class="hero-title">' + esc(item.title) + '</h1>' +
            '<div class="hero-meta">' + rating + (year ? '<i class="hero-meta-dot"></i>' + year : '') + (genre ? '<i class="hero-meta-dot"></i>' + genre : '') + '</div>' +
            '<p class="hero-desc">' + esc(description) + '</p>' +
            '<div class="hero-btns"><a class="btn-watch" href="' + href + '">' +
            (item.streamEmbed ? '<span class="hero-play-icon">▶</span>' : '<span class="hero-play-icon">↓</span>') + playLabel + '</a>' +
            '<div class="hero-secondary-actions"><a class="btn-quick-add" href="' + href + '" aria-label="Open title details">+</a>' +
            '<a class="btn-info" href="' + href + '" aria-label="More information">ⓘ</a></div></div>';
          content.style.opacity = '1';
          content.classList.add('is-entering');
          if (dots) dots.innerHTML = featured.map((_, i) => '<button class="hero-dot ' + (i === current ? 'active' : '') + '" onclick="setHero(' + i + ')" aria-label="Slide ' + (i + 1) + '"></button>').join('');
        });
      }
      function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }
      function startTimer() {
        stopTimer();
        if (featured.length < 2) return;
        timer = setInterval(() => {
          if (document.hidden) return;
          current = (current + 1) % featured.length;
          renderHero();
        }, 9000);
      }
      window.setHero = index => { current = (index + featured.length) % featured.length; renderHero(); startTimer(); };
      renderHero();
      startTimer();
      document.addEventListener('visibilitychange', () => { if (document.hidden) stopTimer(); else startTimer(); });
    } else {
      document.getElementById('heroContent').innerHTML = '<div class="empty-state">Featured titles will appear here.</div>';
    }

    const trending = await renderShelf('/api/movies/trending', 'trendingMovieSlider', 'movie');
    const rankTarget = document.getElementById('rankSlider');
    if (rankTarget) {
      const top = trending.slice(0, 10);
      rankTarget.innerHTML = top.length ? top.map((item, index) => {
        const href = '/watch.html?id=' + encodeURIComponent(item._id) + '&type=' + encodeURIComponent(item.type || 'movie');
        const title = esc(item.title || 'Untitled');
        const poster = esc(item.poster || item.posterFallback || item.backdrop || '');
        const rating = Number(item.rating) > 0 ? Number(item.rating).toFixed(1) : '';
        const year = item.year ? esc(item.year) : '';
        return '<div class="rank-item"><span class="rank-numeral" aria-hidden="true">' + (index + 1) + '</span>' +
          '<a class="rank-card" href="' + href + '" aria-label="Rank ' + (index + 1) + ': ' + title + '">' +
            '<div class="rank-poster"><img src="' + poster + '" alt="' + title + '" loading="lazy"></div>' +
            '<div class="rank-copy"><strong>' + title + '</strong><span>' +
              (rating ? '<b>★</b> ' + rating : '') + (rating && year ? ' &nbsp; ' : '') + year +
            '</span></div>' +
          '</a></div>';
      }).join('') : '<div class="empty-state">Top titles will appear here.</div>';
    }

    await Promise.all([
      renderShelf('/api/search?q=Christmas&type=movie&limit=25', 'christmasSlider', 'movie'),
      renderShelf('/api/series/trending', 'trendingSeriesSlider', 'series'),
      renderShelf('/api/movies/latest', 'latestSlider', 'movie'),
      renderShelf('/api/series/latest?type=series&limit=20', 'latestSeriesSlider', 'series'),
      renderShelf('/api/movies/top-rated', 'topRatedSlider', 'movie'),
      renderShelf('/api/movies?type=series&sort=rating&page=1&limit=15', 'topRatedSeriesSlider', 'series'),
      renderShelf('/api/movies/by-genre/Action', 'actionSlider', 'movie'),
      renderShelf('/api/movies/by-genre/Thriller', 'crimeSlider', 'movie'),
      renderShelf('/api/movies/by-language/Telugu', 'teluguSlider', 'movie'),
      renderShelf('/api/movies/by-language/English', 'englishSlider', 'movie'),
      renderShelf('/api/series/latest?type=anime&limit=20', 'animeSlider', 'anime')
    ]);
  } catch (error) { console.error('[XLOOP homepage]', error); }
}
document.addEventListener('DOMContentLoaded', loadHomepage);


// ═══════════════════════════════════════════════════════════════════
//  SHARED CUSTOM SELECT BUILDER
//  Call window.initCustomSelects() after DOM + any dynamic options
//  are ready. Works for any page that has filter-select elements.
//
//  Each <select> can carry data attributes for icon+label:
//    data-icon="<svg…>"  data-label="Genre"
// ═══════════════════════════════════════════════════════════════════
window.initCustomSelects = function (opts) {
  const ICONS = {
    genre: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16l-6.2 7.2V19l-3.6-2v-4.8L4 5Z"/></svg>',
    year: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 9h18"/></svg>',
    quality: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 3 6.2 6.8 1-4.9 4.8 1.2 6.8-6.1-3.2-6.1 3.2L7 14 2.1 9.2l6.8-1L12 2Z"/></svg>',
    lang: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19M12 2.5a15 15 0 0 1 0 19M12 2.5a15 15 0 0 0 0 19"/></svg>',
    sort: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h12M4 18h8"/></svg>'
  };
  const META = Object.assign({
    genreFilter: { icon: ICONS.genre, label: 'Genre' },
    yearFilter: { icon: ICONS.year, label: 'Year' },
    qualityFilter: { icon: ICONS.quality, label: 'Quality' },
    langFilter: { icon: ICONS.lang, label: 'Language' },
    sortFilter: { icon: ICONS.sort, label: 'Sort By' }
  }, opts || {});
  const entries = [];

  function closeAll() {
    entries.forEach(({ pill, panel }) => {
      pill.classList.remove('open');
      pill.setAttribute('aria-expanded', 'false');
      panel.classList.remove('is-open');
    });
  }

  function placePanel(pill, panel) {
    const rect = pill.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
    const viewportHeight = window.innerHeight;
    const width = Math.max(176, Math.min(280, Math.max(rect.width, 208), viewportWidth - 24));
    const maxHeight = Math.max(140, Math.min(300, viewportHeight - 28));
    panel.style.width = width + 'px';
    panel.style.maxHeight = maxHeight + 'px';
    const estimatedHeight = Math.min(panel.scrollHeight || 180, maxHeight);
    let top = rect.bottom + 8;
    if (top + estimatedHeight > viewportHeight - 12) {
      const above = rect.top - estimatedHeight - 8;
      top = above >= 12 ? above : Math.max(12, viewportHeight - estimatedHeight - 12);
    }
    panel.style.left = Math.max(12, Math.min(rect.left, viewportWidth - width - 12)) + 'px';
    panel.style.top = top + 'px';
  }

  document.querySelectorAll('select.filter-select').forEach(select => {
    if (select.closest('.custom-select-wrapper')) return;
    select.style.display = 'none';

    const meta = Object.assign(
      { icon: '', label: select.dataset.label || '' },
      META[select.id] || {},
      select.dataset.label ? { label: select.dataset.label } : {},
      select.dataset.icon ? { icon: select.dataset.icon } : {}
    );
    const wrapper = document.createElement('div');
    wrapper.className = 'custom-select-wrapper';
    select.parentNode.insertBefore(wrapper, select);
    wrapper.appendChild(select);

    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'custom-select';
    pill.setAttribute('aria-expanded', 'false');

    const iconEl = document.createElement('span');
    iconEl.className = 'filter-icon';
    iconEl.innerHTML = meta.icon || '';
    const labelEl = document.createElement('span');
    labelEl.className = 'label-text';
    labelEl.textContent = select.options[select.selectedIndex]?.text || meta.label;
    const arrow = document.createElement('span');
    arrow.className = 'arrow';
    arrow.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    pill.append(iconEl, labelEl, arrow);
    wrapper.appendChild(pill);

    // Menus are portalled to body to escape each filter's stacking context.
    const panel = document.createElement('div');
    panel.className = 'custom-options';
    panel.setAttribute('role', 'listbox');
    if (meta.label) {
      const header = document.createElement('div');
      header.className = 'custom-options-header';
      header.textContent = meta.label;
      panel.appendChild(header);
    }
    document.body.appendChild(panel);

    function buildOptions() {
      panel.querySelectorAll('.custom-option').forEach(node => node.remove());
      Array.from(select.options).forEach((option, index) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'custom-option' + (index === select.selectedIndex ? ' selected' : '');
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', index === select.selectedIndex ? 'true' : 'false');
        item.textContent = option.text;
        item.addEventListener('click', () => {
          select.selectedIndex = index;
          labelEl.textContent = option.text;
          pill.classList.toggle('has-value', index > 0);
          select.dispatchEvent(new Event('change', { bubbles: true }));
          closeAll();
        });
        panel.appendChild(item);
      });
    }
    buildOptions();

    select.addEventListener('change', () => {
      const index = select.selectedIndex;
      labelEl.textContent = select.options[index]?.text || meta.label;
      pill.classList.toggle('has-value', index > 0);
      panel.querySelectorAll('.custom-option').forEach((node, optionIndex) => {
        node.classList.toggle('selected', optionIndex === index);
        node.setAttribute('aria-selected', optionIndex === index ? 'true' : 'false');
      });
    });

    // Year options are inserted dynamically after the page is parsed.
    if ('MutationObserver' in window) new MutationObserver(buildOptions).observe(select, { childList: true });

    pill.addEventListener('click', event => {
      event.stopPropagation();
      const wasOpen = pill.classList.contains('open');
      closeAll();
      if (!wasOpen) {
        pill.classList.add('open');
        pill.setAttribute('aria-expanded', 'true');
        panel.classList.add('is-open');
        placePanel(pill, panel);
      }
    });
    pill.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        closeAll();
        pill.focus();
      }
    });
    panel.addEventListener('click', event => event.stopPropagation());
    entries.push({ pill, panel });
  });

  if (!window._xloopCustomSelectCloseBound) {
    window._xloopCustomSelectCloseBound = true;
    const closePortals = () => {
      document.querySelectorAll('.custom-select.open').forEach(pill => {
        pill.classList.remove('open');
        pill.setAttribute('aria-expanded', 'false');
      });
      document.querySelectorAll('.custom-options.is-open').forEach(panel => panel.classList.remove('is-open'));
    };
    document.addEventListener('click', event => {
      if (event.target.closest('.custom-select-wrapper') || event.target.closest('.custom-options')) return;
      closePortals();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') closePortals();
    });
    document.addEventListener('scroll', event => {
      if (event.target instanceof Element && event.target.closest('.custom-options')) return;
      closePortals();
    }, true);
    window.addEventListener('resize', closePortals, { passive: true });
  }
};
// Mobile Menu Logic — works for pages with inline overlay (index.html) and without
function openMobileNav() {
  let menu = document.getElementById('mobileNavOverlay');
  if (!menu) {
    // Pages like movies.html, shows.html, anime.html etc — create overlay dynamically
    menu = document.createElement('div');
    menu.id = 'mobileNavOverlay';
    menu.className = 'mobile-nav-overlay';
    menu.innerHTML = `
      <button class="mobile-nav-close" onclick="closeMobileNav()" aria-label="Close">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
          <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>
      <a href="/" class="nav-logo" style="font-size:2rem;letter-spacing:-1px;margin-bottom:16px;">XLOOP</a>
      <a href="/" onclick="closeMobileNav()">Home</a>
      <a href="/movies.html" onclick="closeMobileNav()">Movies</a>
      <a href="/collections.html" onclick="closeMobileNav()">Collections</a>
      <a href="/shows.html" onclick="closeMobileNav()">TV Shows</a>
      <a href="/anime.html" onclick="closeMobileNav()">Anime</a>
      <a href="/search.html" onclick="closeMobileNav()">Search</a>
      <a href="/admin/login.html" onclick="closeMobileNav()">Admin</a>
      <div class="mobile-nav-search">
        <input type="text" id="mobileNavSearchInput" placeholder="Search titles..." />
        <button type="button" onclick="mobileNavSearch()">Go</button>
      </div>
    `;
    document.body.appendChild(menu);
  }
  menu.classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeMobileNav() {
  const menu = document.getElementById('mobileNavOverlay');
  if (menu) menu.classList.remove('open');
  document.body.style.overflow = '';
}


// Centralized mobile navigation search and keyboard/backdrop controls.
function mobileNavSearch() {
  const input = document.getElementById('mobileNavSearchInput');
  const query = input ? input.value.trim() : '';
  if (!query) return;

  if (
    window.location.pathname.endsWith('/search.html') &&
    typeof window.runSearch === 'function'
  ) {
    window.runSearch(query, 1);
    closeMobileNav();
    return;
  }

  window.location.href = `/search.html?q=${encodeURIComponent(query)}`;
}

document.addEventListener('keydown', function (event) {
  if (event.key === 'Escape') {
    closeMobileNav();
    return;
  }

  if (event.key === 'Enter' && event.target && event.target.id === 'mobileNavSearchInput') {
    event.preventDefault();
    mobileNavSearch();
  }
});

document.addEventListener('click', function (event) {
  const menu = document.getElementById('mobileNavOverlay');
  if (menu && event.target === menu) closeMobileNav();
});


// XLOOP mobile-nav scroll-lock recovery
(function () {
  function recoverMobileNavScrollLock() {
    const menu = document.getElementById('mobileNavOverlay');
    // A page restored from the back/forward cache can retain an old inline
    // overflow lock even though the menu itself is closed.
    if (!menu || !menu.classList.contains('open')) {
      document.body.style.removeProperty('overflow');
    }
  }

  window.addEventListener('pageshow', recoverMobileNavScrollLock);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') recoverMobileNavScrollLock();
  });
  recoverMobileNavScrollLock();
})();

/* Cinejoy-style bottom navigation dock shared across all public pages. */
(function(){
function installXloopMotionSystem() {
  const body=document.body;
  if(!body||body.classList.contains('admin-body')||body.dataset.xloopMotionInstalled==='true')return;
  body.dataset.xloopMotionInstalled='true';
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const counters={title:0,heading:0,subheading:0,copy:0,kicker:0};
  const selector=[
    'h1','h2','h3','h4','h5',
    '.page-title','.search-title','.section-title','.section-header > h2',
    '.section-header > p','.section-header .section-subtitle',
    '.collection-section-head h2','.collection-section-head p',
    '.wp-section-heading .section-title','.wp-section-heading p',
    '.page-subtitle','.hero-subtitle','.section-subtitle','.section-description',
    '.search-description','.collection-section-kicker','.collection-eyebrow',
    '.profile-kicker','.section-kicker','.eyebrow','.provider-discovery-kicker',
    '[class*="subtitle"]','[class*="description"]'
  ].join(',');
  const stateSelector='button,[role="button"],[role="tab"],a[aria-current],.sort-pill,.collection-region-tab,.collection-group-tab,.dock-link,.nav-link,.tab-button,.filter-chip,input[type="button"],input[type="submit"]';
  let observer=null;
  if(!reduced&&'IntersectionObserver' in window){
    observer=new IntersectionObserver(entries=>{
      entries.forEach(entry=>{
        if(!entry.isIntersecting)return;
        entry.target.classList.add('xloop-motion-visible');
        observer.unobserve(entry.target);
      });
    },{root:null,rootMargin:'0px 0px -44px 0px',threshold:0.06});
  }
  function excluded(element){
    return !!element.closest('.admin-body,.card,.hero-collection-card,.mobile-dock,.mobile-brandbar,.navbar,.nav-menu,footer,.modal,.sheet,.toast,.search-empty,.form-field,.filter-field,[data-motion-ignore]');
  }
  function kindFor(element){
    if(element.matches('.collection-section-kicker,.collection-eyebrow,.profile-kicker,.section-kicker,.eyebrow,.provider-discovery-kicker'))return 'kicker';
    if(element.matches('h1,.page-title,.search-title'))return 'title';
    if(element.matches('h3,h4,h5,.section-header > p,.section-header .section-subtitle,.collection-section-head p,.wp-section-heading p,.page-subtitle,.hero-subtitle,.section-subtitle,.section-description,.search-description,[class*="subtitle"],[class*="description"]'))return 'subheading';
    if(element.matches('h2,.section-title,.section-header > h2,.collection-section-head h2,.wp-section-heading .section-title'))return 'heading';
    return 'copy';
  }
  function register(element){
    if(!element||element.nodeType!==1||element.dataset.xloopMotionReady==='true'||excluded(element))return;
    const text=String(element.textContent||'').trim();
    if(!text||text.length<8)return;
    const kind=kindFor(element),index=counters[kind]++,side=index%2===0?-1:1;
    let x=0,y=14,scale=.992,blur=4,duration=740;
    if(kind==='title'){y=25;scale=.985;blur=7;duration=880;}
    else if(kind==='heading'){x=side*25;y=11;scale=.99;blur=5;duration=820;}
    else if(kind==='subheading'){x=side*20;y=9;scale=.988;blur=4;duration=780;}
    else if(kind==='kicker'){x=-13;y=2;scale=1;blur=2;duration=680;}
    else {x=0;y=17;scale=.995;blur=3;duration=770;}
    element.style.setProperty('--xloop-motion-x',x+'px');
    element.style.setProperty('--xloop-motion-y',y+'px');
    element.style.setProperty('--xloop-motion-scale',String(scale));
    element.style.setProperty('--xloop-motion-blur',blur+'px');
    element.style.setProperty('--xloop-motion-duration',duration+'ms');
    element.style.setProperty('--xloop-motion-delay',Math.min(index%4,3)*64+'ms');
    element.classList.add('xloop-motion-item','xloop-motion-'+kind);
    element.dataset.xloopMotionReady='true';
    if(reduced||!observer)element.classList.add('xloop-motion-visible');
    else observer.observe(element);
  }
  function refreshText(element){
    if(!element||element.nodeType!==1||excluded(element))return;
    const target=element.matches(selector+',p')?element:element.closest(selector+',p');
    if(!target||target.dataset.xloopMotionReady!=='true')return;
    if(reduced)return;
    target.classList.remove('xloop-motion-visible');
    requestAnimationFrame(()=>target.classList.add('xloop-motion-visible'));
  }
  function stateSignature(element){
    const states=[...element.classList].filter(name=>/(^|[-_])(active|selected|current|expanded|open|checked)([-_]|$)/i.test(name)).sort().join('.');
    return [
      states,
      element.getAttribute('aria-pressed')||'',
      element.getAttribute('aria-selected')||'',
      element.getAttribute('aria-current')||'',
      element.getAttribute('aria-expanded')||'',
      element.getAttribute('data-state')||'',
      element.checked===true?'checked':''
    ].join('|');
  }
  function isSelectedState(element){
    return element.classList.contains('active')||
      element.classList.contains('selected')||
      element.classList.contains('current')||
      element.getAttribute('aria-pressed')==='true'||
      element.getAttribute('aria-selected')==='true'||
      element.getAttribute('aria-current')==='page'||
      element.getAttribute('aria-expanded')==='true'||
      element.getAttribute('data-state')==='active'||
      element.checked===true;
  }
  function registerState(element,animateInserted=false){
    if(!element||element.nodeType!==1||!element.matches(stateSelector))return;
    if(element.dataset.xloopStateReady==='true')return;
    element.dataset.xloopStateSignature=stateSignature(element);
    element.dataset.xloopStateReady='true';
    element.classList.add('xloop-stateful');
    if(animateInserted&&isSelectedState(element)){
      requestAnimationFrame(()=>{if(element.isConnected)animateStateChange(element);});
    }
  }
  function animateStateChange(element){
    element.classList.remove('xloop-state-change');
    void element.offsetWidth;
    element.classList.add('xloop-state-change');
  }
  function scan(root,animateInserted=false){
    if(!root)return;
    if(root.nodeType===1&&root.matches){
      if(root.matches(selector+',p'))register(root);
      if(root.matches(stateSelector))registerState(root,animateInserted);
    }
    if(root.querySelectorAll){
      root.querySelectorAll(selector+',p').forEach(register);
      root.querySelectorAll(stateSelector).forEach(element=>registerState(element,animateInserted));
    }
  }
  scan(body);

  // Watch selected/pressed/current states so segmented controls animate when their value changes.
  if('MutationObserver' in window){
    const stateObserver=new MutationObserver(records=>{
      records.forEach(record=>{
        const element=record.target;
        if(!element||element.nodeType!==1||!element.matches(stateSelector))return;
        const next=stateSignature(element);
        if(element.dataset.xloopStateSignature===next)return;
        element.dataset.xloopStateSignature=next;
        animateStateChange(element);
      });
    });
    stateObserver.observe(body,{attributes:true,subtree:true,attributeFilter:['class','aria-pressed','aria-selected','aria-current','aria-expanded','data-state','checked']});

    const contentObserver=new MutationObserver(records=>{
      records.forEach(record=>{
        if(record.type==='childList'){
          record.addedNodes.forEach(node=>{
            if(node.nodeType===1)scan(node,true);
            else if(node.nodeType===3)refreshText(record.target);
          });
          if(record.target&&record.target.nodeType===1)refreshText(record.target);
        }else if(record.type==='characterData'){
          refreshText(record.target.parentElement);
        }
      });
    });
    contentObserver.observe(body,{childList:true,characterData:true,subtree:true});
  }

  // Press feedback is delegated, so controls inserted later receive the same tactile response.
  const pressSelector='button:not(:disabled),[role="button"]:not([aria-disabled="true"]),[role="tab"],a[aria-current],.sort-pill,.collection-region-tab,.collection-group-tab,.dock-link,.nav-link,.tab-button,.filter-chip';
  function pressStart(event){
    const target=event.target&&event.target.closest?event.target.closest(pressSelector):null;
    if(!target||target.getAttribute('aria-disabled')==='true')return;
    target.classList.add('xloop-pressing');
  }
  function pressEnd(event){
    const target=event.target&&event.target.closest?event.target.closest(pressSelector):null;
    if(target)target.classList.remove('xloop-pressing');
  }
  body.addEventListener('pointerdown',pressStart,true);
  body.addEventListener('pointerup',pressEnd,true);
  body.addEventListener('pointercancel',pressEnd,true);
  body.addEventListener('pointerleave',pressEnd,true);
  body.addEventListener('keydown',event=>{
    if(event.key==='Enter'||event.key===' ' )pressStart(event);
  },true);
  body.addEventListener('keyup',pressEnd,true);
  body.addEventListener('click',event=>{
    const target=event.target&&event.target.closest?event.target.closest(pressSelector):null;
    if(!target||target.getAttribute('aria-disabled')==='true')return;
    requestAnimationFrame(()=>{
      requestAnimationFrame(()=>{
        if(target.isConnected)animateStateChange(target);
      });
    });
  },true);

  const motionCss='/css/motion-system.css?v=xloop-motion-system-20261216-4';
  const already=document.querySelector('link[data-xloop-motion-css]');
  if(already){
    if(already.sheet)body.classList.add('xloop-motion-ready');
    else already.addEventListener('load',()=>body.classList.add('xloop-motion-ready'),{once:true});
  }else{
    const link=document.createElement('link');
    link.rel='stylesheet';link.href=motionCss;link.dataset.xloopMotionCss='true';
    link.addEventListener('load',()=>body.classList.add('xloop-motion-ready'),{once:true});
    document.head.appendChild(link);
  }
  if(reduced)body.classList.add('xloop-motion-ready');
}

  function installMobileChrome(){
    if(!document.querySelector('.mobile-brandbar')){
      const header=document.createElement('div');
      header.className='mobile-brandbar';
      header.setAttribute('aria-label','XLOOP brand');
      header.innerHTML='<a href="/" class="mobile-brandmark" aria-label="XLOOP home"><span class="mobile-brand-symbol">X</span><span class="mobile-brand-word">XLOOP</span></a>';
      document.body.appendChild(header);
    }

    // Clear the misplaced top pill and restore one centered bottom navigation dock.
    document.querySelectorAll('.mobile-top-pill,.mobile-back-top,.mobile-chat-control').forEach(node=>node.remove());

    const items=[
      {href:'/',label:'Home',key:'home',svg:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>'},
      {href:'/movies.html',label:'Movies',key:'movies',svg:'<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="m4 9 16-5M4 15l16-5M8 4l4 5M16 4l4 5M8 15l4 5M16 15l4 5"/>'},
      {href:'/search.html',label:'Search',key:'search',svg:'<circle cx="10.8" cy="10.8" r="7.2"/><path d="m16.2 16.2 4.5 4.5"/>'},
      {href:'/shows.html',label:'TV Shows',key:'shows',svg:'<rect x="3" y="6" width="18" height="14" rx="2"/><path d="m8 3 4 3 4-3"/>'},
      {href:'/collections.html',label:'Collections',key:'collections',svg:'<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>'},
      {href:'/anime.html',label:'Anime',key:'anime',svg:'<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m10 8 6 4-6 4z"/>'}
    ];

    let dock=document.querySelector('.mobile-dock');
    if(!dock){
      dock=document.createElement('nav');
      dock.className='mobile-dock';
      dock.setAttribute('aria-label','Main navigation');
      document.body.appendChild(dock);
    }
    dock.innerHTML=items.map(item=>
      '<a class="dock-link dock-'+item.key+(item.key==='search'?' dock-search':'')+'" href="'+item.href+'" aria-label="'+item.label+'" title="'+item.label+'"><svg viewBox="0 0 24 24" aria-hidden="true">'+item.svg+'</svg></a>'
    ).join('');

    const rawPath=window.location.pathname;
    let path=rawPath.length>1&&rawPath.charAt(rawPath.length-1)==='/'?rawPath.slice(0,-1):rawPath;
    const routeAliases={'/movies':'/movies.html','/shows':'/shows.html','/series':'/shows.html','/anime':'/anime.html','/collections':'/collections.html','/search':'/search.html','/watch':'/watch.html'};
    path=routeAliases[path]||path;
    dock.querySelectorAll('.dock-link').forEach(link=>{
      const key=Array.from(link.classList).find(name=>name.indexOf('dock-')===0&&name!=='dock-link').slice(5);
      const active=(key==='home'&&path==='/')||
        (key==='movies'&&path==='/movies.html')||
        (key==='anime'&&path==='/anime.html')||
        (key==='shows'&&path==='/shows.html')||
        (key==='collections'&&path==='/collections.html')||
        (key==='search'&&(path==='/search.html'||path==='/watch.html'));
      if(active)link.classList.add('active');
      else link.classList.remove('active');
      if(active)link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    });

    // Requests navigation is omitted until a real request workflow exists.
  }

  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',installMobileChrome,{once:true});
  else installMobileChrome();
  installXloopMotionSystem();
})();
