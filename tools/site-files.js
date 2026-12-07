// Smaller copies of the data files, for the site's pages (tools/upload.js writes them whenever their data file changes):
//
//   site/<xbox|ps>_prices_<code>.json   the price file without what only these jobs read (ed, was, xwas, gap: about a third
//                                       of a PlayStation file). The site's list pages read this one.
//   rp/<xbox|ps>-<code>/<n>.json        the prices, sale ends, member prices and "not sold here" entries of the games whose key
//                                       falls in group n (of 64, by the site's shardOf: lib/gamepage.js, gs/gamepages.gs
//                                       shardOf_ on the key in capitals). A game page reads only the groups of its own games
//                                       (~15 KB each) instead of the whole file (1.4 MB compressed for a PlayStation region).
//   site/<xbox|ps>_top.json             from the store's deals (<plat>_sales.json): its first TOP deals by rank, the deals page's
//                                       default order, so the page can show its first screen (~20 KB) while the whole list
//                                       (~800 KB for PlayStation) loads.
//
// The price copies have no time in them, so a group whose games' prices didn't change comes out the same, and isn't uploaded again.
const SHARDS = 64;
const PRICE_FILE = /^(xbox|ps)_prices_([A-Z]{2})\.json$/, SALES_FILE = /^(xbox|ps)_sales\.json$/;
const TOP = 120;   // (the page shows 48; the rest stand in for add-ons and sales that end before the next update, which it leaves out)
const JOBS_ONLY = ["ed", "was", "xwas", "gap"];

function shardOf(key) {
  let h = 0;
  const s = String(key).toUpperCase();
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0;
  return h % SHARDS;
}

// the data files the site's copies are made from, and for each the copy whose absence in the bucket means none were made yet
const isSource = rel => PRICE_FILE.test(rel) || SALES_FILE.test(rel);
const markerOf = rel => "site/" + rel.replace(/_sales\.json$/, "_top.json");

// The site's files made from one data file (its path in data/, and its text): {path in data/: text}, or {} if it can't be read
function derive(rel, text) {
  if (SALES_FILE.test(rel)) return deriveTop(rel, text);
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
  return out;
}

// The deals page's first screen: the first TOP deals by rank (each with its rank, so the page orders them as it does the whole list)
function deriveTop(rel, text) {
  let d = null;
  try { d = JSON.parse(text); } catch (e) {}
  if (!d || !Array.isArray(d.games)) return {};
  const games = d.games.map((g, i) => Object.assign({}, g, { rank: g.rank != null ? +g.rank : i }))
    .map((g, i) => [g, i]).sort((a, b) => a[0].rank - b[0].rank || a[1] - b[1]).slice(0, TOP).map(x => x[0]);
  return { [markerOf(rel)]: JSON.stringify({ updatedAt: d.updatedAt, platform: d.platform, count: d.count, games }) };
}

module.exports = { SHARDS, shardOf, isSource, markerOf, derive };
