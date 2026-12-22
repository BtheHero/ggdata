// Bluesky posts worth answering by hand: people asking whether a game is worth it, what to buy or play, or when something
// goes on sale. The day's list is the "To answer" tab of the site's /stats, with the game's current price when it's on sale.
//
//   node jobs/bsky-replies.js        BSKY_REPLIES_DRY=1: only says how many it found, saves nothing
//
// It only reads Bluesky: it never likes, follows, reposts or replies. Bluesky asks bots to do those only with people who
// tagged them, so the answering is left to a person. The search needs a login (BSKY_HANDLE, BSKY_APP_PASSWORD).
// The list is kept in R2 at private/bsky-replies.json (outside data/, which the site serves; the bucket isn't public), and
// the log only has counts: this repository's logs are public, and the posts are other people's.
const fs = require("fs"), path = require("path"), os = require("os");
const { words, newsTitle } = require("./series.js");
const { editionRank } = require("./deal-worth.js");
const env = process.env, DRY = env.BSKY_REPLIES_DRY === "1";
const DATA = path.resolve(env.DATA_DIR || "data"), KEY = "s3://ggdata/private/bsky-replies.json";
const SITE = "https://gamedealtrack.com", HOST = env.BSKY_PDS || "https://bsky.social";
const LIST = 10, HOURS = 48, HOUR = 3600e3, DAY = 24 * HOUR;
const clean = s => String(s || "").replace(/[\s"']+/g, "");

// ---------- the games on sale ----------
const ADDON = /\b(season pass|character pass|dlc|expansion|soundtrack|costume|pack|membership|add-?ons?|upgrade|points|coins|currency)\b/i;
const slug = t => String(t || "game").toLowerCase().normalize("NFKD").replace(/[™®©]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "game";
// { "hogwarts legacy": { title, key, rc, offers: [one a store, the normal edition when it's on sale] } }
function gamesOnSale(sales, now) {
  const games = new Map();
  for (const plat of ["xbox", "ps"]) for (const g of sales[plat] || []) {
    const price = Number(g.price) || 0, msrp = Number(g.msrp) || 0, ends = Date.parse(g.saleEnds) || 0;
    if (!g.productId || !g.title || g.pc || !(price > 0) || !(msrp > price) || ADDON.test(g.title)) continue;
    if (g.currency && g.currency !== "USD" || ends && ends < now + 12 * HOUR || editionRank(g.title) > 2) continue;
    const key = newsTitle(g.title);
    if (key.length < 4) continue;
    const e = games.get(key) || { key, title: "", rc: 0, offers: {} };
    games.set(key, e);
    e.rc = Math.max(e.rc, Number(g.rc) || 0);
    e.mc = Math.max(e.mc || 0, Number(g.mc) || 0);
    const rank = editionRank(g.title), had = e.offers[plat];
    if (had && (had.rank < rank || had.rank === rank && had.price <= price)) continue;
    e.offers[plat] = { plat, rank, msrp, title: String(g.title).replace(/[™®©]/g, "").trim(), price, pct: Math.round((1 - price / msrp) * 100), ends: ends || null,
      url: SITE + "/game/" + plat + "/" + encodeURIComponent(g.productId) + "/" + slug(g.title) };
  }
  for (const e of games.values()) {
    e.offers = Object.values(e.offers).sort((a, b) => a.price - b.price);
    e.title = e.offers.slice().sort((a, b) => a.rank - b.rank)[0].title;
  }
  return games;
}
// the game a post names, the longest title when several fit. A title followed by a number is another game ("Resident Evil"
// in "Resident Evil 9"), and a one-word title ("Control", "Prey") only counts written with its capital, away from a sentence's start
function gameIn(text, games) {
  const w = words(text).trim().split(" ");
  let best = null;
  for (let i = 0; i < w.length; i++) for (let n = Math.min(8, w.length - i); n > 0; n--) {
    const g = games.get(w.slice(i, i + n).join(" "));
    if (!g || best && best.key.length >= g.key.length || /^\d+$/.test(w[i + n] || "")) continue;
    // (nor two ordinary words, "until then", unless written as a title or a game many know)
    if (n === 2 && g.rc < 5000 && !text.includes(g.title.split(" ").slice(0, 2).join(" "))) continue;
    if (n === 1 && !new RegExp("[a-z0-9,] [\"“'‘]?" + g.title.replace(/[^\w ].*$/, "").trim().replace(/[^\w ]/g, "") + "\\b").test(text)) continue;
    best = g;
  }
  return best;
}

const offersOf = g => g.offers.map(({ rank, msrp, ...o }) => o);
// the big games on sale, most rated first: the tab has a ready-made X search for each (X's own API is paid, so its posts
// can't be listed here). The normal edition only, and a title people would write: no bundles or one-word names
const bigOnSale = games => [...games.values()].filter(g => g.key.includes(" ") && g.mc >= 80 &&
  g.offers.some(o => !o.rank && o.msrp >= 29.99 && o.pct >= 40)).sort((a, b) => b.rc - a.rc).slice(0, 8)
  .map(g => ({ title: g.title, offers: offersOf({ offers: g.offers.filter(o => !o.rank) }) }));

// ---------- which posts ----------
// Read a sentence at a time, with its end: "it was so worth it" is no question. [score, what the tab says, the words,
// q: only in a sentence that ends with "?"; on: only about a game on sale or with a console named]
const ASKS = [
  [3, "Asks if it's worth it", /\bworth (it|buying|playing|getting|picking up|grabbing|trying|\$?\d+|the (money|price|hype))\b/, { q: 1 }],
  [3, "Asks about a sale", /\b(when|is|are|will|does|has|anyone know) .*\b(on sale|goes? on sale|cheaper|discount(ed)?|price drop)\b|\bwait (for|until|till) .*\b(sale|discount|price drop)\b|\bhow much (is|are|does)\b/, { q: 1, on: 1 }],
  [2.5, "Asks what to buy or play", /\b(what|which)\b.{0,30}\b(should|do|can|would) (i|we|you|y'all|people) .{0,30}\b(play|buy|get|recommend|start|pick)\b|\bwhat (to|game to|games to) (play|buy|get)\b|\bwhat('?s| is| are) (a |the |some |your )?(good|best|must.play|favou?rite) .*\b(games?|rpgs?|shooters?)\b|\bmust.?(have|play)s?\b/, { q: 1 }],
  [2.5, "Asks for recommendations", /\b(any|some|need|want|looking for|give me|drop|taking) .*\b(recs|recommendations?|suggestions?)\b|\brecommend (me|some|a|any)\b|\brecommend .*\?/, {}],
  [2.5, "Asks whether to buy", /\bshould i (buy|get|grab|pick up|play|try|start)\b/, {}],
  [2.5, "Thinking of buying", /\b(thinking (of|about)|considering|debating|tempted to|on the fence about) (buy(ing)?|get(ting)?|grab(bing)?|pick(ing)? up)\b|\b(waiting for|wait until|wait for) .*\b(sale|discount|price drop|cheaper)\b/, { on: 1 }],
  [2.5, "Has a new console", /\b(just|finally) (got|bought|ordered|picked up|getting) (a|an|my|myself an?|the) (new )?(ps5|playstation( 5)?|xbox( series [xs])?)\b(?! (controller|headset|game|gift|card|remote|portal|store))/, { on: 1 }],
  [2, "Asks how a game is", /^(so |ok(ay)? |but |and )?(is|how('?s| is)|has any(one|body) (played|tried)|any(one|body) (played|tried|playing)) .*\b(good|fun|any good|played|tried|like|playing)\b/, { q: 1, on: 1 }]
];
const CONSOLE = /\b(ps5|ps4|playstation|psn|ps plus|xbox|game ?pass|series [xs]|dualsense)\b/i;
const GAMING = /\b(video ?games?|games?|gaming|gamers?|dlc|playthrough|backlog|rpgs?|jrpgs?|co-?op|open world|platinum trophy|trophies)\b/i;
// not a player asking: something promoted, sold or given away, a developer's own game, or another kind of "game"
const PROMO = /\b(giveaway|wishlist (it|now|us|our|my)|kickstarter|itch\.io|our game|my (new )?(game|review|video|stream|channel|article)|we're live|going live|live now|i'm live|twitch|youtube|podcast|link in bio|use code|promo code|coupon|affiliate|#ad|commissions?|pre-?order now|new (review|video|episode|article))\b/i;
const OTHER = /\b(super bowl|nfl|nba game|mlb|playoffs?|touchdown|quarterback|board ?games?|tabletop|ttrpg|d&d|card game|crypto|nft|betting|casino|trump|biden|election|war in|genocide|died|passed away|funeral|suicide|cancer|laid off|layoffs|nigg\w+|fag\w*|retard\w*)\b/i;
const NOT_PLAYER = /(deals?|bargains?|coupons?|news|bot|discounts?|promo|official|studios?|magazine|podcast)\b|\b(bot|automated)/i;
const labelled = list => (list || []).some(l => !l.neg && /^(!no-unauthenticated|!hide|!warn|bot|porn|sexual|nudity|graphic-media|spam)$/.test(l.val));

// one post judged: null, or what makes it worth an answer. me: this account's did; done: people already answered lately, posts already listed
function judge(p, { games, me, done, now }) {
  const r = p.record || {}, a = p.author || {}, text = String(r.text || "").trim(), v = p.viewer || {}, av = a.viewer || {};
  const at = Date.parse(p.indexedAt || r.createdAt), low = text.toLowerCase().replace(/[’`]/g, "'");
  if (!text || r.reply || a.did === me || !(at > now - HOURS * HOUR)) return null;                         // an answer inside someone's talk isn't for us
  if (done.people.has(a.did) || done.posts.has(p.uri) || v.like || v.replyDisabled || av.muted || av.blocking || av.blockedBy) return null;
  if (labelled(p.labels) || labelled(a.labels) || NOT_PLAYER.test(a.handle.split(".")[0]) || NOT_PLAYER.test(a.displayName || "")) return null;
  if ((r.langs || []).length && !r.langs.some(l => /^en/i.test(l))) return null;
  if (/https?:|\bwww\.|\.com\b/i.test(text) || (r.facets || []).some(f => (f.features || []).some(x => /#link$/.test(x.$type))) || /external|video/.test((p.embed || {}).$type || "")) return null;
  if ((text.match(/#\w/g) || []).length > 4 || text.length < 20 || PROMO.test(low) || OTHER.test(low)) return null;
  const game = gameIn(text, games), console_ = CONSOLE.test(text);
  const about = t => console_ || !!game || GAMING.test(t);                                                    // "is it worth it?" about anything else
  const ask = ASKS.find(x => low.split(/(?<=[.!?])\s+|\n+/).some(t => x[2].test(t) && (!x[3].q || /\?/.test(t)) && about(t) && (!x[3].on || game || console_)));
  if (!ask || !about(text)) return null;
  if (/\b(steam|nintendo|switch ?2?|eshop|snes|nes|n64|gamecube|wii|3ds|retro|arcade|mobile|android|roblox|stream (tomorrow|tonight|today)|streaming)\b/i.test(text) && !console_ && !game) return null;     // stores this site doesn't follow
  const hours = (now - at) / HOUR, replies = p.replyCount || 0;
  const score = ask[0] + (game ? 3 : 0) + (console_ ? 1.5 : 0) + (text.includes("?") ? 1 : 0) + (1 - hours / HOURS) +
    (replies > 40 ? -1.5 : replies > 15 ? -.5 : 0) + Math.min(.5, (p.likeCount || 0) / 20);
  return { score, item: { uri: p.uri, url: "https://bsky.app/profile/" + a.handle + "/post/" + p.uri.split("/").pop(), name: a.displayName || a.handle, handle: a.handle, text: text.slice(0, 320),
    at: new Date(at).toISOString(), likes: p.likeCount || 0, replies, why: ask[1],
    game: game ? { title: game.title, offers: offersOf(game) } : null } };
}
// the best ones: one a person, at most 2 about the same game
function pick(posts, ctx) {
  const found = [...new Map(posts.map(p => [p.uri, p])).values()].map(p => { const j = judge(p, ctx); return j && { ...j, did: p.author.did }; })
    .filter(Boolean).sort((x, y) => y.score - x.score);
  const people = new Set(), perGame = {}, out = [];
  for (const f of found) {
    const k = f.item.game ? f.item.game.title : "";
    if (people.has(f.did) || k && perGame[k] >= 2 || out.length >= LIST) continue;
    people.add(f.did); if (k) perGame[k] = (perGame[k] || 0) + 1;
    out.push(f.item);
  }
  return { found: found.length, items: out };
}

// ---------- Bluesky ----------
let jwt = "";
async function bsky(method, params, body) {
  const r = await fetch(HOST + "/xrpc/" + method + (params ? "?" + new URLSearchParams(params) : ""), { method: body ? "POST" : "GET", signal: AbortSignal.timeout(20000),
    headers: { ...(jwt ? { authorization: "Bearer " + jwt } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(method + " " + r.status + ": " + (await r.text()).slice(0, 200));
  return r.json();
}
// Plain words, not "quoted phrases": the search finds next to nothing for those, and judge() does the sorting. A list a
// search, all of its words in the post
const GENERAL = ["what should i play", "what game should i", "what games should i", "which game should i", "should i buy game", "should i get game", "should i play game", "should i buy ps5", "should i buy xbox",
  "game recommendations", "game suggestions", "recommend game", "recommend ps5", "recommend xbox", "game worth it", "game worth playing", "game worth buying", "worth ps5", "worth xbox", "worth playstation",
  "game on sale", "wait sale game", "ps5 sale", "xbox sale", "playstation sale", "psn sale", "buy ps5 game", "buy xbox game", "thinking buying game", "game pass", "ps plus", "backlog next",
  "got ps5", "got xbox", "new ps5", "new xbox", "games for ps5", "games for xbox", "anyone played", "is it good ps5", "is it good xbox", "how is game", "best ps5 games", "best xbox games", "fence game", "must play games",
  "#PS5", "#Xbox", "#PlayStation", "#Gaming", "#VideoGames"];

const cp = (a, b) => require("child_process").execFileSync("aws", ["s3", "cp", a, b, "--endpoint-url", env.R2, "--only-show-errors"], { stdio: "pipe" });
async function main() {
  const now = Date.now(), tmp = path.join(os.tmpdir(), "bsky-replies.json");
  const read = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return null; } };
  const games = gamesOnSale(Object.fromEntries(["xbox", "ps"].map(p => [p, (read(path.join(DATA, p + "_sales.json")) || {}).games])), now);
  let old = null;
  if (env.R2) try { cp(KEY, tmp); old = read(tmp); } catch (e) {}   // (none yet on the first run)
  const s = await bsky("com.atproto.server.createSession", null, { identifier: clean(env.BSKY_HANDLE), password: clean(env.BSKY_APP_PASSWORD) });
  jwt = s.accessJwt;
  // people this account answered in the last 30 days: nobody hears from it over and over
  const mine = (await bsky("app.bsky.feed.getAuthorFeed", { actor: s.did, filter: "posts_with_replies", limit: 100 })).feed || [];
  const people = new Set(mine.map(f => f.post).filter(p => p.author.did === s.did && p.record.reply && Date.parse(p.indexedAt) > now - 30 * DAY)
    .map(p => p.record.reply.parent.uri.split("/")[2]));
  const seen = ((old || {}).seen || []).filter(x => x[1] > now - 3 * DAY), done = { people, posts: new Set(seen.map(x => x[0])) };
  // the most rated games on sale, searched by name too
  const top = [...games.values()].filter(g => g.key.includes(" ")).sort((a, b) => b.rc - a.rc).slice(0, 60);
  const queries = GENERAL.concat(top.map(g => g.key));
  const posts = [], failed = [];
  const left = queries.slice(), since = new Date(now - HOURS * HOUR).toISOString();
  const worker = async () => { for (let q; (q = left.shift()); ) {
    try { posts.push(...(await bsky("app.bsky.feed.searchPosts", { q, sort: "latest", lang: "en", limit: 100, since })).posts || []); }
    catch (e) { failed.push(e.message); }
  } };
  await Promise.all([1, 2, 3, 4].map(worker));
  if (failed.length) console.log(failed.length + " of " + queries.length + " searches failed: " + failed[0]);
  if (failed.length === queries.length) throw new Error("no search worked: the last list stays");
  const { found, items } = pick(posts, { games, me: s.did, done, now });
  console.log(games.size + " games on sale; " + new Set(posts.map(p => p.uri)).size + " posts read, " + found + " worth an answer, " + items.length + " listed (" + items.filter(i => i.game).length + " name a game on sale)");
  // run again the same day: the day's posts stay, with the new ones after them
  const list = (old && old.at > now - 12 * HOUR ? old.items || [] : []).concat(items).slice(0, LIST), games_ = bigOnSale(games);
  console.log("Big games on sale: " + games_.map(g => g.title + " $" + g.offers[0].price).join(", "));
  if (DRY || !env.R2) return list;
  fs.writeFileSync(tmp, JSON.stringify({ at: now, items: list, games: games_, seen: seen.concat(items.map(i => [i.uri, now])) }));
  cp(tmp, KEY);
  fs.unlinkSync(tmp);
}
module.exports = { gamesOnSale, gameIn, bigOnSale, judge, pick, main };
if (require.main === module) main().catch(e => { console.log("::error::" + e.message); process.exit(1); });
