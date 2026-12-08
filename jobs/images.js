// The site's own copies of the game art, so pages don't wait on the stores' image servers. PlayStation's server sends a
// phone a picture several times bigger than asked for, Steam's (some PlayStation posters) only has full size, and every
// other server means one more connection for the phone to open before it can show the page.
//
// After each store run, every game's cover and square art (200 and 400 px wide) and its key art (the game page's banner,
// 960 px, the phone size) are made into WebP files in the image bucket (IMG_BUCKET, served at the site's IMG_HOST), at
// an address the site works out from the store's own (gtracker site.js mirrorKey and lib/gamepage.js: keep them the same):
//
//   https://store-images.s-microsoft.com/image/<rest>  ->  x/<rest>/<width>.webp
//   https://image.api.playstation.com/<rest>           ->  p/<rest>/<width>.webp
//   https://shared.steamstatic.com/<rest>              ->  s/<rest>/<width>.webp
//
// Not every game's art is copied: R2's free plan stores 10 GB. Games few people look at keep the store's pictures (the
// site and the app ask for the copy first, and Cloudflare's cache answers a missing one quickly: a zone cache rule keeps
// img.gamedealtrack.com's 404s two hours). Those are the long tail (longTail): fewer than LONG_TAIL_REVIEWS ratings,
// out over LONG_TAIL_DAYS days, not on sale and in no subscription; about 4 in 10 games and add-ons. A game that goes
// on sale or gets reviews has its art copied the next run, and the weekly clean-up deletes the copies of those that
// went back to the tail. Each region's own deals (the price files' extra: a store's deals the US doesn't run) are on
// sale, so theirs are copied too.
//
// The stores give new art a new address, so a copy never needs making again: only art not copied yet is fetched, at most
// IMG_MAX pictures a run (the first runs work through the backlog; later ones only have the new games). What's been made is
// kept in data/img_<plat>.json: {updatedAt, done: [hash, ...], bad: {hash: tries}} (a short hash of each copy's address).
// Art that can't be read three times is left to the store's server (the site falls back to it for a copy that isn't there).
//
// Copies of art no game uses any more (a game gone from the store, art replaced) are deleted about once a week (CLEAN_DAYS),
// so the bucket doesn't keep growing: R2's free plan stores 10 GB, and the copies were already 3.6 GB of it. The workflow
// lists the bucket and passes the list; the copies both stores' data no longer asks for are written out to be deleted, and
// their hashes leave the lists of copies (a game that comes back has its art copied again). It deletes nothing when the
// game data looks incomplete, or when it would delete more than CLEAN_MAX of the bucket (a share; a mistake, not churn;
// the first clean-up after the long tail stopped being copied deletes about 4 in 10).
//
//   node jobs/images.js xbox|ps <out dir>               (files to upload in <out dir>, the list in data/)
//   node jobs/images.js clean-due                        (prints yes when a clean-up is due: listing the bucket costs)
//   node jobs/images.js clean <bucket listing> <out>     (<out>: the keys to delete, one per line)
const fs = require("fs"), path = require("path"), crypto = require("crypto");
// (only the copying needs it: the clean-up runs without)
let sharp;

const DATA = path.resolve(process.env.DATA_DIR || "data");
const MODE = process.argv[2], plat = MODE === "ps" ? "ps" : "xbox", OUT = path.resolve(process.argv[3] || "img-out");
const CLEAN_DAYS = Number(process.env.CLEAN_DAYS) || 7, CLEAN_MAX = Number(process.env.CLEAN_MAX) || 0.6;
const MAX = Number(process.env.IMG_MAX) || 12000, CONCURRENCY = 16, SHARDS = 64, TRIES = 3;
const ART = [400, 200], HERO = [960];
const LONG_TAIL_REVIEWS = Number(process.env.LONG_TAIL_REVIEWS) || 100, LONG_TAIL_DAYS = Number(process.env.LONG_TAIL_DAYS) || 30;   // (the widest first: it is the one fetched)

const XB = "https://store-images.s-microsoft.com/image/", PS = "https://image.api.playstation.com/", STEAM = "https://shared.steamstatic.com/";
const fullUrl = u => !u ? "" : u.startsWith("http") ? u : u[0] === "~" ? PS + "vulcan/ap/rnd/" + u.slice(1) : XB + u;
// a copy's address in the bucket, without the width; "" for art kept only on the store's server
const SAFE = /^[A-Za-z0-9._~\/-]+$/;
function mirrorKey(u) {
  const m = /^(https:\/\/store-images\.s-microsoft\.com\/image\/|https:\/\/image\.api\.playstation\.com\/|https:\/\/shared\.steamstatic\.com\/)(.+)$/.exec(u);
  if (!m || !SAFE.test(m[2]) || m[2].includes("..")) return "";
  return (m[1] === XB ? "x/" : m[1] === PS ? "p/" : "s/") + m[2];
}
// the store's picture at this width (PlayStation's needs the height too, or it sends a bigger one; Steam's has one size)
const sourceAt = (u, w) => u.startsWith(XB) ? u + "?w=" + w : u.startsWith(PS) ? u + "?w=" + w + "&h=4000" : u;
const hash = k => crypto.createHash("sha1").update(k).digest("base64url").slice(0, 12);

const read = f => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8")); } catch (e) { return null; } };

// a game few people look at (see the top): its art stays on the store's server
function longTail(g, now) {
  const ratings = g.ra ? Number(g.ra[1]) || 0 : 0, out = Date.parse(g.r || "");
  if (ratings >= LONG_TAIL_REVIEWS || !out || now - out < LONG_TAIL_DAYS * 864e5) return false;
  if (Number(g.pr) < Number(g.m) || (g.s && g.s.length) || (g.ti && g.ti.length)) return false;   // on sale; in a subscription
  return true;
}

// what should be copied: [url, key, widths], the games before their add-ons, each picture once
function wanted(plat) {
  const now = Date.now();
  const games = [], addons = [], seen = new Set();
  const add = (list, u, widths) => {
    u = fullUrl(u);
    const k = u && !u.includes("?") ? mirrorKey(u) : "";
    if (k && !seen.has(k)) { seen.add(k); list.push([u, k, widths]); }
  };
  for (let n = 0; n < SHARDS; n++) {
    const d = read(`${plat}_games_${n}.json`), media = read(`media/${plat}-${n}.json`);
    const gs = (d && d.games) || {}, ms = (media && media.games) || {};
    for (const id of Object.keys(gs)) {
      const g = gs[id];
      if (!g || g.a || g.x || longTail(g, now)) continue;   // (an edition that has another game's page, or a page that's gone)
      const list = g.kd ? addons : games;
      add(list, g.i, ART); add(list, g.q, ART);
      const h = (ms[id] && ms[id].h) || (g.md && g.md.h);   // (md: a regional product's own, jobs/ps-regional.js)
      if (h) add(list, h, HERO);
    }
  }
  // each region's own deals (the site's copies of the price files: data/site/<plat>_prices_<code>.json)
  const extra = [], dir = path.join(DATA, "site");
  (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter(f => f.startsWith(plat + "_prices_")).sort().forEach(f => {
    ((read("site/" + f) || {}).extra || []).forEach(x => { add(extra, x.sq, ART); add(extra, x.image, ART); });
  });
  return games.concat(extra, addons);
}

// The copies to delete: those in the bucket listing (`aws s3 ls --recursive`: the key last on each line) that neither
// store's data asks for. Returns null when it isn't time yet or something looks wrong (then nothing is deleted).
const cleanDue = () => { const at = (read("img_clean.json") || {}).at; return !at || Date.now() - Date.parse(at) >= CLEAN_DAYS * 864e5; };
function toClean(listing) {
  const keep = new Set(), missing = [];
  for (const p of ["xbox", "ps"]) {
    for (let n = 0; n < SHARDS; n++) if (!fs.existsSync(path.join(DATA, `${p}_games_${n}.json`))) missing.push(`${p}_games_${n}.json`);
    if (!fs.existsSync(path.join(DATA, "site", `${p}_prices_JP.json`)) && !fs.existsSync(path.join(DATA, "site", `${p}_prices_UK.json`))) missing.push(`site/${p}_prices_*.json`);
    wanted(p).forEach(([, k, widths]) => widths.forEach(w => keep.add(k + "/" + w + ".webp")));
  }
  if (missing.length) { console.log("Clean-up skipped: game data missing (" + missing.slice(0, 5).join(", ") + ")"); return null; }
  const keys = listing.split("\n").map(l => l.trim().split(/\s+/).pop()).filter(k => k && /\.webp$/.test(k));
  const gone = keys.filter(k => !keep.has(k));
  console.log(`Clean-up: ${keys.length} copies in the bucket, ${keep.size} wanted, ${gone.length} no longer used`);
  if (!keys.length || gone.length > keys.length * CLEAN_MAX) {
    console.log(`Clean-up skipped: it would delete more than ${CLEAN_MAX * 100}% of the bucket (set CLEAN_MAX to allow it)`);
    return null;
  }
  return gone;
}

async function copy([u, k, widths]) {
  const r = await fetch(sourceAt(u, widths[0]), { headers: { accept: "image/jpeg,image/png,image/*;q=0.5", "user-agent": "Mozilla/5.0 (compatible; GameDealTrack images)" }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const src = Buffer.from(await r.arrayBuffer());
  sharp = sharp || require("sharp");
  for (const w of widths) {
    const out = path.join(OUT, k, w + ".webp");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await sharp(src).rotate().resize({ width: w, withoutEnlargement: true }).webp({ quality: 72, effort: 5 }).toFile(out);
  }
}

function clean(listingFile, outFile) {
  const gone = toClean(fs.readFileSync(listingFile, "utf8"));
  if (!gone) return;
  fs.writeFileSync(outFile, gone.join("\n") + (gone.length ? "\n" : ""));
  // (a copy whose hash stays listed would never be made again, so the hashes of the deleted ones leave the lists)
  const dropped = new Set(gone.map(k => hash(k.replace(/\/\d+\.webp$/, ""))));
  for (const p of ["xbox", "ps"]) {
    const list = read(`img_${p}.json`);
    if (!list) continue;
    list.done = (list.done || []).filter(h => !dropped.has(h));
    fs.writeFileSync(path.join(DATA, `img_${p}.json`), JSON.stringify(list));
  }
  fs.writeFileSync(path.join(DATA, "img_clean.json"), JSON.stringify({ at: new Date().toISOString(), deleted: gone.length }));
}

if (MODE === "clean-due") { console.log(cleanDue() ? "yes" : "no"); return; }
if (MODE === "clean") { clean(process.argv[3], process.argv[4]); return; }

(async () => {
  const list = read(`img_${plat}.json`) || {}, done = new Set(list.done || []), bad = list.bad || {};
  const all = wanted(plat);
  const todo = all.filter(([, k]) => !done.has(hash(k)) && (bad[hash(k)] || 0) < TRIES);
  const now = todo.slice(0, MAX);
  console.log(`Images (${plat}): ${all.length} pictures, ${all.length - todo.length} copied or given up on, ${todo.length} to do, ${now.length} this run`);
  let ok = 0, failed = 0, i = 0;
  const worker = async () => {
    while (i < now.length) {
      const job = now[i++], h = hash(job[1]);
      try { await copy(job); done.add(h); delete bad[h]; ok++; }
      catch (e) { bad[h] = (bad[h] || 0) + 1; failed++; if (failed <= 10) console.log("  not copied: " + job[0] + " (" + e.message + ")"); }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  fs.writeFileSync(path.join(DATA, `img_${plat}.json`), JSON.stringify({ updatedAt: new Date().toISOString(), done: [...done], bad }));
  console.log(`Images (${plat}): ${ok} copied, ${failed} failed, ${todo.length - now.length} left for the next runs`);
})().catch(e => { console.error(e); process.exit(1); });
