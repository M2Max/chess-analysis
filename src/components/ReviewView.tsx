import { Chessboard } from "react-chessboard";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Chess } from "chess.js";
import type { Game } from "../api/games";
import { ANALYSIS_MODES, type AnalysisMode, type EngineKind } from "../engine/config";
import { analyzeGame, terminalResult, type PositionResult } from "../engine/analysis";
import { accuracyFromMoves, formatEval, multipvToMultiLines, type Category } from "../engine/classify";
import { parsePgn, uciToSan, type ParsedGame } from "../engine/parse";
import { parseClocks } from "../stats/pgnMeta";
import { getEngine, prepareEngine } from "../engine/engine";
import {
  accuracyFor,
  buildMainline,
  initialReviewState,
  resultLabel,
  reviewReducer,
  type NodeMove,
  type ReviewMeta,
} from "../state/review";
import { comboRank, fetchAnalysis, putAnalysis, type CachedMove } from "../api/analysisCache";
import { detectOpening, openingIndex, type Opening } from "../api/openings";
import { usePreventPageZoom } from "../hooks/usePreventPageZoom";
import { useEngineLoad } from "../hooks/useEngineLoad";
import { useI18n } from "../i18n";
import { BoardSymbol } from "./BoardSymbol";
import { boardDarkSquareStyle, boardLightSquareStyle } from "./boardTheme";
import { useClickMove } from "./clickMove";
import { STAUNTY_PIECES } from "./pieces";
import { BackIcon, FirstIcon, FlipIcon, LastIcon, NextIcon, PrevIcon } from "./NavIcons";
import { EvalBar } from "./EvalBar";
import { TopLines } from "./TopLines";
import { timeControlLabel } from "./GameList";
import { MoveList } from "./MoveList";
import { MoveStrip } from "./MoveStrip";
import { EvalChart } from "./EvalChart";
import { EngineProgress } from "./EngineProgress";
import { Spinner } from "./Spinner";
import { Button, Card, Segmented } from "./ui";

let genCounter = 0;

function sideToMove(fen: string): "w" | "b" {
  return fen.split(" ")[1] === "b" ? "b" : "w";
}

interface Props {
  game: Game;
  /** which Stockfish build to analyse with (from the settings view) */
  engineKind: EngineKind;
  /** UCI Threads setting (0 = auto); multi only when cross-origin isolated */
  threads: number;
  /** per-position time budget (fast | deep, from settings) */
  analysisMode: AnalysisMode;
  /** username from settings - games are opened in that player's perspective */
  username: string;
  /** persisted flip preference (inverts the perspective) */
  flip: boolean;
  onFlip: () => void;
  /** show the engine's best-move arrow on the board */
  showArrow: boolean;
  onToggleArrow: () => void;
  onBack: () => void;
  /** fired after a finished analysis was (re)stored in the cache */
  onAnalysisSaved?: () => void;
  /** park the cursor after this ply once a cached analysis is hydrated */
  initialPly?: number;
}

export function ReviewView({
  game,
  engineKind,
  threads,
  analysisMode,
  username,
  flip,
  onFlip,
  showArrow,
  onToggleArrow,
  onBack,
  onAnalysisSaved,
  initialPly,
}: Props) {
  const { t, locale } = useI18n();
  /** engine asset download progress (first run on a device) */
  const engineLoad = useEngineLoad(engineKind, threads);
  const [state, dispatch] = useReducer(reviewReducer, initialReviewState);
  const [mobileTab, setMobileTab] = useState<"moves" | "lines" | "info">("moves");
  const stateRef = useRef(state);
  stateRef.current = state;
  // debug hook: browser scripts (scripts/debug-*) can read the live state
  ;(window as unknown as { __reviewState?: unknown }).__reviewState = state;
  const rootRef = useRef<HTMLDivElement>(null);
  usePreventPageZoom(rootRef);
  const boardWrapRef = useRef<HTMLDivElement>(null);
  const genRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  /** recognised opening (book) of the reviewed game */
  const [opening, setOpening] = useState<Opening | null>(null);
  /**
   * a weaker cached analysis is displayed and the engine is NOT run
   * automatically - the user decides when to upgrade it to the current
   * settings ("Analyze with current setting" button)
   */
  const [upgradable, setUpgradable] = useState<{ engine: string; mode: string } | null>(null);

  // ---- full-game analysis (runs once per game) --------------------------
  useEffect(() => {
    const gen = ++genCounter;
    genRef.current = gen;
    const engine = getEngine(engineKind, threads);

    let parsed;
    try {
      parsed = parsePgn(game.pgn);
    } catch (e) {
      dispatch({
        type: "ERROR",
        gen,
        message: e instanceof Error ? e.message : "Could not read this game's PGN.",
      });
      return;
    }

    // per-move thinking time from [%clk] comments (null when the PGN has
    // no clocks; 0/unknown entries collapse to null so the UI hides them)
    const clocks = parseClocks(game.pgn);
    const spentSecs =
      clocks.remaining.length > 0
        ? clocks.spent.map((s, i) => (i < clocks.remaining.length ? s : null))
        : null;

    const { nodes, mainline } = buildMainline(parsed, spentSecs);
    const meta: ReviewMeta = {
      white: { name: game.white.name, username: game.white.username, rating: game.white.rating },
      black: { name: game.black.name, username: game.black.username, rating: game.black.rating },
      result: game.result,
      dateLabel: new Date(game.utc * 1000).toLocaleString(locale),
      timeControl: timeControlLabel(game, t),
      gameId: game.id,
    };
    dispatch({ type: "INIT", gen, meta, nodes, mainline });

    // Stored analysis (server DB): hydrate instantly. When the stored combo
    // is weaker than the one selected now, do NOT re-run the engine silently
    // - show the cached result and offer "Analyze with current setting".
    let cancelled = false;
    void (async () => {
      const cached = await fetchAnalysis(game.id);
      if (cancelled || genRef.current !== gen) return;
      const currentRank = comboRank(engineKind, analysisMode);
      if (cached) {
        setOpening(cached.opening ?? null);
        dispatch({ type: "HYDRATE", gen, moves: cached.moves });
        // opened from the stats autopsy: jump to the diagnosed move
        if (initialPly != null) {
          dispatch({ type: "SET_CURSOR", cursor: Math.min(initialPly + 1, nodes.length - 1) });
        }
        if (comboRank(cached.engine, cached.mode) >= currentRank) {
          setUpgradable(null);
          dispatch({ type: "ANALYSIS_FINISHED", gen });
          return;
        }
        setUpgradable({ engine: cached.engine, mode: cached.mode });
        return; // engine waits for the upgrade button
      }
      setOpening(null);
      // Cache the engine assets first: the download is the slow part and it
      // publishes progress in the board overlay while it runs.
      //
      // Own an AbortController for this phase too - the overlay's Cancel button
      // aborts through abortRef, and without it a cancel during the download
      // would still start the analysis once the assets landed.
      const preloadCtrl = new AbortController();
      abortRef.current = preloadCtrl;
      try {
        await prepareEngine(engineKind, threads);
      } catch (e) {
        if (cancelled || genRef.current !== gen || preloadCtrl.signal.aborted) return;
        dispatch({
          type: "ERROR",
          gen,
          message: e instanceof Error ? e.message : t("reviewFailed"),
        });
        return;
      }
      if (cancelled || genRef.current !== gen || preloadCtrl.signal.aborted) return;
      void runAnalysis(gen, engine, parsed);
    })();

    return () => {
      cancelled = true;
      abortRef.current?.abort();
      getEngine(engineKind, threads).stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game, engineKind, threads, analysisMode]);

  /** Run (or re-run) the full analysis; persists the result when done. */
  const runAnalysis = useCallback(
    (gen: number, engine: ReturnType<typeof getEngine>, parsed: ParsedGame) => {
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      // Plain accumulators (NOT React state): onDone fires in the same tick
      // as the final MOVE_CLASSIFIED dispatch, so stateRef.current would
      // still lack the last move's category and it would silently drop out
      // of the stored entry. The stats runner uses the same pattern.
      const positions: (PositionResult | null)[] = [];
      const classified: { delta: number; loss: number; category: Category }[] = [];
      void (async () => {
        try {
          // opening book: classify the game's contiguous in-book prefix
          const idx = await openingIndex();
          const gameOpening = detectOpening(parsed.moves.map((m) => m.san), idx);
          setOpening(gameOpening);
          await analyzeGame(engine, parsed, {
            signal: ctrl.signal,
            movetimeMs: ANALYSIS_MODES[analysisMode].game[engine.variant],
            ratings: { w: game.white.rating, b: game.black.rating },
            openingDepth: gameOpening?.depth,
            cb: {
              onPositionDone: (index, res) => {
                positions[index] = res;
                dispatch({
                  type: "POSITION_DONE",
                  gen,
                  index,
                  score: res.score,
                  bestUci: res.bestUci,
                  bestSan: res.bestSan,
                  pv: res.pv,
                  depth: res.depth,
                  multi: res.multi,
                });
              },
              onMoveClassified: (moveIndex, cls) => {
                classified[moveIndex] = { delta: cls.delta, loss: cls.loss, category: cls.category };
                dispatch({
                  type: "MOVE_CLASSIFIED",
                  gen,
                  moveIndex,
                  loss: cls.loss,
                  delta: cls.delta,
                  category: cls.category,
                });
              },
              onProgress: (done, total) => dispatch({ type: "PROGRESS", gen, done, total }),
              onDone: () => {
                dispatch({ type: "ANALYSIS_FINISHED", gen });
                setUpgradable(null);
                // persist for the game list + instant re-open (best combo wins)
                const st = stateRef.current;
                if (st.gen !== gen) return;
                const moves: CachedMove[] = [];
                st.mainline.slice(1).forEach((nodeIdx, i) => {
                  const n = st.nodes[nodeIdx];
                  const cls = classified[i];
                  const pos = positions[i + 1];
                  if (!n.move || !cls || !pos) return;
                  moves[i] = {
                    san: n.move.san,
                    uci: n.move.uci,
                    color: n.move.color,
                    delta: cls.delta,
                    loss: cls.loss,
                    category: cls.category,
                    bestUci: pos.bestUci,
                    bestSan: pos.bestSan,
                    score: pos.score,
                    multi: pos.multi.map((m) => ({ uci: m.uci, score: m.score, pv: m.pv.slice(0, 16) })),
                  };
                });
                if (moves.length > 0) {
                  // same accuracy formula as the stats runner (complete
                  // classified set - stateRef may lack the last move here)
                  const accs = accuracyFromMoves(
                    parsed.moves.flatMap((m, i) => {
                      const cls = classified[i];
                      return cls ? [{ color: m.color, delta: cls.delta, category: cls.category }] : [];
                    }),
                    { w: game.white.rating, b: game.black.rating },
                  );
                  void putAnalysis(game.id, {
                    v: 2,
                    engine: engineKind,
                    mode: analysisMode,
                    savedAt: Date.now(),
                    whiteAcc: accs.w.value,
                    blackAcc: accs.b.value,
                    opening: gameOpening,
                    moves,
                  }).then(() => {
                    // list labels refresh whether or not the server kept it
                    onAnalysisSaved?.();
                  });
                }
              },
            },
          });
        } catch (e) {
          if (ctrl.signal.aborted) dispatch({ type: "ANALYSIS_FINISHED", gen });
          else
            dispatch({
              type: "ERROR",
              gen,
              message: e instanceof Error ? e.message : "Engine failed.",
            });
        }
      })();
    },
    [game, engineKind, analysisMode, onAnalysisSaved],
  );

  /** User clicked "Analyze with current setting" on a weaker cached game. */
  const upgrade = useCallback(() => {
    const st = stateRef.current;
    let parsed: ParsedGame;
    try {
      parsed = parsePgn(game.pgn);
    } catch {
      return;
    }
    // start over visibly: drop the hydrated (weaker) results so the reveal
    // animation and the eval chart replay with the new analysis; on finish
    // putAnalysis replaces the stored entry (server-side rank guard)
    setUpgradable(null);
    dispatch({ type: "RESET_ANALYSIS", gen: st.gen });
    const engine = getEngine(engineKind, threads);
    // same as the first-run path: make sure the assets are cached (and show
    // progress) before the worker starts. Cancel wins over a late download.
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    void (async () => {
      try {
        await prepareEngine(engineKind, threads);
      } catch (e) {
        if (ctrl.signal.aborted || stateRef.current.gen !== st.gen) return;
        dispatch({
          type: "ERROR",
          gen: st.gen,
          message: e instanceof Error ? e.message : t("reviewFailed"),
        });
        return;
      }
      if (ctrl.signal.aborted || stateRef.current.gen !== st.gen) return;
      void runAnalysis(st.gen, engine, parsed);
    })();
  }, [game, engineKind, threads, runAnalysis, t]);

  // ---- navigation ---------------------------------------------------------
  const nav = useCallback(
    (dir: "first" | "back" | "forward" | "last" | "mainline") => {
      switch (dir) {
        case "first":
          dispatch({ type: "GO_FIRST" });
          break;
        case "back":
          dispatch({ type: "GO_BACK" });
          break;
        case "forward":
          dispatch({ type: "GO_FORWARD" });
          break;
        case "last":
          dispatch({ type: "GO_LAST" });
          break;
        case "mainline":
          dispatch({ type: "GO_MAINLINE" });
          break;
      }
    },
    [],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        nav("back");
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        nav("forward");
      } else if (e.key === "Home") {
        nav("first");
      } else if (e.key === "End") {
        nav("last");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav]);

  const selectMove = useCallback((n: number) => {
    dispatch({ type: "SET_CURSOR", cursor: n });
  }, []);

  const cancelAnalysis = useCallback(() => {
    abortRef.current?.abort();
    getEngine(engineKind, threads).stop();
    dispatch({ type: "ANALYSIS_FINISHED", gen: genRef.current });
  }, [engineKind, threads]);

  // ---- board moves (mainline advance or branch) --------------------------
  const handleMove = useCallback(
    (from: string, to: string, promotion?: string): boolean => {
      const st = stateRef.current;
      const curNodeIdx = st.line[st.cursor];
      if (curNodeIdx == null) return false;
      const curNode = st.nodes[curNodeIdx];
      if (!curNode) return false;
      const uci = from + to + (promotion ?? "");

      // known child (mainline or existing branch) → just navigate
      const child = st.nodes.find((n) => n.parent === curNodeIdx && n.move?.uci === uci);
      if (child) {
        dispatch({
          type: "SET_LINE",
          line: [...st.line.slice(0, st.cursor + 1), child.idx],
          cursor: st.cursor + 1,
        });
        return true;
      }

      // new branch: validate with chess.js, then analyse immediately
      const chess = new Chess(curNode.fen);
      let mv;
      try {
        mv = chess.move({ from, to, promotion });
      } catch {
        return false;
      }
      const fen = chess.fen();
      const gen = st.gen;
      const nodeIdx = st.nodes.length; // BRANCH_START appends exactly one node
      dispatch({
        type: "BRANCH_START",
        parentIdx: curNodeIdx,
        move: { san: mv.san, uci, color: mv.color },
        fen,
      });
      void (async () => {
        try {
          const engine = getEngine(engineKind, threads);
          const res = await engine.analyze(fen, { movetimeMs: ANALYSIS_MODES[analysisMode].branch[engine.variant] }, (info) =>
            dispatch({ type: "BRANCH_INFO", gen, nodeIdx, score: info.score, pv: info.pv, depth: info.depth }),
          );
          dispatch({
            type: "BRANCH_DONE",
            gen,
            nodeIdx,
            score: res.info?.score ?? terminalResult(fen, res.bestMove)?.score ?? null,
            bestUci: res.bestMove,
            bestSan: res.info ? uciToSan(fen, res.bestMove) ?? null : null,
            pv: res.info?.pv ?? [],
            depth: res.info?.depth ?? 0,
            multi: multipvToMultiLines(res.multipv),
          });
        } catch {
          dispatch({ type: "BRANCH_FAIL", gen, nodeIdx });
        }
      })();
      return true;
    },
    [engineKind, threads],
  );

  /**
   * Play the first `count` moves of an engine best line from the current
   * position (clicking a move in TopLines). Moves that already exist as
   * children are just navigated; the rest become a branch analysed right
   * away - same flow (and "back to game" button) as dragging a move.
   */
  const playPv = useCallback(
    (pv: string[], count: number) => {
      const st = stateRef.current;
      let parentIdx = st.line[st.cursor];
      if (parentIdx == null) return;
      let node = st.nodes[parentIdx];
      if (!node) return;

      // consume the prefix that already exists as a chain of children
      const navIdxs: number[] = [];
      for (const uci of pv.slice(0, count)) {
        const child = st.nodes.find((n) => n.parent === parentIdx && n.move?.uci === uci);
        if (!child) break;
        navIdxs.push(child.idx);
        parentIdx = child.idx;
        node = child;
      }
      const remaining = pv.slice(navIdxs.length, count);
      if (!remaining.length) {
        if (navIdxs.length) {
          dispatch({
            type: "SET_LINE",
            line: [...st.line.slice(0, st.cursor + 1), ...navIdxs],
            cursor: st.cursor + navIdxs.length,
          });
        }
        return;
      }

      // validate + collect the new branch moves (chess.js, like the drag)
      const chess = new Chess(node.fen);
      const moves: (NodeMove & { fen: string })[] = [];
      for (const uci of remaining) {
        try {
          const mv = chess.move({
            from: uci.slice(0, 2),
            to: uci.slice(2, 4),
            promotion: uci.slice(4, 5) || undefined,
          });
          moves.push({ san: mv.san, uci, color: mv.color, fen: chess.fen() });
        } catch {
          break; // stop at the first illegal move (stale multipv etc.)
        }
      }
      if (!moves.length) return;

      const gen = st.gen;
      const lastIdx = st.nodes.length + moves.length - 1;
      dispatch({ type: "PV_BRANCH", parentIdx, navIdxs, moves });

      // analyse the final position immediately (identical to drag-branch)
      const fen = moves[moves.length - 1].fen;
      void (async () => {
        try {
          const engine = getEngine(engineKind, threads);
          const res = await engine.analyze(
            fen,
            { movetimeMs: ANALYSIS_MODES[analysisMode].branch[engine.variant] },
            (info) =>
              dispatch({ type: "BRANCH_INFO", gen, nodeIdx: lastIdx, score: info.score, pv: info.pv, depth: info.depth }),
          );
          dispatch({
            type: "BRANCH_DONE",
            gen,
            nodeIdx: lastIdx,
            score: res.info?.score ?? terminalResult(fen, res.bestMove)?.score ?? null,
            bestUci: res.bestMove,
            bestSan: res.info ? uciToSan(fen, res.bestMove) ?? null : null,
            pv: res.info?.pv ?? [],
            depth: res.info?.depth ?? 0,
            multi: multipvToMultiLines(res.multipv),
          });
        } catch {
          dispatch({ type: "BRANCH_FAIL", gen, nodeIdx: lastIdx });
        }
      })();
    },
    [engineKind, threads],
  );

  // board orientation: the side the reviewed player played, optionally flipped
  const orientation: "white" | "black" = useMemo(() => {
    const u = username.trim().toLowerCase();
    const playedBlack = u.length > 0 && game.black.username.toLowerCase() === u;
    const base: "white" | "black" = playedBlack ? "black" : "white";
    return flip ? (base === "white" ? "black" : "white") : base;
  }, [game, username, flip]);

  // ---- derived view state -------------------------------------------------
  const curNodeIdx = state.line[state.cursor];
  const curNode = curNodeIdx != null ? state.nodes[curNodeIdx] : null;

  // click-to-move: pick a piece, dots appear, click a dot to play it
  const click = useClickMove(
    curNode?.fen ?? null,
    (f, t, p) => {
      handleMove(f, t, p);
    },
    boardWrapRef,
  );
  const meta = state.meta;

  if (state.status === "error" || (state.status === "loading" && !curNode)) {
    return (
      <div className="mx-auto mt-16 max-w-lg">
        <Card className="p-8 text-center">
          {state.status === "error" ? (
            <>
              <div className="font-display text-xl tracking-tight text-danger">{t("reviewFailed")}</div>
              <p className="mt-2 text-sm text-ink-mute">{state.error}</p>
              <Button variant="primary" className="mt-6" onClick={onBack}>
                <BackIcon /> {t("backToGamesFull")}
              </Button>
            </>
          ) : (
            <div className="flex items-center justify-center gap-3 py-4 text-ink-mute">
              <Spinner className="h-5 w-5" /> {t("preparing")}
            </div>
          )}
        </Card>
      </div>
    );
  }

  if (!meta || !curNode) return null;

  const stm = sideToMove(curNode.fen);
  const analyzing = state.status === "analyzing";
  const onBranch = state.line.some((idx) => !state.nodes[idx].isMainline);
  const rawArrow = curNode.bestUci ?? curNode.pv[0] ?? null;
  const arrowUci = showArrow && curNode.score && rawArrow && rawArrow !== "0000" ? rawArrow : null;
  const whiteAcc = accuracyFor(state, "w");
  const blackAcc = accuracyFor(state, "b");
  const resultTitle = resultLabel(meta.result, meta.white.name, meta.black.name, t);

  const navBtn =
    "inline-flex h-9 w-9 items-center justify-center rounded-field border border-line bg-surface text-ink-mute transition hover:bg-btn hover:text-ink disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-surface";

  const playerCard = (
    <Card className="p-4">
      <div className="eyebrow mb-3">{t("playersSection")}</div>
      {(["w", "b"] as const).map((c) => {
        const p = c === "w" ? meta.white : meta.black;
        const acc = c === "w" ? whiteAcc : blackAcc;
        return (
          <div key={c} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0 first:pt-0">
            <span
              className="h-3.5 w-3.5 shrink-0 rounded-full border border-line-strong"
              style={{ background: c === "w" ? "var(--board-light)" : "var(--board-dark)" }}
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate text-sm text-ink-soft">
              {p.name}
              {p.rating != null && <span className="text-ink-faint"> ({p.rating})</span>}
            </span>
            <span className="font-mono text-sm text-ink">{acc.value != null ? `${acc.value}%` : "…"}</span>
          </div>
        );
      })}
      <div className="mt-3 border-t border-line pt-3 text-xs text-ink-faint">
        {meta.dateLabel}
        {meta.timeControl && ` · ${meta.timeControl}`}
        {opening && (
          <div className="mt-1 truncate text-ink-mute" title={opening.name}>
            {opening.name} <span className="text-ink-faint">· {opening.eco}</span>
          </div>
        )}
      </div>
    </Card>
  );

  return (
    <div ref={rootRef} className="mx-auto w-full max-w-[1120px]">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="eyebrow">{t("reviewEyebrow")}</div>
          <h1 className="mt-1 truncate font-display text-2xl tracking-tight text-ink lg:text-3xl">{resultTitle}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-faint">
            <span>{meta.dateLabel}</span>
            {meta.timeControl && <span>· {meta.timeControl}</span>}
            {opening && <span className="truncate text-ink-mute">· {opening.name}</span>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {upgradable && (state.progress?.done ?? 0) === 0 && (
            <Button
              variant="primary"
              onClick={upgrade}
              title={t("upgradableTitle", {
                engine: upgradable.engine,
                mode: upgradable.mode,
                curEngine: engineKind,
                curMode: analysisMode,
              })}
            >
              {t("analyzeCurrent")}
            </Button>
          )}
          {analyzing && (state.progress?.done ?? 0) > 0 && (
            <span className="inline-flex items-center gap-2 rounded-full bg-accent-soft px-3 py-1.5 text-xs text-accent-soft-text">
              <Spinner className="h-3 w-3" />
              {t("analyzingProgress", { done: state.progress?.done ?? 0, total: state.progress?.total ?? 0 })}
              <button onClick={cancelAnalysis} className="underline-offset-2 hover:underline">
                {t("cancel")}
              </button>
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="mx-auto w-full min-w-0 max-w-[680px]">
          <div className="flex gap-1.5 lg:gap-2">
            <EvalBar score={curNode.score} sideToMove={stm} flipped={orientation === "black"} />
            <div className="relative min-w-0 flex-1" ref={boardWrapRef}>
              <Chessboard
                options={{
                  position: curNode.fen,
                  showNotation: false,
                  boardOrientation: orientation,
                  animationDurationInMs: 120,
                  pieces: STAUNTY_PIECES,
                  lightSquareStyle: boardLightSquareStyle,
                  darkSquareStyle: boardDarkSquareStyle,
                  squareStyles: click.styles,
                  onPieceDrop: ({ piece, sourceSquare, targetSquare }) => {
                    if (!targetSquare) return false;
                    const promotes =
                      piece.pieceType === "p" && (targetSquare[1] === "8" || targetSquare[1] === "1");
                    return handleMove(sourceSquare, targetSquare, promotes ? "q" : undefined);
                  },
                  arrows: arrowUci
                    ? [
                        {
                          startSquare: arrowUci.slice(0, 2),
                          endSquare: arrowUci.slice(2, 4),
                          color: "rgba(95, 129, 145, 0.58)",
                        },
                      ]
                    : [],
                }}
              />
              <BoardSymbol
                square={curNode?.move ? curNode.move.uci.slice(2, 4) : null}
                category={curNode?.category ?? null}
                orientation={orientation}
                boardWrapRef={boardWrapRef}
              />
              {analyzing && (state.progress?.done ?? 0) === 0 && !upgradable && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-[10px] bg-app/75 backdrop-blur-[2px]">
                  {engineLoad.status === "downloading" ? (
                    <EngineProgress state={engineLoad} className="w-full max-w-xs" />
                  ) : (
                    <>
                      <Spinner className="h-8 w-8 text-accent" />
                      <div className="text-sm text-ink-soft">{t("startingEngine")}</div>
                    </>
                  )}
                  <button
                    onClick={cancelAnalysis}
                    className="text-xs text-ink-faint underline-offset-2 hover:underline"
                  >
                    {t("cancel")}
                  </button>
                </div>
              )}
            </div>
            <div className="hidden w-5 shrink-0 lg:block" aria-hidden />
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <div className="hidden items-center gap-1 lg:flex">
              <button className={navBtn} onClick={() => nav("first")} disabled={state.cursor === 0} title={t("navFirst")}>
                <FirstIcon />
              </button>
              <button className={navBtn} onClick={() => nav("back")} disabled={state.cursor === 0} title={t("navBack")}>
                <PrevIcon />
              </button>
              <button
                className={navBtn}
                onClick={() => nav("forward")}
                disabled={state.cursor >= state.line.length - 1}
                title={t("navForward")}
              >
                <NextIcon />
              </button>
              <button
                className={navBtn}
                onClick={() => nav("last")}
                disabled={state.cursor >= state.line.length - 1}
                title={t("navLast")}
              >
                <LastIcon />
              </button>
            </div>
            <div className="flex items-center gap-1">
              <button className={navBtn} onClick={onFlip} title={t("flipTitle")}>
                <FlipIcon />
              </button>
              <button
                onClick={onToggleArrow}
                title={t("arrowTitle")}
                className={`${navBtn} ${showArrow ? "text-accent" : "text-ink-faint"}`}
              >
                ➤
              </button>
            </div>
            {onBranch && (
              <Button variant="secondary" onClick={() => nav("mainline")} title={t("navMainline")}>
                <BackIcon /> {t("backToGame")}
              </Button>
            )}
            <div className="ml-auto flex items-center gap-2 text-xs">
              {curNode.score && (
                <span className="rounded-full bg-surface px-2.5 py-1 font-mono text-ink ring-1 ring-line">
                  {formatEval(curNode.score, stm)}
                </span>
              )}
              {curNode.achievedDepth != null && (
                <span className="font-mono text-ink-faint">{t("depthLabel", { n: curNode.achievedDepth })}</span>
              )}
              {curNode.thinking && (
                <span className="flex items-center gap-1.5 text-ink-mute">
                  <Spinner className="h-3 w-3" /> {t("thinking")}
                </span>
              )}
            </div>
          </div>

          <MoveStrip state={state} onSelectMove={selectMove} />
          <EvalChart
            nodes={state.line.map((idx) => state.nodes[idx])}
            cursor={state.cursor}
            onSelect={selectMove}
          />
          <p className="mt-2 hidden text-[11px] text-ink-faint lg:block">{t("dragHint")}</p>

          <div className="mt-6 lg:hidden">
            <Segmented<"moves" | "lines" | "info">
              options={[
                { id: "moves", label: t("movesTab") },
                { id: "lines", label: t("linesTab") },
                { id: "info", label: t("infoTab") },
              ]}
              value={mobileTab}
              onChange={setMobileTab}
              label={t("analysisTab")}
            />
            <div className="mt-3">
              {mobileTab === "moves" && <MoveList state={state} onSelectMove={selectMove} />}
              {mobileTab === "lines" && <TopLines fen={curNode.fen} stm={stm} multi={curNode.multi} onPlay={playPv} />}
              {mobileTab === "info" && playerCard}
            </div>
          </div>
        </div>

        <aside className="hidden space-y-4 lg:block">
          <TopLines fen={curNode.fen} stm={stm} multi={curNode.multi} onPlay={playPv} />
          {playerCard}
          <MoveList state={state} onSelectMove={selectMove} />
        </aside>
      </div>
    </div>
  );
}
