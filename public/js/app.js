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

function createCard(item, type, index = 0) {
  const isMovie = type === 'movie';
  const url = `/watch.html?id=${item._id}&type=${type}`;
  
  // Top-left main badge — show actual type
  const actualType = item.type || type;
  const topBadge = isMovie
    ? (item.quality === '4K' ? '<div class="card-badge hd">4K</div>' : '<div class="card-badge">HD</div>')
    : actualType === 'anime'
      ? '<div class="card-badge" style="background:#8b5cf6">ANIME</div>'
      : '<div class="card-badge">SERIES</div>';
  
  // Bottom info dynamic badges
  let badgesHtml = '';
  
  const visibleCodecs = getVisibleVideoCodecs(item);
  if (visibleCodecs.length) {
    badgesHtml += visibleCodecs.map(c => `<span class="c-badge c-badge-glass c-codec">${c}</span>`).join('');
  }
  
  if (item.languages && item.languages.length > 0) {
    const langs = item.languages.filter(l => l.toLowerCase() !== 'unknown').slice(0, 3);
    badgesHtml += langs.map(l => `<span class="c-badge c-badge-glass c-lang">${l}</span>`).join('');
    const validLangsCount = item.languages.filter(l => l.toLowerCase() !== 'unknown').length;
    if (validLangsCount > 3) badgesHtml += `<span class="c-badge c-badge-glass c-lang">+${validLangsCount-3}</span>`;
  }

  const delay = (Math.min(index, 10) * 0.025).toFixed(3);
  const poster = item.poster || '';
  const initials = getInitials(item.title);

  const imgOrPlaceholder = poster
    ? `<img
        src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
        data-src="${poster}"
        alt="${item.title}"
        class="card-img lazy-img"
        onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"
        onload="this.classList.add('loaded')"
      >
      <div class="card-no-poster" style="display:none">
        <div class="np-initials">${initials}</div>
        <div class="np-title">${item.title}</div>
      </div>`
    : `<div class="card-no-poster">
        <div class="np-initials">${initials}</div>
        <div class="np-title">${item.title}</div>
      </div>`;

  return `
    <a href="${url}" class="card" style="animation-delay: ${delay}s">
      ${topBadge}
      ${imgOrPlaceholder}
      <div class="card-info">
        <div class="card-title">${item.title}</div>
        <div class="card-sub">${item.year || ''} • ${isMovie ? 'Movie' : (item.type === 'anime' ? 'Anime' : 'Series')}${item.rating ? ' • <span class="card-star">★</span> ' + Number(item.rating).toFixed(1) : ''}</div>
        <div class="card-badges-row">${badgesHtml}</div>
      </div>
    </a>
  `;
}

function createWideCard(item, type, index = 0) {
  const url = `/watch.html?id=${item._id}&type=${type}`;
  const delay = (Math.min(index, 10) * 0.025).toFixed(3);
  const img = item.backdrop || item.poster || '';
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

  const imgOrPlaceholder = img
    ? `<img
        src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
        data-src="${img}"
        alt="${item.title}"
        class="card-img lazy-img"
        style="aspect-ratio:16/9"
        onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"
        onload="this.classList.add('loaded')"
      >
      <div class="card-no-poster wide" style="display:none">
        <div class="np-initials">${initials}</div>
        <div class="np-title">${item.title}</div>
      </div>`
    : `<div class="card-no-poster wide">
        <div class="np-initials">${initials}</div>
        <div class="np-title">${item.title}</div>
      </div>`;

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

// Lazy image loader using IntersectionObserver
function activateLazyImages() {
  const images = document.querySelectorAll('img.lazy-img');
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const img = entry.target;
          img.src = img.dataset.src;
          observer.unobserve(img);
        }
      });
    }, { rootMargin: '100px' });
    images.forEach(img => observer.observe(img));
  } else {
    // Fallback for old browsers
    images.forEach(img => { img.src = img.dataset.src; });
  }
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
      if (!items.length) { target.innerHTML = '<div class="empty-state">Nothing to show here yet.</div>'; return []; }
      target.innerHTML = items.map((item, index) => createCard(item, item.type || type, index)).join('');
      activateLazyImages();
      return items;
    } catch (error) {
      console.warn('[XLOOP shelf]', id, error.message);
      target.innerHTML = '<div class="empty-state">Could not load this shelf.</div>';
      return [];
    }
  }
  const esc = value => String(value || '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  try {
    let featured = [];
    try { featured = await fetchItems('/api/movies/featured'); } catch (error) { console.warn('[XLOOP hero]', error.message); }
    if (featured.length) {
      let current = 0, timer = null;
      const content = document.getElementById('heroContent');
      const dots = document.getElementById('heroDots');
      function renderHero() {
        const item = featured[current];
        document.getElementById('heroBg').style.backgroundImage = 'url("' + (item.backdrop || item.poster || '') + '")';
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
        const title = esc(item.title), poster = esc(item.poster || item.backdrop || '');
        const rating = item.rating ? Number(item.rating).toFixed(1) : 'N/A';
        return '<a class="rank-card" href="' + href + '" aria-label="Rank ' + (index + 1) + ': ' + title + '">' +
          '<span class="rank-art"><span class="rank-number">' + String(index + 1).padStart(2, '0') + '</span>' +
          '<span class="rank-poster"><img src="' + poster + '" alt="' + title + '" loading="lazy"></span></span>' +
          '<span class="rank-copy"><strong>' + title + '</strong><span><b>★</b> ' + rating + ' &nbsp; ' + (item.year || '') + '</span></span></a>';
      }).join('') : '<div class="empty-state">Top titles will appear here.</div>';
    }
    await Promise.all([
      renderShelf('/api/series/trending', 'trendingSeriesSlider', 'series'),
      renderShelf('/api/movies/latest', 'latestSlider', 'movie'),
      renderShelf('/api/movies/top-rated', 'topRatedSlider', 'movie'),
      renderShelf('/api/movies/by-language/Telugu', 'teluguSlider', 'movie'),
      renderShelf('/api/movies/by-language/English', 'englishSlider', 'movie'),
      renderShelf('/api/series/latest?type=anime&limit=20', 'animeSlider', 'anime'),
      renderShelf('/api/movies/by-genre/Action', 'actionSlider', 'movie'),
      renderShelf('/api/movies/by-genre/Thriller', 'crimeSlider', 'movie')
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
    genre:   '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>',
    year:    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
    quality: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>',
    lang:    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/></svg>',
    sort:    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>',
  };

  // Per-id metadata map (fallback: guess from id)
  const META = Object.assign({
    genreFilter:    { icon: ICONS.genre,   label: 'Genre' },
    yearFilter:     { icon: ICONS.year,    label: 'Year' },
    qualityFilter:  { icon: ICONS.quality, label: 'Quality' },
    langFilter:     { icon: ICONS.lang,    label: 'Language' },
    sortFilter:     { icon: ICONS.sort,    label: 'Sort By' },
  }, opts || {});

  // Close all open dropdowns
  function closeAll(except) {
    document.querySelectorAll('.custom-select').forEach(cs => {
      if (cs !== except) cs.classList.remove('open');
    });
  }

  // Build wrappers for each select
  document.querySelectorAll('select.filter-select').forEach(select => {
    // Skip if already wrapped
    if (select.closest('.custom-select-wrapper')) return;

    select.style.display = 'none';

    // Determine meta — allow data attrs to override
    const id = select.id;
    let meta = META[id] || { icon: '', label: select.dataset.label || '' };
    if (select.dataset.icon)  meta = { icon: select.dataset.icon,  label: meta.label };
    if (select.dataset.label) meta.label = select.dataset.label;

    // Wrapper
    const wrapper = document.createElement('div');
    wrapper.className = 'custom-select-wrapper';
    select.parentNode.insertBefore(wrapper, select);
    wrapper.appendChild(select);

    // Pill button
    const pill = document.createElement('div');
    pill.className = 'custom-select';
    pill.setAttribute('role', 'button');
    pill.setAttribute('tabindex', '0');

    const iconEl  = document.createElement('span');
    iconEl.className = 'filter-icon';
    iconEl.innerHTML = meta.icon;

    const labelEl = document.createElement('span');
    labelEl.className = 'label-text';
    labelEl.textContent = select.options[select.selectedIndex]?.text || meta.label;

    const arrow = document.createElement('span');
    arrow.className = 'arrow';
    arrow.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>';

    pill.appendChild(iconEl);
    pill.appendChild(labelEl);
    pill.appendChild(arrow);
    wrapper.appendChild(pill);

    // Dropdown panel
    const panel = document.createElement('div');
    panel.className = 'custom-options';

    // Header label
    if (meta.label) {
      const hdr = document.createElement('div');
      hdr.className = 'custom-options-header';
      hdr.textContent = meta.label;
      panel.appendChild(hdr);
    }

    // Options
    function buildOptions() {
      // Remove old options (not the header)
      Array.from(panel.querySelectorAll('.custom-option')).forEach(el => el.remove());

      Array.from(select.options).forEach((opt, idx) => {
        const item = document.createElement('div');
        item.className = 'custom-option' + (idx === select.selectedIndex ? ' selected' : '');
        item.textContent = opt.text;
        item.addEventListener('click', () => {
          select.selectedIndex = idx;
          labelEl.textContent = opt.text;
          panel.querySelectorAll('.custom-option').forEach(c => c.classList.remove('selected'));
          item.classList.add('selected');
          pill.classList.remove('open');
          pill.classList.toggle('has-value', idx > 0);
          select.dispatchEvent(new Event('change'));
        });
        panel.appendChild(item);
      });
    }
    buildOptions();
    wrapper.appendChild(panel);

    // Re-sync if native select changes programmatically (e.g. reset)
    select.addEventListener('change', () => {
      const si = select.selectedIndex;
      labelEl.textContent = select.options[si]?.text || meta.label;
      pill.classList.toggle('has-value', si > 0);
      panel.querySelectorAll('.custom-option').forEach((c, i) => {
        c.classList.toggle('selected', i === si);
      });
    });

    // If options are added dynamically after init (e.g. year dropdown filled by JS)
    // observe mutations and rebuild
    new MutationObserver(() => buildOptions())
      .observe(select, { childList: true });

    // Toggle open on click/keyboard
    pill.addEventListener('click', e => {
      e.stopPropagation();
      const isOpen = pill.classList.contains('open');
      closeAll();
      pill.classList.toggle('open', !isOpen);
    });
    pill.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pill.click(); }
      if (e.key === 'Escape') pill.classList.remove('open');
    });
  });

  // Close when clicking outside
  if (!window._customSelectDocListener) {
    window._customSelectDocListener = true;
    document.addEventListener('click', () => closeAll());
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

/* XLOOP GLOBAL DEPTH INTERACTION — pointer-follow tilt and specular light. */
(function(){
if(!(window.matchMedia&&window.matchMedia('(hover:hover) and (pointer:fine)').matches))return;
let active=null;const selector='.card,.card-wide,.rank-card,.hero-collection-card';
function reset(card){if(!card)return;card.style.setProperty('--tilt-x','0deg');card.style.setProperty('--tilt-y','0deg');card.style.setProperty('--pointer-x','50%');card.style.setProperty('--pointer-y','50%');}
document.addEventListener('pointermove',function(event){
if(event.pointerType==='touch')return;
const card=event.target&&event.target.closest?event.target.closest(selector):null;
if(active&&active!==card)reset(active);active=card;if(!card)return;
const r=card.getBoundingClientRect();if(!r.width||!r.height)return;
const x=Math.max(0,Math.min(1,(event.clientX-r.left)/r.width)),y=Math.max(0,Math.min(1,(event.clientY-r.top)/r.height));
const amount=card.classList.contains('hero-collection-card')?5.5:card.classList.contains('rank-card')?3:4;
card.style.setProperty('--tilt-x',((x-.5)*amount*2).toFixed(2)+'deg');
card.style.setProperty('--tilt-y',((.5-y)*amount*2).toFixed(2)+'deg');
card.style.setProperty('--pointer-x',(x*100).toFixed(1)+'%');card.style.setProperty('--pointer-y',(y*100).toFixed(1)+'%');
}, {passive:true});
document.addEventListener('pointerout',function(event){
if(!active)return;const next=event.relatedTarget;if(next&&active.contains(next))return;
if(event.target===active||active.contains(event.target)){reset(active);active=null;}
});
window.addEventListener('blur',function(){reset(active);active=null;});
})();
