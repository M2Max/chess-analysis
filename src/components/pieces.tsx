/**
 * Lichess "staunty" chess pieces (CC0), embedded as raw SVG. The geometry is
 * intentionally untouched; only the five hard-coded material colours are
 * swapped for theme tokens, so the same pieces work on every board theme.
 *
 * react-chessboard v5's `pieces` option maps a piece key (wK, bP, ...) to a
 * render function returning an SVG element with the 50x50 viewBox.
 */
import type { PieceRenderObject } from "react-chessboard";

import wK from "../assets/pieces/wK.svg?raw";
import wQ from "../assets/pieces/wQ.svg?raw";
import wR from "../assets/pieces/wR.svg?raw";
import wB from "../assets/pieces/wB.svg?raw";
import wN from "../assets/pieces/wN.svg?raw";
import wP from "../assets/pieces/wP.svg?raw";
import bK from "../assets/pieces/bK.svg?raw";
import bQ from "../assets/pieces/bQ.svg?raw";
import bR from "../assets/pieces/bR.svg?raw";
import bB from "../assets/pieces/bB.svg?raw";
import bN from "../assets/pieces/bN.svg?raw";
import bP from "../assets/pieces/bP.svg?raw";

/**
 * The Staunty SVGs ship with five fixed colours:
 *   #f0f0f0 white fill, #3c3c3c white stroke
 *   #5f5955 black fill, #1e1e1e black stroke
 *   #fff    highlight
 * Map them to CSS variables once, at module load, before injecting the inner
 * markup. The paths, viewBox and stroke widths stay exactly as they are.
 */
const MATERIALS: Array<[RegExp, string]> = [
  [/#f0f0f0/gi, "var(--piece-light-fill)"],
  [/#3c3c3c/gi, "var(--piece-light-stroke)"],
  [/#5f5955/gi, "var(--piece-dark-fill)"],
  [/#1e1e1e/gi, "var(--piece-dark-stroke)"],
  [/#fff(?![0-9a-f])/gi, "var(--piece-shine)"],
];

function recolored(raw: string): string {
  return MATERIALS.reduce((svg, [from, to]) => svg.replace(from, to), raw);
}

function piece(raw: string) {
  // strip the outer <svg ...> wrapper: the library renders its own <svg>
  // container and scales the returned element to the square
  const inner = recolored(raw)
    .replace(/^<svg[^>]*>/, "")
    .replace(/<\/svg>$/, "")
    .trim();
  return () => (
    <svg
      viewBox="0 0 50 50"
      style={{
        width: "100%",
        height: "100%",
        display: "block",
        filter: "var(--piece-shadow)",
      }}
      dangerouslySetInnerHTML={{ __html: inner }}
    />
  );
}

export const STAUNTY_PIECES: PieceRenderObject = {
  wK: piece(wK),
  wQ: piece(wQ),
  wR: piece(wR),
  wB: piece(wB),
  wN: piece(wN),
  wP: piece(wP),
  bK: piece(bK),
  bQ: piece(bQ),
  bR: piece(bR),
  bB: piece(bB),
  bN: piece(bN),
  bP: piece(bP),
};
