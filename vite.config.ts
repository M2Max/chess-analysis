import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * Stockfish build version, stamped into the client bundle. The engine cache is
 * keyed by it (src/engine/preload.ts): when the WASM binary changes, the cached
 * copy at the same URL must be dropped, not served.
 */
function stockfishVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL("./node_modules/stockfish/package.json", import.meta.url), "utf8"),
    ) as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __STOCKFISH_VERSION__: JSON.stringify(stockfishVersion()),
  },
  server: {
    port: 5173,
    // expose on the LAN so the app is reachable from other devices (phones)
    host: true,
    // Cross-origin isolation: enables SharedArrayBuffer for the multi-threaded
    // Stockfish builds (see src/engine/). Must also be sent by the prod server.
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
    // The SQLite data API lives in the Bun server — run it alongside in dev:
    //   bun server/index.ts
    proxy: {
      "/api/db": "http://localhost:3000",
    },
  },
});
