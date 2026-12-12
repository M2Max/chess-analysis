import { serve } from "bun";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "path";
import {
  ApiError,
  fetchLast30DaysGames,
  fetchPlayerSummary,
  UnknownPlayerError,
} from "../src/api/games";
import type { CachedAnalysis } from "../src/api/analysisCache";
import {
  attemptPuzzle,
  completeOpeningVariant,
  countPuzzlesByStatus,
  deletePlayer,
  getAnalysis,
  getGamesForPlayer,
  getPuzzle,
  getStatsForPlayer,
  listIsFresh,
  listOpeningProgress,
  listPlayers,
  listPuzzles,
  puzzleGameIds,
  resetOpeningProgress,
  resolvePuzzle,
  saveAnalysisForGame,
  savePlayerProfile,
  upsertList,
  upsertPuzzles,
  upsertPlayer,
  type NewPuzzle,
} from "./db";

const PORT = Number(process.env.PORT ?? 3000);
const DIST = join(import.meta.dir, "..", "dist");

// Cross-origin isolation: required for SharedArrayBuffer (multi-threaded
// Stockfish). Same headers as the Vite dev server (vite.config.ts).
const ISOLATION_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

// --- HTTPS (optional) -----------------------------------------------------
// Multi-threaded Stockfish needs SharedArrayBuffer → cross-origin isolation,
// which browsers only grant "secure" contexts: https:// (or the special-case
// http://localhost). LAN access by IP (https://192.168.x.y:35102) therefore
// needs HTTPS - self-signed cert generated on the host (see README):
//
//   openssl req -x509 -newkey rsa:4096 -keyout certs/key.pem \
//     -out certs/cert.pem -days 365 -nodes -subj "/CN=<your-LAN-IP>" \
//     -addext "subjectAltName=DNS:localhost,IP:<your-LAN-IP>"
//
// Enabled when HTTPS=true and both files exist; otherwise plain HTTP
// (local dev). The COOP/COEP headers below are sent either way.
function loadTls(): { key: string; cert: string } | undefined {
  if (process.env.HTTPS !== "true") return undefined;
  const keyPath = process.env.SSL_KEY ?? "/app/certs/key.pem";
  const certPath = process.env.SSL_CERT ?? "/app/certs/cert.pem";
  // Bun wants the PEM *contents* (not the path) - read them here so a
  // missing file falls back to plain HTTP instead of crashing the server.
  if (existsSync(keyPath) && existsSync(certPath)) {
    try {
      return { key: readFileSync(keyPath, "utf8"), cert: readFileSync(certPath, "utf8") };
    } catch (e) {
      console.warn(`HTTPS=true but cert unreadable (${(e as Error).message}) - falling back to plain HTTP`);
    }
  } else {
    console.warn(
      `HTTPS=true but ${keyPath} / ${certPath} not found - falling back to plain HTTP ` +
        "(multi-threaded engine disabled when reached by IP address)",
    );
  }
  return undefined;
}
const tls = loadTls();

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...ISOLATION_HEADERS, ...headers },
  });

// --- static-file HTTP caching ---------------------------------------------
// Without Cache-Control browsers re-download the multi-MB Stockfish WASM on
// every visit (mobile especially). Policy per URL class:
//   - /sw.js, /, /index.html  -> no-cache (must revalidate: the service
//     worker and the app shell have to pick up new deploys promptly)
//   - /assets/*               -> content-hashed by Vite, safe to cache for a
//     year and never revalidate
//   - /stockfish-lite/*, /stockfish-full/* -> must-revalidate + strong ETag +
//     Last-Modified, so a revalidation is a tiny 304 instead of a 7 MB
//     re-download (the engine itself is updated out-of-band)
//   - everything else         -> public, max-age=3600
// The ISOLATION_HEADERS (COOP/COEP) ride along on every static response, as
// before. Exported pure helpers so the rules are unit-testable.

// exported for tests (tests/server-static.test.ts)
export function staticCacheControl(pathname: string): string {
  if (pathname === "/sw.js" || pathname === "/" || pathname === "/index.html") {
    return "no-cache";
  }
  if (pathname.startsWith("/assets/")) return "public, max-age=31536000, immutable";
  if (pathname.startsWith("/stockfish-lite/") || pathname.startsWith("/stockfish-full/")) {
    return "public, max-age=0, must-revalidate";
  }
  return "public, max-age=3600";
}

// strong ETag from (size, mtimeMs) - stable across requests, changes when the
// file changes on disk (rebuild/redeploy). Quoted, per RFC 9110.
// exported for tests (tests/server-static.test.ts)
export function staticEtag(size: number, mtimeMs: number): string {
  return `"${Math.round(size).toString(16)}-${Math.round(mtimeMs).toString(16)}"`;
}

// headers for a static response (no body): cache policy + ETag + Last-Modified
// + the COOP/COEP isolation headers. `req` is accepted for API symmetry with
// the caller (which also uses it for the If-None-Match check via isNotModified).
// exported for tests (tests/server-static.test.ts)
export function staticFileHeaders(
  req: Request,
  pathname: string,
  size: number,
  mtimeMs: number,
): Record<string, string> {
  void req;
  return {
    ...ISOLATION_HEADERS,
    "cache-control": staticCacheControl(pathname),
    etag: staticEtag(size, mtimeMs),
    "last-modified": new Date(mtimeMs).toUTCString(),
  };
}

// If-None-Match conditional request handling: exact ETag match or `*`.
// exported for tests (tests/server-static.test.ts)
export function isNotModified(req: Request, etag: string): boolean {
  const inm = req.headers.get("if-none-match");
  if (!inm) return false;
  return inm.split(",").some((v) => v.trim() === etag || v.trim() === "*");
}

// --- request-body guard ---------------------------------------------------
// The API is unauthenticated (LAN app); cap body size so a hostile client
// cannot exhaust server memory with a huge JSON payload. Analysis payloads
// are well under 1 MB in practice (300-move game + MultiPV lines).
const MAX_BODY_BYTES = 10 * 1024 * 1024;
async function readJsonBody(
  req: Request,
): Promise<{ value: unknown } | { error: string }> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return { error: "payload too large" };
  }
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { error: "unreadable body" };
  }
  if (text.length > MAX_BODY_BYTES) return { error: "payload too large" };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { error: "invalid JSON body" };
  }
}

/**
 * /api/db - the SQLite-backed data API (see server/db.ts).
 * Returns null when the route doesn't match.
 */
// exported for the HTTP-layer tests (tests/server-api.test.ts)
export async function handleDbApi(req: Request, url: URL): Promise<Response | null> {
  const parts = url.pathname.split("/").filter(Boolean).slice(1); // ['db', ...]
  const seg = (i: number) => decodeURIComponent(parts[i] ?? "");
  const num = (v: string | null) => (v != null && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : undefined);
  // window params arrive in unix MILLISECONDS (client Date.now() domain);
  // games.utc is stored in unix SECONDS - convert at the boundary
  const sec = (v: number | undefined) => (v != null ? Math.floor(v / 1000) : undefined);

  // GET /api/db/players[?refresh=1] - tracked players, enriched from our
  // cache; ?refresh=1 tops up profile data (title/ratings) older than the
  // TTL straight from chess.com (sequential, failure-tolerant: one dead
  // profile never breaks the grid)
  if (parts[1] === "players" && parts.length === 2 && req.method === "GET") {
    const refresh = url.searchParams.get("refresh") === "1";
    if (refresh) {
      const ttlMs = 10 * 60 * 1000;
      for (const p of listPlayers()) {
        if (p.ratingsUpdatedAt != null && Date.now() - p.ratingsUpdatedAt < ttlMs) continue;
        try {
          const s = await fetchPlayerSummary(p.username);
          savePlayerProfile(p.username, {
            title: s.title ?? null,
            blitz: s.ratings.blitz ?? null,
            rapid: s.ratings.rapid ?? null,
            classical: s.ratings.classical ?? null,
            puzzles: s.ratings.puzzles ?? null,
          });
        } catch {
          /* offline / deleted account / rate limit: serve cached values */
        }
      }
    }
    return json(listPlayers());
  }

  // POST /api/db/players {username} - start tracking a player (validated
  // against the public profile endpoint, 422 if it does not exist)
  if (parts[1] === "players" && parts.length === 2 && req.method === "POST") {
    const parsed = await readJsonBody(req);
    if ("error" in parsed) return json({ error: parsed.error }, parsed.error === "payload too large" ? 413 : 400);
    const body = parsed.value as { username?: unknown };
    // chess.com account names: 2-25 alphanumerics/underscores
    const username = typeof body?.username === "string" ? body.username.trim().replace(/^@/, "") : "";
    if (!/^[A-Za-z0-9_]{2,25}$/.test(username)) {
      return json({ error: "invalid-username" }, 400);
    }
    try {
      const s = await fetchPlayerSummary(username);
      upsertPlayer(username);
      savePlayerProfile(username, {
        title: s.title ?? null,
        blitz: s.ratings.blitz ?? null,
        rapid: s.ratings.rapid ?? null,
        classical: s.ratings.classical ?? null,
        puzzles: s.ratings.puzzles ?? null,
      });
    } catch (e) {
      if (e instanceof UnknownPlayerError) return json({ error: "player-not-found" }, 422);
      if (e instanceof ApiError) return json({ error: e.message }, 502);
      throw e;
    }
    return json({ ok: true, username }, 201);
  }

  // DELETE /api/db/players/{u} - stop tracking + wipe that player's data
  // (shared games survive if another tracked player still references them)
  if (parts[1] === "players" && parts.length === 3 && req.method === "DELETE") {
    const u = seg(2);
    if (!u) return json({ error: "missing username" }, 400);
    const res = deletePlayer(u);
    if (!res.removed) return json({ error: "player not found" }, 404);
    return json({ ok: true, gamesRemoved: res.gamesRemoved, analysesRemoved: res.analysesRemoved });
  }

  // ---- puzzles (docs/FEATURE-PUZZLES.md) --------------------------------
  // generation is client-driven; the server only stores + bookkeeps

  // GET /api/db/puzzles?username=&statuses=ready,seen&limit=
  if (parts[1] === "puzzles" && parts.length === 2 && req.method === "GET") {
    const username = url.searchParams.get("username") ?? "";
    if (!username) return json({ error: "missing username" }, 400);
    const statuses = (url.searchParams.get("statuses") ?? "ready,seen,solved")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => ["pending", "ready", "rejected", "seen", "solved"].includes(s));
    const limit = num(url.searchParams.get("limit")) ?? 200;
    return json({ puzzles: listPuzzles(username, statuses, Math.min(500, Math.max(1, limit))) });
  }

  // GET /api/db/puzzles/meta?username= - status counts + extracted game ids
  if (parts[1] === "puzzles" && parts[2] === "meta" && parts.length === 3 && req.method === "GET") {
    const username = url.searchParams.get("username") ?? "";
    if (!username) return json({ error: "missing username" }, 400);
    return json({ counts: countPuzzlesByStatus(username), gameIds: puzzleGameIds(username) });
  }

  // POST /api/db/puzzles/batch {username, puzzles:[...]}
  if (parts[1] === "puzzles" && parts[2] === "batch" && parts.length === 3 && req.method === "POST") {
    const parsed = await readJsonBody(req);
    if ("error" in parsed) return json({ error: parsed.error }, parsed.error === "payload too large" ? 413 : 400);
    const body = parsed.value as { username?: unknown; puzzles?: unknown };
    const username = typeof body.username === "string" ? body.username.trim() : "";
    if (!/^[A-Za-z0-9_]{2,25}$/.test(username)) return json({ error: "invalid-username" }, 400);
    if (!Array.isArray(body.puzzles)) return json({ error: "invalid-payload" }, 400);
    const rows: NewPuzzle[] = [];
    for (const raw of body.puzzles.slice(0, 200)) {
      const r = raw as Partial<NewPuzzle>;
      if (
        typeof r?.gameId !== "string" ||
        typeof r?.ply !== "number" ||
        typeof r?.fen !== "string" ||
        (r.side !== "w" && r.side !== "b") ||
        typeof r?.solutionUci !== "string"
      ) {
        return json({ error: "invalid-payload" }, 400);
      }
      rows.push({
        gameId: r.gameId,
        ply: r.ply,
        fen: r.fen,
        side: r.side,
        solutionUci: r.solutionUci,
        solutionSan: typeof r.solutionSan === "string" ? r.solutionSan : null,
        mateLen: typeof r.mateLen === "number" ? r.mateLen : null,
        theme: typeof r.theme === "string" ? r.theme : null,
        pv: Array.isArray(r.pv) ? r.pv.filter((x) => typeof x === "string").slice(0, 20) : [],
        punish: r.punish === true,
        ratingEst: typeof r.ratingEst === "number" ? r.ratingEst : null,
      });
    }
    return json(upsertPuzzles(username, rows), 201);
  }

  // POST /api/db/puzzles/resolve {id, ok, failReason?, patch?} - validation verdict
  if (parts[1] === "puzzles" && parts[2] === "resolve" && parts.length === 3 && req.method === "POST") {
    const parsed = await readJsonBody(req);
    if ("error" in parsed) return json({ error: parsed.error }, parsed.error === "payload too large" ? 413 : 400);
    const body = parsed.value as {
      id?: unknown;
      ok?: unknown;
      failReason?: unknown;
      patch?: {
        solutionUci?: string;
        solutionSan?: string | null;
        mateLen?: number | null;
        theme?: string | null;
        ratingEst?: number | null;
        solutionUcis?: string[] | null;
        pv?: string[];
      };
    };
    if (typeof body.id !== "number" || typeof body.ok !== "boolean") return json({ error: "invalid-payload" }, 400);
    const puzzle = resolvePuzzle(body.id, body.ok, typeof body.failReason === "string" ? body.failReason : null, body.patch);
    if (!puzzle) return json({ error: "not found" }, 404);
    return json({ puzzle });
  }

  // POST /api/db/puzzles/{id}/attempt {solved, revealed?}
  if (parts[1] === "puzzles" && parts.length === 4 && parts[3] === "attempt" && req.method === "POST") {
    const id = Number(parts[2]);
    if (!Number.isInteger(id)) return json({ error: "invalid id" }, 400);
    const parsed = await readJsonBody(req);
    if ("error" in parsed) return json({ error: parsed.error }, parsed.error === "payload too large" ? 413 : 400);
    const body = parsed.value as { solved?: unknown; revealed?: unknown };
    if (typeof body.solved !== "boolean") return json({ error: "invalid-payload" }, 400);
    const puzzle = attemptPuzzle(id, { solved: body.solved, revealed: body.revealed === true });
    if (!puzzle) return json({ error: "not found" }, 404);
    return json({ puzzle });
  }

  // ---- openings study (docs/FEATURE-OPENINGS.md) -------------------------
  // the dataset is static (public/opening-study.json); the server only keeps
  // per-player completion of variations

  // GET /api/db/openings-progress?username=
  if (parts[1] === "openings-progress" && parts.length === 2 && req.method === "GET") {
    const username = url.searchParams.get("username") ?? "";
    if (!/^[A-Za-z0-9_]{2,25}$/.test(username)) return json({ error: "invalid username" }, 400);
    return json({ progress: listOpeningProgress(username) });
  }

  // POST /api/db/openings-progress {username, opening, variantIndex} - complete one
  if (parts[1] === "openings-progress" && parts.length === 2 && req.method === "POST") {
    const parsed = await readJsonBody(req);
    if ("error" in parsed) return json({ error: parsed.error }, parsed.error === "payload too large" ? 413 : 400);
    const body = parsed.value as { username?: unknown; opening?: unknown; variantIndex?: unknown };
    if (
      typeof body.username !== "string" ||
      !/^[A-Za-z0-9_]{2,25}$/.test(body.username) ||
      typeof body.opening !== "string" ||
      body.opening.length === 0 ||
      body.opening.length > 200 ||
      !Number.isInteger(body.variantIndex) ||
      (body.variantIndex as number) < 0 ||
      (body.variantIndex as number) > 999
    ) {
      return json({ error: "invalid-payload" }, 400);
    }
    completeOpeningVariant(body.username, body.opening, body.variantIndex as number);
    return json({ ok: true });
  }

  // POST /api/db/openings-progress/reset {username, opening} - forget one opening
  if (
    parts[1] === "openings-progress" &&
    parts[2] === "reset" &&
    parts.length === 3 &&
    req.method === "POST"
  ) {
    const parsed = await readJsonBody(req);
    if ("error" in parsed) return json({ error: parsed.error }, parsed.error === "payload too large" ? 413 : 400);
    const body = parsed.value as { username?: unknown; opening?: unknown };
    if (
      typeof body.username !== "string" ||
      !/^[A-Za-z0-9_]{2,25}$/.test(body.username) ||
      typeof body.opening !== "string" ||
      body.opening.length === 0 ||
      body.opening.length > 200
    ) {
      return json({ error: "invalid-payload" }, 400);
    }
    return json({ ok: true, removed: resetOpeningProgress(body.username, body.opening) });
  }

  // GET /api/db/players/{u}/games[?refresh=1&from=&to=]
  if (parts[1] === "players" && parts[3] === "games" && parts.length === 4 && req.method === "GET") {
    const u = seg(2);
    if (!u) return json({ error: "missing username" }, 400);
    const from = num(url.searchParams.get("from"));
    const to = num(url.searchParams.get("to"));
    const refresh = url.searchParams.get("refresh") === "1";
    let list = getGamesForPlayer(u, { fromUtc: sec(from), toUtc: sec(to) });
    const now = Date.now();
    const wantRefresh =
      refresh ||
      list?.fetchedAt == null ||
      // latest fetch is not today (same rule as the old client-side cache)…
      !listIsFresh(u) ||
      // …or the requested window starts before the latest fetch's window
      (sec(from) != null && list?.fromUtc != null && sec(from)! < list.fromUtc);
    if (wantRefresh) {
      try {
        const { games, truncated } = await fetchLast30DaysGames(u);
        const playerId = upsertPlayer(u);
        upsertList(playerId, games, {
          fetchedAt: Date.now(),
          truncated,
          // audit window in the seconds domain like games.utc
          fromUtc: Math.floor((now - 30 * 24 * 3600 * 1000) / 1000),
          toUtc: Math.floor(now / 1000),
        });
        list = getGamesForPlayer(u, { fromUtc: sec(from), toUtc: sec(to) });
      } catch (e) {
        if (e instanceof UnknownPlayerError) return json({ error: e.message }, 404);
        if (e instanceof ApiError) return json({ error: e.message }, 502);
        throw e;
      }
    }
    if (!list) return json({ error: `player "${u}" has no stored games` }, 404);
    // the 30-day fetch can't satisfy older windows yet (future retrieval
    // extension) - flag partial results instead of pretending. Compared to
    // the STORED fetch window (not a recomputed one: the server clock is a
    // moment ahead of the client's, which would always trip the flag).
    const partial = sec(from) != null && list.fromUtc != null && sec(from)! < list.fromUtc;
    return json({ ...list, partial });
  }

  // GET /api/db/players/{u}/stats[?from=&to=]
  if (parts[1] === "players" && parts[3] === "stats" && parts.length === 4 && req.method === "GET") {
    const u = seg(2);
    const rows = getStatsForPlayer(u, {
      fromUtc: sec(num(url.searchParams.get("from"))),
      toUtc: sec(num(url.searchParams.get("to"))),
    });
    if (rows == null) return json({ error: `player "${u}" has no stored games` }, 404);
    return json(rows);
  }

  // GET /api/db/games/{id}/analysis
  if (parts[1] === "games" && parts[3] === "analysis" && parts.length === 4) {
    const id = seg(2);
    if (req.method === "GET") {
      const a = getAnalysis(id);
      return a ? json(a) : json({ error: "no analysis for this game" }, 404);
    }
    if (req.method === "PUT") {
      const body = await readJsonBody(req);
      if ("error" in body) return json({ error: body.error }, body.error === "payload too large" ? 413 : 400);
      const entry = body.value as CachedAnalysis;
      if (!entry || entry.v !== 2 || !Array.isArray(entry.moves) || !entry.engine || !entry.mode) {
        return json({ error: "invalid analysis payload" }, 400);
      }
      const stored = saveAnalysisForGame(id, entry);
      return stored ? json({ stored: true }) : json({ stored: false, reason: "kept the stronger existing analysis" });
    }
  }

  // POST /api/db/import - one-shot migration of a browser's local cache
  if (parts[1] === "import" && parts.length === 2 && req.method === "POST") {
    const parsed = await readJsonBody(req);
    if ("error" in parsed) return json({ error: parsed.error }, parsed.error === "payload too large" ? 413 : 400);
    const body = parsed.value as { player?: string; analyses?: Record<string, CachedAnalysis> };
    if (!body?.player || typeof body.analyses !== "object" || body.analyses == null) {
      return json({ error: "expected { player, analyses }" }, 400);
    }
    upsertPlayer(body.player);
    let stored = 0;
    for (const [gameId, entry] of Object.entries(body.analyses)) {
      if (entry?.v === 2 && Array.isArray(entry.moves)) {
        if (saveAnalysisForGame(gameId, entry)) stored++;
      }
    }
    return json({ stored });
  }

  return null;
}

if (process.env.REVIEW_SERVER_NO_LISTEN !== "1") {
serve({
  port: PORT,
  // Bun 1.3 renamed the option to `tls`; older versions use `https`.
  // Unknown keys are ignored, so pass both for compatibility.
  ...(tls ? { tls, https: tls } : {}),
  async fetch(req) {
    const url = new URL(req.url);

    // SQLite data API (multi-player, history-agnostic - see server/db.ts)
    if (url.pathname.startsWith("/api/db")) {
      const res = await handleDbApi(req, url);
      if (res) return res;
    }

    // Static files from dist/, SPA fallback to index.html.
    // Path containment guard: `join` resolves any `..` segments, so a
    // resolved path that escapes DIST is rejected instead of served.
    const rel = url.pathname === "/" ? "/index.html" : url.pathname;
    const full = join(DIST, rel);
    if (full !== DIST && !full.startsWith(DIST + "/")) {
      return new Response("not found", { status: 404, headers: ISOLATION_HEADERS });
    }
    if (existsSync(full) && statSync(full).isFile()) {
      const st = statSync(full);
      const headers = staticFileHeaders(req, rel, st.size, st.mtimeMs);
      if (isNotModified(req, headers.etag)) {
        return new Response(null, { status: 304, headers });
      }
      return new Response(Bun.file(full), { headers });
    }
    // A missing ASSET (anything with a file extension, e.g. /favicon-32.png)
    // must 404, never fall back to index.html: browsers cache that 200-HTML
    // and then show blank tab icons until the cache is cleared.
    if (/\.[a-z0-9]{2,5}$/i.test(rel)) {
      return new Response("not found", { status: 404, headers: ISOLATION_HEADERS });
    }
    const index = join(DIST, "index.html");
    if (!existsSync(index)) {
      return new Response("run `bun run build` first", { status: 503, headers: ISOLATION_HEADERS });
    }
    // SPA fallback: same caching policy as /index.html itself (no-cache + ETag)
    const stIndex = statSync(index);
    const indexHeaders = staticFileHeaders(req, "/index.html", stIndex.size, stIndex.mtimeMs);
    if (isNotModified(req, indexHeaders.etag)) {
      return new Response(null, { status: 304, headers: indexHeaders });
    }
    return new Response(Bun.file(index), { headers: indexHeaders });
  },
});

console.log(`serving ${DIST} on ${tls ? "https" : "http"}://localhost:${PORT}`);
}
