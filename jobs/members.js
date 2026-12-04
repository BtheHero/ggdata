// Xbox: Game Pass member deals (run.js job "xbox", after the regions).
//
// Discounts only Game Pass members get, on games they buy and keep: Microsoft's "Deals for Game Pass members" (what Deals
// with Gold became). They aren't in the store's browse list, which only has the price everyone pays, so every game of the
// US full game list is looked up in the product data (displaycatalog, 20 games a request, about 900 requests). A members'
// offer there is an availability with RemediationRequired, whose Remediations name the subscription it needs.
//
// Left out, as members' prices that aren't deals:
//   - the standing Game Pass discount, 20% off a Game Pass game's other editions and 10% off its add-ons, whenever they're
//     sold (Game Pass for Console / PC, no LegacyDiscountGold tag, exactly 20% or 10% off the regular price);
//   - the other subscriptions' offers (EA Play's 10% off, Ubisoft+, GTA+): only Game Pass's are member deals here;
//   - a members' price no lower than what everyone pays (a public sale can be the cheaper one).
// The games a member deal is on don't become Game Pass games: they're listed apart (the home page's row, a shelf on the
// Game Pass page), never in the Game Pass lists or their tier counts.
//
// Writes data/xbox_members.json {updatedAt, games: [...]} (the US deals, the store's order, at most MAX), and in each
// region's price file `mem`: {id: [member price, regular price, everyone's price, sale end ms or 0]}, from that market's
// own product data (the site shows a member deal in a region only from there, never the US price converted).
const fs = require("fs"), path = require("path");

const MAX = 600;
// Game Pass's subscriptions, as the store's product data names them (the browse filter "IncludedInSubscription")
const GAME_PASS = new Set(["CFQ7TTC0KHS0", "CFQ7TTC0P85B", "CFQ7TTC0K5DJ", "CFQ7TTC0K6L8", "CFQ7TTC0KGQ8"]);
const IMG = "https://store-images.s-microsoft.com/image/";
const MARKET = { UK: "GB", EU: "IE" };   // (as run.js)
const pctOff = (price, msrp) => Math.round((1 - price / msrp) * 100);

// A product's price for everyone and its best Game Pass members' deal: {pub, msrp, member, end, currency}, or null
function memberOffer(p, now) {
  let pub = null, best = null;
  (p.DisplaySkuAvailabilities || []).forEach(sa => {
    if (((sa.Sku && sa.Sku.Properties) || {}).IsTrial) return;
    (sa.Availabilities || []).forEach(a => {
      if (!(a.Actions || []).includes("Purchase")) return;
      const c = a.Conditions || {}, st = Date.parse(c.StartDate), en = Date.parse(c.EndDate);
      if (st > now || en <= now) return;
      const pr = a.OrderManagementData && a.OrderManagementData.Price;
      if (!pr || !(Number(pr.MSRP) >= 0) || !(Number(pr.ListPrice) >= 0)) return;
      const list = Number(pr.ListPrice), msrp = Number(pr.MSRP) || list, end = en < Date.UTC(3000, 0, 1) ? en : 0;
      if (!a.RemediationRequired) {
        if (!pub || list < pub.price) pub = { price: list, msrp, currency: pr.CurrencyCode };
        return;
      }
      const subs = (a.Remediations || []).map(r => String(r.BigId || "").toUpperCase());
      if (!subs.length || !subs.every(s => GAME_PASS.has(s)) || !(msrp > 0) || !(list < msrp)) return;
      const tags = ((a.Properties || {}).MerchandisingTags) || [];
      if (!tags.includes("LegacyDiscountGold") && [10, 20].includes(pctOff(list, msrp))) return;   // the standing discount
      if (!best || list < best.member) best = { member: list, msrp, end, currency: pr.CurrencyCode };
    });
  });
  if (!best || !pub || pub.currency !== best.currency || !(best.member < pub.price)) return null;
  return { pub: pub.price, msrp: Math.max(best.msrp, pub.msrp), member: best.member, end: best.end, currency: best.currency };
}

// The product data of many games in one market, 20 a request, 8 requests at a time. Returns {id: product}.
function lookUp(ids, market) {
  const out = {};
  for (let i = 0; i < ids.length; i += 160) {
    const chunks = [];
    for (let k = i; k < Math.min(i + 160, ids.length); k += 20) chunks.push(ids.slice(k, k + 20));
    let res = [];
    try {
      res = UrlFetchApp.fetchAll(chunks.map(c => ({ url: "https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=" + c.join(",") +
        "&market=" + market + "&languages=en-US&MS-CV=DGU1mcuYo0WMMp%2BF.1", muteHttpExceptions: true })));
    } catch (e) { console.log("Member deals: lookup failed (" + market + "): " + e.message); continue; }
    res.forEach(r => {
      let d = null;
      try { if (r && r.getResponseCode() === 200) d = JSON.parse(r.getContentText()); } catch (e) {}
      ((d && d.Products) || []).forEach(p => { if (p.ProductId) out[String(p.ProductId).toUpperCase()] = p; });
    });
  }
  return out;
}

// A full game list row's square art (r[14]), as the site reads it (common.js sqOf)
function sqOf(r) {
  const s = String(r[14] || "");
  if (!s || typeof r[14] === "number") return null;
  if (s[0] === "~") return "https://image.api.playstation.com/vulcan/ap/rnd/" + s.slice(1);
  if (s[0] !== "=") return s.startsWith("http") ? s : IMG + s;
  const p = String(r[6] || "").split("."), q = s.slice(1).split(".");
  return p.length === 5 && q.length === 2 ? IMG + [p[0], q[0], p[2], p[3], q[1]].join(".") : null;
}

function xboxMembers(dir, regions) {
  const read = f => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch (e) { return null; } };
  const cat = read("xbox_catalog.json");
  if (!cat || !cat.games || !cat.games.length) { console.log("Member deals: no full game list"); return; }
  const now = Date.now(), rows = {}, genres = read("xbox_genres.json") || {};
  cat.games.forEach(r => { if (r[0]) rows[String(r[0]).toUpperCase()] = r; });
  const found = lookUp(Object.keys(rows), "US");
  if (Object.keys(found).length < Object.keys(rows).length * 0.8) {
    console.log("Member deals: only " + Object.keys(found).length + " of " + Object.keys(rows).length + " games answered, keeping the previous file");
    return;
  }
  const games = [];
  Object.keys(found).forEach(id => {
    const p = found[id], r = rows[id];
    if (!r || p.ProductType !== "Game") return;
    const o = memberOffer(p, now);
    if (!o || o.currency !== "USD") return;
    games.push({
      productId: r[0], title: r[1] || "", publisher: r[2] || "", kind: "Game", rank: Number(r[7]) || 1e9,
      image: r[6] ? (String(r[6]).startsWith("http") ? r[6] : IMG + r[6]) : null, sq: sqOf(r), pc: r[9] ? 1 : 0,
      genres: genres[id] || [], price: o.member, msrp: o.msrp, pub: o.pub, currency: "USD", saleEnds: o.end ? new Date(o.end).toISOString() : null
    });
  });
  games.sort((a, b) => a.rank - b.rank);
  const list = games.slice(0, MAX);
  fs.writeFileSync(path.join(dir, "xbox_members.json"), JSON.stringify({ updatedAt: new Date().toISOString(), sub: "gamepass", games: list }));
  console.log("Member deals: " + games.length + " Game Pass member deals (" + list.length + " kept)");

  // each region: the same games in its own market
  const ids = list.map(g => String(g.productId).toUpperCase());
  Object.keys(regions).filter(c => c !== "US").forEach(code => {
    const file = "xbox_prices_" + code + ".json", rf = read(file);
    if (!rf || !rf.prices || !rf.currency) return;
    const there = ids.length ? lookUp(ids, MARKET[code] || code) : {}, mem = {};
    Object.keys(there).forEach(id => {
      const o = memberOffer(there[id], now);
      if (o && o.currency === rf.currency) mem[id] = [o.member, o.msrp, o.pub, o.end || 0];
    });
    rf.mem = mem;
    fs.writeFileSync(path.join(dir, file), JSON.stringify(rf));
    console.log("Member deals " + code + ": " + Object.keys(mem).length + " of the " + ids.length + " US ones");
  });
}

module.exports = { xboxMembers, memberOffer };
