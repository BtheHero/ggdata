// Tells search engines (IndexNow: Bing, Yandex, Naver, Seznam...) which English game pages changed price, so they don't show
// an old one until their next visit. The last step of the Game pages workflow, when the new pages are up.
//
//   node jobs/indexnow.mjs <data dir> <site dir>      INDEXNOW_DRY=1: only says what it would send, saves nothing
//
// Only the pages the site's sitemaps offer (gtracker lib/gamepage.js indexable), and only those whose US price or regular
// price isn't the one last sent, or that are new: IndexNow is for changes, and every address sent brings several crawlers to
// the site. At most INDEXNOW_DAILY a day (500), the best known games first; the rest wait for the next runs.
// The first run sends the last 2 days' price changes and notes the price of every other page.
//
// The key is the site's own file (gtracker <key>.txt), read from its checkout: this repository and its logs are public, and
// whoever has the key can send addresses for the site, so it is never logged. What was sent is in R2, private/indexnow.json
// (outside data/, which the site serves).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const env = process.env, DRY = env.INDEXNOW_DRY === "1", DAILY = env.INDEXNOW_DAILY ? Number(env.INDEXNOW_DAILY) : 500;
const API = env.INDEXNOW_API || "https://api.indexnow.org/indexnow", STATE = "s3://ggdata/private/indexnow.json";
const [dataDir, siteDir] = process.argv.slice(2);
if (!dataDir || !siteDir) { console.log("usage: node jobs/indexnow.mjs <data dir> <site dir>"); process.exit(1); }
if (!(DAILY >= 0)) { console.log("INDEXNOW_DAILY isn't a number"); process.exit(1); }
const { SITE, SHARD_COUNT, pageUrl, indexable, addOnPopupOnly } = await import(pathToFileURL(path.resolve(siteDir, "lib/gamepage.js")).href);

const keys = fs.readdirSync(siteDir).filter(f => /^[0-9a-f]{32}\.txt$/.test(f));
if (keys.length !== 1) { console.log(`IndexNow: ${keys.length} key files in the site's folder instead of one, nothing sent`); process.exit(0); }
const key = keys[0].slice(0, -4);

// ---------- what was sent before ----------
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "indexnow-")), "state.json");
const aws = args => execFileSync("aws", [...args, "--endpoint-url", env.R2, "--only-show-errors"], { stdio: ["ignore", "inherit", "pipe"], encoding: "utf8" });
// null: never ran. Any other failure stops the job: taken for a first run, it would forget the changes still waiting
function load() {
  try { aws(["s3", "cp", STATE, tmp]); } catch (e) {
    if (/\b404\b|NoSuchKey|does not exist/i.test(String(e.stderr))) return null;
    throw new Error("couldn't read what was sent before: " + String(e.stderr || e.message).trim());
  }
  return JSON.parse(fs.readFileSync(tmp, "utf8"));
}
const old = load(), now = Date.now(), today = new Date(now).toISOString().slice(0, 10);
const state = { day: today, sent: old && old.day === today ? old.sent : 0, games: { ...(old && old.games) } };

// ---------- the pages whose price changed ----------
// (as the page shows it: a sale whose end has passed is over, whatever the data still says)
const priceOf = g => {
  const over = g.e && Date.parse(g.e) <= now && g.m > 0;
  return `${(!over && g.pr) || g.m || 0}/${g.m || g.pr || 0}`;
};
const since = Number(new Date(now - 2 * 864e5).toISOString().slice(0, 10).replace(/-/g, ""));
const justChanged = g => { const h = (g.h || []).at(-1); return !!h && Number(h[0]) >= since; };
const waiting = [];
let pages = 0;
for (const plat of ["xbox", "ps"]) for (let n = 0; n < SHARD_COUNT; n++) {
  const f = path.join(dataDir, `${plat}_games_${n}.json`);
  if (!fs.existsSync(f)) continue;
  for (const [id, g] of Object.entries(JSON.parse(fs.readFileSync(f, "utf8")).games || {})) {
    if (!g || !g.t || g.a || g.x || addOnPopupOnly(g) || !indexable(g, now)) continue;
    pages++;
    const k = plat + "/" + id, price = priceOf(g);
    if (state.games[k] === price) continue;
    if (!old && !justChanged(g)) { state.games[k] = price; continue; }
    waiting.push({ k, price, url: SITE + pageUrl(plat, id, g.t), addon: g.kd ? 1 : 0, rc: (g.ra && g.ra[1]) || 0 });
  }
}
if (!pages) { console.log("IndexNow: no game pages in the data, nothing sent"); process.exit(1); }
waiting.sort((a, b) => a.addon - b.addon || b.rc - a.rc);
const batch = waiting.slice(0, Math.min(10000, Math.max(0, DAILY - state.sent)));   // (10,000: the most IndexNow takes at once)
console.log(`IndexNow: ${pages} English game pages, ${waiting.length} changed since they were last sent, ${state.sent} sent earlier today (at most ${DAILY} a day)`);
if (DRY) { batch.slice(0, 20).forEach(b => console.log(`  ${b.url} ${b.price}`)); console.log(`Would send ${batch.length}`); process.exit(0); }

// ---------- sending ----------
let failed = 0;
if (batch.length) {
  let status = 0, text = "";
  try {
    const r = await fetch(API, { method: "POST", headers: { "content-type": "application/json; charset=utf-8" }, signal: AbortSignal.timeout(30000),
      body: JSON.stringify({ host: new URL(SITE).host, key, keyLocation: `${SITE}/${key}.txt`, urlList: batch.map(b => b.url) }) });
    status = r.status; text = await r.text().catch(() => "");
  } catch (e) { text = e.message; }
  if (status === 200 || status === 202) {   // (202: taken, the key still to be checked)
    batch.forEach(b => { state.games[b.k] = b.price; });
    state.sent += batch.length;
    console.log(`Sent ${batch.length} (${status}${status === 202 ? ": the key is still being checked" : ""}); ${waiting.length - batch.length} wait for the next runs`);
  } else {
    // these stay waiting. A refusal won't fix itself, so the run fails to show it; too many requests or no answer may pass by the next run
    console.log(`Not sent: ${status || "no answer"} ${text.split(key).join("<key>").slice(0, 300)}`);
    if (status === 403) console.log("(403: IndexNow couldn't read the site's key file. A Cloudflare rule may be stopping it)");
    failed = status >= 400 && status < 500 && status !== 429 ? 1 : 0;
  }
} else console.log("Nothing to send");
// (saved after a failure too: the first run's prices, and the changes still waiting, which it doesn't list)
fs.writeFileSync(tmp, JSON.stringify(state));
aws(["s3", "cp", tmp, STATE, "--content-type", "application/json"]);
process.exit(failed);
