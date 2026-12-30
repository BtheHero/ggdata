// Posts deals to social media: Bluesky, Facebook, Instagram, Pinterest, Threads and X (Twitter).
//
//   node jobs/social.js deals xbox|ps   after each store run: the big deals on popular, well-reviewed, preferably newer
//                                       games (jobs/deal-worth.js), each game once every REPOST_DAYS; at most
//                                       SOCIAL_DAILY deals a day per store (default 3), fewer when fewer are worth it
//   node jobs/social.js franchise       once a week: the week's franchise sale on each store ("The Resident Evil franchise
//                                       is on sale on Xbox: 6 games"; jobs/franchise.js, after jobs/franchise-card.js)
//   node jobs/social.js next            every hour: posts the next waiting post, if the last one is far enough behind
//
// The first two don't post: they queue (see "the queue" below), so posts go out one at a time through the day instead
// of several back to back. SOCIAL_NOW=1 posts right away instead (the franchise sale's manual runs).
//
// What was posted is kept in data/social/<xbox|ps|franchise>-posted.json (uploaded with the other files), so a deal isn't
// posted again on the next run. One file per job, so the Xbox and PlayStation runs can't overwrite each other's; each run
// reads the other store's too, so a game isn't posted again from the other store.
//
// Each network posts only when its secrets are set; the others are skipped. SOCIAL_DRY_RUN=1 prints the posts and sends
// nothing (and remembers nothing). Secrets (GitHub repository secrets), see SOCIAL.md:
//   Bluesky    BSKY_HANDLE, BSKY_APP_PASSWORD
//   Facebook   FB_PAGE_ID, FB_PAGE_TOKEN (a never-expiring Page token)
//   Instagram  IG_USER_ID (the Instagram business account linked to the Facebook page; uses FB_PAGE_TOKEN)
//   Pinterest  BUFFER_API_KEY, BUFFER_PINTEREST_CHANNEL_ID (through Buffer; PINTEREST_BOARD_ID picks the board), or else
//              PINTEREST_BOARD_ID, PINTEREST_APP_ID, PINTEREST_APP_SECRET, PINTEREST_REFRESH_TOKEN (or PINTEREST_ACCESS_TOKEN: ~30 days)
//   Threads    THREADS_TOKEN (a long-lived token: lasts 60 days, renewed by this job; see SOCIAL.md)
//   X          BUFFER_API_KEY, BUFFER_X_CHANNEL_ID (through Buffer), or else X's own API: X_API_KEY, X_API_SECRET,
//              X_ACCESS_TOKEN, X_ACCESS_SECRET (paid per post). Either way at most X_DAILY_CAP posts a day
//   X, Brazil  BUFFER_BR_API_KEY, BUFFER_X_BR_CHANNEL_ID: the account in Portuguese, with Brazil's prices ("the account in
//              Portuguese" below). It's on a Buffer account of its own, so its key is another one than BUFFER_API_KEY
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { worth, editionRank, WEIGHTS, MIN_SCORE } = require("./deal-worth.js");
const { words, EDITION_WORDS, newsTitle, BRANDS, seriesOf, editionKey } = require("./series.js");
const DATA = path.resolve(process.env.DATA_DIR || "data");
const env = Object.assign({}, process.env), DRY = env.SOCIAL_DRY_RUN === "1";
// secrets pasted from a terminal can carry line breaks (a wrapped line), spaces or a note after them: keep just the value
["FB_PAGE_ID", "FB_PAGE_TOKEN", "IG_USER_ID", "BSKY_HANDLE", "PINTEREST_BOARD_ID", "PINTEREST_APP_ID", "PINTEREST_REFRESH_TOKEN",
 "PINTEREST_ACCESS_TOKEN", "BUFFER_API_KEY", "BUFFER_X_CHANNEL_ID", "BUFFER_BR_API_KEY", "BUFFER_X_BR_CHANNEL_ID", "BUFFER_PINTEREST_CHANNEL_ID", "X_API_KEY", "X_API_SECRET", "X_ACCESS_TOKEN", "X_ACCESS_SECRET", "THREADS_USER_ID", "THREADS_TOKEN"].forEach(k => {
  if (env[k]) env[k] = env[k].replace(/\([^)]*\)/g, "").replace(/[\s"']+/g, "");
});
// a Meta Page token starts with "EAA": drop anything pasted before it (like the "FB_PAGE_TOKEN" label)
if (env.FB_PAGE_TOKEN && env.FB_PAGE_TOKEN.indexOf("EAA") > 0) env.FB_PAGE_TOKEN = env.FB_PAGE_TOKEN.slice(env.FB_PAGE_TOKEN.indexOf("EAA"));
const shape = v => v ? v.length + " characters, " + (/^EAA/.test(v) ? "starts with EAA (good)" : "does NOT start with EAA") : "empty";
const SITE = "https://gamedealtrack.com";
const GRAPH = "https://graph.facebook.com/" + (env.FB_GRAPH_VERSION || "v23.0");
const DAILY = Math.max(1, Number(env.SOCIAL_DAILY || 3));   // deals posted a day on each store (Xbox, PlayStation), at most
const REPOST_DAYS = Number(env.SOCIAL_REPOST_DAYS || 60);   // a game is posted at most once in this many days, on either store…
// remakes that share their name with an old game still sold (editionKey, series.js): their own store date is the right one
const REMADE = new Set(["deadspace", "residentevil2", "residentevil3", "residentevil4", "silenthill2", "demonssouls", "godofwar", "prey", "doom", "tombraider",
  "starwarsbattlefront", "starwarsbattlefrontii", "needforspeed", "needforspeedmostwanted", "saintsrow", "mortalkombat", "callofdutymodernwarfare",
  "thief", "systemshock", "fable", "perfectdark", "gothic", "deadrising"]);
const SERIES_DAYS = 14;   // …and a series ("Resident Evil") once in this many
const PIN_API = env.PINTEREST_API || "https://api.pinterest.com";   // Trial apps can be pointed at https://api-sandbox.pinterest.com
const X_DAILY_CAP = Number(env.X_DAILY_CAP || 15);      // X bills every post: a cap on the spend
const PLAT = { xbox: { name: "Xbox", tags: ["Xbox", "XboxDeals", "GameDeals"] }, ps: { name: "PlayStation", tags: ["PlayStation", "PSDeals", "GameDeals"] } };

const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8")); } catch (e) { return d; } };
const write = (f, v) => { fs.mkdirSync(path.dirname(path.join(DATA, f)), { recursive: true }); fs.writeFileSync(path.join(DATA, f), JSON.stringify(v)); };
const today = () => new Date().toISOString().slice(0, 10);
const slug = t => String(t || "game").toLowerCase().normalize("NFKD").replace(/[™®©]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "game";
const pageUrl = (plat, id, title) => SITE + "/game/" + plat + "/" + encodeURIComponent(id) + "/" + slug(title);
const money = (n, cur) => (cur && cur !== "USD" ? cur + " " : "$") + Number(n).toFixed(2);
const pctOff = g => Math.round((1 - g.price / g.msrp) * 100);
const fullImg = u => !u ? "" : /^https?:/.test(u) ? u : u[0] === "~" ? "https://image.api.playstation.com/vulcan/ap/rnd/" + u.slice(1)
  : "https://store-images.s-microsoft.com/image/" + u;
// a JPEG of the game's art at a size every network takes (Instagram needs a JPEG; Bluesky needs it under 1 MB)
const jpeg = (u, w) => u ? "https://wsrv.nl/?url=" + encodeURIComponent(u) + "&w=" + w + "&h=" + w + "&fit=contain&cbg=000000&output=jpg&q=85" : "";
// the game's 16:9 art: its hero art (the game page's banner), else its first screenshot, from the media files
// (jobs/media.js); "" when it has neither. jobs/social-card.js looks it up again when it draws (the media job may have
// found it since the deal was queued)
const SHARDS = 64, mediaCache = {};
const shardOf = id => { let h = 0; const s = String(id).toUpperCase(); for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0; return h % SHARDS; };
// a data file: from data/ when this workflow downloaded it, else fetched on its own (outside data/, so it isn't uploaded again)
function load(f) {
  let m = read(f, null);
  if (!m && env.R2) {
    const tmp = path.join(require("os").tmpdir(), "social-" + f.replace(/\//g, "-"));
    try { require("child_process").execFileSync("aws", ["s3", "cp", "s3://ggdata/data/" + f, tmp, "--endpoint-url", env.R2, "--only-show-errors"]);
      m = JSON.parse(fs.readFileSync(tmp, "utf8")); } catch (e) { m = null; }
  }
  return m;
}
// PlayStation media is kept by the game's catalog id (ps_catalog.json row [0]), deals carry the product id (row [13])
let psIds = null;
const psGameId = pid => {
  if (!psIds) { psIds = {}; ((load("ps_catalog.json") || {}).games || []).forEach(r => { if (r[0] && r[13]) psIds[r[13]] = String(r[0]); }); }
  return psIds[pid] || pid;
};
function heroOf(plat, id) {
  const ids = plat === "ps" ? [psGameId(id), id] : [id];
  for (const k of ids) {
    const f = "media/" + plat + "-" + shardOf(k) + ".json";
    if (!(f in mediaCache)) mediaCache[f] = (load(f) || {}).games || {};
    const e = mediaCache[f][k] || mediaCache[f][String(k).toUpperCase()];
    if (e && e.h) return fullImg(e.h);
  }
  for (const k of ids) { const m = mediaCache["media/" + plat + "-" + shardOf(k) + ".json"], e = m[k] || m[String(k).toUpperCase()]; if (e && e.s && e.s[0]) return fullImg(e.s[0]); }
  return "";
}
const wide = (u, w) => u ? "https://wsrv.nl/?url=" + encodeURIComponent(u) + "&w=" + w + "&h=" + Math.round(w * 9 / 16) + "&fit=cover&output=jpg&q=85" : "";
// the picture a network shows: the hero art when the game has one (16:9), else the cover (square)
// the game's poster (its portrait store cover) at w wide and h high, all of it shown (black bars when it's narrower)
const poster = (u, w, h) => u ? "https://wsrv.nl/?url=" + encodeURIComponent(u) + "&w=" + w + "&h=" + h + "&fit=contain&cbg=000000&output=jpg&q=85" : "";
// the picture for a network's shape: "tall" 4:5 (Instagram), "poster" 2:3 (Pinterest), "wide" 16:9 (X, Facebook), "link"
// 1.91:1 (Bluesky's link card). A deal's own picture (jobs/social-card.js deals: the art filling it, with the discount, the
// store's logo and the site) when it has one; else the poster for the tall shapes, the hero art (else the cover) for the wide
const pic = (p, w, shape) => {
  const tall = shape === "tall" || shape === "poster";
  // (Pinterest: the 2:3 one, the same size as the deals' pins, which sit side by side in the board's grid)
  const c = p.card && ((shape === "poster" && p.card.poster) || p.card[tall ? "tall" : "wide"] || p.card.wide || p.card.tall);
  if (c) return c.url;
  const d = p.pics && p.pics[shape];
  if (d) return d.url;
  if (tall && p.poster) return poster(p.poster, w, Math.round(w * (shape === "poster" ? 1.5 : 1.25)));
  return p.hero ? wide(p.hero, w) : jpeg(p.image, w);
};
const withUtm = (u, src) => u + (u.includes("?") ? "&" : "?") + "utm_source=" + src + "&utm_medium=social";
// the post's link, saying which network sent the visit (Google Analytics' source), so visits from the networks' apps,
// which often arrive with no referrer, still count for that network
const linkOf = (p, src) => withUtm(p.url, src);
// the game's Metascore, number of store ratings and release date, from its game page (data/<plat>_games_<n>.json,
// gs/gamepages.gs: mc, ra = [stars, count], r), else the Metascore from <plat>_scores.json. A page that only points to another (a) is followed.
const pageCache = {};
const scoreFiles = {};   // by store
function reviewsOf(plat, id) {
  let mc = 0, rc = 0, rel = 0;
  const page = k => {
    const f = plat + "_games_" + shardOf(k) + ".json";
    if (!(f in pageCache)) pageCache[f] = (load(f) || {}).games || {};
    return pageCache[f][k] || pageCache[f][String(k).toUpperCase()] || null;
  };
  for (const k of plat === "ps" ? [id, psGameId(id)] : [id]) {
    let g = page(k);
    if (g && g.a && !g.ra && !g.mc) g = page(g.a) || g;
    if (!g) continue;
    mc = mc || (Array.isArray(g.mc) ? Number(g.mc[0]) : Number(g.mc)) || 0;
    rc = Math.max(rc, (g.ra && Number(g.ra[1])) || 0);
    const t = Date.parse(g.r);   // the earliest date found (a placeholder year like 9999 isn't one)
    if (t && Number(String(g.r).slice(0, 4)) < 9000 && (!rel || t < rel)) rel = t;
  }
  if (!mc) {
    const scoreFile = scoreFiles[plat] || (scoreFiles[plat] = load(plat === "ps" ? "ps_scores.json" : "scores.json") || {});
    const v = scoreFile[id] || scoreFile[String(id).toUpperCase()];
    mc = (Array.isArray(v) ? Number(v[0]) : Number(v)) || 0;
  }
  return { mc, rc, rel };
}

// ---------- what to post ----------

const gameKey = t => String(t).toLowerCase().replace(/[™®©]/g, "").replace(/\b(standard|deluxe|ultimate|premium|gold|complete|definitive|digital|special|game of the year|goty|enhanced|anniversary|cross-gen)\b( edition| bundle)?/g, " ")
  .replace(/\bedition\b|\bbundle\b|\(pc\)|\bfor (windows|pc)\b|\bwindows\b|\bpc\b/g, " ")
  .replace(/\b(for )?(xbox series x\|s|xbox series x|xbox one|ps4|ps5)( version)?\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
const ADDON_TITLE = /\b(season pass|character pass|car pass|dlc|expansion|soundtrack|costume|pack|content|membership|treasure map|add-?ons?|upgrade|points|coins|currency|v-bucks|crowns|shark card)\b/i;
// a deal's text: "Halo: Reach is $9.99 on Xbox (75% off). Deal ends Dec 3." (the link follows it in the post)
const dealText = (plat, name, price, cur, pct, ends) => name + " is " + money(price, cur) + " on " + PLAT[plat].name + " (" + pct + "% off)." +
  (ends && Date.parse(ends) ? " Deal ends " + new Date(ends).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) + "." : "");
// the subscription a game on sale is also in, by its lowest tier (a higher tier has it too): "Also available on Game
// Pass Premium." (PC Game Pass left unsaid: Premium says enough), "Game Pass Ultimate/PC" when it's in Ultimate and PC
// Game Pass but no lower tier, "PS Plus Extra." (Premium unsaid). "" when it's in none.
function subName(plat, tiers) {
  const t = new Set(tiers || []);
  let name = "";
  if (plat === "xbox") name = t.has("essential") ? "Essential" : t.has("premium") ? "Premium" : t.has("ultimate") ? (t.has("pc") ? "Ultimate/PC" : "Ultimate") : t.has("pc") ? "PC" : "";
  else name = t.has("psessential") ? "Essential" : t.has("psextra") ? "Extra" : t.has("pspremium") ? "Premium" : "";
  return !name ? "" : name === "PC" ? "PC Game Pass" : (plat === "xbox" ? "Game Pass " : "PS Plus ") + name;
}
const subLine = (plat, tiers) => { const n = subName(plat, tiers); return n ? "Also available on " + n + "." : ""; };
// ---------- the same game on sale on the other store ----------
// A deal post names both stores when the game (any edition of it: series.js editionKey) is on sale on the other store too,
// for at least another day (dealOf below). Found when the deal is queued (each store run has both stores' sales), checked
// again when it's posted.
const OTHER = { xbox: "ps", ps: "xbox" }, otherSales = {};
const EDITION_NAME = /\b((?:standard|deluxe|digital deluxe|ultimate|premium|gold|complete|definitive|game of the year|goty|enhanced|anniversary|cross-gen|legendary|special|collector[’']?s|launch|vault|platinum)\s+(?:edition|bundle|version))\s*$/i;
// a title without the consoles at its end: "(PlayStation®5)", "XBOX One & XBOX Series X|S", "- PS4 & PS5", "for Xbox One".
// The post names the stores itself, and an Xbox title says nothing true of PlayStation
const CONSOLE = "(?:xbox series x\\s?(?:[|&\\/]\\s?(?:xbox series )?s)?|xbox series|xbox one|xbox 360|xbox|ps ?[45]|playstation ?[45]|windows(?: 1[01])?|pc)";
const CONSOLES_END = new RegExp("(?:\\s*[-–—:|,]\\s*|\\s+)(?:for\\s+)?[(\\[]?" + CONSOLE + "(?:\\s*(?:[&+,\\/|]|and)\\s*" + CONSOLE + ")*(?:\\s+(?:version|edition))?[)\\]]?\\s*$", "i");
const noConsoles = t => {
  const n = String(t).replace(/[™®©](?=[A-Za-z0-9])/g, " ").replace(/[™®©]/g, "").replace(/\s{2,}/g, " ").trim();
  const c = n.replace(/\s*\((xbox[^)]*|ps ?[45][^)]*|playstation ?[45][^)]*|pc|windows[^)]*)\)\s*$/i, "").replace(CONSOLES_END, "");
  return (c === n ? n : c.replace(/[\s\-–—:|,&]+$/, "")) || n;
};
const plainTitle = t => noConsoles(t).toLowerCase();
const salesFiles = {};
const salesOf = plat => salesFiles[plat] || (salesFiles[plat] = (load(plat + "_sales.json") || {}).games || []);   // a store's games on sale
function otherDeal(plat, title) {
  const o = OTHER[plat];
  if (!otherSales[o]) {   // the other store's games on sale: the normal edition of each when it's on sale, else the cheapest
    otherSales[o] = {};
    salesOf(o).forEach(g => {
      // an upgrade or add-on is listed as a game too ("FINAL FANTASY VII REBIRTH Digital Deluxe Edition Upgrade", $3) and
      // shares the game's key, so it would pass for its cheapest edition
      if (g.pc || !(g.price > 0) || !(g.msrp > g.price) || (g.saleEnds && Date.parse(g.saleEnds) < Date.now() + 864e5) || ADDON_TITLE.test(g.title)) return;
      const k = editionKey(g.title);
      const h = otherSales[o][k];
      if (k && (!h || editionRank(g.title) - editionRank(h.title) < 0 || (editionRank(g.title) === editionRank(h.title) && g.price < h.price))) otherSales[o][k] = g;
    });
  }
  const g = ADDON_TITLE.test(title) ? null : otherSales[o][editionKey(title)];
  if (!g) return null;
  const ed = plainTitle(g.title) === plainTitle(title) ? null : EDITION_NAME.exec(noConsoles(g.title));
  return { plat: o, id: g.productId, rkey: g.key || "", price: Number(g.price), msrp: Number(g.msrp), currency: g.currency || "USD", pct: pctOff(g), ends: g.saleEnds || "",
    edition: ed ? ed[1].replace(/\b\w/g, c => c.toUpperCase()) : "", title: g.title, url: pageUrl(o, g.productId, g.title), sub: subName(o, g.tiers) };
}
const day = d => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
// ---------- a deal post's facts ----------
// The stores the post names, the cheaper first (the post's own store first at the same price): one, or two when the game
// is on sale on the other store too and that sale hasn't ended. null for a post that isn't a deal (the franchise sale).
//   same      both stores have the same edition at the same price: one sentence says it
//   ends      the day the sale ends; on two stores only when it's the same day
//   also      "Also on PS+ Extra and Game Pass Ultimate", the subscriptions the game is in, in the stores' order
function dealOf(p) {
  if (!p.deal) return null;
  const plat = p.plat === "ps" || p.store === "ps" ? "ps" : "xbox", name = p.name || String(p.title).replace(/ – \d+% off \((Xbox|PlayStation)\)$/, "");
  const own = { plat, price: p.deal.price, msrp: p.deal.msrp, currency: p.deal.currency, pct: p.deal.pct, url: p.url, ends: p.deal.ends,
    edition: "", sub: String(p.deal.sub || "").replace(/^Also available on |\.$/g, "") };
  const o = p.other && !(p.other.ends && !(Date.parse(p.other.ends) > Date.now())) ? p.other : null;
  let stores = [own], subject = subjectOf(p, name), same = true;
  if (o) {
    // each store's edition ("" a plain one). The same on both: the subject names it ("Red Dead Redemption 2 Ultimate
    // Edition"). Not the same: the subject is the game, and each store's edition is named with its price
    const edOf = t => ((EDITION_NAME.exec(noConsoles(t)) || [])[1] || "").replace(/^(digital )?standard .*/i, "").replace(/\b\w/g, c => c.toUpperCase());
    const ownEd = edOf(name), otherEd = o.title ? edOf(o.title) : o.edition || ownEd, sameEd = otherEd === ownEd;
    const label = e => (e || "Standard").replace(/ Edition$/, "");
    if (!sameEd) subject = subjectOf(p, noConsoles(name).replace(EDITION_NAME, "").replace(/[\s:\-–—|,]+$/, ""));
    stores = [{ ...own, edition: sameEd ? "" : label(ownEd) }, { ...o, edition: sameEd ? "" : label(otherEd) }];
    // one price for both only when it's the same edition: "Digital Deluxe Edition is $39.99 on PlayStation and Xbox"
    // would be wrong for a plain game on Xbox
    same = sameEd && own.price.toFixed(2) === o.price.toFixed(2);
    if (!same) stores.sort((a, b) => a.price - b.price);
  }
  const all = f => stores.every(x => f(x) && f(x) === f(stores[0])) ? f(stores[0]) : "";
  const subs = stores.map(x => x.sub).filter(Boolean).map(x => x.replace(/^PS Plus\b/, "PS+"));
  return { subject, stores, same, two: stores.length > 1, ends: all(x => x.ends && Date.parse(x.ends) ? day(x.ends) : ""),
    pct: Math.max(...stores.map(x => x.pct)), samePct: stores.every(x => x.pct === stores[0].pct), also: subs.length ? "Also on " + subs.join(" and ") : "" };
}
const storeNames = d => d.stores.map(x => PLAT[x.plat].name).join(" and ");
const offOf = d => (d.samePct ? "" : "up to ") + d.pct + "% off";
const priceOf = x => money(x.price, x.currency);
// what follows a store's price, in brackets: its edition, and its discount unless both stores' is the same and said once
const notes = (...x) => x.some(Boolean) ? " (" + x.filter(Boolean).join(", ") + ")" : "";
// A deal post's first paragraphs (Pinterest has its own: TEXTS below). link(url): the links, when the text has them.
//   one store:        "Mortal Kombat 11 is $5.99 on PlayStation (90% off)."
//   both, same price: "Mortal Kombat 11 is $5.99 on PlayStation and Xbox (90% off)." / "" / "PS: <link>" / "Xbox: <link>"
//   both, not same:   "Mortal Kombat 11 is on sale on PlayStation and Xbox." / "" / "PlayStation: $5.99 (90% off)" / "<link>"
//                     / "" / "Xbox: $8.99 (85% off)" / "<link>", with the editions when they differ: "$8.99 (Deluxe, 85% off)"
//   the same discount: said once: "Mortal Kombat 11 is 90% off on PlayStation and Xbox." / "" / "PlayStation: $5.99" / "<link>" / …
function dealBody(d, link) {
  const [a] = d.stores;
  if (d.same) return [d.subject + " is " + priceOf(a) + " on " + storeNames(d) + " (" + offOf(d) + ")."]
    .concat(d.two && link ? [d.stores.map(x => (x.plat === "ps" ? "PS" : PLAT[x.plat].name) + ": " + link(x.url)).join("\n")] : []);
  const rows = d.stores.map(x => PLAT[x.plat].name + ": " + priceOf(x) + notes(x.edition, !d.samePct && x.pct + "% off") + (link ? "\n" + link(x.url) : ""));
  return [d.subject + " is " + (d.samePct ? offOf(d) : "on sale") + " on " + storeNames(d) + "."].concat(link ? rows : [rows.join("\n")]);
}
// "Ends Jan 5". Never the full price (the price and the discount say enough) or the Metascore (it only helps pick the deals: jobs/deal-worth.js)
const factsOf = d => d.ends ? "Ends " + d.ends : "";
const hash = tags => tags.filter(Boolean).map(t => "#" + t).join(" ");
const storeTags = d => d.stores.map(x => PLAT[x.plat].name);
// paragraphs, a blank line between them; when too long for the network, without the hashtags, then the subscriptions,
// then the facts (never the prices or links)
function paras({ body, facts, also, link, tags }, max, len = graphemes) {
  const text = (...x) => x.flat().filter(Boolean).join("\n\n");
  return [text(body, facts, also, link, tags), text(body, facts, also, link), text(body, facts, link), text(body, link)].find((t, i) => i === 3 || len(t) <= max);
}
// X counts every link as 23 characters
const xlen = t => graphemes(t.replace(/https?:\/\/\S+/g, "x".repeat(23)));
// Each network's text of a deal post (SOCIAL.md shows them)
const bare = u => u.replace(/^https:\/\//, "");   // links in a text, as Bluesky and Threads show them
const TEXTS = {
  // one store: no link in the text, the link card is it. Both stores: a normal post with a picture, both links in its text
  // The hashtags matter most here: Bluesky's gaming and deal feeds collect posts by #GameDeals, the store's and #Gaming, and
  // that is how people who don't follow the account find it. Too long: the subscriptions go first, then the facts, the
  // game's own hashtag, and only then the others.
  bluesky(d, p, noLinks) {
    const body = dealBody(d, d.two && !noLinks ? u => bare(short(withUtm(u, "bluesky"))) : null), facts = factsOf(d);
    const found = ["GameDeals", ...storeTags(d), "Gaming"], tags = hash([p.gameTag, ...found]), text = (...x) => x.flat().filter(Boolean).join("\n\n");
    return [text(body, facts, d.also, tags), text(body, facts, tags), text(body, tags), text(body, hash(found)), text(body)].find((t, i) => i === 4 || graphemes(t) <= 300);
  },
  threads(d) { return paras({ body: dealBody(d, d.two ? u => bare(short(withUtm(u, "threads"))) : null), also: d.also,
    facts: d.ends ? "The sale ends " + d.ends + "." : "" }, 500); },
  facebook(d, p) { const link = u => short(withUtm(u, "facebook"));
    return paras({ body: dealBody(d, d.two ? link : null), facts: d.ends ? "The sale ends " + d.ends + "." : "", also: d.also,
      link: d.two ? "" : "See its price history: " + link(p.url), tags: hash(d.two ? storeTags(d) : [...storeTags(d), "GameDeals"]) }, 5000); },
  // links in captions aren't clickable on Instagram: point to the link in the bio
  instagram(d, p) { return paras({ body: dealBody(d, null), facts: factsOf(d), also: d.also, link: "Link in bio: gamedealtrack.com",
    tags: hash([p.gameTag, ...storeTags(d), ...d.stores.map(x => PLAT[x.plat].tags[1]), d.two ? "" : "GameDeals"].filter(Boolean).slice(0, IG_TAGS)) }, 2200); },
  x(d, p) { const link = u => withUtm(u, "x");
    return paras({ body: dealBody(d, d.two ? link : null), facts: factsOf(d), also: d.also, link: d.two ? "" : link(p.url),
      tags: hash(d.two ? storeTags(d) : PLAT[d.stores[0].plat].tags.slice(0, 2)) }, 280, xlen); },
  // found by search long after: a title and sentences with the words people search for
  pinterest(d) { const [a] = d.stores, at = x => PLAT[x.plat].name + notes(priceOf(x), x.edition, !d.samePct && x.pct + "% off");
    return (d.subject + (d.two ? " is " + (d.same || !d.samePct ? "on sale" : offOf(d)) + " on " + (d.same ? storeNames(d) + " at " + priceOf(a) + " (" + offOf(d) + ")." : d.stores.map(at).join(" and ") + ".") +
        " See price history and current prices on GameDealTrack."
      : " is on sale for " + storeNames(d) + " at " + priceOf(a) + " (" + offOf(d) + "). See its price history and current price on GameDealTrack.") +
      (d.also ? " " + d.also + "." : "")).slice(0, 500); }
};
const IG_TAGS = 5;   // Instagram's limit since December 2025
function pinTitle(d) {
  const end = d.two ? " Deal on " + d.stores.map(x => x.plat === "ps" ? "PS" : "Xbox").join(" and ") + ": " + (d.samePct ? "" : "Up to ") + d.pct + "% Off"
    : " " + storeNames(d) + " Deal: " + d.pct + "% Off";
  return (d.subject.length + end.length > 100 ? d.subject.slice(0, 99 - end.length).trim() + "…" : d.subject) + end;
}
// what a dry run prints: every network's text
function preview(p) {
  const d = dealOf(p);
  if (!d) return p.head + "\n" + p.line + "\n" + p.url;
  const br = brazilPost(p);
  return p.title + "\n" + Object.keys(TEXTS).map(n => "--- " + n + (n === "pinterest" ? "\n" + pinTitle(d) : "") + "\n" + TEXTS[n](d, p)).join("\n") +
    "\n--- x-br\n" + (br.no ? "(no post: " + br.no + ")" : brazilText(br));
}

// ---------- the account in Portuguese (X, Brazil) ----------
// The same deals as the other networks, but not on the same days, for who follows both accounts: one deal at each of
// X_BR_HOURS (the hours in Brasília), of those the other networks posted X_BR_AFTER days ago or more (brazilNext), on sale in
// Brazil's own stores, at their prices there: data/<xbox|ps>_prices_BR.json ({updatedAt, prices: {key: [price, regular
// price, ...]}, ends: {key: ms}}, the key a deal's own (g.key) on PlayStation, its product id on Xbox), read when the post
// goes out. A US price is never converted.
// Not in the text: the subscriptions (the deals say the US catalogs') and the franchise sale (its games' prices are the US ones).
const BR = { code: "BR", currency: "BRL", tz: "America/Sao_Paulo" }, BR_MIN_PCT = 30, BR_MAX_AGE = 48 * 3600e3;
const X_BR_HOURS = String(env.X_BR_HOURS || "12,19").split(",").map(Number), X_BR_AFTER = Number(env.X_BR_AFTER_DAYS || 2);
const X_BR_LATE = 3;   // hours a post may be late (a run that didn't start, a failed post): after that, the next time
const brFiles = {};
// a store's price of a game in Brazil, or why it can't be posted: { price, msrp, pct, ends } or { no }
function brazilPrice(plat, ids) {
  if (!(plat in brFiles)) brFiles[plat] = load(plat + "_prices_" + BR.code + ".json");
  const f = brFiles[plat];
  if (!f || !f.prices || f.currency !== BR.currency) return { no: "no price file for Brazil" };
  if (!(Date.now() - Date.parse(f.updatedAt) < BR_MAX_AGE)) return { no: "Brazil's prices are old (" + f.updatedAt + ")" };
  const k = ids.find(x => x && f.prices[x]);
  if (!k) return { no: "not sold in Brazil" };
  const price = Number(f.prices[k][0]), msrp = Number(f.prices[k][1]), end = Number((f.ends || {})[k]) || 0,
    ends = end < Date.now() + 365 * 864e5 ? end : 0;   // (the Xbox store's "no end" is a far year)
  if (!(price > 0) || !(msrp > price) || (ends && ends <= Date.now() + 3 * 3600e3)) return { no: "not on sale in Brazil" };
  const pct = pctOff({ price, msrp });
  return pct < BR_MIN_PCT ? { no: "only " + pct + "% off in Brazil" } : { price, msrp, pct, ends: ends ? new Date(ends).toISOString() : "" };
}
// the post for Brazil: the same one, with Brazil's prices, naming the stores that have it on sale there; { no } without any
function brazilPost(p) {
  if (!p.deal) return { no: "only deals are posted in Portuguese" };
  const plat = p.plat === "ps" || p.store === "ps" ? "ps" : "xbox", o = p.other, name = p.name || String(p.title).replace(/ – \d+% off \((Xbox|PlayStation)\)$/, "");
  const own = brazilPrice(plat, [p.rkey, p.key]), other = o ? brazilPrice(o.plat, [o.rkey, o.id]) : null;
  const both = !own.no && other && !other.no;
  if (own.no && (!other || other.no)) return { no: own.no };
  const deal = x => ({ price: x.price, msrp: x.msrp, currency: BR.currency, pct: x.pct, ends: x.ends, sub: "" });
  const q = own.no ? Object.assign({}, p, { plat: o.plat, store: o.plat, name: o.title || name, url: o.url, deal: deal(other), other: null })
    : Object.assign({}, p, { plat, name, deal: deal(own), other: both ? Object.assign({}, o, deal(other)) : null });
  // the deal's picture has the logos of the stores named in the English post: other stores, the plain art
  if (!!q.other !== !!(o && !(o.ends && !(Date.parse(o.ends) > Date.now()))) || own.no) delete q.pics;
  return q;
}
// "Halo: Reach está por R$ 49,97 no Xbox (75% de desconto)." and the rest, as the English post on X (dealBody, TEXTS.x)
function brazilText(q) {
  const d = dealOf(q);
  // the stores' prices in reais are often a few centavos apart (R$ 89,97 and R$ 89,98): one price then, the higher
  const top = Math.max(...d.stores.map(x => x.price));
  if (d.two && d.samePct && d.stores.every(x => !x.edition && top - x.price < .105)) { d.same = true; d.stores.forEach(x => { x.price = top; }); }
  const [a] = d.stores, on = d.stores.map(x => "no " + PLAT[x.plat].name).join(" e ");
  const price = x => "R$ " + new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(x.price);
  const link = u => withUtm(u.replace(SITE + "/", SITE + "/pt/"), "x-br") + "&region=" + BR.code;   // (the site's page in Portuguese; region: the prices it shows)
  const until = x => x.ends ? new Date(x.ends).toLocaleDateString("pt-BR", { day: "numeric", month: "long", timeZone: BR.tz }) : "";
  const ends = d.stores.every(x => until(x) && until(x) === until(a)) ? "Oferta até " + until(a).replace(/^1 /, "1º ") + "." : "";
  let body;
  if (d.same) body = [d.subject + " está por " + price(a) + " " + on + " (" + (d.samePct ? "" : "até ") + d.pct + "% de desconto)."]
    .concat(d.two ? [d.stores.map(x => (x.plat === "ps" ? "PS" : PLAT[x.plat].name) + ": " + link(x.url)).join("\n")] : []);
  else body = [d.subject + (d.samePct ? " está com " + d.pct + "% de desconto " : " está em promoção ") + on + "."].concat(d.stores.map(x => PLAT[x.plat].name + ": " + price(x) +
    notes(x.edition.replace(/^Standard$/, "Padrão"), !d.samePct && x.pct + "% de desconto") + "\n" + link(x.url)));
  return paras({ body, facts: ends, also: "", link: d.two ? "" : link(q.url),
    tags: hash(d.two ? storeTags(d) : [PLAT[a.plat].name, a.plat === "ps" ? "PlayStationBR" : "XboxBR"]) }, 280, xlen);
}

// ---------- short links ----------
// gamedealtrack.com/go/<code>: the site's own short links (functions/go in the site) for the links in a post's text on
// Bluesky and Facebook. The site's own address reads better than a link shortener's (and X's posts go through Buffer,
// which shortens them with buff.ly). Each code is a file, data/go/<code> (the address it leads to), uploaded at once so
// it works the moment the post is up; the same address always gets the same code. The full address when it can't be
// uploaded (no R2: a local run).
function short(url) {
  if (!url.startsWith(SITE + "/") || (!DRY && !env.R2)) return url;
  const code = BigInt("0x" + crypto.createHash("sha256").update(url).digest("hex").slice(0, 15)).toString(36).padStart(8, "0").slice(-7);
  if (DRY) return SITE + "/go/" + code;   // what it would be: nothing is sent, so nothing is uploaded
  const file = path.join(DATA, "go", code);
  try {
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, url);
      require("child_process").execFileSync("aws", ["s3", "cp", file, "s3://ggdata/data/go/" + code, "--content-type", "text/plain",
        "--endpoint-url", env.R2, "--only-show-errors"]);
    }
    return SITE + "/go/" + code;
  } catch (e) { console.log("  short link for " + url + " failed (" + e.message + "): the full address instead"); return url; }
}

// the game's own hashtag: its name without edition words, publisher brands or a bundle's second game, the subtitle only
// when the name is one word ("#Cyberpunk2077", "#GrandTheftAutoV", "#BatmanArkhamKnight", "#MaddenNFL27", "#FinalFantasyVIIRebirth";
// "#KnightsOfTheOldRepublic" for "Star Wars: Knights of the Old Republic"), "" when that's too short or long to be one
function gameTag(title) {
  const parts = noConsoles(title).replace(/ \+ .*$/, "").replace(EDITION_WORDS, " ").replace(/^\s*ea sports fc\b/i, "EA FC")
    .replace(/^\s*(ea sports|tom clancy[’']s|sid meier[’']s)\s+/i, "")
    .split(/:| - | – | — /).map(x => x.trim()).filter(Boolean);
  let main = parts[1] && BRANDS.has(words(parts[0]).trim()) ? parts[1] : parts[0] || "";
  if (parts[1] && !/\s/.test(main) && main === parts[0]) main += " " + parts[1];
  // words in capitals read as words ("FINAL FANTASY" -> FinalFantasy), not short ones or numerals ("NFL", "VII")
  const tag = main.normalize("NFKD").replace(/[^A-Za-z0-9\s]/g, "").split(/\s+/).filter(Boolean)
    .map(w => w.length > 3 && w === w.toUpperCase() && !/^[IVX]+$/.test(w) ? w[0] + w.slice(1).toLowerCase() : w[0].toUpperCase() + w.slice(1)).join("");
  return tag.length >= 3 && tag.length <= 30 && /[A-Za-z]/.test(tag) ? tag : "";
}
// how a deal post names the game, at the start: its name as the store writes it, without trademark signs or a platform
// in brackets (no hashtag: the game's own goes with the post's other hashtags). A franchise post isn't a deal: it keeps
// its own text.
// "Standard Edition" is left out too: a game's plain name says it
const subjectOf = (p, name) => { const n = noConsoles(name); return n.replace(/\s*[-–—:|,(]?\s*\b(digital )?standard( digital)? edition\)?\s*$/i, "") || n; };
// one deal's post (and its picture's facts: jobs/social-card.js deals)
function dealPost(plat, g) {
  const p = { price: Number(g.price), msrp: Number(g.msrp), currency: g.currency || "USD" }, pct = pctOff(p);
  const sub = subLine(plat, g.tiers), other = otherDeal(plat, g.title);
  return { plat, key: g.productId, rkey: g.key || "", name: g.title, title: noConsoles(g.title) + " – " + pct + "% off (" + PLAT[plat].name + ")", head: dealText(plat, noConsoles(g.title), p.price, p.currency, pct, g.saleEnds), line: sub,
    url: pageUrl(plat, g.productId, g.title), image: fullImg(g.sq || g.image), poster: fullImg(g.image), hero: heroOf(plat, g.productId), tags: PLAT[plat].tags, gameTag: gameTag(g.title), ends: g.saleEnds || "",
    deal: { price: p.price, msrp: p.msrp, currency: p.currency, pct, ends: g.saleEnds || "", sub },   // for its pictures (jobs/social-card.js deals)
    other };
}
// ---------- trending: the store's charts, rising games and the news ----------
// Which deals are worth a post, and their order: jobs/deal-worth.js. It needs a game's place in the store's charts and the
// game news, read here.
// the store's lists in <plat>_home.json that count as its charts, and how much each counts
const CHARTS = { bestselling: 1, popular: 1, played: .8, trendsale: .8, newrel: .4, wished: .4 };
const CHART_DEPTH = 15, CHART_KEEP_H = 72;
// the sports games that come out every year: they top the charts all year round, so they'd take most days' posts. At most
// SPORTS_WEEKLY of them a week on each store, only at their lowest price yet or SPORTS_MIN_PCT off, and no neutral Metascore
// (they rarely have one) to carry them
const SPORTS = /\b(madden nfl|ea sports fc|fifa \d|college football \d|nba 2k|mlb the show|wwe 2k|nhl \d|ufc \d|pga tour 2k|f1 ?\d\d|nascar|top spin 2k|tiger woods)/i;
const SPORTS_WEEKLY = Number(env.SOCIAL_SPORTS_WEEKLY || 1), SPORTS_MIN_PCT = 60;
const SELLING = ["bestselling", "popular", "played"];   // the charts that say people are buying or playing a game
// game news: the feeds the site's headlines page reads (gtracker lib/news.js, English). Each store run adds what it
// reads to data/social/<plat>-news.json and keeps NEWS_KEEP_DAYS of it: a feed holds only its last few days, and talk
// of a coming game (a remake leaked, a sequel rumoured) should still lift the series' older games when they go on sale
// a week later
const NEWS_FEEDS = ["https://feeds.feedburner.com/ign/games-all", "https://www.gamespot.com/feeds/game-news", "https://www.eurogamer.net/feed",
  "https://www.polygon.com/rss/index.xml", "https://news.xbox.com/en-us/feed/", "https://www.purexbox.com/feeds/latest",
  "https://www.windowscentral.com/feeds/tag/xbox", "https://blog.playstation.com/feed/", "https://www.pushsquare.com/feeds/latest",
  "https://www.playstationlifestyle.net/feed/",
  // leaks and rumours ("a remake leaked", "a reveal soon"), Japanese series, and one more big site
  "https://www.videogameschronicle.com/feed/", "https://insider-gaming.com/feed/", "https://www.gematsu.com/feed", "https://www.gamesradar.com/feeds.xml"];
const NEWS_FULL = 4;   // sites naming a game (or its series' next game) for the most news credit
// Reddit (REDDIT_CLIENT_ID: an "installed app"'s client id; skipped without it): the week's top posts of these
// subreddits, read through Reddit's API with an app-only login (no user). Leaks and rumours often show up there first,
// and a post's upvotes say how much people care: posts under REDDIT_MIN_SCORE are left out, and a post counts more the
// more upvotes it has. Each subreddit counts as a site.
const REDDIT_SUBS = ["GamingLeaksAndRumours", "Games", "xbox", "PS5"];
const REDDIT_MIN_SCORE = Number(env.REDDIT_MIN_SCORE || 300);
const REDDIT_UA = "script:gamedealtrack-news:1.0 (by gamedealtrack.com)";
const NEWS_KEEP_DAYS = 14;
const clamp01 = x => Math.max(0, Math.min(1, x));
const unxml = s => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, "").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(n))
  .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCharCode(parseInt(n, 16))).replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
async function readNews(plat) {
  const file = "social/" + plat + "-news.json", keep = Date.now() - NEWS_KEEP_DAYS * 864e5;
  const items = (read(file, { items: [] }).items || []).filter(it => Date.parse(it.at) > keep);
  const seen = new Set(items.map(it => it.t)), before = items.length;
  await Promise.all(NEWS_FEEDS.map(async u => {
    const src = new URL(u).hostname.replace(/^(www|feeds|blog|news)\./, "");
    try {
      const r = await fetch(u, { headers: { "user-agent": "Mozilla/5.0 (compatible; GameDealTrack)" }, signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      for (const it of (await r.text()).match(/<(item|entry)\b[\s\S]*?<\/(item|entry)>/g) || []) {
        const t = unxml((it.match(/<title[^>]*>([\s\S]*?)<\/title>/) || [])[1] || ""), d = Date.parse(unxml((it.match(/<(pubDate|published|updated|dc:date)>([\s\S]*?)<\//) || [])[2] || ""));
        if (t && d > keep && !seen.has(t)) { seen.add(t); items.push({ src, t, at: new Date(d).toISOString() }); }
      }
    } catch (e) { console.log("News feed " + src + ": " + e.message); }
  }));
  if (env.REDDIT_CLIENT_ID) await readReddit(items, keep).catch(e => console.log("Reddit: " + e.message));
  write(file, { items });
  console.log("News: " + items.length + " headlines from the last " + NEWS_KEEP_DAYS + " days (" + (items.length - before) + " new)");
  return items;
}
// Reddit's app-only login for an installed app: its client id and no password, and a device id (one that says "don't
// track this device" is allowed); the token lasts an hour, longer than a run
async function readReddit(items, keep) {
  const auth = "Basic " + Buffer.from(env.REDDIT_CLIENT_ID + ":").toString("base64");
  const r = await fetch("https://www.reddit.com/api/v1/access_token", { method: "POST", signal: AbortSignal.timeout(10000),
    headers: { authorization: auth, "user-agent": REDDIT_UA, "content-type": "application/x-www-form-urlencoded" },
    body: "grant_type=" + encodeURIComponent("https://oauth.reddit.com/grants/installed_client") + "&device_id=DO_NOT_TRACK_THIS_DEVICE" });
  const tok = r.ok ? await r.json().catch(() => ({})) : {};
  if (!tok.access_token) throw new Error("no token (HTTP " + r.status + (tok.error ? ", " + tok.error : "") + ")");
  const byKey = new Map(items.filter(it => it.score).map(it => [it.src + "|" + it.t, it]));
  let n = 0;
  for (const sub of REDDIT_SUBS) {
    try {
      const res = await fetch("https://oauth.reddit.com/r/" + sub + "/top?t=week&limit=100&raw_json=1", { signal: AbortSignal.timeout(10000),
        headers: { authorization: "Bearer " + tok.access_token, "user-agent": REDDIT_UA } });
      if (!res.ok) throw new Error("HTTP " + res.status);
      for (const c of ((await res.json()).data || {}).children || []) {
        const d = c.data || {}, at = (d.created_utc || 0) * 1000, src = "reddit/" + sub;
        if (!d.title || d.stickied || d.over_18 || at <= keep || (d.score || 0) < REDDIT_MIN_SCORE) continue;
        const old = byKey.get(src + "|" + d.title);
        if (old) { old.score = d.score; continue; }   // a post seen before: today's upvotes
        const it = { src, t: d.title, at: new Date(at).toISOString(), score: d.score };
        items.push(it); byKey.set(src + "|" + d.title, it); n++;
      }
    } catch (e) { console.log("Reddit r/" + sub + ": " + e.message); }
  }
  console.log("Reddit: " + n + " new posts with " + REDDIT_MIN_SCORE + "+ upvotes from r/" + REDDIT_SUBS.join(", r/"));
}
// a deal's news, 0 to 1: headlines naming the game, and (counting 70% as much) headlines about a new game in its series:
// its name followed by a number or remake/remaster/reboot/sequel/revival/game, or after "next"/"new" ("GTA 6",
// "KOTOR Remake", "the next Mortal Kombat game"). Each site counts once, its newest headline: 1 in the last 2 days,
// .5 in the week, .25 before (a Reddit post more or less by its upvotes); NEWS_FULL or more make the most. Headlines about PS Plus or Game Pass don't count as
// naming a game that is in one (it's joining the subscription, not news of a sale); for its series they do ("KOTOR
// Remake leaks, day one on Game Pass").
function newsScorer(items) {
  const now = Date.now(), heads = items.map(it => {
    const age = (now - Date.parse(it.at)) / 864e5;
    // a Reddit post by its upvotes: half a headline at REDDIT_MIN_SCORE, a headline at 10 times that, 1.5 at 100 times
    const up = it.score ? Math.max(.5, Math.min(1.5, .5 + Math.log10(it.score / REDDIT_MIN_SCORE) / 2)) : 1;
    return { src: it.src, t: it.t, n: words(it.t), w: up * (age <= 2 ? 1 : age <= 7 ? .5 : .25), sub: /ps plus|playstation plus|game pass/i.test(it.t) };
  });
  const weight = hits => { const m = {}; hits.forEach(h => { m[h.src] = Math.max(m[h.src] || 0, h.w); }); return Object.values(m).reduce((a, b) => a + b, 0); };
  const res = {};
  return (title, subbed) => {
    const full = newsTitle(title), series = seriesOf(title), k = full + "|" + series + "|" + (subbed ? 1 : 0);
    if (k in res) return res[k];
    const named = full.includes(" ") || full.length >= 6 ? heads.filter(h => !(h.sub && subbed) && h.n.includes(" " + full + " ")) : [];
    const re = series && new RegExp(" (" + series + " (\\d+|remake|remaster|remastered|reboot|sequel|revival|game)|(next|new) " + series + ") ");
    // (a headline can be both: "Star Wars: Knights of the Old Republic Remake" names the 2003 game and its remake; it
    // counts once, as naming the game, and still marks the series as in the news)
    // (the game's own number is the game, not a new one: "Cyberpunk 2077", "GTA 5")
    const own = series && (full.match(new RegExp("\\b" + series + " (\\d+)\\b")) || [])[1];
    const others = n => own ? n.split(" " + series + " " + own + " ").join(" ") : n;
    const newEntry = re ? heads.filter(h => re.test(others(h.n))) : [], fran = newEntry.filter(h => !named.includes(h));
    return res[k] = { score: clamp01(clamp01(weight(named) / NEWS_FULL) + .7 * clamp01(weight(fran) / NEWS_FULL)), named: named.map(h => h.t),
      series: newEntry.length ? series : "", fran: newEntry.map(h => h.t) };
  };
}
// the store's charts now and about a day ago. Each run saves every chart's order (data/social/<plat>-charts.json, the
// last CHART_KEEP_H hours); a game's chart score is mostly how far it climbed since the snapshot nearest a day old (a
// game new to a chart climbed from just below it), a little its place. Until there is a snapshot that old, only its place counts.
function chartScorer(plat) {
  const home = (load(plat + "_home.json") || {}).sections || {}, now = Date.now();
  const snap = { at: new Date(now).toISOString(), charts: {} };
  for (const c of Object.keys(CHARTS)) snap.charts[c] = (home[c] || []).slice(0, CHART_DEPTH).map(e => newsTitle(e.title));
  const file = "social/" + plat + "-charts.json";
  const snaps = (read(file, { snaps: [] }).snaps || []).filter(s => now - Date.parse(s.at) < CHART_KEEP_H * 3600e3);
  const old = snaps.filter(s => now - Date.parse(s.at) >= 18 * 3600e3)
    .sort((a, b) => Math.abs(now - Date.parse(a.at) - 864e5) - Math.abs(now - Date.parse(b.at) - 864e5))[0];
  snaps.push(snap);
  write(file, { snaps });
  console.log("Charts: " + Object.keys(CHARTS).map(c => c + " " + snap.charts[c].length).join(", ") +
              (old ? "; climbing since " + old.at.slice(0, 16) : "; no snapshot a day old yet (places only)"));
  const mc = {};
  for (const c of Object.keys(CHARTS)) (home[c] || []).forEach(e => { if (e.mc) mc[newsTitle(e.title)] = e.mc; });
  return {
    mc: k => mc[k] || 0,
    score: k => {
      let place = 0, climb = 0;
      const lists = [];
      for (const [c, w] of Object.entries(CHARTS)) {
        const i = snap.charts[c].indexOf(k);
        if (i < 0) continue;
        place += w * (1 - i / CHART_DEPTH);
        let up = 0;
        if (old && old.charts[c]) { const j = old.charts[c].indexOf(k); up = clamp01(((j < 0 ? CHART_DEPTH + 3 : j) - i) / 10); }
        climb += w * up;
        lists.push(c + " #" + (i + 1) + (up > 0 ? " ↑" : ""));
      }
      return { sells: SELLING.some(c => snap.charts[c].includes(k)), score: old ? clamp01(.35 * place / 2.5 + .65 * climb / 1.5) : clamp01(place / 2.5), lists };
    }
  };
}
async function dealPosts(plat) {
  // the queue holds at most a day's posts per store: the room left is what this run picks (a game it doesn't pick
  // isn't remembered, so a later run can still post it)
  const sent = read("social/sent.json", { sent: {} }).sent || {};
  const waiting = (read("social/" + plat + "-queue.json", { items: [] }).items || []).filter(it => !sent[it.id] && !stale(it)).length;
  const room = DRY ? DAILY : Math.max(0, DAILY - waiting);   // (a dry run shows a whole day's picks)
  console.log("Social " + plat + ": " + waiting + " waiting in the queue, room for " + room + " (at most " + DAILY + " a day)");
  const posted = read("social/" + plat + "-posted.json", {});
  // the other store's picks too: a post names both stores when the game is on sale on both, so the same game picked by
  // the other store's run a day later was a second post of the same deal (Resident Evil 2: PlayStation on Dec 14, Xbox
  // on Dec 15). Its file is the one its last run uploaded (each run downloads every store's files).
  const otherPosted = read("social/" + OTHER[plat] + "-posted.json", {});
  const cutoff = new Date(Date.now() - REPOST_DAYS * 864e5).toISOString().slice(0, 10);
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const sportsThisWeek = Object.keys(posted).filter(k => k.startsWith("sport:") && posted[k] > weekAgo).length;
  const charts = chartScorer(plat), news = newsScorer(await readNews(plat));
  const sales = read(plat + "_sales.json", { games: [] }).games || [];
  // a game's editions on sale, with their release dates: a later edition ("Fallout 4: Game of the Year Edition", 2017)
  // has its own store date, younger than the game (2015)
  const relsOf = {};
  sales.forEach(g => { const t = Date.parse(g.released || g.releaseDate), k = gameKey(g.title || "");
    if (k && t && Number(String(g.released || g.releaseDate).slice(0, 4)) < 9000) (relsOf[k] = relsOf[k] || []).push(t); });
  // the earliest edition within 5 years of this one: a remake of the same name ("Dead Space", 2023 and 2008) is its own game
  const firstRel = (k, t) => (relsOf[k] || []).reduce((m, x) => x < m && t - x < 5 * 365.25 * 864e5 ? x : m, t);
  // A re-release has a store date of its own ("The Division - Definitive Edition", 2026), so the game's first release comes
  // from the stores' full lists (jobs/lists.js: <plat>_xref.json, {game: [Metascore, first release]}): the later of the two
  // stores' (an old game only one of them sells may just share the name). Not for REMADE games, whose old version is sold
  // under the same name.
  const xref = [plat, OTHER[plat]].map(p => (load(p + "_xref.json") || {}).g || {});
  const xrefOf = title => { const k = editionKey(title), e = REMADE.has(k) ? [] : xref.map(x => x[k]).filter(Boolean);
    return { mc: (e.find(x => x[0]) || [0])[0], rel: Math.max(0, ...e.map(x => x[1] || 0)) }; };
  // the series posted lately, on either store: "s:resident evil"
  const seriesCutoff = new Date(Date.now() - SERIES_DAYS * 864e5).toISOString().slice(0, 10);
  const seriesUsed = new Set([posted, otherPosted].flatMap(m => Object.keys(m).filter(k => k.startsWith("s:") && m[k] > seriesCutoff)));
  const candidates = sales.filter(g => {
    const price = Number(g.price) || 0, msrp = Number(g.msrp) || 0;
    if (!g.productId || !g.title || !(price > 0) || !(msrp > price) || ADDON_TITLE.test(g.title)) return false;
    if (g.pc) return false;   // PC-only games (Xbox's Windows-only titles) aren't console deals
    if (g.saleEnds && Date.parse(g.saleEnds) <= Date.now() + 6 * 3600e3) return false;   // not one about to end
    if ((posted[g.productId] || "") > cutoff || (posted["t:" + gameKey(g.title)] || "") > cutoff) return false;
    if ((otherPosted["t:" + gameKey(g.title)] || "") > cutoff || (otherPosted["e:" + editionKey(g.title)] || "") > cutoff) return false;
    const pct = (1 - price / msrp) * 100;
    g.sport = SPORTS.test(g.title);
    if (g.sport && (sportsThisWeek >= SPORTS_WEEKLY || !(g.atLow || pct >= SPORTS_MIN_PCT))) return false;
    return editionRank(g.title) < 3;   // two games in one listing ("Far Cry 4 + Far Cry Primal Bundle") aren't one game's deal
  });
  // each game is judged by its normal edition when that is on sale (people look for "Red Dead Redemption 2", not its
  // Ultimate Edition), else by the smallest other edition: a deep cut on a Deluxe Edition doesn't stand in for a poor one
  // on the game itself
  const byKey = new Map();
  candidates.forEach(g => { const k = gameKey(g.title), h = byKey.get(k), d = h ? editionRank(g.title) - editionRank(h.title) || g.msrp - h.msrp : -1; if (d < 0) byKey.set(k, g); });
  const no = {}, games = [], refused = [];
  for (const g of byKey.values()) {
    if ((1 - g.price / g.msrp) * 100 < 30) continue;   // the smallest discount any game is posted at (deal-worth.js)
    g.rev = reviewsOf(plat, g.productId);
    const k = newsTitle(g.title);
    if (!g.rev.mc) g.rev.mc = charts.mc(k);
    const own = Date.parse(g.released || g.releaseDate);   // the store's date, when the game page has none
    if (!g.rev.rel && own && Number(String(g.released || g.releaseDate).slice(0, 4)) < 9000) g.rev.rel = own;
    if (g.rev.rel) g.rev.rel = firstRel(gameKey(g.title), g.rev.rel);
    const x = xrefOf(g.title);
    if (x.rel && (!g.rev.rel || x.rel < g.rev.rel)) g.rev.rel = x.rel;
    if (!g.rev.mc) g.rev.mc = x.mc;
    g.chart = charts.score(k);
    g.news = news(g.title, (g.subs || []).length > 0 || (g.tiers || []).length > 0);
    const o = otherDeal(plat, g.title);   // as popular as on the store where it has the most ratings, when both have it on sale
    const w = worth({ plat, title: g.title, price: Number(g.price), msrp: Number(g.msrp), lowEver: Number(g.lowEver) || 0, newLow: !!g.atLow,
      mc: g.rev.mc, rc: g.rev.rc, otherRc: o ? reviewsOf(o.plat, o.id).rc : 0, age: g.rev.rel ? (Date.now() - g.rev.rel) / (365.25 * 864e5) : null,
      sells: g.chart.sells, chart: g.chart.score, news: g.news.score, sport: g.sport });
    g.score = w.score; g.why = w.no || "worth it";
    if (w.no) { no[w.no] = (no[w.no] || 0) + 1; refused.push(g); } else games.push(g);
  }
  games.sort((a, b) => b.score - a.score || b.rev.mc - a.rev.mc);
  const picked = [];
  let sports = sportsThisWeek;
  for (const g of games) {
    if (picked.length >= room) break;
    const s = seriesOf(g.title), sk = s && "s:" + s;
    if (g.sport && sports >= SPORTS_WEEKLY) { g.why = "a yearly sports game was posted this week"; continue; }
    if (sk && seriesUsed.has(sk)) { g.why = "its series was posted in the last " + SERIES_DAYS + " days"; continue; }
    if (g.sport) sports++;
    if (sk) seriesUsed.add(sk);
    picked.push(g);
  }
  // why each game would be picked, the next few, and the best of those refused: a dry run shows them without posting
  const line = (g, mark) => console.log(mark + " " + g.score.toFixed(3) + "  " + g.title + "  " + pctOff({ price: +g.price, msrp: +g.msrp }) + "% off" +
    "  MC " + (g.rev.mc || "?") + ", " + (g.rev.rc || 0) + " ratings, " + (g.rev.rel ? new Date(g.rev.rel).getUTCFullYear() : "year unknown") + ", " + g.why + (g.sport ? ", sports" : "") +
    (g.chart.lists.length ? "; charts: " + g.chart.lists.join(", ") : "") +
    (g.news.named.length ? "; news: " + g.news.named.length + " (" + g.news.named[0] + ")" : "") +
    (g.news.series ? "; " + g.news.series + " series: " + g.news.fran.length + " (" + g.news.fran[0] + ")" : ""));
  picked.forEach(g => line(g, "  picked "));
  games.filter(g => !picked.includes(g)).slice(0, 8).forEach(g => line(g, "  next   "));
  refused.sort((a, b) => b.score - a.score).slice(0, 12).forEach(g => line(g, "  refused"));
  console.log("Deals " + plat + ": " + games.length + " worth a post of " + byKey.size + " games; refused: " +
              (Object.keys(no).sort((a, b) => no[b] - no[a]).map(k => no[k] + " " + k).join(", ") || "none"));
  return {
    posts: picked.map(g => dealPost(plat, g)),
    remember: keys => { picked.filter(g => keys.includes(g.productId)).forEach(g => { posted[g.productId] = posted["t:" + gameKey(g.title)] = today();
        posted["e:" + editionKey(g.title)] = today();   // the key both stores share (series.js), for the other store's runs
        if (seriesOf(g.title)) posted["s:" + seriesOf(g.title)] = today();
        if (g.sport) posted["sport:" + g.productId] = today(); });
      Object.keys(posted).forEach(k => { if (posted[k] < cutoff) delete posted[k]; });
      write("social/" + plat + "-posted.json", posted); }
  };
}

// the week's franchise sale on each store (jobs/franchise.js picks it, jobs/franchise-card.js draws it and writes
// data/social/franchise-<plat>.json): "The Resident Evil franchise is on sale on Xbox: 6 games", the games by
// price, when the sale ends; its link the site's short /<store>/franchise/<slug> (the store's search, those games on sale)
function franchisePosts() {
  const posted = read("social/franchise-posted.json", {}), posts = [];
  const only = env.FRANCHISE_STORE;   // a manual run for one store: the other's file is last week's
  for (const plat of ["xbox", "ps"].filter(p => !only || only === "both" || p === only)) {
    const { fr, pics } = read("social/franchise-" + plat + ".json", {});
    if (!fr || !pics) continue;
    const key = plat + ":" + fr.key, last = posted[key];
    if (last && Date.now() - Date.parse(last) < 30 * 864e5 && env.SOCIAL_FORCE !== "1") continue;   // queued already (jobs/franchise.js: 60 days)
    const F = require("./franchise.js"), store = PLAT[plat].name, n = fr.games.length;
    const lines = F.priceLines(fr), ends = fr.ends ? "Sale ends " + F.fmtDay(fr.ends) + "." : "";
    const tag = gameTag(fr.name) || fr.name.replace(/[^A-Za-z0-9]/g, ""), deals = plat === "ps" ? "PlayStationDeals" : "XboxDeals";
    posts.push({ key, store: plat, title: fr.name + " games on sale on " + store, list: true,   // its text ends in a list of games
      head: "The " + fr.name + " franchise is on sale on " + store + ": " + n + " games",
      line: "\n" + lines.join("\n") + (ends ? "\n\n" + ends : ""),
      url: F.franchiseUrl(fr), image: fr.games[0].image, ends: fr.ends, gameTag: tag, tags: [tag, deals, "GameDeals"],
      igTags: [tag, deals, "GameDeals", plat === "ps" ? "PS5" : "Xbox", "Gaming"],
      desc: n + " games on sale. Prices, price history and where to play on GameDealTrack",
      pin: { title: n + " " + fr.name + " games on sale on " + store,
        description: lines.map(l => l.replace(/: (\S+)$/, " for $1")).join(", ") + "." + (ends ? " " + ends : "") + "\n#" + tag + " #" + deals },
      card: pics });
  }
  return { posts, remember: keys => { keys.forEach(k => { posted[k] = new Date().toISOString(); }); write("social/franchise-posted.json", posted); } };
}

// ---------- the networks ----------

const graphemes = s => [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)].length;
function fit(parts, max) {   // head, line and hashtags; when too long, without the hashtags, then shortening the line
  let [head, line, tail] = parts;
  const text = () => [head, line, tail].filter(Boolean).join("\n");
  if (graphemes(text()) > max) tail = "";   // the hashtags go first, then the line's last parts
  while (graphemes(text()) > max && line.includes("\n")) line = line.split("\n").slice(0, -1).join("\n");
  return text();
}
async function ok(res, what) {
  const body = await res.text();
  if (!res.ok) throw new Error(what + " " + res.status + ": " + body.slice(0, 300));
  try { return JSON.parse(body); } catch (e) { return body; }
}

// Threads' token lasts 60 days and can only be renewed (for another 60) once it's a day old. The current one is kept in R2 at
// private/threads-token.json (outside data/, which the site serves; the bucket isn't public), with a fingerprint of the
// THREADS_TOKEN secret it came from: a new secret (a new token made by hand) takes over from it.
let threadsCache = null;
async function threadsToken() {
  if (threadsCache) return threadsCache;
  const KEY = "s3://ggdata/private/threads-token.json", tmp = path.join(require("os").tmpdir(), "threads-token.json");
  const from = crypto.createHash("sha256").update(env.THREADS_TOKEN).digest("hex").slice(0, 16), cp = (a, b) =>
    require("child_process").execFileSync("aws", ["s3", "cp", a, b, "--endpoint-url", env.R2, "--only-show-errors"], { stdio: "pipe" });
  let kept = null;
  if (env.R2) try { cp(KEY, tmp); kept = JSON.parse(fs.readFileSync(tmp, "utf8")); } catch (e) {}
  const cur = kept && kept.from === from && kept.token ? kept : { from, token: env.THREADS_TOKEN, at: 0 };
  threadsCache = cur.token;
  if (DRY || !env.R2) return threadsCache;
  // a new secret is saved there at once (not renewed yet: at 0), as the site's /stats reads the token from there too
  if (cur !== kept) try { fs.writeFileSync(tmp, JSON.stringify(cur)); cp(tmp, KEY); } catch (e) { console.log("  Threads token not saved: " + e.message); }
  if (Date.now() - (cur.at || 0) < 7 * 864e5) return threadsCache;   // renewed at most once a week
  try {
    const r = await ok(await fetch("https://graph.threads.net/refresh_access_token?" + new URLSearchParams({ grant_type: "th_refresh_token", access_token: cur.token })), "Threads token");
    if (r.access_token) {
      threadsCache = r.access_token;
      fs.writeFileSync(tmp, JSON.stringify({ from, token: r.access_token, at: Date.now(), expires: Date.now() + (r.expires_in || 0) * 1000 }));
      cp(tmp, KEY);
      console.log("  Threads token renewed (" + Math.round((r.expires_in || 0) / 86400) + " days)");
    }
  } catch (e) { console.log("  Threads token not renewed (" + e.message + "): the current one until it runs out"); }
  try { fs.unlinkSync(tmp); } catch (e) {}
  return threadsCache;
}

const NETWORKS = {
  bluesky: {
    ready: () => env.BSKY_HANDLE && env.BSKY_APP_PASSWORD,
    async post(p) {
      const host = env.BSKY_PDS || "https://bsky.social";
      const s = await ok(await fetch(host + "/xrpc/com.atproto.server.createSession", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ identifier: env.BSKY_HANDLE, password: env.BSKY_APP_PASSWORD }) }), "Bluesky login");
      const auth = { authorization: "Bearer " + s.accessJwt };
      // the hashtags Bluesky's gaming and deal feeds collect posts by, and the game's own (people follow game tags); more,
      // unseen, in the post's tags (search and feeds read them too)
      const store = p.store || (p.plat === "ps" || /PlayStation/.test(p.tags.join(" ")) ? "ps" : "xbox");
      const d = dealOf(p), two = !!d && d.two;   // a post naming both stores: both stores' tags
      const hidden = (two ? ["XboxDeals", "PSDeals", "XboxSeriesX", "PS5"] : [store === "ps" ? "PSDeals" : "XboxDeals", store === "ps" ? "PS5" : "XboxSeriesX"]).concat(["VideoGames", "GamingDeals"]);
      // both stores: a normal post, its picture and both links in the text (over 300 characters even so, when a short link
      // couldn't be made: without them, on a link card)
      let text = d ? TEXTS.bluesky(d, p) : fit([p.head, p.line, (p.list ? "\n" : "") + hash([p.gameTag, "GameDeals", store === "ps" ? "PlayStation" : "Xbox", "Gaming"])], 300);
      let normal = two;
      if (d && graphemes(text) > 300) { normal = false; text = TEXTS.bluesky(d, p, true); }
      // hashtags and links as facets (byte offsets), so they're clickable
      const facets = [], enc = new TextEncoder(), at = (m, feature) => {
        const start = enc.encode(text.slice(0, m.index)).length;
        facets.push({ index: { byteStart: start, byteEnd: start + enc.encode(m[0]).length }, features: [feature] });
      };
      for (const m of text.matchAll(/(^|\s)(#\w+)/g)) at({ index: m.index + m[1].length, 0: m[2] }, { $type: "app.bsky.richtext.facet#tag", tag: m[2].slice(1) });
      for (const m of text.matchAll(/(?:https:\/\/)?gamedealtrack\.com\/\S+/g)) at(m, { $type: "app.bsky.richtext.facet#link", uri: m[0].startsWith("https://") ? m[0] : "https://" + m[0] });
      let embed = null;
      if (normal) {
        try {
          const u = pic(p, 1600, "wide"), get = async a => { const r = await fetch(a); if (!r.ok) throw new Error("HTTP " + r.status); return Buffer.from(await r.arrayBuffer()); };
          let bytes = await get(u);
          if (bytes.length > 950e3) bytes = await get(wide(u, 1200));   // Bluesky takes images under 1 MB
          const blob = await ok(await fetch(host + "/xrpc/com.atproto.repo.uploadBlob", { method: "POST",
            headers: Object.assign({ "content-type": "image/jpeg" }, auth), body: bytes }), "Bluesky image");
          embed = { $type: "app.bsky.embed.images", images: [{ image: blob.blob, alt: p.title,
            aspectRatio: (p.pics && p.pics.wide) || p.hero ? { width: 16, height: 9 } : { width: 1, height: 1 } }] };
        } catch (e) { console.log("  Bluesky: no picture (" + e.message + "): a link card instead"); }
      }
      const external = { uri: d ? withUtm(d.stores[0].url, "bluesky") : linkOf(p, "bluesky"), title: p.title, description: p.desc || "Price history, deal score and where to play on GameDealTrack" };
      if (!embed && (p.card || p.image)) {
        try {
          // the roundup's picture: from its file when this run has it (data/social/img), else from the site
          const card = p.card && (p.card.link || p.card.wide || p.card.tall), local = card && path.join(DATA, card.file);
          const img = local && fs.existsSync(local) ? null : await fetch(card ? card.url : pic(p, 1200, "link"));
          const bytes = img ? (img.ok ? Buffer.from(await img.arrayBuffer()) : null) : fs.readFileSync(local);
          if (bytes) {
            const blob = await ok(await fetch(host + "/xrpc/com.atproto.repo.uploadBlob", { method: "POST",
              headers: Object.assign({ "content-type": "image/jpeg" }, auth), body: bytes }), "Bluesky image");
            external.thumb = blob.blob;
          }
        } catch (e) { console.log("  Bluesky: no image (" + e.message + ")"); }
      }
      const r = await ok(await fetch(host + "/xrpc/com.atproto.repo.createRecord", { method: "POST", headers: Object.assign({ "content-type": "application/json" }, auth),
        body: JSON.stringify({ repo: s.did, collection: "app.bsky.feed.post", record: { $type: "app.bsky.feed.post", text, facets, tags: hidden, createdAt: new Date().toISOString(),
          langs: ["en"], embed: embed || { $type: "app.bsky.embed.external", external } } }) }), "Bluesky post");
      return r.uri;
    }
  },

  facebook: {
    ready: () => env.FB_PAGE_ID && env.FB_PAGE_TOKEN,
    async post(p) {
      const d = dealOf(p), link = short(linkOf(p, "facebook"));
      const message = d ? TEXTS.facebook(d, p) : [p.head, p.line, link, "", hash(p.tags)].filter((x, i, a) => x || i === a.length - 2).join("\n");
      // a franchise of more than 7 games: all its games, in two (or more) pictures in one post
      if (p.card && p.card.wides && p.card.wides.length > 1) {
        try {
          const ids = [];
          for (const url of p.card.wides) ids.push((await ok(await fetch(GRAPH + "/" + env.FB_PAGE_ID + "/photos", { method: "POST",
            body: new URLSearchParams({ access_token: env.FB_PAGE_TOKEN, url, published: "false" }) }), "Facebook photo")).id);
          const feed = new URLSearchParams({ access_token: env.FB_PAGE_TOKEN, message });
          ids.forEach((id, i) => feed.set("attached_media[" + i + "]", JSON.stringify({ media_fbid: id })));
          return (await ok(await fetch(GRAPH + "/" + env.FB_PAGE_ID + "/feed", { method: "POST", body: feed }), "Facebook")).id;
        } catch (e) { console.log("  Facebook: pictures failed (" + e.message + "): one picture instead"); }
      }
      const body = new URLSearchParams({ access_token: env.FB_PAGE_TOKEN });
      // wide: Facebook's desktop feed puts black bars beside a portrait picture
      if (p.card || p.image) { body.set("url", pic(p, 1600, "wide")); body.set("caption", message); }
      else { body.set("message", message); body.set("link", link); }
      const r = await ok(await fetch(GRAPH + "/" + env.FB_PAGE_ID + (p.card || p.image ? "/photos" : "/feed"), { method: "POST", body }), "Facebook");
      return r.post_id || r.id;
    }
  },

  instagram: {
    ready: () => env.IG_USER_ID && env.FB_PAGE_TOKEN,
    async post(p) {
      if (!p.card && !p.image) throw new Error("Instagram needs an image");
      const d = dealOf(p);
      const caption = d ? TEXTS.instagram(d, p) : [[p.head, p.line].filter(Boolean).join("\n"), "Link in bio: gamedealtrack.com",
        hash([...new Set(p.igTags || p.tags)].slice(0, IG_TAGS))].join("\n\n");
      const media = async fields => (await ok(await fetch(GRAPH + "/" + env.IG_USER_ID + "/media", { method: "POST",
        body: new URLSearchParams(Object.assign(fields, { access_token: env.FB_PAGE_TOKEN })) }), "Instagram upload")).id;
      const ready = async id => {   // each image is fetched and processed by Instagram first
        for (let i = 0; i < 12; i++) {
          const st = await ok(await fetch(GRAPH + "/" + id + "?fields=status_code&access_token=" + encodeURIComponent(env.FB_PAGE_TOKEN)), "Instagram status");
          if (st.status_code === "FINISHED") return;
          if (st.status_code === "ERROR" || st.status_code === "EXPIRED") throw new Error("Instagram couldn't process the image (" + st.status_code + ")");
          await new Promise(r => setTimeout(r, 5000));
        }
      };
      let id;
      // the franchise sale: a carousel, its cover then its games (swiped through, carousels reach far more people than
      // single pictures); a single picture if one of them fails
      const slides = p.card && p.card.tall && p.card.slides ? [p.card.tall.url].concat(p.card.slides).slice(0, 10) : null;
      if (slides) {
        try {
          const kids = [];
          for (const u of slides) { const k = await media({ image_url: u, is_carousel_item: "true" }); await ready(k); kids.push(k); }
          id = await media({ media_type: "CAROUSEL", children: kids.join(","), caption });
        } catch (e) { console.log("  Instagram carousel failed (" + e.message + "): a single picture instead"); id = null; }
      }
      if (!id) id = await media({ image_url: pic(p, 1080, "tall"), caption });
      await ready(id);
      const r = await ok(await fetch(GRAPH + "/" + env.IG_USER_ID + "/media_publish", { method: "POST",
        body: new URLSearchParams({ creation_id: id, access_token: env.FB_PAGE_TOKEN }) }), "Instagram publish");
      return r.id;
    }
  },

  pinterest: {
    // a refresh token (with the app's id and secret) lasts a year; PINTEREST_ACCESS_TOKEN alone works until it expires (about 30 days)
    // or through Buffer: BUFFER_API_KEY and BUFFER_PINTEREST_CHANNEL_ID (the board: PINTEREST_BOARD_ID, else the channel's first board)
    ready: () => (env.BUFFER_API_KEY && env.BUFFER_PINTEREST_CHANNEL_ID) || env.PINTEREST_BOARD_ID && ((env.PINTEREST_APP_ID && env.PINTEREST_APP_SECRET && env.PINTEREST_REFRESH_TOKEN) || env.PINTEREST_ACCESS_TOKEN),
    token: env.PINTEREST_REFRESH_TOKEN ? null : env.PINTEREST_ACCESS_TOKEN || null,
    async post(p) {
      if (!p.card && !p.image) throw new Error("Pinterest needs an image");
      const d = dealOf(p), link = d ? withUtm(d.stores[0].url, "pinterest") : linkOf(p, "pinterest");   // both stores: the cheaper one's page
      const description = d ? TEXTS.pinterest(d) : (p.pin ? p.pin.description : [p.head, p.line].filter(Boolean).join("\n") + "\n" + hash(p.tags)).slice(0, 500);
      const title = d ? pinTitle(d) : (p.pin ? p.pin.title : p.title).slice(0, 100);
      // always 2:3 (1000×1500): the board shows pins side by side, and one of another size breaks its grid
      const image = p.card || p.poster || p.pics ? pic(p, 1000, "poster") : poster(p.image, 1000, 1500);
      if (env.BUFFER_API_KEY && env.BUFFER_PINTEREST_CHANNEL_ID) {
        if (!this.board) this.board = await bufferBoard(env.BUFFER_PINTEREST_CHANNEL_ID, env.PINTEREST_BOARD_ID);
        return viaBuffer(env.BUFFER_PINTEREST_CHANNEL_ID, description, image, p.title,
          { pinterest: { boardServiceId: this.board, title, url: link } });
      }
      if (!this.token) {   // access tokens last 30 days, the refresh token a year: get a fresh one each run
        const t = await ok(await fetch(PIN_API + "/v5/oauth/token", { method: "POST",
          headers: { authorization: "Basic " + Buffer.from(env.PINTEREST_APP_ID + ":" + env.PINTEREST_APP_SECRET).toString("base64"),
            "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: env.PINTEREST_REFRESH_TOKEN }) }), "Pinterest token");
        this.token = t.access_token;
      }
      const r = await ok(await fetch(PIN_API + "/v5/pins", { method: "POST",
        headers: { authorization: "Bearer " + this.token, "content-type": "application/json" },
        body: JSON.stringify({ board_id: env.PINTEREST_BOARD_ID, title, link, description, alt_text: p.title.slice(0, 500),
          media_source: { source_type: "image_url", url: image } }) }), "Pinterest");
      return r.id;
    }
  },

  // Threads (graph.threads.net): a text post with the game page's link card, like Bluesky's. Its topic (one a post) is
  // the game's hashtag, given as topic_tag: a tag in the text would show as a line of its own, the game's name again.
  // Both stores: a normal post with a picture, both links in its text
  threads: {
    ready: () => env.THREADS_TOKEN,
    async post(p) {
      const token = await threadsToken();
      // the account's id, from the token (THREADS_USER_ID skips asking)
      this.uid = this.uid || env.THREADS_USER_ID || (await ok(await fetch("https://graph.threads.net/v1.0/me?" + new URLSearchParams({ fields: "id", access_token: token })), "Threads account")).id;
      const api = "https://graph.threads.net/v1.0/" + this.uid;
      const d = dealOf(p), text = d ? TEXTS.threads(d) : fit([p.head, p.line], 500), topic_tag = (p.gameTag || "GameDeals").replace(/[.&]/g, "").slice(0, 50);
      const make = async fields => ok(await fetch(api + "/threads", { method: "POST", body: new URLSearchParams(Object.assign({ text, topic_tag, access_token: token }, fields)) }), "Threads post");
      const made = d && d.two ? await make({ media_type: "IMAGE", image_url: pic(p, 1600, "wide"), alt_text: p.title })
        : await make({ media_type: "TEXT", link_attachment: linkOf(p, "threads") });
      // Meta asks for a pause between making a post and publishing it; a second try if it isn't ready yet
      for (let i = 0; ; i++) {
        await new Promise(r => setTimeout(r, i ? 20000 : 5000));
        try { return (await ok(await fetch(api + "/threads_publish", { method: "POST", body: new URLSearchParams({ creation_id: made.id, access_token: token }) }), "Threads publish")).id; }
        catch (e) { if (i) throw e; }
      }
    }
  },
  x: {
    ready: () => (env.BUFFER_API_KEY && env.BUFFER_X_CHANNEL_ID) || (env.X_API_KEY && env.X_API_SECRET && env.X_ACCESS_TOKEN && env.X_ACCESS_SECRET),
    async post(p) {
      const log = read("social/x-log.json", {}), day = today();
      if ((log[day] || 0) >= X_DAILY_CAP) return "skipped (" + X_DAILY_CAP + " posts today, X_DAILY_CAP)";
      const d = dealOf(p);
      let text;
      if (d) text = TEXTS.x(d, p);
      else {   // the text, then the link, then the hashtags when they fit (links count as 23 characters on X)
        const url = linkOf(p, "x"), tags = hash(p.tags.slice(0, 2)), body = fit([p.head, p.line, ""], 280 - 24);
        text = body + "\n" + url + (graphemes(body) + 24 + 2 + graphemes(tags) <= 280 ? "\n\n" + tags : "");
      }
      let id;
      if (env.BUFFER_API_KEY && env.BUFFER_X_CHANNEL_ID) id = await viaBuffer(env.BUFFER_X_CHANNEL_ID, text, p.card || p.image || p.hero ? pic(p, 1600, "wide") : "", p.title);
      else id = await viaX(text);
      log[day] = (log[day] || 0) + 1;
      Object.keys(log).forEach(d => { if (d < new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)) delete log[d]; });
      write("social/x-log.json", log);
      return id;
    }
  }
};

// the account in Portuguese (above), on its own Buffer account. A skipped post isn't a failure, and doesn't count as posted (postNow)
const brLog = () => Object.assign({ at: [] }, read("social/x-br-log.json", {}));   // { at: [when], games: { key: when }, plat: the last one's store }
NETWORKS["x-br"] = {
  ready: () => env.BUFFER_BR_API_KEY && env.BUFFER_X_BR_CHANNEL_ID,
  async post(p) {
    const q = brazilPost(p);
    if (q.no) return "skipped (" + q.no + ")";
    const id = await viaBuffer(env.BUFFER_X_BR_CHANNEL_ID, brazilText(q), q.image || q.hero || q.pics ? pic(q, 1600, "wide") : "", noConsoles(q.name), null, env.BUFFER_BR_API_KEY);
    const log = brLog(), now = new Date().toISOString(), games = Object.assign(brazilPosted(log), { [gameOf(p)]: now });
    Object.keys(games).forEach(k => { if (Date.parse(games[k]) < Date.now() - REPOST_DAYS * 864e5) delete games[k]; });
    write("social/x-br-log.json", { at: log.at.filter(t => Date.now() - Date.parse(t) < 7 * 864e5).concat(now), games, plat: q.plat });
    return id;
  }
};
// the deals the other networks posted in the last week (social/sent.json, by the queue's ids) that are still on sale: [{ plat, g, at }]
function postedDeals() {
  const sent = read("social/sent.json", {}).sent || {}, byId = {};
  return Object.keys(sent).map(id => {
    const [, plat, key] = /^(xbox|ps):(.+?):\d{4}-/.exec(id) || [];
    if (!plat) return null;
    if (!byId[plat]) { byId[plat] = {}; salesOf(plat).forEach(g => { byId[plat][g.productId] = g; }); }
    const g = byId[plat][key];
    return g && Number(g.price) > 0 && Number(g.msrp) > Number(g.price) ? { plat, g, at: sent[id] } : null;
  }).filter(Boolean);
}
// the games posted in Portuguese. Its first posts (December 2026) went out in the other networks' runs and only their times were kept
const brazilPosted = log => log.games || Object.fromEntries(postedDeals().filter(d => log.at.some(t => Math.abs(Date.parse(t) - Date.parse(d.at)) < 3 * 60000))
  .map(d => [editionKey(d.g.title), d.at]));
// the next one, when one of its times has come: the other store than the last one's first, the biggest discount in Brazil first
async function brazilNext() {
  const log = brLog(), dayOf = t => new Date(t).toLocaleDateString("en-CA", { timeZone: BR.tz }), today = dayOf(Date.now());
  const hourOf = t => Number(new Date(t).toLocaleString("en-US", { timeZone: BR.tz, hour: "numeric", hourCycle: "h23" })), hour = hourOf(Date.now());
  const slot = X_BR_HOURS.find(h => hour >= h && hour < h + X_BR_LATE), done = log.at.filter(t => dayOf(t) === today);
  if (slot === undefined || done.length >= X_BR_HOURS.length || done.some(t => hourOf(t) >= slot))
    return console.log("In Portuguese: " + (slot === undefined ? "not its time (" + X_BR_HOURS.join(":00, ") + ":00 in Brasília)" : "already posted"));
  const games = brazilPosted(log), days = t => Math.round((Date.parse(today) - Date.parse(dayOf(t))) / 864e5), seen = {};
  const ok = postedDeals().filter(d => days(d.at) >= X_BR_AFTER && !games[editionKey(d.g.title)])
    .map(d => Object.assign(d, { q: brazilPost({ plat: d.plat, key: d.g.productId, rkey: d.g.key, name: d.g.title, deal: d.g, other: otherDeal(d.plat, d.g.title) }) }))
    .filter(d => !d.q.no && !seen[editionKey(d.g.title)] && (seen[editionKey(d.g.title)] = 1));
  ok.sort((a, b) => (a.q.plat === log.plat) - (b.q.plat === log.plat) || b.q.deal.pct - a.q.deal.pct || a.at.localeCompare(b.at));
  console.log("In Portuguese: " + ok.length + " deals to choose from" + (ok.length ? ": " + ok.map(x => x.q.name + " (" + PLAT[x.q.plat].name + ", " + x.q.deal.pct + "%, posted in English " + dayOf(x.at) + ")").join("; ") : ""));
  if (!ok.length) return;
  const p = dealPost(ok[0].plat, ok[0].g), dir = path.join(DATA, "social", "img"), start = p.plat + "-deal-", id = "-" + String(p.key).replace(/[^A-Za-z0-9]/g, "").slice(0, 40) + "-";
  // the picture drawn for the post in English (jobs/social-card.js: <plat>-deal-<date>-<id>-wide.jpg, the newest)
  const img = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter(f => f.startsWith(start) && f.slice(start.length + 8).startsWith(id) && f.endsWith("-wide.jpg")).sort().pop();
  if (img) p.pics = { wide: { url: SITE + "/social-img/" + img } };
  if (DRY) return console.log("\n" + brazilText(brazilPost(p)) + "\n(dry run: not sent)");
  await postNow(p, ["x-br"]);
}

// Buffer's API (api.buffer.com, GraphQL), for X and Pinterest: Buffer posts right away, with the picture. On X, X's own
// per-post fees don't apply; on Pinterest, no Pinterest app (or its Standard access review) is needed.
async function buffer(query, variables, key = env.BUFFER_API_KEY) {
  const r = await ok(await fetch("https://api.buffer.com", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }) }), "Buffer");
  if (r.errors) throw new Error("Buffer: " + r.errors.map(e => e.message).join("; "));
  return r.data;
}
async function viaBuffer(channelId, text, image, alt, metadata, key) {
  const input = { channelId, text, mode: "shareNow", schedulingType: "automatic", needsApproval: false, source: "gamedealtrack",
    assets: image ? [{ image: { url: image, metadata: { altText: String(alt || "").slice(0, 400) } } }] : [] };
  if (metadata) input.metadata = metadata;
  const d = await buffer("mutation($input: CreatePostInput!) { createPost(input: $input) { __typename ... on PostActionSuccess { post { id } } ... on MutationError { message } } }", { input }, key);
  const c = d && d.createPost;
  if (!c || c.__typename !== "PostActionSuccess") throw new Error("Buffer " + (c ? c.__typename + ": " + c.message : "no answer"));
  return "Buffer post " + c.post.id;
}
async function bufferBoard(channelId, want) {   // the board: PINTEREST_BOARD_ID (its id or name) when the channel has it, else its first board
  const d = await buffer("query($id: ChannelId!) { channel(input: { id: $id }) { metadata { ... on PinterestMetadata { boards { serviceId name } } } } }", { id: channelId });
  const boards = (d.channel && d.channel.metadata && d.channel.metadata.boards) || [];
  if (!boards.length) throw new Error("Buffer: the Pinterest channel has no board");
  const b = (want && boards.find(x => x.serviceId === want || x.name.toLowerCase() === String(want).toLowerCase())) || boards[0];
  if (want && b.serviceId !== want && b.name.toLowerCase() !== String(want).toLowerCase())
    console.log("  Pinterest: board " + want + " isn't on the Buffer channel, posting to \"" + b.name + "\"");
  return b.serviceId;
}

// X's own API (paid per post), signed with OAuth 1.0a
async function viaX(text) {
      const api = "https://api.x.com/2/tweets";
      const o = { oauth_consumer_key: env.X_API_KEY, oauth_nonce: crypto.randomBytes(16).toString("hex"), oauth_signature_method: "HMAC-SHA1",
        oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_token: env.X_ACCESS_TOKEN, oauth_version: "1.0" };
      const pe = s => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
      const base = "POST&" + pe(api) + "&" + pe(Object.keys(o).sort().map(k => pe(k) + "=" + pe(o[k])).join("&"));
      o.oauth_signature = crypto.createHmac("sha1", pe(env.X_API_SECRET) + "&" + pe(env.X_ACCESS_SECRET)).update(base).digest("base64");
      const header = "OAuth " + Object.keys(o).sort().map(k => pe(k) + '="' + pe(o[k]) + '"').join(", ");
      const r = await ok(await fetch(api, { method: "POST", headers: { authorization: header, "content-type": "application/json" }, body: JSON.stringify({ text }) }), "X");
      return r.data && r.data.id;
}


// ---------- resend: chosen deals posted again now (.github/workflows/social-resend.yml) ----------
// SOCIAL_RESEND="xbox:<product id> ps:<product id> …": `resend prepare` writes their posts (today's price, whatever the
// rules and when they were last posted) to data/social/resend-queue.json, jobs/social-card.js deals resend draws their
// pictures, and `resend post` posts them on the networks in SOCIAL_ONLY. They don't count as posted for the rules.
function resendPrepare() {
  const items = [], at = new Date().toISOString();
  (env.SOCIAL_RESEND || "").split(/[\s,]+/).filter(Boolean).forEach(spec => {
    const [plat, id] = spec.includes(":") ? spec.split(":") : ["xbox", spec];
    if (!PLAT[plat]) return console.log("Resend " + spec + ": the store is xbox or ps");
    const g = (read(plat + "_sales.json", { games: [] }).games || []).find(x => String(x.productId).toUpperCase() === String(id).toUpperCase());
    if (!g || !(Number(g.price) > 0) || !(Number(g.msrp) > Number(g.price))) return console.log("Resend " + spec + ": not on sale now");
    items.push(Object.assign(dealPost(plat, g), { id: "resend:" + plat + ":" + g.productId + ":" + at, plat, queuedAt: at }));
    console.log("Resend: " + items[items.length - 1].title);
  });
  write("social/resend-queue.json", { items });
}
async function resendPost(nets) {
  const items = read("social/resend-queue.json", { items: [] }).items || [];
  console.log("Resend: " + items.length + " to post; networks: " + (nets.join(", ") || "none set up") + (DRY ? " (dry run)" : ""));
  for (const p of items) {
    if (DRY) { console.log("\n" + preview(p) + "\n  pictures: " + JSON.stringify(p.pics || "the plain poster")); continue; }
    console.log(await postNow(p, nets) ? "Posted: " + p.title : "Not posted anywhere: " + p.title);
  }
  write("social/resend-queue.json", { items: [] });
}

// ---------- the queue: one post at a time, spread over the day ----------
// The store runs and the franchise sale don't post: they add their posts to data/social/<xbox|ps|franchise>-queue.json
// (each file written by its own job only), and `node jobs/social.js next` (.github/workflows/social-queue.yml, every hour)
// posts the next one when its time has come. What it sent is in data/social/sent.json (its own file).
//   SOCIAL_HOURS     the hours (UTC) posts go out, "13-3": 13:00 to 2:59 UTC = 8 AM to 10 PM Eastern
//   SOCIAL_DAILY     deals a day on each store (default 3). The day's posting hours are cut into that many slots per
//                    store (2 stores x 3 = 6: 13:00, 15:20, 17:40, 20:00, 22:20, 0:40 UTC), one deal each, the stores taking turns;
//                    a slot missed (nothing waiting yet) is caught up later, at least SOCIAL_MIN_GAP minutes after the last
//   SOCIAL_MIN_GAP   minutes at least between two posts (default 100)
//   SOCIAL_KEEP_HOURS  a post still waiting after this many hours is dropped (default 36): the deal is old news by then
const QUEUES = ["franchise", "xbox", "ps"];   // the franchise sale first
const STORES = Object.keys(PLAT);
const [H_FROM, H_TO] = String(env.SOCIAL_HOURS || "13-3").split("-").map(Number);
const MIN_GAP = Number(env.SOCIAL_MIN_GAP || 100);
const KEEP_MS = Number(env.SOCIAL_KEEP_HOURS || 36) * 3600e3;
const WINDOW = ((H_TO - H_FROM + 24) % 24 || 24) * 60;   // minutes of posting hours a day
// minutes since today's posting hours began, or -1 outside them (the hours can run past midnight UTC: 13-3)
function minutesIn(now) {
  const m = now.getUTCHours() * 60 + now.getUTCMinutes(), d = (m - H_FROM * 60 + 1440) % 1440;
  return d < WINDOW ? d : -1;
}
const stale = it => Date.now() - Date.parse(it.queuedAt) > KEEP_MS || (it.ends && Date.parse(it.ends) <= Date.now() + 3 * 3600e3);
function enqueue(name, posts) {
  const sent = read("social/sent.json", { sent: {} }).sent || {}, file = "social/" + name + "-queue.json";
  const items = (read(file, { items: [] }).items || []).filter(it => !sent[it.id] && !stale(it));
  const at = new Date().toISOString();
  posts.forEach(p => { if (!items.some(it => it.key === p.key)) items.push(Object.assign({}, p, { id: name + ":" + p.key + ":" + at, plat: name, queuedAt: at })); });
  write(file, { items });
  console.log("Queued " + posts.length + "; " + items.length + " waiting in " + file);
}
// a waiting deal's game, by the key both stores share
const gameOf = it => editionKey(it.name || String(it.title).replace(/ – \d+% off \((Xbox|PlayStation)\)$/, ""));
async function postNow(p, nets) {
  let any = false;
  if (p.pics) for (const k of Object.keys(p.pics)) {   // a deal picture the site can't serve (yet): the plain poster instead
    const r = await fetch(p.pics[k].url).catch(() => null);
    if (r && r.body) r.body.cancel().catch(() => {});
    if (!r || !r.ok) { console.log("  picture " + p.pics[k].url + " isn't served (" + (r ? r.status : "no answer") + "): the plain poster instead"); delete p.pics[k]; }
  }
  for (const n of nets) {
    // a deal without portrait art (jobs/social-card.js: PlayStation's store art is square, and no Xbox or Steam cover of
    // the same name was found) skips the networks that show a portrait picture: a square there comes out zoomed in
    if (p.deal && p.portrait === false && (n === "instagram" || n === "pinterest")) { console.log("  " + n + ": skipped, no portrait art for " + p.title); continue; }
    try {
      const r = await NETWORKS[n].post(p);
      console.log("  " + n + ": " + p.title + " → " + r);
      if (n !== "x-br" || !/^skipped/.test(r)) any = true;
    }
    catch (e) { console.log("  " + n + " failed: " + p.title + ": " + e.message); }
  }
  return any;
}
async function next(nets) {
  const log = read("social/sent.json", { sent: {} }), sent = log.sent || (log.sent = {}), now = new Date();
  const waiting = [];
  QUEUES.forEach(q => (read("social/" + q + "-queue.json", { items: [] }).items || []).forEach(it => { if (!sent[it.id] && !stale(it)) waiting.push(it); }));
  const into = minutesIn(now), since = log.last ? (now - Date.parse(log.last)) / 60000 : Infinity;
  // the deals posted today (since the posting hours began), per store
  const dayStart = into < 0 ? now : new Date(now - into * 60000 - now.getUTCSeconds() * 1000);
  const deals = (log.deals || []).filter(d => Date.parse(d.at) >= dayStart - 0);
  const count = plat => deals.filter(d => d.plat === plat).length;
  const slots = DAILY * STORES.length, due = into < 0 ? 0 : Math.min(slots, Math.floor(into / (WINDOW / slots)) + 1);   // slots begun so far
  console.log("Social queue: " + waiting.length + " waiting; " + (into < 0 ? "outside the posting hours (" + H_FROM + "-" + H_TO + " UTC)" :
              "deals today: " + STORES.map(s => PLAT[s].name + " " + count(s) + "/" + DAILY).join(", ") + ", " + due + " of " + slots + " slots begun") +
              "; last post " + (log.last ? Math.round(since) + " min ago" : "never"));
  if (!waiting.length || into < 0 || since < MIN_GAP) return;
  // the franchise sale first (outside the deals' slots); else a deal, when a slot is due: from the store with the fewest posted today (the other
  // store than the last post's on a tie), its oldest waiting first. A store's deals beyond today's DAILY wait for tomorrow.
  let p = waiting.find(it => it.plat === "franchise");
  // the games posted lately, by the key both stores share: a deal of a game the other store posted in the last
  // REPOST_DAYS is dropped, for when both store runs picked it before either's pick was uploaded
  const games = log.games || (log.games = {});
  const dupe = it => { const g = it.deal && STORES.includes(it.plat) && games[gameOf(it)];
    return !!g && g.plat !== it.plat && Date.now() - Date.parse(g.at) < REPOST_DAYS * 864e5; };
  waiting.filter(dupe).forEach(it => { console.log("Dropped: " + it.title + " (posted on " + PLAT[games[gameOf(it)].plat].name + " " + games[gameOf(it)].at.slice(0, 10) + ")");
    if (!DRY) sent[it.id] = now.toISOString(); });
  if (!p && deals.length < due) {
    const ok = waiting.filter(it => STORES.includes(it.plat) && count(it.plat) < DAILY && !dupe(it));
    ok.sort((a, b) => count(a.plat) - count(b.plat) || (a.plat === log.lastPlat) - (b.plat === log.lastPlat) || a.queuedAt.localeCompare(b.queuedAt));
    p = ok[0];
  }
  if (!p) return;
  if (DRY) { console.log("\n" + preview(p) + "\n(dry run: not sent)"); return; }
  const any = await postNow(p, nets);
  sent[p.id] = now.toISOString();
  if (any) {   // all networks failed: the next one may go at the next run, and the slot isn't used up
    log.last = now.toISOString(); log.lastPlat = p.plat;
    if (STORES.includes(p.plat)) deals.push({ plat: p.plat, at: log.last });
    if (p.deal && STORES.includes(p.plat)) games[gameOf(p)] = { plat: p.plat, at: log.last };
  }
  Object.keys(games).forEach(k => { if (Date.parse(games[k].at) < Date.now() - REPOST_DAYS * 864e5) delete games[k]; });
  log.deals = deals;
  Object.keys(sent).forEach(k => { if (Date.parse(sent[k]) < Date.now() - 7 * 864e5) delete sent[k]; });
  write("social/sent.json", log);
  console.log(any ? "Posted: " + p.title : "Not posted anywhere: " + p.title);
}

// ---------- run ----------

(async () => {
  const [mode, plat] = process.argv.slice(2);
  if (!(mode === "franchise" || mode === "next" || (mode === "deals" && PLAT[plat]) || (mode === "resend" && (plat === "prepare" || plat === "post")))) {
    console.log("usage: node jobs/social.js deals xbox|ps | franchise | next | resend prepare|post"); process.exit(1); }
  if (mode === "resend" && plat === "prepare") return resendPrepare();
  const only = (env.SOCIAL_ONLY || "").toLowerCase().split(/[\s,]+/).filter(Boolean);   // a manual test on some networks only
  const nets = Object.keys(NETWORKS).filter(n => NETWORKS[n].ready() && (!only.length || only.includes(n)));
  if (nets.includes("facebook") || nets.includes("instagram"))   // what the Meta secrets look like, without showing them
    console.log("FB_PAGE_TOKEN: " + shape(env.FB_PAGE_TOKEN) + "; FB_PAGE_ID: " + (/^\d+$/.test(env.FB_PAGE_ID || "") ? "a number (good)" : "not a number") +
                "; IG_USER_ID: " + (!env.IG_USER_ID ? "not set" : /^\d+$/.test(env.IG_USER_ID) ? "a number (good)" : "not a number"));
  if (mode === "next") {   // the account in Portuguese has its own times and order
    await next(nets.filter(n => n !== "x-br"));
    return nets.includes("x-br") ? brazilNext() : undefined;
  }
  if (mode === "resend") return resendPost(nets);
  if (nets.includes("x-br")) nets.splice(nets.indexOf("x-br"), 1);
  const job = mode === "franchise" ? franchisePosts() : await dealPosts(plat);
  // SOCIAL_NOW=1 (a manual run): post right away instead of queueing
  const now = env.SOCIAL_NOW === "1";
  console.log("Social " + mode + (plat ? " " + plat : "") + ": " + job.posts.length + " to " + (now ? "post" : "queue") +
              (DRY ? " (dry run)" : "") + "; networks: " + (nets.join(", ") || "none set up"));
  if (!job.posts.length) return;
  if (DRY || !nets.length) {
    job.posts.forEach(p => console.log("\n" + preview(p) + "\n  image: " + (p.card || p.image || p.hero ? pic(p, 1200, "wide") + (p.card && p.card.tall ? "  and  " + p.card.tall.url : "") : "none")));
    return;
  }
  if (!now) {   // queued: it counts as posted, so the next run doesn't pick it again
    enqueue(mode === "franchise" ? mode : plat, job.posts);
    job.remember(job.posts.map(p => p.key));
    return;
  }
  const done = [];
  for (const p of job.posts) if (await postNow(p, nets)) done.push(p.key);   // posted somewhere: don't post it again
  job.remember(done);
  console.log("Posted " + done.length + " of " + job.posts.length);
})().catch(e => { console.error(e); process.exit(0); });   // never fail the store run over a post
