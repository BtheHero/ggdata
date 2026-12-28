// The site's list pages, after each Xbox and PlayStation run (after the game pages, which it reads).
//
//   data/<xbox|ps>_lists.json        {updatedAt, plat, year, recent, upcoming, free, meta, publishers, acclaimed, psplus}
//     recent      games released in the last RECENT_DAYS days, newest first
//     month       the same for the last MONTH_DAYS days (at most MONTH_N): the app's "New this month"
//     upcoming    every game with a release date still to come, soonest first, one per game as its standard edition (the release schedule)
//     free        popular free-to-play games, most store ratings first
//     meta        the best-reviewed games (Metascore), best first, with genres (the Top Metacritic page filters them)
//     publishers  every publisher with its number of games (editions and add-ons of a game count once), most popular
//                 first: the store ratings of all its games together
//     acclaimed   upcoming games from acclaimed studios (Xbox: developers) / publishers (PlayStation): {by, studios, games}
//     psplus      PlayStation only: {added, coming, trials}: games added to PS Plus in the last PSPLUS_NEW_DAYS (Game Catalog,
//                 monthly games and Classics, from PlayStation's "What's new" page: psPlus below; each with `added`, and
//                 `cat` catalog, monthly or classics), and games announced (each with `on`, the day it joins, and `tier`)
//                 for PS Plus (the PlayStation Blog, and the page's later dates) that aren't in it yet
//                 trials: PS Plus Premium's newest game trials, as that page lists them (newest first; no dates)
//   data/<xbox|ps>_best_<year>.json   {year, updatedAt, games}: the year's 50 best games by Metascore (released on this
//                 store that year, one per game, as its standard edition, not the re-releases of older games: isRerelease;
//                 the other store's Metascore when this one has none). Updated through the year and in January (late
//                 reviews); then it's kept as it is.
//   data/<xbox|ps>_xref.json   {g: {game: [Metascore, first release]}, s: {Metacritic page: first release}}: read by the
//                 other store's lists (best of the year)
//   <xbox|ps>_home.json sections.pubsale: a row for each big publisher (PUB_ROWS) with PUB_MIN or more games on sale
//                 (id: its publisher page, "row-<key>" in <xbox|ps>_pubgames.json);
//                 sections.acclaimed: the acclaimed studios' upcoming games (the same as the lists'), for the home page's row;
//                 sections.psadded (PlayStation): the newest PS Plus additions, for the both-stores home page.
//
// node jobs/lists.js xbox|ps
const fs = require("fs"), path = require("path");
const DATA = path.resolve(process.env.DATA_DIR || "data");
const plat = process.argv[2] === "ps" ? "ps" : "xbox", PS = plat === "ps";
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8")); } catch (e) { return d; } };
const write = (f, d) => { fs.mkdirSync(path.dirname(path.join(DATA, f)), { recursive: true }); fs.writeFileSync(path.join(DATA, f), JSON.stringify(d)); };
const DAY = 864e5, NOW = Date.now();
const RECENT_DAYS = 14, MONTH_DAYS = 30, MONTH_N = 200, BEST_N = 50, META_N = 1200, FREE_N = 80, UPCOMING_N = 600, PUB_MIN = 10, PSPLUS_NEW_DAYS = 45;
const SHARDS = 64;

// ---------- the games (the game pages' files) ----------
const games = {};
// (not the products only other regions' stores sell, rg: jobs/ps-regional.js)
for (let n = 0; n < SHARDS; n++) { const gs = (read(plat + "_games_" + n + ".json", { games: {} }).games) || {}; Object.keys(gs).forEach(id => { if (!(gs[id] && gs[id].rg)) games[id] = gs[id]; }); }
const ids = Object.keys(games);
if (ids.length < 100) { console.log("Lists: the " + plat + " game pages aren't built yet (" + ids.length + " games), nothing written"); process.exit(0); }

const PSI = "https://image.api.playstation.com/vulcan/ap/rnd/";
const art = u => !u ? "" : String(u)[0] === "~" ? PSI + String(u).slice(1) : u;
const mcOf = g => Array.isArray(g.mc) ? Number(g.mc[0]) || 0 : Number(g.mc) || 0;
const relOf = g => { const t = Date.parse(g.r); return t && Number(String(g.r).slice(0, 4)) < 9000 ? t : 0; };
const ADDON = /^(add-?on|add-on pack|map|level|costume|vehicle|character|item|episode|season pass|virtual currency|weapons?|track|avatar|theme|soundtrack|expansion|durable|consumable)$/i;
const NOT_GAME = /\b(add-?ons?|upgrade|season pass|dlc|expansion pass|soundtrack|currency|points|coins|credits|v-bucks|costume|skins?|bonus|demo|trial|beta|playtest|test server|bundle|pack)\b/i;
const isGame = g => g && g.t && !g.a && !g.kd && !ADDON.test(String(g.kd || "")) && !NOT_GAME.test(g.t);
const SUBS_X = ["eaplay", "ubisoft", "gtaplus"];
// PlayStation deals: their key in the regions' price files (psDealKey_, the same edition in every store), so the site
// prices each one in the region picked instead of converting the US price
const DEAL_KEY = {};
if (plat === "ps") ((read("ps_sales.json", { games: [] }).games) || []).forEach(g => { if (g.productId && g.key) DEAL_KEY[g.productId] = g.key; });
// in the site's card shape (site.js card())
const entry = (id, g) => ({
  id, key: DEAL_KEY[id], title: g.t, publisher: g.p || "", image: art(g.i), sq: art(g.q) || null,
  price: Number(g.pr) || 0, msrp: Number(g.m) || Number(g.pr) || 0, currency: g.c || "USD",
  release: relOf(g) > NOW ? g.r : null, released: g.r || null, mc: mcOf(g) || undefined,
  ra: g.ra ? g.ra[0] : undefined, rc: g.ra ? g.ra[1] : 0, genres: (g.g || []).slice(0, 3),
  gp: (g.s || []).some(s => s === "gamepass" || s === "psplus"), xs: (g.s || []).filter(s => SUBS_X.includes(s)), tiers: g.ti || [],
  pc: g.pc ? 1 : undefined, xpa: g.xp ? 1 : undefined, ends: g.e || null, low: g.l ? 1 : undefined, ds: g.ds || undefined,
  f2p: !g.np && !(Number(g.pr) > 0) && !(Number(g.m) > 0) ? 1 : undefined, np: g.np ? 1 : undefined, url: g.u || undefined
});
const clean = e => { Object.keys(e).forEach(k => { if (e[k] === undefined || e[k] === null || (Array.isArray(e[k]) && !e[k].length)) delete e[k]; }); return e; };

// One key per game (every edition and platform version of it), as the game pages' "Other editions" do
const { editionKey } = require("./series.js");
// The same publisher however the store spells it (site.js pubKey: the same rule)
const pubKey = p => String(p || "").toLowerCase().normalize("NFKD").replace(/[™®©]/g, "").replace(/[^a-z0-9& ]+/g, " ")
  .replace(/\b(u s a|s a s|inc|incorporated|ltd|limited|llc|l l c|co|corp|corporation|gmbh|s a|sa|sas|srl|ab|plc|pty|kk|k k|of america|america|europe|usa|us|uk|japan|holdings)\b/g, " ")
  .replace(/\s+/g, " ").trim()
  .replace(/^(.+?)(\s(entertainment|games|game|studios|studio|interactive|publishing|software|softworks|digital|media|productions))+$/, "$1");

// A game, whatever the edition: PlayStation's game id (concept: cn, from the game pages); Xbox has no id shared by a
// game's editions, so there it's the name without the edition
const gid = id => PS && games[id].cn ? "c" + games[id].cn : editionKey(games[id].t);
// Microsoft's old names (Microsoft Studios, Microsoft Game Studios...) are Xbox Game Studios today (gs/xbox.gs xPub_ does the
// same to new data; this covers the game pages saved before)
const XGS_OLD = /^\s*(microsoft( game)?( studios?)?( corporation| corp\.?)?|xbox games? studios?( publishing)?)\s*$/i;
if (!PS) ids.forEach(id => { const g = games[id]; if (g && g.p && XGS_OLD.test(g.p)) g.p = "Xbox Game Studios"; });
// A publisher: the name the game page shows (pubKey), with Xbox's publisher id (pb, from the store's product data) as its
// key when that id is the name's own. Not the id alone: the store puts games of other publishers under one id (every
// Xbox 360 game is under Microsoft's, whoever made it; Xbox Game Studios' also has Paradox's, Private Division's...), so
// a name gets the id it's the most common name of (the one with the most of its games), else it stays a name.
// PlayStation gives no ids: the name.
const nameId = Object.create(null);
if (!PS) {
  const byId = Object.create(null);
  ids.forEach(id => { const g = games[id], nk = g && g.pb && !g.a && pubKey(g.p);
    if (nk) { const c = byId[g.pb] = byId[g.pb] || Object.create(null); c[nk] = (c[nk] || 0) + 1; } });
  const best = Object.create(null);   // name: [id, its games under that id]
  Object.keys(byId).forEach(pb => { const c = byId[pb], main = Object.keys(c).sort((a, b) => c[b] - c[a])[0];
    if (!best[main] || best[main][1] < c[main]) best[main] = [pb, c[main]]; });
  Object.keys(best).forEach(nk => nameId[nk] = "x" + best[nk][0]);
}
const pk = g => { const nk = pubKey(g.p); return nk ? nameId[nk] || nk : !PS && g.pb ? "x" + g.pb : ""; };
// (maps keyed by names have no prototype: a game called "Constructor" would otherwise find Object's own constructor)
// the best-known edition of each game: the one with the most store ratings, then the standard (cheapest) one
const byGame = Object.create(null);
ids.forEach(id => {
  const g = games[id];
  if (!isGame(g)) return;
  const k = gid(id);
  if (!k) return;
  (byGame[k] = byGame[k] || []).push(id);
});
const rc = id => (games[id].ra && games[id].ra[1]) || 0;
const main = Object.create(null);   // game key -> the edition that stands for it
Object.keys(byGame).forEach(k => {
  main[k] = byGame[k].slice().sort((a, b) => rc(b) - rc(a) || mcOf(games[b]) - mcOf(games[a]) || (games[a].m || 1e9) - (games[b].m || 1e9))[0];
});
// the standard edition of each game (released, when one is): the one without an edition in its name, else the one named
// "Standard", else the cheapest (the best of the year shows it, with its price, rather than a deluxe one)
const EDN = /\b(edition|bundle|version)\b/i;
// (then, among versions of one edition, the one with no platform in its name: "Cat Mirror", not "Cat Mirror (Windows)")
const PLN = /\((xbox|windows|pc)[^)]*\)|\bwindows\b|\bfor pc\b/i;
const stdCmp = (a, b) => EDN.test(games[a].t) - EDN.test(games[b].t) || /pre-?order/i.test(games[a].t) - /pre-?order/i.test(games[b].t) ||
  /standard/i.test(games[b].t) - /standard/i.test(games[a].t) || PLN.test(games[a].t) - PLN.test(games[b].t) || (games[a].m || 1e9) - (games[b].m || 1e9);
const standard = Object.create(null);   // game key -> its standard edition
Object.keys(byGame).forEach(k => {
  const out = byGame[k].filter(id => relOf(games[id]) && relOf(games[id]) <= NOW);
  standard[k] = (out.length ? out : byGame[k]).slice().sort(stdCmp)[0];
});
const one = list => { const seen = Object.create(null); return list.filter(id => { const k = gid(id); if (seen[k]) return false; seen[k] = 1; return true; }); };
const mains = Object.keys(main).map(k => main[k]);
// a game's name (without its edition) -> its main edition: matching names from outside (IGN, the PlayStation Blog)
const byTitle = Object.create(null);
mains.forEach(id => { const k = editionKey(games[id].t); if (k && (!byTitle[k] || rc(id) > rc(byTitle[k]))) byTitle[k] = id; });

// ---------- recent and upcoming releases ----------
// Each game once, as its standard edition, on that edition's own date. A deluxe edition out a few days early (early
// access) doesn't make the game a recent release: it stays in the schedule until its standard edition comes out.
// (upgrades and friend passes, sold as games, are left out)
const NOT_RELEASE = /\bupgrade\b|\bfriend'?s?'?\s+pass\b/i;
const comingBy = Object.create(null), recentBy = Object.create(null);
ids.forEach(id => {
  const g = games[id], k = gid(id), t = relOf(g);
  if (!k || !isGame(g) || NOT_RELEASE.test(g.t || "")) return;
  if (t > NOW && t < NOW + 3 * 365 * DAY) (comingBy[k] = comingBy[k] || []).push(id);
  else if (t && t <= NOW && t > NOW - MONTH_DAYS * DAY) (recentBy[k] = recentBy[k] || []).push(id);
});
const released = Object.keys(recentBy).map(k => recentBy[k].concat(comingBy[k] || []).sort(stdCmp)[0]).filter(id => relOf(games[id]) <= NOW)
  .sort((a, b) => relOf(games[b]) - relOf(games[a]) || rc(b) - rc(a));
const recent = released.filter(id => relOf(games[id]) > NOW - RECENT_DAYS * DAY).map(id => clean(entry(id, games[id])));
// the last 30 days, newest first: the app's "New this month" row
const month = released.slice(0, MONTH_N).map(id => clean(entry(id, games[id])));
const upcoming = Object.keys(comingBy).map(k => comingBy[k].slice().sort(stdCmp)[0])
  .sort((a, b) => relOf(games[a]) - relOf(games[b]) || rc(b) - rc(a)).slice(0, UPCOMING_N).map(id => clean(entry(id, games[id])));

// ---------- free-to-play games ----------
// (a store offer priced at 0: not a game that's only in a subscription, nor one without a price yet)
const free = mains.filter(id => { const g = games[id]; return !g.np && !(Number(g.pr) > 0) && !(Number(g.m) > 0) && relOf(g) <= NOW; })
  .sort((a, b) => rc(b) - rc(a)).slice(0, FREE_N).map(id => clean(entry(id, games[id])));

// ---------- the best reviewed ----------
const meta = mains.filter(id => mcOf(games[id]) > 0 && relOf(games[id]) <= NOW).sort((a, b) => mcOf(games[b]) - mcOf(games[a]) || rc(b) - rc(a))
  .slice(0, META_N).map(id => clean(entry(id, games[id])));

// ---------- the same games in the other store ----------
// The Metascore isn't always matched in both stores. So each store's lists job saves, for every game (its name without
// the edition, editionKey), its Metascore and first release date (data/<plat>_xref.json {g: {key: [Metascore, first
// release ms]}}), and the other store's job reads it: a game without a Metascore on this store takes the other store's.
// (The year a game counts in is its first release on this store: a game first out on PlayStation in 2025 that reached
// Xbox in 2026 is in Xbox's 2026 list.)
const OTHER = PS ? "xbox" : "ps";
const firstRel = Object.create(null), xmc = Object.create(null);   // game key -> first release (any edition), best Metascore
// Metacritic page -> first release of any product matched to it: one page for all of a game's editions, whatever their names
const pageOf = g => Array.isArray(g.mc) && g.mc[1] ? String(g.mc[1]) : "", pageRel = Object.create(null);
ids.forEach(id => {
  const g = games[id];
  // (bundles too: a store may have the game itself in one only, "Black Ops 6 - Cross-Gen Bundle")
  if (!g.a && !g.kd && relOf(g) && pageOf(g)) pageRel[pageOf(g)] = Math.min(pageRel[pageOf(g)] || Infinity, relOf(g));
  if (!isGame(g)) return;
  const k = gid(id);
  if (relOf(g)) firstRel[k] = Math.min(firstRel[k] || Infinity, relOf(g));
  if (mcOf(g)) xmc[k] = Math.max(xmc[k] || 0, mcOf(g));
});
const xrefOut = {};
mains.forEach(id => { const k = editionKey(games[id].t), q = gid(id); if (k && (xmc[q] || firstRel[q])) xrefOut[k] = [xmc[q] || 0, firstRel[q] || 0]; });
write(plat + "_xref.json", { updatedAt: new Date().toISOString(), plat, g: xrefOut, s: pageRel });
const other = Object.create(null), otherPage = Object.create(null);
const ox = read(OTHER + "_xref.json", null);
if (ox && ox.g) { Object.keys(ox.g).forEach(k => { other[k] = ox.g[k]; }); Object.assign(otherPage, ox.s || {}); }
else (read(OTHER + "_lists.json", {}).meta || []).forEach(e => { const k = editionKey(e.title); if (k) other[k] = [Number(e.mc) || 0, Date.parse(e.released) || 0]; });   // (before the other store's first xref file)
const otherOf = id => other[editionKey(games[id].t)] || null;
console.log("Lists: " + Object.keys(other).length + " games from the " + OTHER + " store to compare with");

// ---------- best of the year (kept for every year) ----------
const year = new Date(NOW).getUTCFullYear();
// An older game sold again isn't one of the year's games: a remaster, an "HD" version or a collection by its name; a new
// edition of a game this store already had (the same Metacritic page: "Crusader Kings III: New Player's Choice"); a game the
// other store has had since before last year (Hollow Knight listed anew in 2026). One out there last year still counts: a new
// game that took some months to reach this store.
const REMADE = /\b(remaster(ed)?|redux|remix|hd|collection|compilation|trilogy|anthology)\b/i;
const isRerelease = (id, y) => {
  const g = games[id], from = Date.UTC(y, 0, 1), before = Date.UTC(y - 1, 0, 1), p = pageOf(g), o = (otherOf(id) || [])[1];
  return REMADE.test(g.t) || p && pageRel[p] < from || o > 0 && o < before || p && otherPage[p] < before;
};
function bestOf(y) {
  const from = Date.UTC(y, 0, 1), to = Date.UTC(y + 1, 0, 1);
  // a game counts in the year it was first released on this store (its earliest edition here); one this store hasn't
  // released yet doesn't count
  const first = id => firstRel[gid(id)];
  // its Metascore on this store, else the other store's for the same game (the game itself has to be on this store)
  const mc = id => mcOf(games[id]) || xmc[gid(id)] || (otherOf(id) || [0])[0];
  // ranked by the game's best-known edition (its ratings), shown as its standard edition
  return mains.filter(id => { const t = first(id); return mc(id) > 0 && t >= from && t < to && t <= NOW && !isRerelease(id, y); })
    .sort((a, b) => mc(b) - mc(a) || rc(b) - rc(a)).slice(0, BEST_N)
    .map(id => { const sid = standard[gid(id)] || id; return clean(Object.assign(entry(sid, games[sid]), { mc: mc(id), rc: rc(id) || undefined })); });
}
const years = [year].concat(new Date(NOW).getUTCMonth() === 0 ? [year - 1] : []);   // last year's list until January ends
years.forEach(y => {
  const list = bestOf(y), file = plat + "_best_" + y + ".json", old = read(file, null);
  if (list.length < 5 && old && old.games && old.games.length >= list.length) return;   // never replace a list with a much shorter one
  write(file, { year: y, plat, updatedAt: new Date().toISOString(), games: list });
});
// every year with a list (the page's year picker)
const bestYears = fs.readdirSync(DATA).map(f => (f.match(new RegExp("^" + plat + "_best_(\\d{4})\\.json$")) || [])[1]).filter(Boolean).map(Number).sort((a, b) => b - a);

// ---------- publishers: unique games each (editions and add-ons once), most popular first ----------
// popularity: how many store ratings its games have in all (the stores' measure of how many people play them)
const pubs = Object.create(null);
mains.forEach(id => {
  const g = games[id], k = pk(g);
  if (!k) return;
  const p = pubs[k] = pubs[k] || { k, names: Object.create(null), n: 0, sale: 0, ratings: 0, top: [] };
  p.names[g.p] = (p.names[g.p] || 0) + 1;
  p.n++;
  if (Number(g.pr) > 0 && Number(g.m) > Number(g.pr) && !(g.e && Date.parse(g.e) <= NOW)) p.sale++;
  p.ratings += rc(id);
  p.top.push(id);
});
const publishers = Object.keys(pubs).map(k => pubs[k]).filter(p => p.n >= 2).sort((a, b) => b.ratings - a.ratings || b.n - a.n).slice(0, 1500)
  .map((p, i) => {
    const name = Object.keys(p.names).sort((a, b) => p.names[b] - p.names[a] || a.length - b.length)[0];
    const top = i < 300 ? p.top.sort((a, b) => rc(b) - rc(a)).slice(0, 4).map(id => art(games[id].q || games[id].i)).filter(Boolean) : [];
    return clean({ name, k: p.k, n: p.n, sale: p.sale, rc: p.ratings, top });
  });

// every publisher's games (all editions and add-ons), for the publisher pages: {pubs: {key: {name, ids}}, byName: {pubKey(name): key}}
const pubGames = Object.create(null), nameUse = Object.create(null);
ids.forEach(id => {
  const g = games[id];
  if (!g || g.a || !g.t || !g.p) return;
  const k = pk(g);
  if (!k) return;
  const p = pubGames[k] = pubGames[k] || { names: Object.create(null), ids: [] };
  p.ids.push(id);
  p.names[g.p] = (p.names[g.p] || 0) + 1;
  const nk = pubKey(g.p);
  if (nk) { const u = nameUse[nk] = nameUse[nk] || Object.create(null); u[k] = (u[k] || 0) + 1; }
});
// A name goes to the publisher that uses it the most, not the biggest one that uses it at all: Microsoft's Xbox publisher id
// also has some Activision, Bethesda, Capcom, SEGA... games, and would otherwise take all those names
const byName = Object.create(null);
Object.keys(nameUse).forEach(nk => { const u = nameUse[nk];
  byName[nk] = Object.keys(u).sort((a, b) => u[b] - u[a] || pubGames[b].ids.length - pubGames[a].ids.length)[0]; });
Object.keys(pubGames).forEach(k => { const p = pubGames[k]; p.name = Object.keys(p.names).sort((a, b) => p.names[b] - p.names[a])[0]; delete p.names; });
// (links that still name Microsoft Studios: Xbox Game Studios)
if (!PS && byName.xbox) byName.microsoft = byName.xbox;

// ---------- publisher rows on the home page ----------
// The big publishers (names as the stores spell them, by pubKey); a row when PUB_MIN or more of their games are on sale,
// most store ratings first
const PUB_ROWS = [["xbox", "Xbox Game Studios", ["xbox", "microsoft", "xbox live arcade", "mojang", "rare"]],
  // (Blizzard is its own: it publishes apart from Activision)
  ["activision", "Activision", ["activision", "activision blizzard"]], ["blizzard", "Blizzard", ["blizzard"]],
  ["bethesda", "Bethesda", ["bethesda", "id"]], ["ubisoft", "Ubisoft", ["ubisoft"]], ["ea", "EA", ["electronic arts", "ea", "ea swiss sarl", "ea sports"]],
  ["2k", "2K", ["2k", "2k play"]], ["rockstar", "Rockstar Games", ["rockstar"]], ["capcom", "Capcom", ["capcom"]], ["squareenix", "Square Enix", ["square enix"]],
  ["bandainamco", "Bandai Namco", ["bandai namco", "namco bandai", "namco", "namco hometek"]],
  ["sony", "PlayStation Studios", ["sony", "playstation", "sony interactive", "playstation publishing", "playstation mobile"]],
  ["sega", "SEGA", ["sega", "atlus"]], ["konami", "Konami", ["konami", "konami digital"]],
  // (the stores name it CD Projekt Red, and on older games CD Projekt)
  ["cdprojekt", "CD Projekt Red", ["cd projekt", "cd projekt red"]]];
// A game of the row's names: a joint publisher ("SEGA/ATLUS", "id Software, Bethesda Softworks") counts for each of them
const ofRow = (g, keys) => keys.includes(pubKey(g.p)) || String(g.p || "").split(/[\/,]/).some(n => keys.includes(pubKey(n)));
const pubsale = [];
PUB_ROWS.forEach(([key, name, keys]) => {
  const list = mains.filter(id => { const g = games[id]; return ofRow(g, keys) && Number(g.pr) > 0 && Number(g.m) > Number(g.pr) && !(g.e && Date.parse(g.e) <= NOW); });
  if (list.length < PUB_MIN) return;
  // its publisher page: every game of the row's names (a big publisher is several of the store's publishers: two Square
  // Enix ids, Microsoft Studios and Xbox Game Studios...), saved with the publishers' games as "row-<key>" (pubKey keys
  // have no "-")
  pubGames["row-" + key] = { name, ids: ids.filter(id => { const g = games[id]; return g && !g.a && g.t && ofRow(g, keys); }) };
  pubsale.push({ key, name, id: "row-" + key, pub: Object.keys(list.reduce((m, id) => { m[games[id].p] = 1; return m; }, {}))[0], n: list.length,
                 games: list.sort((a, b) => rc(b) - rc(a)).slice(0, 20).map(id => clean(entry(id, games[id]))) });
});
write(plat + "_pubgames.json", { updatedAt: new Date().toISOString(), pubs: pubGames, byName });
pubsale.sort((a, b) => b.games.reduce((s, g) => s + (g.rc || 0), 0) - a.games.reduce((s, g) => s + (g.rc || 0), 0));
const homeFile = plat + "_home.json", home = read(homeFile, null);
if (home && home.sections) { home.sections.pubsale = pubsale; write(homeFile, home); }

// ---------- upcoming games from acclaimed studios (Xbox) / publishers (PlayStation) ----------
// The studios whose released games have the most store ratings and the best review scores, and their games still to
// come. Xbox: the developer (dv, from the store's product data: xPublisherIds_), else the publisher; PlayStation's store
// names no developer, so there it's the publisher (pk).
//   acclaim of a studio = its average review score (Metascore, else stars x 20 with 50+ ratings) x log10(1 + all its
//   games' store ratings); it needs ACCLAIM_MIN_SCORED games with a score and ACCLAIM_MIN_RATINGS ratings in all.
const ACCLAIM_STUDIOS = 40, ACCLAIM_MIN_SCORED = 2, ACCLAIM_MIN_RATINGS = PS ? 20000 : 5000, ACCLAIMED_N = 80;
const reviewScore = g => mcOf(g) || (g.ra && g.ra[1] >= 50 ? Number(g.ra[0]) * 20 : 0);
const studioKey = g => !PS && g.dv ? "d" + pubKey(g.dv) : pk(g);
const studioName = g => !PS && g.dv ? g.dv : g.p || "";
function acclaimed() {
  const st = Object.create(null);
  mains.forEach(id => {
    const g = games[id];
    if (!relOf(g) || relOf(g) > NOW) return;
    const k = studioKey(g);
    if (!k || k === "d") return;
    const s = st[k] || (st[k] = { name: studioName(g), n: 0, rc: 0, scored: 0, sum: 0 });
    s.n++; s.rc += rc(id);
    const sc = reviewScore(g);
    if (sc) { s.scored++; s.sum += sc; }
  });
  const top = Object.keys(st).map(k => Object.assign({ k }, st[k], { score: st[k].scored ? st[k].sum / st[k].scored : 0 }))
    .filter(s => s.scored >= ACCLAIM_MIN_SCORED && s.rc >= ACCLAIM_MIN_RATINGS)
    .map(s => Object.assign(s, { acclaim: s.score * Math.log10(1 + s.rc) }))
    .sort((a, b) => b.acclaim - a.acclaim).slice(0, ACCLAIM_STUDIOS);
  const rank = Object.create(null);
  top.forEach((s, i) => { rank[s.k] = i; });
  // their games still to come (with a date, within 3 years), soonest first, one per game: its standard edition (the one
  // without an edition in its name, else the cheapest), dated by its earliest edition (early access)
  const coming = Object.create(null);
  ids.forEach(id => {
    const g = games[id];
    if (!isGame(g) || !(relOf(g) > NOW && relOf(g) < NOW + 3 * 365 * DAY) || rank[studioKey(g)] === undefined) return;
    const k = gid(id), c = coming[k] || (coming[k] = { ids: [], t: Infinity });
    c.ids.push(id); c.t = Math.min(c.t, relOf(g));
  });
  const list = Object.keys(coming).map(k => {
    const c = coming[k], rep = c.ids.slice().sort(stdCmp)[0];
    return { id: rep, t: c.t };
  }).sort((a, b) => a.t - b.t || rank[studioKey(games[a.id])] - rank[studioKey(games[b.id])]).slice(0, ACCLAIMED_N).map(x => x.id);
  return {
    by: PS ? "publisher" : "studio",
    studios: top.map(s => ({ name: s.name, games: s.n, ratings: s.rc, score: Math.round(s.score) })),
    games: list.map(id => Object.assign(clean(entry(id, games[id])), { studio: studioName(games[id]) }))
  };
}

// ---------- PS Plus: new in the catalog, and announced ----------
// What's new comes from PlayStation's own page, https://www.playstation.com/en-us/ps-plus/whats-new/: the month's Game
// Catalog additions (each with its "Available <date>"), monthly games and Classics Catalog additions. Its games link to
// their playstation.com page, whose conceptId meta tag is the store's concept (gid "c" + concept); the Classics have
// names only. Each game found is kept in ps_plus_added.json with the day it was added (its "Available" date, else the
// day this job first saw it there), for PSPLUS_NEW_DAYS, so last month's additions stay listed after the page moves on.
// (Comparing the catalog from one run to the next doesn't work: the game files only have the games the store lists
// that day, mostly the ones on sale, so a sale brought years-old catalog games back as "new".)
const PSPLUS_TIERS = ["psessential", "psextra", "pspremium"];
const PS_WEB = "https://www.playstation.com";
const UA = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36" };
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const unent = t => String(t || "").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&#39;|&#8217;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
// "November 17" -> the day, this year (or last year's, in January for a December date)
const dayOf = (md, today) => {
  const m = /([a-z]+)\s+(\d{1,2})/i.exec(md || ""), mo = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  if (mo < 0) return null;
  const y = new Date(today).getUTCFullYear(), t = Date.UTC(y, mo, Number(m[2]));
  return t - today > 180 * DAY ? Date.UTC(y - 1, mo, Number(m[2])) : t;
};
// the page's sections: [{slug, name, date, cat}] (cat: catalog, monthly, trials, classics)
function whatsNew(html) {
  const at = re => { const m = re.exec(html); return m ? m.index : -1; };
  const cut = [["catalog", at(/New to the Game Catalog/)], ["monthly", at(/Your latest monthly games/)], ["trials", at(/New games for you to trial/)],
    ["classics", at(/Classics Catalog updates/)], ["end", at(/More great features|PlayStation Plus content packs/)]].filter(c => c[1] >= 0).sort((a, b) => a[1] - b[1]);
  const out = [];
  cut.slice(0, -1).forEach(([cat, from], i) => {
    const seg = html.slice(from, cut[i + 1][1]);
    if (cat !== "classics") {
      // each game's link, and the "Available <date>" that follows it, before the next game's link
      const re = /href="\/[a-z]{2}-[a-z]{2}\/games\/([a-z0-9-]+)\/?"/g, links = [];
      let m;
      while ((m = re.exec(seg))) links.push([m[1], m.index]);
      links.forEach(([slug, pos], j) => {
        if (out.some(x => x.slug === slug && (x.cat === "trials") === (cat === "trials"))) return;
        const next = links.slice(j + 1).find(l => l[0] !== slug), part = seg.slice(pos, next ? next[1] : seg.length);
        const d = /Available\s+(?:on\s+)?([A-Z][a-z]+\s+\d{1,2})/.exec(part.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " "));
        out.push({ slug, date: d ? d[1] : null, cat });
      });
    } else {
      // names only: the carousel's "Go to slide 1 - Soul Reaver 2" (not its link to the guide)
      const re = /Go to slide \d+ - ([^"<]+)/g;
      let m;
      while ((m = re.exec(seg))) {
        const name = unent(m[1]).replace(/\s*\|.*$/, "");
        if (name && !/\b(guide|catalog|view)\b/i.test(name) && !out.some(x => x.name === name)) out.push({ name, cat });
      }
    }
  });
  return out;
}
// a playstation.com game page's concept, kept from one run to the next (it doesn't change)
async function conceptOf(slug, known) {
  if (known[slug]) return known[slug];
  try {
    const r = await fetch(`${PS_WEB}/en-us/games/${slug}/`, { headers: UA });
    const m = r.ok && /<meta name="conceptId" content="(\d+)"/.exec(await r.text());
    if (m) known[slug] = m[1];
  } catch (e) {}
  return known[slug] || null;
}
// the edition PS Plus has of a game (game key): the one in a PS Plus tier, else its standard edition. The game's main
// edition (the most rated) is often a deluxe one PS Plus doesn't include, shown at its own price ("DEATH STRANDING 2:
// ON THE BEACH Digital Deluxe Edition" for Death Stranding 2)
const plusEdition = k => {
  const inPlus = (byGame[k] || []).filter(id => (games[id].ti || []).some(t => PSPLUS_TIERS.includes(t)));
  return inPlus.length ? inPlus.slice().sort(stdCmp)[0] : standard[k] || main[k] || null;
};
// …and the one Premium has a trial of
const trialEdition = id => {
  const k = gid(id), on = (byGame[k] || []).filter(x => (games[x].ti || []).includes("pstrial"));
  // (one sold on its own: not "Standard Ed. (WWZ Loyalty)", an edition for owners of another game that has no price)
  return on.length ? on.slice().sort((a, b) => !(games[a].m > 0) - !(games[b].m > 0) || stdCmp(a, b))[0] : standard[k] || main[k] || id;
};
const asPlus = id => (id && games[id] && plusEdition(gid(id))) || id;
// a PS Plus row's card: the game's cover only. Its square art can be the edition on sale's (Like a Dragon: Pirate Yakuza
// in Hawaii's page shows its Deluxe Edition's deal, and that edition's art), not the edition PS Plus has.
const plusEntry = id => { const e = clean(entry(id, games[id])); delete e.sq; return e; };
// the day a game announced on the PlayStation Blog joins PS Plus ("YYYY-MM-DD"), which the post doesn't say: the monthly
// games come on the first Tuesday of the month they're for ("Monthly Games for January"), the catalog's on the Tuesday
// after the post (posts come out on Wednesdays). The post's own date is the day it was announced, not the day it comes.
function plusDay(it) {
  const tue = t => { const d = new Date(t); d.setUTCHours(0, 0, 0, 0); do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() !== 2); return d; };
  const mo = MONTHS.indexOf(((/\bfor\s+([a-z]+)/i.exec(it.title) || [])[1] || "").toLowerCase());
  if (/monthly/i.test(it.title) && mo >= 0) {
    const p = new Date(it.date), y = p.getUTCFullYear() + (mo < p.getUTCMonth() ? 1 : 0);
    return tue(Date.UTC(y, mo, 1) - DAY).toISOString().slice(0, 10);
  }
  return tue(it.date).toISOString().slice(0, 10);
}
async function psPlus() {
  const now = new Set(ids.filter(id => isGame(games[id]) && (games[id].ti || []).some(t => PSPLUS_TIERS.includes(t))));
  const kept = read("ps_plus_added.json", null), keep = kept || { games: {}, concepts: {} };
  const saved = keep.games || {}, concepts = keep.concepts || {}, soon = [];
  let trials = [];
  try {
    const r = await fetch(`${PS_WEB}/en-us/ps-plus/whats-new/`, { headers: UA });
    const html = r.ok ? await r.text() : "", found = whatsNew(html);
    // a game without a date: the day it was first seen on the page; on the very first run, the 1st of the page's month
    const month = dayOf(((/What(?:&#39;|')s new in ([A-Z][a-z]+)/.exec(html) || [])[1] || "") + " 1", NOW), undated = !kept && month <= NOW ? month : NOW;
    for (const f of found) {
      let id = null;
      if (f.slug) { const cn = await conceptOf(f.slug, concepts); id = (cn && main["c" + cn]) || byTitle[editionKey(f.slug.replace(/-/g, " "))] || null; }
      else id = byTitle[editionKey(f.name)] || null;
      if (!id) { console.log("PS Plus what's new: no game found for " + (f.slug || f.name)); continue; }
      // Premium's new game trials: the page's own list in its order (the newest first), which has no dates. Not games PS Plus
      // includes: a game that has since joined the catalog isn't a trial any more
      if (f.cat === "trials") {
        id = trialEdition(id);
        const e = plusEntry(id);
        if (!now.has(id) && !trials.some(x => x.id === id)) trials.push(Object.assign(e, { tiers: (e.tiers || []).filter(t => t !== "pstrial").concat("pstrial") }));
        continue;
      }
      const k = gid(id), day = f.date ? dayOf(f.date, NOW) : null, old = saved[k];
      if (day && day > NOW) { id = asPlus(id); const d = new Date(day).toISOString().slice(0, 10); soon.push(Object.assign(plusEntry(id), { tier: f.cat === "monthly" ? "Essential" : "Extra & Premium", announced: d, on: d })); continue; }   // not in the catalog yet
      saved[k] = { id, cat: f.cat, d: day || (old && old.d) || undated };
    }
    console.log("PS Plus what's new: " + found.length + " games on the page" + (r.ok ? "" : " (HTTP " + r.status + ")"));
  } catch (e) { console.log("PS Plus what's new couldn't be read: " + e.message); }
  Object.keys(saved).forEach(k => { if (!(saved[k].d > NOW - PSPLUS_NEW_DAYS * DAY) || !games[saved[k].id]) delete saved[k]; });
  write("ps_plus_added.json", { updatedAt: new Date().toISOString(), games: saved, concepts });
  const added = Object.keys(saved).sort((a, b) => saved[b].d - saved[a].d || rc(saved[b].id) - rc(saved[a].id))
    .map(k => { const id = asPlus(saved[k].id); return Object.assign(plusEntry(id), { added: new Date(saved[k].d).toISOString().slice(0, 10), cat: saved[k].cat }); });
  // the PlayStation Blog's monthly announcements: "PlayStation Plus Monthly Games for December: A, B, C" and
  // "PlayStation Plus Game Catalog for December: A, B, C and more"
  let coming = [];
  try {
    const r = await fetch("https://blog.playstation.com/feed/", { headers: { "User-Agent": "Mozilla/5.0 GameDealTrack lists" } });
    const xml = r.ok ? await r.text() : "";
    const items = xml.split(/<item>/).slice(1).map(x => ({
      title: ((x.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/) || [])[1] || "").replace(/&#8217;/g, "'").replace(/&amp;/g, "&").replace(/&#8211;|&#8212;/g, "-"),
      date: Date.parse((x.match(/<pubDate>([^<]+)<\/pubDate>/) || [])[1]) || 0
    }));
    const byKey = byTitle;
    const out = [];
    items.filter(it => /playstation plus (monthly games|game catalog|games? catalog|extra|premium)/i.test(it.title) && it.date > NOW - 35 * DAY).forEach(it => {
      const tier = /monthly/i.test(it.title) ? "Essential" : /premium/i.test(it.title) ? "Premium" : "Extra & Premium";
      const list = String(it.title.split(/:\s*/).slice(1).join(": ")).replace(/,?\s*(and|&)\s*more\b.*$/i, "");
      list.split(/,\s*|\s+(?:and|&)\s+/).forEach(n => {
        const id = asPlus(byKey[editionKey(n)]);
        if (id && !now.has(id) && !saved[gid(id)] && !out.some(x => x.id === id)) out.push(Object.assign(plusEntry(id), { tier, announced: new Date(it.date).toISOString().slice(0, 10), on: plusDay(it) }));
      });
    });
    coming = out;
  } catch (e) { console.log("PS Plus announcements couldn't be read: " + e.message); }
  if (!coming.length) { const old = read(plat + "_lists.json", {}); coming = ((old.psplus || {}).coming || []).filter(g => !now.has(g.id) && !saved[games[g.id] ? gid(g.id) : g.id]); }   // keep the last ones found
  // (and the games the what's new page dates later this month)
  soon.forEach(g => { if (!coming.some(x => x.id === g.id || games[x.id] && gid(x.id) === gid(g.id))) coming.push(g); });
  if (!trials.length) trials = (read(plat + "_lists.json", {}).psplus || {}).trials || [];   // keep the last ones found
  return { added, coming, trials };
}

(async () => {
  const out = { updatedAt: new Date().toISOString(), plat, year, bestYears, recent, month, upcoming, free, meta, publishers, acclaimed: acclaimed() };
  if (PS) out.psplus = await psPlus();
  write(plat + "_lists.json", out);
  // the home page's row: the same games, soonest first (it replaces the "Most wanted" row). Xbox only: PlayStation's home
  // page has no "From acclaimed publishers" row (the list page keeps it)
  const h = read(homeFile, null);
  if (h && h.sections) {
    // (and the both-stores home page's "Recently added to PS Plus" row)
    if (PS) { delete h.sections.acclaimed; delete h.sections.acclaimedBy; h.sections.psadded = out.psplus.added.slice(0, 15); }
    else { h.sections.acclaimed = out.acclaimed.games.slice(0, 20); h.sections.acclaimedBy = out.acclaimed.by; }
    delete h.sections.wanted; delete h.sections.wantedSrc; write(homeFile, h);
  }
  console.log("Lists (" + plat + "): recent " + recent.length + ", upcoming " + upcoming.length + ", free " + free.length + ", Metacritic " + meta.length +
    ", publishers " + publishers.length + ", best of " + years.join("/") + ", acclaimed " + out.acclaimed.by + "s' upcoming games " + out.acclaimed.games.length + " (top: " + out.acclaimed.studios.slice(0, 8).map(s => s.name).join(", ") + ")" +
    (PS ? ", PS Plus added " + out.psplus.added.length + ", coming " + out.psplus.coming.length + ", trials " + out.psplus.trials.length : "") + ", publisher rows " + pubsale.map(p => p.name + " " + p.n).join(", "));
})();
