/* XLOOP Admin Portal — shared shell and navigation */
(() => {
  'use strict';

  const ICONS = {
    dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    add: '<path d="M12 5v14M5 12h14"/><rect x="3" y="3" width="18" height="18" rx="3"/>',
    smart: '<path d="m4 20 4.5-1 10.7-10.7a2.4 2.4 0 0 0-3.4-3.4L5.1 15.6 4 20Z"/><path d="m14.5 6.5 3.4 3.4"/>',
    manager: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
    collections: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
    cleaner: '<path d="m12 3 1.8 4.7L19 10l-5.2 2.1L12 17l-1.8-4.9L5 10l5.2-2.3L12 3Z"/><path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8Z"/>',
    import: '<path d="M12 3v12m-5-5 5 5 5-5"/><path d="M4 17v3h16v-3"/>',
    scraper: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m8 9 3 3-3 3m6 0h3"/>',
    pipeline: '<path d="M4 7h6m4 0h6M7 7v10m10-10v10M4 17h6m4 0h6"/><circle cx="7" cy="7" r="2"/><circle cx="17" cy="7" r="2"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/>',
    poster: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
    tools: '<path d="M14 6a5 5 0 0 0-6.8 6.8L3 17l4 4 4.2-4.2A5 5 0 0 0 18 10l-3 3-4-4 3-3Z"/>',
    site: '<path d="M14 3h7v7m-1-6-9 9"/><path d="M19 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h6"/>',
    logout: '<path d="M10 17l5-5-5-5m5 5H3"/><path d="M13 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>'
  };

  const GROUPS = [
    { label: 'Workspace', items: [
      ['dashboard.html', 'Dashboard', 'dashboard'],
      ['manager.html', 'Content Manager', 'manager'],
      ['collection.html', 'Collections', 'collections']
    ]},
    { label: 'Ingestion', items: [
      ['add-movie.html', 'Add Content', 'add'],
      ['add-manual.html', 'Smart Add', 'smart'],
      ['bulk-import.html', 'Bulk Import', 'import'],
      ['scraper.html', 'Telegram Scraper', 'scraper']
    ]},
    { label: 'Automation', items: [
      ['orchestrator.html', 'Master Orchestrator', 'pipeline'],
      ['cleaner.html', 'Filename Cleaner', 'cleaner']
    ]},
    { label: 'Maintenance', items: [
      ['fix-posters.html', 'Fix Posters', 'poster'],
      ['localhost.html', 'System Utilities', 'tools']
    ]}
  ];

  const PAGE_META = {
    'dashboard.html': ['Workspace', 'Dashboard'],
    'manager.html': ['Workspace', 'Content Manager'],
    'collection.html': ['Workspace', 'Collections'],
    'add-movie.html': ['Ingestion', 'Add Content'],
    'add-manual.html': ['Ingestion', 'Smart Add'],
    'bulk-import.html': ['Ingestion', 'Bulk Import'],
    'scraper.html': ['Ingestion', 'Telegram Scraper'],
    'orchestrator.html': ['Automation', 'Master Orchestrator'],
    'cleaner.html': ['Automation', 'Filename Cleaner'],
    'fix-posters.html': ['Maintenance', 'Fix Posters'],
    'localhost.html': ['Maintenance', 'System Utilities']
  };

  function svg(name) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }

  function getPageKey() {
    const name = (location.pathname.split('/').pop() || 'dashboard.html').toLowerCase();
    return name === 'add-series.html' ? 'add-movie.html' : name;
  }

  function ensureShell() {
    const body = document.body;
    let layout = body.querySelector('.admin-layout');
    let sidebar = body.querySelector('.admin-sidebar');
    let main = body.querySelector('.admin-content');

    // Movie Manager historically used a separate header/container layout.
    // Move the existing DOM nodes into the shared shell without replacing any
    // form, tab, result or modal nodes, so all event handlers and IDs survive.
    if (!layout && !sidebar && location.pathname.endsWith('/manager.html')) {
      const header = body.querySelector('.header');
      const container = body.querySelector('.container');
      if (!header || !container) return;
      layout = document.createElement('div');
      layout.className = 'admin-layout';
      sidebar = document.createElement('aside');
      sidebar.className = 'admin-sidebar';
      sidebar.id = 'adminSidebar';
      const backdrop = document.createElement('div');
      backdrop.className = 'sidebar-backdrop';
      backdrop.id = 'sidebarBackdrop';
      backdrop.setAttribute('aria-hidden', 'true');
      main = document.createElement('main');
      main.className = 'admin-content';
      layout.append(sidebar, backdrop, main);
      body.insertBefore(layout, body.firstChild);
      main.append(header, container);
      header.classList.add('ap-manager-heading');
    }

    if (!sidebar || !main) return;
    sidebar.id = 'adminSidebar';
    let logo = sidebar.querySelector('.admin-logo');
    if (!logo) {
      logo = document.createElement('div');
      logo.className = 'admin-logo';
      sidebar.insertBefore(logo, sidebar.firstChild);
    }
    logo.innerHTML =
      '<a class="ap-brand" href="/admin/dashboard.html" aria-label="XLOOP Admin home">' +
        '<span class="ap-brand-mark">X</span>' +
        '<span class="ap-brand-copy"><span class="ap-brand-name">XLOOP</span><span class="ap-brand-sub">Admin Studio</span></span>' +
      '</a>' +
      '<button class="sidebar-close-btn" type="button" onclick="closeMobileSidebar()" aria-label="Close navigation">' +
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m18 6-12 12M6 6l12 12"/></svg>' +
      '</button>';

    let nav = sidebar.querySelector('.admin-nav');
    if (!nav) {
      nav = document.createElement('nav');
      nav.className = 'admin-nav';
      sidebar.appendChild(nav);
    }
    nav.setAttribute('aria-label', 'Admin navigation');
    const pageKey = getPageKey();
    nav.innerHTML = GROUPS.map(group =>
      '<div class="ap-nav-group">' +
        '<div class="ap-nav-label">' + group.label + '</div>' +
        group.items.map(([href, label, icon]) => {
          const active = href === pageKey || (pageKey === 'add-series.html' && href === 'add-movie.html');
          return '<a class="ap-nav-link' + (active ? ' active' : '') + '" href="/admin/' + href + '"' +
            (active ? ' aria-current="page"' : '') + '>' + svg(icon) + '<span>' + label + '</span></a>';
        }).join('') +
      '</div>'
    ).join('') +
    '<div class="ap-nav-spacer"></div>' +
    '<div class="ap-nav-footer">' +
      '<a class="ap-nav-link" href="/" target="_blank" rel="noopener">' + svg('site') + '<span>Open Website</span></a>' +
      '<a class="ap-nav-link ap-logout" href="#" onclick="logout(); return false;">' + svg('logout') + '<span>Sign Out</span></a>' +
    '</div>';

    let backdrop = layout.querySelector('.sidebar-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.className = 'sidebar-backdrop';
      backdrop.id = 'sidebarBackdrop';
      layout.insertBefore(backdrop, main);
    }
    backdrop.id = 'sidebarBackdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.onclick = () => {
      if (typeof window.closeMobileSidebar === 'function') window.closeMobileSidebar();
      else {
        sidebar.classList.remove('open');
        backdrop.classList.remove('visible');
        backdrop.setAttribute('aria-hidden', 'true');
      }
    };

    const meta = PAGE_META[pageKey] || ['Admin', 'Workspace'];
    if (!main.querySelector('.ap-topbar')) {
      const topbar = document.createElement('div');
      topbar.className = 'ap-topbar';
      topbar.innerHTML =
        '<div class="ap-topbar-left">' +
          '<button class="ap-menu-toggle" type="button" aria-label="Open navigation">' + svg('menu') + '</button>' +
          '<div class="ap-topbar-context">' +
            '<div class="ap-breadcrumb">XLOOP / <span>' + meta[0] + '</span></div>' +
            '<div class="ap-topbar-caption">' + meta[1] + ' workspace</div>' +
          '</div>' +
        '</div>' +
        '<div class="ap-topbar-actions">' +
          '<a class="ap-topbar-link" href="/" target="_blank" rel="noopener">' + svg('site') + '<span class="ap-link-long">View Website</span></a>' +
          '<span class="ap-admin-chip">Admin</span>' +
        '</div>';
      main.insertBefore(topbar, main.firstChild);
      const menuButton = topbar.querySelector('.ap-menu-toggle');
      menuButton.addEventListener('click', () => {
        if (typeof window.openMobileSidebar === 'function') window.openMobileSidebar();
        else sidebar.classList.add('open');
        backdrop.classList.add('visible');
        backdrop.setAttribute('aria-hidden', 'false');
      });
    }

    // Keep the pre-existing mobile hamburger from appearing beside the new
    // shared topbar control.
    main.querySelectorAll('.mobile-menu-btn').forEach(button => {
      button.classList.add('ap-legacy-menu-hidden');
      button.setAttribute('aria-hidden', 'true');
      button.tabIndex = -1;
    });

    // The shared drawer replaces inconsistent per-page bottom navigation.
    main.querySelectorAll('.admin-bottom-nav').forEach(node => node.remove());
    main.classList.add('ap-ready');
    const firstContent = [...main.children].find(node => !node.classList.contains('ap-topbar'));
    if (firstContent) firstContent.classList.add('ap-page-enter');
    enhanceAdminPageMotion(main);
  }

  function enhanceAdminPageMotion(main) {
    if (!main || main.dataset.apMotionReady === 'true') return;
    main.dataset.apMotionReady = 'true';
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion || !('IntersectionObserver' in window)) return;
    const selector = [
      '.admin-content .dash-stat','.admin-content .ap-dash-action','.admin-content .orch-card',
      '.admin-content .cm-panel','.admin-content .add-card','.admin-content .form-card',
      '.admin-content .paste-card','.admin-content .preview-card','.admin-content .cleaner-card',
      '.admin-content .poster-card','.admin-content .mode-card','.admin-content .orch-mode-card',
      '.admin-content .dash-table-card','.admin-content .ap-dash-shortcuts','.admin-content .ap-dash-pipeline',
      '.admin-content .ap-dash-sync','.admin-content .ap-dash-recent'
    ].join(',');
    const nodes = [...main.querySelectorAll(selector)].slice(0, 48);
    if (!nodes.length) return;
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const node = entry.target;
        const siblings = node.parentElement ? [...node.parentElement.querySelectorAll(':scope > .ap-reveal')] : [];
        node.style.setProperty('--ap-reveal-delay', Math.max(0, siblings.indexOf(node)) % 6 * 35 + 'ms');
        node.classList.add('ap-reveal-visible');
        observer.unobserve(node);
      });
    }, { threshold: 0.06, rootMargin: '0px 0px -28px 0px' });
    nodes.forEach(node => {
      if (node.getBoundingClientRect().top > window.innerHeight * 0.9) {
        node.classList.add('ap-reveal');
        observer.observe(node);
      }
    });
  }

  function start() {
    ensureShell();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();