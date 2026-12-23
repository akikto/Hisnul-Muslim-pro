const CACHE_NAME = 'hmbn-app-v6';
const AUDIO_CACHE = 'hmbn-audio-v1';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json'
];
const OPTIONAL_ASSETS = [
  './privacy-policy.html',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-192.png',
  './icons/maskable-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      // Bypass the HTTP cache so an update never stores stale files
      await cache.addAll(CORE_ASSETS.map(url => new Request(url, { cache: 'reload' })));
      await Promise.allSettled(
        OPTIONAL_ASSETS.map(async url => {
          const res = await fetch(url);
          if (res && res.ok) await cache.put(url, res);
        })
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  const keep = new Set([CACHE_NAME, AUDIO_CACHE]);
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('hmbn-') && !keep.has(k)).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isAudioRequest(request, url) {
  if (request.destination === 'audio') return true;
  if (url.protocol === 'https:' && /\.(mp3|m4a|ogg|opus|wav|aac)(\?|$)/i.test(url.pathname + url.search)) {
    return true;
  }
  return false;
}

async function handleRangeResponse(cached, rangeHeader) {
  if (!cached || cached.type === 'opaque' || cached.status !== 200) {
    return cached;
  }
  const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader || '');
  if (!match) return cached;
  const buf = await cached.arrayBuffer();
  const total = buf.byteLength;
  const start = match[1] ? parseInt(match[1], 10) : 0;
  const end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
  if (isNaN(start) || isNaN(end) || start > end || start >= total) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` }
    });
  }
  const slice = buf.slice(start, end + 1);
  return new Response(slice, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': cached.headers.get('Content-Type') || 'audio/mpeg',
      'Content-Length': String(slice.byteLength),
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes'
    }
  });
}

async function cacheFirstAudio(request) {
  const cache = await caches.open(AUDIO_CACHE);
  const rangeHeader = request.headers.get('range');
  const cached = await cache.match(request.url);
  if (cached) {
    return rangeHeader ? handleRangeResponse(cached, rangeHeader) : cached;
  }
  try {
    const res = await fetch(request);
    // Never cache 206 partial or error responses in Cache API
    if (res && (res.status === 200 || res.type === 'opaque')) {
      cache.put(request.url, res.clone()).catch(() => {});
    }
    return res;
  } catch (e) {
    return Response.error();
  }
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // OpenDua API entries JSON (Muhammad Jumu'ah, CC BY 4.0)
  if (url.origin === 'https://api.opendua.org' && url.pathname.startsWith('/v2/entries/')) {
    event.respondWith(
      caches.open(AUDIO_CACHE).then(async cache => {
        const cached = await cache.match(event.request.url);
        if (cached) return cached;
        try {
          const res = await fetch(event.request);
          if (res && res.status === 200) {
            cache.put(event.request.url, res.clone()).catch(() => {});
          }
          return res;
        } catch (e) {
          return Response.error();
        }
      })
    );
    return;
  }

  // External audio files referenced by OpenDua entries
  if (url.origin !== self.location.origin && isAudioRequest(event.request, url)) {
    event.respondWith(cacheFirstAudio(event.request));
    return;
  }

  // Same-origin app shell
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    caches.match(event.request).then(cached => cached || fetch(event.request).then(res => {
      if (res && res.status === 200) {
        const clone = res.clone();
        caches.open(CACHE_NAME).then(c => c.put(event.request, clone)).catch(() => {});
      }
      return res;
    }).catch(() => event.request.mode === 'navigate' ? caches.match('./index.html') : Response.error()))
  );
});
