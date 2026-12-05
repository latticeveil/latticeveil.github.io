/* LatticeVeil reader service worker.
 * Network first for pages and chapter text so a live update always wins;
 * cache first for the static shell so the app still opens with no signal.
 */
const CACHE_VERSION = 'latticeveil-reader-v10';
const SHELL_CACHE = CACHE_VERSION + '-shell';
const CHAPTER_CACHE = CACHE_VERSION + '-chapters';

const PRECACHE_FILES = [
    './index.html',
    './echoes.html',
    './odyssey.html',
    './assets/reader.css',
    './assets/reader.js',
    './assets/reader-position.js',
    './assets/odyssey-discovery.js',
    './assets/pwa.css',
    './assets/pwa-install.js',
    './assets/download-app.css',
    './assets/download-app.js',
    './assets/tos-modal.css',
    './assets/tos-acceptance.js',
    './assets/app/icon-192.png',
    './assets/app/icon-512.png',
    './manifest-echoes.webmanifest',
    './manifest-odyssey.webmanifest'
];

// Chapter text is the whole point of the app, so keep a copy of each book.
// The names are fixed per book, so probe a bounded range and skip what the
// repository does not have yet.
const CHAPTER_RANGES = [
    { folder: 'chapters/echoes/', prefix: 'frame-', upto: 40 },
    { folder: 'chapters/odyssey/', prefix: 'knot-', upto: 20 }
];

async function precacheChapters() {
    const cache = await caches.open(CHAPTER_CACHE);
    const targets = [];
    CHAPTER_RANGES.forEach((range) => {
        for (let n = 1; n <= range.upto; n += 1) {
            const name = n.toString().padStart(2, '0');
            targets.push('./' + range.folder + range.prefix + name + '.md');
        }
    });

    await Promise.all(targets.map(async (url) => {
        try {
            if (await cache.match(url)) return;
            const response = await fetch(url, { cache: 'reload' });
            if (response.ok) await cache.put(url, response);
        } catch (_) {
            // Missing chapter or no network on install: nothing to store.
        }
    }));
}

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(SHELL_CACHE)
            .then((cache) => Promise.all(
                PRECACHE_FILES.map((file) => cache.add(new Request(file, { cache: 'reload' })).catch(() => null))
            ))
            .then(precacheChapters)
            .catch(() => {})
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys.filter((key) => key !== SHELL_CACHE && key !== CHAPTER_CACHE)
                    .map((key) => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

function cachePut(cacheName, request, response) {
    if (!response || !response.ok || response.type === 'opaque' || response.redirected) return;
    caches.open(cacheName).then((cache) => cache.put(request, response.clone())).catch(() => {});
}

function fromCache(request, cacheName) {
    return caches.match(request, { cacheName })
        .then((hit) => hit || caches.match(request, { ignoreSearch: true }))
        .then((hit) => hit || null);
}

async function networkFirst(request, cacheName, fallbackUrl) {
    try {
        const response = await fetch(request);
        cachePut(cacheName, request, response);
        return response;
    } catch (error) {
        const cached = await fromCache(request, cacheName);
        if (cached) return cached;
        if (fallbackUrl) {
            const fallback = await caches.match(fallbackUrl);
            if (fallback) return fallback;
        }
        throw error;
    }
}

// Static files: serve the cached copy straight away, refresh it in the
// background. Editing a stylesheet or script here lands on the next load
// without anyone having to bump a version number.
async function staleWhileRevalidate(request, cacheName) {
    // ignoreSearch: pages request assets as reader.js?v=..., the cache holds the
    // bare URL, and offline those must still resolve.
    const cached = await caches.match(request, { ignoreSearch: true });
    const network = fetch(request)
        .then((response) => {
            cachePut(cacheName, request, response);
            return response;
        })
        .catch(() => null);

    if (cached) return cached;

    const fresh = await network;
    if (fresh) return fresh;
    throw new Error('offline and not cached');
}

// Odyssey probes chapter files with HEAD to discover them. Offline there is no
// server, so answer from the cached text and let the reader find its chapters.
async function chapterHead(request) {
    try {
        const response = await fetch(request);
        if (response.ok || response.status === 404) return response;
    } catch (_) {
        // Offline: fall through to the cached copy of this chapter.
    }

    const cached = await caches.match(new Request(request.url));
    return new Response(null, { status: cached ? 200 : 404 });
}

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET' && request.method !== 'HEAD') return;

    let url;
    try {
        url = new URL(request.url);
    } catch (_) {
        return;
    }
    if (url.origin !== self.location.origin) return;

    if (request.mode === 'navigate') {
        event.respondWith(networkFirst(request, SHELL_CACHE, './index.html'));
        return;
    }

    if (url.pathname.indexOf('/chapters/') !== -1 || /\.md$/i.test(url.pathname)) {
        event.respondWith(request.method === 'HEAD' ? chapterHead(request) : networkFirst(request, CHAPTER_CACHE));
        return;
    }

    if (/\.(?:css|js|png|jpe?g|webp|svg|ico|woff2?|ttf|webmanifest)$/i.test(url.pathname) ||
        url.pathname.indexOf('/assets/') !== -1) {
        event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
    }
});
