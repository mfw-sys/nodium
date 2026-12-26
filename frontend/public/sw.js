const SHELL_CACHE = 'pinger-shell-v3';
const SNAPSHOT_CACHE = 'pinger-api-snapshot-v2';

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

const SNAPSHOT_PATTERNS = [
  /^\/api\/devices(\?.*)?$/,
  /^\/api\/dashboard\/summary(\?.*)?$/,
  /^\/api\/rack(\?.*)?$/,
  /^\/api\/topology\/links(\?.*)?$/,
  /^\/api\/incidents(\?.*)?$/,
  /^\/api\/devices\/\d+\/telemetry(\?.*)?$/,
];

function isSnapshotApiRequest(url) {
  const pathWithQuery = url.pathname + url.search;
  return SNAPSHOT_PATTERNS.some((re) => re.test(pathWithQuery));
}

function withOfflineSnapshotHeader(cachedResponse) {
  const headers = new Headers(cachedResponse.headers);
  headers.set('X-Offline-Snapshot', '1');
  return new Response(cachedResponse.body, {
    status: cachedResponse.status,
    statusText: cachedResponse.statusText,
    headers,
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE && k !== SNAPSHOT_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(async () => {
        // Prune stale /assets/* hashed chunks on activation so SHELL_CACHE does not grow unboundedly
        const shell = await caches.open(SHELL_CACHE);
        const reqs = await shell.keys();
        const assetReqs = reqs.filter((r) => new URL(r.url).pathname.startsWith('/assets/'));
        if (assetReqs.length > 40) {
          await Promise.all(assetReqs.slice(0, assetReqs.length - 40).map((r) => shell.delete(r)));
        }
      })
      .then(() => self.clients.claim())
  );
});

async function networkFirstApiSnapshot(request, timeoutMs = 12000) {
  const cache = await caches.open(SNAPSHOT_CACHE);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(request, { signal: controller.signal });
    clearTimeout(timer);

    // Gateway errors (502/503/504): fallback to cached snapshot if available
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      const cached = await cache.match(request);
      if (cached) {
        return withOfflineSnapshotHeader(cached);
      }
      return response;
    }

    // Any other valid HTTP response from server (200, 401, 403, 404, 422, etc.):
    // Cache only 200 OK responses, and always return the live server response.
    if (response.ok) {
      cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  } catch (err) {
    clearTimeout(timer);
    const cached = await cache.match(request);
    if (cached) {
      return withOfflineSnapshotHeader(cached);
    }
    throw err;
  }
}

async function networkFirstShell(request, timeoutMs = 6000) {
  const cache = await caches.open(SHELL_CACHE);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(request, { signal: controller.signal });
    clearTimeout(timer);
    if (response && response.ok) {
      cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  } catch (err) {
    clearTimeout(timer);
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }
    throw err;
  }
}

async function cacheFirstHashedAsset(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  if (response && response.ok) {
    cache.put(request, response.clone()).catch(() => undefined);
  }
  return response;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  const fetchPromise = fetch(request)
    .then((response) => {
      if (response && response.ok) {
        cache.put(request, response.clone()).catch(() => undefined);
      }
      return response;
    })
    .catch(() => cached);

  return cached || fetchPromise;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Bypass real-time, health, auth, push, branding, and favicon endpoints completely (network-only)
  if (
    url.pathname === '/api/health' ||
    url.pathname === '/api/events' ||
    url.pathname === '/api/branding' ||
    url.pathname.startsWith('/api/branding/') ||
    url.pathname === '/favicon.svg' ||
    url.pathname === '/favicon.ico' ||
    url.pathname.startsWith('/api/auth/') ||
    url.pathname.startsWith('/api/push/')
  ) {
    return;
  }

  // Read-only API snapshot endpoints (Network-First 12s timeout -> Snapshot Cache)
  if (url.pathname.startsWith('/api/')) {
    if (isSnapshotApiRequest(url)) {
      event.respondWith(
        networkFirstApiSnapshot(request, 12000).catch(
          () =>
            new Response(
              JSON.stringify({ detail: 'Offline: no cached snapshot available' }),
              {
                status: 503,
                headers: { 'Content-Type': 'application/json' },
              }
            )
        )
      );
    }
    return;
  }

  // Navigation requests -> Network-First with /index.html fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      networkFirstShell(request, 6000).catch(async () => {
        const cache = await caches.open(SHELL_CACHE);
        return (await cache.match('/index.html')) || (await cache.match('/'));
      })
    );
    return;
  }

  // Hashed Vite bundles -> Cache-First
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirstHashedAsset(request));
    return;
  }

  // Other same-origin static files (manifest, icons, fonts) -> Stale-While-Revalidate
  event.respondWith(staleWhileRevalidate(request));
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'nodium Alert',
    body: 'Network status update received.',
    tag: 'nodium-alert',
    url: '/',
    severity: 'critical',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      payload.body = event.data.text() || payload.body;
    }
  }

  const options = {
    body: payload.body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: payload.tag || 'nodium-alert',
    renotify: true,
    requireInteraction: payload.severity === 'critical',
    data: {
      url: payload.url || '/',
      severity: payload.severity || 'critical',
    },
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if (client.url.startsWith(self.location.origin) && 'focus' in client) {
            client.focus();
            if ('navigate' in client) {
              return client.navigate(targetUrl).catch(() => undefined);
            }
            client.postMessage({ type: 'PINGER_NAVIGATE', url: targetUrl });
            return undefined;
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      })
  );
});
