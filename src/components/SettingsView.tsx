import { useEffect, useState } from "react";
import { ENGINE_CONFIG, type AnalysisMode, type EngineKind } from "../engine/config";
import { prepareEngine } from "../engine/engine";
import { formatBytes } from "../engine/preload";
import { useEngineLoad } from "../hooks/useEngineLoad";
import { LANGS, useI18n, type Lang, type Theme } from "../i18n";
import type { Settings } from "../settings";
import { Button, Card, PageHeader, Segmented } from "./ui";
import { EngineProgress } from "./EngineProgress";
import { SunIcon, MoonIcon, SystemIcon, EngineIcon } from "./icons";

interface Props {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  onDemo: () => void;
}

export function SettingsView({ settings, onChange, onDemo }: Props) {
  const { t } = useI18n();
  const load = useEngineLoad(settings.engine, settings.threads);
  const [cleared, setCleared] = useState(false);

  useEffect(() => {
    setCleared(false);
  }, [settings.engine]);

  const engineReady = load.status === "ready" && !cleared;

  const clearCache = async () => {
    try {
      if (typeof caches !== "undefined") {
        const keys = await caches.keys();
        await Promise.all(
          keys.filter((k) => k.startsWith("chess-analysis-engine-")).map((k) => caches.delete(k)),
        );
      }
      try {
        localStorage.removeItem("chess-analysis.engine-cache-version");
      } catch {
        /* private mode */
      }
      setCleared(true);
    } catch {
      /* best effort */
    }
  };

  const download = () => {
    setCleared(false);
    // the failure is rendered from `load.error` below; the log keeps the stack
    void prepareEngine(settings.engine, settings.threads).catch((e: unknown) => {
      console.warn("[engine] asset download failed", e);
    });
  };

  /**
   * Cache API + service worker need a secure context. Without them the engine
   * still downloads, but never persists (re-downloaded on every visit) and the
   * multi-threaded build stays off - worth saying out loud instead of letting
   * the download look broken.
   */
  const cacheUsable =
    typeof caches !== "undefined" &&
    typeof window !== "undefined" &&
    window.isSecureContext === true;

  const labelCls = "eyebrow mb-2 block";
  const fieldCls =
    "w-full rounded-field border border-line-strong bg-surface px-3 py-2 text-sm text-ink outline-none transition focus:border-accent";

  const engineCard = (kind: EngineKind) => {
    const active = settings.engine === kind;
    return (
      <button
        key={kind}
        type="button"
        onClick={() => onChange({ engine: kind })}
        className={`rounded-card border p-5 text-left transition ${
          active
            ? "border-accent bg-accent-soft/45"
            : "border-line bg-surface hover:border-line-strong"
        }`}
      >
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-semibold text-ink">{kind === "full" ? "Full" : "Lite"}</span>
          <span className={`h-2 w-2 rounded-full ${active ? "bg-accent" : "bg-line-strong"}`} />
        </div>
        <p className="mt-2 text-xs leading-relaxed text-ink-mute">
          {t(kind === "full" ? "engineFullDesc" : "engineLiteDesc")}
        </p>
      </button>
    );
  };

  return (
    <div className="mx-auto w-full max-w-4xl">
      <PageHeader
        eyebrow={t("settingsEyebrow")}
        title={t("settingsTitle")}
        subtitle={t("settingsSubtitle")}
      />

      <div className="space-y-6">
        <Card className="p-6">
          <div className="mb-5 flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent-soft text-accent">
              <EngineIcon size={18} />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-ink">{t("engineLabel")}</h2>
              <p className="text-xs text-ink-faint">{t("engineNote")}</p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">{(["lite", "full"] as EngineKind[]).map(engineCard)}</div>

          <div className="mt-5 grid gap-5 sm:grid-cols-2">
            <div>
              <span className={labelCls}>{t("analysisLabel")}</span>
              <Segmented<AnalysisMode>
                options={[
                  { id: "fast", label: t("analysisFastLabel") },
                  { id: "deep", label: t("analysisDeepLabel") },
                ]}
                value={settings.analysis}
                onChange={(analysis) => onChange({ analysis })}
                label={t("analysisLabel")}
                className="w-full"
              />
              <p className="mt-2 text-xs text-ink-faint">{t("analysisNote")}</p>
            </div>
            <div>
              <label className="block">
                <span className={labelCls}>{t("threadsLabel")}</span>
                <select
                  value={String(settings.threads)}
                  onChange={(e) => onChange({ threads: Number(e.target.value) })}
                  className={fieldCls}
                >
                  <option value="0">{t("threadsAuto")}</option>
                  {[1, 2, 4, ENGINE_CONFIG.maxThreads].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <p className="mt-2 text-xs text-ink-faint">
                {settings.threads === 1
                  ? t("threadsOne")
                  : typeof crossOriginIsolated !== "undefined" && crossOriginIsolated
                    ? t("threadsMulti")
                    : t("threadsSingle")}
              </p>
            </div>
          </div>

          <div className="mt-5 rounded-field border border-line bg-surface px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-ink-soft">{t("engineCacheLabel")}</div>
                <div className="mt-1 text-xs text-ink-faint">
                  {engineReady
                    ? t("engineCacheReady", { size: formatBytes(load.fromCache ? load.total : load.loaded) })
                    : load.status === "downloading"
                      ? `${formatBytes(load.loaded)}${load.total > 0 ? ` / ${formatBytes(load.total)}` : ""}`
                      : t("engineCacheEmpty")}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {!engineReady && load.status !== "downloading" && (
                  <Button variant="primary" onClick={download}>
                    {t("engineDownload")}
                  </Button>
                )}
                {engineReady && (
                  <Button variant="secondary" onClick={() => void clearCache()}>
                    {t("engineClear")}
                  </Button>
                )}
                {cleared && <span className="text-xs text-ink-faint">{t("cacheCleared")}</span>}
              </div>
            </div>
            {load.status === "downloading" && (
              <div className="mt-3">
                <EngineProgress state={load} className="!bg-surface" />
              </div>
            )}
            {/* a failed download used to snap straight back to this button with
                no explanation - name the failure and keep the button as retry */}
            {load.status === "error" && (
              <p className="mt-3 text-xs text-danger">
                {t("engineDownloadFailed", { message: load.error ?? t("reviewFailed") })}
              </p>
            )}
            {!cacheUsable && (
              <p className="mt-3 text-xs text-ink-faint">{t("engineNoCache")}</p>
            )}
          </div>
        </Card>

        <Card className="p-6">
          <h2 className="text-sm font-semibold text-ink">{t("appearanceLabel")}</h2>
          <p className="mt-1 text-xs text-ink-faint">{t("themeLabel")}</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {(
              [
                { id: "light" as Theme, icon: SunIcon, label: t("themeLight") },
                { id: "dark" as Theme, icon: MoonIcon, label: t("themeDark") },
                { id: "system" as Theme, icon: SystemIcon, label: t("themeSystem") },
              ] as const
            ).map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => onChange({ theme: id })}
                className={`flex items-center gap-3 rounded-card border p-4 text-left transition ${
                  settings.theme === id ? "border-accent bg-accent-soft/45" : "border-line bg-surface hover:border-line-strong"
                }`}
              >
                <Icon size={18} className="text-accent" />
                <span className="text-sm font-medium text-ink">{label}</span>
              </button>
            ))}
          </div>

          <div className="mt-5">
            <span className={labelCls}>{t("languageLabel")}</span>
            <Segmented<Lang>
              options={(Object.keys(LANGS) as Lang[]).map((l) => ({ id: l, label: LANGS[l].name }))}
              value={settings.lang}
              onChange={(lang) => onChange({ lang })}
              label={t("languageLabel")}
            />
          </div>
        </Card>

        <Card className="p-6">
          <h2 className="text-sm font-semibold text-ink">{t("dataLabel")}</h2>
          <p className="mt-2 max-w-2xl text-xs leading-relaxed text-ink-mute">{t("dataNote")}</p>
          <div className="mt-4">
            <Button variant="secondary" onClick={onDemo}>
              {t("tryDemo")}
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
