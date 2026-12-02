// How many game deals the site's deals page lists in each region (<xbox|ps>_dealcounts.json), so the home pages show the
// same number without loading the whole deals list (2 to 4 MB). Counted as the deals page counts (the site's deals.js):
// - US: the deals list, games only (not add-ons);
// - another region: the US deals and the region's own sales (`extra` in its price file), priced there, on sale there,
//   games only.
// The deals page also drops a sale once it has ended, so each count comes with when its deals end:
//   {updatedAt, counts: {US: {n, ends: [[time, deals ending then], ...]}, UK: ...}}
// and a page shows n less the deals whose time has passed (times rounded up to the minute).
const fs = require("fs"), path = require("path");

// the site's isAddOnG (site.js)
const ADDON_KINDS = /^(add-?on|add-on pack|map|level|costume|vehicle|character|item|episode|season pass|virtual currency|weapons?|track|avatar|theme|soundtrack|expansion)$/i;
const ADDON_TITLE = /\b(add-?ons?\s+(bundle|pack|collection)|season pass|expansion pass|dlc pack)\s*$/i;
const isAddOn = g => ADDON_KINDS.test(String(g.kind || "").trim()) || ADDON_TITLE.test(String(g.title || "").replace(/[™®©]/g, "").trim());

const read = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return null; } };
const MIN = 60000;

function count(list, now) {
  const ends = {};
  let n = 0;
  list.forEach(t => {
    if (t && t <= now) return;   // ended already: not on the deals page
    n++;
    if (t) { const m = Math.ceil(t / MIN) * MIN; ends[m] = (ends[m] || 0) + 1; }
  });
  return { n, ends: Object.keys(ends).map(Number).sort((a, b) => a - b).map(t => [t, ends[t]]) };
}

// plat: "xbox" or "ps"; codes: the regions besides the US. Returns the counts, or null when the deals list isn't there.
function dealCounts(dir, plat, codes) {
  const sales = read(path.join(dir, plat + "_sales.json"));
  if (!sales || !Array.isArray(sales.games)) return null;
  const now = Date.now(), ps = plat === "ps";
  const keyOf = g => ps && g.key ? String(g.key) : String(g.productId);   // the site's Plat.key
  const endOf = g => { const t = Date.parse(g.saleEnds || g.ends || ""); return t > 0 ? t : 0; };
  const us = sales.games.filter(g => g && g.productId);
  const counts = { US: count(us.filter(g => !isAddOn(g)).map(endOf), now) };
  codes.filter(c => c !== "US").forEach(code => {
    const rf = read(path.join(dir, plat + "_prices_" + code + ".json"));
    if (!rf || !rf.prices) return;
    const extra = Array.isArray(rf.extra) ? rf.extra : [], ex = new Set(extra.map(keyOf)), ends = rf.ends || {};
    const out = [];
    us.filter(g => !ex.has(keyOf(g))).concat(extra).forEach(g => {
      const k = keyOf(g), p = rf.prices[k];
      if (!p || isAddOn(g)) return;
      // the US deal's end (the deals page drops it then, in every region) and the region's own
      const usEnd = ex.has(k) ? 0 : endOf(g), rEnd = Number(ends[k]) || 0;
      if (rEnd && rEnd <= now) return;   // ended here: back to its regular price
      const pct = p[1] > p[0] ? Math.round((1 - p[0] / p[1]) * 100) : Math.round(p[3] || 0);
      if (pct > 0) out.push([usEnd, rEnd].filter(Boolean).reduce((a, b) => Math.min(a, b), Infinity));
    });
    counts[code] = count(out.map(t => t === Infinity ? 0 : t), now);
  });
  return counts;
}

// Writes <plat>_dealcounts.json; the file changes (and is uploaded) only when a count does.
function writeDealCounts(dir, plat, codes) {
  const counts = dealCounts(dir, plat, codes);
  if (!counts) { console.log(plat + " deal counts: no deals list"); return; }
  const file = path.join(dir, plat + "_dealcounts.json"), old = read(file);
  if (old && JSON.stringify(old.counts) === JSON.stringify(counts)) return;
  fs.writeFileSync(file, JSON.stringify({ updatedAt: new Date().toISOString(), counts }));
  console.log(plat + " deal counts: " + Object.keys(counts).map(c => c + " " + counts[c].n).join(", "));
}

module.exports = { dealCounts, writeDealCounts };
