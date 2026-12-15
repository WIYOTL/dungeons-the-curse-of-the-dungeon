const CACHE_NAME = 'dungeons-shell-v21';
const BASE_URL = new URL('./', self.location.href);
const APP_ASSETS = [
    'index.html',
    'privacy.html',
    'manifest.webmanifest',
    'icons/dungeon-logo-d.png',
    'icons/dungeon-192.png',
    'icons/dungeon-512.png',
    'wiyotl_logo.webp',
    'js/i18n.js',
    'js/supabase-config.js',
    'js/loading-screen.js',
    'js/game-utils.js',
    'js/secondary-missions.js',
    'js/game-core.js',
    'js/save-progression.js',
    'js/game-runtime.js',
    'js/cloud-sync.js',
    'js/cloud-save.js',
    'js/onboarding.js',
    'js/pwa.js'
].map(path => new URL(path, BASE_URL).href);

self.addEventListener('install', event => {
    event.waitUntil(caches.open(CACHE_NAME)
        .then(cache => cache.addAll(APP_ASSETS))
        .then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
    event.waitUntil(caches.keys()
        .then(keys => Promise.all(keys.filter(key =>
            key.startsWith('dungeons-shell-') && key !== CACHE_NAME
        ).map(key => caches.delete(key))))
        .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin) return;
    if (request.mode === 'navigate') {
        // Seule la page du jeu sert de shell hors ligne : une navigation vers
        // privacy.html (ou une réponse d'erreur) ne doit pas écraser le shell en cache.
        const shellUrl = new URL('index.html', BASE_URL);
        event.respondWith(fetch(request)
            .then(response => {
                if (response.ok && new URL(request.url).pathname !== new URL('privacy.html', BASE_URL).pathname) {
                    const copy = response.clone();
                    event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(shellUrl, copy)));
                }
                return response;
            })
            .catch(async () => (
                // privacy.html est pré-caché : hors ligne, la navigation vers une page
                // pré-cachée doit servir cette page, pas le shell du jeu.
                await caches.match(request)
                || await caches.match(shellUrl)
                || Response.error())));
        return;
    }
    // Réseau d'abord pour les scripts : en cache-first, un iPhone déjà venu continuait
    // d'exécuter l'ancien JS (compteur de leviers resté à 0/10) même après mise à jour.
    // Le cache ne sert qu'en secours hors ligne, et chaque réponse réseau rafraîchit le cache.
    event.respondWith(fetch(request)
        .then(response => {
            if (response && response.ok) {
                const copy = response.clone();
                event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(request, copy)));
            }
            return response;
        })
        .catch(async () => (await caches.match(request) || Response.error())));
});
