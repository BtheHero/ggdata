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
// The price copies have no time in them, so a group whose games' prices didn't change comes out the same, and isn't uploaded again.
const SHARDS = 64;
const PRICE_FILE = /^(xbox|ps)_prices_([A-Z]{2})\.json$/, SALES_FILE = /^(xbox|ps)_sales\.json$/;
const TOP = 120;   // (the page shows 48; the rest stand in for add-ons and sales that end before the next update, which it leaves out)
const SALES_OF = plat => plat + "_sales.json";
const JOBS_ONLY = ["ed", "was", "xwas", "gap"];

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

  const groups = Array.from({ length: SHARDS }, () => ({ prices: {}, ends: {}, mem: {}, na: [] }));
  const put = (field, obj) => Object.keys(obj || {}).sort().forEach(k => { groups[shardOf(k)][field][k] = obj[k]; });
  put("prices", d.prices);
  put("ends", d.ends);
  put("mem", d.mem);
  (d.na || []).map(String).sort().forEach(k => { groups[shardOf(k)].na.push(k); });
  groups.forEach((g, n) => {
    out[`rp/${plat}-${code}/${n}.json`] = JSON.stringify({ region: code, currency: d.currency || "USD", locale: d.locale || undefined,
      prices: g.prices, ends: g.ends, mem: g.mem, na: g.na });
  });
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
  const all = sales.games.filter(g => !ex.has(key(g))).map(g => ["games", g]).concat(extra.map(g => ["extra", g]));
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

module.exports = { SHARDS, shardOf, isSource, isPriceFile, priceFilesOf, salesOf, markerOf, derive };
