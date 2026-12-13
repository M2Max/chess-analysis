/**
 * Service worker: serves the Stockfish WASM assets from the Cache API so the
 * engine is downloaded once per device instead of on every visit.
 *
 * SCOPE IS DELIBERATELY NARROW: only GET requests to the two engine
 * directories are intercepted. Everything else (the app shell, the data API,
 * the openings JSON) falls straight through to the network, so a stale engine
 * cache can never break the app and a deploy is never shadowed by this cache.
 *
 * KEEP IN SYNC with `ENGINE_CACHE_NAME` in `src/engine/preload.ts`: the
 * preloader fills the very same cache, and both drop older
 * `chess-analysis-engine-*` caches when the Stockfish version changes.
 */

const CACHE = "chess-analysis-engine-v1";
/** Cache-name prefix - older engine caches are purged on activate. */
const CACHE_PREFIX = "chess-analysis-engine-";
/** Set by the in-page preloader, which owns the cache write for its fetch. */
const PRELOAD_HEADER = "x-chess-analysis-engine-preload";
/** Only these same-origin paths are cache-first (the Stockfish builds). */
const ENGINE_PATHS = ["/stockfish-lite/", "/stockfish-full/"];

/**
 * Only same-origin GETs to the two engine directories are ours. Everything
 * else (app shell, data API, images) is left untouched.
 */
function isEngineAsset(request) {
  if (request.method !== "GET") return false;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false; // malformed URL: let the browser deal with it
  }
  if (url.origin !== self.location.origin) return false;
  return ENGINE_PATHS.some((p) => url.pathname.startsWith(p));
}

self.addEventListener("install", () => {
  // do not wait for open tabs to close: take over on the next navigation
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE).map((k) => caches.delete(k)),
      );
      // control existing pages immediately, otherwise the first visit after a
      // SW update would still bypass the cache
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (!isEngineAsset(request)) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      // ignoreSearch: the worker requests the same file with and without the
      // build-time query strings
      const hit = await cache.match(request, { ignoreSearch: true });
      if (hit) return hit;

      const preloading = request.headers.get(PRELOAD_HEADER) === "1";
      const response = await fetch(request);
      // The preloader owns its own cache write: it must receive the body
      // immediately so it can stream progress while it caches. For every
      // other engine request, cache in the background; awaiting the cache
      // write here would hold back the 113 MB full-engine response body.
      if (!preloading && response.ok && response.type === "basic") {
        event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
      }
      return response;
    })(),
  );
});