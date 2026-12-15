import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ENGINE_CACHE_NAME,
  describeEngineError,
  engineAssetUrls,
  formatBytes,
  formatEta,
} from "../src/engine/preload";

/**
 * Pure parts of the engine preloader: asset layout, formatting, and the
 * service-worker contract. No network, Cache API, navigator or service worker
 * is touched here.
 */

describe("engineAssetUrls", () => {
  test("lite single: loader + its wasm only", () => {
    expect(engineAssetUrls("lite", "single")).toEqual([
      "/stockfish-lite/stockfish.js",
      "/stockfish-lite/stockfish.wasm",
    ]);
  });

  test("lite multi: loader + stockfish.worker.js + the MULTI wasm", () => {
    expect(engineAssetUrls("lite", "multi")).toEqual([
      "/stockfish-lite/stockfish-multi.js",
      "/stockfish-lite/stockfish.worker.js",
      "/stockfish-lite/stockfish-multi.wasm",
    ]);
  });

  test("full single: loader + its wasm only", () => {
    expect(engineAssetUrls("full", "single")).toEqual([
      "/stockfish-full/stockfish.js",
      "/stockfish-full/stockfish.wasm",
    ]);
  });

  test("full multi: loader + stockfish.worker.js + the MULTI wasm", () => {
    expect(engineAssetUrls("full", "multi")).toEqual([
      "/stockfish-full/stockfish-multi.js",
      "/stockfish-full/stockfish.worker.js",
      "/stockfish-full/stockfish-multi.wasm",
    ]);
  });

  test("multi never asks for the single build's wasm", () => {
    for (const kind of ["lite", "full"] as const) {
      const urls = engineAssetUrls(kind, "multi");
      expect(urls).not.toContain(`/stockfish-${kind}/stockfish.wasm`);
      expect(urls.some((u) => u.endsWith("/stockfish-multi.wasm"))).toBe(true);
    }
  });
});

describe("formatBytes", () => {
  test("zero and unknown sizes collapse to 0 B", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-1)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("0 B");
  });

  test("bytes, kilobytes, megabytes, gigabytes (decimal)", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(999)).toBe("999 B");
    expect(formatBytes(1500)).toBe("1.5 KB");
    expect(formatBytes(7_000_000)).toBe("7.0 MB");
    expect(formatBytes(7_093_151)).toBe("7.1 MB");
    expect(formatBytes(112_992_459)).toBe("113.0 MB");
    expect(formatBytes(2_500_000_000)).toBe("2.5 GB");
  });
});

describe("formatEta", () => {
  test("unknown / invalid estimates render as null (UI shows 'calculating')", () => {
    expect(formatEta(null)).toBeNull();
    expect(formatEta(undefined)).toBeNull();
    expect(formatEta(Number.NaN)).toBeNull();
    expect(formatEta(Number.POSITIVE_INFINITY)).toBeNull();
    expect(formatEta(-5)).toBeNull();
  });

  test("seconds below a minute, whole minutes, and mixed", () => {
    expect(formatEta(0)).toBe("0s");
    expect(formatEta(12)).toBe("12s");
    expect(formatEta(45)).toBe("45s");
    expect(formatEta(59.6)).toBe("1m"); // rounds up to the next minute
    expect(formatEta(60)).toBe("1m");
    expect(formatEta(125)).toBe("2m 5s");
    expect(formatEta(3 * 60 + 7)).toBe("3m 7s");
    expect(formatEta(3600)).toBe("60m");
  });
});

describe("service worker contract", () => {
  test("public/sw.js uses the same cache name as ENGINE_CACHE_NAME", async () => {
    const path = join(import.meta.dir, "..", "public", "sw.js");
    const sw = await Bun.file(path).text();
    // the cache name is declared literally in the SW - keep both in sync
    expect(sw).toContain(`const CACHE = "${ENGINE_CACHE_NAME}";`);
    expect(sw).toContain("chess-analysis-engine-");
  });

  test("public/sw.js only serves the two engine directories", async () => {
    const path = join(import.meta.dir, "..", "public", "sw.js");
    const sw = await Bun.file(path).text();
    expect(sw).toContain("/stockfish-lite/");
    expect(sw).toContain("/stockfish-full/");
    expect(sw).toContain('request.method !== "GET"');
    expect(sw).toContain("ignoreSearch: true");
    expect(sw).toContain("skipWaiting()");
    expect(sw).toContain("clients.claim()");
  });

  test("the engine response body is not held back by cache.put", async () => {
    const path = join(import.meta.dir, "..", "public", "sw.js");
    const sw = await Bun.file(path).text();
    // the SW must return the network response immediately; awaiting the
    // cache write here stalls the full 113 MB wasm progress bar
    expect(sw).toContain("x-chess-analysis-engine-preload");
    expect(sw).toContain("event.waitUntil(cache.put");
    expect(sw).not.toContain("await cache.put");
  });

  test("the preloader starts its cache write before reading the body", async () => {
    const path = join(import.meta.dir, "..", "src", "engine", "preload.ts");
    const preload = await Bun.file(path).text();
    expect(preload).toContain('[PRELOAD_HEADER]: "1"');
    const putAt = preload.indexOf("cache.put(url, toCache)");
    const readerAt = preload.indexOf("res.body?.getReader()");
    expect(putAt).toBeGreaterThan(-1);
    expect(readerAt).toBeGreaterThan(-1);
    expect(putAt).toBeLessThan(readerAt);
    expect(preload).toContain("await cachePut;");
  });
});

describe("describeEngineError", () => {
  const url = "/stockfish-full/stockfish-multi.wasm";

  test("names the asset for a URL-less network failure", () => {
    expect(describeEngineError("Failed to fetch", url)).toBe(`Failed to fetch (${url})`);
  });

  test("does not duplicate the URL an HTTP failure already carries", () => {
    const msg = `HTTP 404 for ${url}`;
    expect(describeEngineError(msg, url)).toBe(msg);
  });

  test("an empty message collapses to the asset path", () => {
    expect(describeEngineError("   ", url)).toBe(url);
  });
});
