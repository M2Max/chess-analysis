/**
 * Service worker registration.
 *
 * Production only: the Cache API and service workers need a secure context and
 * the dev server already serves the engine files straight from `public/`, so
 * registering in dev would only add a stale-cache debugging trap.
 */

const SW_URL = "/sw.js";

export function registerServiceWorker(): void {
  // `import.meta.env` is absent outside Vite - optional chain keeps SSR/tests safe
  if (import.meta.env?.PROD !== true) return;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register(SW_URL).catch((e: unknown) => {
    // never block the app on a registration failure (the engine still loads
    // from the network, just without the persistent cache)
    console.warn("[pwa] service worker registration failed", e);
  });
}