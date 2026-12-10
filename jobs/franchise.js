// The week's franchise sale on each store: a game series with several of its games on sale at once ("The Resident Evil
// franchise is on sale on Xbox: 6 games from $7.99"). jobs/franchise-card.js picks it and draws its pictures,
// jobs/social.js franchise queues its posts (.github/workflows/social-franchise.yml, once a week). See SOCIAL.md.
//
//   node jobs/franchise.js        prints this week's ranking on both stores (nothing is written)
//
//   FRANCHISE_PICK=<name>  (a manual run) that franchise instead of the best one, when it qualifies
//
// The rules:
//   - a franchise is the games whose titles have the same series (jobs/series.js seriesOf); a series whose name starts
//     with another's joins it ("Resident Evil Village" is Resident Evil, "Halo Wars" is Halo)
//   - only full games count, from the store's game list (<plat>_catalog.json: no add-ons, skins, packs), each game once
//     at its cheapest edition (PlayStation: its store page; Xbox: its title without the edition), at least MIN_PCT off
//     and on sale for at least MIN_DAYS more; bundles of several games (trilogies, collections) don't count
//   - at least MIN_GAMES of them, MIN_KNOWN of them with a Metascore or among the store's best-selling 10%
//   - not posted in the last COOLDOWN_DAYS on that store
//   - big: well known apart from this sale (fame, below: its games' sales, Metascore and how often the news names it),
//     at least MIN_FAME; a week with no big franchise on sale has no franchise post
//   - the big ones ranked by: how well its games sell (and whether they're in the store's charts) 30, Metascore 20, news of a new game
//     in the series (a sequel, a remake, a leak) 20, discount 15, number of games (up to 6) 15
const fs = require("fs"), path = require("path");
const { words, EDITION_WORDS, newsTitle, seriesOf } = require("./series.js");
const DATA = path.resolve(process.env.DATA_DIR || "data");
const MIN_GAMES = 3, MIN_KNOWN = 2, MIN_PCT = 40, MIN_DAYS = 2, COOLDOWN_DAYS = 60, PAGE = 7, MIN_FAME = 22;
const ADDON = /\b(season pass|character pass|car pass|dlc|expansion|soundtrack|costume|pack|content|membership|treasure map|add-?ons?|upgrade|points|coins|currency|v-bucks|crowns|shark card|skins?|bounty)\b/i;
const MULTI = /\b(trilogy|collection|bundle|saga|anthology|kollection|double pack|redux)\b|\+|&/i;
const STORE = { xbox: { name: "Xbox", dir: "xbox" }, ps: { name: "PlayStation", dir: "playstation" } };
const SMALL = new Set(["of", "the", "and", "a", "an", "in", "on", "to", "for", "at", "by"]);
const NAMES = { "middle earth": "Middle-earth" };   // spellings the titles don't settle
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8")); } catch (e) { return d; } };
const clamp01 = x => Math.max(0, Math.min(1, x));
const pctOff = g => Math.round((1 - g.price / g.msrp) * 100);
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const fullImg = u => !u ? "" : /^https?:/.test(u) ? u : u[0] === "~" ? "https://image.api.playstation.com/vulcan/ap/rnd/" + u.slice(1)
  : "https://store-images.s-microsoft.com/image/" + u;

// words in capitals read as words ("RESIDENT EVIL" -> Resident Evil), not short ones or numerals ("NFL", "VII")
const unshout = s => s.replace(/[A-Za-z][A-Za-z'’]*/g, w => w.length > 3 && w === w.toUpperCase() && !/^[IVXL]+$/.test(w) ? w[0] + w.slice(1).toLowerCase() : w);
// the franchise's name as the store spells it most ("Resident Evil" over "RESIDENT EVIL"), from its key ("resident evil")
function nameOf(key, titles) {
  if (NAMES[key]) return NAMES[key];
  const re = new RegExp("\\b" + key.split(" ").map(esc).join("[^A-Za-z0-9]+") + "\\b", "i"), seen = {};
  titles.forEach(t => { const m = re.exec(String(t).replace(/[™®©]/g, "")); if (m) seen[m[0]] = (seen[m[0]] || 0) + 1; });
  const best = Object.keys(seen).sort((a, b) => (a === a.toUpperCase()) - (b === b.toUpperCase()) || seen[b] - seen[a])[0];
  if (!best) return key.replace(/\b\w/g, c => c.toUpperCase());
  return best === best.toUpperCase() ? best.toLowerCase().split(" ").map((w, i) => i && SMALL.has(w) ? w : w[0].toUpperCase() + w.slice(1)).join(" ") : best;
}
// a game's name without its edition ("Battlefield 6 Game of the Year Edition" -> Battlefield 6): its price is the cheapest
// edition's, and the edition's name crowds the pictures. The franchise's own words in its spelling, no capitals shouting.
function gameName(title, name) {
  let t = String(title).replace(/[™®©]/g, "").replace(/\s*\((xbox one|xbox series x\|s|ps4|ps5|pc)\)/ig, "")
    .replace(/\s+for xbox( series x\|s| one)?$/i, "").replace(/\s*[-–—:]?\s*cross-gen bundle$/i, "")
    .replace(/\s*[-–—:]?\s*((game of the year|[A-Za-z0-9'’.]+)\s+){1,2}edition\b.*$/i, "").replace(/\s+/g, " ").trim();
  t = t.replace(new RegExp("\\b" + name.split(/[^A-Za-z0-9]+/).filter(Boolean).map(esc).join("[^A-Za-z0-9]+") + "\\b", "i"), name);
  return unshout(t);
}

function pick(plat, opts) {
  const o = Object.assign({ now: Date.now(), log: false }, opts);
  const sales = (read(plat + "_sales.json", {}).games || []), cat = (read(plat + "_catalog.json", {}).games || []);
  const scores = read(plat === "ps" ? "ps_scores.json" : "scores.json", {}), home = (read(plat + "_home.json", {}).sections || {});
  const news = (read("social/" + plat + "-news.json", {}).items || []);
  const posted = read("social/franchise-posted.json", {});
  if (!sales.length || !cat.length) { if (o.log) console.log("Franchise " + plat + ": no sale or game list"); return null; }
  // the store's games (its catalog), by product id; a game's place in it says how well it sells (PlayStation: its rank;
  // Xbox: the list's order, best-selling first)
  const byPid = {}, place = new Map(), N = cat.length;
  cat.forEach((r, i) => { place.set(r, plat === "ps" ? Number(r[7]) || N : i + 1);
    (plat === "ps" ? [r[13]].concat(String(r[16] || "").split(",")) : [r[0]]).filter(Boolean).forEach(id => { if (!byPid[id]) byPid[id] = r; }); });
  const charts = new Set();
  ["popular", "bestselling", "played", "trendsale"].forEach(k => (home[k] || []).forEach(e => { charts.add(e.id); if (e.pid) charts.add(e.pid); }));
  const items = [];
  for (const g of sales) {
    const r = byPid[g.productId];
    if (!r || g.pc || !(g.msrp > g.price) || !(g.price > 0) || ADDON.test(g.title)) continue;
    const pct = pctOff(g);
    if (pct < MIN_PCT || (g.saleEnds && Date.parse(g.saleEnds) - o.now < MIN_DAYS * 864e5)) continue;
    const s = seriesOf(g.title);
    if (!s) continue;
    const v = scores[r[0]] || scores[g.productId], mc = Number(Array.isArray(v) ? v[0] : v) || 0, multi = MULTI.test(g.title);
    items.push({ s, multi, key: (multi ? "multi:" : "") + (plat === "ps" ? "c" + r[0] : newsTitle(g.title)),
      id: g.productId, title: g.title, price: Number(g.price), msrp: Number(g.msrp), currency: g.currency || "USD", pct, mc, rank: place.get(r),
      chart: charts.has(r[0]) || charts.has(g.productId), image: fullImg(g.image), sq: fullImg(g.sq || g.image), released: g.released || "", ends: g.saleEnds || "" });
  }
  // "resident evil village" joins "resident evil" when that's a series on sale too
  const names = [...new Set(items.map(i => i.s))].sort((a, b) => a.length - b.length);
  const root = s => names.find(n => n !== s && s.startsWith(n + " ")) || s;
  const groups = {};
  items.forEach(i => { const s = root(i.s), G = groups[s] = groups[s] || {}; if (!G[i.key] || i.price < G[i.key].price) G[i.key] = i; });
  const heads = news.map(it => ({ src: it.src, t: it.t, n: words(it.t), w: (a => a <= 2 ? 1 : a <= 7 ? .5 : .25)((o.now - Date.parse(it.at)) / 864e5) }));
  const popf = r => clamp01(1 - Math.log10(r) / Math.log10(N));
  const ranked = [];
  for (const [s, G] of Object.entries(groups)) {
    const games = Object.values(G).filter(x => !x.multi);
    if (games.length < MIN_GAMES || games.filter(x => x.mc || x.rank <= N * .1).length < MIN_KNOWN) continue;
    const last = posted[plat + ":" + s];
    // a manual run that names it and forces it (SOCIAL_FORCE=1, e.g. to post it again where it failed) skips the wait
    const forced = process.env.SOCIAL_FORCE === "1" && process.env.FRANCHISE_PICK && words(process.env.FRANCHISE_PICK).trim() === s;
    if (last && !forced && o.now - Date.parse(last) < COOLDOWN_DAYS * 864e5) { if (o.log) console.log("  (" + s + ": posted " + last.slice(0, 10) + ")"); continue; }
    const ranks = games.map(x => x.rank).sort((a, b) => a - b);
    const pop = clamp01((popf(ranks[0]) + popf(ranks[1])) / 2 + games.filter(x => x.chart).length * .15);
    const mcs = games.map(x => x.mc).filter(Boolean), avgmc = mcs.length ? mcs.reduce((a, b) => a + b, 0) / mcs.length : 0;
    // news of a new game in the series ("Resident Evil 10", "the next Halo game", "KOTOR Remake"), each site once
    const re = new RegExp(" (" + s + " (\\d+|remake|remaster|remastered|reboot|sequel|revival|game)|(next|new) " + s + ") "), sites = {};
    heads.forEach(h => { if (re.test(h.n) && h.w > (sites[h.src] || { w: 0 }).w) sites[h.src] = h; });
    const nw = clamp01(Object.values(sites).reduce((a, h) => a + h.w, 0) / 4);
    const deal = games.reduce((a, x) => a + x.pct, 0) / games.length / 100, size = Math.min(games.length, 6) / 6;
    const score = 30 * pop + 20 * clamp01((avgmc - 70) / 20) + 20 * nw + 15 * deal + 15 * size;
    // how big it is, apart from this sale: how well its games sell 40, their Metascore 10, the headlines of the last 14
    // days that name it (whatever they say) 2 each, up to 5. Below MIN_FAME it isn't posted (a week without a big one
    // has no franchise post): with the store data of Dec 2026, Resident Evil, Halo, Mortal Kombat, Fable and Monster
    // Hunter pass on Xbox, Battlefield, Call of Duty, Doom, Final Fantasy and Guilty Gear on PlayStation; Tomb Raider,
    // Naruto, Saints Row and Dragon Ball don't
    const named = new RegExp(" " + s + " "), talk = heads.filter(h => named.test(h.n)).length;
    const fame = 40 * pop + 10 * clamp01((avgmc - 70) / 20) + 2 * Math.min(talk, 5);
    ranked.push({ key: s, score, fame, games, news: Object.values(sites).map(h => h.t), r1: ranks[0], r2: ranks[1], charts: games.filter(x => x.chart).length, avgmc, talk });
  }
  ranked.sort((a, b) => (b.fame >= MIN_FAME) - (a.fame >= MIN_FAME) || b.score - a.score);   // the big ones first
  if (o.all) ranked.forEach(f => console.log([f.key, f.score.toFixed(1), f.fame.toFixed(1), f.games.length, f.r1, f.r2, f.charts, f.avgmc.toFixed(0), f.talk, f.news.length].join("|")));
  if (o.log) ranked.slice(0, 8).forEach((f, i) => console.log("  " + (f.fame < MIN_FAME ? "small " : i ? "next  " : "picked") + " " + f.score.toFixed(1) + " (fame " + f.fame.toFixed(0) + ")  " + f.key + ": " + f.games.length +
    " games from $" + Math.min(...f.games.map(g => g.price)).toFixed(2) + (f.news.length ? "; news: " + f.news.length + " (" + f.news[0] + ")" : "")));
  // FRANCHISE_PICK (a manual run): that franchise instead of the best, when it qualifies ("Resident Evil")
  const want = o.want != null ? o.want : process.env.FRANCHISE_PICK ? words(process.env.FRANCHISE_PICK).trim() : "";
  // a named one is posted however big it is (the person running it chose it); else the best big one, or none this week
  const f = want ? ranked.find(x => x.key === want) : ranked.find(x => x.fame >= MIN_FAME);
  if (!want && !f && o.log) console.log("  no big franchise on sale this week (fame " + MIN_FAME + "+): nothing posted");
  if (want && o.log) console.log("  " + (f ? "chosen: " + want : want + " doesn't qualify on this store"));
  if (!f) return null;
  const name = nameOf(f.key, f.games.map(g => g.title));
  // oldest first (the store's release date); each game under its own name, without the edition
  const games = f.games.map(g => Object.assign(g, { name: gameName(g.title, name), year: Number(String(g.released).slice(0, 4)) || 9999 }))
    .sort((a, b) => a.year - b.year || String(a.released).localeCompare(String(b.released)));
  return { plat, key: f.key, name, slug: words(name).trim().replace(/ /g, "-"), store: STORE[plat].name, games, news: f.news,
    from: Math.min(...games.map(g => g.price)), currency: games[0].currency, ends: games.map(g => g.ends).filter(Boolean).sort()[0] || "" };
}

// the games a picture shows: all of them up to PAGE, else the best known PAGE-1 (by Metascore, then sales; still oldest
// first) and a "+N more" line
function shown(fr) {
  if (fr.games.length <= PAGE) return { games: fr.games, more: 0 };
  const best = new Set([...fr.games].sort((a, b) => (b.mc || 0) - (a.mc || 0) || a.rank - b.rank).slice(0, PAGE - 1));
  return { games: fr.games.filter(g => best.has(g)), more: fr.games.length - PAGE + 1 };
}
// all the games, oldest first, split evenly into pictures of at most PAGE (Instagram's carousel, Facebook)
function pages(fr) {
  const n = Math.ceil(fr.games.length / PAGE), z = Math.ceil(fr.games.length / n), out = [];
  for (let i = 0; i < fr.games.length; i += z) out.push(fr.games.slice(i, i + z));
  return out;
}

// the post's lines: the games by price, cheapest first, the numbered ones of a price together ("Resident Evil 2, 3 and 7:
// $7.99"), the others by the rest of their name ("Village and Resident Evil 4: $9.99")
const money = (n, cur) => (cur && cur !== "USD" ? cur + " " : "$") + Number(n).toFixed(2);
const and = list => list.length < 2 ? list[0] || "" : list.slice(0, -1).join(", ") + " and " + list[list.length - 1];
function priceLines(fr) {
  const lead = new RegExp("^" + esc(fr.name) + "\\s*[:\\-–—]?\\s*", "i"), num = /^(\d+|[IVX]+)\b\s*(.*)$/;
  // a numbered game is "<name> <number>" ("Resident Evil 7", its subtitle dropped) when no other game has that number
  const nums = {};
  fr.games.forEach(g => { const m = num.exec(g.name.replace(lead, "")); if (lead.test(g.name) && m) nums[m[1]] = (nums[m[1]] || 0) + 1; });
  const subs = {};
  fr.games.forEach(g => { if (g.s && g.s !== fr.key) subs[g.s] = (subs[g.s] || 0) + 1; });
  const byPrice = {};
  fr.games.forEach(g => (byPrice[g.price.toFixed(2)] = byPrice[g.price.toFixed(2)] || []).push(g));
  return Object.keys(byPrice).sort((a, b) => a - b).map(p => {
    const numbered = [], other = [];
    byPrice[p].forEach(g => {
      const rest = g.name.replace(lead, ""), m = lead.test(g.name) && num.exec(rest);
      if (m && nums[m[1]] === 1) numbered.push(m[1]);
      // a series of its own within the franchise keeps the whole name ("Halo Wars 2", not "Wars 2")
      else other.push(lead.test(g.name) && rest && !m && !(subs[g.s] > 1) ? rest : g.name);
    });
    // numbers in order ("2, 3 and 7"); after the other names, as the agreed posts read ("Village and Resident Evil 4")
    numbered.sort((x, y) => /^\d+$/.test(x) && /^\d+$/.test(y) ? x - y : 0);
    const parts = other.concat(numbered.length ? [fr.name + " " + and(numbered)] : []);
    return and(parts) + ": " + money(Number(p), fr.currency);
  });
}
const fmtDay = d => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const franchiseUrl = fr => "https://gamedealtrack.com/" + STORE[fr.plat].dir + "/franchise/" + fr.slug;

module.exports = { pick, shown, pages, priceLines, fmtDay, franchiseUrl, money, gameName, nameOf, STORE };

if (require.main === module) for (const plat of ["xbox", "ps"]) {
  console.log("Franchise " + plat + ":");
  const fr = pick(plat, { log: true });
  if (!fr) { console.log("  none this week"); continue; }
  console.log("\n  " + fr.name + " (" + fr.slug + "): " + fr.games.map(g => g.name + " " + money(g.price) + " -" + g.pct + "%").join(", "));
  console.log("  " + priceLines(fr).join("\n  ") + "\n  ends " + fmtDay(fr.ends) + "  " + franchiseUrl(fr) + "\n");
}
