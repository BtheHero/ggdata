// Smaller copies of the data files, for the site's pages (tools/upload.js writes them whenever their data file changes):
//
//   site/<xbox|ps>_prices_<code>.json   the price file without what only these jobs read (ed, was, xwas, gap: about a third
//                                       of a PlayStation file). The site's list pages read this one.
//   rp/<xbox|ps>-<code>/<n>.json        the prices, sale ends, member prices and "not sold here" entries of the games whose key
//                                       falls in group n (of 64, by the site's shardOf: lib/gamepage.js, gs/gamepages.gs
//                                       shardOf_ on the key in capitals). A game page reads only the groups of its own games
//                                       (~15 KB each) instead of the whole file (1.4 MB compressed for a PlayStation region).
//   site/<xbox|ps>_top_<code>.json      the deals page's first screen in the region: its TOP first deals in the page's default
//                                       order (the region's rank), with their prices and sale ends, as the page picks them
//                                       (deals.js rebuild: the US deals and the region's own, priced by the region's file, on sale
//                                       there). The page shows them (~25 KB) while it loads the whole deals list and the region's
//                                       prices (2 MB for a PlayStation region). Made again when the region's prices or the
//                                       store's deals (<plat>_sales.json) change.
//
// And the Android app's (app/: it downloaded about 8 MB of JSON to open a PlayStation region's Deals tab):
//   app/<xbox|ps>_sales.json            the store's deals with only the fields the app reads, the Metascores of the scores file
//                                       merged in (the app read that file too: 0.65 MB for PlayStation), PlayStation art
//                                       addresses shortened ("~" for its image server, as /api's fullImg): about half the size.
//                                       Made again when the deals change.
//   app/<xbox|ps>_sale_<code>.json      a region's price file with only what the app's Deals tab reads: the games on sale there
//                                       (their prices and sale ends; the whole file prices all ~31,000 PlayStation games) and
//                                       the region's own deals (extra), slimmed the same way, with their Metascores.
//
// The price copies have no time in them, and the groups no rank, so a group whose games' prices didn't change comes out the same,
// and isn't uploaded again.
const SHARDS = 64;
const PRICE_FILE = /^(xbox|ps)_prices_([A-Z]{2})\.json$/, SALES_FILE = /^(xbox|ps)_sales\.json$/;
const TOP = 120;   // (the page shows 48; the rest stand in for add-ons and sales that end before the next update, which it leaves out)
const SALES_OF = plat => plat + "_sales.json";
const JOBS_ONLY = ["ed", "was", "xwas", "gap"];

const APP_FIELDS = ["productId", "key", "title", "publisher", "image", "sq", "price", "msrp", "currency", "saleEnds", "releaseDate",
  "released", "atLow", "genres", "tiers", "pc", "xpa", "newSale", "rating", "rc", "dealScore", "kind", "mc", "subs", "rank", "con", "us"];
const PS_IMG = "https://image.api.playstation.com/vulcan/ap/rnd/";
const APP_SALES = /^(xbox|ps)_sales\.json$/;
const appSalesOf = rel => { const m = APP_SALES.exec(rel); return m ? `app/${m[1]}_sales.json` : null; };
// (Xbox's "no end" date, 9998-12-31, as /api's clean: none)
const noEnd = v => typeof v === "string" && /^9998-12-/.test(v) ? null : v;
// a deal as the app reads it (data/model/Game.kt SaleGame): its fields that say something, a Metascore from scores
function appDeal(g, scores) {
  const o = {};
  APP_FIELDS.forEach(k => {
    let v = noEnd(g[k]);
    if (v === undefined || v === null || v === "" || v === false || (Array.isArray(v) && !v.length)) return;
    if ((k === "image" || k === "sq") && typeof v === "string" && v.startsWith(PS_IMG)) v = "~" + v.slice(PS_IMG.length);
    o[k] = v;
  });
  if (o.released && o.released === o.releaseDate) delete o.released;
  if (o.currency === "USD") delete o.currency;
  const sc = scores && scores[g.productId];
  if (o.mc == null && Array.isArray(sc) && Number(sc[0]) > 0) o.mc = Number(sc[0]);
  return o;
}
const scoresOf = plat => plat === "ps" ? "ps_scores.json" : "scores.json";
// The app's copy of a store's deals file ({path in data/: text}, or {} if it can't be read). read: another data file's text
// (the Metascores: ps_scores.json, and scores.json for Xbox).
function appSales(rel, text, read) {
  const to = appSalesOf(rel);
  let d = null, scores = null;
  try { d = JSON.parse(text); } catch (e) {}
  if (!to || !d || !Array.isArray(d.games)) return {};
  try { scores = JSON.parse((read && read(scoresOf(rel === "ps_sales.json" ? "ps" : "xbox"))) || "null"); } catch (e) {}
  return { [to]: JSON.stringify({ updatedAt: d.updatedAt, count: d.count, sc: 1, games: d.games.map(g => appDeal(g, scores)) }) };
}
// A region's prices for the app's Deals tab: its games on sale (a sale that has ended there is its regular price: left out)
function appSale(code, d, scores) {
  const now = Date.now(), prices = {}, ends = {};
  Object.keys(d.prices).forEach(k => {
    const p = d.prices[k], t = Number((d.ends || {})[k]);
    if (!Array.isArray(p) || !(Number(p[1]) > Number(p[0])) || (t && t <= now)) return;
    prices[k] = p;
    if (t) ends[k] = d.ends[k];
  });
  return JSON.stringify({ region: code, currency: d.currency || "USD", locale: d.locale || undefined, dealsCount: d.dealsCount,
    sc: 1, prices, ends, extra: (d.extra || []).map(g => appDeal(g, scores)), nm: localNames(d) });
}

// The region's own name and picture of the US pages its deals open ({page id: [title, image]}): Japan's "Bloodborne The Old
// Hunters Edition" opens the US "Bloodborne Complete Edition Bundle" page, which then shows Japan's name and picture to
// people browsing Japan's prices (the site's gamepage.js). Only when the page's price there is that very product (pg:
// ggdata ps-editions.js).
function localNames(d) {
  const nm = {};
  (d.extra || []).forEach(x => {
    const id = x.pg && x.pg[0], p = id && d.prices[id];
    if (p && p[4] === x.productId && x.title && !nm[id]) nm[id] = [x.title, x.image || ""];
  });
  return nm;
}

function shardOf(key) {
  let h = 0;
  const s = String(key).toUpperCase();
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0;
  return h % SHARDS;
}

// The data files the site's copies are made from: a region's price file (its copies need the store's deals file too), and the
// store's deals file (a change to it changes every region's first screen: the price files of that store, priceFilesOf).
const isSource = rel => PRICE_FILE.test(rel) || SALES_FILE.test(rel);
const isPriceFile = rel => PRICE_FILE.test(rel);
const priceFilesOf = (rel, all) => { const m = SALES_FILE.exec(rel); return m ? all.filter(f => (PRICE_FILE.exec(f) || [])[1] === m[1]) : [rel]; };
// a price file's newest copy: when the bucket doesn't have it, none of its copies were made with this code yet
const salesOf = rel => { const m = PRICE_FILE.exec(rel); return m ? SALES_OF(m[1]) : null; };
const markerOf = rel => { const m = PRICE_FILE.exec(rel); return m ? `site/${m[1]}_top_${m[2]}.json` : null; };
// (and the app's copy: a price file the bucket has none for gets its copies made, changed or not)
const appSaleOf = rel => { const m = PRICE_FILE.exec(rel); return m ? `app/${m[1]}_sale_${m[2]}.json` : null; };

// The site's files made from one region's price file (its path in data/, and its text): {path in data/: text}, or {} if it
// can't be read. read(path in data/): another data file's text (the store's deals), or null.
function derive(rel, text, read) {
  const m = PRICE_FILE.exec(rel);
  let d = null;
  try { d = JSON.parse(text); } catch (e) {}
  if (!m || !d || !d.prices) return {};
  const [, plat, code] = m, out = {};
  const slim = Object.assign({}, d);
  JOBS_ONLY.forEach(k => { delete slim[k]; });
  out[`site/${plat}_prices_${code}.json`] = JSON.stringify(slim);

  const groups = Array.from({ length: SHARDS }, () => ({ prices: {}, ends: {}, mem: {}, na: [], nm: {} }));
  const put = (field, obj, f = v => v) => Object.keys(obj || {}).sort().forEach(k => { groups[shardOf(k)][field][k] = f(obj[k]); });
  // without the store's popularity rank (an entry's third number): it moves at every update, so every group came out
  // different and all 64 of every region were uploaded each run, ~25,000 R2 writes a day of the free plan's million a month.
  // Game pages don't read it, and the app falls back to the US rank. (null keeps the later numbers in their places.)
  put("prices", d.prices, v => Array.isArray(v) && v.length > 2 ? [v[0], v[1], null].concat(v.slice(3)) : v);
  put("ends", d.ends);
  put("mem", d.mem);
  put("nm", localNames(d));
  (d.na || []).map(String).sort().forEach(k => { groups[shardOf(k)].na.push(k); });
  groups.forEach((g, n) => {
    out[`rp/${plat}-${code}/${n}.json`] = JSON.stringify({ region: code, currency: d.currency || "USD", locale: d.locale || undefined,
      prices: g.prices, ends: g.ends, mem: g.mem, na: g.na, nm: Object.keys(g.nm).length ? g.nm : undefined });
  });
  let scores = null;
  try { scores = JSON.parse((read && read(scoresOf(plat))) || "null"); } catch (e) {}
  out[appSaleOf(rel)] = appSale(code, d, scores);
  const top = regionTop(plat, code, d, read && read(SALES_OF(plat)));
  if (top) out[markerOf(rel)] = top;
  return out;
}

// The deals page's first screen in a region (deals.js rebuild, in the same order): the US deals the region's file prices, less the
// region's own deals (extra), then those; each priced by the region's file and kept when on sale there; the TOP first by the
// region's rank. The US deals and the region's own as the data has them, and the prices and sale ends of just these, so the
// page prices them with its own code.
function regionTop(plat, code, rd, salesText) {
  let sales = null;
  try { sales = JSON.parse(salesText || "null"); } catch (e) {}
  if (!sales || !Array.isArray(sales.games)) return null;
  const key = g => plat === "ps" && g.key ? String(g.key) : String(g.productId);   // the site's Plat.key
  const extra = rd.extra || [], ex = new Set(extra.map(key)), now = Date.now();
  const onSale = g => {
    const k = key(g), p = rd.prices[k], t = Number((rd.ends || {})[k]);
    if (!p || (t && t <= now)) return null;   // (a sale that has ended there is at its regular price: not a deal)
    const pct = p[1] > p[0] ? Math.round((1 - p[0] / p[1]) * 100) : Math.round(p[3] || 0);
    return pct > 0 ? { k, rank: Number(p[2]) } : null;
  };
  // (and a US deal the region prices with one of its own deals' very product: that deal, once, as deals.js twinOf)
  const own = new Set(extra.filter(e => e.us).map(e => e.us + "|" + e.productId));
  const twin = g => { const p = rd.prices[key(g)]; return !!(p && p[4] && own.has(g.productId + "|" + p[4])); };
  const all = sales.games.filter(g => !ex.has(key(g)) && !twin(g)).map(g => ["games", g]).concat(extra.map(g => ["extra", g]));
  const picked = all.map((x, i) => ({ x, i, s: onSale(x[1]) })).filter(e => e.s)
    .sort((a, b) => a.s.rank - b.s.rank || a.i - b.i).slice(0, TOP).sort((a, b) => a.i - b.i);
  const out = { region: code, currency: rd.currency || "USD", locale: rd.locale || undefined, games: [], extra: [], prices: {}, ends: {} };
  picked.forEach(({ x: [list, g], s: { k } }) => {
    out[list].push(g);
    out.prices[k] = rd.prices[k];
    if (rd.ends && rd.ends[k] != null) out.ends[k] = rd.ends[k];
  });
  return JSON.stringify(out);
}

module.exports = { SHARDS, shardOf, isSource, isPriceFile, priceFilesOf, salesOf, markerOf, appSaleOf, derive, appSalesOf, appSales };
