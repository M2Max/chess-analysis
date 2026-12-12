// README screenshots for the Fjord UI. Run manually while the API (:3000) and
// vite (:5173) are up: `bun scripts/shots.mjs` (or `node`). Needs a tracked
// player in the local DB; PLAYER selects it (default: Mamox43).
//
// Override with env vars: BASE, CHROME_PATH, PLAYER.
// Desktop 1440x1000, mobile 390x844, light by default plus one Polar night
// review. The review shots use `?demo`, so the published images never depend
// on the selected player's games.
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:5173";
const PLAYER = process.env.PLAYER ?? "Mamox43";
const EXE = process.env.CHROME_PATH;
const OUT = "images";
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const settings = (theme) =>
  JSON.stringify({
    engine: "lite",
    threads: 1,
    flip: false,
    showArrow: true,
    analysis: "fast",
    lang: "it",
    theme,
  });

const browser = await chromium.launch({
  ...(EXE ? { executablePath: EXE } : {}),
  headless: true,
  args: ["--no-sandbox"],
});

/** A page with Fjord light or Polar night pre-seeded in localStorage. */
async function pageFor(viewport, theme) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(
    ([key, value]) => localStorage.setItem(key, value),
    ["chess-analysis.settings.v2", settings(theme)],
  );
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR:", String(e).slice(0, 200)));
  const cdp = await ctx.newCDPSession(page);
  const shot = async (name) => {
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(`${OUT}/${name}.png`, Buffer.from(data, "base64"));
    console.log(`${name}.png`);
  };
  return { ctx, page, shot };
}

// ------------------------------ desktop ------------------------------
{
  const { ctx, page, shot } = await pageFor({ width: 1440, height: 1000 }, "light");

  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector("text=Giocatori", { timeout: 60000 });
  await sleep(700);
  await shot("home-light");

  // games: the PLAYER row when present, otherwise the first tracked player
  const named = page.locator("li button", { hasText: PLAYER }).first();
  const playerRow = (await named.count()) > 0 ? named : page.locator("li button").first();
  await playerRow.click();
  await page.waitForSelector("main li button", { timeout: 60000 });
  await sleep(900);
  await shot("games-light");

  // review: offline demo game, full analysis in the browser
  await page.goto(`${BASE}/?demo`, { waitUntil: "networkidle" });
  await page.waitForSelector("#chessboard-square-a8", { timeout: 60000 });
  await sleep(10000);
  await shot("review-light");

  // `?demo` is a full page load: go home and reselect the player
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector("text=Giocatori", { timeout: 60000 });
  await sleep(400);
  const namedAgain = page.locator("li button", { hasText: PLAYER }).first();
  const rowAgain = (await namedAgain.count()) > 0 ? namedAgain : page.locator("li button").first();
  await rowAgain.click();
  await sleep(900);

  // progress: resumable 30-day run entry card
  await page.locator("nav button", { hasText: "Progressi" }).first().click();
  await sleep(700);
  await shot("progress-light");

  // study hub, then openings; the second "Apri" opens the puzzle hub
  await page.locator("nav button", { hasText: "Studio" }).first().click();
  await sleep(500);
  await shot("study-light");
  await page.locator("main button", { hasText: "Apri" }).first().click();
  await sleep(1200);
  await shot("openings-light");
  await page.locator("nav button", { hasText: "Studio" }).first().click();
  await sleep(400);
  await page.locator("main button", { hasText: "Apri" }).nth(1).click();
  await sleep(1200);
  const playPuzzle = page.locator("main button", { hasText: "Gioca puzzle" }).first();
  if ((await playPuzzle.count()) > 0 && (await playPuzzle.isEnabled())) {
    await playPuzzle.click();
    await sleep(2000);
  }
  await shot("puzzles-light");

  await page.locator("nav button", { hasText: "Impostazioni" }).first().click();
  await sleep(500);
  await shot("settings-light");
  await ctx.close();
}

// --------------------------- polar night ----------------------------
{
  const { ctx, page, shot } = await pageFor({ width: 1440, height: 1000 }, "dark");
  await page.goto(`${BASE}/?demo`, { waitUntil: "networkidle" });
  await page.waitForSelector("#chessboard-square-a8", { timeout: 60000 });
  await sleep(10000);
  await shot("dark-review");
  await ctx.close();
}

// ------------------------------ mobile ------------------------------
{
  const { ctx, page, shot } = await pageFor({ width: 390, height: 900 }, "light");
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector("text=Giocatori", { timeout: 60000 });
  await sleep(700);
  await shot("mobile-home-light");

  await page.goto(`${BASE}/?demo`, { waitUntil: "networkidle" });
  await page.waitForSelector("#chessboard-square-a8", { timeout: 60000 });
  await sleep(10000);
  await shot("mobile-review-light");
  await ctx.close();
}

await browser.close();
console.log("ALL SHOTS DONE");
