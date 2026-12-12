<img src="public/logo.png" alt="chess-analysis logo" width="72" height="72" align="left" hspace="12" />

# chess-analysis

[![docker build](https://github.com/M2Max/chess-analysis/actions/workflows/docker.yml/badge.svg)](https://github.com/M2Max/chess-analysis/actions/workflows/docker.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-059669)](./LICENSE)
[![runtime: Bun](https://img.shields.io/badge/runtime-Bun-b2bcaf)](https://bun.sh)
[![engine: Stockfish 18 WASM](https://img.shields.io/badge/engine-Stockfish%2018%20WASM-10b981)](https://stockfishchess.org)
[![platforms: linux amd64 / arm64](https://img.shields.io/badge/platforms-linux%20amd64%20%7C%20arm64-64748b)](./docs/DEPLOYMENT.md)

**Game review, entirely in your browser.** Add a chess.com player (track as
many as you like) and Stockfish 18 (WASM) analyses their last-30-days games
on your device: per-move classification (`!!` `!` `?` `??` and friends),
eval bar, advantage graph, top-3 engine lines (clickable), thinking time for
every move, accuracy, and branching - drag any legal move off the mainline and
it's evaluated immediately, with "Back to game" to return. Missed wins and
mates are distilled into **tactics puzzles** validated by the engine (up to 3
correct moves in a row), and an **openings study** trains your repertoire by
making you play the lines. A calm, light-first **Fjord** interface keeps the
board in focus; the **Polar night** dark theme is one click away. No server
computation, no API keys.

| Today | Games |
|---|---|
| <img src="images/home-light.png" width="480"> | <img src="images/games-light.png" width="480"> |
| **Review** | **Progress** |
| <img src="images/review-light.png" width="480"> | <img src="images/progress-light.png" width="480"> |
| **Study** | **Openings** |
| <img src="images/study-light.png" width="480"> | <img src="images/openings-light.png" width="480"> |
| **Puzzles** | **Settings** |
| <img src="images/puzzles-light.png" width="480"> | <img src="images/settings-light.png" width="480"> |
| **Polar night** | |
| <img src="images/dark-review.png" width="480"> | |
| **Mobile · Today** | **Mobile · Review** |
| <img src="images/mobile-home-light.png" width="240"> | <img src="images/mobile-review-light.png" width="240"> |

## Features

- 👥 Multi-user: track several chess.com accounts - grid of cards with
  ratings per time class, time since last game, add/remove (removal wipes
  that player's stored data)
- 🧠 In-browser Stockfish 18 WASM analysis - Lite (~7 MB, instant) or Full
  (~113 MB, strongest) net, single- or multi-threaded (auto-detected)
- 💾 Engine cache: the selected build is stored on the device by a service
  worker, so later reviews start without downloading it again (even over
  Tailscale); the first download shows bytes, percentage and time left
- 🎯 Review-style move categories: `!!` brilliant · `!` great · `★` best ·
  `👍` excellent · `✓` good · `!?` inaccuracy · `?` mistake · `??` blunder ·
  `✕` missed win
- 📊 Per-player accuracy (expected-loss model, rating-scaled) and the
  engine's top-3 lines for every position
- 🔀 Branching: explore any off-mainline line, evaluated on the fly
- ⏱️ Thinking time on every move, read from the chess.com clock data and
  shown next to each move (under it on mobile)
- 🖱️ Tap-to-move on every board (destination dots) - or drag, as you prefer
- 📈 Stats view: resumable 30-day full-analysis run; win-probability curves
  (Stockfish's own WDL model) with the decisive move marked, a loss autopsy
  where every row jumps straight to the move that decided the game, a
  mistake-cause donut (hanging pieces, forks, missed captures, time
  trouble), clock panel, phase split, conversion of won positions,
  performance rating vs expected score, improvement trend, Elo trajectory -
  long tables (openings, autopsy) collapse to a top-5 with a peek row
- 🖱️ Every chart is interactive: exact values on hover, click to jump into
  the review at that move; engine best lines are clickable - tap a move to
  replay the line as an analysed branch
- 🧩 Puzzles distilled from your own analysed games (missed wins, missed
  mates, punishment of your opponent's blunders) - engine-validated for a
  unique sound solution, **up to 3 correct moves in a row** when the line
  stays forced (opponent replies auto-play), difficulty tiers, a light-bulb
  hint (piece highlight + 30s countdown, then the solution), wrong-move
  feedback and a jump back to the source game; the hub tracks solved/unsolved
  and always resumes where you left off
- 📖 Opening recognition (Lichess CC0 dataset, 3,810 openings) with book
  moves marked on the board and in the move list
- 📚 Openings study: learn repertoire by playing it - main openings with
  their variants (deep sub-lines folded into their parent), per-opening
  progress cards + "Ongoing" section, play each line move by move with a
  puzzle-style hint, a one-shot "Show" demo at 1 move/second, board flip,
  and a Next button when you nail the variation
- 🗄️ Server-side SQLite (bun:sqlite): games and analyses shared across all
  your devices; re-opening an analysed game is instant
- 🧭 Five calm destinations - Today, Games, Study, Progress, Settings - plus a
  distraction-free Review mode
- 🌗 Light-first **Fjord** interface with a **Polar night** dark theme and a
  system option; self-hosted Instrument Sans, Newsreader and IBM Plex Mono
- 🌐 Italiano (default) / English · 📱 mobile layout with a swipeable move strip


## Design

**Fjord** is the visual direction: warm paper surfaces, deep ink, and a single
fjord blue, with moss and clay reserved for positive and negative states. The
paper-like light theme is the default; **Polar night** is the dark companion,
and **System** follows the OS. Newsreader sets page titles, Instrument Sans
carries the interface, and IBM Plex Mono is used for clocks and engine lines -
all three fonts are self-hosted in `public/fonts/`.

Every colour is a semantic token in `src/index.css`, so both themes and the
board palette stay in sync. The Staunty pieces keep their original geometry;
only their fills and strokes are themed.

## Quick start

```sh
bun install          # postinstall fetches the Stockfish builds + opening index
bun run dev          # frontend  -> http://localhost:5173
bun server/index.ts  # data API + SQLite -> http://localhost:3000
bun test             # 328 tests
```

`?demo` loads the Opera Game (Morphy 1858) fully offline.

## Deploy

Multi-arch images (`linux/amd64` + `linux/arm64`) are built automatically by
[GitHub Actions](./.github/workflows/docker.yml) on every push to `main` and
published to `ghcr.io/m2max/chess-analysis` (tags: `latest`, `sha-<commit>`,
version).

```sh
docker login ghcr.io   # token with packages: read
docker compose up -d   # or: REGISTRY=<host:port>/<user> for a LAN registry
```

The GHCR package is private by default. To pull it without credentials,
make the package public once (GitHub → your profile → Packages →
`chess-analysis` → Package settings → Change visibility). A deployment
that pulls from a self-hosted registry keeps whatever image was pushed
there: point it at `ghcr.io/<owner>/chess-analysis:latest` if you want it
to follow the automatic builds.

Full guide (TrueNAS Scale custom app, self-signed HTTPS, insecure-registry
script, data backup): **[docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)**

## Docs

| | |
|---|---|
| [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | Engine, classification, accuracy, openings, state, analysis store, settings, testing |
| [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) | Registries, TrueNAS Scale, certificates, SQLite backup |
| [docs/SECURITY-AUDIT.md](./docs/SECURITY-AUDIT.md) | Secret scan, hardening, residual risks |
| [docs/STATS-ROADMAP.md](./docs/STATS-ROADMAP.md) | Stats metrics: research behind each one, what shipped, non-goals |
| [docs/FEATURE-PUZZLES.md](./docs/FEATURE-PUZZLES.md) | Puzzles from your own games: selection + validation design |
| [docs/FEATURE-OPENINGS.md](./docs/FEATURE-OPENINGS.md) | Openings study: study tree, frontier variants, progress |
| [docs/PRE-PUBLISH-CHECKLIST.md](./docs/PRE-PUBLISH-CHECKLIST.md) | Final publish report |

## License

App code: **MIT** ([LICENSE](./LICENSE)). Third-party components keep their
own licenses: the **Stockfish** engine (WASM, driven over UCI in a worker) is
**GPL-3.0**, the Staunty pieces and opening names (Lichess) are **CC0**,
chess.js is **BSD-2-Clause**, everything else MIT. Game history comes from
the public chess.com APIs (credited in the app footer).
