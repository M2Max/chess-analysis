/**
 * Engine asset preloader + progress store.
 *
 * The Stockfish builds are served from our own origin under
 * `/stockfish-lite/` (~7 MB) and `/stockfish-full/` (~108 MB). Phones must not
 * re-download them on every visit, so the first download is mirrored into the
 * Cache API and `public/sw.js` serves it from there afterwards.
 *
 * This module owns the cache *and* the progress state the review overlay shows
 * while the first download runs (bytes, ETA). It never throws into the app:
 * a failed download leaves the worker to fail on its own and the caller sees
 * a rejected promise.
 */
import { ENGINE_CONFIG, type EngineKind } from "./config";

/**
 * Cache name shared with `public/sw.js` (its `CACHE` const).
 * KEEP IN SYNC: the preloader fills this cache, the service worker reads it.
 * Bumping it orphans the old entries, which `sw.js` deletes on activate.
 */
export const ENGINE_CACHE_NAME = "chess-analysis-engine-v1";
/** Prefix of every engine cache - older ones are purged on a version bump. */
const ENGINE_CACHE_PREFIX = "chess-analysis-engine-";
/** localStorage key holding the Stockfish version the cache was filled with. */
const CACHE_VERSION_KEY = "chess-analysis.engine-cache-version";
/** Progress is published at most this often (ms) while streaming. */
const EMIT_INTERVAL_MS = 100;
/** EMA weight of the newest speed sample. */
const SPEED_SMOOTHING = 0.2;
/** Tells the service worker this fetch owns its own cache write. */
const PRELOAD_HEADER = "x-chess-analysis-engine-preload";

export type EngineVariant = "single" | "multi";

export interface EngineLoadSnapshot {
  status: "idle" | "downloading" | "ready" | "error";
  /** bytes accounted for so far (cached assets count as done) */
  loaded: number;
  /** total bytes of all assets, 0 when the sizes are unknown */
  total: number;
  /** true when nothing had to be fetched from the network */
  fromCache: boolean;
  bytesPerSecond: number | null;
  etaSeconds: number | null;
  error: string | null;
}

const IDLE: EngineLoadSnapshot = Object.freeze({
  status: "idle",
  loaded: 0,
  total: 0,
  fromCache: false,
  bytesPerSecond: null,
  etaSeconds: null,
  error: null,
});

// ------------------------------------------------------------------- formatting

/**
 * Human-readable size, decimal units (what the network reports), locale
 * neutral: 7_000_000 -> "7.0 MB".
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const n = bytes;
  if (n < 1000) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1000;
  let i = 0;
  while (value >= 1000 && i < units.length - 1) {
    value /= 1000;
    i += 1;
  }
  return `${value.toFixed(1)} ${units[i]}`;
}

/**
 * Human-readable countdown, locale neutral: 45 -> "45s", 125 -> "2m 5s".
 * `null` when the estimate is missing / not usable yet.
 */
export function formatEta(seconds: number | null | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return null;
  const total = Math.round(seconds);
  if (total <= 0) return "0s";
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}

// ------------------------------------------------------------------ asset layout

/**
 * Files the worker needs for one engine choice: the loader itself, its
 * `.wasm` (the loader derives it from its own pathname) and - for the
 * pthread build - the extra worker script the loader spawns.
 *
 * NOTE: the multi build's wasm is `stockfish-multi.wasm`, never
 * `stockfish.wasm` (that is the single build's).
 */
export function engineAssetUrls(kind: EngineKind, variant: EngineVariant): string[] {
  const loader = ENGINE_CONFIG.workerUrls[kind][variant];
  const dir = loader.slice(0, loader.lastIndexOf("/"));
  const base = loader.slice(loader.lastIndexOf("/") + 1).replace(/\.js$/i, "");
  const urls = [loader];
  if (variant === "multi") {
    // the pthread loader spawns a *fixed-name* helper, not `<base>.worker.js`
    urls.push(`${dir}/stockfish.worker.js`);
  }
  urls.push(`${dir}/${base}.wasm`);
  return urls;
}

// --------------------------------------------------------------------- state store

type Listener = (key: string, snapshot: EngineLoadSnapshot) => void;

const snapshots = new Map<string, EngineLoadSnapshot>();
/** one in-flight download per `${kind}:${variant}` (dedup + retry support) */
const inFlight = new Map<string, Promise<void>>();
const listeners = new Set<{ fn: Listener; key?: string }>();

function keyOf(kind: EngineKind, variant: EngineVariant): string {
  return `${kind}:${variant}`;
}

function current(key: string): EngineLoadSnapshot {
  return snapshots.get(key) ?? IDLE;
}

function set(key: string, patch: Partial<EngineLoadSnapshot>): EngineLoadSnapshot {
  const next: EngineLoadSnapshot = { ...current(key), ...patch };
  snapshots.set(key, next);
  for (const l of listeners) {
    if (l.key == null || l.key === key) l.fn(key, next);
  }
  return next;
}

export function getEngineLoadSnapshot(
  kind: EngineKind,
  variant: EngineVariant,
): EngineLoadSnapshot {
  return snapshots.get(keyOf(kind, variant)) ?? IDLE;
}

/** Subscribe to every key's changes; pass `key` to only get that one. */
export function subscribeEngineLoad(listener: Listener, key?: string): () => void {
  const entry = { fn: listener, key };
  listeners.add(entry);
  return () => {
    listeners.delete(entry);
  };
}

// ------------------------------------------------------------------ cache plumbing

/** True when the Cache API is usable (prod browser, not the dev server). */
function cachingEnabled(): boolean {
  // `import.meta.env` is absent outside Vite (bun tests, SSR) - optional chain
  if (import.meta.env?.PROD === false) return false;
  return typeof caches !== "undefined" && typeof self !== "undefined";
}

let versionCheck: Promise<void> | null = null;

/**
 * One-time purge: when the Stockfish build changed, the cached `.wasm` is a
 * different binary with the same URL - delete every engine cache (only those;
 * app caches are untouched) and remember the new version.
 */
function purgeStaleCaches(): Promise<void> {
  if (versionCheck) return versionCheck;
  versionCheck = (async () => {
    if (typeof caches === "undefined") return;
    const buildVersion =
      typeof __STOCKFISH_VERSION__ !== "undefined" ? __STOCKFISH_VERSION__ : "unknown";
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(CACHE_VERSION_KEY);
    } catch {
      /* storage blocked (private mode): skip the version bookkeeping */
    }
    const keys = await caches.keys();
    const engineKeys = keys.filter((k) => k.startsWith(ENGINE_CACHE_PREFIX));
    if (stored !== buildVersion) {
      await Promise.all(engineKeys.map((k) => caches.delete(k)));
      try {
        localStorage.setItem(CACHE_VERSION_KEY, buildVersion);
      } catch {
        /* ignore */
      }
    }
  })().catch(() => {
    /* cache bookkeeping is best-effort */
  });
  return versionCheck;
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

// ------------------------------------------------------------------- the download

/**
 * Error text for a failed download. Network failures carry no URL at all
 * (`TypeError: Failed to fetch`), which tells the user nothing about which
 * asset broke - append it. HTTP failures already name the URL: leave them be.
 * Exported for tests.
 */
export function describeEngineError(detail: string, url: string): string {
  const msg = detail.trim();
  if (!msg) return url;
  return msg.includes(url) ? msg : `${msg} (${url})`;
}

async function headSize(url: string): Promise<number> {
  try {
    const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(5000) });
    const len = Number(res.headers.get("content-length"));
    return Number.isFinite(len) && len > 0 ? len : 0;
  } catch {
    return 0; // servers may not answer HEAD - total stays approximate
  }
}

async function run(kind: EngineKind, variant: EngineVariant): Promise<void> {
  const key = keyOf(kind, variant);
  const urls = engineAssetUrls(kind, variant);
  const useCache = cachingEnabled();

  let cache: Cache | null = null;
  if (useCache) {
    await purgeStaleCaches();
    try {
      cache = await caches.open(ENGINE_CACHE_NAME);
    } catch {
      cache = null; // quota / unsupported: fall back to a plain download
    }
  }

  // --- what is already there? ------------------------------------------
  const missing: string[] = [];
  let loaded = 0;
  if (cache) {
    for (const url of urls) {
      let hit: Response | undefined;
      try {
        hit = await cache.match(url, { ignoreSearch: true });
      } catch {
        hit = undefined;
      }
      if (hit) {
        const len = Number(hit.headers.get("content-length"));
        loaded += Number.isFinite(len) && len > 0 ? len : 0;
      } else {
        missing.push(url);
      }
    }
  } else {
    missing.push(...urls);
  }

  const fromCache = missing.length === 0;

  if (fromCache) {
    set(key, {
      status: "ready",
      loaded,
      total: loaded,
      fromCache: true,
      bytesPerSecond: null,
      etaSeconds: null,
      error: null,
    });
    return;
  }

  // Publish "downloading" before the size probes: on a slow link (Tailscale,
  // mobile) the three HEADs can take seconds, and the UI must not sit on the
  // old spinner while they run. The bar is indeterminate until total is known.
  set(key, {
    status: "downloading",
    loaded,
    total: loaded,
    fromCache: false,
    bytesPerSecond: null,
    etaSeconds: null,
    error: null,
  });

  // --- sizes of what is left, so the bar has a total up front ----------
  const sizes = new Map<string, number>();
  await Promise.all(
    missing.map(async (url) => {
      sizes.set(url, await headSize(url));
    }),
  );
  let total = loaded;
  for (const size of sizes.values()) total += size;
  set(key, { total });

  let speed: number | null = null;
  let lastEmit = 0;
  /** asset the loop is fetching - named in the error so the user sees which one broke */
  let currentUrl = missing[0] ?? "";

  const emitProgress = (force: boolean): void => {
    const t = now();
    if (!force && t - lastEmit < EMIT_INTERVAL_MS) return;
    lastEmit = t;
    const eta =
      speed != null && speed > 0 && total > loaded ? (total - loaded) / speed : null;
    set(key, {
      loaded,
      total,
      bytesPerSecond: speed,
      etaSeconds: eta != null && Number.isFinite(eta) ? eta : null,
    });
  };

  try {
    for (const url of missing) {
      currentUrl = url;
      // This request owns its cache write (see the service worker): the worker
      // must stream the body back rather than waiting for cache.put() first.
      const res = await fetch(url, { headers: { [PRELOAD_HEADER]: "1" } });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      // HEAD may have failed or been forbidden: take the declared size from
      // the GET now so the bar can still become determinate.
      const declared = Number(res.headers.get("content-length"));
      if ((sizes.get(url) ?? 0) <= 0 && Number.isFinite(declared) && declared > 0) {
        sizes.set(url, declared);
        total += declared;
        set(key, { total });
      }
      // Clone BEFORE consuming the body: cache.put() needs an intact copy.
      // Start the write now, while the body is still arriving. Deferring it
      // until the reader loop ends makes the stream tee hold the full 113 MB
      // full-engine wasm and freezes the progress bar until it is complete.
      const toCache = cache ? res.clone() : null;
      const cachePut = cache && toCache
        ? cache.put(url, toCache).catch(() => {})
        : Promise.resolve();

      const reader = res.body?.getReader();
      if (!reader) {
        // no body stream: account for the declared size and move on
        const len = Number(res.headers.get("content-length"));
        loaded += Number.isFinite(len) && len > 0 ? len : sizes.get(url) ?? 0;
        emitProgress(true);
      } else {
        let last = now();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          loaded += value.byteLength;
          const t = now();
          const dt = (t - last) / 1000;
          last = t;
          if (dt > 0) {
            const instant = value.byteLength / dt;
            speed = speed == null ? instant : (1 - SPEED_SMOOTHING) * speed + SPEED_SMOOTHING * instant;
          }
          emitProgress(false);
        }
        emitProgress(true);
      }

      // Keep the cache-before-ready guarantee: wait for the write started
      // above before the worker starts fetching this asset.
      await cachePut;
    }

    set(key, {
      status: "ready",
      loaded: total > 0 ? total : loaded,
      total: total > 0 ? total : loaded,
      fromCache: false,
      bytesPerSecond: null,
      etaSeconds: null,
      error: null,
    });
  } catch (e) {
    const error = describeEngineError(e instanceof Error ? e.message : String(e), currentUrl);
    set(key, {
      status: "error",
      bytesPerSecond: null,
      etaSeconds: null,
      error,
    });
    throw new Error(error);
  }
}

/**
 * Make sure every asset of one engine choice is cached locally, publishing
 * progress along the way. Concurrent calls for the same choice share the
 * in-flight download; after a failure the entry is cleared so a retry works.
 */
export function prepareEngineAssets(
  kind: EngineKind,
  variant: EngineVariant,
): Promise<void> {
  const key = keyOf(kind, variant);
  const running = inFlight.get(key);
  if (running) return running;
  const p = run(kind, variant).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, p);
  return p;
}

// ----------------------------------------------------------------- service worker

/**
 * Wait until this page is controlled by a service worker (so the worker's own
 * requests hit the cache) - but never longer than `timeoutMs`: without a
 * registration there is no controller event and the engine must still load.
 */
export function waitForServiceWorkerController(timeoutMs = 3000): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return Promise.resolve();
  }
  const reg = navigator.serviceWorker;
  if (reg.controller) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      reg.removeEventListener("controllerchange", onChange);
      clearTimeout(timer);
      resolve();
    };
    const onChange = (): void => {
      if (reg.controller) finish();
    };
    const timer = setTimeout(finish, Math.max(0, timeoutMs));
    reg.addEventListener("controllerchange", onChange);
  });
}