// Xbox store data: the US export (sales, full game list, home page, price history, Game Pass) and the regions.
// Run by GitHub Actions (see .github/workflows/xbox.yml and run.js).
const RUN_LIMIT_MS = 40 * 60 * 1000;   // a run stops looking up more after this long

const JSON_FILE_NAME = "xbox_sales.json";
// Optional extra query params for the browse request (e.g. a sort order), like "&orderby=..."
const EXTRA_QUERY = "";

// ---------- Never replace good data with worse ----------
// A failed or partial lookup (a store, Metacritic, a page that didn't answer) must not wipe what the site shows.
// Every save goes through keepGoodData_ first:
//  - lists (deals, full game lists): a new list less than half the size of the saved one isn't saved
//  - lookup files (descriptions, release dates, ratings, genres, Metacritic scores): the new results are added to
//    the saved ones, so nothing is lost because a lookup failed this time
//  - game pages: a game keeps its saved description, scores, rating, genres, release date, art and price history
//    when the new data lacks them; a much smaller set of pages isn't saved
//  - home pages: a row that comes back empty keeps its saved games
// Returns the data to save (possibly completed), or null to keep the saved file as it is.
const KEEP_LISTS = /^(PS_)?(JSON|CATALOG)_FILE_ID$/;
const KEEP_MERGE = /^(XDESC|XRELEASE|XRATINGS|XGENRES|SCORES|PS_SCORES|PS_DESC|PS_RATINGS)_FILE_ID$/;
const KEEP_SHARDS = /^(PS_)?SHARD_\d+_FILE_ID$/;
const KEEP_HOME = /^(PS_)?HOME_FILE_ID$/;
const KEEP_GAME_FIELDS = ["d", "mc", "ra", "g", "r", "q", "i", "h", "p", "u"];   // (ed, rl: rebuilt every run)
function keepGoodData_(data, propKey) {
  if (!data || typeof data !== "object") return data;
  const kind = KEEP_LISTS.test(propKey) ? "list" : KEEP_MERGE.test(propKey) ? "merge" : KEEP_SHARDS.test(propKey) ? "shard" : KEEP_HOME.test(propKey) ? "home" : "";
  if (!kind) return data;
  const old = psReadJson_(propKey, null);
  if (!old || typeof old !== "object") return data;
  const empty = v => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
  if (kind === "list") {
    // (deal lists: only the saved deals still on sale count, so a big sale ending isn't taken for a broken run)
    const now = Date.now(), live = g => !(g && g.saleEnds && Date.parse(g.saleEnds) <= now);
    const n = (data.games || []).length, o = (old.games || []).filter(live).length;
    if (o > 100 && n < o * 0.5) { Logger.log(propKey + ": " + n + " games instead of " + o + ", keeping the saved file"); return null; }
    return data;
  }
  if (kind === "merge") return Object.assign({}, old, data);
  if (kind === "home") {
    const os = old.sections || {}, ds = data.sections = data.sections || {};
    Object.keys(os).forEach(k => { if (Array.isArray(os[k]) && os[k].length && empty(ds[k])) ds[k] = os[k]; });
    return data;
  }
  // game pages
  const og = old.games || {}, ng = data.games || {}, on = Object.keys(og).length, nn = Object.keys(ng).length;
  if (on > 50 && nn < on * 0.7) { Logger.log(propKey + ": " + nn + " games instead of " + on + ", keeping the saved file"); return null; }
  Object.keys(ng).forEach(id => {
    const o = og[id], g = ng[id], nomc = g && g.nomc;
    if (g) delete g.nomc;
    if (!o || !g || g.a) return;
    // (nomc: the page's Metascore was found wrong this run, gamepages.gs: not the saved one either)
    KEEP_GAME_FIELDS.forEach(f => { if (empty(g[f]) && !empty(o[f]) && !(f === "mc" && nomc)) g[f] = o[f]; });
  });
  return data;
}

// Overwrites the same Drive file every time (no duplicates).
function saveJsonToDrive_(data, name, propKey) {
  name = name || JSON_FILE_NAME;
  propKey = propKey || "JSON_FILE_ID";
  data = keepGoodData_(data, propKey);
  if (data === null) {   // keep the saved file
    const kept = PropertiesService.getScriptProperties().getProperty(propKey);
    return DriveApp.getFileById(kept);
  }
  if ((propKey === "JSON_FILE_ID" || propKey === "PS_JSON_FILE_ID") && data && data.games) saveOnSale_(data.games, propKey === "PS_JSON_FILE_ID");
  const props = PropertiesService.getScriptProperties();
  const content = JSON.stringify(data);
  const id = props.getProperty(propKey);

  if (id) {
    try {
      const existing = DriveApp.getFileById(id);
      if (!existing.isTrashed()) {
        existing.setContent(content);
        return existing;
      }
    } catch (e) {
      Logger.log("Saved file not found, creating a new one: " + e.message);
    }
  }

  const file = DriveApp.createFile(name, content, "application/json");
  props.setProperty(propKey, file.getId());
  return file;
}

// A small file with every game on sale and when its sale ends ({id: end time in ms, 0 when unknown}),
// saved with each deals file. Every page loads it for the wishlist button's on-sale count.
// With it, their US prices ({ID in capitals: [price, regular price, end in ms or 0]}): the site's home page reads it, only for a
// store the visitor's wishlist has games of, for its "On sale from your wishlist" row (gtracker home.js loadWish).
function saveOnSale_(games, ps) {
  const sale = {}, pr = {};
  games.forEach(g => { if (g.productId && Number(g.price) < Number(g.msrp)) {
    sale[g.productId] = Date.parse(g.saleEnds) || 0;
    pr[String(g.productId).toUpperCase()] = [Number(g.price), Number(g.msrp), sale[g.productId]];
  } });
  saveJsonToDrive_({ updatedAt: new Date().toISOString(), sale: sale }, ps ? "ps_onsale.json" : "xbox_onsale.json", (ps ? "PS_" : "") + "ONSALE_FILE_ID");
  saveJsonToDrive_({ updatedAt: new Date().toISOString(), pr: pr }, ps ? "ps_saleprices.json" : "xbox_saleprices.json", (ps ? "PS_" : "") + "SALEPRICES_FILE_ID");
}

// Fetches one page with retries. Returns parsed JSON, or null if all attempts fail.
function fetchPage_(url, headers) {
  const maxAttempts = 5;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = UrlFetchApp.fetch(url, {
        headers: headers,
        muteHttpExceptions: true
      });
      const code = response.getResponseCode();
      const text = response.getContentText();

      if (code === 200 && text) {
        return JSON.parse(text);
      }
      Logger.log(
        "Attempt " + attempt + " failed: HTTP " + code +
        ", body length " + text.length
      );
    } catch (e) {
      Logger.log("Attempt " + attempt + " error: " + e.message);
    }
    Utilities.sleep(2000 * attempt); // back off: 2s, 4s, 6s...
  }
  return null;
}

function exportUS_() {
  const startTime = Date.now();
  const maxRuntimeMs = RUN_LIMIT_MS;
  const batchSize = 8;                // pages fetched in parallel

  const baseUrl =
    "https://emerald.xboxservices.com/xboxcomfd/browse?locale=en-US" + EXTRA_QUERY;
  const headers = {
    "MS-CV": "test",
    "Accept": "application/json"
  };
  const pageSize = 500; // the server actually returns ~50 per page
  const games = [];
  const seen = new Set(); // skip products repeated across pages
  const dated = [];       // [id, release time] for recent and upcoming games
  const pcIds = new Set(); // games that are PC only
  const upc = {};          // id -> release date, for games that are not out yet
  let rankCounter = 0;    // position in the store's own listing order
  const catalog = []; // every game: [id, title, publisher, price, msrp, currency, image, subs]
  const failedPages = [];
  let page = 1;
  let totalScanned = 0;
  let consecutiveFailures = 0;
  let done = false;
  let reachedEnd = false;

  while (!done) {
    if (Date.now() - startTime > maxRuntimeMs) {
      Logger.log(
        "WARNING: time limit reached before the end of the catalog " +
        "(next page would have been " + page + ")."
      );
      break;
    }

    const pageNumbers = [];
    const requests = [];
    for (let i = 0; i < batchSize; i++) {
      pageNumbers.push(page + i);
      requests.push({
        url:
          baseUrl +
          "&pageNumber=" + (page + i) +
          "&resultsPerPage=" + pageSize,
        headers: headers,
        muteHttpExceptions: true
      });
    }

    Logger.log(
      "Fetching pages " + pageNumbers[0] + "-" + pageNumbers[batchSize - 1]
    );

    let responses = [];
    try {
      responses = UrlFetchApp.fetchAll(requests);
    } catch (e) {
      Logger.log("Batch error: " + e.message);
    }

    for (let i = 0; i < batchSize; i++) {
      let json = null;
      const res = responses[i];

      if (res) {
        const text = res.getContentText();
        if (res.getResponseCode() === 200 && text) {
          try {
            json = JSON.parse(text);
          } catch (e) {}
        }
      }

      // Retry a failed page on its own, with backoff
      if (json === null) {
        json = fetchPage_(requests[i].url, headers);
      }

      if (json === null) {
        failedPages.push(pageNumbers[i]);
        consecutiveFailures++;
        Logger.log("Giving up on page " + pageNumbers[i]);

        if (consecutiveFailures >= 3) {
          Logger.log("3 failed pages in a row, stopping early");
          done = true;
          break;
        }
        continue;
      }
      consecutiveFailures = 0;

      const products = json.productSummaries || [];

      // Empty page = end of the catalog
      if (products.length === 0) {
        reachedEnd = true;
        done = true;
        break;
      }

      products.forEach(product => {
        if (product.productId) {
          if (seen.has(product.productId)) return;
          seen.add(product.productId);
        }
        const rank = ++rankCounter;
        const rel = Date.parse(realDate_(product.releaseDate));
        if (product.productId && rel > Date.now() - 7 * 864e5 && rel < Date.now() + 32 * 864e5) dated.push([product.productId, rel]);
        if (product.productId && rel > Date.now() - 14 * 864e5) upc[product.productId] = new Date(rel).toISOString().slice(0, 10);
        const purchase = product.specificPrices?.purchaseable?.[0];
        const msrp = Number(purchase?.msrp) || 0;
        const price = Number(purchase?.listPrice) || 0;
        const discount = Number(purchase?.discountPercentage) || 0;

        if (product.productId && pcOnly_(product)) pcIds.add(product.productId);
        if (product.productId && product.ratingCount) RATINGS[String(product.productId).toUpperCase()] = [product.averageRating || 0, product.ratingCount];
        if (product.productId && product.categories && product.categories.length) GENRES[String(product.productId).toUpperCase()] = product.categories.slice(0, 4);
        if (product.productId) { const sq = shortImg_(pickSquare_(product)); if (sq) SQUARE[product.productId] = sq; }
        if (product.productId) { const rd = String(realDate_(product.releaseDate) || "").slice(0, 10); if (/^(19[7-9]|20)\d\d-/.test(rd)) RELEASES[String(product.productId).toUpperCase()] = rd; }
        if (product.productId && product.hasAddOns) ADDON_GAMES.push([product.productId, product.title || "", product.ratingCount || 0]);
        if (product.productId) { const d = descText_(product.shortDescription, product.description); if (d) DESCS[String(product.productId).toUpperCase()] = d; }
        notePasses_(product);
        // No purchase offer = bundle component or Game Pass-only listing, so skip it; a game that can't be bought
        // yet may be one just announced (saveAnnounced_)
        if (!purchase && product.productId && product.productKind === "Game" && !(product.includedWithPassesProductIds || []).length)
          NO_OFFER.push([String(product.productId).toUpperCase(), product.title || "", xPub_(product.publisherName) || "", coverOf_(product) || "", rank,
                         pcOnly_(product) ? 1 : 0, pickSquare_(product) || ""]);
        if (purchase) catalog.push([
          product.productId || "", product.title || "", xPub_(product.publisherName) || "",
          price, msrp, purchase?.currency || "", shortImg_(coverOf_(product)), rank
        ]);

        // Keep only games that are on sale
        const onSale = discount > 0 || (msrp > 0 && price < msrp);
        if (!onSale) return;

        games.push({
          productId: product.productId ?? null,
          rank: rank,
          pc: pcOnly_(product),
          title: product.title ?? null,
          publisher: xPub_(product.publisherName) ?? null,
          kind: product.productKind ?? null,
          releaseDate: realDate_(product.releaseDate),
          rating: product.averageRating ?? null,
          msrp: purchase?.msrp ?? null,
          price: purchase?.listPrice ?? null,
          discountPercent: purchase?.discountPercentage ?? null,
          currency: purchase?.currency ?? null,
          image: coverOf_(product),
          sq: shortImg_(pickSquare_(product))
        });
        SALE_ART[String(product.productId).toUpperCase()] = { sq: pickSquare_(product), wide: pickWide_(product) };
      });

      totalScanned += products.length;
    }

    Logger.log(
      "Scanned: " + totalScanned + " | On sale so far: " + games.length
    );

    page += batchSize;
    Utilities.sleep(500);
  }

  Logger.log("Final count on sale: " + games.length);
  Logger.log("PC-only games flagged: " + pcIds.size);
  if (failedPages.length > 0) {
    Logger.log(
      "WARNING: these pages failed and were skipped: " + failedPages.join(", ")
    );
  }

  // Don't replace a good file with a partial or empty result
  if (!reachedEnd || totalScanned === 0) {
    Logger.log("Run incomplete, keeping the previous JSON file untouched.");
    return;
  }

  rerankByRatings_(catalog, games);
  // every game's store rating, for the game pages (GamePages.gs)
  try { saveJsonToDrive_(RATINGS, "xbox_ratings.json", "XRATINGS_FILE_ID"); } catch (e) { Logger.log("Ratings file failed: " + e.message); }
  // every game's genres, for the game pages (GamePages.gs)
  try { saveJsonToDrive_(GENRES, "xbox_genres.json", "XGENRES_FILE_ID"); } catch (e) { Logger.log("Genres file failed: " + e.message); }
  // every game's release date, for the game pages (GamePages.gs)
  try { saveJsonToDrive_(RELEASES, "xbox_release.json", "XRELEASE_FILE_ID"); } catch (e) { Logger.log("Release dates file failed: " + e.message); }
  // every game's store description, for the game pages (GamePages.gs)
  try { saveJsonToDrive_(DESCS, "xbox_desc.json", "XDESC_FILE_ID"); } catch (e) { Logger.log("Descriptions file failed: " + e.message); }
  // the games that have add-ons, for the add-on lookups (exportXboxAddOns in XboxAddOns.gs)
  try { saveJsonToDrive_({ updatedAt: new Date().toISOString(), games: ADDON_GAMES }, "xbox_addon_games.json", "XADDONGAMES_FILE_ID"); } catch (e) { Logger.log("Add-on games file failed: " + e.message); }
  const gamePass = enrichGames_(games, startTime);
  try { loadXpa_(); games.forEach(g => { if (isXpa_(g.productId)) g.xpa = 1; }); } catch (e) { Logger.log("Play Anywhere tags failed: " + e.message); }
  dropCopies_(games);
  try { updateHistory_(catalog, games); } catch (e) { Logger.log("History update failed: " + e.message); }

  const file = saveJsonToDrive_({
    updatedAt: new Date().toISOString(),
    count: games.length,
    skippedPages: failedPages,
    games: games
  });

  Logger.log("JSON saved: " + file.getUrl());

  // Slim list of ALL games, used by the site's search
  // [.., subs, pc, upcoming release, tiers, (store url and product id: PlayStation only), square art, Play Anywhere]
  catalog.forEach(r => r.push(subsFor_(r[0], r[2], r[1], gamePass).join(","), pcIds.has(r[0]) ? 1 : 0, upc[r[0]] || "", tiersFor_(r[0]).join(","),
                              "", "", sqShort_(SQUARE[r[0]], r[6]), isXpa_(r[0]) ? 1 : 0));
  const catFile = saveJsonToDrive_(
    { updatedAt: new Date().toISOString(), count: catalog.length, games: catalog },
    "xbox_catalog.json", "CATALOG_FILE_ID"
  );
  Logger.log("Catalog saved: " + catalog.length + " games, " + catFile.getUrl());
  try { saveAnnounced_(catalog); } catch (e) { Logger.log("Announced games failed: " + e.message); }

  try {
    buildHome_(catalog, dated, gamePass, games);
  } catch (e) {
    Logger.log("Home page data failed: " + e.message);
  }
}

// Picks one cover image URL from the product, whatever the key names are.
// Square cover (box art) and 16:9 hero art of the games on sale, for the home page only
// (kept out of xbox_sales.json so the deals page stays light)
let SALE_ART = {};
// Store ratings of every game, [average out of 5, number of ratings], read while crawling.
// The home page uses the number to tell well-known games from obscure ones.
let RATINGS = {};
// Games the browse list shows without anything to buy: [id, title, publisher, cover, rank, pc, square art] (saveAnnounced_)
let NO_OFFER = [];
let DESCS = {};         // product id -> the start of its store description
// A store description as plain text, at most DESC_MAX characters (cut at a sentence or word). Editions often start
// with a list of what they include ("The Deluxe Edition includes: • …"): that list is left out when the description
// goes on to describe the game.
const DESC_MAX = 700;
const EDITION_LIST = /^[^.\n]{0,80}\b(edition|bundle|pack|collection|version|purchase)\b[^.\n]{0,60}\b(includes?|contains?|comes with|you get)\b[^\n]*$/i;
function descText_(short, long) {
  const clean = x => String(x || "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  // without a leading "this edition includes" list (its heading line and the bulleted lines after it)
  const body = x => {
    const lines = x.split("\n");
    if (!EDITION_LIST.test(lines[0])) return x;
    let i = 1;
    while (i < lines.length && (/^\s*([•·*\-–]|\d+[.)])\s*/.test(lines[i]) || !lines[i].trim())) i++;
    return lines.slice(i).join("\n").trim();
  };
  const l = clean(long), s = clean(short), lb = body(l), sb = body(s);
  let t = lb.length >= 80 ? lb : sb.length >= 80 ? sb : l || s;
  if (t.length > DESC_MAX) {
    const cut = t.slice(0, DESC_MAX), end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(".\n"), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
    t = end > DESC_MAX * 0.5 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "") + "…";
  }
  return t;
}
let RELEASES = {};      // product id -> its release date ("yyyy-mm-dd"), for the game pages
let SQUARE = {};        // product id -> its square box art (short form, see shortImg_), for the full game list
let ADDON_GAMES = [];   // [id, title, number of ratings] of every game the store says has add-ons
let GENRES = {};   // product id -> its genres ("categories" in the store listing), for the game pages' related games
function pickWide_(product) {
  const imgs = product.images || {}, a = imgs.superHeroArt || imgs.titledHeroImage;
  const url = a && a.url;
  return url ? (url.startsWith("//") ? "https:" + url : url) : null;
}
function pickSquare_(product) {
  const imgs = product.images || {}, a = imgs.boxArt || imgs.featurePromotionalSquareArt;
  const url = a && a.url;
  return url ? (url.startsWith("//") ? "https:" + url : url) : null;
}
// The site shows covers in a 2:3 poster frame. Some games' "Poster" image isn't one (square or wide: SOULCALIBUR VI,
// Minecraft), so when the store gives sizes, an image that really is portrait comes first; site.js fits any other.
const portrait_ = (w, h) => Number(w) > 0 && Number(h) > 0 && Number(h) / Number(w) >= 1.3 && Number(h) / Number(w) <= 1.7;
// displaycatalog images ([{ImagePurpose, Uri, Width, Height}]): the cover
function dcPoster_(imgs) {
  imgs = imgs || [];
  return imgs.find(x => x.ImagePurpose === "Poster" && portrait_(x.Width, x.Height)) ||
    imgs.find(x => /^(BoxArt|Poster|BrandedKeyArt|FeaturePromotionalSquareArt)$/.test(x.ImagePurpose) && portrait_(x.Width, x.Height)) ||
    imgs.find(x => x.ImagePurpose === "Poster") || imgs.find(x => x.ImagePurpose === "BoxArt");
}
// Each game's portrait cover from the catalog, with sizes checked (jobs/media.js writes data/xbox_posters.json
// {id: short picture name}; none when it hasn't run yet or outside the jobs' runtime)
let POSTERS = null;
function posters_() {
  if (POSTERS) return POSTERS;
  try { POSTERS = JSON.parse(DriveApp.getFileById("xbox_posters.json").getBlob().getDataAsString()) || {}; } catch (e) { POSTERS = {}; }
  return POSTERS;
}
// A browse list game's cover: its checked portrait cover when known (the browse list often gives no sizes, and then
// pickImage_ can only guess, often the square box art), else pickImage_'s pick
// The store sometimes lists the same game twice under two product ids, same name, same devices, same price and same art
// (Age of Empires IV: Anniversary Edition on PC): the deals pages showed two identical cards. Only the first is kept,
// the Play Anywhere one or else the more popular. Listings that differ in price or art are left alone: they're different
// versions (Xbox One and Series X|S, a cheaper older edition) and one may be the better deal.
function dropCopies_(games) {
  const keep = Object.create(null);
  const sig = g => [String(g.title || "").trim().toLowerCase(), g.pc ? 1 : 0, g.price, g.msrp, g.image || ""].join("|");
  games.forEach(g => {
    if (!g.title || !g.image) return;
    const k = sig(g), o = keep[k];
    if (!o || (g.xpa && !o.xpa) || (!!g.xpa === !!o.xpa && (g.rank || 1e9) < (o.rank || 1e9))) keep[k] = g;
  });
  const n = games.length;
  for (let i = games.length - 1; i >= 0; i--) { const g = games[i]; if (g.title && g.image && keep[sig(g)] !== g) games.splice(i, 1); }
  if (games.length < n) Logger.log("Same game listed twice: " + (n - games.length) + " copies left out");
}
function coverOf_(product) {
  const p = product && product.productId && posters_()[String(product.productId).toUpperCase()];
  return p ? (p.startsWith("http") ? p : IMG_PREFIX + p) : pickImage_(product);
}
function pickImage_(product) {
  const imgs = product.images || {};
  const keys = ["poster", "boxArt", "featurePromotionalSquareArt", "titledHeroImage", "superHeroArt"];
  let url = null;
  // a portrait image first, when the listing gives sizes
  const tall = keys.concat(Object.keys(imgs)).find(k => imgs[k] && imgs[k].url && portrait_(imgs[k].width || imgs[k].Width, imgs[k].height || imgs[k].Height));
  if (tall) url = imgs[tall].url;
  for (const k of url ? [] : keys) {
    if (imgs[k] && imgs[k].url) { url = imgs[k].url; break; }
  }
  if (!url) {
    const first = Object.values(imgs).find(v => v && v.url);
    url = first ? first.url : (product.imageUrl || null);
  }
  return url ? (url.startsWith("//") ? "https:" + url : url) : null;
}

// Web app endpoint: the website reads the JSON file through this.
// Deploy > New deployment > Web app > Execute as: Me, Access: Anyone.

// Logs the first product so you can see which fields the API returns.
function debugSample() {
  const url = "https://emerald.xboxservices.com/xboxcomfd/browse?locale=en-US&pageNumber=1";
  const res = UrlFetchApp.fetch(url, { headers: { "MS-CV": "test", "Accept": "application/json" } });
  Logger.log(JSON.stringify(JSON.parse(res.getContentText()).productSummaries[0], null, 2));
}

// Older console and PC Game Pass lists, kept as extra coverage
const GAME_PASS_LISTS = [
  "f6f1f99f-9b49-4ccd-b3bf-4d9767a77f5e",
  "fdd9e2a7-0fee-49f6-ad69-4354098401ff"
];

let GP_TIERS = { ultimate: new Set(), premium: new Set(), essential: new Set(), pc: new Set() };

// Every product id that is in ANY Game Pass tier, and which tier(s) each one is in.
// The log prints how many games each list returned.
function fetchGamePassIds_() {
  const tiers = [
    ["ultimate", "97c6c862-d28a-4907-a3d5-c401f2296a53", "cfq7ttc0khs0"],
    ["premium", "09a72c0d-c466-426a-9580-b78955d8173a", "cfq7ttc0p85b"],
    ["essential", "34031711-5a70-4196-bab7-45757dc2294e", "cfq7ttc0k5dj"]
  ];
  const platforms = [["", ""], ["&platformContext=ConsoleGen8;ConsoleGen9", ""], ["&platformContext=pc", "pc"]];
  const base = "https://catalog.gamepass.com/sigls/v2?language=en-US&market=US";
  const base3 = "https://catalog.gamepass.com/sigls/v3?language=en-US&market=US";
  const urls = [], label = [];
  tiers.forEach(t => platforms.forEach(p => {
    urls.push(base3 + "&id=" + t[1] + p[0] + "&subscriptionContext=" + t[2]);
    label.push(p[1] || t[0]);   // PC lists count as PC Game Pass, the rest as the tier itself
  }));
  GAME_PASS_LISTS.forEach((id, i) => { urls.push(base + "&id=" + id); label.push(i === 1 ? "pc" : ""); });

  let responses = [];
  try {
    responses = UrlFetchApp.fetchAll(urls.map(u => ({ url: u, muteHttpExceptions: true })));
  } catch (e) {
    Logger.log("Game Pass lists failed: " + e.message);
  }
  const ids = new Set();
  GP_TIERS = { ultimate: new Set(), premium: new Set(), essential: new Set(), pc: new Set() };
  responses.forEach((res, i) => {
    let n = 0;
    try {
      JSON.parse(res.getContentText()).forEach(x => {
        if (!x.id) return;
        const id = String(x.id).toUpperCase();
        ids.add(id);
        if (label[i]) GP_TIERS[label[i]].add(id);
        n++;
      });
    } catch (e) {}
    Logger.log("Game Pass list " + (i + 1) + ": " + n + " games");
  });
  Logger.log("Game Pass games in total: " + ids.size + " (Ultimate " + GP_TIERS.ultimate.size + ", Premium " + GP_TIERS.premium.size +
             ", Essential " + GP_TIERS.essential.size + ", PC " + GP_TIERS.pc.size + ")" + (ids.size ? "" : " WARNING: no lists loaded"));
  return ids;
}

// Ultimate includes PC Game Pass, but Microsoft's Ultimate list holds only console games: a game in a PC list is in Ultimate too
// (without this ~200 PC games, Halo: MCC and Stardew Valley among them, were left out of the site's Ultimate count)
function tiersFor_(id) {
  const k = String(id).toUpperCase(), pc = GP_TIERS.pc.has(k);
  return ["ultimate", "premium", "essential", "pc"].filter(t => GP_TIERS[t].has(k) || (t === "ultimate" && pc));
}

// Adds genres, poster art, original release date and subscription tags to each game.
function enrichGames_(games, startTime) {
  const gamePass = fetchGamePassIds_();

  const byId = {};
  games.forEach(g => { byId[String(g.productId).toUpperCase()] = g; });
  const ids = Object.keys(byId);
  const chunks = [];
  for (let i = 0; i < ids.length; i += 20) chunks.push(ids.slice(i, i + 20));

  for (let i = 0; i < chunks.length; i += 8) {
    if (Date.now() - startTime > RUN_LIMIT_MS) {
      Logger.log("WARNING: out of time, skipped catalog lookup for the remaining games");
      break;
    }
    const requests = chunks.slice(i, i + 8).map(c => ({
      url: "https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=" + c.join(",") +
           "&market=US&languages=en-US&MS-CV=DGU1mcuYo0WMMp%2BF.1",
      muteHttpExceptions: true
    }));
    let responses = [];
    try { responses = UrlFetchApp.fetchAll(requests); } catch (e) { Logger.log("Catalog batch error: " + e.message); }
    responses.forEach(res => {
      try {
        (JSON.parse(res.getContentText()).Products || []).forEach(p => {
          const g = byId[String(p.ProductId).toUpperCase()];
          if (!g) return;
          const props = p.Properties || {};
          g.genres = (props.Categories || [props.Category]).filter((x, i, a) => x && a.indexOf(x) === i);   // no repeats
          const imgs = (p.LocalizedProperties && p.LocalizedProperties[0] && p.LocalizedProperties[0].Images) || [];
          const art = dcPoster_(imgs);
          // (a cover that isn't portrait doesn't replace a checked portrait one)
          if (art && art.Uri && (portrait_(art.Width, art.Height) || !posters_()[String(p.ProductId).toUpperCase()])) g.image = art.Uri.startsWith("//") ? "https:" + art.Uri : art.Uri;
          g.released = relDate_(p);
          let ends = Infinity;
          // the end of the sale everyone can buy at: gift offers can end days before it, subscribers' offers at other times
          (p.DisplaySkuAvailabilities || []).forEach(sku => (sku.Availabilities || []).forEach(a => {
            if (!(a.Actions || []).includes("Purchase") || a.RemediationRequired) return;
            const t = Date.parse(a.Conditions && a.Conditions.EndDate);
            const pr = a.OrderManagementData && a.OrderManagementData.Price;
            if (t > Date.now() && t < Date.UTC(3000, 0, 1) && pr && pr.ListPrice < pr.MSRP) ends = Math.min(ends, t);
          }));
          if (ends < Infinity) g.saleEnds = new Date(ends).toISOString();
        });
      } catch (e) { Logger.log("Catalog parse error: " + e.message); }
    });
    Utilities.sleep(300);
  }

  games.forEach(g => {
    g.subs = subsFor_(g.productId, g.publisher, g.title, gamePass);
    g.tiers = tiersFor_(g.productId);
    g.genres = g.genres || [];
  });
  return gamePass;
}

// Other subscriptions a game is included with, read from the store listing (includedWithPassesProductIds)
const OTHER_PASSES = {
  CFQ7TTC0K5DH: "eaplay",    // EA Play
  CFQ7TTBZT8K1: "ubisoft",   // Ubisoft+ Classics
  CFQ7TTC0QH5H: "ubisoft",   // Ubisoft+ Premium
  CFQ7TTC0HX8W: "gtaplus"    // GTA+
};
let PASS_SUBS = {};   // product id -> ["eaplay", "ubisoft", "gtaplus"], filled while crawling
function notePasses_(product) {
  if (!product.productId) return;
  const out = [];
  (product.includedWithPassesProductIds || []).forEach(p => {
    const s = OTHER_PASSES[String(p).toUpperCase()];
    if (s && out.indexOf(s) < 0) out.push(s);
  });
  if (out.length) PASS_SUBS[String(product.productId).toUpperCase()] = out;
}
// Extra subscription tags (not Game Pass) of a game
function otherSubs_(productId) {
  return PASS_SUBS[String(productId).toUpperCase()] || [];
}

// Game Pass (any tier), then EA Play, Ubisoft+ and GTA+.
// Microsoft's games are listed under its old names too (Microsoft Studios, Microsoft Game Studios, plain Microsoft): all
// Xbox Game Studios today, so the site shows the one name (jobs/lists.js groups them the same way)
const XGS_OLD = /^\s*(microsoft( game)?( studios?)?( corporation| corp\.?)?|xbox games? studios?( publishing)?)\s*$/i;
function xPub_(name) { return name && XGS_OLD.test(name) ? "Xbox Game Studios" : name; }

function subsFor_(productId, publisher, title, gamePass) {
  return (gamePass.has(String(productId).toUpperCase()) ? ["gamepass"] : []).concat(otherSubs_(productId));
}

const IMG_PREFIX = "https://store-images.s-microsoft.com/image/";
// The square art in the full game list, shorter: the store's image names are "apps.<n>.<id>.<id>.<id>" and a game's poster
// and square art usually share the middle parts, so only "=<n>.<last part>" is kept then (site: common.js sqOf; GamePages.gs)
function sqShort_(sq, poster) {
  const a = String(sq || "").split("."), b = String(poster || "").split(".");
  return !sq ? "" : a.length === 5 && b.length === 5 && a[0] === b[0] && a[2] === b[2] && a[3] === b[3] ? "=" + a[1] + "." + a[4] : sq;
}
function shortImg_(u) {
  return u && u.startsWith(IMG_PREFIX) ? u.slice(IMG_PREFIX.length) : u;
}

// ---------- Other regions ----------
// US is handled by exportXboxCatalog. EU uses Ireland (English titles, euro prices).
const REGIONS = {
  US: "en-US", UK: "en-GB", CA: "en-CA", EU: "en-IE", BR: "pt-BR", AR: "es-AR",
  TR: "tr-TR", KR: "ko-KR", JP: "ja-JP", IN: "en-IN", AU: "en-AU",
  // every other country both stores sell in with its own currency (the euro countries are all EU), in English:
  // the prices are matched by product id, and English names read better for the games only on sale there
  MX: "en-MX", CL: "en-CL", CO: "en-CO", PE: "en-PE", CR: "en-CR", PA: "en-PA", GT: "en-GT", EC: "en-EC", UY: "en-UY", PY: "en-PY", BO: "en-BO", SV: "en-SV", HN: "en-HN", NI: "en-NI", PL: "en-PL", CZ: "en-CZ", HU: "en-HU", RO: "en-RO", SE: "en-SE", NO: "en-NO", DK: "en-DK", CH: "en-CH", IS: "en-IS", UA: "en-UA", IL: "en-IL", NZ: "en-NZ", SG: "en-SG", HK: "en-HK", TW: "en-TW", MY: "en-MY", TH: "en-TH", ID: "en-ID", ZA: "en-ZA", SA: "en-SA", AE: "en-AE", QA: "en-QA", KW: "en-KW", BH: "en-BH", OM: "en-OM"
};
function exportUK() { exportRegion_("UK"); }
function exportCA() { exportRegion_("CA"); }
function exportEU() { exportRegion_("EU"); }
function exportBR() { exportRegion_("BR"); }
function exportAR() { exportRegion_("AR"); }
function exportTR() { exportRegion_("TR"); }
function exportKR() { exportRegion_("KR"); }
function exportJP() { exportRegion_("JP"); }
function exportIN() { exportRegion_("IN"); }
function exportAU() { exportRegion_("AU"); }

// Crawls the whole browse listing for a locale. Returns true if it reached the end.
function crawl_(locale, startTime, onProduct) {
  const headers = { "MS-CV": "test", "Accept": "application/json" };
  const batchSize = 8;
  let page = 1, fails = 0;

  while (Date.now() - startTime < RUN_LIMIT_MS) {
    const requests = [];
    for (let i = 0; i < batchSize; i++) {
      requests.push({
        url: "https://emerald.xboxservices.com/xboxcomfd/browse?locale=" + locale +
             "&pageNumber=" + (page + i) + "&resultsPerPage=500" + EXTRA_QUERY,
        headers: headers,
        muteHttpExceptions: true
      });
    }
    let responses = [];
    try { responses = UrlFetchApp.fetchAll(requests); } catch (e) { Logger.log("Batch error: " + e.message); }

    for (let i = 0; i < batchSize; i++) {
      let json = null;
      try {
        const r = responses[i];
        if (r && r.getResponseCode() === 200 && r.getContentText()) json = JSON.parse(r.getContentText());
      } catch (e) {}
      if (json === null) json = fetchPage_(requests[i].url, headers);
      if (json === null) {
        if (++fails >= 3) return false;
        continue;
      }
      fails = 0;
      const products = json.productSummaries || [];
      if (products.length === 0) return true;
      products.forEach(onProduct);
    }
    page += batchSize;
    Utilities.sleep(500);
  }
  return false;
}

// Saves prices for every game in one region, plus details for games that are
// on sale there but not in the US sale list.
function exportRegion_(code, chainStart) {
  const startTime = chainStart || Date.now();
  const prices = {}, ends = {};   // ends: {product id: sale end, ms} (the site ends each sale at that time)
  const sale = [];
  let currency = "", rank = 0;

  const reachedEnd = crawl_(REGIONS[code], startTime, p => {
    const offer = p.specificPrices?.purchaseable?.[0];
    if (!offer || !p.productId || prices[p.productId]) return;
    const price = Number(offer.listPrice) || 0;
    const msrp = Number(offer.msrp) || 0;
    const disc = Number(offer.discountPercentage) || 0;
    prices[p.productId] = [price, msrp, ++rank, disc];
    currency = currency || offer.currency || "";
    if ((Number(offer.discountPercentage) || 0) > 0 || (msrp > 0 && price < msrp)) {
      const end = Date.parse(xEndDate_(offer.endDateUtc) || "");
      if (end) ends[p.productId] = end;
      sale.push({
        productId: p.productId,
        title: p.title || "",
        publisher: xPub_(p.publisherName) || "",
        image: coverOf_(p),
        pc: pcOnly_(p)
      });
    }
  });

  Logger.log(code + ": " + rank + " priced games, " + sale.length + " on sale, currency " + currency);
  if (!reachedEnd || rank === 0) {
    Logger.log(code + ": run incomplete, keeping the previous file.");
    return false;
  }

  // Games on sale here but not in the US sale list need genres, posters and tags
  const usSale = new Set();
  try {
    const usId = PropertiesService.getScriptProperties().getProperty("JSON_FILE_ID");
    JSON.parse(DriveApp.getFileById(usId).getBlob().getDataAsString())
      .games.forEach(g => usSale.add(String(g.productId)));
  } catch (e) { Logger.log("Couldn't read the US sale list: " + e.message); }

  const extra = sale.filter(g => !usSale.has(String(g.productId)));
  try { enrichGames_(extra, startTime); } catch (e) { Logger.log("Enrich error: " + e.message); }

  const file = saveJsonToDrive_(
    { updatedAt: new Date().toISOString(), region: code, currency: currency, prices: prices, ends: ends, extra: extra },
    "xbox_prices_" + code + ".json", "PRICES_" + code + "_FILE_ID"
  );
  Logger.log(code + " saved: " + file.getUrl());
  return true;
}

// ---------- Xbox Play Anywhere ----------
// Every Play Anywhere game (buy once, play on Xbox and PC): the store's browse list with its "Play with: Xbox Play
// Anywhere" filter, 25 a page, each page asking for the next with the token the store gave (about 120 pages).
// Saved as xbox_xpa.json {updatedAt, ids: {id: release date}}; when the store answers with less than half of the
// saved list, the saved list is used.
let XPA = null;
function loadXpa_() {
  if (XPA) return XPA;
  const old = psReadJson_("XPA_FILE_ID", { ids: {} }).ids || {};
  const filters = Utilities.base64Encode(JSON.stringify({ PlayWith: { id: "PlayWith", choices: [{ id: "XboxPlayAnywhere" }] } }));
  const req = ct => {
    const body = { Filters: filters, ChannelKeyToBeUsedInResponse: "BROWSE" };
    if (ct) body.EncodedCT = ct;
    return { method: "post", contentType: "application/json", payload: JSON.stringify(body), muteHttpExceptions: true,
      headers: { "MS-CV": "test", "Accept": "application/json", "x-ms-api-version": "1.1" } };
  };
  const ids = {}, start = Date.now();
  let total = 0, ct = "", pages = 0;
  while (pages < 400 && Date.now() - start < 8 * 60000) {
    let d = null;
    for (let tries = 0; tries < 3 && !d; tries++) {
      if (tries) Utilities.sleep(2000 * tries);
      try { const r = UrlFetchApp.fetch("https://emerald.xboxservices.com/xboxcomfd/browse?locale=en-US", req(ct)); if (r.getResponseCode() === 200) d = JSON.parse(r.getContentText()); } catch (e) {}
    }
    if (!d) { Logger.log("Play Anywhere: page " + (pages + 1) + " failed, stopping"); break; }
    pages++;
    const ch = (d.channels && d.channels.BROWSE) || {};
    total = ch.totalItems || total;
    (d.productSummaries || []).forEach(x => { if (x.productId) ids[String(x.productId).toUpperCase()] = String(x.releaseDate || "").slice(0, 10); });
    ct = ch.encodedCT;
    if (!ct || !(d.productSummaries || []).length) break;
  }
  const n = Object.keys(ids).length, o = Object.keys(old).length;
  Logger.log("Play Anywhere: " + n + " games (store total " + total + ", saved " + o + ")");
  if (n < o * 0.5) { XPA = old; return XPA; }
  XPA = ids;
  try { saveJsonToDrive_({ updatedAt: new Date().toISOString(), ids: ids }, "xbox_xpa.json", "XPA_FILE_ID"); } catch (e) { Logger.log("Play Anywhere file failed: " + e.message); }
  return XPA;
}
const isXpa_ = id => !!(XPA && XPA[String(id).toUpperCase()]);

// ---------- Home page sections ----------
const GAME_PASS_COMING_LIST = "095bda36-f5cd-43f2-9ee1-0a72f371fb96"; // "Coming to Game Pass" list (Fable, Persona 4 Revival, ...)

// A release date, or null when the store has none (it uses the year 9998 as "no date yet")
const realDate_ = d => d && Number(String(d).slice(0, 4)) < 9000 ? d : null;
function relDate_(p) {
  return realDate_((p && p.MarketProperties && p.MarketProperties[0] && p.MarketProperties[0].OriginalReleaseDate) || null);
}
const GAME_PASS_RECENT_LIST = "f13cf6b4-57e6-4459-89df-6aec18cf0538"; // "Recently added" list

function fetchSiglList_(id) {
  try {
    const res = UrlFetchApp.fetch(
      "https://catalog.gamepass.com/sigls/v2?id=" + id + "&language=en-US&market=US",
      { muteHttpExceptions: true }
    );
    return JSON.parse(res.getContentText()).filter(x => x.id).map(x => String(x.id).toUpperCase());
  } catch (e) {
    Logger.log("List " + id + " failed: " + e.message);
    return [];
  }
}

// Title, publisher, poster, original release date and type for a list of product ids.
// A game the store lists without a date (often the Game Pass version) gets the earliest date of its editions,
// the products it is bundled with: that's the date its store page shows (e.g. STRANGER THAN HEAVEN).
function lookupProducts_(ids, noEditions) {
  const out = {};
  const chunks = [];
  for (let i = 0; i < ids.length; i += 20) chunks.push(ids.slice(i, i + 20));
  for (let i = 0; i < chunks.length; i += 8) {
    const reqs = chunks.slice(i, i + 8).map(c => ({
      url: "https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=" + c.join(",") +
           "&market=US&languages=en-US&MS-CV=DGU1mcuYo0WMMp%2BF.1",
      muteHttpExceptions: true
    }));
    let res = [];
    try { res = UrlFetchApp.fetchAll(reqs); } catch (e) { Logger.log("Lookup error: " + e.message); }
    res.forEach(r => {
      try {
        (JSON.parse(r.getContentText()).Products || []).forEach(p => {
          const lp = (p.LocalizedProperties && p.LocalizedProperties[0]) || {};
          const imgs = lp.Images || [];
          const art = dcPoster_(imgs);
          const box = imgs.find(x => x.ImagePurpose === "BoxArt");
          const hero = imgs.find(x => x.ImagePurpose === "SuperHeroArt") || imgs.find(x => x.ImagePurpose === "TitledHeroArt");
          out[String(p.ProductId).toUpperCase()] = {
            title: lp.ProductTitle,
            publisher: xPub_(lp.PublisherName),
            type: p.ProductType,
            genres: ((p.Properties && (p.Properties.Categories || [p.Properties.Category])) || []).filter((x, i, a) => x && a.indexOf(x) === i),
            image: art && art.Uri ? (art.Uri.startsWith("//") ? "https:" + art.Uri : art.Uri) : null,
            square: box && box.Uri ? (box.Uri.startsWith("//") ? "https:" + box.Uri : box.Uri) : null,
            wide: hero && hero.Uri ? (hero.Uri.startsWith("//") ? "https:" + hero.Uri : hero.Uri) : null,
            released: relDate_(p),
            editions: ((p.MarketProperties && p.MarketProperties[0] && p.MarketProperties[0].RelatedProducts) || [])
              .filter(r => r.RelationshipType === "Bundle").map(r => String(r.RelatedProductId).toUpperCase())
          };
        });
      } catch (e) {}
    });
    Utilities.sleep(200);
  }
  if (!noEditions) {
    const missing = Object.keys(out).filter(id => !out[id].released && out[id].editions.length);
    const ed = missing.length ? lookupProducts_(Array.from(new Set([].concat(...missing.map(id => out[id].editions)))), true) : {};
    missing.forEach(id => {
      const d = out[id].editions.map(e => ed[e] && ed[e].released).filter(Boolean).sort()[0];
      if (d) out[id].released = d;
    });
  }
  return out;
}

// ---------- Announced games ----------
// A game announced in the store (Judas, BioShock, GTA VI) can only be wishlisted until its pre-orders open: the browse list
// shows it without a price, so the full game list (which search reads) leaves it out. Those games are saved on their own
// in xbox_announced.json, for search only: the other jobs read the full list and would take a game without a price for free.
//   rows: [id, title, publisher, cover, release ("YYYY-MM-DD", a year when only that is known, "" when not announced), rank, pc, square art]
// The store also keeps the pages of games it stopped selling, without a price and often with the same "no date" as an
// announced game (9998-12-30). They're told apart by their store ratings: a delisted game's are mostly old, an announced
// game has none or got most of them in the last 30 days (GTA VI: 66,718 of 88,803; Forza Horizon 4: 86 of 2 million).
// The games coming to Game Pass are announced games whatever their ratings.
const ANN_EXTRAS = /\b(art ?book|soundtrack|digital extras|supporter (pack|bundle|edition)|insider|demo|playtest|test server)\b/i;
const ANN_RECENT = 0.2;   // share of a no-date game's store ratings from the last 30 days, at least
function saveAnnounced_(catalog) {
  const sold = new Set(catalog.map(r => norm_(r[1])));   // (another listing of a game that is sold, under the same name)
  const cands = NO_OFFER.filter(r => r[1] && !ANN_EXTRAS.test(r[1]) && !sold.has(norm_(r[1])));
  if (!cands.length) return;
  const coming = new Set(fetchSiglList_(GAME_PASS_COMING_LIST));
  const info = {}, chunks = [];
  for (let i = 0; i < cands.length; i += 20) chunks.push(cands.slice(i, i + 20).map(r => r[0]));
  for (let i = 0; i < chunks.length; i += 8) {
    let res = [];
    try {
      res = UrlFetchApp.fetchAll(chunks.slice(i, i + 8).map(c => ({ url: "https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=" + c.join(",") +
        "&market=US&languages=en-US&MS-CV=DGU1mcuYo0WMMp%2BF.1", muteHttpExceptions: true })));
    } catch (e) { Logger.log("Announced games lookup error: " + e.message); }
    res.forEach(r => {
      try {
        (JSON.parse(r.getContentText()).Products || []).forEach(p => {
          const mp = (p.MarketProperties && p.MarketProperties[0]) || {}, use = mp.UsageData || [];
          const count = span => { const u = use.find(x => x.AggregateTimeSpan === span); return (u && u.RatingCount) || 0; };
          const buy = (p.DisplaySkuAvailabilities || []).some(s => (s.Availabilities || []).some(a => (a.Actions || []).indexOf("Purchase") >= 0));
          info[String(p.ProductId).toUpperCase()] = { date: String(mp.OriginalReleaseDate || "").slice(0, 10), buy: buy, month: count("30Days"), all: count("AllTime") };
        });
      } catch (e) {}
    });
    Utilities.sleep(200);
  }
  // most lookups failed: keep the saved file
  if (Object.keys(info).length < cands.length / 2) { Logger.log("Announced games: only " + Object.keys(info).length + " of " + cands.length + " looked up, keeping the saved file"); return; }
  const today = new Date().toISOString().slice(0, 10), rows = [];
  cands.forEach(r => {
    const d = info[r[0]];
    if (!d || d.buy) return;
    const y = Number(d.date.slice(0, 4));
    let rel;
    if (y >= 2000 && y < 2100) {
      if (d.date <= today) return;   // out already: a game the store stopped selling
      rel = /-12-31$/.test(d.date) ? String(y) : d.date;   // (Dec 31: only the year is known)
    } else {
      if (d.all && d.month / d.all < ANN_RECENT && !coming.has(r[0])) return;
      rel = "";
    }
    rows.push([r[0], r[1], r[2], r[3], rel, r[4], r[5], r[6]]);
  });
  const file = saveJsonToDrive_({ updatedAt: new Date().toISOString(), count: rows.length, games: rows }, "xbox_announced.json", "XANNOUNCED_FILE_ID");
  Logger.log("Announced games saved: " + rows.length + " of " + cands.length + " without a price " + file.getUrl());
}

// Builds xbox_home.json: popular, upcoming, recently released, Game Pass coming / added.
function buildHome_(catalog, dated, gamePass, sales) {
  const now = Date.now(), N = 15;
  const row = {};
  catalog.forEach(r => { row[String(r[0]).toUpperCase()] = r; });
  const saleBy = {};
  sales.forEach(g => { saleBy[String(g.productId).toUpperCase()] = g; });

  // Games already in Game Pass have already "come", so they are dropped from this list
  // The "Coming to Game Pass" list (games with a date first, soonest first, then the ones without a date yet)
  const comingAll = fetchSiglList_(GAME_PASS_COMING_LIST);
  const coming = comingAll.filter(id => !gamePass.has(id));   // games already in Game Pass have already "come"
  const added = fetchSiglList_(GAME_PASS_RECENT_LIST).slice(0, 15);
  Logger.log("Game Pass coming soon: " + coming.length + " kept of " + comingAll.length + ", recently added: " + added.length);

  const near = dated
    .sort((a, b) => Math.abs(a[1] - now) - Math.abs(b[1] - now))
    .slice(0, 600)
    .map(d => String(d[0]).toUpperCase());
  // Rankings from the Microsoft Store charts pages (first page = top 50)
  const topPaid = fetchChartIds_("https://www.microsoft.com/en-us/store/top-paid/games/xbox").slice(0, 30);
  const mostPlayed = fetchChartIds_("https://www.microsoft.com/en-us/store/most-popular/games/xbox").slice(0, 40);
  Logger.log("Microsoft Store charts: top paid " + topPaid.length + ", most played " + mostPlayed.length);
  const gpIds = Array.from(gamePass);
  // Most wishlisted: how many of this site's accounts wishlisted each Xbox game
  const wc = wishCounts_(), wished = Object.keys(wc).filter(id => /^[A-Z0-9]{12}$/i.test(id)).map(id => id.toUpperCase())
    .sort((a, b) => wc[b] - wc[a]).slice(0, 40);
  // Newest Play Anywhere games: released, newest first, one per game (editions share a title), 30 kept
  const xpaSeen = Object.create(null), xpaNew = Object.keys(XPA || {}).filter(id => row[id] && row[id][6] && XPA[id] && XPA[id] <= new Date(now).toISOString().slice(0, 10))
    .sort((a, b) => XPA[b].localeCompare(XPA[a]))
    .filter(id => { const t = editionKey_(row[id][1]); if (xpaSeen[t]) return false; xpaSeen[t] = true; return true; }).slice(0, 30);
  const info = lookupProducts_(Array.from(new Set(coming.concat(added, near, topPaid, mostPlayed, gpIds, wished, xpaNew))));

  // a listed game that isn't sold under its own id: the buyable edition of the same game (retailEditions_), its id
  // and price; the art, dates and Game Pass status stay the listed game's
  const retail = retailEditions_(catalog);
  const SC = psReadJson_("SCORES_FILE_ID", {});   // Metascores, for the home page's "best reviewed" picks
  const entry = id0 => {
    const i = info[id0] || {}, alt = !row[id0] && (i.title || "") ? retail[editionKey_(i.title)] : null;
    const id = alt && alt !== id0 ? alt : id0, r = row[id] || [];
    return {
      mc: mcNum_(SC[id] || SC[id0]) || undefined,
      id: id, lid: id !== id0 ? id0 : undefined,   // lid: the id the list had (its old links go to this page)
      title: i.title || r[1] || "",
      publisher: i.publisher || r[2] || "",
      image: shortImg_(i.image) || r[6] || null,
      sq: shortImg_(i.square) || (SALE_ART[id] && shortImg_(SALE_ART[id].sq)) || SQUARE[id] || null,
      wide: shortImg_(i.wide) || (SALE_ART[id] && shortImg_(SALE_ART[id].wide)) || null,
      ra: RATINGS[id] ? RATINGS[id][0] : null,
      rc: RATINGS[id] ? RATINGS[id][1] : 0,
      price: Number(r[3]) || 0,
      msrp: Number(r[4]) || 0,
      currency: r[5] || "USD",
      date: i.released || null,
      gp: gamePass.has(id) || gamePass.has(id0),
      xs: otherSubs_(id),
      low: !!(saleBy[id] && saleBy[id].atLow),
      ends: (saleBy[id] && saleBy[id].saleEnds) || null,
      pc: !!((row[id] || [])[9]) || !!(saleBy[id] && saleBy[id].pc),
      tiers: tiersFor_(id).length ? tiersFor_(id) : tiersFor_(id0),
      release: (i.released && Date.parse(i.released) > Date.now() ? i.released : null) || r[10] || null,
      genres: i.genres || [],
      xpa: isXpa_(id) ? 1 : 0,
      f2p: !!(r.length && Number(r[3]) === 0 && Number(r[4]) === 0)   // free-to-play: has a store offer priced at 0
    };
  };
  const ok = g => g.title && g.image;
  const fromSale = g => {
    const e = entry(String(g.productId).toUpperCase());
    e.title = g.title || e.title; e.publisher = g.publisher || e.publisher;
    e.image = shortImg_(g.image) || e.image; e.date = g.saleEnds;
    return e;
  };
  const isGame = id => (info[id] || {}).type === "Game";
  const time = id => Date.parse((info[id] || {}).released) || 0;

  // Coming soon and recently released: each game once, as its standard edition, on that edition's own date. Xbox lists every
  // edition as its own product, and a deluxe one often comes out a few days early (early access): the game is listed when
  // its standard edition comes out (in Coming soon until then), not as the deluxe edition. Upgrades and friend passes
  // (sold as games) are left out.
  const relStd = Object.create(null);
  near.filter(id => isGame(id) && time(id) > now - 7 * 864e5 && time(id) < now + 31 * 864e5 && !NOT_RELEASE_.test((info[id] || {}).title || "")).forEach(id => {
    const k = releaseKey_(info[id].title);
    if (k && (!relStd[k] || stdCmp_(info[id].title, (row[id] || [])[4], info[relStd[k]].title, (row[relStd[k]] || [])[4]) < 0)) relStd[k] = id;
  });
  const relIds = Object.keys(relStd).map(k => relStd[k]);

  // Posters of the most popular games that are on sale, for the home page's deals bar
  // Posters of the most popular games on sale, one per game (different platform versions often share art)
  const seenArt = Object.create(null), seenName = Object.create(null), bar = [];
  sales.slice().sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9)).forEach(g => {
    const im = shortImg_(g.image) || (row[String(g.productId).toUpperCase()] || [])[6];
    const key = String(im || "").split("?")[0];
    const name = norm_(cleanTitle_(g.title).replace(/xbox one|xbox series x\|s|windows|\bpc\b/gi, ""));
    if (!im || seenArt[key] || seenName[name] || bar.length >= 14) return;
    seenArt[key] = seenName[name] = true;
    bar.push(im);
  });

  // Well-known games on sale, by number of store ratings (one per game: editions often share a title).
  // spotPool: the SPOT_TOP most-rated games on sale.
  // hotPool: see hotPool_. The home page picks 7 at random a day from each. popIds: SEE_ALL_RATINGS or more,
  // for the big-discounts "See all" list.
  const rated = [], seenTitle = Object.create(null);
  sales.map(g => String(g.productId).toUpperCase()).filter(id => RATINGS[id] && saleBy[id].image)
    .sort((a, b) => RATINGS[b][1] - RATINGS[a][1]).forEach(id => {
      const t = editionKey_(saleBy[id].title);
      if (seenTitle[t]) return;
      seenTitle[t] = true; rated.push(id);
    });
  const spotPool = rated.map(id => fromSale(saleBy[id])).filter(ok).slice(0, SPOT_TOP);
  const hotPool = hotPool_(rated.map(id => fromSale(saleBy[id])).filter(ok), bigOff_, "xbox");
  const popIds = rated.filter(id => RATINGS[id][1] >= SEE_ALL_RATINGS);

  const weekAgo = Number(Utilities.formatDate(new Date(Date.now() - 7 * 864e5), "UTC", "yyyyMMdd"));
  // each game's place in the store's popularity order (the catalog comes in it), 1 = most popular
  const storeRank = Object.create(null);
  catalog.forEach((r, i) => { const id = String(r[0]).toUpperCase(); if (!storeRank[id]) storeRank[id] = i + 1; });
  const nRatings = g => (RATINGS[String(g.productId).toUpperCase()] || [0, 0])[1];
  // Trending deals: the "Trending games" order (the full list's), games on sale only, one per game
  const onSale = id => saleBy[id] && Number(saleBy[id].msrp) > Number(saleBy[id].price);
  const trendSeen = Object.create(null), trendsale = catalog.map(r => String(r[0]).toUpperCase()).filter(onSale)
    .filter(id => { const t = editionKey_(saleBy[id].title); if (trendSeen[t]) return false; trendSeen[t] = true; return true; })
    .slice(0, 30).map(id => fromSale(saleBy[id])).filter(ok).slice(0, N);
  // Top Metacritic deals: games on sale with a Metascore of 80+, highest first (then most store ratings), one per game,
  // 15 at most. The home page hides the row when fewer than 10 games qualify and fewer than 5 score 85+.
  const metasale = topMetaSale_(sales, psReadJson_("SCORES_FILE_ID", {}), g => String(g.productId).toUpperCase(), nRatings, fromSale, ok, N);
  const sections = {
    spotPool: spotPool, spotV: 2,   // spotV 2: the SPOT_TOP most-rated games on sale
    hotPool: hotPool, hotV: 3,   // hotV 3: hotPool_ (most rated, 60%+ off, HOT_MIN_RATINGS)
    popIds: popIds,
    trendsale: trendsale, metasale: metasale,
    xpa: xpaNew.slice(0, N).map(entry).filter(ok),
    // Trending: the store's own order, paid games only
    popular: catalog.filter(r => r[6] && Number(r[3]) > 0).slice(0, N).map(r => entry(String(r[0]).toUpperCase())).filter(ok),
    // Upcoming: the next month (the home page shows 2 weeks, or the month when that's fewer than 6 games)
    upcoming: relIds.filter(id => time(id) > now).sort((a, b) => time(a) - time(b)).map(entry).filter(ok),
    wished: wished.map(id => Object.assign(entry(id), { wc: wc[id] || wc[id.toLowerCase()] || 0 })).filter(ok).slice(0, N),
    recent: relIds.filter(id => time(id) <= now).sort((a, b) => time(b) - time(a)).map(entry).filter(ok),
    bestselling: topPaid.slice(0, N).map(entry).filter(ok),
    played: mostPlayed.map(entry).filter(ok).filter(e => e.price > 0).slice(0, N),   // paid games only
    ending: endingSoon_(sales, now, fromSale, ok, nRatings),
    // Bargains: discounted games under $1 / $5 / $10, most popular first (store order), one per game
    // Xbox's popularity order isn't reliable for cheap games: most store ratings first
    under1: bargains_(sales, 1, fromSale, ok, nRatings), under5: bargains_(sales, 5, fromSale, ok, nRatings), under10: bargains_(sales, 10, fromSale, ok, nRatings),
    // Newest discounts: the latest games whose price dropped, with NEWEST_MIN_RATINGS+ store ratings, most recent first
    // (the home page shows the 15 most recent, ranked by number of ratings)
    newest: sales.filter(g => g.newSale && nRatings(g) >= NEWEST_MIN_RATINGS).sort((a, b) => b.newSale - a.newSale || nRatings(b) - nRatings(a)).slice(0, 60).map(fromSale).filter(ok),
    // Deals on recent releases (recentDeals_), in the store's own order (the catalog's: most popular first)
    newrel: recentDeals_(sales.filter(g => isGame(String(g.productId).toUpperCase())), g => time(String(g.productId).toUpperCase()), nRatings, fromSale, ok, N,
      g => storeRank[String(g.productId).toUpperCase()] || 0), newrelV: 2   // newrelV 2: most popular first, with pop
  };

  // Game Pass tab: every Game Pass game, the 15 newest additions, and everything announced as coming
  const gpAll = gpIds.filter(id => row[id] || info[id]).sort((a, b) => (row[a] ? row[a][7] || 1e9 : 2e9) - (row[b] ? row[b][7] || 1e9 : 2e9)).map(entry).filter(ok);
  const gpComing = coming.slice().sort((a, b) => (time(b) > now) - (time(a) > now) || (time(a) > now ? time(a) - time(b) : time(b) - time(a))).map(entry).filter(ok);
  const gpData = { updatedAt: new Date().toISOString(), all: gpAll, added: added.map(entry).filter(ok), coming: gpComing };
  saveJsonToDrive_(gpData, "xbox_gamepass.json", "GAMEPASS_FILE_ID");
  sections.gpadded = gpData.added.slice(0, N);   // the both-stores home page's "Recently added to Game Pass" row
  Logger.log("Game Pass lists: all " + gpAll.length + ", added " + gpData.added.length + ", coming " + gpComing.length);

  const file = saveJsonToDrive_(
    { updatedAt: new Date().toISOString(), dealsCount: sales.length, bar: bar,
      gp: { all: gpAll.length, added: gpData.added.length, coming: gpComing.length }, sections: sections },
    "xbox_home.json", "HOME_FILE_ID"
  );
  Logger.log("Home saved: " + Object.keys(sections).filter(k => Array.isArray(sections[k])).map(k => k + "=" + sections[k].length).join(", ") + " " + file.getUrl());
}

// Games on sale with a Metascore of 80 or more, highest first, one per game, up to n (both stores).
// scores: {id: [score, slug]}; idOf(g): the game's id in it; nRatings(g): store ratings, the tie-break
function topMetaSale_(sales, scores, idOf, nRatings, toEntry, ok, n) {
  const sc = g => { const s = scores[idOf(g)] || scores[String(idOf(g)).toLowerCase()]; return s && s[0] > 0 ? s : null; };
  const seen = Object.create(null);
  return sales.filter(g => sc(g) && sc(g)[0] >= 80 && Number(g.msrp) > Number(g.price))
    .sort((a, b) => sc(b)[0] - sc(a)[0] || nRatings(b) - nRatings(a))
    // one per game: editions share the Metacritic page (slug), or at least the base title
    .filter(g => { const t = editionKey_(g.title), m = "mc:" + (sc(g)[1] || t); if (seen[t] || seen[m]) return false; seen[t] = seen[m] = true; return true; })
    .map(g => Object.assign(toEntry(g), { mc: sc(g)[0] })).filter(ok).slice(0, n);
}

// Sales ending within the week, soonest first, up to ENDING_MAX (the Android app's "Ending soon" row; the site's home
// pages mix it into their deal pools). Capped because when a store-wide sale ends, nearly every deal is in it: on
// Black Friday 4,800 PlayStation games, 95% of a 7 MB home file that the home page downloads before it can draw anything.
// Sales ending the same day: most-rated first, so the cap keeps the games people know.
// Used by both exports; rated(g) is the game's number of store ratings.
const ENDING_MAX = 60;
function endingSoon_(sales, now, toEntry, ok, rated) {
  const end = g => Date.parse(g.saleEnds), day = g => Math.floor(end(g) / 864e5);
  return sales.filter(g => g.saleEnds && end(g) < now + 7 * 864e5)
    .sort((a, b) => day(a) - day(b) || rated(b) - rated(a) || end(a) - end(b))
    .map(toEntry).filter(ok).slice(0, ENDING_MAX);
}

// Discounted games under `max` (US price), most popular first (the store's own order), one per game, up to 30.
// Used by both exports: toEntry turns a sale into a home entry.
// rated(g): the game's number of store ratings when sorting by that (Xbox); without it, by the store's popularity rank
function bargains_(sales, max, toEntry, ok, rated) {
  const seen = Object.create(null);
  return sales.filter(g => g.image && Number(g.price) < max && Number(g.price) < Number(g.msrp))
    .sort((a, b) => (rated ? rated(b) - rated(a) : 0) || (a.rank || 1e9) - (b.rank || 1e9))
    .filter(g => { const t = scoreKey_(g.title); if (!t || seen[t]) return false; return (seen[t] = true); })
    .slice(0, 30).map(toEntry).filter(ok);
}

// How many of this site's accounts wishlisted each game: {id: count}. Neither store publishes wishlist rankings.
function wishCounts_() {
  return psReadJson_("WISHCOUNTS_FILE_ID", {});
}

// ---------- Price history ----------
// Records each game's price whenever it changes (tracking starts at the first run),
// and flags sale games that sit at the lowest price tracked so far.
// Prices that differ by 2 cents or less are the same price: the store sometimes shows a deal as $9.99 one day
// and $10.00 the next (80% off $49.99 is $9.998), which isn't a price change
const samePrice_ = (a, b) => Math.abs(Number(a) - Number(b)) <= 0.02;

// ---------- New low and deal score ----------
// A deal's score out of 100, its lowest known price and whether it's a new low. list: the site's own price changes
// [[yyyymmdd, price]], stars: [average, count], mc: Metascore, plat: "xbox" or "ps" (for the popularity part).
// New low (ever): the first time the game is this cheap: below every earlier price we know (not just equal to an
// earlier sale's), and it has been on sale before (a first sale isn't a "new low": we don't know its older prices)
//   discount (up to 35): 80% off or more is full marks
//   price vs the lowest tracked (up to 20): at the lowest tracked is full marks
//   how rarely it goes on sale (up to 15): never before is full marks, 6+ sales a year is 3
//   how good the game is (up to 15): Metascore 95 (or 5 stars) is full marks
//   how popular it is (up to 15): its number of store ratings, see POP_RATINGS
// (unknown parts get a little: a short price history, no Metascore or too few ratings)
// A game with fewer than POP_RATINGS[plat].min store ratings gets no score (score: null): too little known to rank it
// among the deals. Its lowest price and new-low tag are still worked out.
// Popularity points grow with the log of the ratings count, from 0 at min to full marks at full. Each store has its own
// scale: PlayStation asks players to rate the games they play, so its counts run higher at the top (of the games on sale
// in Nov 2026: median ~200 ratings on both stores, 90th percentile ~5,000 on Xbox and ~12,500 on PlayStation, top 5%
// above ~10,000 and ~34,000). min drops roughly the least-rated third of each store's deals.
const POP_RATINGS = { xbox: { min: 50, full: 20000 }, ps: { min: 100, full: 50000 } };
const mcNum_ = v => Number(Array.isArray(v) ? v[0] : v) || 0;   // scores files: {id: [Metascore, slug]}
function dealScore_(g, list, stars, mc, plat) {
  const price = Number(g.price) || 0, msrp = Number(g.msrp) || 0;
  if (!(msrp > price) || price <= 0) return null;
  const pop = POP_RATINGS[plat] || POP_RATINGS.xbox, count = stars ? Number(stars[1]) || 0 : 0;
  const pts = (list || []).map(p => [p[0], p[1], msrp])
    .filter(p => p[1] > 0).sort((a, b) => a[0] - b[0]);
  const earlier = pts.length && samePrice_(pts[pts.length - 1][1], price) ? pts.slice(0, -1) : pts;   // (the current price left out)
  const low = earlier.length ? Math.min(price, Math.min.apply(null, earlier.map(p => p[1]))) : price;
  const day = d => Date.UTC(Math.floor(d / 10000), Math.floor(d / 100) % 100 - 1, d % 100);
  const span = pts.length ? (Date.now() - day(pts[0][0])) / 864e5 : 0;   // days of known prices
  const D = Math.min((1 - price / msrp) / 0.8, 1) * 35;
  const L = price <= low + 0.02 ? (span > 90 ? 20 : 10) : msrp > low ? 20 * Math.max(0, 1 - (price - low) / (msrp - low)) * 0.8 : 6;
  // sales started: a drop below the regular price after being at it
  let sales = 0;
  pts.forEach((p, i) => { const reg = p[2] || msrp; if (p[1] < reg - 0.02 && (i === 0 || pts[i - 1][1] >= (pts[i - 1][2] || msrp) - 0.02)) sales++; });
  const perYear = span >= 180 ? Math.max(0, sales - 1) / (span / 365) : null;   // (the current sale left out)
  const R = perYear === null ? 6 : Math.max(3, Math.min(15, 15 - 2 * perYear));
  const Q = mc >= 50 ? Math.max(0, Math.min(15, (mc - 50) / 45 * 15))
          : stars && stars[1] >= 30 ? Math.max(0, Math.min(15, (stars[0] - 3) / 2 * 15)) : 3;
  const P = Math.max(0, Math.min(1, Math.log(count / pop.min) / Math.log(pop.full / pop.min))) * 15;
  return { score: count < pop.min ? null : Math.max(1, Math.min(100, Math.round(D + L + R + Q + P))), low: Math.round(low * 100) / 100,
           ever: earlier.length > 0 && price < Math.min.apply(null, earlier.map(p => p[1])) - 0.02 && earlier.some(p => p[1] < (p[2] || msrp) - 0.02) };
}

function updateHistory_(catalog, games) {
  const props = PropertiesService.getScriptProperties();
  const today = Number(Utilities.formatDate(new Date(), "UTC", "yyyyMMdd"));
  let data = { since: today, h: {} };
  const id = props.getProperty("HISTORY_FILE_ID");
  if (id) {
    try {
      data = JSON.parse(DriveApp.getFileById(id).getBlob().getDataAsString());
    } catch (e) {
      throw new Error("couldn't read the existing history, leaving it untouched: " + e.message);
    }
  }
  catalog.forEach(r => {
    const price = Number(r[3]);
    const list = data.h[r[0]] || (data.h[r[0]] = []);
    const last = list[list.length - 1];
    if (!last || !samePrice_(last[1], price)) list.push([today, price]);
  });
  data.updated = today;

  const scores = psReadJson_("SCORES_FILE_ID", {});
  games.forEach(g => {
    const id = String(g.productId).toUpperCase(), list = data.h[g.productId] || [];
    const n = list.length;   // date (YYYYMMDD) the current, lower price started
    g.newSale = n >= 2 && list[n - 1][1] < list[n - 2][1] - 0.02 ? list[n - 1][0] : 0;
    const d = dealScore_(g, list, RATINGS[id], mcNum_(scores[id] || scores[g.productId]), "xbox");
    // a new low: the first time it's this cheap (and it has been on sale before)
    g.atLow = !!(d && d.ever);
    g.dealScore = d && d.score ? d.score : undefined;   // (none for games with too few ratings: POP_RATINGS)
    g.lowEver = d ? d.low : undefined;
    // its store ratings and Metascore, for the site's deal pages ("Great games for less": 1,000+ ratings or a Metascore of 75+)
    g.rc = RATINGS[id] ? RATINGS[id][1] || undefined : undefined;
    g.mc = mcNum_(scores[id] || scores[g.productId]) || undefined;
  });

  saveJsonToDrive_(data, "xbox_history.json", "HISTORY_FILE_ID");
  Logger.log("History: " + Object.keys(data.h).length + " games tracked since " + data.since +
             ", " + games.filter(g => g.atLow).length + " at a new low, " + games.filter(g => g.dealScore >= 80).length + " deals scored 80+");
}

// True when the store lists the game for PC only (no Xbox console).
function pcOnly_(product) {
  const a = product.availableOn;
  if (!Array.isArray(a) || !a.length) return false;
  const t = a.map(x => String(x).toLowerCase()).join(",");
  return t.indexOf("pc") >= 0 && t.indexOf("xbox") < 0;
}

// Product ids, in ranked order, from a Microsoft Store chart page (top paid, most played...).
function fetchChartIds_(url) {
  try {
    const res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9"
      }
    });
    let html = res.getContentText();
    const start = html.indexOf("Showing 1");   // skip the header and menu links
    if (start > 0) html = html.slice(start);
    const ids = [], seen = Object.create(null);
    const re = /\/p\/[a-z0-9-]+\/([a-z0-9]{12})(?![a-z0-9])/gi;
    let m;
    while ((m = re.exec(html))) {
      const id = m[1].toUpperCase();
      if (id.indexOf("CFQ7TTC0") === 0 || seen[id]) continue;   // gift cards, Game Pass itself
      seen[id] = true;
      ids.push(id);
    }
    if (!ids.length) Logger.log("No products found on " + url + " (HTTP " + res.getResponseCode() + ")");
    return ids;
  } catch (e) {
    Logger.log("Chart failed: " + url + " " + e.message);
    return [];
  }
}

// ---------- Game description for the pop-up ----------
function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// The Metacritic score (and the release date) for the pop-up, read from Metacritic's own site backend
// (backend.metacritic.com), the same data its pages use. No key needed. Results are cached for 6 hours.
function cleanTitle_(t) {
  return String(t || "").replace(/[™®©℠]/g, "").normalize("NFKC").replace(/\s*[\(\[].*?[\)\]]/g, "")
    .replace(/\s*[-–:|]?\s*\b(PS4|PS5)\b(\s*(&|and|\/|\+)\s*(PS4|PS5)\b)?\s*$/i, "")   // "… PS4 & PS5" on PlayStation titles
    .replace(/\s*[-–:|]?\s*(standard|deluxe|ultimate|premium|gold|complete|definitive|digital|collector'?s|anniversary|game of the year)\s+edition\b.*$/i, "")
    .replace(/\s*[-–:|]?\s*(game of the year|goty)\b.*$/i, "").trim();
}
// Xbox's own listing order isn't a good popularity measure, so "Most popular" everywhere on the site (each game's
// rank) is the number of store ratings, most first; the store's order breaks ties and ranks games without ratings.
function rerankByRatings_(catalog, games) {
  const n = id => (RATINGS[String(id).toUpperCase()] || [0, 0])[1];
  const order = catalog.filter(r => r[0]).sort((a, b) => n(b[0]) - n(a[0]) || a[7] - b[7]);
  const newRank = {};
  order.forEach((r, i) => { newRank[r[0]] = i + 1; r[7] = i + 1; });
  games.forEach(g => { if (newRank[g.productId]) g.rank = newRank[g.productId]; });
}

// One key for every edition of a game: "Microsoft Flight Simulator (2020) Premium Deluxe 40th Anniversary Edition"
// and "… Standard 40th Anniversary Edition" are the same game
function editionKey_(t) {
  const words = "(standard|deluxe|ultimate|premium|gold|complete|definitive|digital|collector'?s|anniversary|special|enhanced|legendary|launch|cross-gen|\\d+(st|nd|rd|th))";
  const ed = new RegExp("\\s*[-–:|]?\\s*(" + words + "\\s+)+edition\\b.*$", "i");
  return norm_(cleanTitle_(String(t || "").replace(/[™®©]/g, "").replace(ed, "")
    .replace(/\b(xbox one|xbox series x\|s|xbox series x|windows|for pc|pc|ps4|ps5)\b/gi, "")));
}
// One key for every edition of a game in the release rows, a little wider than editionKey_ (the same rule as jobs/lists.js
// editionKey): a short last part after a separator that names an edition ("FreeStyle Football 2 - Ultimate Edition",
// "Idle Breaker: Starter Edition", "… - Digital Deluxe Bundle") goes too
function releaseKey_(t) {
  let s = String(t || "").replace(/[™®©]/g, "").replace(/\s*[([](pc|windows|xbox[^)\]]*|ps[45][^)\]]*|pre-?order)[)\]]\s*$/i, "").replace(/\s*[-–:]?\s*pre-?order\s*$/i, "");
  const parts = s.split(/\s*(?:[:–—|]|\s-\s)\s*/);
  if (parts.length > 1 && /\b(edition|bundle|version)\b/i.test(parts[parts.length - 1]) && parts[parts.length - 1].split(/\s+/).length <= 3) s = parts.slice(0, -1).join(" ");
  s = s.replace(/\s*((standard|deluxe|ultimate|premium|gold|vault|complete|definitive|digital|collector'?s|anniversary|special|enhanced|legendary|launch|cross-gen|game of the year|goty|platinum|limited|super|plus|starter|supporter|founder'?s|pre-?order|\d+(st|nd|rd|th))\s+)+(edition|bundle|version)\b.*$/i, "");
  return norm_(s.replace(/\b(xbox one|xbox series x\|s|xbox series x|windows( 10)?|for pc|pc|ps4|ps5)\b/gi, " ").replace(/\s*(game of the year|goty)\b.*$/i, "").replace(/\s*[\(\[].*?[\)\]]/g, ""));
}
// Which of two editions is the standard one: the one without an edition in its name, else the one named "Standard", else
// the cheaper (jobs/lists.js stdCmp, site.js stdFirst: the same rule); among versions of the same edition, the one with no
// platform in its name ("Cat Mirror", not "Cat Mirror (Windows)" or "(Xbox One)")
function stdCmp_(ta, ma, tb, mb) {
  const ed = /\b(edition|bundle|version)\b/i, pre = /pre-?order/i, std = /standard/i, pl = /\((xbox|windows|pc)[^)]*\)|\bwindows\b|\bfor pc\b/i;
  return ed.test(ta) - ed.test(tb) || pre.test(ta) - pre.test(tb) || std.test(tb) - std.test(ta) || pl.test(ta) - pl.test(tb) ||
    (Number(ma) || 1e9) - (Number(mb) || 1e9);
}
// not a game of its own in the release rows: an upgrade to another edition, a pass that lets a friend play
const NOT_RELEASE_ = /\bupgrade\b|\bfriend'?s?'?\s+pass\b/i;
// (NFKD first: "SOULCALIBUR Ⅵ" is written with the single Roman numeral character Ⅵ, which would otherwise be dropped and
// leave "soulcalibur", the first game of the series)
function norm_(s) { return String(s || "").replace(/[™®©℠]/g, "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, ""); }
// The buyable edition of each game in the full list, by editionKey_: Game Pass lists and upcoming rows sometimes
// use a store product that isn't sold on its own (the Game Pass version, often part of the retail editions).
// The pick: a console version over a PC-only one, then the lowest regular price (the standard edition).
// rows: full list rows [id, title, publisher, price, msrp, currency, image, rank, subs, pc, ...]
function retailEditions_(rows) {
  const best = Object.create(null);
  rows.forEach(r => {
    if (!r[0] || !r[1] || !(Number(r[4]) > 0 || Number(r[3]) > 0) || /\b(upgrade|bundle|pack|season pass|soundtrack|dlc)\b/i.test(r[1])) return;
    const k = editionKey_(r[1]), pc = r[9] || /\(pc\)|\bfor pc\b|\bwindows\b/i.test(r[1]) ? 1 : 0, m = Number(r[4]) || Number(r[3]);
    const o = best[k];
    if (!o || pc < o.pc || (pc === o.pc && m < o.m)) best[k] = { id: String(r[0]), pc: pc, m: m };
  });
  const out = {};
  Object.keys(best).forEach(k => { out[k] = best[k].id; });
  return out;
}
function slug_(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }

// Also returns the game's screenshots (shots), trailers (videos: [{url, title, poster}], MP4 or HLS) and genres
// for the pop-up. pid: a PlayStation product id for
// cards that are whole games (concepts), whose own id can't be looked up.
// noMc: the site already has this game's Metascore (from the scores file), so Metacritic isn't asked
function reviewsJson_(id, title, pid, noMc) {
  // Xbox ids are 12 letters/digits; PlayStation ids look like UP1001-PPSA35889_00-NBA2K27SUPERED00 or 10000730
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) return json_({ error: "bad id" });
  const xbox = /^[A-Za-z0-9]{12}$/.test(id);
  const cache = CacheService.getScriptCache();
  const ck = "r7:" + id + (noMc ? ":n" : ""), hit = cache.get(ck);
  if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);

  const q = cleanTitle_(title);
  // hero: 16:9 key art for the pop-up's banner; sr: store rating [average out of 5, number of ratings]
  // (PlayStation's comes separately, from file=rating, because it needs the whole store page)
  const out = { mc: null, mcUrl: null, released: null, shots: [], videos: [], genres: [], hero: null, sr: null };
  const uniq = (x, i, a) => x && a.indexOf(x) === i;
  const abs = u => u && u.startsWith("//") ? "https:" + u : u;
  const prodId = xbox ? id : (/^\d+$/.test(id) ? pid : id);

  // every request at once, one attempt each: the pop-up is waiting
  const reqs = [], at = {};
  const add = (name, r) => { at[name] = reqs.length; reqs.push(Object.assign({ muteHttpExceptions: true }, r)); };
  if (xbox) {
    add("catalog", { url: "https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=" + id + "&market=US&languages=en-US&MS-CV=DGU1mcuYo0WMMp%2BF.1" });
    add("details", { url: "https://emerald.xboxservices.com/xboxcomfd/productDetails/" + id + "?locale=en-US",
                     headers: { "MS-CV": "test", "Accept": "application/json", "x-ms-api-version": "2.0" } });
  } else if (/^[A-Za-z0-9_-]{4,64}$/.test(prodId || "")) {
    add("ps", psRequest_("metGetProductById", { productId: prodId }));
  }
  if (q && !noMc) add("mc", Object.assign({ url: mcUrl_(q) }, mcOpts_()));
  let res = [];
  try { res = UrlFetchApp.fetchAll(reqs); } catch (e) { Logger.log("Pop-up lookup failed: " + e.message); }
  const json = name => { try { return at[name] === undefined ? null : JSON.parse(res[at[name]].getContentText()); } catch (e) { return null; } };

  const cat = json("catalog");
  if (cat) try {   // release date, screenshots, genres and key art from the Microsoft catalog
    const p = (cat.Products || [])[0];
    out.released = relDate_(p);
    const imgs = (p && p.LocalizedProperties && p.LocalizedProperties[0] && p.LocalizedProperties[0].Images) || [];
    out.shots = imgs.filter(x => x.ImagePurpose === "Screenshot" && x.Uri).map(x => abs(x.Uri)).filter(uniq).slice(0, 12);
    out.genres = ((p && p.Properties && (p.Properties.Categories || [p.Properties.Category])) || []).filter(uniq);
    const hero = imgs.find(x => x.ImagePurpose === "SuperHeroArt") || imgs.find(x => x.ImagePurpose === "TitledHeroArt");
    if (hero && hero.Uri) out.hero = abs(hero.Uri);
  } catch (e) {}
  const det = json("details");
  if (det) try {   // trailers (HLS streams over https) and the store rating, from the Xbox store's product details
    const prod = (det.productSummaries || [])[0] || {};
    out.videos = (prod.cmsVideos || []).filter(v => v && /^https:/.test(v.url)).slice(0, 4)
      .map(v => ({ url: v.url, title: v.title || "Trailer", poster: (v.previewImage && v.previewImage.url) || "" }));
    if (prod.categories && prod.categories.length) out.genres = prod.categories.filter(uniq);
    if (prod.ratingCount) out.sr = [Number(prod.averageRating) || 0, prod.ratingCount];
    const sh = prod.images && prod.images.superHeroArt;
    if (!out.hero && sh && sh.url) out.hero = abs(sh.url);
  } catch (e) {}
  const ps = json("ps");
  if (ps) try {   // PlayStation: screenshots, trailers, genres and key art from the store's game details
    const prod = (ps.data && ps.data.productRetrieve) || {}, concept = prod.concept || {};
    const media = (prod.media || []).concat(concept.media || []);   // edition first, then the whole game's
    out.shots = media.filter(m => m.role === "SCREENSHOT" && m.type === "IMAGE" && m.url).map(m => String(m.url).split("?")[0]).filter(uniq).slice(0, 12);
    out.videos = media.filter(m => m.type === "VIDEO" && /^https:/.test(m.url || "")).map(m => m.url).filter(uniq).slice(0, 4)
      .map((u, i) => ({ url: u, title: i ? "Trailer " + (i + 1) : "Trailer", poster: out.shots[i] || "" }));
    out.genres = (prod.combinedLocalizedGenres || concept.combinedLocalizedGenres || []).map(x => x.value).filter(uniq);
    out.hero = psWide_(concept.media) || psWide_(prod.media);
  } catch (e) {}
  const mc = json("mc");
  if (mc) {   // Metacritic
    const f = mcFind_(q, (mc.data && mc.data.items) || mc.items || []);
    if (f && f.mc > 0) { out.mc = f.mc; out.mcUrl = "https://www.metacritic.com/game/" + f.slug + "/"; }
  }

  const text = JSON.stringify(out);
  cache.put(ck, text, 21600);
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}

// A PlayStation game's store rating for the pop-up: {sr: [average, count]} or {sr: null}. Cached for a day.
function ratingJson_(id) {
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) return json_({ error: "bad id" });
  const cache = CacheService.getScriptCache(), hit = cache.get("sr:" + id);
  if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);
  const text = JSON.stringify({ sr: psStarRating_(id) });
  cache.put("sr:" + id, text, 86400);
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}

// Popular games, on both stores. Deal spotlight: 7 games picked at random each day from the SPOT_TOP most-rated
// games on sale (one per game). "Big discounts on popular games": hotPool_; its See all: SEE_ALL_RATINGS or more.
const SPOT_TOP = 20, SEE_ALL_RATINGS = 7000;
// "Newest discounts" on the home page: only games with at least this many store ratings
const NEWEST_MIN_RATINGS = 200;
// Deals on recent releases (the both-stores home page): games out in the last RECENT_DEAL_DAYS days that are on sale, most
// popular first (pop(g): the game's place in the store's own popularity order, 1 = most popular, 0 when it isn't in it; then
// most store ratings), one per game, each with its release date and that place (pop). rel(g): a sale's release time (0 when unknown)
const RECENT_DEAL_DAYS = 60;
function recentDeals_(sales, rel, rated, toEntry, ok, n, pop) {
  const now = Date.now(), seen = Object.create(null), place = g => (pop && pop(g)) || Infinity;
  return sales.filter(g => g.image && Number(g.price) < Number(g.msrp) && rel(g) && rel(g) <= now && rel(g) > now - RECENT_DEAL_DAYS * 864e5)
    .sort((a, b) => place(a) - place(b) || rated(b) - rated(a) || rel(b) - rel(a))
    .filter(g => { const t = editionKey_(g.title); if (!t || seen[t]) return false; return (seen[t] = true); })
    .slice(0, n * 2).map(g => Object.assign(toEntry(g), { released: new Date(rel(g)).toISOString() }, pop && pop(g) ? { pop: pop(g) } : {})).filter(ok).slice(0, n);
}
// "Big discounts on popular games" (home page and its See all list): this much off or more
const HOT_MIN_PCT = 60;
// and at least this many store ratings (Xbox games get far fewer ratings than PlayStation ones)
const HOT_MIN_RATINGS = { xbox: 3000, ps: 10000 };
// The home page's pool for it: of the 50 most-rated games on sale, those HOT_MIN_PCT% off or more with
// HOT_MIN_RATINGS ratings. When that's fewer than 7, the 7 most-rated games at HOT_MIN_PCT% off or more.
// `rated` is sorted by number of ratings, most first; each entry has rc (its number of ratings).
const hotPool_ = (rated, off, plat) => {
  const top = rated.slice(0, 50).filter(e => off(e) && e.rc >= HOT_MIN_RATINGS[plat]);
  return top.length >= 7 ? top : rated.filter(off).slice(0, 7);
};
const bigOff_ = e => e.price > 0 && e.msrp > e.price && Math.round((1 - e.price / e.msrp) * 100) >= HOT_MIN_PCT;

// ---------- Daily request budget ----------
// Apps Script allows 20,000 web requests (UrlFetch) a day on a personal Google account, and every request fails
// once they're used up. The background jobs (psFillPublishers, fillScores) count what they use here and stop at
// BACKGROUND_BUDGET a day between them, which leaves room for the daily exports and the site's pop-ups.
const BACKGROUND_BUDGET = 1e9;   // no daily request limit on GitHub (Apps Script allows 20,000)
// Records n requests (0 = just ask) and returns how many the background jobs may still make today (UTC)
function fetchBudget_(n) {
  const p = PropertiesService.getScriptProperties(), day = Utilities.formatDate(new Date(), "UTC", "yyyyMMdd");
  let used = p.getProperty("FETCH_DAY") === day ? Number(p.getProperty("FETCH_USED")) || 0 : 0;
  if (n) { used += n; p.setProperties({ FETCH_DAY: day, FETCH_USED: String(used) }); }
  return Math.max(0, BACKGROUND_BUDGET - used);
}
// Google's "Service invoked too many times for one day: urlfetch": nothing more can be fetched today
function quotaHit_(e) { return /too many times/i.test(String((e && e.message) || e)); }

// ---------- Metacritic scores, looked up ahead of time ----------
// fillScores (every 3 hours) looks up the Metascore of the home page games, every game
// on sale and the 1,000 most popular games of the full list, on both stores in turn, and keeps them by title in metacritic.json
// ({title key: [score, slug, day, Xbox score, PlayStation score]}, score 0 = not on Metacritic; the platform scores, from the
// game's page, 0 where that console has none). It then writes a small map per platform, scores.json and ps_scores.json
// ({game id: [score, slug]}, the score that store's console got, else the game's), which the site loads so a pop-up shows the
// score straight away. Read with doGet &file=scores (and &platform=ps).
const SCORE_MAX = 3000;  // Metacritic searches per run (about 2 minutes; no daily budget on GitHub)


// A store title as Metacritic names the game: no edition, and no Xbox platform words ("EA SPORTS FC™ 27 XBOX Series X|S",
// "… XBOX One & XBOX Series X|S"). It is the search, and the title whose numbers a match must agree with (mcNums_): left in,
// the "X" of "Series X|S" read as the Roman 10, so every edition of the game lost its score.
function scoreTitle_(title) {
  return cleanTitle_(String(title || "").replace(/\b(xbox one|xbox series x\|s|xbox series x|windows|for pc)\b/gi, ""))
    .replace(/(\s*[-–:|&\/+,])+\s*$/, "").trim();
}
// The same game on Xbox and PlayStation, in any edition, gets the same key
function scoreKey_(title) {
  return norm_(scoreTitle_(title));
}
// Metacritic's search results for a title ([] if the search failed)
function mcSearch_(q) {
  try {
    const res = UrlFetchApp.fetch(mcUrl_(q), mcOpts_());
    const j = JSON.parse(res.getContentText());
    return (j.data && j.data.items) || j.items || [];
  } catch (e) { Logger.log("Metacritic lookup failed: " + e.message); return null; }
}
function mcUrl_(q) {
  return "https://backend.metacritic.com/finder/metacritic/search/" + encodeURIComponent(q) +
    "/web?mcoTypeId=13&offset=0&limit=5&componentName=search&componentDisplayName=Search&componentType=SearchResults";
}
// The game's own Metacritic page: each platform's Metascore (null when the page can't be read)
function mcProductUrl_(slug) {
  return "https://backend.metacritic.com/games/metacritic/" + encodeURIComponent(slug) +
    "/web?componentName=product&componentDisplayName=Product&componentType=Product";
}
// Metacritic scores each platform on its own (FC 27: 74 on PlayStation 5, 82 on Xbox Series X), and its search gives only
// the lead platform's. Each store shows its own console's: [Xbox, PlayStation], the newer console's first, 0 for none.
function mcPlatScores_(text) {
  let it;
  try { const j = JSON.parse(text); it = (j.data && j.data.item) || j.item || null; } catch (e) { return null; }
  if (!it || !Array.isArray(it.platforms)) return null;
  const sc = {};
  it.platforms.forEach(p => { const v = p && p.criticScoreSummary && p.criticScoreSummary.score; if (p && p.name && v > 0) sc[p.name] = Math.round(v); });
  return [sc["Xbox Series X"] || sc["Xbox One"] || 0, sc["PlayStation 5"] || sc["PlayStation 4"] || 0];
}
function mcOpts_() {
  return { muteHttpExceptions: true, headers: { "User-Agent": "Mozilla/5.0 (compatible; XboxDealsTracker/1.0)", "Accept": "application/json" } };
}
// The matching game in the results: {mc, slug} (mc 0 when there's no Metascore), or null when no result matches
// The numbers in a title or Metacritic slug that tell games of a series apart: 4, II, IV ("Modern Warfare 4" isn't
// "Modern Warfare 2"). Years (1980 on) are left out: Metacritic adds them to some slugs ("doom-2016").
function mcNums_(s) {
  return String(s || "").replace(/[™®©℠]/g, "").normalize("NFKD").toLowerCase().split(/[^a-z0-9]+/)
    .filter(w => (/^\d+$/.test(w) && !(+w >= 1980 && +w <= 2100)) || /^(ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii)$/.test(w))
    .map(w => ({ ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10", xi: "11", xii: "12" })[w] || String(+w))
    .sort().join(",");
}
function mcFind_(q, items) {
  if (!items) return null;
  // a title that starts like the game's counts only when their numbers agree
  const nq = norm_(q), close = name => { const a = norm_(name); return a === nq || (a && nq && (a.indexOf(nq) === 0 || nq.indexOf(a) === 0) && mcNums_(name) === mcNums_(q)); };
  const best = items.find(x => norm_(x.title) === nq) || items.find(x => close(x.title));
  if (!best) return { mc: 0, slug: "" };
  const sc = best.criticScoreSummary ? best.criticScoreSummary.score : (best.metascore || best.metaScore);
  return { mc: sc > 0 ? Math.round(sc) : 0, slug: best.slug || slug_(best.title) };
}

// A saved score as one store shows it: its own console's Metascore, else the game's (the lead platform's)
function mcScoreFor_(s, pre) {
  return (s.length >= 5 && s[pre ? 4 : 3]) || s[0];
}
function fillScores() {
  const start = Date.now(), today = Number(Utilities.formatDate(new Date(), "UTC", "yyyyMMdd"));
  const old = d => Number(Utilities.formatDate(new Date(Date.now() - d * 864e5), "UTC", "yyyyMMdd"));
  const store = psReadJson_("METACRITIC_FILE_ID", {});
  // [id, title] of each platform's games, most visible first: the home page, every game on sale (best selling
  // first), then the 1,000 most popular games of the full list (PlayStation's whole games carry their product id too)
  const games = pre => {
    const out = [], home = psReadJson_(pre + "HOME_FILE_ID", { sections: {} }), sales = psReadJson_(pre + "JSON_FILE_ID", { games: [] });
    const cat = psReadJson_(pre + "CATALOG_FILE_ID", { games: [] });
    Object.keys(home.sections || {}).forEach(k => Array.isArray(home.sections[k]) && home.sections[k].forEach(e => { if (e && e.id) { out.push([e.id, e.title]); if (e.pid) out.push([e.pid, e.title]); } }));
    (sales.games || []).slice().sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9)).forEach(g => out.push([g.productId, g.title]));
    (cat.games || []).slice(0, 1000).forEach(r => { out.push([r[0], r[1]]); if (r[13]) out.push([r[13], r[1]]); });
    return out.filter(x => x[0] && x[1]);
  };
  const plats = { "": games(""), "PS_": games("PS_") };

  // titles to look up: never seen, or seen long enough ago (games without a score are checked more often).
  // Xbox and PlayStation take turns, so both fill up at the same pace.
  const both = [], n = Math.max(plats[""].length, plats["PS_"].length);
  for (let i = 0; i < n; i++) { if (plats[""][i]) both.push(plats[""][i]); if (plats["PS_"][i]) both.push(plats["PS_"][i]); }
  const need = [], seen = Object.create(null);
  both.forEach(([id, title]) => {
    const k = scoreKey_(title), s = store[k];
    if (!k || seen[k]) return;
    seen[k] = true;
    // (a score saved before each platform's was kept, s[3] and s[4], is looked up again)
    if (!s || s[2] < old(s[0] ? 30 : 14) || (s[0] > 0 && s.length < 5)) need.push([k, scoreTitle_(title)]);
  });
  let found = 0, sent = 0;
  const max = Math.min(SCORE_MAX, fetchBudget_(0));
  if (!max) console.log("Metacritic: today's request budget is used up, trying again next run");
  for (let i = 0; i < Math.min(need.length, max) && Date.now() - start < RUN_LIMIT_MS; i += 5) {
    if (i) Utilities.sleep(1000);
    const chunk = need.slice(i, Math.min(i + 5, max));
    let res = [];
    sent += chunk.length;
    try { res = UrlFetchApp.fetchAll(chunk.map(c => Object.assign({ url: mcUrl_(c[1]) }, mcOpts_()))); }
    catch (e) { Logger.log("Metacritic batch error: " + e.message); if (quotaHit_(e)) { console.log("Google's daily request limit reached, stopping"); break; } }
    const hits = [];
    chunk.forEach((c, j) => {
      let items = null;
      try { const d = JSON.parse(res[j].getContentText()); items = (d.data && d.data.items) || d.items || []; } catch (e) {}
      const f = mcFind_(c[1], items);
      if (f) { store[c[0]] = [f.mc, f.slug, today]; found++; if (f.mc > 0 && f.slug) hits.push(c[0]); }
    });
    // each platform's score, from the game's page (kept as [score, slug, date, Xbox, PlayStation]; left at 3 if it can't be read)
    if (hits.length) {
      let pages = [];
      sent += hits.length;
      try { pages = UrlFetchApp.fetchAll(hits.map(k => Object.assign({ url: mcProductUrl_(store[k][1]) }, mcOpts_()))); }
      catch (e) { Logger.log("Metacritic pages error: " + e.message); }
      hits.forEach((k, j) => { const p = pages[j] && mcPlatScores_(pages[j].getContentText()); if (p) store[k] = store[k].slice(0, 3).concat(p); });
    }
  }
  fetchBudget_(sent);

  // one small map per platform: game id -> [score, slug]
  const wrong = {};   // keys whose saved match was wrong: every game with that key gets null (several ids share a key)
  Object.keys(plats).forEach(pre => {
    const map = {};
    plats[pre].forEach(([id, title]) => {
      const k = scoreKey_(title), s = store[k];
      // a saved match whose numbers don't agree with the game's is wrong (an older looser match): looked up again next run
      if (wrong[k] || (s && s[1] && mcNums_(s[1]) !== mcNums_(scoreTitle_(title)))) { wrong[k] = 1; delete store[k]; map[id] = null; return; }   // null: replaces the saved one
      if (s && s[0] > 0) map[id] = [mcScoreFor_(s, pre), s[1]];
    });
    // PlayStation: two games of the same name for the same console, of different concepts, are different games (the 1998
    // Resident Evil 2, re-released in 2025, and the 2019 remake): a lookup by name can't tell which one Metacritic's is, so
    // only the one with the most store ratings keeps it. (The same game's PS4 and PS5 versions, sometimes two concepts, both do.)
    if (pre) {
      const stars = psReadJson_("PS_RATINGS_FILE_ID", {}), byKey = {};
      ((psReadJson_("PS_CATALOG_FILE_ID", { games: [] }) || {}).games || []).forEach(r => {
        const gen = (/-(CUSA|PPSA)\d/.exec(r[13] || "") || [])[1], k = scoreKey_(r[1]);
        if (gen && k) (byKey[k + "|" + gen] = byKey[k + "|" + gen] || []).push(r);
      });
      const n = r => Number(((stars[r[13]] || stars[r[0]]) || [])[1]) || 0;
      Object.keys(byKey).forEach(k => {
        const rows = byKey[k];
        if (new Set(rows.map(r => r[0])).size < 2) return;
        rows.sort((a, b) => n(b) - n(a)).slice(1).forEach(r => { map[r[0]] = null; if (r[13]) map[r[13]] = null; });
      });
    }
    // The rest of this store's full list: a game with no score of its own takes the same game's Metascore from the other store
    // (the scores are kept by title, whichever store the lookup was for), so an Xbox game without one gets PlayStation's and the other way round
    ((psReadJson_(pre + "CATALOG_FILE_ID", { games: [] }) || {}).games || []).forEach(r => {
      const k = scoreKey_(r[1]), s = store[k];
      if (!k || !s || !(s[0] > 0) || wrong[k] || (s[1] && mcNums_(s[1]) !== mcNums_(scoreTitle_(r[1])))) return;
      [r[0], r[13]].forEach(id => { if (id && !(id in map)) map[id] = [mcScoreFor_(s, pre), s[1]]; });
    });
    saveJsonToDrive_(map, pre ? "ps_scores.json" : "scores.json", pre + "SCORES_FILE_ID");
    console.log((pre ? "PlayStation" : "Xbox") + " games with a Metascore: " + Object.keys(map).length);
  });
  saveJsonToDrive_(store, "metacritic.json", "METACRITIC_FILE_ID");   // after the check above, so wrong matches are looked up again
  console.log("Metacritic: " + found + " titles looked up, " + Math.max(0, need.length - found) + " still to go, " +
              Object.keys(store).length + " known");
}
