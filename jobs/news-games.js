// The games a news headline can name, for the site's news page (/headlines): it shows a story's game with its price while
// that game is on sale. After each Xbox and PlayStation run, from the game pages' files.
//
//   data/<xbox|ps>_newsgames.json   {updatedAt, g, a, x}
//     g   {name: [title, id, key, price, msrp, sale's end (ms, 0 none)]}: well-known games, as their normal edition, with the US
//         price; the page prices them in the visitor's region with id and key (0: none). name: newsTitle (jobs/series.js), and
//         the page reads headlines the same way (words)
//     a   {short name: name}: "spider man 2" is "marvel spider man 2"
//     x   other games whose name starts with one of g's: a story on "Elden Ring Nightreign" isn't on "Elden Ring"
//
// Left out, as a headline with their name is often about something else: names of one word ("Control", "Prey") and names
// that are a whole series' ("Resident Evil", "Call of Duty").
//
// node jobs/news-games.js xbox|ps
const fs = require("fs"), path = require("path");
const { newsTitle } = require("./series.js");
const { editionRank } = require("./deal-worth.js");
const DATA = path.resolve(process.env.DATA_DIR || "data");
const SHARDS = 64, KNOWN = 1000;   // store ratings a game needs
const NOT_GAME = /\b(add-?ons?|upgrade|season pass|dlc|expansion|soundtrack|currency|points|coins|credits|costume|skins?|bonus|demo|trial|beta|playtest|test server|pack)\b/i;
// platforms and versions in a store title: "Hogwarts Legacy Xbox Series X|S Version", "Bloodborne™ PS4 & PS5"
const PLATFORMS = /\(?\b(for )?(xbox series x ?[|&\/] ?s|xbox series x|xbox one|xbox 360|ps4|ps5|playstation ?[45]|windows( 10| 11)?)\b\)?( version| edition)?|\bcross-gen bundle\b|\bdigital version\b/gi;
const SHORT = /^(marvel|tom clancy|call of duty|sid meier|disney|ea sports) /;
const nameOf = t => newsTitle(String(t).replace(PLATFORMS, " ").replace(/\s[&|,]\s*(?=[&|,]|$)/g, " "));
const shown = t => String(t).replace(/[™®©]/g, "").replace(PLATFORMS, " ").replace(/\s*[-–:]?\s*\b(digital )?standard( digital)? edition\b/i, "").replace(/\s{2,}/g, " ").replace(/[\s&|,:–-]+$/, "").trim();
const wordy = k => k.includes(" ") && k.length >= 6;

// games: {id: game page data}; keys: {id: its key in the regions' price files}
function index(games, keys, now) {
  const by = new Map(), all = new Set();
  for (const id of Object.keys(games)) {
    const g = games[id];
    if (!g || !g.t || g.a || g.kd || g.rg || g.pc || g.np || NOT_GAME.test(g.t) || editionRank(g.t.replace(PLATFORMS, " ")) > 2) continue;
    const k = nameOf(g.t);
    if (!wordy(k)) { if (k) all.add(k); continue; }
    all.add(k);
    (by.get(k) || by.set(k, []).get(k)).push(id);
  }
  const names = [...all].sort(), g = {}, a = {}, series = [], rc = id => (games[id].ra && games[id].ra[1]) || 0, rank = id => editionRank(games[id].t.replace(PLATFORMS, " "));
  const x = new Set();
  // the names that go on from this one: three or more ("Mass Effect" 2, 3, Andromeda) and it's a series' name. Those that go on
  // with a number the page tells apart by itself
  const from = k => { const out = []; let i = 0, hi = names.length; while (i < hi) { const m = (i + hi) >> 1; if (names[m] <= k) i = m + 1; else hi = m; }
    for (; i < names.length && names[i].startsWith(k); i++) if (names[i][k.length] === " ") out.push(names[i]); return out; };
  for (const [k, ids] of by) {
    const known = Math.max(...ids.map(rc));
    if (known < KNOWN) continue;
    const all_ = from(k), more = all_.filter(m => !/^\d+( |$)/.test(m.slice(k.length + 1)));
    if (new Set(all_.map(m => m.slice(k.length + 1).split(" ")[0])).size >= 3) { series.push([known, k]); continue; }
    // the normal edition, or the whole game with its extras; not a Deluxe or Ultimate one: its sale isn't the game's
    const id = ids.filter(i => rank(i) < 2 && Number(games[i].pr) > 0).sort((p, q) => rank(p) - rank(q) || rc(q) - rc(p) || games[p].m - games[q].m)[0];
    if (!id) continue;
    const e = games[id], price = Number(e.pr), ends = Date.parse(e.e) || 0;
    const over = ends && ends <= now, was = Number(e.m) || price;
    g[k] = [shown(e.t), id, keys[id] || 0, over ? was : price, was, over ? 0 : ends];
    more.forEach(m => x.add(m));
    const s = k.replace(SHORT, "");
    if (s !== k && s.split(" ").length > 2 && !by.has(s)) a[s] = k;   // ("spider man" alone is the films too)
  }
  Object.keys(g).forEach(k => x.delete(k));
  return { g, a, x: [...x], series: series.sort((p, q) => q[0] - p[0]).map(s => s[1]) };
}

function main(plat) {
  const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8")); } catch (e) { return d; } };
  const games = {}, keys = {};
  for (let n = 0; n < SHARDS; n++) Object.assign(games, read(plat + "_games_" + n + ".json", {}).games);
  if (Object.keys(games).length < 100) { console.log("News games: the " + plat + " game pages aren't here, nothing written"); return; }
  if (plat === "ps") (read("ps_sales.json", {}).games || []).forEach(g => { if (g.productId && g.key) keys[g.productId] = g.key; });
  const { series, ...out } = index(games, keys, Date.now()), body = JSON.stringify({ updatedAt: new Date().toISOString(), ...out });
  fs.writeFileSync(path.join(DATA, plat + "_newsgames.json"), body);
  console.log("News games (" + plat + "): " + Object.keys(out.g).length + " games, " + Object.values(out.g).filter(r => r[3] < r[4]).length + " on sale, " + Math.round(body.length / 1024) +
    " KB; left out as a series' name: " + series.length + " (" + series.slice(0, 25).join(", ") + ")");
}
module.exports = { index, nameOf };
if (require.main === module) main(process.argv[2] === "ps" ? "ps" : "xbox");
