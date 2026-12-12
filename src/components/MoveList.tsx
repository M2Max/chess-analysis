import { useEffect, useRef } from "react";
import { categoryColorClass, hasSymbol } from "../engine/classify";
import { useI18n } from "../i18n";
import { CategorySymbol } from "./CategorySymbol";
import { formatThinkingTime } from "./thinkTime";
import type { ReviewState } from "../state/review";

interface Props {
  state: ReviewState;
  /** select the position after move #n of the current line (1-based) */
  onSelectMove: (n: number) => void;
  className?: string;
}

/**
 * The move timeline: one row per ply, not a dense score table. The current
 * move is a quiet accent row; branches carry a small marker; the engine's
 * symbol and the thinking time stay secondary to the SAN.
 */
export function MoveList({ state, onSelectMove, className = "" }: Props) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Scroll the move panel itself, never the page: on mobile the panel sits
    // below the board and scrollIntoView would hide the top rank under the
    // sticky review bar.
    const box = containerRef.current;
    const el = cursorRef.current;
    if (!box || !el) return;
    const top = el.offsetTop - box.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  }, [state.cursor, state.line.length]);

  const moves = state.line.slice(1);
  if (moves.length === 0) {
    return (
      <div className={`rounded-card border border-line bg-surface p-4 text-center text-sm text-ink-faint ${className}`}>
        {t("noMovesYet")}
      </div>
    );
  }

  return (
    <div ref={containerRef} className={`max-h-[420px] overflow-y-auto rounded-card border border-line bg-surface p-1.5 ${className}`}>
      <div className="eyebrow px-2 pb-2 pt-1">{t("movesTab")}</div>
      <div className="space-y-0.5">
        {moves.map((idx, i) => {
          const n = i + 1;
          const node = state.nodes[idx];
          const isCurrent = state.cursor === n;
          const think = formatThinkingTime(node.spentSec);
          const white = node.move?.color === "w";
          return (
            <button
              key={idx}
              ref={isCurrent ? cursorRef : undefined}
              onClick={() => onSelectMove(n)}
              className={`flex w-full items-center gap-2 rounded-field px-2 py-1.5 text-left text-sm transition ${
                isCurrent
                  ? "bg-sel text-sel-text ring-1 ring-sel-ring"
                  : "text-ink-soft hover:bg-btn"
              }`}
              title={
                node.bestSan
                  ? t("engineMove", {
                      san: node.bestSan,
                      depth: node.achievedDepth ? ` (d${node.achievedDepth})` : "",
                    })
                  : undefined
              }
            >
              <span className={`w-8 shrink-0 text-right font-mono text-[10px] ${isCurrent ? "text-sel-text/70" : "text-ink-faint"}`}>
                {white ? `${Math.ceil(n / 2)}.` : "…"}
              </span>
              <span className={`min-w-0 flex-1 truncate font-medium ${node.isMainline ? "" : "text-branch"}`}>
                {node.move?.san}
              </span>
              {hasSymbol(node.category) && (
                <span className={`shrink-0 text-xs font-bold ${categoryColorClass(node.category)}`}>
                  <CategorySymbol category={node.category} />
                </span>
              )}
              {think && <span className="shrink-0 font-mono text-[10px] text-ink-faint">{think}</span>}
              {!node.isMainline && <span className="shrink-0 text-[9px] text-branch">{t("branchLabel")}</span>}
              {node.thinking && (
                <span className="h-3 w-3 shrink-0 animate-spin rounded-full border border-ink-faint border-t-transparent" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
