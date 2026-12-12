/**
 * Static-serving cache tests (tests/server-static.test.ts).
 *
 * The Bun server sends NO cache headers by default - without them mobile
 * browsers re-download the multi-MB Stockfish WASM on every visit. These
 * tests pin the URL-class policy (no-cache for sw.js/index.html, immutable
 * for Vite-hashed /assets/, must-revalidate for the engine dirs, 1 h for the
 * rest), the strong ETag derived from (size, mtimeMs), and the If-None-Match
 * decision that drives the 304 responses. Pure helpers only: no network, no
 * database.
 */
import { describe, expect, test } from "bun:test";

// prevent server/index.ts from opening port 3000 when imported - must be set
// before the dynamic import below (same pattern as tests/server-api.test.ts)
process.env.REVIEW_SERVER_NO_LISTEN = "1";

const { staticCacheControl, staticEtag, staticFileHeaders, isNotModified } =
  await import("../server/index");

const reqWith = (headers: Record<string, string> = {}) =>
  new Request("http://srv/", { headers });

describe("staticCacheControl", () => {
  test("/sw.js is no-cache (service worker must revalidate)", () => {
    expect(staticCacheControl("/sw.js")).toBe("no-cache");
  });

  test("/ and /index.html are no-cache", () => {
    expect(staticCacheControl("/")).toBe("no-cache");
    expect(staticCacheControl("/index.html")).toBe("no-cache");
  });

  test("/assets/* (Vite content-hashed) is cached for a year, immutable", () => {
    expect(staticCacheControl("/assets/index-abc123.js")).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  test("stockfish dirs are max-age=0 + must-revalidate", () => {
    expect(staticCacheControl("/stockfish-lite/stockfish.wasm")).toBe(
      "public, max-age=0, must-revalidate",
    );
    expect(staticCacheControl("/stockfish-full/stockfish.wasm")).toBe(
      "public, max-age=0, must-revalidate",
    );
  });

  test("any other static file is public, max-age=3600", () => {
    expect(staticCacheControl("/favicon-32.png")).toBe("public, max-age=3600");
    expect(staticCacheControl("/opening-study.json")).toBe("public, max-age=3600");
  });

  test("near-miss prefixes do NOT match the special classes", () => {
    // /asset (no trailing slash) and /assetsfoo/ are ordinary files;
    // /sw.js must be an exact match, not a prefix
    expect(staticCacheControl("/asset/x.js")).toBe("public, max-age=3600");
    expect(staticCacheControl("/assetsfoo/x.js")).toBe("public, max-age=3600");
    expect(staticCacheControl("/sub/sw.js")).toBe("public, max-age=3600");
  });
});

describe("staticEtag", () => {
  test("stable for the same (size, mtimeMs)", () => {
    expect(staticEtag(7340032, 1733999999000)).toBe(
      staticEtag(7340032, 1733999999000),
    );
  });

  test("changes when mtime changes (same size)", () => {
    expect(staticEtag(7340032, 1733999999000)).not.toBe(
      staticEtag(7340032, 1734000000000),
    );
  });

  test("changes when size changes (same mtime)", () => {
    expect(staticEtag(7340032, 1733999999000)).not.toBe(
      staticEtag(7340033, 1733999999000),
    );
  });

  test("is a quoted string (strong ETag per RFC 9110)", () => {
    const etag = staticEtag(123, 456);
    expect(etag.startsWith('"')).toBe(true);
    expect(etag.endsWith('"')).toBe(true);
    expect(etag.length).toBeGreaterThan(2);
  });
});

describe("staticFileHeaders", () => {
  test("includes cache-control, etag, last-modified and the COOP/COEP headers", () => {
    const h = staticFileHeaders(reqWith(), "/stockfish-lite/stockfish.wasm", 7340032, 1733999999000);
    expect(h["cache-control"]).toBe("public, max-age=0, must-revalidate");
    expect(h.etag).toBe(staticEtag(7340032, 1733999999000));
    expect(h["last-modified"]).toBe(new Date(1733999999000).toUTCString());
    expect(h["Cross-Origin-Opener-Policy"]).toBe("same-origin");
    expect(h["Cross-Origin-Embedder-Policy"]).toBe("require-corp");
  });

  test("every URL class carries etag + last-modified too", () => {
    for (const p of ["/sw.js", "/", "/index.html", "/assets/x-1.js", "/favicon.png"]) {
      const h = staticFileHeaders(reqWith(), p, 10, 1733999999000);
      expect(h["cache-control"]).toBe(staticCacheControl(p));
      expect(h.etag).toBeTruthy();
      expect(h["last-modified"]).toBeTruthy();
      expect(h["Cross-Origin-Opener-Policy"]).toBe("same-origin");
    }
  });
});

describe("isNotModified (304 decision)", () => {
  const etag = staticEtag(42, 1733999999000);

  test("no If-None-Match header → false", () => {
    expect(isNotModified(reqWith(), etag)).toBe(false);
  });

  test("matching If-None-Match → true (the 304 case)", () => {
    expect(isNotModified(reqWith({ "If-None-Match": etag }), etag)).toBe(true);
  });

  test("non-matching If-None-Match → false", () => {
    expect(isNotModified(reqWith({ "If-None-Match": staticEtag(42, 1734000000000) }), etag)).toBe(false);
  });

  test("wildcard `*` → true", () => {
    expect(isNotModified(reqWith({ "If-None-Match": "*" }), etag)).toBe(true);
  });

  test("comma-separated list with a match → true", () => {
    expect(
      isNotModified(
        reqWith({ "If-None-Match": `"stale-etag", ${etag}` }),
        etag,
      ),
    ).toBe(true);
  });
});