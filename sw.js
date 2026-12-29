/* ════════════════════════════════════════════════════════════════
   Be the Imam: Steps of Muḥammad ﷺ 〜 Service Worker
   Offline-first PWA for the GitHub Pages static site.

   Strategies:
   • App shell (HTML/JS/font/icons)  → precached at install, then
     network-first so content updates ship immediately, with the
     cached copy as the offline fallback.
   • Content & media (.md, images)   → cache-first, refreshed in the
     background (stale-while-revalidate) so repeat reads are instant
     and work with no connection.
   • Cross-origin CDNs (Tailwind,
     Google Fonts, jsdelivr)          → cache-first with a runtime
     cap; the app still renders offline once they are cached.
   ════════════════════════════════════════════════════════════════ */

/* The app's one version number. The footer shows it and the Update button
   compares against it. Bump it on every push, or phones keep the old build:
     last digit   v1.0.0 → v1.0.1   cards, wording, small fixes
     middle digit v1.0 → v1.1.0     a new feature
     first digit  v1 → v2.0.0       a big redesign */
const VERSION = 'v1.1.0';
const SHELL_CACHE = `shell-${VERSION}`;
const RUNTIME_CACHE = `runtime-${VERSION}`;
const CDN_CACHE = `cdn-${VERSION}`;

const MAX_RUNTIME_ENTRIES = 300;
const MAX_CDN_ENTRIES = 60;

/* Everything needed for the app to open and render offline. */
const PRECACHE = [
  './',
  './index.html',
  './web/render.html',
  './web/preview.html',
  './web/app-meta.js',
  './web/nav-data.js',
  './web/default-plan.js',
  './web/plan.js',
  './web/plan-ui.js',
  './web/qalb-data.js',
  './web/qalb-ui.js',
  './web/dua-match.js',
  './web/dua-check-ui.js',
  './web/dua-index.json',
  './web/card-sheet.js',
  './web/hijri-data.js',
  './web/hijri.js',
  './web/moon.js',
  './web/tips.js',
  './web/sun-clock.js',
  './web/pwa-install.js',
  './fonts/UthmanicHafsVer18.ttf',
  './assets/black-flag.jpeg',
  './assets/black-flag-nur.jpeg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/apple-touch-icon.png',
  './manifest.json',
];

/* ── install: precache the shell, activate immediately ── */
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      // cache:'reload' skips the browser's HTTP cache, so a fresh install never
      // pre-caches a copy that is already ten minutes stale.
      .then((cache) => Promise.all(PRECACHE.map((url) => cache.add(new Request(url, { cache: 'reload' })))))
      .then(() => self.skipWaiting())
  );
});

/* ── activate: drop caches from older versions ── */
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => ![SHELL_CACHE, RUNTIME_CACHE, CDN_CACHE].includes(key))
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

/* ── helpers ── */
function isNavigation(request) {
  return request.mode === 'navigate'
    || (request.method === 'GET' && request.headers.get('accept')?.includes('text/html'));
}

function isCdn(request) {
  const host = new URL(request.url).hostname;
  return ['cdn.tailwindcss.com', 'fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net']
    .includes(host);
}

function isStaticAsset(request) {
  return /\.(js|css|ttf|woff2?|png|jpe?g|svg|webp|json|md)(\?.*)?$/i.test(new URL(request.url).pathname);
}

async function trimCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxEntries) {
    await Promise.all(keys.slice(0, keys.length - maxEntries).map((key) => cache.delete(key)));
  }
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response && (response.ok || response.type === 'opaque')) {
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    // Full offline fallback for any in-app page: hand back the viewer shell.
    return cache.match('./web/render.html', { ignoreSearch: true })
      || cache.match('./index.html');
  }
}

/* The app's own code (JS / CSS / JSON / HTML): always the latest when online.
   Stale-while-revalidate is right for markdown and images, but wrong for code 〜
   it served the previous version of a script for one whole launch, so a new
   page could run against an old script. 'no-cache' makes the browser
   revalidate instead of trusting its own HTTP cache; offline falls back to
   the last copy we kept. */
async function codeNetworkFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(new Request(request, { cache: 'no-cache' }));
    if (response && response.ok) cache.put(request, response.clone());
    return response;
  } catch (err) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    throw err;
  }
}

function isAppCode(request) {
  return /\.(js|css|json|html)$/i.test(new URL(request.url).pathname);
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response && (response.ok || response.type === 'opaque')) {
    cache.put(request, response.clone());
    await trimCache(cacheName, cacheName === CDN_CACHE ? MAX_CDN_ENTRIES : MAX_RUNTIME_ENTRIES);
  }
  return response;
}

/* Stale-while-revalidate: serve cache instantly, update in background.
   `exact` matches the full URL, query included. CDN files need it: every
   Google Fonts stylesheet shares the path /css2 and differs only in its
   ?family=… query, so ignoring the query handed one page another page's
   font stylesheet (a card could render in the wrong typeface until the
   reader refreshed). */
async function staleWhileRevalidate(request, cacheName, exact) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreSearch: !exact });
  const fetched = fetch(request)
    .then((response) => {
      if (response && (response.ok || response.type === 'opaque')) {
        cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => cached);
  return cached || fetched;
}

/* ── fetch routing ── */
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin && !isCdn(request)) return; // let the browser handle the rest

  // Pages (index / render): fresh copy when online,
  // cached copy when offline.
  if (isNavigation(request)) {
    event.respondWith(networkFirst(request, SHELL_CACHE));
    return;
  }

  // CDN libraries & fonts: cache once, reuse forever (until a new VERSION).
  if (isCdn(request)) {
    event.respondWith(staleWhileRevalidate(request, CDN_CACHE, true));
    return;
  }

  // The app's own code: fresh whenever there is a connection.
  if (isAppCode(request)) {
    event.respondWith(codeNetworkFirst(request));
    return;
  }

  // Content markdown, fonts, images: instant from cache, refresh behind.
  if (isStaticAsset(request)) {
    event.respondWith(staleWhileRevalidate(request, RUNTIME_CACHE));
  }
});

/* ── message: allow the page to trigger an immediate update ── */
/* The page talks to the worker through a MessageChannel and gets its answer on port 0.
   GET_VERSION  → { version }: the build this phone is actually running.
   CLEAR_CARDS  → { cleared }: drop cached cards and images so the next open is fresh. */
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') { self.skipWaiting(); return; }
  const reply = event.ports && event.ports[0];
  if (!reply) return;
  if (event.data === 'GET_VERSION') reply.postMessage({ version: VERSION });
  if (event.data === 'CLEAR_CARDS') {
    event.waitUntil(caches.delete(RUNTIME_CACHE).then((cleared) => reply.postMessage({ cleared })));
  }
});
