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
// The stores give new art a new address, so a copy never needs making again: only art not copied yet is fetched, at most
// IMG_MAX pictures a run (the first runs work through the backlog; later ones only have the new games). What's been made is
// kept in data/img_<plat>.json: {updatedAt, done: [hash, ...], bad: {hash: tries}} (a short hash of each copy's address).
// Art that can't be read three times is left to the store's server (the site falls back to it for a copy that isn't there).
//
//   node jobs/images.js xbox|ps <out dir>     (files to upload in <out dir>, the list in data/)
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const sharp = require("sharp");

const DATA = path.resolve(process.env.DATA_DIR || "data");
const plat = process.argv[2] === "ps" ? "ps" : "xbox", OUT = path.resolve(process.argv[3] || "img-out");
const MAX = Number(process.env.IMG_MAX) || 12000, CONCURRENCY = 16, SHARDS = 64, TRIES = 3;
const ART = [400, 200], HERO = [960];   // (the widest first: it is the one fetched)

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

// what should be copied: [url, widths], the games before their add-ons, each picture once
function wanted() {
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
      if (!g || g.a || g.x) continue;   // (an edition that has another game's page, or a page that's gone)
      const list = g.kd ? addons : games;
      add(list, g.i, ART); add(list, g.q, ART);
      if (ms[id] && ms[id].h) add(list, ms[id].h, HERO);
    }
  }
  return games.concat(addons);
}

async function copy([u, k, widths]) {
  const r = await fetch(sourceAt(u, widths[0]), { headers: { accept: "image/jpeg,image/png,image/*;q=0.5", "user-agent": "Mozilla/5.0 (compatible; GameDealTrack images)" }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const src = Buffer.from(await r.arrayBuffer());
  for (const w of widths) {
    const out = path.join(OUT, k, w + ".webp");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await sharp(src).rotate().resize({ width: w, withoutEnlargement: true }).webp({ quality: 72, effort: 5 }).toFile(out);
  }
}

(async () => {
  const list = read(`img_${plat}.json`) || {}, done = new Set(list.done || []), bad = list.bad || {};
  const all = wanted();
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
  // (copies of art no game uses any more are left in the bucket: they're small, and a game can come back)
  fs.writeFileSync(path.join(DATA, `img_${plat}.json`), JSON.stringify({ updatedAt: new Date().toISOString(), done: [...done], bad }));
  console.log(`Images (${plat}): ${ok} copied, ${failed} failed, ${todo.length - now.length} left for the next runs`);
})().catch(e => { console.error(e); process.exit(1); });
