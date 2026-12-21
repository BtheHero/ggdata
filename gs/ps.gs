// PlayStation store data, run by GitHub Actions (run.js jobs "ps", "psmorning", "psfill", "pspages"): the Apps Script
// export, unchanged except for longer time limits (no 6-minute limit here). Triggers and the region chain do nothing here.
// ===================== PlayStation Store export (US) =====================
// Lives in the same Apps Script project as exportXboxCatalog.gs and reuses its helpers (saveJsonToDrive_, cleanTitle_, norm_).
// Data comes from the PlayStation Store's own website API, which is undocumented: see PLAYSTATION_NOTES.md.
// If Sony changes it, the export logs errors and keeps the previous files, so the site keeps working with older data.
//
// Setup: run createPlayStationTrigger() once (daily run at 3 AM, after the Xbox export,
// plus psFillPublishers every 4 hours, which looks up publishers until every game has one).
// Files it saves (all read through doGet with &platform=ps):
//   ps_sales.json    games on sale        (PS_JSON_FILE_ID)      same shape as xbox_sales.json
//   ps_catalog.json  every game, for search (PS_CATALOG_FILE_ID) same row shape as xbox_catalog.json
//   ps_home.json     home page rows        (PS_HOME_FILE_ID)
//   ps_history.json  price history         (PS_HISTORY_FILE_ID)
//   ps_cache.json    publishers, release dates and sale end dates already looked up (PS_CACHE_FILE_ID)

const PS_GQL = "https://web.np.playstation.com/api/graphql/v1/op";
const PS_HASH = {
  categoryGridRetrieve: "88c0b9a1273c6d320c51cd73e390924e21ae28bf09f01cde8b84b1034b16cd03",
  productRetrieveForCtasWithPrice: "8532da7eda369efdad054ca8f885394a2d0c22d03c5259a422ae2bb3b98c5c99",
  metGetProductById: "a128042177bd93dd831164103d53b73ef790d56f51dae647064cb8f9d9fc9d1a",
  // a game (concept) and every edition of it sold in the store of the locale asked, with their prices (jobs/ps-editions.js: each region's editions)
  metGetPricingDataByConceptId: "abcb311ea830e679fe2b697a27f755764535d825b24510ab1239a4ca3092bd09"
};
const PS_ALL_DEALS = "3f772501-f6f8-49b7-abac-874a88ca4897";
const PS_ALL_GAMES = "28c9c2b2-cecc-415c-9a08-482a605cb104";
const PS_UBISOFT_PLUS = "db65f8d8-e606-49af-9a9a-23a05f55bd9a";   // the store's "Ubisoft+ Classics" list
const PS_STORE = "https://store.playstation.com/en-us/";
const PS_MAX_LOOKUPS = 2500;          // per-game requests per run
// Sale end dates have their own, larger allowance: a store-wide sale can start with thousands of new deals at once (3,500
// on Nov 30), and with the shared 2,500 (800 in the afternoon run) about a thousand of them showed no end date and stayed
// out of "Ending soon" until a later run. Each deal is looked up once per sale, and the lookups stop at PS_LOOKUP_UNTIL_MS.
const PS_MAX_END_LOOKUPS = 6000;
const PS_LOOKUP_UNTIL_MS = 15 * 60 * 1000;    // per-game lookups stop here (no 6-minute limit on GitHub)

// Run this ONCE manually: the daily PlayStation exports.
//  - 3 AM (script time zone): the full run; the other regions follow one after another (see exportPsRegionsChain).
//  - 9 AM Pacific: a lighter run for new sales, which usually go live in the morning Pacific (PlayStation
//    doesn't publish start times). US deals, home page and search list only, with fewer per-game lookups.
// Ended sales need no run: the site ends each sale at its own end time (11:59 PM Pacific on PlayStation).
function createPlayStationTrigger() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (["exportPlayStation", "exportPlayStationMorning"].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("exportPlayStation").timeBased().everyDays(1).atHour(3).create();
  ScriptApp.newTrigger("exportPlayStationMorning").timeBased().everyDays(1).atHour(9).inTimezone("America/Los_Angeles").create();
  Logger.log("Daily PlayStation triggers created for 3 AM and 9 AM Pacific.");
  createPsPublisherTrigger();
}
// Run this ONCE manually if the daily trigger already exists: psFillPublishers every 4 hours.
function createPsPublisherTrigger() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === "psFillPublishers") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("psFillPublishers").timeBased().everyHours(4).create();
  Logger.log("psFillPublishers trigger created (every 4 hours).");
}

// Store locales of the other regions (same region codes as the Xbox ones in exportXboxCatalog.gs)
const PS_REGIONS = {
  UK: "en-GB", CA: "en-CA", EU: "en-IE", BR: "pt-BR", AR: "es-AR",
  TR: "tr-TR", KR: "ko-KR", JP: "ja-JP", IN: "en-IN", AU: "en-AU",
  // every other country both stores sell in with its own currency (the euro countries are all EU). English stores
  // where there is one, as deals are matched across regions by title (psDealKey_)
  MX: "en-MX", CL: "en-CL", CO: "en-CO", PE: "en-PE", CR: "es-CR", PA: "es-PA", GT: "es-GT", EC: "es-EC", UY: "es-UY", PY: "es-PY", BO: "es-BO", SV: "es-SV", HN: "es-HN", NI: "es-NI", PL: "en-PL", CZ: "en-CZ", HU: "en-HU", RO: "en-RO", SE: "en-SE", NO: "en-NO", DK: "en-DK", CH: "de-CH", IS: "en-IS", UA: "uk-UA", IL: "en-IL", NZ: "en-NZ", SG: "en-SG", HK: "en-HK", TW: "en-TW", MY: "en-MY", TH: "en-TH", ID: "en-ID", ZA: "en-ZA", SA: "en-SA", AE: "en-AE", QA: "en-QA", KW: "en-KW", BH: "en-BH", OM: "en-OM"
};
// Stores that also answer in English (same prices and currency): read in English so their deals match the US ones by
// title (psDealKey_). The region's own locale stays for its store links.
const PS_EN = { TR: "en-TR", BR: "en-BR", AR: "en-AR" };
function psQueryLocale_(code) { return PS_EN[code] || PS_REGIONS[code]; }
// A deal key without the words some stores add to a name ("Battlefield 4 Full Game", "Watch Dogs 2 Digital", "Injustice 2
// PlayStation Hits", "… English
// Ver."): a second way to match a store's deal to the US one, used only when it names a single US deal (psLooseMap_).
// (Language lists in brackets and "PS4 & PS5" are already left out of the key: cleanTitle_.)
const PS_LOOSE = /(fullgame|standardedition|normaledition|playstationhits|digitalversion|digitaledition|digital|englishversion|englishver|chineseenglishversion|englishchineseversion|chineseversion|asiaversion|asianversion)+$/;
function psLooseKey_(key) {
  return String(key || "").replace(/^t:([^|]*)/, (m, n) => "t:" + (n.replace(PS_LOOSE, "") || n));
}
// {loose key: US deal key} for the loose keys only one US deal has
function psLooseMap_(usKeys) {
  const m = {};
  usKeys.forEach(k => { const l = psLooseKey_(k); m[l] = l in m ? null : k; });
  Object.keys(m).forEach(l => { if (!m[l]) delete m[l]; });
  return m;
}
// A name without the "PS4 & PS5" the store adds to games sold for both ("Resident Evil 4 Gold Edition PS4 & PS5",
// "Trash Raccoon PS4® & PS5®", "… (PS4™ & PS5™)", "… for PS4 and PS5"): the same game either way. One platform alone
// ("(PS5)", "for PS4") stays: it can tell two products apart.
// (also in brackets, "[PS4 & PS5]", "（PS5 & PS4）", and inside the name: "Turbo Overkill PS4 & PS5 Ultimate Edition")
const PS_BOTH = /\s*[\[(（]?\s*(?:for\s+)?(?:PS4[™®]?\s*(?:&|＆|and|\/|\+)\s*PS5[™®]?|PS5[™®]?\s*(?:&|＆|and|\/|\+)\s*PS4[™®]?)\s*[\])）]?/gi;
function psName_(name) {
  const s = String(name || "").trim();
  const t = s.replace(PS_BOTH, " ").replace(/\s{2,}/g, " ").replace(/\s+([-–:|,])\s*$/, "").replace(/^\s*[-–:|,]\s*/, "").replace(/\s+([-–])\s+[-–]\s+/g, " $1 ").trim();
  return t.length >= 2 ? t : s;
}
// Key that matches the same game edition across regions. Product ids differ per region (even the title id part),
// so deals are matched on title + edition type + platforms. Concept ids are the same everywhere and are used as they are.
// Titles with no Latin letters or digits (some Japanese/Korean ones) can't be matched and keep their own id.
// The same edition in another region, by its store code: product ids differ per region in their first parts, but end
// in the same label ("UP0002-PPSA01649_00-CODMW4STANDARD01" / "EP0002-PPSA01650_00-CODMW4STANDARD01"). Labels that say
// nothing about the game ("FULLGAME00000000", all zeros) give "". The platform (PS4 CUSA / PS5 PPSA) is part of it.
function psCodeKey_(id) {
  const m = String(id || "").match(/^[A-Z]{2}\d{4}-([A-Z]{4})\d{5}_\d\d-([A-Z0-9]{6,16})$/);
  if (!m || !/[A-Z].*[A-Z].*[A-Z]/.test(m[2]) || /^(FULLGAME|FULL|GAME|MAINGAME|BASEGAME|APPLICATION|PRODUCT)\d*$/.test(m[2])) return "";
  return m[1].slice(0, 2) + ":" + m[2];
}
// Sony's product type in words: FULL_GAME -> "Full Game", ADD_ON_PACK -> "Add-On Pack"
const psKindName_ = c => String(c || "").toLowerCase().split("_").filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(" ").replace(/\bAdd On\b/, "Add-On");

function psDealKey_(p) {
  const t = norm_(cleanTitle_(p.name));
  return t ? "t:" + t + "|" + (p.storeDisplayClassification || "") + "|" + (p.platforms || []).slice().sort().join("+") : String(p.id);
}
// The same with the whole name: psDealKey_ leaves out the edition words and what's in brackets, so two editions on sale
// can get one key ("RIDE 3" and "RIDE 3 - Gold Edition", "Ghost Recon Breakpoint Deluxe Edition" and "… Gold Edition"),
// and then every other region showed both at one edition's price. Those deals get this key instead (psUniqueKeys_), and
// another store's deals are matched to them by it (exportPsRegion_).
function psWholeNameKey_(p) {
  const t = norm_(psName_(p.name).replace(/\s*[-–:|]?\s*\b(PS4|PS5)\b(\s*(&|and|\/|\+)\s*(PS4|PS5)\b)?\s*$/i, ""));
  return t ? "t:" + t + "|" + (p.storeDisplayClassification || "") + "|" + (p.platforms || []).slice().sort().join("+") : String(p.id);
}
// US deals that share a key: each gets its whole name's (psWholeNameKey_, kept as g._fk until now), else (still alike) its own
// product id, so each edition keeps its own price everywhere.
function psUniqueKeys_(games) {
  const count = () => { const n = Object.create(null); games.forEach(g => { n[g.key] = (n[g.key] || 0) + 1; }); return n; };
  let n = count(), moved = 0;
  games.forEach(g => { if (n[g.key] > 1 && g._fk) { g.key = g._fk; moved++; } });
  n = count();
  games.forEach(g => { if (n[g.key] > 1) g.key = String(g.productId); delete g._fk; });
  if (moved) console.log("PlayStation deals that shared a key with another edition: " + moved);
}

// ---------- Requests ----------

function psUrl_(operation, variables) {
  return PS_GQL + "?operationName=" + operation +
    "&variables=" + encodeURIComponent(JSON.stringify(variables)) +
    "&extensions=" + encodeURIComponent(JSON.stringify({ persistedQuery: { version: 1, sha256Hash: PS_HASH[operation] } }));
}
function psRequest_(operation, variables, locale) {
  return {
    url: psUrl_(operation, variables), muteHttpExceptions: true,
    headers: { "x-psn-store-locale-override": locale || "en-US", "content-type": "application/json" }
  };
}
// Sony tries offers on some accounts only: such a price has a qualification of type USER_IN_EXPERIMENT (Red Dead
// Redemption 2's Ultimate Edition at 80% off in India and the UK in Dec 2026, "CrossChannel.IPT_PILOT"), and the
// store shows everyone else the regular price, so the site did list a sale testers couldn't find. Passed to
// JSON.parse for every price answer: such a price reads as its regular price, as most people see it.
function psPublic_(key, v) {
  if (!v || typeof v !== "object" || !Array.isArray(v.qualifications) || !("basePrice" in v || "basePriceValue" in v)) return v;
  if (!v.qualifications.some(q => q && q.type === "USER_IN_EXPERIMENT")) return v;
  return Object.assign({}, v, { discountedPrice: v.basePrice, discountedValue: v.basePriceValue, discountText: null,
    endTime: null, campaignId: null, upsellText: null, qualifications: [] });
}
// Parsed `data` of a response, or null (logs why).
function psData_(res, what) {
  if (!res) return null;
  const code = res.getResponseCode(), text = res.getContentText();
  try {
    const j = JSON.parse(text, psPublic_);
    // Sony sometimes adds a warning (e.g. "Concept not available") next to usable data: keep the data
    if (code === 200 && j.data && Object.keys(j.data).some(k => j.data[k])) return j.data;
    Logger.log("PlayStation " + what + ": HTTP " + code + " " + JSON.stringify(j.errors || "").slice(0, 200));
  } catch (e) {
    Logger.log("PlayStation " + what + ": HTTP " + code + ", not JSON: " + text.slice(0, 120));
  }
  return null;
}
// One request with retries. Returns its `data` or null.
function psQuery_(operation, variables, locale) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const t0 = Date.now();
    try {
      const r = psRequest_(operation, variables, locale);
      const d = psData_(UrlFetchApp.fetch(r.url, { headers: r.headers, muteHttpExceptions: true }), operation);
      const sec = Math.round((Date.now() - t0) / 1000);
      if (sec > 20) console.log("PlayStation " + operation + " answered slowly (" + sec + " s, attempt " + attempt + ")");
      if (d) return d;
    } catch (e) { console.log("PlayStation " + operation + " error after " + Math.round((Date.now() - t0) / 1000) + " s: " + e.message); }
    Utilities.sleep(2000 * attempt);
  }
  return null;
}

// Every item of a store category, in the given sort order. Returns {items, complete}.
// Deal lists hold products (one per edition); the all-games list holds concepts (one per game).
function psGrid_(category, sortBy, maxItems, locale) {
  // (more than the store lists: read from both ends, psGridBoth_)
  if (maxItems > PS_GRID_CAP && sortBy && sortBy.name) { const r = psGridBoth_(category, sortBy, locale); return { items: r.items.slice(0, maxItems), complete: r.complete }; }
  const size = Math.min(1000, maxItems);
  const vars = offset => ({ id: category, pageArgs: { size: size, offset: offset }, sortBy: sortBy || null, filterBy: [], facetOptions: [] });
  const first = psQuery_("categoryGridRetrieve", vars(0), locale);
  const g0 = first && first.categoryGridRetrieve;
  if (!g0) return { items: [], complete: false };
  const pick = g => (g.products && g.products.length ? g.products : g.concepts) || [];
  const items = pick(g0).slice();
  const total = Math.min(g0.pageInfo.totalCount, maxItems);
  let complete = g0.pageInfo.isLast || items.length >= total;
  // remaining pages, two at a time (each page is ~5 MB)
  const offsets = [];
  for (let o = size; o < total; o += size) offsets.push(o);
  for (let i = 0; i < offsets.length; i += 2) {
    const batch = offsets.slice(i, i + 2);
    let res = [];
    try { res = UrlFetchApp.fetchAll(batch.map(o => psRequest_("categoryGridRetrieve", vars(o), locale))); } catch (e) { Logger.log("PlayStation page batch error: " + e.message); }
    for (let k = 0; k < batch.length; k++) {
      let d = psData_(res[k], "page " + batch[k]);
      if (!d) d = psQuery_("categoryGridRetrieve", vars(batch[k]), locale);   // retry on its own
      const g = d && d.categoryGridRetrieve;
      if (!g) return { items: items, complete: false };
      pick(g).forEach(x => items.push(x));
      if (g.pageInfo.isLast) complete = true;
      console.log("PlayStation list " + category.slice(0, 8) + ": " + items.length + " of " + total + " read");
    }
  }
  return { items: items, complete: complete || items.length >= total };
}
// The store lists at most PS_GRID_CAP items of a list, in any order: past it, it says the list has PS_GRID_CAP and
// refuses the next page ("Incorrect offset/limit"). A store-wide sale has more deals than that (13,650 on Dec 21 2026:
// the 3,650 that sold least were left out, with no sale on the site), and the store has more games (11,688: the
// catalog and the regions' game lists missed the 1,700 that sold least). So psGrid_, asked for more, reads here: a list
// that reaches it is read a second time in the opposite order and the two are put together, in the first order: the
// second read's items it lacks, from its end, come after it. Two reads hold twice PS_GRID_CAP; a longer list still
// misses its middle (logged).
const PS_GRID_CAP = 10000;
function psGridBoth_(category, sortBy, locale) {
  const a = psGrid_(category, sortBy, PS_GRID_CAP, locale);
  if (!a.complete || a.items.length < PS_GRID_CAP) return a;
  const b = psGrid_(category, { name: sortBy.name, isAscending: !sortBy.isAscending }, PS_GRID_CAP, locale);
  if (!b.complete) return { items: a.items, complete: false };
  const seen = new Set(a.items.map(x => x && x.id)), more = b.items.slice().reverse().filter(x => x && x.id && !seen.has(x.id));
  console.log("PlayStation list " + category.slice(0, 8) + ": over the store's " + PS_GRID_CAP + ", read backwards too: " + more.length + " more" +
    (more.length + PS_GRID_CAP >= 2 * PS_GRID_CAP ? " (STILL INCOMPLETE: longer than two reads)" : ""));
  return { items: a.items.concat(more), complete: true };
}

// Runs one per-game request for many ids, 40 at a time, until the deadline. Returns {id: data}.
function psLookup_(operation, ids, deadline, locale) {
  const out = {};
  for (let i = 0; i < ids.length; i += 40) {
    if (Date.now() > deadline) {
      Logger.log("PlayStation " + operation + ": out of time, " + (ids.length - i) + " games left for the next run");
      break;
    }
    const chunk = ids.slice(i, i + 40);
    let res = [];
    try { res = UrlFetchApp.fetchAll(chunk.map(id => psRequest_(operation, { productId: id }, locale))); }
    catch (e) { Logger.log("PlayStation lookup batch error: " + e.message); if (quotaHit_(e)) { console.log("Google's daily request limit reached, stopping"); break; } }
    chunk.forEach((id, k) => {
      const d = psData_(res[k], operation + " " + id);
      if (d && d.productRetrieve) out[id] = d.productRetrieve;
    });
    Utilities.sleep(300);
  }
  return out;
}

// ---------- Small helpers ----------

// "$44.99" -> 44.99, "2.999,00 TL" -> 2999, "¥9,790" -> 9790, "Free" -> 0. null when there's no number.
function psPrice_(text) {
  if (text === null || text === undefined) return null;
  const s = String(text);
  const digits = s.replace(/[^0-9.,]/g, "");
  if (!/[0-9]/.test(digits)) return /free|gratuit|kostenlos|gratis|無料|무료|ücretsiz/i.test(s) ? 0 : null;
  const m = digits.match(/^(.*?)[.,](\d{1,2})$/);   // a separator followed by 1-2 digits at the end = decimals
  const whole = (m ? m[1] : digits).replace(/[.,]/g, "");
  return Number(whole + (m ? "." + m[2] : ""));
}
// Square cover (the store's MASTER image) and 16:9 key art without text (GAMEHUB_COVER_ART), for the home page
const PS_IMG_ROOT = "https://image.api.playstation.com/vulcan/ap/rnd/";   // shortened to "~" in the full game list
function psSquare_(media) {
  const pick = (media || []).find(m => m.role === "MASTER");
  return pick ? String(pick.url).split("?")[0] : null;
}
function psWide_(media) {
  const list = media || [];
  const pick = list.find(m => m.role === "GAMEHUB_COVER_ART") || list.find(m => m.role === "BACKGROUND_LAYER_ART") ||
               list.find(m => m.role === "SIXTEEN_BY_NINE_BANNER");
  return pick ? String(pick.url).split("?")[0] : null;
}
// The PS4 and PS5 versions of a game are often sold (and discounted) as two products with the same name: one deal
// each would list the game twice. They're merged into one: the PS5 version (or the first), with both platforms and
// the better popularity rank. PS_DUPS {left-out product id: kept product id} goes in ps_sales.json (dups), so the
// left-out product's page sends visitors to the kept one (gs/gamepages.gs).
let PS_DUPS = {};
// Games, not add-ons: the store's kind of product, in English (the US store's localizedStoreDisplayClassification) or
// as its code (storeDisplayClassification, every store). The home page's count of deals counts games only.
const psIsGame_ = kind => /^(full game|game bundle|premium edition|bundle|full_game|game_bundle|premium_edition)$/i.test(String(kind || "").trim());
const psVersionKey_ = g => String(g.title || "").toLowerCase().replace(/[™®©]/g, "").replace(/\s*[-–(\[]?\s*\b(ps4|ps5)(\s*(&|and|\/)\s*(ps4|ps5))?\b\s*(version|edition)?[)\]]?\s*$/, "")
  .replace(/\s+/g, " ").trim() + "|" + String(g.kind || "").toLowerCase();
function psMergeVersions_(games) {
  PS_DUPS = {};
  const by = {};
  games.forEach(g => { (by[psVersionKey_(g)] = by[psVersionKey_(g)] || []).push(g); });
  Object.keys(by).forEach(k => {
    const list = by[k];
    if (list.length < 2) return;
    const keep = list.find(g => (g.platforms || []).indexOf("PS5") >= 0) || list[0];
    keep.platforms = list.reduce((a, g) => a.concat(g.platforms || []), []).filter((x, i, a) => a.indexOf(x) === i).sort();
    keep.rank = Math.min.apply(null, list.map(g => g.rank || 1e9));
    list.forEach(g => { if (g !== keep) PS_DUPS[g.productId] = keep.productId; });
  });
  for (let i = games.length - 1; i >= 0; i--) if (PS_DUPS[games[i].productId]) games.splice(i, 1);
  console.log("PlayStation PS4 and PS5 versions merged: " + Object.keys(PS_DUPS).length + " deals left out, " + games.length + " remain");
}

let PS_ART = {};   // product id -> {sq, wide} of the games on sale (sq is also in ps_sales.json, for the square cards)
// Franchise pages (PlayStation's "Call of Duty" page shows Modern Warfare 4 with its name and price, see
// psConceptPrice_): the listed game's own art instead of the page's. pids: product ids. Returns {pid: {image, sq}},
// remembered for the run.
const PS_FRANCHISE_ART = {};
function psFranchiseArt_(pids) {
  const need = pids.filter(p => p && !(p in PS_FRANCHISE_ART));
  if (need.length) {
    const found = psLookup_("metGetProductById", need, Date.now() + 60000);
    need.forEach(p => { const m = found[p] && found[p].media; PS_FRANCHISE_ART[p] = m && m.length ? { image: psImage_(m), sq: psSquare_(m) } : null; });
  }
  const out = {};
  pids.forEach(p => { if (PS_FRANCHISE_ART[p]) out[p] = PS_FRANCHISE_ART[p]; });
  return out;
}
// The cover: the square art (MASTER). The site and app show PlayStation games in square frames: the store has no portrait
// art for about a third of its games, and posters borrowed from other stores were often wrong.
function psImage_(media) {
  const list = media || [];
  const pick = list.find(m => m.role === "MASTER") || list.find(m => m.role === "PORTRAIT_BANNER") ||
               list.find(m => m.role === "GAMEHUB_COVER_ART") || list.find(m => m.type === "IMAGE");
  return pick ? String(pick.url).split("?")[0] : null;
}
// " (at 42 s)" for the logs, so a slow step is easy to spot
function psAt_(startTime) { return " (at " + Math.round((Date.now() - startTime) / 1000) + " s)"; }
function psDay_(ms) {
  return Number(Utilities.formatDate(new Date(ms), "UTC", "yyyyMMdd"));
}
// Subscription tags from a store price: PS Plus catalog tier ("psessential" / "psextra" / "pspremium"), EA Play and GTA+.
// The store marks these with upsellServiceBranding and upsellText ("Extra", "Premium", "Included" ...).
// Ubisoft+ has no mark of its own, so games in the store's Ubisoft+ list (by product id) get "ubisoft".
function psTiers_(price, productIds) {
  const out = [];
  const up = (price && price.upsellServiceBranding) || [], text = String((price && price.upsellText) || "").trim();
  if (up.indexOf("PS_PLUS") >= 0 && /^(essential|extra|premium)$/i.test(text)) out.push("ps" + text.toLowerCase());
  if (up.indexOf("EA_ACCESS") >= 0 && /^included$/i.test(text)) out.push("eaplay");
  if (up.indexOf("GTA_PLUS") >= 0 && /^included$/i.test(text)) out.push("gtaplus");
  const ubi = psUbisoftIds_();
  if ((productIds || []).some(id => ubi[psIdKey_(id)])) out.push("ubisoft");
  return out;
}
// Product ids differ per region only in their first part (UP0001-… in the US, EP0001-… in Europe)
function psIdKey_(id) {
  return String(id || "").replace(/^[A-Z]{2}\d{4}-/, "");
}
let PS_UBI = null;
// Products in the Ubisoft+ list, read once per run. {} if it can't be read.
function psUbisoftIds_() {
  if (PS_UBI) return PS_UBI;
  PS_UBI = {};
  try {
    psGrid_(PS_UBISOFT_PLUS, null, 1000).items.forEach(p => { if (p && p.id) PS_UBI[psIdKey_(p.id)] = true; });
  } catch (e) { Logger.log("Ubisoft+ list failed: " + e.message); }
  Logger.log("Ubisoft+ games on PlayStation: " + Object.keys(PS_UBI).length);
  return PS_UBI;
}
// Product ids of a concept (one game, all its editions)
function psConceptIds_(c) {
  return ((c && c.products) || []).map(x => x && x.id).filter(Boolean);
}
// The store also marks Premium *game trials* as "Premium". Those are listed on the PS Plus games page,
// so a "pspremium" game found there becomes "pstrial". Without a game (concept) id we can't tell, so the tag is dropped.
function psFixTrial_(tiers, conceptId, trials) {
  if (tiers.indexOf("pspremium") < 0) return tiers;
  if (!conceptId) return tiers.filter(t => t !== "pspremium");
  return trials[String(conceptId)] ? tiers.map(t => t === "pspremium" ? "pstrial" : t) : tiers;
}
// Game (concept) ids of the PS Plus Premium game trials, from the PS Plus games page. {} if the page can't be read.
function psTrialIds_() {
  const out = {};
  try {
    const res = UrlFetchApp.fetch("https://www.playstation.com/en-us/ps-plus/games/", { muteHttpExceptions: true,
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36" } });
    const html = res.getContentText(), start = html.indexOf("Game trials");
    const re = /store\.playstation\.com\/[a-z-]+\/concept\/(\d+)/g;
    let m;
    re.lastIndex = start > 0 ? start : 0;
    while ((m = re.exec(html))) out[m[1]] = true;
    Logger.log("PS Plus game trials found: " + Object.keys(out).length + (res.getResponseCode() === 200 ? "" : " (HTTP " + res.getResponseCode() + ")"));
  } catch (e) { Logger.log("PS Plus trials page failed: " + e.message); }
  return out;
}
function psSubs_(tiers) {
  const plus = tiers.some(t => t === "psessential" || t === "psextra" || t === "pspremium");
  return (plus ? ["psplus"] : []).concat(tiers.filter(t => t === "eaplay" || t === "ubisoft" || t === "gtaplus"));
}

// The regular price offer of a game, from productRetrieveForCtasWithPrice. The PS Plus member price is a
// separate button (type UPSELL_PS_PLUS_DISCOUNT, branding PS_PLUS) that isn't always flagged as members-only.
const PS_OFFER_VERSION = 3;   // saved offers from older versions are looked up again (3: a free trial's button isn't the price)
// A product's buttons that buy it, paid ones first: not the members' ones (PS Plus, EA Play: UPSELL_…) nor a free trial
// or demo (DOWNLOAD_TRIAL, $0), which the store can list before the price (Croc's World 5 showed as free)
function psMemberCta_(c) {
  return /UPSELL|PS_PLUS/.test(c.type || "") || (c.price.serviceBranding || []).indexOf("PS_PLUS") >= 0 || c.price.isTiedToSubscription || c.price.isExclusive;
}
function psBuyCtas_(ctas) {
  const buy = ctas.filter(c => !psMemberCta_(c) && !/TRIAL|DEMO/.test(c.type || ""));
  const paid = c => Number(c.price.basePriceValue) > 0 || (psPrice_(c.price.basePrice) || 0) > 0;
  return buy.filter(paid).concat(buy.filter(c => !paid(c)));
}
// Whether PS Plus members get this product with their subscription (a Game Catalog, monthly game, classic or trial
// button). Sony marks only the products PS Plus has: Hogwarts Legacy's PS5 Version, not its Digital Deluxe Edition,
// though the store page (and so the game's own price) says "Extra".
function psPlusIncluded_(prod) {
  return ((prod && prod.webctas) || []).some(c => c.price && c.price.isTiedToSubscription &&
    ((c.price.serviceBranding || []).indexOf("PS_PLUS") >= 0 || /PS_PLUS/.test(c.type || "")));
}
// A deals list product's PS Plus member deal: {member, base, pub} (the members' price, the regular price, the price
// everyone pays), or null. PS Plus members get an extra discount on many deals, which the list gives only as text
// ("Save 5% more", "Spare weitere 5 %", "さらに5%オフ"); the members' price is everyone's price less that share of the
// regular price, rounded down to the currency's unit (checked against the product's own members' price, its
// UPSELL_PS_PLUS_DISCOUNT button, in the US, Germany, Japan, Korea and Turkey). A deal only members get at all shows its
// members' price in the list (PS_PLUS service branding). Left out: games included with PS Plus (isTiedToSubscription:
// not a deal) and the other subscriptions' offers (EA Play, GTA+).
function psMemberPrice_(p) {
  const pr = p && p.price;
  if (!pr || pr.isTiedToSubscription) return null;
  const base = psPrice_(pr.basePrice), shown = psPrice_(pr.discountedPrice);
  if (base === null || shown === null || !(base > 0)) return null;
  if ((pr.serviceBranding || []).indexOf("PS_PLUS") >= 0) return shown < base ? { member: shown, base: base, pub: base } : null;
  if (pr.isExclusive || (pr.upsellServiceBranding || []).indexOf("PS_PLUS") < 0) return null;
  const m = String(pr.upsellText || "").match(/(\d+)\s*[%％]/);
  if (!m) return null;
  const unit = /[.,]\d{2}\D*$/.test(String(pr.basePrice).trim()) ? 100 : 1;
  const member = Math.floor((shown - base * Number(m[1]) / 100) * unit + 1e-6) / unit;
  return member >= 0 && member < shown ? { member: member, base: base, pub: shown } : null;
}
function psOffer_(prod) {
  const ctas = ((prod && prod.webctas) || []).filter(c => c.price && c.price.basePriceValue !== undefined);
  const regular = psBuyCtas_(ctas).map(c => c.price);
  const p = regular.find(x => x.discountedValue < x.basePriceValue) || regular[0];
  // only a members' button ("Included" with PS Plus, $0 to members): its regular price, as psOfferText_ and the
  // regions' lists (Cities: Skylines showed as $0, regular $39.99)
  const m = !p && (ctas.find(psMemberCta_) || {}).price;
  if (m) return { end: 0, price: m.basePriceValue / 100, base: m.basePriceValue / 100, campaign: "" };
  if (!p) return null;
  return { end: Number(p.endTime) || 0, price: p.discountedValue / 100, base: p.basePriceValue / 100, campaign: p.campaignId || "" };
}
// The same offer in another region's store: from the price as written ("¥9,790", "1 899,00 Kč"), since the values
// in cents don't hold for currencies without cents
function psOfferText_(prod) {
  const ctas = ((prod && prod.webctas) || []).filter(c => c.price && (c.price.basePrice || c.price.discountedPrice));
  const buy = psBuyCtas_(ctas)[0], p = (buy || ctas.find(psMemberCta_) || {}).price;
  if (!p) return null;
  // (only a members' button: its regular price)
  const price = buy ? psPrice_(p.discountedPrice) : null, base = psPrice_(p.basePrice);
  return price === null && base === null ? null : { price: price === null ? base : price, base: base === null ? price : base };
}

// Games sold in several editions: the store gives the game (concept) the price of its first edition,
// which can be the most expensive one (GTA VI showed the Ultimate Edition's price). Each edition's price is
// looked up once a day into cache.eprice {productId: [price, base, day]}, and the game shows its cheapest edition.
function psEditionPrices_(concepts, cache, deadline, max) {
  cache.eprice = cache.eprice || {};
  const today = psDay_(Date.now()), stale = psDay_(Date.now() - 3 * 864e5);
  Object.keys(cache.eprice).forEach(id => { if (cache.eprice[id][2] < stale) delete cache.eprice[id]; });
  const ids = [];
  concepts.forEach(c => {
    const p = psConceptIds_(c);
    if (p.length > 1) p.forEach(id => { const e = cache.eprice[id]; if (!e || e[2] !== today || e[3] === undefined || e[4] === undefined) ids.push(id); });
  });
  const need = Array.from(new Set(ids)).slice(0, max);
  if (!need.length) return 0;
  const found = psLookup_("productRetrieveForCtasWithPrice", need, deadline);
  // [price, regular price, day, edition name, in PS Plus (1/0)] (the name tells editions of one game from a franchise page's
  // different games; the last whether PS Plus has this edition: psPlusIncluded_)
  Object.keys(found).forEach(id => { const o = psOffer_(found[id]), nm = String(found[id].name || ""), plus = psPlusIncluded_(found[id]) ? 1 : 0;
    cache.eprice[id] = o ? [o.price, o.base, today, nm, plus] : [null, null, today, nm, plus]; });
  console.log("PlayStation edition prices looked up: " + Object.keys(found).length + " of " + need.length);
  return Object.keys(found).length;
}
// A game's price: its cheapest edition when the editions' prices are known, else the store's price for it
// The standard edition is the one with the lowest regular price; its current price is shown, on sale or not.
// (Picking the cheapest current price showed a discounted Ultimate Edition as if the standard game were on sale.)
// Some entries are franchise pages holding several different games (PlayStation's "Call of Duty" has Modern Warfare 4,
// Black Ops 7, Modern Warfare II…). Those show the game the store lists first, with its own name and price: `title`.
// (a platform tag at the end goes too, with or without an edition before it: "… Hawaii PS4 & PS5" is the game "… Hawaii",
// as "… Hawaii Deluxe Edition PS4 & PS5" is an edition of it; without that the Deluxe Edition was taken for the game)
function psGameKey_(name) {
  return norm_(String(name || "").replace(/[™®©]/g, "").split(/\s+[-–]\s+|\s*\(/)[0]
    .replace(/\b(standard|deluxe|ultimate|premium|gold|vault|complete|definitive|digital|cross-gen|bundle|trial|edition)\b.*$/i, "")
    .replace(/\s*(?:\bfor\s+)?\bPS[45](?:\s*(?:&|and|\/|,)\s*PS[45])*\s*$/i, ""));
}
// The game's own product on its page (its gallery, ratings and deal): the store lists first whatever it likes, and that
// can be another game sold on the same page (Batman: Arkham Knight's page lists Batman: Arkham Collection first)
function psMainProduct_(c, cache) {
  const ids = psConceptIds_(c), ep = (cache && cache.eprice) || {}, ck = psGameKey_(c && c.name);
  const fg = c && PS_FULLGAME[String(c.id)];
  if (fg && ids.indexOf(fg) >= 0) return fg;
  const real = psRealGame_(c, cache);
  if (real) return real;
  if (ck.length < 3) return ids[0] || null;
  const key = id => ep[id] && ep[id][3] ? psGameKey_(ep[id][3]) : "";
  // the product named exactly like the game first: "The Last of Us Part II" (PS4) over "The Last of Us Part II
  // Remastered" (PS5), another game sold on the same store page; then one whose name starts with the game's
  // (of those, the one without an edition's name: "Resident Evil 4" over "Resident Evil 4 Gold Edition"; demos aside)
  const all = ids.filter(id => key(id) === ck && !PS_DEMO.test(ep[id][3]) && !psElsewhere_(c, ep[id][3]));
  // (a game that costs money: not a product at $0, which is one the store no longer sells on its own, as Tales of Arise's
  // "Tales of Arise PS4 & PS5" once only its Beyond the Dawn editions were sold; a free game's products may all be $0)
  const paid = all.filter(id => ep[id][1] > 0), named = (psPrice_(c.price && c.price.basePrice) || 0) > 0 && paid.length ? paid : all;
  // (a page named for one platform, "MLB The Show 24 PS4": that platform's product first; CUSA = PS4, PPSA = PS5)
  const nm = String((c && c.name) || ""), only = /\bPS4\b/i.test(nm) && !/\bPS5\b/i.test(nm) ? /-CUSA\d/ : /\bPS5\b/i.test(nm) && !/\bPS4\b/i.test(nm) ? /-PPSA\d/ : null;
  const first = only ? named.filter(id => only.test(id)).concat(named.filter(id => !only.test(id))) : named;
  // the game itself, else the cheapest edition (its regular price)
  return first.find(id => !PS_EDNAME.test(ep[id][3])) || first.slice().sort((x, y) => (ep[x][1] || 0) - (ep[y][1] || 0))[0] ||
    ids.find(id => key(id).indexOf(ck) === 0) || ids[0] || null;
}
// A store page selling a PS4 game and another version of it for PS5 under its own name (The Last of Us Part II and The
// Last of Us Part II Remastered): the PS4 game's name gets " (PS4)", so the two aren't taken for each other.
// pid: the page's main product (psMainProduct_). Product ids say the platform: CUSA = PS4, PPSA = PS5.
function psPs4Tag_(c, cache, pid) {
  const name = String((c && c.name) || ""), ck = psGameKey_(name), ep = (cache && cache.eprice) || {};
  if (ck.length < 3 || !/-CUSA\d/.test(pid || "") || /\bPS4\b/i.test(name)) return false;
  const NOT_ED = /\b(upgrade|add-?ons?|season pass|expansion|dlc|soundtrack|currency|points|coins|virtual|bundle|pack)\b/i;
  return psConceptIds_(c).some(id => {
    const n = ep[id] && ep[id][3], k = n ? psGameKey_(n) : "";
    return id !== pid && /-PPSA\d/.test(id) && k !== ck && k.indexOf(ck) === 0 && !NOT_ED.test(n);
  });
}
// The same name on the deal cards (the deals and the home page are saved before the full game list)
function psTagPs4Deals_(ps4) {
  if (!Object.keys(ps4).length) return;
  const tag = g => { const id = g && (g.productId || g.id); if (id && ps4[id] && !/\(PS4\)\s*$/.test(g.title || "")) { g.title = String(g.title || "").trim() + " (PS4)"; return 1; } return 0; };
  let n = 0;
  const sales = psReadJson_("PS_JSON_FILE_ID", null);
  if (sales && sales.games) { sales.games.forEach(g => { n += tag(g); }); if (n) saveJsonToDrive_(sales, "ps_sales.json", "PS_JSON_FILE_ID"); }
  const home = psReadJson_("PS_HOME_FILE_ID", null);
  let h = 0;
  if (home && home.sections) {
    Object.keys(home.sections).forEach(k => { const v = home.sections[k]; if (Array.isArray(v)) v.forEach(g => { h += tag(g); }); });
    if (h) saveJsonToDrive_(home, "ps_home.json", "PS_HOME_FILE_ID");
  }
  Logger.log("PlayStation PS4 games sold next to a PS5 version: " + Object.keys(ps4).length + " named (PS4), " + n + " deals, " + h + " home cards");
}
// The name the full game list gives a store page (the rules above, on the products' names)
function psTitleOf_(c, cache) {
  const cp = psConceptPrice_(c, cache), pid = psSeveralMain_(cp, psMainProduct_(c, cache), cache);
  const mn = !cp.title && pid && cache && cache.eprice && cache.eprice[pid] && cache.eprice[pid][3];
  const named = mn && PS_EDNAME.test(c.name || "") && !PS_EDNAME.test(mn) && psGameKey_(mn) === psGameKey_(c.name) ? String(mn).trim() : "";
  return psName_(cp.title || named || c.name);
}
// Store pages the rules above would give another name than the store's (a page named after a bundle or edition): the
// store says which product is the game (FULL_GAME), one request per page. When it sells one full game, that's the page's
// name, price and main product (Yuppie Psycho: Executive Edition is the game, Lament of the Yuppie a bundle; Planet of
// Lana II is the game of the page called "Planet of Lana Collection"). Otherwise the rules above stand.
function psFullGames_(list, cache) {
  PS_FULLGAME = {};
  if (!list.length) return;
  cache.eprice = cache.eprice || {};
  const today = psDay_(Date.now());
  let found = 0;
  for (let i = 0; i < list.length; i += 40) {
    const chunk = list.slice(i, i + 40);
    let res = [];
    try { res = UrlFetchApp.fetchAll(chunk.map(c => psRequest_("metGetPricingDataByConceptId", { conceptId: String(c.id) }, "en-US"))); }
    catch (e) { Logger.log("PlayStation full-game check failed: " + e.message); return; }
    chunk.forEach((c, k) => {
      let d = null;
      try { const r = res[k]; if (r && r.getResponseCode() === 200) d = JSON.parse(r.getContentText(), psPublic_).data; } catch (e) {}
      const prods = ((((d || {}).conceptRetrieve || {}).selectableProducts || {}).purchasableProducts) || [];
      // (a free "full game" on a paid game's page is a starter or trial: Train Sim World 7's Free Starter Edition)
      const paid = p => { const pr = p.price || {}; return !pr.isFree && (psPrice_(pr.basePrice) || 0) > 0; };
      const free = !!(c.price && c.price.isFree);
      const full = prods.filter(p => p && p.id && p.storeDisplayClassification === "FULL_GAME" && !PS_DEMO.test(p.name || "") &&
        (free || paid(p) || !prods.some(paid)) && !/\b(starter|free to start|trial)\b/i.test(p.name || ""));
      if (full.length !== 1) return;
      const p = full[0], pr = p.price || {}, base = psPrice_(pr.basePrice), disc = psPrice_(pr.discountedPrice);
      const price = disc === null || pr.isTiedToSubscription || pr.isExclusive ? base : disc;
      if (price === null) return;
      // (the store page's own list says which products PS Plus has: "Extra" on those only)
      cache.eprice[p.id] = [price, base === null ? price : base, today, String(p.name || ""), /^(essential|extra|premium)$/i.test(String(pr.upsellText || "").trim()) ? 1 : 0];
      PS_FULLGAME[String(c.id)] = p.id;
      found++;
    });
  }
  Logger.log("PlayStation store pages checked for their full game: " + list.length + ", " + found + " named by it");
}
// Games whose US price is an edition other than the store's own price for the game (GTA VI: Standard, not the
// Ultimate the store shows): the regions look their editions up too (exportPsRegion_), so they compare the same edition
let PS_EPICK = {};
// demos and trials sold on a game's page aren't another game
const PS_DEMO = /\b(demo|trial|beta|playtest)\b/i;
// names of editions and bundles, not of the game itself
const PS_EDNAME = /\b(edition|bundle|collection|pack|trilogy|anthology|deluxe|gold|ultimate|premium|complete|definitive)\b/i;
// a game's multiplayer sold on its own on the game's page (psConceptPrice_)
const PS_SIDEGAME = /\b(multiplayer|online)\b/i;
// A store page named after a bundle of the game (Resident Evil 3's is "RACCOON CITY EDITION", which also sells RESIDENT
// EVIL 3): the game is the one product with another name (demos aside). Returns its product id, or null.
// Only for a page named "… Edition" (a collection, bundle or pack holds several games), and only when the game has no
// store page of its own (PS_CONKEYS: every store page's game key, from the full game list): the Planet of Lana
// Collection's page also sells Planet of Lana II, which has its own page.
let PS_CONKEYS = null;
// store pages whose game the store itself names (psFullGames_): {store page id: the one FULL_GAME product's id}
let PS_FULLGAME = {};
// a store page's full name as a key (psGameKey_ stops at " - " and "(": too coarse to tell games apart here)
function psFullKey_(name) { return norm_(cleanTitle_(psName_(name))); }
// a product that is a game with a store page of its own, other than this page (c)
function psElsewhere_(c, name) {
  if (!PS_CONKEYS || !name) return false;
  const k = psFullKey_(name), o = PS_CONKEYS.get(k);
  return !!o && o !== String(c && c.id) && k !== psFullKey_(c && c.name);
}
function psRealGame_(c, cache) {
  const name = String((c && c.name) || ""), ep = (cache && cache.eprice) || {};
  if (!PS_CONKEYS || !/\bedition\b/i.test(name) || /\b(collection|bundle|pack|trilogy|anthology)\b/i.test(name)) return null;
  const ck = psGameKey_(name), key = id => ep[id] && ep[id][3] ? psGameKey_(ep[id][3]) : "";
  const ids = psConceptIds_(c).filter(id => ep[id] && ep[id][3] && ep[id][1] !== null && !PS_DEMO.test(ep[id][3]));
  // (only the bundle has the page's name: Resident Evil 4's page, "… Gold Edition", also sells "Resident Evil 4")
  if (ck.length < 3 || ids.filter(id => key(id) === ck).length !== 1) return null;
  // (another bundle on the page isn't the game: Resident Evil 4's also sells the Remake Trilogy)
  const others = ids.filter(id => key(id).length >= 3 && key(id) !== ck && key(id).indexOf(ck) !== 0 && !PS_EDNAME.test(ep[id][3]));
  return others.length === 1 && !psElsewhere_(c, ep[others[0]][3]) ? others[0] : null;
}
// A page selling several games that the price names after its first product (psConceptPrice_: several): when that product
// is a game and the main product a bundle or edition, the game is the main product ("Dark Mystery Bundle" sells
// Dracula's Legacy first, then two bundles: its game is Dracula's Legacy, not the bundle named like the page). Not when
// the first product is itself a bundle or edition (eFootball's Leo Messi Edition, the Far Cry Anthology Bundle).
function psSeveralMain_(cp, pid, cache) {
  const ep = (cache && cache.eprice) || {}, n = id => String((ep[id] && ep[id][3]) || "");
  return cp && cp.several && cp.pid && pid && cp.pid !== pid && !PS_EDNAME.test(n(cp.pid)) && PS_EDNAME.test(n(pid)) ? cp.pid : pid;
}
function psConceptPrice_(c, cache) {
  let price = psPrice_(c.price && c.price.discountedPrice), base = psPrice_(c.price && c.price.basePrice);
  const ids = psConceptIds_(c), ep = (cache && cache.eprice) || {};
  // the store's own word on which product is the game (psFullGames_)
  const fg = c && PS_FULLGAME[String(c.id)];
  if (fg && ep[fg] && ep[fg][0] !== null && ep[fg][0] !== undefined) {
    if (ep[fg][0] !== price || ep[fg][1] !== base) PS_EPICK[String(c.id)] = 1;
    return { price: ep[fg][0], base: ep[fg][1] === null ? ep[fg][0] : ep[fg][1], title: psName_(ep[fg][3]), game: fg, pid: fg };
  }
  const real = psRealGame_(c, cache);
  if (real) {
    const e = ep[real];
    if (c && c.id && (e[0] !== price || e[1] !== base)) PS_EPICK[String(c.id)] = 1;
    return { price: e[0], base: e[1], title: psName_(e[3]), game: real, pid: real };
  }
  const games = new Set(ids.map(id => ep[id] && ep[id][3] && !PS_DEMO.test(ep[id][3]) ? psGameKey_(ep[id][3]) : "").filter(Boolean));
  const first = ep[ids[0]];
  if (games.size >= 3 && first && first[0] !== null && first[3]) {
    // (the first product is the page's game, unless it's a bundle or edition and the page's game (psMainProduct_) isn't:
    // eFootball's page lists the Leo Messi Edition first, Fallout 4's the Game of the Year Edition; a standard edition is the game)
    const ed = n => PS_EDNAME.test(n) && !/\bstandard edition\b/i.test(n), main = psMainProduct_(c, cache), me = main && ep[main];
    const id = me && me[0] !== null && me[0] !== undefined && me[3] && main !== ids[0] && ed(String(first[3])) && !ed(String(me[3])) ? main : ids[0], e = ep[id];
    return { price: e[0], base: e[1] === null ? e[0] : e[1], title: psName_(String(e[3]).replace(/\s+[-–]\s+(standard edition|cross-gen bundle)$/i, "")), pid: id, several: true };
  }
  if (ids.length > 1) {
    const free = !!(c.price && c.price.isFree);   // $0 editions only count for free games
    let std = null, stdId = null;
    // upgrades and add-ons sold on the game's page ("Digital Deluxe Upgrade", $10) aren't an edition of the game
    const notEdition = e => /\b(upgrade|add-?ons?|season pass|expansion|dlc|soundtrack|currency|points|coins)\b/i.test(String(e[3] || ""));
    // another game sold on the same page (Red Dead Redemption 2's page also sells Red Dead Online, $19.99): only the
    // products named like the game count, when its name can be compared (names in other scripts can't: all count then)
    const ck = psGameKey_(c && c.name), named = id => ep[id] && ep[id][3] && psGameKey_(ep[id][3]).indexOf(ck) === 0;
    // (nor a game with a store page of its own whose name starts like this one: "Darkness Rollercoaster - Temple of
    // Speed" on the "DARKNESS ROLLERCOASTER - Ultimate Shooter Edition" page)
    const elsewhere = id => !!(ep[id] && psElsewhere_(c, ep[id][3]));
    const mine0 = ck.length >= 3 && ids.some(named) ? ids.filter(named) : ids, mine1 = mine0.filter(id => !elsewhere(id));
    const pk = norm_(psName_(c && c.name));
    // (nor the game's multiplayer sold on its own: FINAL FANTASY XV's page sells "FINAL FANTASY XV MULTIPLAYER:
    // COMRADES", $9.99, next to the ROYAL EDITION, $34.99, and the game showed Comrades' price, in every region too.
    // Only "multiplayer" and "online": other words after the game's name are often the game's full name, "Shadow
    // Tactics: Blades of the Shogun" on the "Shadow Tactics" page)
    const mine2 = mine1.length ? mine1 : mine0;
    const sideGame = id => { const n = String(ep[id][3]), k = norm_(psName_(n));
      return k.indexOf(pk) === 0 && k !== pk && PS_SIDEGAME.test(n) && !PS_SIDEGAME.test(c && c.name); };
    const mine3 = pk.length >= 3 ? mine2.filter(id => !ep[id] || !ep[id][3] || !sideGame(id)) : mine2;
    const mine = mine3.length ? mine3 : mine2;
    // one paid product named just like the page is the game, and the page's price is its price: the cheapest product
    // can be something sold with it that the name rules below can't tell apart (ELDEN RING's page: "Shadow of the
    // Erdtree Premium Bundle", $49.99; GRIP's: "Garage Bundle Pack 3", $4.99). Free games keep the rules below.
    const plain = free || pk.length < 3 ? [] : mine.filter(id => { const e = ep[id];
      return e && e[0] !== null && e[1] > 0 && e[3] && !PS_DEMO.test(e[3]) && norm_(psName_(e[3])) === pk; });
    if (plain.length === 1) {
      const e = ep[plain[0]];
      if (c && c.id && (e[1] !== base || e[0] !== price)) PS_EPICK[String(c.id)] = 1;
      return { price: e[0], base: e[1], pid: plain[0] };
    }
    mine.forEach(id => {
      const e = ep[id];
      if (e && e[0] !== null && e[1] !== null && (e[1] > 0 || free) && !notEdition(e) && (!std || e[1] < std[1] || (e[1] === std[1] && e[0] < std[0]))) { std = e; stdId = id; }
    });
    // the store's "from" price for the page can itself be the upgrade's, or the other game's: then the standard
    // edition's price replaces it
    const fromAddOn = base !== null && ids.some(id => ep[id] && (notEdition(ep[id]) || mine.indexOf(id) < 0) && ep[id][1] === base);
    if (std && (base === null || std[1] <= base || fromAddOn)) {
      if (c && c.id && (std[1] !== base || std[0] !== price)) PS_EPICK[String(c.id)] = 1;
      price = std[0]; base = std[1];
      return { price: price, base: base, pid: stdId };
    }
  }
  // the store's own price for the game: the edition with that price (one edition: that one)
  const own = ids.length === 1 ? ids[0] : ids.find(id => ep[id] && ep[id][0] === price && ep[id][1] === base) || null;
  return { price: price, base: base, pid: own };
}

// ---------- The daily run ----------

function exportPlayStation() {
  // after this run: the full catalog (search), then each region, one after another (exportPsRegionsChain)
  psRun_(["CATALOG"].concat(Object.keys(PS_REGIONS)), {});
}
// The 9 AM Pacific run for new sales: the catalog follows, the regions wait for the 3 AM run
function exportPlayStationMorning() {
  psRun_(["CATALOG"], { maxLookups: 800 });
}
function psRun_(queue, opts) {
  psScheduleChain_(10 * 60 * 1000);   // safety net: the next steps still run if this run is cut off
  const props = PropertiesService.getScriptProperties();
  props.setProperty("PS_REGION_QUEUE", JSON.stringify(queue));
  props.setProperty("PS_BUSY", String(Date.now()));   // psFillPublishers waits while this runs
  try {
    exportPlayStation_(opts);
  } finally {
    props.deleteProperty("PS_BUSY");
    psScheduleChain_(1000);           // the next steps start right after this run
  }
}

// opts (for testing): maxLookups, catalogMax
function exportPlayStation_(opts) {
  opts = opts || {};
  const startTime = Date.now(), now = startTime;
  const maxLookups = opts.maxLookups === undefined ? PS_MAX_LOOKUPS : opts.maxLookups;

  // 1. Every game on sale, best sellers first
  console.log("PlayStation export started, reading the deals list…");
  const deals = psGrid_(PS_ALL_DEALS, { name: "sales30", isAscending: false }, 20000);
  console.log("PlayStation deals list: " + deals.items.length + " products" + (deals.complete ? "" : " (INCOMPLETE)"));
  if (!deals.complete || !deals.items.length) {
    Logger.log("PlayStation run incomplete, keeping the previous files untouched.");
    return;
  }

  const games = [], seen = Object.create(null);
  let skipped = 0;
  deals.items.forEach((p, i) => {
    if (!p || !p.id || seen[p.id] || !p.price) return;
    seen[p.id] = true;
    const base = psPrice_(p.price.basePrice), price = psPrice_(p.price.discountedPrice), tiers = psTiers_(p.price, [p.id]);
    // Only real discounts open to everyone: no PS Plus-only prices, no "same price" entries
    if (base === null || price === null || !(price < base) || p.price.isTiedToSubscription || p.price.isExclusive) { skipped++; return; }
    games.push({
      productId: p.id, key: psDealKey_(p), _fk: psWholeNameKey_(p), rank: i + 1, pc: false,
      title: psName_(p.name), publisher: null, kind: p.localizedStoreDisplayClassification || "",
      platforms: p.platforms || [],
      msrp: base, price: price, discountPercent: Math.round((1 - price / base) * 100),
      currency: "USD", image: psImage_(p.media), sq: psSquare_(p.media), url: PS_STORE + "product/" + p.id,
      subs: psSubs_(tiers), tiers: tiers, genres: []
    });
    PS_ART[p.id] = { sq: psSquare_(p.media), wide: psWide_(p.media) };
  });
  console.log("PlayStation games on sale: " + games.length + " (" + skipped + " skipped: PS Plus-only or no real discount)" + psAt_(startTime));
  psMergeVersions_(games);
  psUniqueKeys_(games);

  // 2. Store rankings and newest releases (concepts = one entry per game)
  const top = (s, n) => psGrid_(PS_ALL_GAMES, { name: s, isAscending: false }, n || 40).items;
  const bestselling = top("sales30"), trending = top("downloads30", 80), trendMore = top("downloads30", 250), byRelease = psGrid_(PS_ALL_GAMES, { name: "conceptReleaseDate", isAscending: false }, 300).items;

  // 3. Sale end dates, publishers and release dates: looked up once, then kept in ps_cache.json
  const cache = psReadJson_("PS_CACHE_FILE_ID", { details: {}, offers: {} });
  const firstProduct = c => c && c.products && c.products[0] && c.products[0].id;
  // Order of priority: details for the home rows (about 380 games),
  // then sale end dates, then publishers of the games on sale
  // (the Trending and Best selling rows go first too, so their cards get a publisher)
  const needRelease = bestselling.concat(trending, byRelease).map(firstProduct).filter((id, i, a) => id && !cache.details[id] && a.indexOf(id) === i)
    .slice(0, maxLookups);
  const deadline = startTime + PS_LOOKUP_UNTIL_MS;
  const saveDetails = found => Object.keys(found).forEach(id => {
    const d = found[id];
    cache.details[id] = {
      pub: d.publisherName || "", rel: d.releaseDate || "", con: (d.concept && d.concept.id) || "",
      gen: (d.combinedLocalizedGenres || (d.concept && d.concept.combinedLocalizedGenres) || []).map(x => x.value).filter((x, i, a) => x && a.indexOf(x) === i)
    };
  });
  console.log("PlayStation store rankings read" + psAt_(startTime));
  if (maxLookups > 0) psEditionPrices_(trending.concat(bestselling, byRelease), cache, startTime + PS_LOOKUP_UNTIL_MS, 300);
  const relFound = psLookup_("metGetProductById", needRelease, deadline);
  saveDetails(relFound);

  const needOffer = games.filter(g => {
    const o = cache.offers[g.productId];
    // look up again only when the list price changed since the last lookup, or the sale it found has ended
    return !o || o.v !== PS_OFFER_VERSION || o.seen !== g.price || (o.end && o.end < now);
  }).map(g => g.productId).slice(0, maxLookups > 0 ? Math.max(maxLookups - needRelease.length, PS_MAX_END_LOOKUPS) : 0);
  const offers = psLookup_("productRetrieveForCtasWithPrice", needOffer, deadline);
  const listPrice = {};
  games.forEach(g => { listPrice[g.productId] = g.price; });
  Object.keys(offers).forEach(id => {
    // `seen` is the list price at lookup time; a game with no usable offer is remembered too, so it isn't asked again daily
    cache.offers[id] = Object.assign(psOffer_(offers[id]) || { end: 0, price: null }, { seen: listPrice[id], v: PS_OFFER_VERSION });
  });

  const needDetails = games.map(g => g.productId).filter(id => !cache.details[id])
    .slice(0, Math.max(0, maxLookups - needRelease.length - Math.min(needOffer.length, maxLookups)));
  const details = psLookup_("metGetProductById", needDetails, deadline);
  saveDetails(details);
  // forget sale details of games no longer on sale
  Object.keys(cache.offers).forEach(id => { if (!seen[id]) delete cache.offers[id]; });
  const missingOffers = games.filter(g => !cache.offers[g.productId]).length;
  const missingDetails = games.filter(g => !cache.details[g.productId]).length;
  Logger.log("PlayStation lookups this run: " + Object.keys(relFound).length + " home-row details, " +
             Object.keys(offers).length + " sale end dates, " + Object.keys(details).length + " publishers. " +
             "Still to look up: " + missingOffers + " sale end dates, " + missingDetails + " publishers");

  games.forEach(g => {
    const d = cache.details[g.productId], o = cache.offers[g.productId];
    if (d) { g.publisher = d.pub; g.released = d.rel || null; g.releaseDate = d.rel || null; g.genres = Array.from(new Set(d.gen || [])); }
    if (o && o.end > now && o.price === g.price) g.saleEnds = new Date(o.end).toISOString();
  });
  // games the store gives no genre: the genres of another edition of the same game (psGameKey_)
  const genresOf = Object.create(null);
  games.forEach(g => { const k = psGameKey_(g.title); if (k && g.genres && g.genres.length && !genresOf[k]) genresOf[k] = g.genres; });
  let borrowed = 0;
  games.forEach(g => { if (!(g.genres && g.genres.length)) { const k = psGameKey_(g.title), x = k && genresOf[k]; if (x) { g.genres = x.slice(); borrowed++; } } });
  if (borrowed) Logger.log("PlayStation genres taken from another edition: " + borrowed);

  console.log("PlayStation lookups done" + psAt_(startTime));
  // PS Plus Premium trials are tagged "pstrial", not as included with PS Plus
  const trials = psTrialIds_();
  games.forEach(g => {
    const d = cache.details[g.productId];
    g.tiers = psFixTrial_(g.tiers, d && d.con, trials);
    g.subs = psSubs_(g.tiers);
  });

  // PS Plus member deals (psMemberPrice_), for the home page's row and the PS Plus page
  try { psMemberDeals_(deals.items, cache, now, games); } catch (e) { Logger.log("PlayStation member deals failed: " + e.message); }

  // release dates of the store pages out around now: the game's own, not an early-access edition's
  try { psConceptReleases_(byRelease, cache, deadline + 5 * 60 * 1000); } catch (e) { Logger.log("PlayStation release dates failed: " + e.message); }

  // 4. Price history: all-time lows and newest discounts
  try { psUpdateHistory_(games, seen, cache.offers); } catch (e) { Logger.log("PlayStation history failed: " + e.message); }

  saveJsonToDrive_({ updatedAt: new Date().toISOString(), platform: "ps", count: games.length, games: games, dups: PS_DUPS },
                   "ps_sales.json", "PS_JSON_FILE_ID");
  psSaveCache_(cache);
  console.log("PlayStation history and files saved" + psAt_(startTime));

  // 5. Home page rows
  try { psBuildHome_(games, bestselling, trending, byRelease, cache, trials, trendMore); } catch (e) { Logger.log("PlayStation home failed: " + e.message); }

  // 6. The full catalog for search is the biggest step, so it runs separately right after this one
  // (first in the exportPsRegionsChain queue). Tests can still run it here with opts.catalogMax.
  if (opts.catalogMax) {
    try { psBuildCatalog_(games, opts.catalogMax, trials, cache); } catch (e) { Logger.log("PlayStation catalog failed: " + e.message); }
  }
  console.log("PlayStation export done in " + Math.round((Date.now() - startTime) / 1000) + " s. The catalog and the regions run next.");
}

// PS Plus member deals: ps_members.json {updatedAt, sub, games}, the deals list's games with a members' price
// (psMemberPrice_), best sellers first, at most PS_MEMBERS_MAX, as ps_sales.json's games with `price` the members' price
// and `pub` everyone's. Games only (no add-ons), and only PS Plus's (not EA Play's or GTA+'s). They stay apart from the
// PS Plus catalog: a member deal doesn't make a game a PS Plus game (the site lists them on their own). Each region's
// own members' prices are in its price file (exportPsRegion_: `mem`).
const PS_MEMBERS_MAX = 600;
function psMemberDeals_(items, cache, now, deals) {
  const out = [], seen = Object.create(null), keys = Object.create(null);
  (deals || []).forEach(g => { keys[g.productId] = g.key; });   // (a deal's own key: psUniqueKeys_)
  items.forEach((p, i) => {
    if (!p || !p.id || seen[p.id] || !psIsGame_(p.storeDisplayClassification)) return;
    seen[p.id] = true;
    const m = psMemberPrice_(p);
    if (!m || out.length >= PS_MEMBERS_MAX) return;
    const d = cache.details[p.id], o = cache.offers[p.id];
    out.push({
      productId: p.id, key: keys[p.id] || psDealKey_(p), rank: i + 1, title: psName_(p.name), publisher: (d && d.pub) || null,
      kind: p.localizedStoreDisplayClassification || "", platforms: p.platforms || [],
      msrp: m.base, price: m.member, pub: m.pub, currency: "USD", image: psImage_(p.media), sq: psSquare_(p.media),
      url: PS_STORE + "product/" + p.id, genres: (d && d.gen) || [], released: (d && d.rel) || null,
      // (the sale's end: the members' price ends with it)
      saleEnds: o && o.end > now && o.price === m.pub ? new Date(o.end).toISOString() : null
    });
  });
  saveJsonToDrive_({ updatedAt: new Date().toISOString(), sub: "psplus", games: out }, "ps_members.json", "PS_MEMBERS_FILE_ID");
  Logger.log("PlayStation member deals: " + out.length + " games");
}

// ---------- Publishers, filled in between daily runs ----------
// The store lists don't include publishers, so each game is looked up once (metGetProductById) and kept in
// ps_cache.json. The daily run only has time for part of them, so this runs every 4 hours (createPsPublisherTrigger):
// games on sale first, then the rest of the catalog by popularity. It also writes the publishers into
// ps_sales.json and ps_catalog.json right away. Once every game has one, a run makes no requests at all.
const PS_FILL_MAX = 3000;  // publisher lookups per run
// ps_cache.json without the descriptions, which go in ps_desc.json ({product id: text}): they'd make the cache file,
// read by every PlayStation run, several times bigger. A cache read with only some descriptions (an older file) adds
// them to the saved ones.
function psSaveCache_(cache) {
  const desc = cache.desc;
  delete cache.desc;
  if (desc && Object.keys(desc).length) saveJsonToDrive_(cache.descFull ? desc : Object.assign(psReadJson_("PS_DESC_FILE_ID", {}), desc), "ps_desc.json", "PS_DESC_FILE_ID");
  saveJsonToDrive_(cache, "ps_cache.json", "PS_CACHE_FILE_ID");
  if (desc) cache.desc = desc;
}

function psFillPublishers() {
  const startTime = Date.now(), props = PropertiesService.getScriptProperties();
  const busy = Number(props.getProperty("PS_BUSY")) || 0;
  if (busy && startTime - busy < 15 * 60 * 1000) { Logger.log("The daily PlayStation export is running, trying next time."); return; }

  const cache = psReadJson_("PS_CACHE_FILE_ID", null);
  const sales = psReadJson_("PS_JSON_FILE_ID", null);
  const cat = psReadJson_("PS_CATALOG_FILE_ID", null);
  if (!cache || !sales) { Logger.log("Run exportPlayStation first."); return; }
  cache.details = cache.details || {};
  // the descriptions found so far (their own file, see psSaveCache_), to add to
  cache.desc = Object.assign(psReadJson_("PS_DESC_FILE_ID", {}), cache.desc || {});
  Object.defineProperty(cache, "descFull", { value: true });

  // 1. Store ratings of the home page's games, written straight into ps_home.json
  const home = psReadJson_("PS_HOME_FILE_ID", null);
  if (home && home.sections) {
    const rows = ["popular", "bestselling", "newest", "ending"].map(k => home.sections[k] || []);
    const key = e => e.pid || e.id;   // product id (rows of whole games carry it as pid)
    // the home rows first, then the games on sale from most to least popular (the spotlight and
    // big-discounts pools come from these; well-known games are near the top)
    // then the rest of the full game list by popularity, for their descriptions (game pages)
    const ids = [].concat.apply([], rows.map(r => r.map(key)))
      .concat((sales.games || []).slice().sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9)).map(g => g.productId))   // every game on sale
      .concat(((cat && cat.games) || []).filter(r => r[13]).sort((a, b) => (Number(a[7]) || 1e9) - (Number(b[7]) || 1e9)).map(r => r[13]));
    const allow = Math.min(PS_STAR_MAX, fetchBudget_(0));
    const got = allow ? psStarRatings_(ids, cache, startTime + 15 * 60 * 1000, allow) : false;
    if (!allow) console.log("Store ratings: today's request budget is used up, trying again next run");
    let n = 0;
    Object.keys(home.sections).forEach(k => Array.isArray(home.sections[k]) && home.sections[k].forEach(e => {
      const st = cache.stars && cache.stars[key(e)];
      if (st && (e.rc !== st[1] || e.ra !== st[0])) { e.ra = st[0]; e.rc = st[1]; n++; }
    }));
    if (n && !(Number(props.getProperty("PS_BUSY")) > startTime)) saveJsonToDrive_(home, "ps_home.json", "PS_HOME_FILE_ID");
    Logger.log("Store ratings: " + n + " home page games updated" + (got ? "" : " (nothing new to look up)"));
    // every rating found so far, for the site: {product id: [average, count]} (doGet &file=ratings&platform=ps)
    const ratings = {};
    Object.keys(cache.stars || {}).forEach(id => { const st = cache.stars[id]; if (st[1] > 0) ratings[id] = [st[0], st[1]]; });
    saveJsonToDrive_(ratings, "ps_ratings.json", "PS_RATINGS_FILE_ID");
    console.log("Ratings file: " + Object.keys(ratings).length + " games");
  }

  // 2. Publishers
  const saleIds = (sales.games || []).slice().sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9)).map(g => g.productId);
  const catIds = ((cat && cat.games) || []).map(r => r[13]);
  const need = Array.from(new Set(saleIds.concat(catIds))).filter(id => id && !cache.details[id]);
  Logger.log("Games without a publisher yet: " + need.length);
  if (!need.length) { psSaveCache_(cache); return; }

  const allow = Math.min(PS_FILL_MAX, fetchBudget_(0));
  if (!allow) { console.log("Publishers: today's request budget is used up, trying again next run"); psSaveCache_(cache); return; }
  fetchBudget_(Math.min(allow, need.length));
  // stops at 3¼ minutes: saving the files afterwards takes a while, and Apps Script ends a run at 6 minutes
  const found = psLookup_("metGetProductById", need.slice(0, allow), startTime + 30 * 60 * 1000);
  Object.keys(found).forEach(id => {
    const d = found[id];
    cache.details[id] = {
      pub: d.publisherName || "", rel: d.releaseDate || "", con: (d.concept && d.concept.id) || "",
      gen: (d.combinedLocalizedGenres || (d.concept && d.concept.combinedLocalizedGenres) || []).map(x => x.value).filter((x, i, a) => x && a.indexOf(x) === i)
    };
  });
  // the daily export may have started meanwhile: it would overwrite these files anyway
  const b = Number(props.getProperty("PS_BUSY")) || 0;
  if (b > startTime) { Logger.log("The daily export started meanwhile, not saving."); return; }
  psSaveCache_(cache);

  let nSale = 0, nCat = 0;
  (sales.games || []).forEach(g => {
    const d = cache.details[g.productId];
    if (!d || g.publisher) return;
    g.publisher = d.pub; g.released = d.rel || null; g.releaseDate = d.rel || null; g.genres = Array.from(new Set(d.gen || []));
    nSale++;
  });
  if (nSale) saveJsonToDrive_(sales, "ps_sales.json", "PS_JSON_FILE_ID");
  if (cat) {
    (cat.games || []).forEach(r => { const d = cache.details[r[13]]; if (d && d.pub && !r[2]) { r[2] = d.pub; nCat++; } });
    if (nCat) saveJsonToDrive_(cat, "ps_catalog.json", "PS_CATALOG_FILE_ID");
  }
  Logger.log("Looked up " + Object.keys(found).length + " games. Publishers added: " + nSale + " on sale, " + nCat + " in the catalog. " +
             Math.max(0, need.length - Object.keys(found).length) + " still to go.");
}

// Star ratings (average out of 5 and number of ratings) from the games' store pages, which include them.
// Kept in ps_cache.json under "stars" ({id: [average, count, day looked up]}) and looked up again after 14 days.
// The page's description is kept too, under "desc" ({id: text}), for the game pages.
// At most PS_STAR_MAX pages per run (each is about 1 MB), until `until`. Returns true if anything new was found.
// Kept gentle: many full store pages in a short time can get Apps Script's requests to Sony slowed down or
// stalled for a while (an export started right after a big batch hung on its first request).
const PS_STAR_MAX = 1000;
const PS_STAR_HEADERS = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36" };
const PS_DESC_RE = /"__typename":"Description","type":"LONG","value":("(?:[^"\\]|\\.)*")/;   // the store page's long description
const PS_STAR_RE = /"starRating":\{"__typename":"StarRating","averageRating":([\d.]+),"totalRatingsCount":(\d+)\}/;
// One game's store rating [average, count] for the pop-up (null if the page can't be read)
function psStarRating_(productId) {
  try {
    const r = UrlFetchApp.fetch(PS_STORE + (/^\d+$/.test(productId) ? "concept/" : "product/") + productId, { headers: PS_STAR_HEADERS, muteHttpExceptions: true });
    const m = r.getResponseCode() === 200 && PS_STAR_RE.exec(r.getContentText());
    return m ? [Number(m[1]), Number(m[2])] : null;
  } catch (e) { return null; }
}
function psStarRatings_(ids, cache, until, max) {
  cache.stars = cache.stars || {};
  const today = psDay_(Date.now()), old = psDay_(Date.now() - 14 * 864e5);
  cache.desc = cache.desc || {};
  // not looked up in 14 days, or never with its description (pages read before descriptions were kept)
  const need = Array.from(new Set(ids)).filter(id => id && (!cache.stars[id] || cache.stars[id][2] < old || !(id in cache.desc))).slice(0, max || PS_STAR_MAX);
  if (!need.length) return false;
  if (max) fetchBudget_(need.length);   // background run: counts toward the daily budget
  const headers = PS_STAR_HEADERS, re = PS_STAR_RE;
  let found = 0;
  for (let i = 0; i < need.length && Date.now() < until; i += 8) {
    if (i) Utilities.sleep(1000);
    const chunk = need.slice(i, i + 8);
    let res = [];
    try { res = UrlFetchApp.fetchAll(chunk.map(id => ({ url: PS_STORE + "product/" + id, headers: headers, muteHttpExceptions: true }))); }
    catch (e) { Logger.log("PlayStation ratings batch error: " + e.message); if (quotaHit_(e)) { console.log("Google's daily request limit reached, stopping"); break; } }
    chunk.forEach((id, k) => {
      const r = res[k];
      if (!r || r.getResponseCode() !== 200) return;
      const page = r.getContentText(), m = re.exec(page);
      cache.stars[id] = m ? [Number(m[1]), Number(m[2]), today] : [0, 0, today];   // no rating yet counts as 0
      // the game's description from the same page, for its game page (descText_ in exportXboxCatalog.gs)
      const dm = PS_DESC_RE.exec(page);
      let d = "";   // "" = the page has none (not asked again until the rating is)
      if (dm) { try { d = descText_(null, JSON.parse(dm[1])) || ""; } catch (e) {} }
      cache.desc[id] = d;
      found++;
    });
  }
  Logger.log("PlayStation star ratings looked up: " + found + " of " + need.length + " needed");
  return found > 0;
}

// Same idea as the Xbox history: price changes per game. Games that left the sale list go back to full price.
function psUpdateHistory_(games, onSale, offers) {
  const today = psDay_(Date.now());
  const data = psReadJson_("PS_HISTORY_FILE_ID", null) || { since: today, h: {}, b: {} };
  data.b = data.b || {};
  const firstRun = data.since === today && !Object.keys(data.h).length;
  games.forEach(g => {
    const list = data.h[g.productId] || (data.h[g.productId] = []);
    // a game seen on sale for the first time (after the first run) was at full price until now
    if (!list.length && !firstRun) list.push([today, g.msrp]);
    const last = list[list.length - 1];
    if (!last || !samePrice_(last[1], g.price)) list.push([today, g.price]);   // samePrice_: exportXboxCatalog.gs
    data.b[g.productId] = g.msrp;
  });
  data.c = data.c || {};
  Object.keys(data.h).forEach(id => {
    if (onSale[id] || data.c[id]) return;   // (whole games from the full list: psConceptHistory_ keeps their price)
    const list = data.h[id], last = list[list.length - 1], base = data.b[id];
    // (not when its sale is known to go on at this price: the store's deal list, read page by page while it reorders,
    // sometimes misses a deal for one run, and its history showed the sale ending and starting again the next day)
    const o = offers && offers[id];
    if (o && o.end > Date.now() && last && samePrice_(last[1], o.price)) return;
    if (base && last && last[1] < base - 0.02) list.push([today, base]);   // sale over: back to full price
  });
  data.updated = today;
  const scores = psReadJson_("PS_SCORES_FILE_ID", {}), stars = psReadJson_("PS_RATINGS_FILE_ID", {});
  games.forEach(g => {
    const list = data.h[g.productId] || [], n = list.length;
    g.newSale = n >= 2 && list[n - 1][1] < list[n - 2][1] - 0.02 ? list[n - 1][0] : 0;
    const st = stars[g.productId], d = dealScore_(g, list, st && st[1] ? st : null, mcNum_(scores[g.productId]), "ps");
    g.atLow = !!(d && d.ever);   // a new low (as on Xbox: the first time it's this cheap)
    g.dealScore = d && d.score ? d.score : undefined;   // (none for games with too few ratings: POP_RATINGS in xbox.gs)
    g.lowEver = d ? d.low : undefined;
    // its store ratings and Metascore, for the site's deal pages (as on Xbox)
    g.rc = st && st[1] ? Number(st[1]) || undefined : undefined;
    g.mc = mcNum_(scores[g.productId]) || undefined;
  });
  saveJsonToDrive_(data, "ps_history.json", "PS_HISTORY_FILE_ID");
  Logger.log("PlayStation history: " + Object.keys(data.h).length + " games tracked since " + data.since +
             ", " + games.filter(g => g.atLow).length + " at a new low, " + games.filter(g => g.dealScore >= 80).length + " deals scored 80+");
}

// Every game of the full list (concepts, on sale or not): its price whenever it changes, like the deals above.
// rows: ps_catalog.json rows [id, title, publisher, price, regular price, …]. Marked in data.c.
function psConceptHistory_(rows) {
  const today = psDay_(Date.now());
  const data = psReadJson_("PS_HISTORY_FILE_ID", null);
  if (!data || !data.h) return;
  data.b = data.b || {}; data.c = data.c || {};
  let n = 0;
  rows.forEach(r => {
    const id = String(r[0]), price = Number(r[3]), base = Number(r[4]) || price;
    if (!id || !(price >= 0)) return;
    const list = data.h[id] || (data.h[id] = []), last = list[list.length - 1];
    if (!last || !samePrice_(last[1], price)) { list.push([today, price]); n++; }
    data.b[id] = base; data.c[id] = 1;
  });
  saveJsonToDrive_(data, "ps_history.json", "PS_HISTORY_FILE_ID");
  Logger.log("PlayStation history: " + rows.length + " whole games tracked (" + n + " price changes today)");
}

// Home rows in the same shape as xbox_home.json. Cards carry their own store `url`.
// A store page's release date is its game's (the standard FULL_GAME product's), not the date of the product the store
// lists first: Attack on Titan 3's page lists its Digital Deluxe Edition first, out 3 days early (Dec 7; the game Dec 10).
// The page's own list (metGetPricingDataByConceptId) has each product's kind and date. Looked up once a day for the
// pages with several products out within about a month of today (the home page's upcoming and recent rows), kept in
// cache.crel {store page id: [date, day looked up]}.
function psConceptReleases_(concepts, cache, deadline) {
  const crel = cache.crel = cache.crel || {}, now = Date.now(), today = psDay_(now), MONTH = 35 * 864e5;
  Object.keys(crel).forEach(id => { const t = Date.parse(crel[id][0]); if (!(t > now - 2 * MONTH)) delete crel[id]; });
  const first = c => { const id = c.products && c.products[0] && c.products[0].id, d = id && cache.details[id]; return (d && Date.parse(d.rel)) || 0; };
  const need = concepts.filter(c => c && c.id && psConceptIds_(c).length > 1 && Math.abs(first(c) - now) < MONTH &&
    !(crel[c.id] && crel[c.id][1] === today)).map(c => String(c.id)).filter((id, i, a) => a.indexOf(id) === i);
  let found = 0;
  for (let i = 0; i < need.length && Date.now() < deadline; i += 40) {
    const chunk = need.slice(i, i + 40);
    let res = [];
    try { res = UrlFetchApp.fetchAll(chunk.map(id => psRequest_("metGetPricingDataByConceptId", { conceptId: id }, "en-US"))); }
    catch (e) { Logger.log("PlayStation release dates: " + e.message); break; }
    chunk.forEach((id, k) => {
      const d = psData_(res[k], "store page " + id);
      const prods = ((((d || {}).conceptRetrieve || {}).selectableProducts || {}).purchasableProducts) || [];
      // (the earliest full game: the PS4 version of a cross-gen game can come out before the PS5 one)
      const t = prods.filter(p => p && p.storeDisplayClassification === "FULL_GAME" && !PS_DEMO.test(p.name || "") && Date.parse(p.releaseDate))
        .map(p => p.releaseDate).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
      if (t) { crel[id] = [t, today]; found++; }
    });
  }
  Logger.log("PlayStation release dates of store pages: " + found + " of " + need.length + " looked up");
}

function psBuildHome_(games, bestselling, trending, byRelease, cache, trials, trendMore) {
  const now = Date.now(), N = 15;
  const byId = {};
  games.forEach(g => { byId[g.productId] = g; });

  // Store ratings, looked up by psFillPublishers (it has the time; this run doesn't)
  const star = id => (cache.stars && cache.stars[id]) || null;

  const SC = psReadJson_("PS_SCORES_FILE_ID", {});   // Metascores, for the home page's "best reviewed" picks
  const fromGame = g => ({
    mc: mcNum_(SC[g.productId]) || undefined,
    id: g.productId, key: g.key, title: g.title, publisher: g.publisher || "", image: g.image, sq: (PS_ART[g.productId] || {}).sq || null, wide: (PS_ART[g.productId] || {}).wide || null,
    price: g.price, msrp: g.msrp, currency: g.currency, date: g.saleEnds || null,
    ra: star(g.productId) ? star(g.productId)[0] : null, rc: star(g.productId) ? star(g.productId)[1] : 0,
    gp: g.subs.indexOf("psplus") >= 0, xs: g.subs.filter(s => s !== "psplus"), low: !!g.atLow, ends: g.saleEnds || null, pc: false, tiers: g.tiers, release: null,
    genres: g.genres || [], f2p: false, url: g.url, platforms: g.platforms
  });
  const fromConcept = c => {
    const pid = c.products && c.products[0] && c.products[0].id;
    const d = (pid && cache.details[pid]) || {};
    const cp = psConceptPrice_(c, cache), price = cp.price, base = cp.base;
    const rel = (cache.crel && cache.crel[c.id] && cache.crel[c.id][0]) || d.rel || null, tiers = psFixTrial_(psTiers_(c.price, psConceptIds_(c)), c.id, trials || {}), subs = psSubs_(tiers);
    const fa = cp.title && pid ? psFranchiseArt_([pid])[pid] : null;   // a franchise page: its game's own art
    return {
      id: String(c.id), pid: pid || "", title: psName_(cp.title || c.name), publisher: d.pub || "",
      image: (fa && fa.image) || psImage_(c.media), sq: (fa && fa.sq) || psSquare_(c.media), wide: fa ? null : psWide_(c.media),
      price: price || 0, msrp: base || price || 0, currency: "USD", date: rel,
      ra: star(pid) ? star(pid)[0] : null, rc: star(pid) ? star(pid)[1] : 0,
      gp: subs.indexOf("psplus") >= 0, xs: subs.filter(s => s !== "psplus"), low: false, ends: null, pc: false, tiers: tiers,
      release: rel && Date.parse(rel) > now ? rel : null, genres: Array.from(new Set(d.gen || [])),
      f2p: !!(c.price && c.price.isFree), url: PS_STORE + "concept/" + c.id, time: Date.parse(rel) || 0
    };
  };
  const ok = e => e.title && e.image;
  const clean = e => { delete e.time; return e; };

  // Well-known games on sale, by number of store ratings, one per game (the home page picks 7 at random
  // each day from spotPool and hotPool; the rules are in exportXboxCatalog.gs: SPOT_TOP, hotPool_ and SEE_ALL_RATINGS)
  const rated = [], seenTitle = Object.create(null);
  games.filter(g => star(g.productId) && star(g.productId)[1] > 0 && g.image)
    .sort((a, b) => star(b.productId)[1] - star(a.productId)[1]).forEach(g => {
      // editions with different names ("… Messi Edition" / "… Lamine Yamal Edition") share the game's ratings:
      // the same large number of ratings is the same game
      const t = editionKey_(g.title), r = star(g.productId)[1] >= 1000 ? "rc:" + star(g.productId)[1] : null;
      if (seenTitle[t] || (r && seenTitle[r])) return;
      seenTitle[t] = true; if (r) seenTitle[r] = true; rated.push(g);
    });
  const spotPool = rated.map(fromGame).filter(ok).slice(0, SPOT_TOP);   // see SPOT_TOP in exportXboxCatalog.gs
  const hotPool = hotPool_(rated.map(fromGame).filter(ok), bigOff_, "ps");   // see hotPool_ in exportXboxCatalog.gs
  const popIds = rated.filter(g => star(g.productId)[1] >= SEE_ALL_RATINGS).map(g => g.productId);

  // Most wishlisted: how many of this site's accounts wishlisted each PlayStation game
  const wc = wishCounts_(), cat = psReadJson_("PS_CATALOG_FILE_ID", { games: [] }), catBy = {};
  (cat.games || []).forEach(r => { catBy[r[0]] = r; });
  const fromRow = r => ({ id: r[0], pid: r[13] || "", title: r[1], publisher: r[2] || "", image: r[6], price: r[3], msrp: r[4], currency: "USD",
    date: null, gp: /psplus/.test(r[8] || ""), xs: String(r[8] || "").split(",").filter(x => x && x !== "psplus"), low: false, ends: null, pc: false,
    tiers: r[11] ? String(r[11]).split(",") : [], release: null, genres: [], f2p: false, url: r[12] });
  const wished = Object.keys(wc).filter(id => !/^[A-Z0-9]{12}$/i.test(id)).sort((a, b) => wc[b] - wc[a])
    .map(id => { const e = byId[id] ? fromGame(byId[id]) : catBy[id] ? fromRow(catBy[id]) : null; return e && Object.assign(e, { wc: wc[id] }); })
    .filter(e => e && ok(e)).slice(0, N);

  const weekAgo = psDay_(now - 7 * 864e5);
  const released = byRelease.map(fromConcept).filter(ok);
  // Trending deals: the most downloaded games (past 30 days) that are on sale, one per game
  const trendSeen = Object.create(null), trendsale = [];
  (trendMore || trending).forEach(c => {
    const g = (c.products || []).map(p => byId[p.id]).find(g => g && g.msrp > g.price);
    if (!g || trendsale.length >= N) return;
    const t = editionKey_(g.title);
    if (trendSeen[t]) return;
    trendSeen[t] = true;
    const e = fromGame(g);
    if (ok(e)) trendsale.push(e);
  });
  // each product's place among the most downloaded games (past 30 days), 1 = most downloaded
  const dlRank = Object.create(null);
  (trendMore || trending).forEach((c, i) => (c.products || []).forEach(p => { if (p.id && !dlRank[p.id]) dlRank[p.id] = i + 1; }));
  // Top Metacritic deals (topMetaSale_ in xbox.gs)
  const metasale = topMetaSale_(games, psReadJson_("PS_SCORES_FILE_ID", {}), g => g.productId, g => (star(g.productId) || [0, 0])[1], fromGame, ok, N);
  const sections = {
    spotPool: spotPool, spotV: 2,   // spotV 2: the SPOT_TOP most-rated games on sale
    hotPool: hotPool, hotV: 3,   // hotV 3: hotPool_ (most rated, 60%+ off, HOT_MIN_RATINGS)
    popIds: popIds,
    wished: wished,
    trendsale: trendsale, metasale: metasale,
    popular: trending.map(fromConcept).filter(ok).filter(e => e.price > 0 && !e.f2p).slice(0, N).map(clean),   // paid games only
    bestselling: bestselling.map(fromConcept).filter(ok).filter(e => e.price > 0).slice(0, N).map(clean),
    under1: bargains_(games, 1, fromGame, ok), under5: bargains_(games, 5, fromGame, ok), under10: bargains_(games, 10, fromGame, ok),
    // Newest discounts (NEWEST_MIN_RATINGS in exportXboxCatalog.gs)
    newest: games.filter(g => g.newSale && star(g.productId) && star(g.productId)[1] >= NEWEST_MIN_RATINGS)
      .sort((a, b) => b.newSale - a.newSale || star(b.productId)[1] - star(a.productId)[1]).slice(0, 60).map(fromGame).filter(ok),
    ending: endingSoon_(games, now, fromGame, ok, g => (star(g.productId) || [0, 0])[1]),
    upcoming: released.filter(e => e.time > now && e.time < now + 31 * 864e5).sort((a, b) => a.time - b.time).map(clean),
    recent: released.filter(e => e.time && e.time <= now && e.time > now - 7 * 864e5).sort((a, b) => b.time - a.time).map(clean),
    // Deals on recent releases (recentDeals_ in xbox.gs), most downloaded (past 30 days) first
    newrel: recentDeals_(games.filter(g => psIsGame_(g.kind)), g => Date.parse(g.released) || 0, g => (star(g.productId) || [0, 0])[1], fromGame, ok, N,
      g => dlRank[g.productId] || 0), newrelV: 2   // newrelV 2: most popular first, with pop
  };

  // Posters of the best-selling games on sale, one per game, for the deals bar
  const seenName = Object.create(null), bar = [];
  games.forEach(g => {
    const name = norm_(cleanTitle_(g.title).replace(/\b(ps4|ps5)\b/gi, ""));
    if (!g.image || seenName[name] || bar.length >= 14) return;
    seenName[name] = true;
    bar.push(g.image);
  });

  const file = saveJsonToDrive_(
    { updatedAt: new Date().toISOString(), platform: "ps", dealsCount: games.filter(g => psIsGame_(g.kind)).length, bar: bar, gp: null, sections: sections },
    "ps_home.json", "PS_HOME_FILE_ID");
  console.log("PlayStation home saved: " + Object.keys(sections).filter(k => Array.isArray(sections[k])).map(k => k + "=" + sections[k].length).join(", ") + " " + file.getUrl());
}

// Every game (concept) in the store, same row shape as xbox_catalog.json:
// [id, title, publisher, price, msrp, currency, image, rank, subs, pc, upcoming release, tiers, url, product id (for the gallery),
//  square art ("~" = PS_IMG_ROOT), 15, the game's editions (16), the edition its price is for (17)]
function psBuildCatalog_(games, max, trials, cache, t0) {
  const details = (cache && cache.details) || {};
  const all = psGrid_(PS_ALL_GAMES, { name: "sales30", isAscending: false }, max);
  if (!all.complete || !all.items.length) {
    Logger.log("PlayStation catalog incomplete (" + all.items.length + " games), keeping the previous one");
    return;
  }
  // each store page's game key (psRealGame_: a game with a store page of its own isn't taken from another page)
  PS_CONKEYS = new Map();
  all.items.forEach(c => { const k = c && c.id && psFullKey_(c.name); if (k && !PS_CONKEYS.has(k)) PS_CONKEYS.set(k, String(c.id)); });
  // cheapest edition for the most popular multi-edition games (the rest keep the store's price)
  if (cache) psEditionPrices_(all.items, cache, (t0 || Date.now()) + 8 * 60 * 1000, 5000);   // every game sold in several editions
  // store pages the rules would rename: the store's own word on which product is the game
  if (cache) psFullGames_(all.items.filter(c => c && c.id && c.price && psConceptIds_(c).length > 1 && norm_(psTitleOf_(c, cache)) !== norm_(psName_(c.name))), cache);
  const rows = [], franchise = [];   // [row index, product id] of franchise pages (psFranchiseArt_)
  const ps4 = {};   // main products named "… (PS4)" (psPs4Tag_)
  all.items.forEach((c, i) => {
    if (!c || !c.id || !c.price) return;
    const cp = psConceptPrice_(c, cache), price = cp.price, base = cp.base;
    if (price === null) return;   // not sold on its own (e.g. only in a bundle)
    const tiers = psFixTrial_(psTiers_(c.price, psConceptIds_(c)), c.id, trials || {});
    const pid = psSeveralMain_(cp, psMainProduct_(c, cache), cache) || "";
    if (cp.title && pid) franchise.push([rows.length, pid]);
    const p4 = !cp.title && psPs4Tag_(c, cache, pid);
    if (p4) ps4[pid] = 1;
    // a store page named after an edition ("Resident Evil 4 Gold Edition PS4 & PS5"): the game's own name
    const mn = !cp.title && pid && cache && cache.eprice && cache.eprice[pid] && cache.eprice[pid][3];
    const named = mn && PS_EDNAME.test(c.name || "") && !PS_EDNAME.test(mn) && psGameKey_(mn) === psGameKey_(c.name) ? String(mn).trim() : "";
    rows.push([String(c.id), psName_(cp.title || named || c.name) + (p4 ? " (PS4)" : ""), (details[pid] && details[pid].pub) || "", price, base === null ? price : base, "USD",
               psImage_(c.media), i + 1, psSubs_(tiers).join(","), 0, "", tiers.join(","), PS_STORE + "concept/" + c.id, pid,
               String(psSquare_(c.media) || "").replace(PS_IMG_ROOT, "~"), 0,
               psConceptIds_(c).length > 1 ? psConceptIds_(c).join(",") : "",   // 16: the game's editions (product ids)
               cp.pid || ""]);   // 17: the edition its price is for (the regions price the same one: jobs/ps-editions.js)
  });
  if (franchise.length) {
    const art = psFranchiseArt_(franchise.map(x => x[1]));
    franchise.forEach(([i, pid]) => { const a = art[pid]; if (!a) return; if (a.image) rows[i][6] = a.image; if (a.sq) rows[i][14] = String(a.sq).replace(PS_IMG_ROOT, "~"); });
    Logger.log("PlayStation franchise pages with their game's own art: " + Object.keys(art).length + " of " + franchise.length);
  }
  const file = saveJsonToDrive_({ updatedAt: new Date().toISOString(), platform: "ps", count: rows.length, games: rows },
                                "ps_catalog.json", "PS_CATALOG_FILE_ID");
  try { psConceptHistory_(rows); } catch (e) { Logger.log("PlayStation whole-game history failed: " + e.message); }
  try { psTagPs4Deals_(ps4); } catch (e) { Logger.log("PlayStation (PS4) names on the deals failed: " + e.message); }
  Logger.log("PlayStation catalog saved: " + rows.length + " games " + file.getUrl());
}

// ---------- Quick check (run by hand) ----------
// Reads one page of deals and one game's details and logs the results. Saves nothing.
function testPlayStation() {
  const d = psQuery_("categoryGridRetrieve", { id: PS_ALL_DEALS, pageArgs: { size: 5, offset: 0 }, sortBy: null, filterBy: [], facetOptions: [] });
  const g = d && d.categoryGridRetrieve;
  if (!g || !g.products || !g.products.length) { Logger.log("FAIL  deals list: nothing returned (see errors above)"); return; }
  const p = g.products[0];
  Logger.log("OK    deals list: " + g.pageInfo.totalCount + " on sale. First: " + p.name + " " + p.price.basePrice + " -> " + p.price.discountedPrice);
  const o = psOffer_((psQuery_("productRetrieveForCtasWithPrice", { productId: p.id }) || {}).productRetrieve);
  Logger.log((o ? "OK    " : "FAIL  ") + "sale details: " + JSON.stringify(o));
  const m = (psQuery_("metGetProductById", { productId: p.id }) || {}).productRetrieve;
  Logger.log((m && m.publisherName ? "OK    " : "FAIL  ") + "game details: " + (m ? m.publisherName + ", released " + m.releaseDate : "none"));
}

// ---------- Other regions ----------
// Each region gets a price file in the same shape as the Xbox ones (ps_prices_UK.json ... read with &platform=ps&file=prices&region=UK):
//   prices: { key: [price, msrp, rank, discount %, region product id or concept id] }   key = psDealKey_ or concept id
//   extra:  games on sale in that region but not in the US sale list
// Concepts from the region's top lists are included too, so the home page rows can be re-priced.
let PS_NAMES = {};   // a region's games by name (norm_ of cleanTitle_) -> concept id, best-selling first
// a region's games as its full game list shows them: {concept id: [regular price, [product ids]]} (run.js: a game whose
// editions changed is looked up again, jobs/ps-editions.js)
let PS_GRIDCON = {};
function exportPsRegion_(code, startTime) {
  const locale = psQueryLocale_(code);
  const deals = psGrid_(PS_ALL_DEALS, { name: "sales30", isAscending: false }, 20000, locale);
  if (!deals.complete || !deals.items.length) {
    Logger.log("PlayStation " + code + ": deals list incomplete, keeping the previous file");
    return false;
  }
  // a deal here is filed under the US deal's key when they're the same edition: by store code, else by title
  // (titles fail in stores without English names: Spanish, German, Ukrainian…)
  const usByCode = {}, usAll = new Set();
  (psReadJson_("PS_JSON_FILE_ID", { games: [] }).games || []).forEach(g => { if (g.key) usAll.add(g.key); const c = psCodeKey_(g.productId); if (c && g.key && !usByCode[c]) usByCode[c] = g.key; });
  const usLoose = psLooseMap_(usAll);
  const keyOf = p => { const k = psDealKey_(p), fk = psWholeNameKey_(p); return usByCode[psCodeKey_(p.id)] || (usAll.has(fk) ? fk : usAll.has(k) ? k : usLoose[psLooseKey_(k)]) || k; };
  const prices = {}, sale = [];
  const mem = {};   // PS Plus member deals, games only: {key: [members' price, regular price, everyone's price]} (psMemberDeals_)
  let rank = 0;
  deals.items.forEach(p => {
    if (!p || !p.id || !p.price) return;
    const key = keyOf(p);
    if (!mem[key] && psIsGame_(p.storeDisplayClassification)) { const m = psMemberPrice_(p); if (m) mem[key] = [m.member, m.base, m.pub]; }
    if (prices[key]) return;
    const base = psPrice_(p.price.basePrice), price = psPrice_(p.price.discountedPrice);
    if (base === null || price === null || !(price < base) || p.price.isTiedToSubscription || p.price.isExclusive) return;
    prices[key] = [price, base, ++rank, Math.round((1 - price / base) * 100), p.id];
    sale.push(p);
  });
  // every game (concept) of the region's store, with its price: game pages, the full game list and the comparisons.
  // Concept ids are the same in every region.
  const picks = [];   // games priced by an edition in the US (PS_EPICK): their editions here, looked up below
  PS_NAMES = {};
  PS_GRIDCON = {};
  [["sales30", 15000]].forEach(([sort, n]) => {
    psGrid_(PS_ALL_GAMES, { name: sort, isAscending: false }, n, locale).items.forEach(c => {
      if (c && c.id && c.price && !PS_GRIDCON[String(c.id)]) PS_GRIDCON[String(c.id)] = [psPrice_(c.price.basePrice), psConceptIds_(c)];
      if (!c || !c.id || !c.price || prices[String(c.id)]) return;
      const base = psPrice_(c.price.basePrice), price = psPrice_(c.price.discountedPrice) === null ? base : psPrice_(c.price.discountedPrice);   // ("Included" with PS Plus: its regular price)
      if (price === null) return;
      prices[String(c.id)] = [price, base === null ? price : base, 1e6, 0, String(c.id)];
      const nk = norm_(cleanTitle_(c.name || ""));
      if (nk && !PS_NAMES[nk]) PS_NAMES[nk] = String(c.id);
      if (PS_EPICK[String(c.id)] && psConceptIds_(c).length > 1) picks.push(c);
    });
  });
  if (picks.length) {
    // each edition's price in this store, then the same pick as the US (psConceptPrice_: the lowest regular price)
    const ids = Array.from(new Set([].concat(...picks.map(psConceptIds_)))).slice(0, 900);
    const found = psLookup_("productRetrieveForCtasWithPrice", ids, Date.now() + 120000, locale), today = psDay_(Date.now()), ep = {};
    Object.keys(found).forEach(id => { const o = psOfferText_(found[id]); ep[id] = o ? [o.price, o.base, today, String(found[id].name || "")] : [null, null, today, String(found[id].name || "")]; });
    let fixed = 0;
    picks.forEach(c => {
      const cp = psConceptPrice_(c, { eprice: ep }), k = String(c.id);
      if (cp.price === null || cp.price === undefined) return;
      if (cp.price !== prices[k][0] || cp.base !== prices[k][1]) fixed++;
      prices[k] = [cp.price, cp.base === null ? cp.price : cp.base, 1e6, 0, k];
    });
    Logger.log("PlayStation " + code + ": " + picks.length + " games priced by edition (" + fixed + " changed, " + Object.keys(found).length + " editions looked up)");
  }
  // Older games can have another concept id in this store than in the US one (Call of Duty: Modern Warfare Remastered):
  // the US full game list's games this store has under another id, matched by name, get that game's price
  let renamed = 0;
  (psReadJson_("PS_CATALOG_FILE_ID", { games: [] }).games || []).forEach(r => {
    const id = String(r[0] || ""), k = PS_NAMES[norm_(cleanTitle_(r[1] || ""))];
    if (!id || prices[id] || !k || k === id || !prices[k]) return;
    prices[id] = prices[k].slice();   // (its store page: this store's concept, prices[id][4])
    renamed++;
  });
  if (renamed) Logger.log("PlayStation " + code + ": " + renamed + " games found under another id");

  // currency: asked once from the first game's price details
  let currency = "";
  const first = sale[0] || deals.items[0];
  const o = first && psQuery_("productRetrieveForCtasWithPrice", { productId: first.id }, locale);
  const w = (o && o.productRetrieve && o.productRetrieve.webctas) || [];
  const pr = (w.find(x => x.price && x.price.currencyCode) || {}).price;
  currency = (pr && pr.currencyCode) || "";

  // games on sale here but not in the US sale list keep their own card details
  const us = {};
  (psReadJson_("PS_JSON_FILE_ID", { games: [] }).games || []).forEach(g => { if (g.key) us[g.key] = true; });
  const storeBase = "https://store.playstation.com/" + PS_REGIONS[code].toLowerCase() + "/product/";
  const extra = sale.filter(p => !us[keyOf(p)]).map(p => {
    const tiers = psTiers_(p.price, [p.id]).filter(t => t !== "pspremium");   // can't tell Premium catalog from a trial here
    // kind: in English, as the US list has it ("Full Game", "Add-On Pack"), so the site and the app can leave out the add-ons
    // (the localized name is in the region's language, and a title in Japanese gives no key to read it from)
    return { productId: p.id, key: keyOf(p), title: psName_(p.name), publisher: "", image: psImage_(p.media), pc: false,
             platforms: p.platforms || [], url: storeBase + p.id, subs: psSubs_(tiers), tiers: tiers, genres: [], kind: psKindName_(p.storeDisplayClassification) };
  });

  // the home page's count of deals in this store: games only, PS4 and PS5 versions of the same game once (as in the US)
  const dealsCount = new Set(sale.filter(p => psIsGame_(p.storeDisplayClassification)).map(p => psVersionKey_({ title: p.name, kind: p.storeDisplayClassification }))).size;
  const file = saveJsonToDrive_({ updatedAt: new Date().toISOString(), platform: "ps", region: code, locale: PS_REGIONS[code],
                                  currency: currency, dealsCount: dealsCount, prices: prices, extra: extra, mem: mem },
                                "ps_prices_" + code + ".json", "PS_PRICES_" + code + "_FILE_ID");
  Logger.log("PlayStation " + code + ": " + sale.length + " on sale (" + extra.length + " not on sale in the US), currency " +
             currency + ", " + Math.round((Date.now() - startTime) / 1000) + " s " + file.getUrl());
  return true;
}
function exportPsUK() { exportPsRegion_("UK", Date.now()); }   // for running one region by hand

// Updates the regions one after another, as many per run as fit, then schedules itself to continue.
function exportPsRegionsChain() {
  const start = Date.now();
  const props = PropertiesService.getScriptProperties();
  const queue = JSON.parse(props.getProperty("PS_REGION_QUEUE") || "[]");
  if (!queue.length) { psClearChain_(); return; }
  psScheduleChain_(8 * 60 * 1000);   // safety net in case this run is cut off
  let lastMs = Number(props.getProperty("PS_REGION_LAST_MS")) || 60000;
  while (queue.length) {
    const used = Date.now() - start;
    if (used > 5000 && used + lastMs * 1.3 > 330000) break;   // not enough time left for another region
    const code = queue[0], t0 = Date.now();
    let ok = false;
    try { ok = code === "CATALOG" ? psExportCatalog_() : exportPsRegion_(code, t0); } catch (e) { Logger.log("PlayStation " + code + " failed: " + e.message); }
    lastMs = Date.now() - t0;
    props.setProperty("PS_REGION_LAST_MS", String(lastMs));
    if (ok || used <= 5000) { queue.shift(); props.setProperty("PS_REGION_QUEUE", JSON.stringify(queue)); }
    else break;
  }
  if (queue.length) psScheduleChain_(1000);
  else { psClearChain_(); Logger.log("All PlayStation regions updated"); }
}
// The full US catalog (every game, for search), run by the chain right after the daily export
function psExportCatalog_() {
  const t0 = Date.now(), props = PropertiesService.getScriptProperties();
  props.setProperty("PS_BUSY", String(t0));   // psFillPublishers waits, so the two don't both save ps_cache.json
  try {
    const cache = psReadJson_("PS_CACHE_FILE_ID", { details: {} });
    psBuildCatalog_(null, 20000, psTrialIds_(), cache, t0);
    psSaveCache_(cache);
  } finally { props.deleteProperty("PS_BUSY"); }
  Logger.log("PlayStation catalog step took " + Math.round((Date.now() - t0) / 1000) + " s");
  return true;
}
function psScheduleChain_(ms) {
  psClearChain_();
  ScriptApp.newTrigger("exportPsRegionsChain").timeBased().after(ms).create();
}
function psClearChain_() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === "exportPsRegionsChain") ScriptApp.deleteTrigger(t);
  });
}

// Price of one PlayStation game in every region, in local currency and USD (the pop-up's "Compare regions").
// Regions only know the games on sale there and their top lists, so a game at full price elsewhere may be missing.
function psCompareJson_(id) {
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) return json_({ error: "bad id" });
  const usGames = psReadJson_("PS_JSON_FILE_ID", { games: [] }).games || [];
  const usSale = usGames.find(g => g.productId === id);
  const key = usSale ? (usSale.key || id) : id;   // a US deal's key, or a concept id
  const cache = CacheService.getScriptCache();
  const hit = cache.get("pc:" + key);
  if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);
  const rates = getRates_(), rows = [];
  const add = (region, currency, price, msrp) => rows.push({
    region: region, currency: currency, price: price, msrp: msrp,
    usd: rates[currency] ? Math.round(price / rates[currency] * 100) / 100 : null
  });
  // US: the sale list, else the full catalog (concepts)
  if (usSale) add("US", "USD", Number(usSale.price), Number(usSale.msrp));
  else {
    const r = (psReadJson_("PS_CATALOG_FILE_ID", { games: [] }).games || []).find(x => String(x[0]) === id);
    if (r) add("US", "USD", Number(r[3]), Number(r[4]));
  }
  Object.keys(PS_REGIONS).forEach(code => {
    const d = psReadJson_("PS_PRICES_" + code + "_FILE_ID", null);
    const p = d && d.prices && d.prices[key];
    if (p) add(code, d.currency || "", p[0], p[1]);
  });
  const text = JSON.stringify({ rows: rows });
  cache.put("pc:" + key, text, 3600);
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}
