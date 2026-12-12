/**
 * Today / Players - the home screen. A calm overview above the tracked
 * players: continue the latest review, then a readable list of accounts.
 * Players are added/removed here; cards open the game list.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Game } from "../api/games";
import {
  PlayerNotFoundError,
  addPlayer,
  fetchPlayers,
  removePlayer,
  type AnalysisMeta,
  type PlayerCard,
} from "../api/reviewDb";
import { useI18n } from "../i18n";
import { Spinner } from "./Spinner";
import { Button, Card, EmptyState, PageHeader } from "./ui";
import { ChevronRightIcon, PlusIcon, TodayIcon } from "./icons";

// ---- pure helpers (unit-tested) --------------------------------------------

/**
 * Up to two letters for the monogram avatar: word initials when the name
 * has words ("Mr. Bean" → MB), first two letters for a single word.
 */
export function monogram(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/** Deterministic hue (0-359) from a username, so each avatar has its own tone. */
export function hueOf(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return h;
}

/** Coarse relative time for "last played", locale-aware, e.g. "3 hours ago". */
export function relativeSince(utcSeconds: number, now: number, locale: string): string {
  const diffSec = Math.round((utcSeconds * 1000 - now) / 1000); // negative = past
  const abs = Math.abs(diffSec);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (abs < 60) return rtf.format(0, "second");
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), "minute");
  if (abs < 86_400) return rtf.format(Math.round(diffSec / 3600), "hour");
  if (abs < 604_800) return rtf.format(Math.round(diffSec / 86_400), "day");
  if (abs < 2_592_000) return rtf.format(Math.round(diffSec / 604_800), "week");
  return rtf.format(Math.round(diffSec / 2_592_000), "month");
}

/** Most recent activity first; never-played (null) last, then alphabetical. */
export function sortPlayers(cards: PlayerCard[]): PlayerCard[] {
  return [...cards].sort((a, b) => {
    if (a.lastGameUtc !== b.lastGameUtc) {
      if (a.lastGameUtc == null) return 1;
      if (b.lastGameUtc == null) return -1;
      return b.lastGameUtc - a.lastGameUtc;
    }
    return a.username.localeCompare(b.username);
  });
}

// ---- component -------------------------------------------------------------

interface Props {
  /** open this player's game list */
  onOpen: (username: string) => void;
  /** legacy single-username install: seed it as a tracked player once */
  legacyUsername?: string;
  /** called after a successful legacy seed (clears it from storage) */
  onLegacySeeded?: () => void;
  /** latest game for the currently selected player, if any */
  recent?: { username: string; game: Game & { analysis: AnalysisMeta | null } } | null;
  /** open the latest review */
  onContinue?: (game: Game) => void;
  onDemo?: () => void;
  /** keep the shell's player selector in sync */
  onPlayersChanged?: (players: PlayerCard[]) => void;
}

export function PlayersView({
  onOpen,
  legacyUsername,
  onLegacySeeded,
  recent,
  onContinue,
  onDemo,
  onPlayersChanged,
}: Props) {
  const { t, locale } = useI18n();
  const [players, setPlayers] = useState<PlayerCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<PlayerCard | null>(null);
  const loadedLegacy = useRef(false);

  const notify = useCallback(
    (list: PlayerCard[]) => {
      onPlayersChanged?.(list);
    },
    [onPlayersChanged],
  );

  const load = useCallback(
    async (refresh: boolean) => {
      setError(null);
      if (refresh) setRefreshing(true);
      try {
        const list = await fetchPlayers(false);
        setPlayers(list);
        notify(list);
        if (refresh) {
          // ratings top-up server-side, then per-player game archives so
          // "last played" is truly current (sequential: polite to the API)
          for (const p of list) {
            try {
              await fetch(`/api/db/players/${encodeURIComponent(p.username)}/games?refresh=1`);
            } catch {
              /* one failure must not stop the rest */
            }
          }
          const fresh = await fetchPlayers(true);
          setPlayers(fresh);
          notify(fresh);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setRefreshing(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    void load(true);
  }, [load]);

  // one-shot migration: a username configured the old way becomes the first
  // tracked player (silently - if the account vanished, ignore)
  useEffect(() => {
    const legacy = legacyUsername?.trim();
    if (!legacy || loadedLegacy.current || players == null || players.length > 0) return;
    loadedLegacy.current = true;
    void addPlayer(legacy)
      .then(() => {
        onLegacySeeded?.();
        return load(false);
      })
      .catch(() => {});
  }, [players, legacyUsername, load, onLegacySeeded]);

  const sorted = useMemo(() => (players ? sortPlayers(players) : null), [players]);
  const now = Date.now();

  return (
    <div className="mx-auto w-full max-w-6xl">
      <PageHeader
        eyebrow={t("todayEyebrow")}
        title={t("todayTitle")}
        subtitle={t("todaySubtitle")}
        actions={
          <Button
            variant="secondary"
            onClick={() => void load(true)}
            disabled={refreshing}
          >
            {refreshing && <Spinner className="h-3.5 w-3.5" />}
            {refreshing ? t("refreshing") : t("refresh")}
          </Button>
        }
      />

      {error && (
        <div className="mb-5 rounded-card border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
          {error}
        </div>
      )}

      {recent && onContinue && (
        <Card className="mb-6 overflow-hidden">
          <div className="flex flex-col gap-5 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
            <div className="flex min-w-0 items-center gap-4">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
                <TodayIcon size={24} />
              </div>
              <div className="min-w-0">
                <div className="eyebrow">{t("continueReview")}</div>
                <div className="mt-1 truncate font-display text-2xl tracking-tight text-ink">
                  {recent.game.white.name} <span className="text-ink-faint">vs</span> {recent.game.black.name}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-mute">
                  <span className="font-mono">{recent.game.result}</span>
                  {recent.game.analysis?.opening?.name && <span>· {recent.game.analysis.opening.name}</span>}
                  {recent.game.analysis && (
                    <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10px] text-accent-soft-text">
                      {t("cachedShort")} · {recent.game.analysis.engine} · {recent.game.analysis.mode}
                    </span>
                  )}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button variant="secondary" onClick={() => onOpen(recent.username)}>
                {t("viewAllGames")}
              </Button>
              <Button variant="primary" onClick={() => onContinue(recent.game)}>
                {t("continueReview")} <ChevronRightIcon size={15} />
              </Button>
            </div>
          </div>
        </Card>
      )}

      {sorted == null ? (
        <Card className="flex items-center gap-3 p-8 text-ink-mute">
          <Spinner className="h-5 w-5" /> {t("playersLoading")}
        </Card>
      ) : sorted.length === 0 ? (
        <EmptyState
          icon={<TodayIcon size={28} />}
          title={t("todayTitle")}
          body={t("noPlayersToday")}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="primary" onClick={() => setAddOpen(true)}>
                <PlusIcon size={16} /> {t("addPlayer")}
              </Button>
              {onDemo && (
                <Button variant="secondary" onClick={onDemo}>
                  {t("tryDemo")}
                </Button>
              )}
            </div>
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <div>
              <h2 className="text-sm font-semibold text-ink">{t("playersSection")}</h2>
              <p className="mt-0.5 text-xs text-ink-faint">
                {t("playersSubtitle")}
              </p>
            </div>
            <Button variant="ghost" onClick={() => setAddOpen(true)}>
              <PlusIcon size={15} /> <span className="hidden sm:inline">{t("addPlayer")}</span>
            </Button>
          </div>

          <ul data-testid="players-grid">
            {sorted.map((p) => (
              <PlayerRow
                key={p.username}
                player={p}
                now={now}
                locale={locale}
                onOpen={() => onOpen(p.username)}
                onRemove={() => setRemoveTarget(p)}
              />
            ))}
          </ul>
        </Card>
      )}

      {addOpen && (
        <AddPlayerModal
          onClose={() => setAddOpen(false)}
          onAdded={() => {
            setAddOpen(false);
            void load(false);
          }}
        />
      )}

      {removeTarget && (
        <RemovePlayerModal
          player={removeTarget}
          onClose={() => setRemoveTarget(null)}
          onRemoved={() => {
            setRemoveTarget(null);
            setPlayers((prev) => {
              const next = prev ? prev.filter((p) => p.username !== removeTarget.username) : prev;
              if (next) notify(next);
              return next;
            });
          }}
        />
      )}
    </div>
  );
}

// ---- player row ------------------------------------------------------------

function PlayerRow({
  player: p,
  now,
  locale,
  onOpen,
  onRemove,
}: {
  player: PlayerCard;
  now: number;
  locale: string;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const hue = hueOf(p.username);
  const lastPlayed =
    p.lastGameUtc != null ? relativeSince(p.lastGameUtc, now, locale) : t("lastPlayedNever");
  const rating = (v: number | undefined) => (v != null ? String(v) : "–");

  return (
    <li className="group border-b border-line last:border-b-0">
      <div className="flex items-center gap-3 px-4 py-4 transition hover:bg-btn/60 sm:px-5">
        <button onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
          <span
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white/95"
            style={{ backgroundColor: `hsl(${hue} 24% 42%)` }}
            aria-hidden
          >
            {monogram(p.username)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              {p.title && (
                <span className="rounded-full bg-warn px-1.5 py-0.5 text-[9px] font-semibold text-warn-text">
                  {p.title}
                </span>
              )}
              <span className="truncate text-sm font-semibold text-ink">{p.username}</span>
              <span className="hidden text-xs text-ink-faint sm:inline">· {lastPlayed}</span>
            </span>
            <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-mute">
              <span className="sm:hidden">{lastPlayed}</span>
              <span>
                {t("playerGamesCount", { n: p.games })}
                {p.analyzed > 0 && ` · ${t("playerAnalyzedCount", { n: p.analyzed })}`}
              </span>
            </span>
          </span>

          <span className="hidden items-center gap-4 text-right text-xs sm:flex">
            {(
              [
                ["Blitz", rating(p.ratings.blitz)],
                ["Rapid", rating(p.ratings.rapid)],
                ["Classical", rating(p.ratings.classical)],
                ["Puzzles", rating(p.ratings.puzzles)],
              ] as const
            ).map(([label, value]) => (
              <span key={label} className="w-14">
                <span className="block text-[9px] uppercase tracking-wider text-ink-faint">{label}</span>
                <span className="block font-mono text-sm text-ink-soft">{value}</span>
              </span>
            ))}
          </span>
          <ChevronRightIcon size={17} className="shrink-0 text-ink-faint transition group-hover:text-accent" />
        </button>

        <button
          onClick={onRemove}
          aria-label={t("removePlayer")}
          title={t("removePlayer")}
          className="rounded-field p-1.5 text-ink-faint opacity-100 transition hover:bg-danger-soft hover:text-danger focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M3 6h18" />
            <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
            <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
            <path d="M10 11v6M14 11v6" />
          </svg>
        </button>
      </div>
    </li>
  );
}

// ---- modals ----------------------------------------------------------------

function ModalShell({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-card border border-line bg-card-solid p-6 shadow-2xl">
        {children}
      </div>
    </div>
  );
}

function AddPlayerModal({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);

  const submit = async () => {
    const u = value.trim().replace(/^@/, "");
    if (!u || busy) return;
    setBusy(true);
    setError(null);
    try {
      await addPlayer(u);
      onAdded();
    } catch (e) {
      setError(
        e instanceof PlayerNotFoundError
          ? t("errorPlayerNotFound")
          : e instanceof Error && e.message === "invalid-username"
            ? t("errorInvalidUsername")
            : e instanceof Error
              ? e.message
              : String(e),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell onClose={onClose}>
      <h3 className="font-display text-xl tracking-tight text-ink">{t("addPlayerTitle")}</h3>
      <p className="mb-4 mt-1 text-xs text-ink-faint">{t("addPlayerHint")}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={t("usernamePlaceholder")}
          autoComplete="off"
          spellCheck={false}
          maxLength={25}
          className="w-full rounded-field border border-line-strong bg-surface px-3 py-2 text-sm text-ink outline-none transition focus:border-accent"
        />
        {error && <p className="mt-2 text-xs text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
          <Button variant="primary" type="submit" disabled={busy || value.trim().length === 0}>
            {busy && <Spinner className="h-3.5 w-3.5" />}
            {t("addPlayerBtn")}
          </Button>
        </div>
      </form>
    </ModalShell>
  );
}

function RemovePlayerModal({
  player,
  onClose,
  onRemoved,
}: {
  player: PlayerCard;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await removePlayer(player.username);
      onRemoved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <ModalShell onClose={onClose}>
      <h3 className="font-display text-xl tracking-tight text-danger">{t("removePlayerTitle")}</h3>
      <p className="mt-2 text-sm text-ink-soft">
        {t("removeConfirmBody", {
          username: player.username,
          games: player.games,
          analyses: player.analyzed,
        })}
      </p>
      <p className="mt-2 text-xs text-ink-faint">{t("removeConfirmHint")}</p>
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          {t("cancel")}
        </Button>
        <Button variant="danger" onClick={() => void confirm()} disabled={busy}>
          {busy && <Spinner className="h-3.5 w-3.5" />}
          {t("removePlayerBtn")}
        </Button>
      </div>
    </ModalShell>
  );
}
