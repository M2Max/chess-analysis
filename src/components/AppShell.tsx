import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EngineKind } from "../engine/config";
import type { EngineLoadSnapshot } from "../engine/preload";
import { formatBytes } from "../engine/preload";
import type { Lang, Theme } from "../i18n";
import { LANGS, useI18n } from "../i18n";
import type { PlayerCard } from "../api/reviewDb";
import {
  ArrowLeftIcon,
  BookIcon,
  ChartIcon,
  ChevronDownIcon,
  CloseIcon,
  GamesIcon,
  GlobeIcon,
  MoonIcon,
  SearchIcon,
  SettingsIcon,
  SunIcon,
  TodayIcon,
} from "./icons";
import { IconButton } from "./ui";

export type NavKey = "today" | "games" | "study" | "progress" | "settings";

const NAV: { key: NavKey; icon: typeof TodayIcon; labelKey: "navToday" | "navGames" | "navStudy" | "navProgress" | "navSettings" }[] = [
  { key: "today", icon: TodayIcon, labelKey: "navToday" },
  { key: "games", icon: GamesIcon, labelKey: "navGames" },
  { key: "study", icon: BookIcon, labelKey: "navStudy" },
  { key: "progress", icon: ChartIcon, labelKey: "navProgress" },
  { key: "settings", icon: SettingsIcon, labelKey: "navSettings" },
];

interface Props {
  nav: NavKey;
  onNav: (key: NavKey) => void;
  players: PlayerCard[];
  player: string | null;
  onSelectPlayer: (username: string) => void;
  settings: { theme: Theme; lang: Lang; engine: EngineKind };
  resolvedTheme: "light" | "dark";
  onToggleTheme: () => void;
  onLangChange: (lang: Lang) => void;
  engine: EngineLoadSnapshot;
  children: React.ReactNode;
  focus?: boolean;
  onBack?: () => void;
}

export function AppShell({
  nav,
  onNav,
  players,
  player,
  onSelectPlayer,
  settings,
  resolvedTheme,
  onToggleTheme,
  onLangChange,
  engine,
  children,
  focus = false,
  onBack,
}: Props) {
  const { t, lang } = useI18n();
  const [playerOpen, setPlayerOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cmdIndex, setCmdIndex] = useState(0);
  const playerRef = useRef<HTMLDivElement>(null);
  const cmdRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!playerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!playerRef.current?.contains(e.target as Node)) setPlayerOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [playerOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
        setQuery("");
        setCmdIndex(0);
      } else if (e.key === "Escape") {
        setCmdOpen(false);
        setPlayerOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (cmdOpen) requestAnimationFrame(() => cmdRef.current?.focus());
  }, [cmdOpen]);

  const commands = useMemo(() => {
    const items: { id: string; label: string; hint?: string; run: () => void }[] = NAV.map((n) => ({
      id: n.key,
      label: t(n.labelKey),
      hint: t("commandTitle"),
      run: () => onNav(n.key),
    }));
    for (const p of players) {
      items.push({
        id: `player:${p.username}`,
        label: p.username,
        hint: t("commandPlayers"),
        run: () => onSelectPlayer(p.username),
      });
    }
    const q = query.trim().toLowerCase();
    return q ? items.filter((i) => `${i.label} ${i.hint ?? ""}`.toLowerCase().includes(q)) : items;
  }, [players, query, t, onNav, onSelectPlayer]);

  useEffect(() => {
    setCmdIndex(0);
  }, [query]);

  const runCommand = useCallback(
    (i: number) => {
      const cmd = commands[i];
      if (!cmd) return;
      cmd.run();
      setCmdOpen(false);
    },
    [commands],
  );

  const engineLabel =
    engine.status === "downloading"
      ? `${t("engineCaching")} · ${engine.total > 0 ? Math.min(99, Math.round((engine.loaded / engine.total) * 100)) : 0}%`
      : engine.status === "ready"
        ? `${settings.engine === "full" ? "Full" : "Lite"} · ${t("engineCachedLabel")}`
        : t("engineIdle");

  const engineDetail =
    engine.status === "downloading"
      ? `${formatBytes(engine.loaded)}${engine.total > 0 ? ` / ${formatBytes(engine.total)}` : ""}`
      : engine.status === "ready"
        ? t("engineReady")
        : t("engineIdle");

  const playerMenu = (
    <div className="relative" ref={playerRef}>
      <button
        type="button"
        onClick={() => setPlayerOpen((v) => !v)}
        className="inline-flex max-w-[210px] items-center gap-2 rounded-field border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-soft transition hover:bg-btn"
        aria-haspopup="listbox"
        aria-expanded={playerOpen}
        title={t("switchPlayer")}
      >
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent-soft-text">
          {(player ?? players[0]?.username ?? "?").slice(0, 1).toUpperCase()}
        </span>
        <span className="hidden truncate sm:inline">{player ?? (players.length > 0 ? t("choosePlayer") : t("noPlayerYet"))}</span>
        <ChevronDownIcon size={14} className="shrink-0 text-ink-faint" />
      </button>
      {playerOpen && (
        <div className="absolute right-0 top-full z-40 mt-2 w-56 overflow-hidden rounded-card border border-line bg-card-solid p-1 shadow-xl" role="listbox">
          {players.length === 0 ? (
            <button
              onClick={() => {
                setPlayerOpen(false);
                onNav("today");
              }}
              className="w-full rounded-field px-3 py-2 text-left text-sm text-ink-soft hover:bg-btn"
            >
              {t("noPlayerYet")}
            </button>
          ) : (
            players.map((p) => (
              <button
                key={p.username}
                role="option"
                aria-selected={p.username === player}
                onClick={() => {
                  setPlayerOpen(false);
                  onSelectPlayer(p.username);
                }}
                className={`flex w-full items-center gap-2 rounded-field px-3 py-2 text-left text-sm transition ${
                  p.username === player ? "bg-accent-soft text-accent-soft-text" : "text-ink-soft hover:bg-btn"
                }`}
              >
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-btn text-[10px] font-semibold">
                  {p.username.slice(0, 1).toUpperCase()}
                </span>
                <span className="truncate">{p.username}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );

  const actions = (
    <div className="flex items-center gap-1">
      {!focus && playerMenu}
      <button
        type="button"
        onClick={() => {
          setQuery("");
          setCmdOpen(true);
        }}
        className="hidden items-center gap-2 rounded-field border border-line bg-surface px-2.5 py-1.5 text-xs text-ink-mute transition hover:bg-btn sm:inline-flex"
        title={t("searchJump")}
      >
        <SearchIcon size={14} />
        <span>{t("searchJump")}</span>
        <kbd className="rounded border border-line px-1 font-mono text-[10px] text-ink-faint">⌘K</kbd>
      </button>
      <IconButton label={t("searchJump")} className="sm:hidden" onClick={() => setCmdOpen(true)}>
        <SearchIcon size={18} />
      </IconButton>
      <IconButton label={t("titleTheme")} onClick={onToggleTheme}>
        {resolvedTheme === "dark" ? <SunIcon size={18} /> : <MoonIcon size={18} />}
      </IconButton>
      <LanguageMenu lang={lang} onChange={onLangChange} />
    </div>
  );

  if (focus) {
    return (
      <div className="min-h-screen bg-app text-ink">
        <header className="sticky top-0 z-30 border-b border-line bg-app/90 backdrop-blur">
          <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-3 px-4 lg:px-8">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 rounded-field px-2 py-1.5 text-sm text-ink-mute transition hover:bg-btn hover:text-ink"
            >
              <ArrowLeftIcon size={17} /> {t("navGames")}
            </button>
            <span className="font-display text-lg tracking-tight text-ink">chess-analysis</span>
            <div className="ml-auto flex items-center gap-2">{actions}</div>
          </div>
        </header>
        <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col px-4 pb-16 pt-5 lg:px-8 lg:pt-7">
          {children}
          <footer className="mt-auto border-t border-line pt-4 text-center text-[10px] leading-relaxed text-ink-faint">
            <p>{t("footerApi")}</p>
            <p>{t("footerPieces")}</p>
          </footer>
        </main>
        <CommandPalette
          open={cmdOpen}
          query={query}
          setQuery={setQuery}
          commands={commands}
          index={cmdIndex}
          setIndex={setCmdIndex}
          run={runCommand}
          close={() => setCmdOpen(false)}
          inputRef={cmdRef}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-app text-ink">
      <div className="mx-auto flex min-h-screen max-w-[1560px]">
        <aside className="sticky top-0 hidden h-screen w-[232px] shrink-0 flex-col border-r border-line bg-surface/60 px-4 py-6 lg:flex xl:w-[248px]">
          <button
            type="button"
            onClick={() => onNav("today")}
            className="flex items-center gap-3 rounded-card px-2 py-1 text-left"
          >
            <img src="/logo.png" alt="" width={34} height={34} className="h-[34px] w-[34px] rounded-[10px] object-cover" />
            <span className="min-w-0">
              <span className="block font-display text-[17px] leading-tight tracking-tight text-ink">chess-analysis</span>
              <span className="block truncate text-[10px] text-ink-faint">{t("tagline")}</span>
            </span>
          </button>

          <nav className="mt-8 flex flex-col gap-1" aria-label={t("primaryNav")}>
            {NAV.map((item) => {
              const Icon = item.icon;
              const active = nav === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onNav(item.key)}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center gap-3 rounded-field px-3 py-2.5 text-left text-sm font-medium transition ${
                    active
                      ? "bg-accent-soft text-accent-soft-text"
                      : "text-ink-mute hover:bg-btn hover:text-ink"
                  }`}
                >
                  <Icon size={18} className={active ? "text-accent" : "text-ink-faint"} />
                  {t(item.labelKey)}
                </button>
              );
            })}
          </nav>

          <div className="mt-auto space-y-3">
            <div className="rounded-card border border-line bg-card p-3">
              <div className="flex items-center gap-2 text-xs font-medium text-ink-soft">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    engine.status === "ready" ? "bg-accent" : engine.status === "downloading" ? "animate-pulse bg-warn-text" : "bg-ink-faint"
                  }`}
                />
                <span className="truncate">{engineLabel}</span>
              </div>
              <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">{engineDetail}</p>
            </div>
            <div className="flex items-center justify-between px-1 text-[10px] text-ink-faint">
              <span>v0.1 · local</span>
              <button type="button" onClick={() => onNav("settings")} className="hover:text-ink" aria-label={t("navSettings")}>
                <SettingsIcon size={15} />
              </button>
            </div>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 border-b border-line bg-app/90 backdrop-blur">
            <div className="flex h-14 items-center gap-3 px-4 lg:px-8">
              <button
                type="button"
                onClick={() => onNav("today")}
                className="flex min-w-0 items-center gap-2 lg:hidden"
              >
                <img src="/logo.png" alt="" width={26} height={26} className="h-[26px] w-[26px] rounded-lg object-cover" />
                <span className="hidden truncate font-display text-base tracking-tight sm:inline">chess-analysis</span>
              </button>
              <div className="hidden min-w-0 items-baseline gap-2 lg:flex">
                <span className="eyebrow">{t(NAV.find((n) => n.key === nav)?.labelKey ?? "navToday")}</span>
                {player && <span className="truncate text-xs text-ink-faint">/ {player}</span>}
              </div>
              <div className="ml-auto">{actions}</div>
            </div>
          </header>

          <main className="flex min-w-0 flex-1 flex-col px-4 pb-28 pt-6 lg:px-8 lg:pb-10 lg:pt-8">
            {children}
            <footer className="mt-auto border-t border-line pt-4 text-center text-[10px] leading-relaxed text-ink-faint">
              <p>{t("footerApi")}</p>
              <p>{t("footerPieces")}</p>
            </footer>
          </main>
        </div>
      </div>

      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 backdrop-blur lg:hidden" aria-label={t("primaryNav")}>
        <div className="mx-auto grid max-w-lg grid-cols-5 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1.5">
          {NAV.map((item) => {
            const Icon = item.icon;
            const active = nav === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onNav(item.key)}
                aria-current={active ? "page" : undefined}
                className={`flex flex-col items-center gap-1 rounded-field px-1 py-1.5 text-[10px] font-medium transition ${
                  active ? "text-accent" : "text-ink-faint hover:text-ink-soft"
                }`}
              >
                <Icon size={19} />
                {t(item.labelKey)}
              </button>
            );
          })}
        </div>
      </nav>

      <CommandPalette
        open={cmdOpen}
        query={query}
        setQuery={setQuery}
        commands={commands}
        index={cmdIndex}
        setIndex={setCmdIndex}
        run={runCommand}
        close={() => setCmdOpen(false)}
        inputRef={cmdRef}
      />
    </div>
  );
}

function LanguageMenu({ lang, onChange }: { lang: Lang; onChange: (l: Lang) => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <IconButton label={t("languageLabel")} onClick={() => setOpen((v) => !v)}>
        <GlobeIcon size={18} />
      </IconButton>
      {open && (
        <div className="absolute right-0 top-full z-40 mt-2 w-36 overflow-hidden rounded-card border border-line bg-card-solid p-1 shadow-xl">
          {(Object.keys(LANGS) as Lang[]).map((l) => (
            <button
              key={l}
              onClick={() => {
                onChange(l);
                setOpen(false);
              }}
              className={`flex w-full items-center justify-between rounded-field px-3 py-1.5 text-left text-sm transition ${
                l === lang ? "bg-accent-soft text-accent-soft-text" : "text-ink-soft hover:bg-btn"
              }`}
            >
              {LANGS[l].name}
              <span className="text-[10px] text-ink-faint">{LANGS[l].short}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function CommandPalette({
  open,
  query,
  setQuery,
  commands,
  index,
  setIndex,
  run,
  close,
  inputRef,
}: {
  open: boolean;
  query: string;
  setQuery: (v: string) => void;
  commands: { id: string; label: string; hint?: string; run: () => void }[];
  index: number;
  setIndex: (i: number) => void;
  run: (i: number) => void;
  close: () => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const { t } = useI18n();
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/25 px-4 pt-[12vh] backdrop-blur-[2px]" onMouseDown={close}>
      <div
        className="w-full max-w-lg overflow-hidden rounded-card border border-line bg-card-solid shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <SearchIcon size={17} className="text-ink-faint" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex(Math.min(commands.length - 1, index + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex(Math.max(0, index - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                run(index);
              } else if (e.key === "Escape") {
                close();
              }
            }}
            placeholder={t("searchJump")}
            className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-faint"
          />
          <button type="button" onClick={close} aria-label={t("close")} className="text-ink-faint hover:text-ink">
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="max-h-[320px] overflow-y-auto p-1.5">
          {commands.length === 0 ? (
            <div className="px-3 py-6 text-center text-sm text-ink-mute">{t("commandNoResults")}</div>
          ) : (
            commands.map((c, i) => (
              <button
                key={c.id}
                type="button"
                onMouseEnter={() => setIndex(i)}
                onClick={() => run(i)}
                className={`flex w-full items-center justify-between rounded-field px-3 py-2 text-left text-sm transition ${
                  i === index ? "bg-accent-soft text-accent-soft-text" : "text-ink-soft hover:bg-btn"
                }`}
              >
                <span className="truncate">{c.label}</span>
                {c.hint && <span className="ml-3 shrink-0 text-[10px] text-ink-faint">{c.hint}</span>}
              </button>
            ))
          )}
        </div>
        <div className="border-t border-line px-4 py-2 text-[10px] text-ink-faint">{t("commandHint")}</div>
      </div>
    </div>
  );
}
