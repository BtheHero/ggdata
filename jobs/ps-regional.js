// Game pages for the PlayStation stores' own deals that have no US game: a product only one region's store (or a few)
// sells, such as a Japanese edition. Each region's price file lists its store's deals the US store doesn't run (extra);
// jobs/ps-editions.js links each to its US game (con) when it's an edition of one, and the site links those to that game's
// page. The rest had no page (the site opened a pop-up), so they get one here, in the game page data like any game:
//
//   data/ps_games_<n>.json   an entry under the product's id (the region's: "JP0082-PPSA35876_00-KHCOLLECTION00JP"),
//                            in the same shape as the other games', plus:
//                              rg: [the regions whose deals list it, its own first]  (the site says where it's sold)
//                              rk: its key in those regions' price files (the page prices the visitor's region by it)
//                              cr: [[region, currency, price, regular price, US dollars], ...]  (the regional price table)
//                              md: {s: [screenshots], v: [[trailer, title, poster]], h: key art}  (as media/ps-<n>.json)
//                            Its price (pr, m, c, e, u) is its own region's: the first in rg, an English store when it
//                            has one (the region's own locale otherwise).
//   data/ps_regional.json    the store's details of each, looked up in its own region's store (name, publisher,
//                            description, genres, release date, pictures, trailers): {updatedAt, p: {product id: {at, ...}}}.
//                            Looked up when new, then every STALE_DAYS; those no longer on any region's deal list leave.
//
// Run after the PlayStation game pages are made (run.js pspages), which writes every shard afresh. The other jobs that read
// every game (lists.js, descriptions.js) leave these out (rg): they aren't the US store's.
const fs = require("fs"), path = require("path");
const rt = require("../runtime/appsscript");

const SHARDS = 64, STALE_DAYS = 14, MAX_LOOKUPS = Number(process.env.PS_REGIONAL_MAX) || 2500, SHOTS_MAX = 8, VIDEOS_MAX = 4;
const PS_GQL = "https://web.np.playstation.com/api/graphql/v1/op";
const PS_PRODUCT_HASH = "a128042177bd93dd831164103d53b73ef790d56f51dae647064cb8f9d9fc9d1a";   // metGetProductById (as jobs/media.js)
const PS_IMG = "https://image.api.playstation.com/vulcan/ap/rnd/";
// the store's kinds of add-on (as gs/gamepages.gs PS_ADDON_KINDS): the page says "add-on"
const ADDON = /^(add-?on|add-on pack|map|level|costume|vehicle|character|item|episode|season pass|virtual currency|weapons?|track|avatar|theme|soundtrack|expansion)$/i;

// Same as gs/gamepages.gs shardOf_ and the site's shardOf
function shardOf(id) {
  let h = 0;
  const s = String(id).toUpperCase();
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0;
  return h % SHARDS;
}
const DATA = () => rt.DATA_DIR;
const read = f => { try { return JSON.parse(fs.readFileSync(path.join(DATA(), f), "utf8")); } catch (e) { return null; } };
const write = (f, v) => fs.writeFileSync(path.join(DATA(), f), JSON.stringify(v));
const uniq = (x, i, a) => x && a.indexOf(x) === i;
const ymd = d => { const s = String(d || "").slice(0, 10); return /^(19[7-9]\d|20\d\d)-\d\d-\d\d$/.test(s) ? s : ""; };
const short = u => { u = String(u || "").split("?")[0]; return u.startsWith(PS_IMG) ? "~" + u.slice(PS_IMG.length) : u; };
// the store's locale for looking a product up in its region (English where the store has it: gs/ps.gs psQueryLocale_)
const localeOf = (code, rf) => (typeof psQueryLocale_ === "function" && psQueryLocale_(code)) || rf.locale || "en-US";
const english = loc => /^en-/i.test(loc || "");

// The deals without a US game, by product: {pid: {x: the deal (its own region's), regions: [{code, rf, x, p}]}}
function regionalDeals() {
  const out = {};
  const files = fs.readdirSync(DATA()).filter(f => /^ps_prices_[A-Z]{2}\.json$/.test(f)).sort();
  files.forEach(f => {
    const code = f.slice(10, 12), rf = read(f);
    if (!rf || !rf.prices) return;
    (rf.extra || []).forEach(x => {
      // (an edition of a US game: its page is that game's, unless that page shows another product's price here: own, ps-editions.js)
      if (!x || (x.con && !x.own) || !x.productId || !x.title) return;
      const p = rf.prices[x.key];
      if (!p || !(p[0] >= 0)) return;
      const e = out[x.productId] = out[x.productId] || { regions: [] };
      e.regions.push({ code, rf, x, p });
    });
  });
  // its own region: an English store first (its text reads in English), then the region code
  Object.values(out).forEach(e => {
    e.regions.sort((a, b) => (english(localeOf(b.code, b.rf)) - english(localeOf(a.code, a.rf))) || (a.code < b.code ? -1 : 1));
    e.x = e.regions[0].x;
  });
  return out;
}

// the store's details of a product (metGetProductById), as kept in ps_regional.json
function detailsOf(prod) {
  const d = {}, concept = prod.concept || {};
  (prod.descriptions || []).forEach(x => { d[x.type] = x.value; });
  const media = (prod.media || []).concat(concept.media || []);
  const art = role => (media.find(m => m.role === role && m.type === "IMAGE" && m.url) || {}).url;
  const out = { n: prod.name || prod.invariantName || "", p: prod.publisherName || "",
    d: typeof descText_ === "function" ? descText_(d.SHORT, d.LONG) : String(d.LONG || d.SHORT || "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").trim(),
    g: (prod.combinedLocalizedGenres || concept.combinedLocalizedGenres || []).map(x => x.value).filter(uniq),
    r: ymd(prod.releaseDate || concept.releaseDate),
    i: short(art("MASTER") || art("EDITION_KEY_ART") || art("PORTRAIT_BANNER")),
    s: media.filter(m => m.role === "SCREENSHOT" && m.type === "IMAGE" && m.url).map(m => short(m.url)).filter(uniq).slice(0, SHOTS_MAX),
    v: media.filter(m => m.type === "VIDEO" && /^https:/.test(m.url || "")).map(m => m.url).filter(uniq).slice(0, VIDEOS_MAX) };
  out.v = out.v.map((u, i) => [u, i ? "Trailer " + (i + 1) : "Trailer", out.s[i] || ""]);
  const h = art("GAMEHUB_COVER_ART") || art("BACKGROUND_LAYER_ART") || art("BACKGROUND");
  if (h) out.h = short(h);
  Object.keys(out).forEach(k => { if (out[k] === "" || (Array.isArray(out[k]) && !out[k].length)) delete out[k]; });
  return out;
}

// Looks up the products that are new or due, in their own region's store
function lookUp(deals, kept) {
  const now = Date.now();
  const due = Object.keys(deals).filter(pid => !kept[pid] || now - kept[pid].at > STALE_DAYS * 864e5)
    .sort((a, b) => ((kept[a] ? kept[a].at : 0) - (kept[b] ? kept[b].at : 0))).slice(0, MAX_LOOKUPS);
  let found = 0, failed = 0;
  for (let i = 0; i < due.length; i += 10) {
    const group = due.slice(i, i + 10);
    const res = UrlFetchApp.fetchAll(group.map(pid => {
      const r = deals[pid].regions[0];
      return { muteHttpExceptions: true,
        url: PS_GQL + "?operationName=metGetProductById&variables=" + encodeURIComponent(JSON.stringify({ productId: pid })) +
          "&extensions=" + encodeURIComponent(JSON.stringify({ persistedQuery: { version: 1, sha256Hash: PS_PRODUCT_HASH } })),
        headers: { "x-psn-store-locale-override": localeOf(r.code, r.rf), "content-type": "application/json" } };
    }));
    group.forEach((pid, k) => {
      let prod = null;
      try { const j = JSON.parse(res[k].getContentText()); prod = j && j.data && j.data.productRetrieve; } catch (e) {}
      if (!prod) { failed++; if (kept[pid]) kept[pid].at = now; return; }   // (tried again in STALE_DAYS; the deal's own data stands)
      kept[pid] = Object.assign({ at: now }, detailsOf(prod));
      found++;
    });
    if (failed > 100 && failed > found) { console.log("Regional pages: too many failed lookups, stopping for this run"); break; }
    Utilities.sleep(250);
  }
  return { due: due.length, found, failed };
}

// US dollars per unit of each currency (open.er-api.com, as run.js buildCompare), or null
function rates() {
  try {
    const r = JSON.parse(UrlFetchApp.fetch("https://open.er-api.com/v6/latest/USD", { muteHttpExceptions: true }).getContentText());
    if (r && r.rates) return r.rates;
  } catch (e) {}
  const c = read("compare/ps-0.json");
  return (c && c.rates) || null;
}

// The page entry of one product, from its deals in each region and the store's details
function entryOf(pid, e, det, fx) {
  const home = e.regions[0], x = home.x, p = home.p, now = Date.now();
  const end = home.rf.ends && home.rf.ends[x.key];
  const kind = String(x.kind || "").trim();
  const g = {
    t: det.n || x.title, p: det.p || x.publisher || "", i: x.image || (det.i ? (det.i[0] === "~" ? PS_IMG + det.i.slice(1) : det.i) : ""),
    pr: p[0], m: p[1] > p[0] ? p[1] : p[0], c: home.rf.currency || "USD", u: x.url || "", pi: pid, rk: x.key,
    rg: e.regions.map(r => r.code)
  };
  if (x.sq) g.q = x.sq;
  if (end && Date.parse(end) > now && p[1] > p[0]) g.e = new Date(end).toISOString();
  const rel = det.r || ymd(x.releaseDate || x.released);
  if (rel) g.r = rel;
  if (det.g && det.g.length) g.g = det.g; else if (x.genres && x.genres.length) g.g = x.genres;
  if (det.d) g.d = det.d;
  if (ADDON.test(kind)) g.kd = kind;
  if (x.pc) g.pc = true;
  g.cr = e.regions.map(r => {
    const cur = r.rf.currency || "USD", rate = fx && (cur === "USD" ? 1 : fx[cur]);
    return [r.code, cur, r.p[0], r.p[1] > r.p[0] ? r.p[1] : r.p[0], rate ? Math.round(r.p[0] / rate * 100) / 100 : null];
  });
  const md = {};
  if (det.s) md.s = det.s;
  if (det.v) md.v = det.v;
  if (det.h) md.h = det.h;
  if (Object.keys(md).length) g.md = md;
  return g;
}

// Adds the entries to the game page shards (data/ps_games_<n>.json) and saves the details
function run() {
  const deals = regionalDeals(), ids = Object.keys(deals);
  const store = read("ps_regional.json") || {}, kept = store.p || {};
  Object.keys(kept).forEach(pid => { if (!deals[pid]) delete kept[pid]; });   // no longer on any region's deal list
  const stats = ids.length ? lookUp(deals, kept) : { due: 0, found: 0, failed: 0 };
  write("ps_regional.json", { updatedAt: new Date().toISOString(), p: kept });
  const fx = ids.length ? rates() : null;
  const shards = {};
  let added = 0, taken = 0;
  ids.forEach(pid => {
    const n = shardOf(pid);
    if (!shards[n]) shards[n] = read(`ps_games_${n}.json`);
    const s = shards[n];
    if (!s || !s.games) return;
    if (s.games[pid] || s.games[pid.toUpperCase()]) { taken++; return; }   // (the US store's page has that id)
    s.games[pid] = entryOf(pid, deals[pid], kept[pid] || {}, fx);
    added++;
  });
  Object.keys(shards).forEach(n => { if (shards[n] && shards[n].games) write(`ps_games_${n}.json`, shards[n]); });
  const regions = {};
  ids.forEach(pid => { const c = deals[pid].regions[0].code; regions[c] = (regions[c] || 0) + 1; });
  console.log(`Regional pages: ${added} products only other regions' stores sell (${Object.entries(regions).sort((a, b) => b[1] - a[1]).map(([c, k]) => c + " " + k).join(", ")})` +
    `${taken ? `, ${taken} left out (a US page has the id)` : ""}; looked up ${stats.found} of ${stats.due} due (${stats.failed} failed), ` +
    `${Object.keys(kept).length} with store details`);
  return added;
}

module.exports = { run, regionalDeals, detailsOf, entryOf, shardOf };
