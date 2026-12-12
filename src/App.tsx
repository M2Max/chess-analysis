import { useCallback, useEffect, useRef, useState } from "react";
import {
  UnknownPlayerError,
  type Game,
} from "./api/games";
import { DEMO_GAME } from "./api/demo";
import { fetchList, fetchPlayers, type PlayerCard, type PlayerList } from "./api/reviewDb";
import { AppShell, type NavKey } from "./components/AppShell";
import { GameList } from "./components/GameList";
import { PlayersView } from "./components/PlayersView";
import { ReviewView } from "./components/ReviewView";
import { SettingsView } from "./components/SettingsView";
import { StatsView } from "./components/StatsView";
import { PuzzleView } from "./components/PuzzleView";
import { OpeningsView } from "./components/OpeningsView";
import { StudyView } from "./components/StudyView";
import { getEngine, prepareEngine } from "./engine/engine";
import { useEngineLoad } from "./hooks/useEngineLoad";
import { I18nProvider, useI18n, type Lang, type TFn } from "./i18n";
import { clearLegacyUsername, legacyUsername, loadSettings, saveSettings, type Settings } from "./settings";

interface ListData extends PlayerList {
  username: string;
}

type Screen = "today" | "list" | "review" | "stats" | "study" | "openings" | "puzzles" | "settings";

function friendlyError(e: unknown, t: TFn): string {
  if (e instanceof UnknownPlayerError) return t("errorPlayerNotFound");
  const msg = e instanceof Error ? e.message : String(e);
  if (/not found: https:\/\/api\.chess\.com\/pub\/player/i.test(msg)) {
    return t("errorPlayerNotFound");
  }
  if (/data provider/i.test(msg)) {
    return t("errorFeed");
  }
  return msg;
}

export default function App() {
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false,
  );
  const effectiveTheme = settings.theme === "system" ? (systemDark ? "dark" : "light") : settings.theme;

  useEffect(() => {
    if (settings.theme !== "system" || typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, [settings.theme]);

  // colour theme on <html> so index.css variables switch (Fjord light default)
  useEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", effectiveTheme === "dark" ? "#151a1b" : "#f6f4ef");
  }, [effectiveTheme]);

  // keep the html lang attribute in sync with the selected language
  useEffect(() => {
    document.documentElement.lang = settings.lang;
  }, [settings.lang]);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  return (
    <I18nProvider lang={settings.lang}>
      <AppInner settings={settings} updateSettings={updateSettings} resolvedTheme={effectiveTheme} />
    </I18nProvider>
  );
}

function AppInner({
  settings,
  updateSettings,
  resolvedTheme,
}: {
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => void;
  resolvedTheme: "light" | "dark";
}) {
  const { t } = useI18n();
  const engine = useEngineLoad(settings.engine, settings.threads);
  const [screen, setScreen] = useState<Screen>(() =>
    new URLSearchParams(window.location.search).has("demo") ? "review" : "today",
  );
  /** the fetched list lives at App level so it survives screen changes */
  const [list, setList] = useState<ListData | null>(null);
  const [players, setPlayers] = useState<PlayerCard[]>([]);
  const [reviewGame, setReviewGame] = useState<Game | null>(() =>
    new URLSearchParams(window.location.search).has("demo") ? DEMO_GAME : null,
  );
  /** when opened from the stats autopsy: ply to park the cursor on */
  const [reviewPly, setReviewPly] = useState<number | null>(null);
  /** openings study: drilled opening (null = list); lives here for history */
  const [studyOpeningKey, setStudyOpeningKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  /** single-player installs: seeded once into the Players grid, then cleared */
  const [legacy, setLegacy] = useState(() => legacyUsername());

  useEffect(() => {
    // reset on (re)mount: StrictMode runs cleanup in dev, which would
    // otherwise leave the flag false and drop every state update
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // keep the shell's player switcher in sync
  const refreshPlayers = useCallback(() => {
    void fetchPlayers()
      .then((next) => {
        if (!mounted.current) return;
        setPlayers(next);
      })
      .catch(() => {
        /* the Today screen surfaces player errors */
      });
  }, []);

  useEffect(() => {
    refreshPlayers();
  }, [refreshPlayers]);

  const listUsernameRef = useRef<string | null>(null);
  listUsernameRef.current = list?.username ?? null;
  const onPlayersChanged = useCallback((next: PlayerCard[]) => {
    setPlayers(next);
    const current = listUsernameRef.current;
    if (current && !next.some((p) => p.username === current)) {
      setList(null);
      setScreen("today");
    }
  }, []);

  // the review/stats views save analyses behind our back - re-read the list
  // (a fast local DB query, the same-day fetch is never re-run) so the row
  // labels pick up fresh accuracies
  const refreshListMeta = useCallback(() => {
    const u = list?.username;
    if (!u) return;
    void fetchList(u)
      .then((d) => {
        if (mounted.current) setList({ ...d, username: u });
      })
      .catch(() => {
        /* non-fatal: labels refresh on next visit */
      });
  }, [list?.username]);

  // warm the selected engine early: cache its assets (with progress) and boot
  // the worker, so the first review does not wait for a 7-108 MB download
  useEffect(() => {
    void prepareEngine(settings.engine, settings.threads)
      .then(() => getEngine(settings.engine, settings.threads).ensureReady())
      .catch(() => {
        /* the review screen surfaces engine errors */
      });
  }, [settings.engine, settings.threads]);

  const openGame = useCallback((game: Game, ply?: number) => {
    setReviewPly(ply ?? null);
    setReviewGame(game);
    setScreen("review");
    setError(null);
  }, []);

  /**
   * Fetch the last-30-days list from the server (which applies the same-day
   * rule itself and only calls the API when stale) and show the list screen
   * (or `opts.screen` when the caller wants to stay on e.g. the stats view).
   * `useCache: false` forces a fresh retrieval.
   */
  const retrieve = useCallback(
    async (username: string, opts: { useCache?: boolean; screen?: Screen } = {}) => {
      const u = username.trim();
      if (!u || busy) return;
      const target: Screen = opts.screen ?? "list";

      if (opts.useCache !== false && list?.username === u && list.fetchedAt != null) {
        setScreen(target);
        return;
      }

      setList({ username: u, fetchedAt: null, truncated: false, fromUtc: null, toUtc: null, games: [] });
      setScreen(target);
      setBusy(true);
      setError(null);
      try {
        const data = await fetchList(u, opts.useCache === false);
        if (!mounted.current) return;
        setList({ ...data, username: u });
      } catch (e) {
        if (!mounted.current) return;
        setList(null);
        setScreen("today");
        setError(friendlyError(e, t));
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [busy, list, t],
  );

  const refreshList = useCallback(() => {
    if (list) void retrieve(list.username, { useCache: false });
  }, [list, retrieve]);

  const toReview = useCallback(
    (game: Game) => {
      openGame(game);
    },
    [openGame],
  );

  // --- browser history -----------------------------------------------------
  // The "location" is derived from state: screen + active player + reviewed
  // game. Programmatic navigation changes the key -> the effect pushes a
  // history entry; the back button fires popstate and we restore state to
  // match the popped key (expectKey makes the push effect skip that round
  // trip so back never pushes forward again).
  const lastKeyRef = useRef<string | null>(null);
  const expectKeyRef = useRef("");
  const locKey =
    screen === "review"
      ? `review||${reviewGame?.id ?? ""}`
      : screen === "list"
        ? `list|${list?.username ?? ""}|`
        : screen === "stats"
          ? `stats|${list?.username ?? ""}|`
          : screen === "study"
            ? `study|${list?.username ?? ""}|`
            : screen === "puzzles"
              ? `puzzles|${list?.username ?? ""}|`
              : screen === "openings"
                ? `openings|${list?.username ?? ""}|${studyOpeningKey ?? ""}`
                : screen === "settings"
                  ? "settings||"
                  : "today||";

  useEffect(() => {
    if (lastKeyRef.current == null) {
      lastKeyRef.current = locKey;
      window.history.replaceState({ k: locKey }, "");
      return;
    }
    if (locKey === lastKeyRef.current) return;
    lastKeyRef.current = locKey;
    if (locKey === expectKeyRef.current) {
      expectKeyRef.current = ""; // arrived here via the back/forward button
      return;
    }
    window.history.pushState({ k: locKey }, "");
  }, [locKey]);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const k: string = (e.state as { k?: string } | null)?.k ?? "today||";
      expectKeyRef.current = k;
      const [scr, uname, gid] = k.split("|");
      if (scr === "review" && gid) {
        const g =
          gid === DEMO_GAME.id ? DEMO_GAME : list?.games.find((x) => x.id === gid);
        if (g) {
          setReviewGame(g);
          setReviewPly(null);
          setScreen("review");
        } else {
          // the game is not in the current list anymore: closest anchor
          setScreen("today");
        }
      } else if (scr === "list" && uname) {
        if (list?.username === uname) setScreen("list");
        else void retrieve(uname); // sets list+screen; key matches, no push
      } else if (scr === "stats" && uname && list?.username === uname) {
        setScreen("stats");
      } else if (scr === "study") {
        setScreen("study");
      } else if (scr === "puzzles") {
        setScreen("puzzles");
      } else if (scr === "openings") {
        setStudyOpeningKey(gid || null);
        setScreen("openings");
      } else if (scr === "settings") {
        setScreen("settings");
      } else {
        setScreen("today");
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [list, retrieve]);

  const nav: NavKey =
    screen === "list"
      ? "games"
      : screen === "stats"
        ? "progress"
        : screen === "study" || screen === "openings" || screen === "puzzles"
          ? "study"
          : screen === "settings"
            ? "settings"
            : "today";

  const go = useCallback(
    (key: NavKey) => {
      setError(null);
      if (key === "today") setScreen("today");
      else if (key === "games") setScreen(list ? "list" : "today");
      else if (key === "study") setScreen("study");
      else if (key === "progress") setScreen(list ? "stats" : "today");
      else setScreen("settings");
    },
    [list],
  );

  const selectPlayer = useCallback(
    (u: string) => {
      void retrieve(u, { screen: "list" });
    },
    [retrieve],
  );

  const recent =
    list && list.games.length > 0
      ? { username: list.username, game: list.games[0] }
      : null;

  const focus = screen === "review";

  const content = (
    <>
      {error && (
        <div className="mb-5 rounded-card border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
          {error}
        </div>
      )}

      {screen === "today" && (
        <PlayersView
          legacyUsername={legacy}
          onOpen={(u) => void retrieve(u)}
          onLegacySeeded={() => {
            clearLegacyUsername();
            setLegacy("");
          }}
          onPlayersChanged={onPlayersChanged}
          recent={recent}
          onContinue={toReview}
          onDemo={() => openGame(DEMO_GAME)}
        />
      )}

      {screen === "settings" && (
        <SettingsView
          settings={settings}
          onChange={updateSettings}
          onDemo={() => openGame(DEMO_GAME)}
        />
      )}

      {screen === "list" && list && (
        <GameList
          username={list.username}
          games={list.games}
          truncated={list.truncated}
          busy={busy}
          fetchedAt={list.fetchedAt}
          onSelect={openGame}
          onRefresh={refreshList}
        />
      )}

      {screen === "study" && (
        <StudyView
          username={list?.username ?? ""}
          onOpenOpenings={() => setScreen("openings")}
          onOpenPuzzles={() => setScreen("puzzles")}
          onGoPlayers={() => setScreen("today")}
        />
      )}

      {screen === "stats" &&
        (list && list.fetchedAt != null ? (
          <StatsView
            games={list.games}
            username={list.username}
            onBack={() => setScreen("list")}
            onOpenGame={openGame}
          />
        ) : (
          <div className="mx-auto mt-16 max-w-lg text-center">
            <div className="rounded-card border border-line bg-card p-8">
              <p className="mb-4 text-sm text-ink-mute">{t("statsNeedUsername")}</p>
              <button
                onClick={() => setScreen("today")}
                className="rounded-field bg-accent-strong px-4 py-2 text-sm font-medium text-on-accent transition hover:bg-accent-strong-hover"
              >
                {t("goPlayers")}
              </button>
            </div>
          </div>
        ))}

      {screen === "openings" && (
        <OpeningsView
          username={list?.username ?? ""}
          selectedKey={studyOpeningKey}
          onSelect={(k) => setStudyOpeningKey(k)}
          onExit={() => setScreen("study")}
        />
      )}

      {screen === "puzzles" && (
        <PuzzleView
          username={list?.username ?? ""}
          games={list?.games ?? []}
          engineKind={settings.engine}
          threads={settings.threads}
          onOpenGame={openGame}
          onGoPlayers={() => setScreen("today")}
        />
      )}

      {screen === "review" && reviewGame && (
        <ReviewView
          key={`${reviewGame.id}:${reviewPly ?? "n"}`}
          game={reviewGame}
          initialPly={reviewPly ?? undefined}
          engineKind={settings.engine}
          threads={settings.threads}
          analysisMode={settings.analysis}
          username={list?.username ?? ""}
          flip={settings.flip}
          onFlip={() => updateSettings({ flip: !settings.flip })}
          showArrow={settings.showArrow}
          onToggleArrow={() => updateSettings({ showArrow: !settings.showArrow })}
          onBack={() => setScreen(list ? "list" : "today")}
          onAnalysisSaved={refreshListMeta}
        />
      )}
    </>
  );

  return (
    <AppShell
      nav={nav}
      onNav={go}
      players={players}
      player={list?.username ?? null}
      onSelectPlayer={selectPlayer}
      settings={settings}
      resolvedTheme={resolvedTheme}
      onToggleTheme={() => updateSettings({ theme: resolvedTheme === "dark" ? "light" : "dark" })}
      onLangChange={(lang: Lang) => updateSettings({ lang })}
      engine={engine}
      focus={focus}
      onBack={() => setScreen(list ? "list" : "today")}
    >
      {content}
    </AppShell>
  );
}
