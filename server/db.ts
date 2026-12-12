/**
 * SQLite persistence (bun:sqlite) - the app's data home.
 *
 * One database file (WAL mode) holds, for every reviewed player:
 *  - their games (provider uuid-keyed, shared across players),
 *  - which games belong to their history (`player_games` - history-agnostic:
 *    the 30-day window is just one fetch record among potentially many),
 *  - one analysis per game = the strongest combo (rank-guarded upsert),
 *  - retrieval audit (`fetches`).
 *
 * The 30-day window is a QUERY concept (from/to bounds), not a storage
 * concept - extended retrieval (wider windows, backfills) only adds fetch
 * records and links; nothing in the schema assumes 30 days.
 *
 * The file path comes from DATABASE_PATH (default: <repo>/data/review.db;
 * the Docker image sets /app/data/review.db on a mounted volume).
 */
import { Database } from "bun:sqlite";
import type { SQLQueryBindings, Statement } from "bun:sqlite";

// bun-types' generic binding inference rejects single/dynamic param lists;
// these helpers bind explicitly (same calls, sane types).
const allOf = <T>(stmt: Statement, params: SQLQueryBindings[]): T[] =>
  (stmt.all as unknown as (...p: SQLQueryBindings[]) => T[])(...params);
const getOf = <T>(stmt: Statement, params: SQLQueryBindings[]): T | null =>
  (stmt.get as unknown as (...p: SQLQueryBindings[]) => T | null)(...params);
const runOf = (stmt: Statement, params: SQLQueryBindings[]): void => {
  (stmt.run as unknown as (...p: SQLQueryBindings[]) => void)(...params);
};
import { mkdirSync } from "node:fs";
import { dirname, join } from "path";
import type { Game } from "../src/api/games";
import type { CachedAnalysis } from "../src/api/analysisCache";

// ---------------------------------------------------------------------------
// open + migrate
// ---------------------------------------------------------------------------

const MIGRATIONS: string[] = [
  // v1 - initial schema
  `
  CREATE TABLE players (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE games (
    id TEXT PRIMARY KEY,                  -- provider uuid
    utc INTEGER NOT NULL,                 -- game start, unix seconds
    end_utc INTEGER,
    result TEXT NOT NULL,
    variant TEXT NOT NULL DEFAULT 'chess',
    time_class TEXT NOT NULL DEFAULT '',
    time_control TEXT NOT NULL DEFAULT '',
    pgn TEXT NOT NULL DEFAULT '',
    white_username TEXT NOT NULL,
    white_name TEXT NOT NULL,
    white_rating INTEGER,
    black_username TEXT NOT NULL,
    black_name TEXT NOT NULL,
    black_rating INTEGER,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX idx_games_utc ON games(utc);

  -- player <-> games membership: a player's HISTORY (not a window)
  CREATE TABLE player_games (
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    PRIMARY KEY (player_id, game_id)
  );

  -- retrieval audit; each run records the window it covered
  CREATE TABLE fetches (
    id INTEGER PRIMARY KEY,
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    from_utc INTEGER,
    to_utc INTEGER,
    fetched_at INTEGER NOT NULL,
    truncated INTEGER NOT NULL DEFAULT 0,
    games INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX idx_fetches_player ON fetches(player_id, fetched_at);

  -- ONE analysis per game = the strongest combo (see saveAnalysisForGame)
  CREATE TABLE analyses (
    game_id TEXT PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
    engine TEXT NOT NULL,
    mode TEXT NOT NULL,
    combo_rank INTEGER NOT NULL,
    analyzed_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'ok',    -- 'ok' | 'no-pgn'
    white_acc INTEGER,
    black_acc INTEGER,
    opening_eco TEXT,
    opening_name TEXT,
    opening_depth INTEGER
  );

  CREATE TABLE analysis_moves (
    game_id TEXT NOT NULL REFERENCES analyses(game_id) ON DELETE CASCADE,
    ply INTEGER NOT NULL,                 -- 0-based move index
    san TEXT NOT NULL,
    uci TEXT NOT NULL,
    color TEXT NOT NULL,
    delta INTEGER NOT NULL DEFAULT 0,
    loss REAL NOT NULL DEFAULT 0,
    category TEXT NOT NULL,
    best_uci TEXT,
    best_san TEXT,
    score_cp INTEGER,                     -- (score_cp, score_mate): exactly one set
    score_mate INTEGER,
    PRIMARY KEY (game_id, ply)
  );

  -- top-3 MultiPV lines per move; pv = JSON array of UCI (not relational)
  CREATE TABLE analysis_lines (
    game_id TEXT NOT NULL REFERENCES analyses(game_id) ON DELETE CASCADE,
    ply INTEGER NOT NULL,
    line_no INTEGER NOT NULL,             -- 1..3
    uci TEXT NOT NULL,
    score_cp INTEGER,
    score_mate INTEGER,
    pv_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (game_id, ply, line_no)
  );
  `,
  // v2 - multi-user management: cached public-profile data per player.
  // avatar_url is unused today (v1 ships monogram avatars) but reserved so
  // a future photo pass needs no schema change.
  `
  ALTER TABLE players ADD COLUMN title TEXT;
  ALTER TABLE players ADD COLUMN rating_blitz INTEGER;
  ALTER TABLE players ADD COLUMN rating_rapid INTEGER;
  ALTER TABLE players ADD COLUMN rating_classical INTEGER;
  ALTER TABLE players ADD COLUMN rating_puzzles INTEGER;
  ALTER TABLE players ADD COLUMN avatar_url TEXT;
  ALTER TABLE players ADD COLUMN ratings_updated_at INTEGER;
  `,
  // v3 - puzzles generated from the player's OWN analysed games.
  // Generation is client-driven (the WASM engine lives in the browser): the
  // extractor persists raw candidates as 'pending', the validator flips
  // them to 'ready' or 'rejected' (+reason), solving walks them through
  // 'seen' (solution revealed via hint) and 'solved'. UNIQUE(username, fen)
  // is the position-identity dedup across games. See docs/FEATURE-PUZZLES.md.
  `
  CREATE TABLE puzzles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL COLLATE NOCASE,
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    ply INTEGER NOT NULL,                    -- 0-based ply of the solution move
    fen TEXT NOT NULL,                       -- position BEFORE the solution move
    side TEXT NOT NULL CHECK (side IN ('w','b')),
    solution_uci TEXT NOT NULL,
    solution_san TEXT,
    mate_len INTEGER,                        -- null = material puzzle
    theme TEXT,                              -- 'mate' | 'win'
    pv_json TEXT NOT NULL DEFAULT '[]',      -- engine line (UCI) shown after solving
    punish INTEGER NOT NULL DEFAULT 0,       -- 1 = punishment of an opponent blunder
    rating_est INTEGER,
    status TEXT NOT NULL DEFAULT 'pending',  -- pending|ready|rejected|seen|solved
    fail_reason TEXT,                        -- cooked|unsound|trivial|...
    attempts INTEGER NOT NULL DEFAULT 0,     -- wrong tries; infinite retries
    solved_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE(username, fen)
  );
  CREATE INDEX idx_puzzles_user_status ON puzzles(username, status);
  `,
  // v4 - multi-move puzzles: the user must play UP TO 3 correct moves in a
  // row (JSON array of UCI; opponent replies are the odd indices of pv_json).
  // NULL = legacy single-solution puzzle (solution_uci only).
  `ALTER TABLE puzzles ADD COLUMN solution_ucis TEXT`,

  // v5 - openings study: one row per COMPLETED variation of an opening
  // (index 0 = main line, 1..n = first-tier variants; the dataset itself is
  // static and ships as public/opening-study.json).
  `
  CREATE TABLE opening_progress (
    username TEXT NOT NULL COLLATE NOCASE,
    opening TEXT NOT NULL,                -- exact top-level opening name
    variant_index INTEGER NOT NULL,       -- 0 = main line
    completed_at INTEGER NOT NULL,        -- unix ms
    PRIMARY KEY (username, opening, variant_index)
  );
  `,
];

let db: Database | null = null;

function dbPath(): string {
  return process.env.DATABASE_PATH ?? join(import.meta.dir, "..", "data", "review.db");
}

export function getDb(): Database {
  if (db) return db;
  const path = dbPath();
  mkdirSync(dirname(path), { recursive: true });
  const database = new Database(path, { create: true });
  database.run("PRAGMA journal_mode=WAL");
  database.run("PRAGMA foreign_keys=ON");
  database.run("CREATE TABLE IF NOT EXISTS schema_migrations (v INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const applied = new Set(
    (database.query("SELECT v FROM schema_migrations").all() as { v: number }[]).map((r) => r.v),
  );
  MIGRATIONS.forEach((sql, i) => {
    const v = i + 1;
    if (applied.has(v)) return;
    database.transaction(() => {
      database.exec(sql);
      database.run("INSERT INTO schema_migrations (v, applied_at) VALUES (?, ?)", [v, Date.now()]);
    })();
  });
  db = database;
  return database;
}

/**
 * Test hook: point the module at a fresh temp file. Closing the previous
 * handle keeps the per-file SQLite databases isolated even when Bun runs
 * several test files in the same process.
 */
export function setDbPathForTests(p: string): void {
  if (db) {
    try {
      db.close();
    } catch {
      /* already closed */
    }
    db = null;
  }
  process.env.DATABASE_PATH = p;
}

// ---------------------------------------------------------------------------
// players / list
// ---------------------------------------------------------------------------

export function upsertPlayer(username: string): number {
  const d = getDb();
  runOf(
    d.prepare(`INSERT INTO players (username, created_at) VALUES (?, ?) ON CONFLICT(username) DO NOTHING`),
    [username.trim(), Date.now()],
  );
  const row = getOf<{ id: number }>(d.query("SELECT id FROM players WHERE username = ?"), [username.trim()]);
  return row!.id;
}

/**
 * Store one retrieval run: upsert the games, link them to the player's
 * history, record the fetch (window + truncation).
 */
export function upsertList(
  playerId: number,
  games: Game[],
  opts: { fetchedAt: number; truncated: boolean; fromUtc?: number; toUtc?: number },
): void {
  const d = getDb();
  d.transaction(() => {
    const insGame = d.prepare(
      `INSERT INTO games (id, utc, end_utc, result, variant, time_class, time_control, pgn,
                          white_username, white_name, white_rating,
                          black_username, black_name, black_rating, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         utc=excluded.utc, end_utc=excluded.end_utc, result=excluded.result,
         variant=excluded.variant, time_class=excluded.time_class,
         time_control=excluded.time_control, pgn=excluded.pgn,
         white_username=excluded.white_username, white_name=excluded.white_name,
         white_rating=excluded.white_rating,
         black_username=excluded.black_username, black_name=excluded.black_name,
         black_rating=excluded.black_rating, updated_at=excluded.updated_at`,
    );
    const insLink = d.prepare(
      `INSERT INTO player_games (player_id, game_id, first_seen_at, last_seen_at)
       VALUES (?,?,?,?)
       ON CONFLICT(player_id, game_id) DO UPDATE SET last_seen_at=excluded.last_seen_at`,
    );
    for (const g of games) {
      insGame.run(
        g.id, g.utc, g.endUtc ?? null, g.result, g.variant, g.timeClass, g.timeControl, g.pgn,
        g.white.username, g.white.name, g.white.rating ?? null,
        g.black.username, g.black.name, g.black.rating ?? null,
        opts.fetchedAt,
      );
      insLink.run(playerId, g.id, opts.fetchedAt, opts.fetchedAt);
    }
    runOf(
      d.prepare("INSERT INTO fetches (player_id, from_utc, to_utc, fetched_at, truncated, games) VALUES (?,?,?,?,?,?)"),
      [playerId, opts.fromUtc ?? null, opts.toUtc ?? null, opts.fetchedAt, opts.truncated ? 1 : 0, games.length],
    );
  })();
}

interface GameRow {
  id: string; utc: number; end_utc: number | null; result: string; variant: string;
  time_class: string; time_control: string; pgn: string;
  white_username: string; white_name: string; white_rating: number | null;
  black_username: string; black_name: string; black_rating: number | null;
}

function rowToGame(r: GameRow): Game {
  return {
    id: r.id,
    url: "",
    utc: r.utc,
    endUtc: r.end_utc ?? undefined,
    white: { username: r.white_username, name: r.white_name, rating: r.white_rating ?? undefined },
    black: { username: r.black_username, name: r.black_name, rating: r.black_rating ?? undefined },
    result: r.result,
    variant: r.variant,
    timeControl: r.time_control,
    timeClass: r.time_class,
    pgn: r.pgn,
  };
}

export interface AnalysisMeta {
  engine: string;
  mode: string;
  whiteAcc: number | null;
  blackAcc: number | null;
  opening: { eco: string; name: string; depth: number } | null;
}

export interface PlayerList {
  /** latest fetch time (unix ms) - null when the player was never fetched */
  fetchedAt: number | null;
  truncated: boolean;
  /** latest fetch's window (null = unbounded) */
  fromUtc: number | null;
  toUtc: number | null;
  games: (Game & { analysis: AnalysisMeta | null })[];
}

/**
 * The player's games for a window (default: all history), newest first,
 * each decorated with its best analysis meta (for the list rows).
 */
export function getGamesForPlayer(
  username: string,
  opts: { fromUtc?: number; toUtc?: number } = {},
): PlayerList | null {
  const d = getDb();
  const player = getOf<{ id: number }>(d.query("SELECT id FROM players WHERE username = ?"), [username.trim()]);
  if (!player) return null;
  const last = getOf<{ fetched_at: number; from_utc: number | null; to_utc: number | null; truncated: number }>(
    d.query("SELECT fetched_at, from_utc, to_utc, truncated FROM fetches WHERE player_id = ? ORDER BY fetched_at DESC LIMIT 1"),
    [player.id],
  );

  const where = ["pg.player_id = ?"];
  const params: (number | string)[] = [player.id];
  if (opts.fromUtc != null) { where.push("g.utc >= ?"); params.push(opts.fromUtc); }
  if (opts.toUtc != null) { where.push("g.utc <= ?"); params.push(opts.toUtc); }
  const q = d.query(
    `SELECT g.* FROM games g JOIN player_games pg ON pg.game_id = g.id
     WHERE ${where.join(" AND ")} ORDER BY g.utc DESC`,
  );
  const rows = allOf<GameRow>(q, params);

  const games = rows.map(rowToGame);
  const metas = getAnalysesMeta(games.map((g) => g.id));
  return {
    fetchedAt: last?.fetched_at ?? null,
    truncated: !!last?.truncated,
    fromUtc: last?.from_utc ?? null,
    toUtc: last?.to_utc ?? null,
    games: games.map((g) => ({ ...g, analysis: metas.get(g.id) ?? null })),
  };
}

export function getAnalysesMeta(gameIds: string[]): Map<string, AnalysisMeta> {
  const out = new Map<string, AnalysisMeta>();
  if (gameIds.length === 0) return out;
  const d = getDb();
  const marks = gameIds.map(() => "?").join(",");
  interface MetaRow {
    game_id: string; engine: string; mode: string; white_acc: number | null; black_acc: number | null;
    opening_eco: string | null; opening_name: string | null; opening_depth: number | null;
  }
  const rows = allOf<MetaRow>(
    d.query(
      `SELECT game_id, engine, mode, white_acc, black_acc, opening_eco, opening_name, opening_depth
       FROM analyses WHERE game_id IN (${marks})`,
    ),
    gameIds,
  );
  for (const r of rows) {
    out.set(r.game_id, {
      engine: r.engine,
      mode: r.mode,
      whiteAcc: r.white_acc,
      blackAcc: r.black_acc,
      opening: r.opening_eco
        ? { eco: r.opening_eco, name: r.opening_name ?? "", depth: r.opening_depth ?? 0 }
        : null,
    });
  }
  return out;
}

/** Latest fetch is "today" (same rule as the old client-side same-day cache). */
export function listIsFresh(username: string, now: Date = new Date()): boolean {
  const l = getGamesForPlayer(username);
  return l?.fetchedAt != null && new Date(l.fetchedAt).toDateString() === now.toDateString();
}

// ---------------------------------------------------------------------------
// analyses (one per game - the strongest combo)
// ---------------------------------------------------------------------------

const COMBO_RANKS: Record<string, number> = {
  "lite:fast": 0,
  "full:fast": 1,
  "lite:deep": 2,
  "full:deep": 3,
};

export function comboRankOf(engine: string, mode: string): number {
  return COMBO_RANKS[`${engine}:${mode}`] ?? 0;
}

/**
 * Store a game's analysis. A stored entry is replaced only when the new
 * one ranks >= it (lite+fast < full+fast < lite+deep < full+deep).
 * Returns false when the existing analysis is stronger (kept) or the game
 * is unknown.
 */
export function saveAnalysisForGame(gameId: string, entry: CachedAnalysis): boolean {
  const d = getDb();
  const known = getOf<{ id: string }>(d.query("SELECT id FROM games WHERE id = ?"), [gameId]);
  if (!known) return false;
  const existing = getOf<{ combo_rank: number }>(d.query("SELECT combo_rank FROM analyses WHERE game_id = ?"), [gameId]);
  const rank = comboRankOf(entry.engine, entry.mode);
  if (existing && existing.combo_rank > rank) return false;

  d.transaction(() => {
    runOf(
      d.prepare(
        `INSERT INTO analyses (game_id, engine, mode, combo_rank, analyzed_at, status,
                               white_acc, black_acc, opening_eco, opening_name, opening_depth)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(game_id) DO UPDATE SET
           engine=excluded.engine, mode=excluded.mode, combo_rank=excluded.combo_rank,
           analyzed_at=excluded.analyzed_at, status=excluded.status,
           white_acc=excluded.white_acc, black_acc=excluded.black_acc,
           opening_eco=excluded.opening_eco, opening_name=excluded.opening_name,
           opening_depth=excluded.opening_depth`,
      ),
      [
        gameId, entry.engine, entry.mode, rank, entry.savedAt, "ok",
        entry.whiteAcc, entry.blackAcc,
        entry.opening?.eco ?? null, entry.opening?.name ?? null, entry.opening?.depth ?? null,
      ],
    );
    runOf(d.prepare("DELETE FROM analysis_moves WHERE game_id = ?"), [gameId]);
    runOf(d.prepare("DELETE FROM analysis_lines WHERE game_id = ?"), [gameId]);
    const insM = d.prepare(
      `INSERT INTO analysis_moves (game_id, ply, san, uci, color, delta, loss, category,
                                   best_uci, best_san, score_cp, score_mate)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const insL = d.prepare(
      "INSERT INTO analysis_lines (game_id, ply, line_no, uci, score_cp, score_mate, pv_json) VALUES (?,?,?,?,?,?,?)",
    );
    entry.moves.forEach((m, ply) => {
      const score = m.score;
      insM.run(
        gameId, ply, m.san, m.uci, m.color, m.delta, m.loss, m.category,
        m.bestUci, m.bestSan,
        score?.mate != null ? null : (score?.cp ?? null),
        score?.mate ?? null,
      );
      m.multi.forEach((l, i) => {
        insL.run(
          gameId, ply, i + 1, l.uci,
          l.score.mate != null ? null : (l.score.cp ?? null),
          l.score.mate ?? null,
          JSON.stringify(l.pv),
        );
      });
    });
  })();
  return true;
}

/** Rebuild the exact CachedAnalysis shape the client expects (null when absent). */
export function getAnalysis(gameId: string): CachedAnalysis | null {
  const d = getDb();
  interface AnalysisHead {
    engine: string; mode: string; analyzed_at: number; status: string;
    white_acc: number | null; black_acc: number | null;
    opening_eco: string | null; opening_name: string | null; opening_depth: number | null;
  }
  const a = getOf<AnalysisHead>(
    d.query(
      `SELECT engine, mode, analyzed_at, status, white_acc, black_acc,
              opening_eco, opening_name, opening_depth
       FROM analyses WHERE game_id = ?`,
    ),
    [gameId],
  );
  if (!a) return null;
  interface MoveRow {
    ply: number; san: string; uci: string; color: string; delta: number; loss: number;
    category: string; best_uci: string | null; best_san: string | null;
    score_cp: number | null; score_mate: number | null;
  }
  const moves = allOf<MoveRow>(d.query("SELECT * FROM analysis_moves WHERE game_id = ? ORDER BY ply"), [gameId]);
  const lines = allOf<{ ply: number; line_no: number; uci: string; score_cp: number | null; score_mate: number | null; pv_json: string }>(
    d.query("SELECT * FROM analysis_lines WHERE game_id = ? ORDER BY ply, line_no"),
    [gameId],
  );
  const linesByPly = new Map<number, typeof lines>();
  for (const l of lines) {
    const arr = linesByPly.get(l.ply) ?? [];
    arr.push(l);
    linesByPly.set(l.ply, arr);
  }
  const score = (cp: number | null, mate: number | null) =>
    mate != null ? { mate } : cp != null ? { cp } : null;
  return {
    v: 2,
    engine: a.engine as CachedAnalysis["engine"],
    mode: a.mode as CachedAnalysis["mode"],
    savedAt: a.analyzed_at,
    whiteAcc: a.white_acc,
    blackAcc: a.black_acc,
    opening: a.opening_eco
      ? { eco: a.opening_eco, name: a.opening_name ?? "", depth: a.opening_depth ?? 0 }
      : null,
    moves: moves.map((m) => ({
      san: m.san,
      uci: m.uci,
      color: m.color as "w" | "b",
      delta: m.delta,
      loss: m.loss,
      category: m.category as CachedAnalysis["moves"][number]["category"],
      bestUci: m.best_uci,
      bestSan: m.best_san,
      score: score(m.score_cp, m.score_mate),
      multi: (linesByPly.get(m.ply) ?? []).map((l) => ({
        uci: l.uci,
        score: score(l.score_cp, l.score_mate) ?? { cp: 0 },
        pv: JSON.parse(l.pv_json) as string[],
      })),
    })),
  };
}

// ---------------------------------------------------------------------------
// stats (derived - no separate store)
// ---------------------------------------------------------------------------

export interface StatsGameRow {
  id: string;
  utc: number;
  result: string;
  timeClass: string;
  timeControl: string;
  whiteUsername: string;
  blackUsername: string;
  whiteRating: number | null;
  blackRating: number | null;
  youWhite: boolean;
  /** the game has ANY analysis (any combo) - the stats run skips those */
  analyzed: boolean;
  opening: { eco: string; name: string; depth: number } | null;
  whiteAcc: number | null;
  blackAcc: number | null;
  /** raw PGN (clocks / termination for the improvement analytics) */
  pgn: string;
  /** per-move rows of the stored analysis (mover view), when analyzed */
  moves: {
    ply: number;
    color: "w" | "b";
    san: string;
    delta: number;
    category: string;
    bestUci: string | null;
    bestSan: string | null;
    /** exactly one of scoreCp/scoreMate is set (side-to-move view) */
    scoreCp: number | null;
    scoreMate: number | null;
    /** mate distance of the engine's best line (line 1) at this position */
    bestMate: number | null;
  }[];
}

/**
 * Per-game rows for the stats view: the player's games in a window (default
 * all history) joined with their best analysis. All chart aggregation stays
 * client-side (pure, unit-tested) - this is raw material.
 */
export function getStatsForPlayer(
  username: string,
  opts: { fromUtc?: number; toUtc?: number } = {},
): StatsGameRow[] | null {
  const d = getDb();
  const player = getOf<{ id: number }>(d.query("SELECT id FROM players WHERE username = ?"), [username.trim()]);
  if (!player) return null;
  const where = ["pg.player_id = ?"];
  const params: (number | string)[] = [player.id];
  if (opts.fromUtc != null) { where.push("g.utc >= ?"); params.push(opts.fromUtc); }
  if (opts.toUtc != null) { where.push("g.utc <= ?"); params.push(opts.toUtc); }
  interface StatsGameHead {
    id: string; utc: number; result: string; time_class: string; time_control: string; pgn: string;
    white_username: string; black_username: string; white_rating: number | null; black_rating: number | null;
  }
  const games = allOf<StatsGameHead>(
    d.query(
      `SELECT g.id, g.utc, g.result, g.time_class, g.time_control, g.pgn,
              g.white_username, g.black_username, g.white_rating, g.black_rating
       FROM games g JOIN player_games pg ON pg.game_id = g.id
       WHERE ${where.join(" AND ")} ORDER BY g.utc DESC`,
    ),
    params,
  );
  const ids = games.map((g) => g.id);
  const metas = getAnalysesMeta(ids);
  const movesByGame = new Map<string, StatsGameRow["moves"]>();
  if (ids.length > 0) {
    const marks = ids.map(() => "?").join(",");
    const rows = allOf<{
      game_id: string; ply: number; color: string; san: string; delta: number; category: string;
      best_uci: string | null; best_san: string | null; score_cp: number | null; score_mate: number | null;
      line_mate: number | null;
    }>(
      d.query(
        `SELECT m.game_id, m.ply, m.color, m.san, m.delta, m.category, m.best_uci, m.best_san,
                m.score_cp, m.score_mate, l.score_mate AS line_mate
         FROM analysis_moves m
         LEFT JOIN analysis_lines l ON l.game_id = m.game_id AND l.ply = m.ply AND l.line_no = 1
         WHERE m.game_id IN (${marks}) ORDER BY m.game_id, m.ply`,
      ),
      ids,
    );
    for (const r of rows) {
      const arr = movesByGame.get(r.game_id) ?? [];
      arr.push({
        ply: r.ply,
        color: r.color as "w" | "b",
        san: r.san,
        delta: r.delta,
        category: r.category,
        bestUci: r.best_uci,
        bestSan: r.best_san,
        scoreCp: r.score_cp,
        scoreMate: r.score_mate,
        bestMate: r.line_mate,
      });
      movesByGame.set(r.game_id, arr);
    }
  }
  const u = username.trim().toLowerCase();
  return games.map((g) => {
    const meta = metas.get(g.id) ?? null;
    return {
      id: g.id,
      utc: g.utc,
      result: g.result,
      timeClass: g.time_class,
      timeControl: g.time_control,
      whiteUsername: g.white_username,
      blackUsername: g.black_username,
      whiteRating: g.white_rating,
      blackRating: g.black_rating,
      youWhite: g.white_username.toLowerCase() === u,
      analyzed: meta != null,
      opening: meta?.opening ?? null,
      whiteAcc: meta?.whiteAcc ?? null,
      blackAcc: meta?.blackAcc ?? null,
      pgn: g.pgn,
      moves: movesByGame.get(g.id) ?? [],
    };
  });
}

// ---------------------------------------------------------------------------
// players overview
// ---------------------------------------------------------------------------

export interface PlayerInfo {
  username: string;
  games: number;
  analyzed: number;
  lastFetchAt: number | null;
  /** unix SECONDS of the newest game we hold for this player (null = none) */
  lastGameUtc: number | null;
  title: string | null;
  ratings: { blitz?: number; rapid?: number; classical?: number; puzzles?: number };
  /** unix ms of the last profile refresh (chess.com), null = never */
  ratingsUpdatedAt: number | null;
}

export function listPlayers(): PlayerInfo[] {
  const d = getDb();
  const rows = d
    .query(
      `SELECT p.username, p.title,
              p.rating_blitz, p.rating_rapid, p.rating_classical, p.rating_puzzles,
              p.ratings_updated_at,
              COUNT(pg.game_id) AS games,
              COUNT(a.game_id) AS analyzed,
              (SELECT MAX(fetched_at) FROM fetches WHERE player_id = p.id) AS last_fetch_at,
              (SELECT MAX(g.utc) FROM player_games pg2
                 JOIN games g ON g.id = pg2.game_id
                WHERE pg2.player_id = p.id) AS last_game_utc
       FROM players p
       LEFT JOIN player_games pg ON pg.player_id = p.id
       LEFT JOIN analyses a ON a.game_id = pg.game_id
       GROUP BY p.id ORDER BY p.username`,
    )
    .all() as {
      username: string;
      title: string | null;
      rating_blitz: number | null;
      rating_rapid: number | null;
      rating_classical: number | null;
      rating_puzzles: number | null;
      ratings_updated_at: number | null;
      games: number;
      analyzed: number;
      last_fetch_at: number | null;
      last_game_utc: number | null;
    }[];
  return rows.map((r) => ({
    username: r.username,
    games: r.games,
    analyzed: r.analyzed,
    lastFetchAt: r.last_fetch_at,
    lastGameUtc: r.last_game_utc,
    title: r.title,
    ratings: {
      blitz: r.rating_blitz ?? undefined,
      rapid: r.rating_rapid ?? undefined,
      classical: r.rating_classical ?? undefined,
      puzzles: r.rating_puzzles ?? undefined,
    },
    ratingsUpdatedAt: r.ratings_updated_at,
  }));
}

/**
 * Cache the public-profile data (title + ratings) shown on the Players grid.
 * `p.username` is the STORED username (case-sensitive match), not the query.
 */
export function savePlayerProfile(
  username: string,
  p: {
    title?: string | null;
    blitz?: number | null;
    rapid?: number | null;
    classical?: number | null;
    puzzles?: number | null;
  },
): void {
  const d = getDb();
  d.run(
    `UPDATE players
        SET title = ?, rating_blitz = ?, rating_rapid = ?, rating_classical = ?,
            rating_puzzles = ?, ratings_updated_at = ?
      WHERE username = ?`,
    [p.title ?? null, p.blitz ?? null, p.rapid ?? null, p.classical ?? null,
      p.puzzles ?? null, Date.now(), username.trim()],
  );
}

/**
 * Remove a tracked player entirely: memberships/fetches cascade via FK;
 * games that no other tracked player still references are deleted too (and
 * their analyses cascade with them). Games SHARED with another tracked
 * player survive. Returns what was removed (for the confirmation summary).
 */
export function deletePlayer(username: string): {
  removed: boolean;
  gamesRemoved: number;
  analysesRemoved: number;
} {
  const d = getDb();
  return d.transaction(() => {
    const player = getOf<{ id: number }>(
      d.query("SELECT id FROM players WHERE username = ?"),
      [username.trim()],
    );
    if (!player) return { removed: false, gamesRemoved: 0, analysesRemoved: 0 };

    d.run("DELETE FROM puzzles WHERE username = ?", [username.trim()]);
    d.run("DELETE FROM opening_progress WHERE username = ?", [username.trim()]);
    d.run("DELETE FROM players WHERE id = ?", [player.id]);

    const orphans = d
      .query("SELECT id FROM games WHERE id NOT IN (SELECT game_id FROM player_games)")
      .all() as { id: string }[];
    const ids = orphans.map((r) => r.id);
    let analysesRemoved = 0;
    if (ids.length > 0) {
      analysesRemoved = (d
        .query(
          `SELECT COUNT(*) AS n FROM analyses WHERE game_id IN (${ids.map(() => "?").join(",")})`,
        )
        .get(...ids) as { n: number }).n;
      // analyses/analysis_moves/analysis_lines cascade from games
      d.run(`DELETE FROM games WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
    }
    return { removed: true, gamesRemoved: ids.length, analysesRemoved };
  })();
}

// ---------------------------------------------------------------------------
// puzzles (see docs/FEATURE-PUZZLES.md)
// ---------------------------------------------------------------------------

export interface PuzzleRow {
  id: number;
  username: string;
  gameId: string;
  ply: number;
  fen: string;
  side: "w" | "b";
  solutionUci: string;
  solutionSan: string | null;
  mateLen: number | null;
  theme: string | null;
  /** engine line (UCI) played out after solving; starts with the solution */
  pv: string[];
  /** user moves to play in sequence (max 3); null = legacy single solution */
  solutionUcis: string[] | null;
  punish: boolean;
  ratingEst: number | null;
  status: string;
  failReason: string | null;
  attempts: number;
  solvedAt: number | null;
  createdAt: number;
}

/** Raw candidate as persisted by the (client-side) extractor. */
export interface NewPuzzle {
  gameId: string;
  ply: number;
  fen: string;
  side: "w" | "b";
  solutionUci: string;
  solutionSan: string | null;
  mateLen: number | null;
  theme: string | null;
  pv: string[];
  punish: boolean;
  ratingEst: number | null;
}

interface PuzzleDbRow {
  id: number;
  username: string;
  game_id: string;
  ply: number;
  fen: string;
  side: string;
  solution_uci: string;
  solution_san: string | null;
  mate_len: number | null;
  theme: string | null;
  pv_json: string;
  punish: number;
  rating_est: number | null;
  status: string;
  fail_reason: string | null;
  attempts: number;
  solved_at: number | null;
  created_at: number;
  solution_ucis: string | null;
}

const PUZZLE_COLS = `id, username, game_id, ply, fen, side, solution_uci, solution_san,
  mate_len, theme, pv_json, punish, rating_est, status, fail_reason, attempts, solved_at, created_at,
  solution_ucis`;

function safeParseArr(s: string): string[] {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function toPuzzle(r: PuzzleDbRow): PuzzleRow {
  return {
    id: r.id,
    username: r.username,
    gameId: r.game_id,
    ply: r.ply,
    fen: r.fen,
    side: r.side as "w" | "b",
    solutionUci: r.solution_uci,
    solutionSan: r.solution_san,
    mateLen: r.mate_len,
    theme: r.theme,
    pv: safeParseArr(r.pv_json),
    solutionUcis: r.solution_ucis ? safeParseArr(r.solution_ucis) : null,
    punish: r.punish === 1,
    ratingEst: r.rating_est,
    status: r.status,
    failReason: r.fail_reason,
    attempts: r.attempts,
    solvedAt: r.solved_at,
    createdAt: r.created_at,
  };
}

/**
 * Insert extraction candidates; existing (username, fen) rows are left
 * untouched (idempotent regeneration, cross-game dedup). Returns how many
 * rows were actually inserted.
 */
export function upsertPuzzles(username: string, rows: NewPuzzle[]): { inserted: number } {
  if (rows.length === 0) return { inserted: 0 };
  const d = getDb();
  const u = username.trim();
  const now = Date.now();
  let inserted = 0;
  d.transaction(() => {
    for (const r of rows) {
      const res = d.run(
        `INSERT OR IGNORE INTO puzzles
         (username, game_id, ply, fen, side, solution_uci, solution_san, mate_len,
          theme, pv_json, punish, rating_est, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        [
          u,
          r.gameId,
          r.ply,
          r.fen,
          r.side,
          r.solutionUci,
          r.solutionSan,
          r.mateLen,
          r.theme,
          JSON.stringify(r.pv ?? []),
          r.punish ? 1 : 0,
          r.ratingEst,
          now,
        ],
      );
      inserted += res.changes;
    }
  })(); // bun transactions are returned, not run - invoke the wrapper
  return { inserted };
}

/** Puzzles of a player in the given statuses, oldest first (generation order). */
export function listPuzzles(username: string, statuses: string[], limit = 200): PuzzleRow[] {
  if (statuses.length === 0) return [];
  const d = getDb();
  const marks = statuses.map(() => "?").join(",");
  return allOf<PuzzleDbRow>(
    d.query(
      `SELECT ${PUZZLE_COLS} FROM puzzles
       WHERE username = ? AND status IN (${marks})
       ORDER BY id ASC LIMIT ?`,
    ),
    [username.trim(), ...statuses, limit],
  ).map(toPuzzle);
}

/** game ids that already went through extraction (any puzzle row exists) */
export function puzzleGameIds(username: string): string[] {
  const d = getDb();
  return allOf<{ game_id: string }>(
    d.query("SELECT DISTINCT game_id FROM puzzles WHERE username = ?"),
    [username.trim()],
  ).map((r) => r.game_id);
}

export function countPuzzlesByStatus(username: string): Record<string, number> {
  const d = getDb();
  const rows = allOf<{ status: string; n: number }>(
    d.query("SELECT status, COUNT(*) AS n FROM puzzles WHERE username = ? GROUP BY status"),
    [username.trim()],
  );
  const out: Record<string, number> = {};
  for (const r of rows) out[r.status] = r.n;
  return out;
}

export function getPuzzle(id: number): PuzzleRow | null {
  const d = getDb();
  const row = getOf<PuzzleDbRow>(
    d.query(`SELECT ${PUZZLE_COLS} FROM puzzles WHERE id = ?`),
    [id],
  );
  return row ? toPuzzle(row) : null;
}

/** Validation verdict for a candidate (idempotent). */
export function resolvePuzzle(
  id: number,
  ok: boolean,
  failReason: string | null,
  patch?: {
    solutionUci?: string;
    solutionSan?: string | null;
    mateLen?: number | null;
    theme?: string | null;
    ratingEst?: number | null;
    /** multi-move extension (max 3 user moves); replaces the whole sequence */
    solutionUcis?: string[] | null;
    /** full line [user, reply, user, ...] validated during generation */
    pv?: string[];
  },
): PuzzleRow | null {
  const d = getDb();
  const cur = getPuzzle(id);
  if (!cur) return null;
  const ucisIn = Array.isArray(patch?.solutionUcis)
    ? patch!.solutionUcis!.filter((x) => typeof x === "string" && x.length >= 4).slice(0, 3)
    : null;
  d.run(
    `UPDATE puzzles SET status = ?, fail_reason = ?,
       solution_uci = ?, solution_san = ?, mate_len = ?, theme = ?, rating_est = ?,
       solution_ucis = ?, pv_json = ?
     WHERE id = ?`,
    [
      ok ? "ready" : "rejected",
      ok ? null : failReason,
      patch?.solutionUci ?? cur.solutionUci,
      patch?.solutionSan ?? cur.solutionSan,
      patch?.mateLen ?? cur.mateLen,
      patch?.theme ?? cur.theme,
      patch?.ratingEst ?? cur.ratingEst,
      ucisIn && ucisIn.length > 1 ? JSON.stringify(ucisIn) : null,
      Array.isArray(patch?.pv) && patch!.pv!.length > 0
        ? JSON.stringify(patch!.pv!.filter((x) => typeof x === "string").slice(0, 9))
        : JSON.stringify(cur.pv ?? []),
      id,
    ],
  );
  return getPuzzle(id);
}

/**
 * Solve bookkeeping: every wrong try bumps `attempts` (infinite retries);
 * revealing via the hint marks a 'ready' puzzle 'seen'; solving always
 * marks 'solved' (even after 'seen').
 */
export function attemptPuzzle(
  id: number,
  opts: { solved: boolean; revealed?: boolean },
): PuzzleRow | null {
  const d = getDb();
  const cur = getPuzzle(id);
  if (!cur) return null;
  if (opts.solved) {
    d.run("UPDATE puzzles SET attempts = attempts + 1, status = 'solved', solved_at = ? WHERE id = ?", [
      Date.now(),
      id,
    ]);
  } else if (opts.revealed) {
    d.run(
      "UPDATE puzzles SET attempts = attempts + 1, status = CASE WHEN status = 'ready' THEN 'seen' ELSE status END WHERE id = ?",
      [id],
    );
  } else {
    d.run("UPDATE puzzles SET attempts = attempts + 1 WHERE id = ?", [id]);
  }
  return getPuzzle(id);
}

// --- openings study (migration v5) -----------------------------------------

export interface OpeningProgressRow {
  opening: string;
  variantIndex: number;
  completedAt: number;
}

/** All completed variations of every opening, for one player. */
export function listOpeningProgress(username: string): OpeningProgressRow[] {
  const d = getDb();
  const rows = d
    .query(
      `SELECT opening, variant_index AS variantIndex, completed_at AS completedAt
         FROM opening_progress WHERE username = ?`,
    )
    .all(username.trim()) as OpeningProgressRow[];
  return rows;
}

/** Mark one variation as completed (idempotent upsert). */
export function completeOpeningVariant(
  username: string,
  opening: string,
  variantIndex: number,
): void {
  const d = getDb();
  d.run(
    `INSERT INTO opening_progress (username, opening, variant_index, completed_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(username, opening, variant_index) DO UPDATE SET completed_at = excluded.completed_at`,
    [username.trim(), opening, variantIndex, Date.now()],
  );
}

/** Forget all progress of ONE opening (re-learn it). Returns rows removed. */
export function resetOpeningProgress(username: string, opening: string): number {
  const d = getDb();
  return d
    .run("DELETE FROM opening_progress WHERE username = ? AND opening = ?", [
      username.trim(),
      opening,
    ])
    .changes;
}
