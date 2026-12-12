import { useEffect, useRef, useState } from "react";
import type { Game } from "../api/games";
import type { AnalysisMeta } from "../api/reviewDb";
import { hasString, useI18n, type StrKey, type TFn } from "../i18n";
import { Spinner } from "./Spinner";
import { Button, Card, IconButton, PageHeader, Segmented } from "./ui";
import {
  ChevronRightIcon,
  CalendarIcon,
  GamesIcon,
  ResetIcon,
  SortAscIcon,
  SortDescIcon,
} from "./icons";

interface Props {
  username: string;
  /** each game carries its best analysis meta (server-decorated) */
  games: (Game & { analysis: AnalysisMeta | null })[];
  truncated: boolean;
  busy: boolean;
  /** when the list was fetched (null = fetching now) */
  fetchedAt: number | null;
  onSelect: (game: Game) => void;
  onRefresh: () => void;
  onBack?: () => void;
}

/**
 * The API's `time_control` is "180" (fixed seconds), "3+2" (min+sec),
 * "casual" or "correspondence". The class comes from the API's `time_class`,
 * derived from the seconds only as a fallback.
 */
export function timeControlLabel(g: { timeControl: string; timeClass?: string }, t: TFn): string {
  const tc = g.timeControl;
  if (!tc || tc === "casual") return t("tcCasual");
  if (tc === "correspondence") return t("tcCorrespondence");
  const cls = g.timeClass
    ? hasString(`tc${g.timeClass.charAt(0).toUpperCase()}${g.timeClass.slice(1)}`)
      ? t(`tc${g.timeClass.charAt(0).toUpperCase()}${g.timeClass.slice(1)}` as StrKey)
      : g.timeClass.charAt(0).toUpperCase() + g.timeClass.slice(1)
    : null;
  const m = tc.match(/^(\d+)(?:\+(\d+))?$/);
  let ctrl: string;
  if (m) {
    if (m[2] == null) {
      const secs = Number(m[1]);
      ctrl = secs % 60 === 0 ? `${secs / 60} ${t("tcMin")}` : `${secs} s`;
    } else {
      ctrl = `${m[1]}+${m[2]}`;
    }
  } else {
    ctrl = tc;
  }
  if (!cls) {
    const secs = m ? (m[2] == null ? Number(m[1]) : Number(m[1]) * 60) : 0;
    const derived = !secs
      ? null
      : secs <= 30
        ? t("tcBullet")
        : secs <= 180
          ? t("tcBlitz")
          : secs <= 1800
            ? t("tcRapid")
            : t("tcClassical");
    return `${derived} ${ctrl}`;
  }
  return `${cls} ${ctrl}`;
}

function resultBadge(game: Game, youWhite: boolean, t: TFn): { text: string; cls: string; dot: string } {
  const win = youWhite ? "1-0" : "0-1";
  const loss = youWhite ? "0-1" : "1-0";
  if (game.result === win) return { text: t("won"), cls: "text-accent-soft-text", dot: "bg-accent" };
  if (game.result === loss) return { text: t("lost"), cls: "text-danger", dot: "bg-danger" };
  if (game.result === "1/2-1/2") return { text: t("draw"), cls: "text-ink-mute", dot: "bg-line-strong" };
  return { text: "-", cls: "text-ink-faint", dot: "bg-line" };
}

/** Tab ids: everything, the three online time classes, and long games. */
export type GameTab = "all" | "bullet" | "blitz" | "rapid" | "long";

export const GAME_TABS: { id: GameTab; key: StrKey }[] = [
  { id: "all", key: "tabAll" },
  { id: "bullet", key: "tabBullet" },
  { id: "blitz", key: "tabBlitz" },
  { id: "rapid", key: "tabRapid" },
  { id: "long", key: "tabLong" },
];

/**
 * Normalise a game into a tab. "Long" = classical + correspondence; casual
 * games only appear in "All". Falls back to deriving the class from the time
 * control when the API `time_class` is missing.
 */
export function timeClassOf(g: { timeControl: string; timeClass?: string }): GameTab | "other" {
  const tc = (g.timeClass ?? "").toLowerCase();
  if (tc === "bullet") return "bullet";
  if (tc === "blitz") return "blitz";
  if (tc === "rapid") return "rapid";
  if (tc === "classical" || tc === "correspondence") return "long";
  if (tc) return "other";
  const m = g.timeControl.match(/^(\d+)(?:\+(\d+))?$/);
  if (!m) return "other";
  const secs = m[2] == null ? Number(m[1]) : Number(m[1]) * 60;
  if (secs <= 60) return "bullet";
  if (secs <= 300) return "blitz";
  if (secs <= 1800) return "rapid";
  return "long";
}

export interface TimeRange {
  /** inclusive bounds, unix seconds */
  from: number;
  to: number;
}

/**
 * Pure list filter: tab + inclusive time range + sort direction.
 * `sortAsc` false = newest first (the default).
 */
export function filterGames<T extends Game>(games: T[], tab: GameTab, range: TimeRange | null, sortAsc: boolean): T[] {
  const out = games.filter((g) => {
    if (tab !== "all" && timeClassOf(g) !== tab) return false;
    if (range && (g.utc < range.from || g.utc > range.to)) return false;
    return true;
  });
  out.sort((a, b) => (sortAsc ? a.utc - b.utc : b.utc - a.utc));
  return out;
}

export function GameList({ username, games, truncated, busy, fetchedAt, onSelect, onRefresh }: Props) {
  const { t, locale } = useI18n();
  // the public index can lag behind by hours: flag it when the newest game in
  // the list looks old, so a no-op refresh doesn't look broken
  const newestUtc = games.length > 0 ? games[0].utc : null;
  const indexStale = newestUtc != null && Date.now() - newestUtc * 1000 > 12 * 3600 * 1000;

  // ---- tabs / sort / time-range (apply to every tab) --------------------
  const [tab, setTab] = useState<GameTab>("all");
  const [sortAsc, setSortAsc] = useState(false); // default: newest first
  const [rangeIso, setRangeIso] = useState<{ from: string; to: string } | null>(null);
  const [rangeOpen, setRangeOpen] = useState(false);
  const rangePopRef = useRef<HTMLDivElement>(null);

  // extremes = youngest / oldest retrieved game (local calendar dates)
  const iso = (ts: number) => {
    const d = new Date(ts * 1000); // utc is unix seconds
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const minIso = games.length ? iso(Math.min(...games.map((g) => g.utc))) : null;
  const maxIso = games.length ? iso(Math.max(...games.map((g) => g.utc))) : null;

  // (re)initialise the range whenever a new list is fetched
  useEffect(() => {
    setRangeIso(minIso && maxIso ? { from: minIso, to: maxIso } : null);
    setRangeOpen(false);
  }, [minIso, maxIso]);

  // close the popover on outside click
  useEffect(() => {
    if (!rangeOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!rangePopRef.current?.contains(e.target as Node)) setRangeOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [rangeOpen]);

  const dayStart = (s: string) => new Date(`${s}T00:00:00`).getTime() / 1000;
  const dayEnd = (s: string) => new Date(`${s}T23:59:59.999`).getTime() / 1000;
  const range: TimeRange | null =
    rangeIso && minIso && maxIso && (rangeIso.from !== minIso || rangeIso.to !== maxIso)
      ? { from: dayStart(rangeIso.from), to: dayEnd(rangeIso.to) }
      : null;
  const rangeActive = range != null;
  const shown = filterGames(games, tab, range, sortAsc);
  const filtered = shown.length !== games.length;

  const inputCls =
    "mt-1 w-full rounded-field border border-line-strong bg-surface px-2.5 py-1.5 text-sm text-ink outline-none focus:border-accent";

  return (
    <div className="mx-auto w-full max-w-5xl">
      <PageHeader
        eyebrow={t("gamesEyebrow")}
        title={t("gamesTitle")}
        subtitle={t("gamesSubtitle", { username })}
        actions={
          <>
            {fetchedAt != null && (
              <span className="text-xs text-ink-faint">
                {t("fetchedAt", {
                  time: new Date(fetchedAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }),
                })}
              </span>
            )}
            <Button variant="secondary" onClick={onRefresh} disabled={busy}>
              {busy && <Spinner className="h-3.5 w-3.5" />}
              {busy ? t("refreshing") : t("refresh")}
            </Button>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Segmented<GameTab>
          options={GAME_TABS.map((tb) => ({ id: tb.id, label: t(tb.key) }))}
          value={tab}
          onChange={setTab}
          label={t("gamesTitle")}
        />
        <div className="ml-auto flex items-center gap-1.5">
          <span className="hidden text-xs text-ink-faint sm:inline">
            {filtered ? t("gamesCount", { shown: shown.length, total: games.length }) : t("gamesCountAll", { total: games.length })}
          </span>
          <IconButton label={t(sortAsc ? "sortOldest" : "sortNewest")} onClick={() => setSortAsc((v) => !v)}>
            {sortAsc ? <SortAscIcon size={17} /> : <SortDescIcon size={17} />}
          </IconButton>
          <div className="relative" ref={rangePopRef}>
            <IconButton
              label={t("rangeTitle")}
              onClick={() => setRangeOpen((v) => !v)}
              className={rangeActive ? "text-accent" : ""}
            >
              <CalendarIcon size={17} />
            </IconButton>
            {rangeOpen && rangeIso && (
              <div className="absolute right-0 top-full z-20 mt-2 w-64 space-y-3 rounded-card border border-line bg-card-solid p-4 shadow-xl">
                <label className="block text-xs text-ink-mute">
                  {t("from")}
                  <input
                    type="date"
                    min={minIso ?? undefined}
                    max={rangeIso.to}
                    value={rangeIso.from}
                    onChange={(e) => e.target.value && setRangeIso({ ...rangeIso, from: e.target.value })}
                    className={inputCls}
                  />
                </label>
                <label className="block text-xs text-ink-mute">
                  {t("to")}
                  <input
                    type="date"
                    min={rangeIso.from}
                    max={maxIso ?? undefined}
                    value={rangeIso.to}
                    onChange={(e) => e.target.value && setRangeIso({ ...rangeIso, to: e.target.value })}
                    className={inputCls}
                  />
                </label>
                <p className="text-[11px] leading-relaxed text-ink-faint">{t("rangeNote")}</p>
                {rangeActive && (
                  <Button
                    variant="ghost"
                    className="w-full"
                    onClick={() => minIso && maxIso && setRangeIso({ from: minIso, to: maxIso })}
                  >
                    <ResetIcon size={14} /> {t("reset")}
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {truncated && (
        <div className="mb-3 rounded-card border border-line-strong bg-surface px-4 py-2.5 text-xs text-ink-mute">
          {t("truncatedWarning")}
        </div>
      )}
      {indexStale && (
        <div className="mb-3 rounded-card border border-line-strong bg-surface px-4 py-2.5 text-xs text-ink-mute">
          {t("staleWarning")}
        </div>
      )}

      {busy && (
        <div className="mb-3 flex items-center gap-2 rounded-card border border-line bg-surface px-4 py-2.5 text-sm text-ink-mute">
          <Spinner className="h-4 w-4" /> {t("fetchingGames")}
        </div>
      )}

      {fetchedAt != null && shown.length === 0 && (
        <Card className="px-6 py-12 text-center">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-accent-soft text-accent">
            <GamesIcon size={20} />
          </div>
          <p className="text-sm text-ink-mute">
            {games.length === 0 ? t("noGames", { username }) : t("noGamesFiltered")}
          </p>
        </Card>
      )}

      {shown.length > 0 && (
        <Card className="overflow-hidden">
          <ul>
            {shown.map((game) => {
              const youWhite = game.white.username.toLowerCase() === username.toLowerCase();
              const badge = resultBadge(game, youWhite, t);
              const a = game.analysis;
              const acc = a ? (youWhite ? a.whiteAcc : a.blackAcc) : null;
              return (
                <li key={game.id} className="border-b border-line last:border-b-0">
                  <button
                    onClick={() => onSelect(game)}
                    className="group flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-btn/60 sm:px-5"
                  >
                    <span className={`h-8 w-1 shrink-0 rounded-full ${badge.dot}`} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className={`text-xs font-semibold ${badge.cls}`}>{badge.text}</span>
                        <span className="truncate text-sm font-medium text-ink">
                          {youWhite ? game.black.username : game.white.username}
                        </span>
                        <span className="text-xs text-ink-faint">
                          {youWhite ? t("whiteColor") : t("blackColor")} · {timeControlLabel(game, t)}
                        </span>
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-faint">
                        <span>
                          {new Date(game.utc * 1000).toLocaleDateString(locale, {
                            day: "2-digit",
                            month: "short",
                            year: "numeric",
                          })}
                        </span>
                        {a?.opening?.name && <span className="truncate text-ink-mute">{a.opening.name}</span>}
                      </span>
                    </span>
                    <span className="hidden shrink-0 text-right sm:block">
                      {acc != null ? (
                        <>
                          <span className="block font-mono text-sm text-ink-soft">{acc}%</span>
                          <span className="block text-[10px] uppercase tracking-wider text-ink-faint">{t("accuracy")}</span>
                        </>
                      ) : (
                        <span className="rounded-full bg-btn px-2 py-1 text-[10px] text-ink-faint">{t("notAnalyzed")}</span>
                      )}
                    </span>
                    {a && (
                      <span
                        className="hidden shrink-0 rounded-full bg-accent-soft px-2 py-1 text-[10px] font-medium text-accent-soft-text md:block"
                        title={t("cachedTitle", { engine: a.engine, mode: a.mode })}
                      >
                        {t("cachedShort")}
                      </span>
                    )}
                    <ChevronRightIcon size={17} className="shrink-0 text-ink-faint transition group-hover:text-accent" />
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
