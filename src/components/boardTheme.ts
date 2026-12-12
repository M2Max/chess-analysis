import type { CSSProperties } from "react";

/**
 * Chessboard square colours (shared by every board in the app).
 * Values come from the Fjord theme tokens so the board follows light/dark.
 */
export const BOARD_LIGHT = "var(--board-light)";
export const BOARD_DARK = "var(--board-dark)";

export const boardLightSquareStyle: CSSProperties = { backgroundColor: BOARD_LIGHT };
export const boardDarkSquareStyle: CSSProperties = { backgroundColor: BOARD_DARK };
