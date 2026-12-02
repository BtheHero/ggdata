// Posts deals to social media: Bluesky, Facebook, Instagram, Pinterest and X (Twitter).
//
//   node jobs/social.js deals xbox|ps   after each store run: the big deals on well-known, well-reviewed games (a deep
//                                       discount, a high Metascore, many store ratings), each game once every REPOST_DAYS;
//                                       SOCIAL_DAILY deals a day per store (default 2), spread through the day
//   node jobs/social.js weekly          once a week: the week's 5 best deals on Xbox and on PlayStation (data/weekly/…)
//   node jobs/social.js next            every hour: posts the next waiting post, if the last one is far enough behind
//
// The first two don't post: they queue (see "the queue" below), so posts go out one at a time through the day instead
// of several back to back. SOCIAL_NOW=1 posts right away instead (the weekly roundup's manual runs).
//
// What was posted is kept in data/social/<xbox|ps|weekly>-posted.json (uploaded with the other files), so a deal isn't
// posted again on the next run. One file per job, so the Xbox and PlayStation runs can't overwrite each other's.
//
// Each network posts only when its secrets are set; the others are skipped. SOCIAL_DRY_RUN=1 prints the posts and sends
// nothing (and remembers nothing). Secrets (GitHub repository secrets), see SOCIAL.md:
//   Bluesky    BSKY_HANDLE, BSKY_APP_PASSWORD
//   Facebook   FB_PAGE_ID, FB_PAGE_TOKEN (a never-expiring Page token)
//   Instagram  IG_USER_ID (the Instagram business account linked to the Facebook page; uses FB_PAGE_TOKEN)
//   Pinterest  BUFFER_API_KEY, BUFFER_PINTEREST_CHANNEL_ID (through Buffer; PINTEREST_BOARD_ID picks the board), or else
//              PINTEREST_BOARD_ID, PINTEREST_APP_ID, PINTEREST_APP_SECRET, PINTEREST_REFRESH_TOKEN (or PINTEREST_ACCESS_TOKEN: ~30 days)
//   X          BUFFER_API_KEY, BUFFER_X_CHANNEL_ID (through Buffer), or else X's own API: X_API_KEY, X_API_SECRET,
//              X_ACCESS_TOKEN, X_ACCESS_SECRET (paid per post). Either way at most X_DAILY_CAP posts a day
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const DATA = path.resolve(process.env.DATA_DIR || "data");
const env = Object.assign({}, process.env), DRY = env.SOCIAL_DRY_RUN === "1";
// secrets pasted from a terminal can carry line breaks (a wrapped line), spaces or a note after them: keep just the value
["FB_PAGE_ID", "FB_PAGE_TOKEN", "IG_USER_ID", "BSKY_HANDLE", "PINTEREST_BOARD_ID", "PINTEREST_APP_ID", "PINTEREST_REFRESH_TOKEN",
 "PINTEREST_ACCESS_TOKEN", "BUFFER_API_KEY", "BUFFER_X_CHANNEL_ID", "BUFFER_PINTEREST_CHANNEL_ID", "X_API_KEY", "X_API_SECRET", "X_ACCESS_TOKEN", "X_ACCESS_SECRET"].forEach(k => {
  if (env[k]) env[k] = env[k].replace(/\([^)]*\)/g, "").replace(/[\s"']+/g, "");
});
// a Meta Page token starts with "EAA": drop anything pasted before it (like the "FB_PAGE_TOKEN" label)
if (env.FB_PAGE_TOKEN && env.FB_PAGE_TOKEN.indexOf("EAA") > 0) env.FB_PAGE_TOKEN = env.FB_PAGE_TOKEN.slice(env.FB_PAGE_TOKEN.indexOf("EAA"));
const shape = v => v ? v.length + " characters, " + (/^EAA/.test(v) ? "starts with EAA (good)" : "does NOT start with EAA") : "empty";
const SITE = "https://gamedealtrack.com";
const GRAPH = "https://graph.facebook.com/" + (env.FB_GRAPH_VERSION || "v23.0");
const MIN_PCT = Number(env.SOCIAL_MIN_PCT || 75);       // a deal is posted with at least this discount…
const MIN_MC = Number(env.SOCIAL_MIN_METASCORE || 83);  // …a Metascore of at least this…
const MIN_RATINGS = Number(env.SOCIAL_MIN_RATINGS || 2000);   // …and at least this many ratings in the store
const DAILY = Math.max(1, Number(env.SOCIAL_DAILY || 2));   // deals posted a day on each store (Xbox, PlayStation)
const REPOST_DAYS = 15;   // a game is posted at most once every 15 days on each store
const MAX_AGE_YEARS = 10; // games released longer ago than this aren't posted: old catalog titles draw little interest…
const POPULAR_MAX_AGE_YEARS = 15, POPULAR_RATINGS = 10000;   // …unless they're popular: this many store ratings, up to this old
// a recent game (released at most this many years ago) among the week's top 5 deals is posted from a smaller discount
const TOP_MIN_PCT = Number(env.SOCIAL_TOP_MIN_PCT || 50), TOP_MAX_AGE_YEARS = 2;
const PIN_API = env.PINTEREST_API || "https://api.pinterest.com";   // Trial apps can be pointed at https://api-sandbox.pinterest.com
const X_DAILY_CAP = Number(env.X_DAILY_CAP || 15);      // X bills every post: a cap on the spend
const PLAT = { xbox: { name: "Xbox", tags: ["Xbox", "XboxDeals", "GameDeals"] }, ps: { name: "PlayStation", tags: ["PlayStation", "PSDeals", "GameDeals"] } };

const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8")); } catch (e) { return d; } };
const write = (f, v) => { fs.mkdirSync(path.dirname(path.join(DATA, f)), { recursive: true }); fs.writeFileSync(path.join(DATA, f), JSON.stringify(v)); };
const today = () => new Date().toISOString().slice(0, 10);
const slug = t => String(t || "game").toLowerCase().normalize("NFKD").replace(/[™®©]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "game";
const pageUrl = (plat, id, title) => SITE + "/game/" + plat + "/" + encodeURIComponent(id) + "/" + slug(title);
const money = (n, cur) => (cur && cur !== "USD" ? cur + " " : "$") + Number(n).toFixed(2);
const pctOff = g => Math.round((1 - g.price / g.msrp) * 100);
const fullImg = u => !u ? "" : /^https?:/.test(u) ? u : u[0] === "~" ? "https://image.api.playstation.com/vulcan/ap/rnd/" + u.slice(1)
  : "https://store-images.s-microsoft.com/image/" + u;
// a JPEG of the game's art at a size every network takes (Instagram needs a JPEG; Bluesky needs it under 1 MB)
const jpeg = (u, w) => u ? "https://wsrv.nl/?url=" + encodeURIComponent(u) + "&w=" + w + "&h=" + w + "&fit=contain&cbg=000000&output=jpg&q=85" : "";
// the game's 16:9 art: its hero art (the game page's banner), else its first screenshot, from the media files
// (jobs/media.js); "" when it has neither. jobs/social-card.js looks it up again when it draws (the media job may have
// found it since the deal was queued)
const SHARDS = 64, mediaCache = {};
const shardOf = id => { let h = 0; const s = String(id).toUpperCase(); for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0; return h % SHARDS; };
// a data file: from data/ when this workflow downloaded it, else fetched on its own (outside data/, so it isn't uploaded again)
function load(f) {
  let m = read(f, null);
  if (!m && env.R2) {
    const tmp = path.join(require("os").tmpdir(), "social-" + f.replace(/\//g, "-"));
    try { require("child_process").execFileSync("aws", ["s3", "cp", "s3://ggdata/data/" + f, tmp, "--endpoint-url", env.R2, "--only-show-errors"]);
      m = JSON.parse(fs.readFileSync(tmp, "utf8")); } catch (e) { m = null; }
  }
  return m;
}
// PlayStation media is kept by the game's catalog id (ps_catalog.json row [0]), deals carry the product id (row [13])
let psIds = null;
const psGameId = pid => {
  if (!psIds) { psIds = {}; ((load("ps_catalog.json") || {}).games || []).forEach(r => { if (r[0] && r[13]) psIds[r[13]] = String(r[0]); }); }
  return psIds[pid] || pid;
};
function heroOf(plat, id) {
  const ids = plat === "ps" ? [psGameId(id), id] : [id];
  for (const k of ids) {
    const f = "media/" + plat + "-" + shardOf(k) + ".json";
    if (!(f in mediaCache)) mediaCache[f] = (load(f) || {}).games || {};
    const e = mediaCache[f][k] || mediaCache[f][String(k).toUpperCase()];
    if (e && e.h) return fullImg(e.h);
  }
  for (const k of ids) { const m = mediaCache["media/" + plat + "-" + shardOf(k) + ".json"], e = m[k] || m[String(k).toUpperCase()]; if (e && e.s && e.s[0]) return fullImg(e.s[0]); }
  return "";
}
const wide = (u, w) => u ? "https://wsrv.nl/?url=" + encodeURIComponent(u) + "&w=" + w + "&h=" + Math.round(w * 9 / 16) + "&fit=cover&output=jpg&q=85" : "";
// the picture a network shows: the hero art when the game has one (16:9), else the cover (square)
// the weekly roundup's own pictures (jobs/social-card.js): a tall one (Instagram, Pinterest) and a wide one (Bluesky, Facebook)
const cardOf = (plat, week) => {
  const c = {};
  ["tall", "wide"].forEach(shape => { const name = plat + "-" + week + "-" + shape + ".jpg", file = "social/img/" + name;   // file: in data/
    if (fs.existsSync(path.join(DATA, file))) c[shape] = { file, url: SITE + "/social-img/" + name }; });
  return c.tall || c.wide ? c : null;
};
// the game's poster (its portrait store cover) at w wide and h high, all of it shown (black bars when it's narrower)
const poster = (u, w, h) => u ? "https://wsrv.nl/?url=" + encodeURIComponent(u) + "&w=" + w + "&h=" + h + "&fit=contain&cbg=000000&output=jpg&q=85" : "";
// the picture for a network's shape: "tall" 4:5 (Instagram), "poster" 2:3 (Pinterest), "wide" 16:9 (X, Facebook), "link"
// 1.91:1 (Bluesky's link card). A deal's own picture (jobs/social-card.js deals: the art filling it, with the discount, the
// store's logo and the site) when it has one; else the poster for the tall shapes, the hero art (else the cover) for the wide
const pic = (p, w, shape) => {
  const tall = shape === "tall" || shape === "poster";
  const c = p.card && (p.card[tall ? "tall" : "wide"] || p.card.wide || p.card.tall);
  if (c) return c.url;
  const d = p.pics && p.pics[shape];
  if (d) return d.url;
  if (tall && p.poster) return poster(p.poster, w, Math.round(w * (shape === "poster" ? 1.5 : 1.25)));
  return p.hero ? wide(p.hero, w) : jpeg(p.image, w);
};
const withUtm = (u, src) => u + (u.includes("?") ? "&" : "?") + "utm_source=" + src + "&utm_medium=social";
// the game's Metascore, number of store ratings and release date, from its game page (data/<plat>_games_<n>.json,
// gs/gamepages.gs: mc, ra = [stars, count], r), else the Metascore from <plat>_scores.json. A page that only points to another (a) is followed.
const pageCache = {};
let scoreFile = null;
function reviewsOf(plat, id) {
  let mc = 0, rc = 0, rel = 0;
  const page = k => {
    const f = plat + "_games_" + shardOf(k) + ".json";
    if (!(f in pageCache)) pageCache[f] = (load(f) || {}).games || {};
    return pageCache[f][k] || pageCache[f][String(k).toUpperCase()] || null;
  };
  for (const k of plat === "ps" ? [id, psGameId(id)] : [id]) {
    let g = page(k);
    if (g && g.a && !g.ra && !g.mc) g = page(g.a) || g;
    if (!g) continue;
    mc = mc || (Array.isArray(g.mc) ? Number(g.mc[0]) : Number(g.mc)) || 0;
    rc = Math.max(rc, (g.ra && Number(g.ra[1])) || 0);
    const t = Date.parse(g.r);   // the earliest date found (a placeholder year like 9999 isn't one)
    if (t && Number(String(g.r).slice(0, 4)) < 9000 && (!rel || t < rel)) rel = t;
  }
  if (!mc) {
    if (!scoreFile) scoreFile = load(plat === "ps" ? "ps_scores.json" : "scores.json") || {};
    const v = scoreFile[id] || scoreFile[String(id).toUpperCase()];
    mc = (Array.isArray(v) ? Number(v[0]) : Number(v)) || 0;
  }
  return { mc, rc, rel };
}

// ---------- what to post ----------

const gameKey = t => String(t).toLowerCase().replace(/[™®©]/g, "").replace(/\b(standard|deluxe|ultimate|premium|gold|complete|definitive|digital|special|game of the year|goty|enhanced|anniversary|cross-gen)\b( edition| bundle)?/g, " ")
  .replace(/\bedition\b|\bbundle\b|\(pc\)|\bfor (windows|pc)\b|\bwindows\b|\bpc\b/g, " ")
  .replace(/\b(for )?(xbox series x\|s|xbox series x|xbox one|ps4|ps5)( version)?\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
// how far an edition is from the game's normal one: 0 the normal one, 1 one for an older console only ("STAR WARS
// Jedi: Survivor Xbox One"), 2 a bigger or special edition ("Ultimate Edition", "Deluxe + Vergil", an upgrade or bundle)
const editionRank = t => /\b(edition|bundle|deluxe|ultimate|premium|gold|complete|definitive|goty|game of the year|upgrade|season pass)\b|\+/i.test(t) ? 2
  : /\b(xbox one|ps4)\b/i.test(t) && !/series x|ps5/i.test(t) ? 1 : 0;
const ADDON_TITLE = /\b(season pass|dlc|expansion pass|soundtrack|costume|character pack|add-?on|upgrade|points|coins|currency|v-bucks|crowns)\b/i;
// a deal's text: "Halo: Reach is $9.99 on Xbox (75% off). Deal ends Dec 3." (the link follows it in the post)
const dealText = (plat, name, price, cur, pct, ends) => name + " is " + money(price, cur) + " on " + PLAT[plat].name + " (" + pct + "% off)." +
  (ends && Date.parse(ends) ? " Deal ends " + new Date(ends).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) + "." : "");
// one deal's post (and its picture's facts: jobs/social-card.js deals)
function dealPost(plat, g) {
  const p = { price: Number(g.price), msrp: Number(g.msrp), currency: g.currency || "USD" }, pct = pctOff(p);
  return { key: g.productId, name: g.title, title: g.title + " – " + pct + "% off (" + PLAT[plat].name + ")", head: dealText(plat, g.title, p.price, p.currency, pct, g.saleEnds), line: "",
    url: pageUrl(plat, g.productId, g.title), image: fullImg(g.sq || g.image), poster: fullImg(g.image), hero: heroOf(plat, g.productId), tags: PLAT[plat].tags, ends: g.saleEnds || "",
    deal: { price: p.price, msrp: p.msrp, currency: p.currency, pct, ends: g.saleEnds || "" } };   // for its pictures (jobs/social-card.js deals)
}
// a deal's place in line: its Metascore, discount and popularity (store ratings, on a log scale: 2,000 counts 0,
// 200,000 or more counts fully), each from 0 to 1, weighted. Metascore alone put a sale's dozens of 90+ games ahead of
// well-known games a little lower, and those never got a slot before the sale ended.
const clamp01 = x => Math.max(0, Math.min(1, x));
const rank = g => {
  const pct = (1 - g.price / g.msrp) * 100;
  return .45 * clamp01((g.rev.mc - 80) / 15) + .25 * clamp01((pct - 50) / 45) + .3 * clamp01((Math.log10(g.rev.rc || 1) - Math.log10(2000)) / 2);
};
function dealPosts(plat) {
  // the queue holds at most a day's posts per store: the room left is what this run picks (a game it doesn't pick
  // isn't remembered, so a later run can still post it)
  const sent = read("social/sent.json", { sent: {} }).sent || {};
  const waiting = (read("social/" + plat + "-queue.json", { items: [] }).items || []).filter(it => !sent[it.id] && !stale(it)).length;
  const room = Math.max(0, DAILY - waiting);
  console.log("Social " + plat + ": " + waiting + " waiting in the queue, room for " + room + " (" + DAILY + " a day)");
  const posted = read("social/" + plat + "-posted.json", {});
  const cutoff = new Date(Date.now() - REPOST_DAYS * 864e5).toISOString().slice(0, 10);
  const yearsAgo = n => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - n); return d.getTime(); };
  const oldestT = yearsAgo(MAX_AGE_YEARS), oldestPopularT = yearsAgo(POPULAR_MAX_AGE_YEARS);
  const recent = new Date(); recent.setUTCFullYear(recent.getUTCFullYear() - TOP_MAX_AGE_YEARS); const recentT = recent.getTime();
  const top = weekTop(plat), topIds = new Set(top.map(g => String(g.id))), topKeys = new Set(top.map(g => gameKey(g.title)));
  const sales = read(plat + "_sales.json", { games: [] }).games || [];
  // a game's editions on sale, with their release dates: a later edition ("Fallout 4: Game of the Year Edition", 2017)
  // has its own store date, younger than the game (2015)
  const relsOf = {};
  sales.forEach(g => { const t = Date.parse(g.released || g.releaseDate), k = gameKey(g.title || "");
    if (k && t && Number(String(g.released || g.releaseDate).slice(0, 4)) < 9000) (relsOf[k] = relsOf[k] || []).push(t); });
  // the earliest edition within 5 years of this one: a remake of the same name ("Dead Space", 2023 and 2008) is its own game
  const firstRel = (k, t) => (relsOf[k] || []).reduce((m, x) => x < m && t - x < 5 * 365.25 * 864e5 ? x : m, t);
  const games = sales.filter(g => {
    const price = Number(g.price) || 0, msrp = Number(g.msrp) || 0;
    if (!g.productId || !g.title || !(price > 0) || !(msrp > price) || ADDON_TITLE.test(g.title)) return false;
    if (g.pc) return false;   // PC-only games (Xbox's Windows-only titles) aren't console deals
    if (g.saleEnds && Date.parse(g.saleEnds) <= Date.now() + 6 * 3600e3) return false;   // not one about to end
    if ((posted[g.productId] || "") > cutoff || (posted["t:" + gameKey(g.title)] || "") > cutoff) return false;
    const pct = (1 - price / msrp) * 100;
    if (pct < Math.min(MIN_PCT, TOP_MIN_PCT)) return false;
    g.rev = reviewsOf(plat, g.productId);
    const own = Date.parse(g.released || g.releaseDate);   // the store's date, when the game page has none
    if (!g.rev.rel && own && Number(String(g.released || g.releaseDate).slice(0, 4)) < 9000) g.rev.rel = own;
    if (g.rev.rel) g.rev.rel = firstRel(gameKey(g.title), g.rev.rel);
    // an unknown release date doesn't rule a game out
    if (g.rev.rel && g.rev.rel < (g.rev.rc >= POPULAR_RATINGS ? oldestPopularT : oldestT)) return false;
    // below the usual discount: only a game in the week's top 5 released in the last 2 years (a known date)
    if (pct < MIN_PCT && !(g.rev.rel >= recentT && (topIds.has(String(g.productId)) || topKeys.has(gameKey(g.title))))) return false;
    return g.rev.mc >= MIN_MC && g.rev.rc >= MIN_RATINGS;
  }).sort((a, b) => rank(b) - rank(a) || b.rev.mc - a.rev.mc);
  // one edition per game, in the order of its best edition, posting the normal edition when it's on sale and passes
  // (else the cheapest other one): people look for "Red Dead Redemption 2", not its Ultimate Edition
  const byKey = new Map();
  games.forEach(g => { const k = gameKey(g.title); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(g); });
  const picked = [];
  for (const eds of byKey.values()) {
    if (picked.length >= room) break;
    picked.push(eds.slice().sort((a, b) => editionRank(a.title) - editionRank(b.title) || a.msrp - b.msrp)[0]);
  }
  return {
    posts: picked.map(g => dealPost(plat, g)),
    remember: keys => { picked.filter(g => keys.includes(g.productId)).forEach(g => { posted[g.productId] = posted["t:" + gameKey(g.title)] = today(); });
      Object.keys(posted).forEach(k => { if (posted[k] < cutoff) delete posted[k]; });
      write("social/" + plat + "-posted.json", posted); }
  };
}

// the week's 5 best deals still on sale, as the weekly roundup posts them (and jobs/social-card.js draws them)
function weekTop(plat) {
  const idx = read("weekly/" + plat + "-index.json", { weeks: [] }), wk = (idx.weeks || [])[0];
  if (!wk) return [];
  const games = (read("weekly/" + plat + "-" + wk.week + ".json", { games: [] }).games || [])
    .filter(g => !g.pc && !(g.ends && Date.parse(g.ends) <= Date.now())).slice(0, 5);
  return Object.assign(games, { wk });
}
function weeklyPosts() {
  // a manual run (SOCIAL_NOW) is remembered apart ("m:<plat>"), so a test during the week doesn't stop Sunday's post
  const posted = read("social/weekly-posted.json", {}), posts = [], mark = plat => (env.SOCIAL_NOW === "1" ? "m:" : "") + plat;
  for (const plat of ["xbox", "ps"]) {
    const top = weekTop(plat), wk = top.wk;
    if (!wk || (posted[mark(plat)] === wk.week && env.SOCIAL_FORCE !== "1")) continue;   // SOCIAL_FORCE=1: post again (a manual test)
    if (top.length < 3) continue;
    posts.push({ key: plat, week: wk.week, title: "This week's best " + PLAT[plat].name + " deals",
      head: "🎮 This week's best " + PLAT[plat].name + " deals\n",   // a blank line before the list
      line: top.map((g, i) => (i + 1) + ". " + g.title + " " + money(g.price, g.currency) + " (-" + pctOff(g) + "%)").join("\n"),
      url: SITE + "/best-deals/" + plat, image: fullImg(top[0].sq || top[0].image), hero: heroOf(plat, top[0].id), card: cardOf(plat, wk.week), tags: PLAT[plat].tags });
  }
  return { posts, remember: keys => { posts.filter(p => keys.includes(p.key)).forEach(p => { posted[mark(p.key)] = p.week; }); write("social/weekly-posted.json", posted); } };
}

// ---------- the networks ----------

const graphemes = s => [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)].length;
function fit(parts, max) {   // head, line and hashtags; when too long, without the hashtags, then shortening the line
  let [head, line, tail] = parts;
  const text = () => [head, line, tail].filter(Boolean).join("\n");
  if (graphemes(text()) > max) tail = "";   // the hashtags go first, then the line's last parts
  while (graphemes(text()) > max && line.includes("\n")) line = line.split("\n").slice(0, -1).join("\n");
  return text();
}
async function ok(res, what) {
  const body = await res.text();
  if (!res.ok) throw new Error(what + " " + res.status + ": " + body.slice(0, 300));
  try { return JSON.parse(body); } catch (e) { return body; }
}

const NETWORKS = {
  bluesky: {
    ready: () => env.BSKY_HANDLE && env.BSKY_APP_PASSWORD,
    async post(p) {
      const host = env.BSKY_PDS || "https://bsky.social";
      const s = await ok(await fetch(host + "/xrpc/com.atproto.server.createSession", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ identifier: env.BSKY_HANDLE, password: env.BSKY_APP_PASSWORD }) }), "Bluesky login");
      const auth = { authorization: "Bearer " + s.accessJwt };
      const text = fit([p.head, p.line, p.tags.map(t => "#" + t).join(" ")], 300);
      // hashtags as facets (byte offsets), so they're clickable
      const facets = [], enc = new TextEncoder();
      for (const m of text.matchAll(/#(\w+)/g)) {
        const start = enc.encode(text.slice(0, m.index)).length;
        facets.push({ index: { byteStart: start, byteEnd: start + enc.encode(m[0]).length }, features: [{ $type: "app.bsky.richtext.facet#tag", tag: m[1] }] });
      }
      const external = { uri: withUtm(p.url, "bluesky"), title: p.title, description: "Price history, deal score and where to play on GameDealTrack" };
      if (p.card || p.image) {
        try {
          // the roundup's picture: from its file when this run has it (data/social/img), else from the site
          const card = p.card && (p.card.wide || p.card.tall), local = card && path.join(DATA, card.file);
          const img = local && fs.existsSync(local) ? null : await fetch(card ? card.url : pic(p, 1200, "link"));
          const bytes = img ? (img.ok ? Buffer.from(await img.arrayBuffer()) : null) : fs.readFileSync(local);
          if (bytes) {
            const blob = await ok(await fetch(host + "/xrpc/com.atproto.repo.uploadBlob", { method: "POST",
              headers: Object.assign({ "content-type": "image/jpeg" }, auth), body: bytes }), "Bluesky image");
            external.thumb = blob.blob;
          }
        } catch (e) { console.log("  Bluesky: no image (" + e.message + ")"); }
      }
      const r = await ok(await fetch(host + "/xrpc/com.atproto.repo.createRecord", { method: "POST", headers: Object.assign({ "content-type": "application/json" }, auth),
        body: JSON.stringify({ repo: s.did, collection: "app.bsky.feed.post", record: { $type: "app.bsky.feed.post", text, facets, createdAt: new Date().toISOString(),
          langs: ["en"], embed: { $type: "app.bsky.embed.external", external } } }) }), "Bluesky post");
      return r.uri;
    }
  },

  facebook: {
    ready: () => env.FB_PAGE_ID && env.FB_PAGE_TOKEN,
    async post(p) {
      const message = [p.head, p.line, withUtm(p.url, "facebook"), "", p.tags.map(t => "#" + t).join(" ")].filter((x, i) => x || i === 3).join("\n");
      const body = new URLSearchParams({ access_token: env.FB_PAGE_TOKEN });
      // wide: Facebook's desktop feed puts black bars beside a portrait picture
      if (p.card || p.image) { body.set("url", pic(p, 1600, "wide")); body.set("caption", message); }
      else { body.set("message", message); body.set("link", withUtm(p.url, "facebook")); }
      const r = await ok(await fetch(GRAPH + "/" + env.FB_PAGE_ID + (p.card || p.image ? "/photos" : "/feed"), { method: "POST", body }), "Facebook");
      return r.post_id || r.id;
    }
  },

  instagram: {
    ready: () => env.IG_USER_ID && env.FB_PAGE_TOKEN,
    async post(p) {
      if (!p.card && !p.image) throw new Error("Instagram needs an image");
      // links in captions aren't clickable on Instagram: point to the link in the bio
      const caption = [[p.head, p.line].filter(Boolean).join("\n"), "Link in bio: gamedealtrack.com", p.tags.concat(["VideoGames", "Gaming"]).map(t => "#" + t).join(" ")].join("\n\n");
      const c = await ok(await fetch(GRAPH + "/" + env.IG_USER_ID + "/media", { method: "POST",
        body: new URLSearchParams({ image_url: pic(p, 1080, "tall"), caption, access_token: env.FB_PAGE_TOKEN }) }), "Instagram upload");
      for (let i = 0; i < 12; i++) {   // the image is fetched and processed by Instagram first
        const st = await ok(await fetch(GRAPH + "/" + c.id + "?fields=status_code&access_token=" + encodeURIComponent(env.FB_PAGE_TOKEN)), "Instagram status");
        if (st.status_code === "FINISHED") break;
        if (st.status_code === "ERROR" || st.status_code === "EXPIRED") throw new Error("Instagram couldn't process the image (" + st.status_code + ")");
        await new Promise(r => setTimeout(r, 5000));
      }
      const r = await ok(await fetch(GRAPH + "/" + env.IG_USER_ID + "/media_publish", { method: "POST",
        body: new URLSearchParams({ creation_id: c.id, access_token: env.FB_PAGE_TOKEN }) }), "Instagram publish");
      return r.id;
    }
  },

  pinterest: {
    // a refresh token (with the app's id and secret) lasts a year; PINTEREST_ACCESS_TOKEN alone works until it expires (about 30 days)
    // or through Buffer: BUFFER_API_KEY and BUFFER_PINTEREST_CHANNEL_ID (the board: PINTEREST_BOARD_ID, else the channel's first board)
    ready: () => (env.BUFFER_API_KEY && env.BUFFER_PINTEREST_CHANNEL_ID) || env.PINTEREST_BOARD_ID && ((env.PINTEREST_APP_ID && env.PINTEREST_APP_SECRET && env.PINTEREST_REFRESH_TOKEN) || env.PINTEREST_ACCESS_TOKEN),
    token: env.PINTEREST_REFRESH_TOKEN ? null : env.PINTEREST_ACCESS_TOKEN || null,
    async post(p) {
      if (!p.card && !p.image) throw new Error("Pinterest needs an image");
      const link = withUtm(p.url, "pinterest"), description = ([p.head, p.line].filter(Boolean).join("\n") + "\n" + p.tags.map(t => "#" + t).join(" ")).slice(0, 500);
      const image = p.card || p.poster || p.pics ? pic(p, 1000, "poster") : jpeg(p.image, 1000);
      if (env.BUFFER_API_KEY && env.BUFFER_PINTEREST_CHANNEL_ID) {
        if (!this.board) this.board = await bufferBoard(env.BUFFER_PINTEREST_CHANNEL_ID, env.PINTEREST_BOARD_ID);
        return viaBuffer(env.BUFFER_PINTEREST_CHANNEL_ID, description, image, p.title,
          { pinterest: { boardServiceId: this.board, title: p.title.slice(0, 100), url: link } });
      }
      if (!this.token) {   // access tokens last 30 days, the refresh token a year: get a fresh one each run
        const t = await ok(await fetch(PIN_API + "/v5/oauth/token", { method: "POST",
          headers: { authorization: "Basic " + Buffer.from(env.PINTEREST_APP_ID + ":" + env.PINTEREST_APP_SECRET).toString("base64"),
            "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: env.PINTEREST_REFRESH_TOKEN }) }), "Pinterest token");
        this.token = t.access_token;
      }
      const r = await ok(await fetch(PIN_API + "/v5/pins", { method: "POST",
        headers: { authorization: "Bearer " + this.token, "content-type": "application/json" },
        body: JSON.stringify({ board_id: env.PINTEREST_BOARD_ID, title: p.title.slice(0, 100), link, description, alt_text: p.title.slice(0, 500),
          media_source: { source_type: "image_url", url: image } }) }), "Pinterest");
      return r.id;
    }
  },

  x: {
    ready: () => (env.BUFFER_API_KEY && env.BUFFER_X_CHANNEL_ID) || (env.X_API_KEY && env.X_API_SECRET && env.X_ACCESS_TOKEN && env.X_ACCESS_SECRET),
    async post(p) {
      const log = read("social/x-log.json", {}), day = today();
      if ((log[day] || 0) >= X_DAILY_CAP) return "skipped (" + X_DAILY_CAP + " posts today, X_DAILY_CAP)";
      // links count as 23 characters on X
      const url = withUtm(p.url, "x"), tags = p.tags.slice(0, 2).map(t => "#" + t).join(" ");
      // the text, then the link, then the hashtags when they fit
      const body = fit([p.head, p.line, ""], 280 - 24);
      const text = body + "\n" + url + (graphemes(body) + 24 + 2 + graphemes(tags) <= 280 ? "\n\n" + tags : "");
      let id;
      if (env.BUFFER_API_KEY && env.BUFFER_X_CHANNEL_ID) id = await viaBuffer(env.BUFFER_X_CHANNEL_ID, text, p.card || p.image || p.hero ? pic(p, 1600, "wide") : "", p.title);
      else id = await viaX(text);
      log[day] = (log[day] || 0) + 1;
      Object.keys(log).forEach(d => { if (d < new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)) delete log[d]; });
      write("social/x-log.json", log);
      return id;
    }
  }
};

// Buffer's API (api.buffer.com, GraphQL), for X and Pinterest: Buffer posts right away, with the picture. On X, X's own
// per-post fees don't apply; on Pinterest, no Pinterest app (or its Standard access review) is needed.
async function buffer(query, variables) {
  const r = await ok(await fetch("https://api.buffer.com", { method: "POST", headers: { authorization: "Bearer " + env.BUFFER_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }) }), "Buffer");
  if (r.errors) throw new Error("Buffer: " + r.errors.map(e => e.message).join("; "));
  return r.data;
}
async function viaBuffer(channelId, text, image, alt, metadata) {
  const input = { channelId, text, mode: "shareNow", schedulingType: "automatic", needsApproval: false, source: "gamedealtrack",
    assets: image ? [{ image: { url: image, metadata: { altText: String(alt || "").slice(0, 400) } } }] : [] };
  if (metadata) input.metadata = metadata;
  const d = await buffer("mutation($input: CreatePostInput!) { createPost(input: $input) { __typename ... on PostActionSuccess { post { id } } ... on MutationError { message } } }", { input });
  const c = d && d.createPost;
  if (!c || c.__typename !== "PostActionSuccess") throw new Error("Buffer " + (c ? c.__typename + ": " + c.message : "no answer"));
  return "Buffer post " + c.post.id;
}
async function bufferBoard(channelId, want) {   // the board: PINTEREST_BOARD_ID (its id or name) when the channel has it, else its first board
  const d = await buffer("query($id: ChannelId!) { channel(input: { id: $id }) { metadata { ... on PinterestMetadata { boards { serviceId name } } } } }", { id: channelId });
  const boards = (d.channel && d.channel.metadata && d.channel.metadata.boards) || [];
  if (!boards.length) throw new Error("Buffer: the Pinterest channel has no board");
  const b = (want && boards.find(x => x.serviceId === want || x.name.toLowerCase() === String(want).toLowerCase())) || boards[0];
  if (want && b.serviceId !== want && b.name.toLowerCase() !== String(want).toLowerCase())
    console.log("  Pinterest: board " + want + " isn't on the Buffer channel, posting to \"" + b.name + "\"");
  return b.serviceId;
}

// X's own API (paid per post), signed with OAuth 1.0a
async function viaX(text) {
      const api = "https://api.x.com/2/tweets";
      const o = { oauth_consumer_key: env.X_API_KEY, oauth_nonce: crypto.randomBytes(16).toString("hex"), oauth_signature_method: "HMAC-SHA1",
        oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_token: env.X_ACCESS_TOKEN, oauth_version: "1.0" };
      const pe = s => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
      const base = "POST&" + pe(api) + "&" + pe(Object.keys(o).sort().map(k => pe(k) + "=" + pe(o[k])).join("&"));
      o.oauth_signature = crypto.createHmac("sha1", pe(env.X_API_SECRET) + "&" + pe(env.X_ACCESS_SECRET)).update(base).digest("base64");
      const header = "OAuth " + Object.keys(o).sort().map(k => pe(k) + '="' + pe(o[k]) + '"').join(", ");
      const r = await ok(await fetch(api, { method: "POST", headers: { authorization: header, "content-type": "application/json" }, body: JSON.stringify({ text }) }), "X");
      return r.data && r.data.id;
}


// ---------- resend: chosen deals posted again now (.github/workflows/social-resend.yml) ----------
// SOCIAL_RESEND="xbox:<product id> ps:<product id> …": `resend prepare` writes their posts (today's price, whatever the
// rules and when they were last posted) to data/social/resend-queue.json, jobs/social-card.js deals resend draws their
// pictures, and `resend post` posts them on the networks in SOCIAL_ONLY. They don't count as posted for the rules.
function resendPrepare() {
  const items = [], at = new Date().toISOString();
  (env.SOCIAL_RESEND || "").split(/[\s,]+/).filter(Boolean).forEach(spec => {
    const [plat, id] = spec.includes(":") ? spec.split(":") : ["xbox", spec];
    if (!PLAT[plat]) return console.log("Resend " + spec + ": the store is xbox or ps");
    const g = (read(plat + "_sales.json", { games: [] }).games || []).find(x => String(x.productId).toUpperCase() === String(id).toUpperCase());
    if (!g || !(Number(g.price) > 0) || !(Number(g.msrp) > Number(g.price))) return console.log("Resend " + spec + ": not on sale now");
    items.push(Object.assign(dealPost(plat, g), { id: "resend:" + plat + ":" + g.productId + ":" + at, plat, queuedAt: at }));
    console.log("Resend: " + items[items.length - 1].title);
  });
  write("social/resend-queue.json", { items });
}
async function resendPost(nets) {
  const items = read("social/resend-queue.json", { items: [] }).items || [];
  console.log("Resend: " + items.length + " to post; networks: " + (nets.join(", ") || "none set up") + (DRY ? " (dry run)" : ""));
  for (const p of items) {
    if (DRY) { console.log("\n" + p.head + "\n" + p.line + "\n  pictures: " + JSON.stringify(p.pics || "the plain poster")); continue; }
    console.log(await postNow(p, nets) ? "Posted: " + p.title : "Not posted anywhere: " + p.title);
  }
  write("social/resend-queue.json", { items: [] });
}

// ---------- the queue: one post at a time, spread over the day ----------
// The store runs and the weekly roundup don't post: they add their posts to data/social/<xbox|ps|weekly>-queue.json
// (each file written by its own job only), and `node jobs/social.js next` (.github/workflows/social-queue.yml, every hour)
// posts the next one when its time has come. What it sent is in data/social/sent.json (its own file).
//   SOCIAL_HOURS     the hours (UTC) posts go out, "13-3": 13:00 to 2:59 UTC = 8 AM to 10 PM Eastern
//   SOCIAL_DAILY     deals a day on each store (default 2). The day's posting hours are cut into that many slots per
//                    store (2 stores x 2 = 4: 13:00, 16:30, 20:00, 23:30 UTC), one deal each, the stores taking turns;
//                    a slot missed (nothing waiting yet) is caught up later, at least SOCIAL_MIN_GAP minutes after the last
//   SOCIAL_MIN_GAP   minutes at least between two posts (default 100)
//   SOCIAL_KEEP_HOURS  a post still waiting after this many hours is dropped (default 36): the deal is old news by then
const QUEUES = ["weekly", "xbox", "ps"];   // the weekly roundup first
const STORES = Object.keys(PLAT);
const [H_FROM, H_TO] = String(env.SOCIAL_HOURS || "13-3").split("-").map(Number);
const MIN_GAP = Number(env.SOCIAL_MIN_GAP || 100);
const KEEP_MS = Number(env.SOCIAL_KEEP_HOURS || 36) * 3600e3;
const WINDOW = ((H_TO - H_FROM + 24) % 24 || 24) * 60;   // minutes of posting hours a day
// minutes since today's posting hours began, or -1 outside them (the hours can run past midnight UTC: 13-3)
function minutesIn(now) {
  const m = now.getUTCHours() * 60 + now.getUTCMinutes(), d = (m - H_FROM * 60 + 1440) % 1440;
  return d < WINDOW ? d : -1;
}
const stale = it => Date.now() - Date.parse(it.queuedAt) > KEEP_MS || (it.ends && Date.parse(it.ends) <= Date.now() + 3 * 3600e3);
function enqueue(name, posts) {
  const sent = read("social/sent.json", { sent: {} }).sent || {}, file = "social/" + name + "-queue.json";
  const items = (read(file, { items: [] }).items || []).filter(it => !sent[it.id] && !stale(it));
  const at = new Date().toISOString();
  posts.forEach(p => { if (!items.some(it => it.key === p.key)) items.push(Object.assign({}, p, { id: name + ":" + p.key + ":" + at, plat: name, queuedAt: at })); });
  write(file, { items });
  console.log("Queued " + posts.length + "; " + items.length + " waiting in " + file);
}
async function postNow(p, nets) {
  let any = false;
  if (p.deal && PLAT[p.plat]) {   // a deal queued before the wording changed gets today's wording
    const name = p.name || String(p.title).replace(/ – \d+% off \((Xbox|PlayStation)\)$/, "");
    p.head = dealText(p.plat, name, p.deal.price, p.deal.currency, p.deal.pct, p.deal.ends); p.line = "";
  }
  if (p.pics) for (const k of Object.keys(p.pics)) {   // a deal picture the site can't serve (yet): the plain poster instead
    const r = await fetch(p.pics[k].url).catch(() => null);
    if (r && r.body) r.body.cancel().catch(() => {});
    if (!r || !r.ok) { console.log("  picture " + p.pics[k].url + " isn't served (" + (r ? r.status : "no answer") + "): the plain poster instead"); delete p.pics[k]; }
  }
  for (const n of nets) {
    try { console.log("  " + n + ": " + p.title + " → " + await NETWORKS[n].post(p)); any = true; }
    catch (e) { console.log("  " + n + " failed: " + p.title + ": " + e.message); }
  }
  return any;
}
async function next(nets) {
  const log = read("social/sent.json", { sent: {} }), sent = log.sent || (log.sent = {}), now = new Date();
  const waiting = [];
  QUEUES.forEach(q => (read("social/" + q + "-queue.json", { items: [] }).items || []).forEach(it => { if (!sent[it.id] && !stale(it)) waiting.push(it); }));
  const into = minutesIn(now), since = log.last ? (now - Date.parse(log.last)) / 60000 : Infinity;
  // the deals posted today (since the posting hours began), per store
  const dayStart = into < 0 ? now : new Date(now - into * 60000 - now.getUTCSeconds() * 1000);
  const deals = (log.deals || []).filter(d => Date.parse(d.at) >= dayStart - 0);
  const count = plat => deals.filter(d => d.plat === plat).length;
  const slots = DAILY * STORES.length, due = into < 0 ? 0 : Math.min(slots, Math.floor(into / (WINDOW / slots)) + 1);   // slots begun so far
  console.log("Social queue: " + waiting.length + " waiting; " + (into < 0 ? "outside the posting hours (" + H_FROM + "-" + H_TO + " UTC)" :
              "deals today: " + STORES.map(s => PLAT[s].name + " " + count(s) + "/" + DAILY).join(", ") + ", " + due + " of " + slots + " slots begun") +
              "; last post " + (log.last ? Math.round(since) + " min ago" : "never"));
  if (!waiting.length || into < 0 || since < MIN_GAP) return;
  // the weekly roundup first; else a deal, when a slot is due: from the store with the fewest posted today (the other
  // store than the last post's on a tie), its oldest waiting first. A store's deals beyond today's DAILY wait for tomorrow.
  let p = waiting.find(it => it.plat === "weekly");
  if (!p && deals.length < due) {
    const ok = waiting.filter(it => STORES.includes(it.plat) && count(it.plat) < DAILY);
    ok.sort((a, b) => count(a.plat) - count(b.plat) || (a.plat === log.lastPlat) - (b.plat === log.lastPlat) || a.queuedAt.localeCompare(b.queuedAt));
    p = ok[0];
  }
  if (!p) return;
  if (DRY) { console.log("\n" + p.head + "\n" + p.line + "\n" + p.url + " (dry run: not sent)"); return; }
  const any = await postNow(p, nets);
  sent[p.id] = now.toISOString();
  if (any) {   // all networks failed: the next one may go at the next run, and the slot isn't used up
    log.last = now.toISOString(); log.lastPlat = p.plat;
    if (STORES.includes(p.plat)) deals.push({ plat: p.plat, at: log.last });
  }
  log.deals = deals;
  Object.keys(sent).forEach(k => { if (Date.parse(sent[k]) < Date.now() - 7 * 864e5) delete sent[k]; });
  write("social/sent.json", log);
  console.log(any ? "Posted: " + p.title : "Not posted anywhere: " + p.title);
}

// ---------- run ----------

(async () => {
  const [mode, plat] = process.argv.slice(2);
  if (!(mode === "weekly" || mode === "next" || (mode === "deals" && PLAT[plat]) || (mode === "resend" && (plat === "prepare" || plat === "post")))) {
    console.log("usage: node jobs/social.js deals xbox|ps | weekly | next | resend prepare|post"); process.exit(1); }
  if (mode === "resend" && plat === "prepare") return resendPrepare();
  const only = (env.SOCIAL_ONLY || "").toLowerCase().split(/[\s,]+/).filter(Boolean);   // a manual test on some networks only
  const nets = Object.keys(NETWORKS).filter(n => NETWORKS[n].ready() && (!only.length || only.includes(n)));
  if (nets.includes("facebook") || nets.includes("instagram"))   // what the Meta secrets look like, without showing them
    console.log("FB_PAGE_TOKEN: " + shape(env.FB_PAGE_TOKEN) + "; FB_PAGE_ID: " + (/^\d+$/.test(env.FB_PAGE_ID || "") ? "a number (good)" : "not a number") +
                "; IG_USER_ID: " + (!env.IG_USER_ID ? "not set" : /^\d+$/.test(env.IG_USER_ID) ? "a number (good)" : "not a number"));
  if (mode === "next") return next(nets);
  if (mode === "resend") return resendPost(nets);
  const job = mode === "weekly" ? weeklyPosts() : dealPosts(plat);
  // SOCIAL_NOW=1 (a manual run): post right away instead of queueing
  const now = env.SOCIAL_NOW === "1";
  console.log("Social " + mode + (plat ? " " + plat : "") + ": " + job.posts.length + " to " + (now ? "post" : "queue") +
              (DRY ? " (dry run)" : "") + "; networks: " + (nets.join(", ") || "none set up"));
  if (!job.posts.length) return;
  if (DRY || !nets.length) {
    job.posts.forEach(p => console.log("\n" + p.head + "\n" + p.line + "\n" + p.url + "\n  image: " + (p.card || p.image || p.hero ? pic(p, 1200, "wide") + (p.card && p.card.tall ? "  and  " + p.card.tall.url : "") : "none")));
    return;
  }
  if (!now) {   // queued: it counts as posted, so the next run doesn't pick it again
    enqueue(mode === "weekly" ? "weekly" : plat, job.posts);
    job.remember(job.posts.map(p => p.key));
    return;
  }
  const done = [];
  for (const p of job.posts) if (await postNow(p, nets)) done.push(p.key);   // posted somewhere: don't post it again
  job.remember(done);
  console.log("Posted " + done.length + " of " + job.posts.length);
})().catch(e => { console.error(e); process.exit(0); });   // never fail the store run over a post
