import { formatBytes, formatEta, type EngineLoadSnapshot } from "../engine/preload";
import { useI18n } from "../i18n";

/**
 * Compact "engine is downloading" card for the review overlay: the first run
 * pulls several megabytes (or ~108 MB for the full build), so the spinner alone
 * looks like a hang. Renders nothing unless a download is actually running.
 */
export function EngineProgress({
  state,
  className = "",
}: {
  state: EngineLoadSnapshot;
  className?: string;
}) {
  const { t } = useI18n();
  if (state.status !== "downloading") return null;

  const known = state.total > 0;
  // total can be approximate (HEAD-less servers): keep the bar inside 0..100
  const ratio = known ? Math.min(1, Math.max(0, state.loaded / state.total)) : 0;
  const percent = Math.min(100, Math.max(0, Math.round(ratio * 100)));
  const eta = formatEta(state.etaSeconds);

  return (
    <div className={`rounded-lg bg-card px-4 py-3 ring-1 ring-line ${className}`}>
      <div className="mb-2 text-center text-xs font-medium text-ink-soft">
        {t("engineDownloadTitle")}
      </div>

      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-btn"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={known ? 100 : undefined}
        aria-valuenow={known ? percent : undefined}
      >
        {known ? (
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-200 ease-out"
            style={{ width: `${percent}%` }}
          />
        ) : (
          // size unknown (no content-length): pulse instead of a fake percent
          <div className="h-full w-1/3 animate-pulse rounded-full bg-accent" />
        )}
      </div>

      <div className="mt-2 flex items-center justify-center gap-2 text-[11px] text-ink-faint">
        {known && <span className="tabular-nums">{percent}%</span>}
        <span className="tabular-nums">
          {t("engineDownloadBytes", {
            done: formatBytes(state.loaded),
            total: known ? formatBytes(state.total) : "…",
          })}
        </span>
        <span>
          {eta ? t("engineDownloadEta", { time: eta }) : t("engineDownloadEtaUnknown")}
        </span>
      </div>
    </div>
  );
}