// The deal posts' pictures (jobs/social.js deals), and the drawing helpers jobs/franchise-card.js shares.
//
//   node jobs/social-card.js deals xbox|ps   the queued deal posts' pictures (data/social/<plat>-queue.json, after
//                                     jobs/social.js deals): the game's art filling the picture, with the
//                                     store's logo (no site address), one per network's shape (SHAPES below:
//                                     <plat>-deal-<date>-<id>-<tall|poster|wide|link>.jpg). Each item gets them as "pics";
//                                     jobs/social.js uses them, else the plain art.
//   node jobs/social-card.js deals resend   the same for data/social/resend-queue.json (.github/workflows/social-resend.yml)
//   SOCIAL_REDRAW=1 node jobs/social-card.js deals xbox|ps   draws every waiting deal's pictures again, under new names
//                                     (after a change to how they look: .github/workflows/social-redraw.yml)
//
// Written to data/social/img/, uploaded with the other files and served by the site at /social-img/<name> (functions/
// social-img in the site), the address the posts give the networks.
// Drawn by a browser: playwright-core with the runner's Chrome (CHROME_PATH, else /usr/bin/google-chrome), or playwright.
const fs = require("fs"), path = require("path");
const DATA = path.resolve(process.env.DATA_DIR || "data");
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8")); } catch (e) { return d; } };
const fullImg = u => !u ? "" : /^https?:/.test(u) ? u : u[0] === "~" ? "https://image.api.playstation.com/vulcan/ap/rnd/" + u.slice(1)
  : "https://store-images.s-microsoft.com/image/" + u;
const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const money = (n, cur) => (cur && cur !== "USD" ? cur + " " : "$") + Number(n).toFixed(2);
const PLAT = {
  xbox: { name: "Xbox", c1: "#7af0b4", c2: "#1fb877", c3: "#0b7a4c", bg: "#0a1a15", line: "#244538", mute: "#8fb1a0" },
  ps: { name: "PlayStation", c1: "#8fd0ff", c2: "#3d8bff", c3: "#2350d8", bg: "#0a1222", line: "#233656", mute: "#93a6c4" }
};
// one deal: the game's art filling the picture, with the store's logo (no name) on it; no site address, which makes it
// look like a bot's post. The portrait ones (Instagram, Pinterest) also have the price and discount (labelOf).
// fit "cover": the art fills it all (cropped to the shape; a portrait picture (Instagram, Pinterest) keeps the art's top, its
// sides edge to edge, and only the bottom is cut, where the title isn't); "frame": the whole art on a blurred copy of itself (a
// portrait poster on a wide picture, when the game has no wide art)
// a deal's 16:9 art when its queue item has none: the media job (jobs/media.js, once a day) may have found it since
// the deal was queued. Its hero art, else its first screenshot; PlayStation media is kept by the game's catalog id, else
// the product id. The media files aren't downloaded by the store runs: fetched from the bucket here.
const SHARDS = 64, mediaCache = {};
const shardOf = id => { let h = 0; const s = String(id).toUpperCase(); for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0; return h % SHARDS; };
function load(f) {
  let m = read(f, null);
  if (!m && process.env.R2) {
    const tmp = path.join(require("os").tmpdir(), "card-" + f.replace(/\//g, "-"));
    try { require("child_process").execFileSync("aws", ["s3", "cp", "s3://ggdata/data/" + f, tmp, "--endpoint-url", process.env.R2, "--only-show-errors"]);
      m = JSON.parse(fs.readFileSync(tmp, "utf8")); } catch (e) { m = null; }
  }
  return m;
}
let psIds = null;
function wideArt(plat, id) {
  if (plat === "ps" && !psIds) { psIds = {}; ((load("ps_catalog.json") || {}).games || []).forEach(r => { if (r[0] && r[13]) psIds[r[13]] = String(r[0]); }); }
  const es = (plat === "ps" ? [psIds[id], id] : [id]).filter(Boolean).map(k => {
    const f = "media/" + plat + "-" + shardOf(k) + ".json";
    if (!(f in mediaCache)) mediaCache[f] = (load(f) || {}).games || {};
    return mediaCache[f][k] || mediaCache[f][String(k).toUpperCase()];
  }).filter(Boolean);
  const u = (es.find(e => e.h) || {}).h || ((es.find(e => e.s && e.s[0]) || {}).s || [])[0];
  return fullImg(u);
}
const sized = (u, w) => u + (u.includes("?") ? "&" : "?") + "w=" + w;
// ---------- portrait art, for Instagram (4:5) and Pinterest (2:3) ----------
// PlayStation's store art is square, and an Xbox game's cover can be too: filling a portrait picture, a square comes out
// zoomed in, its title cut off. A deal's portrait cover: the game's own from its store (Xbox: data/xbox_posters.json,
// covers jobs/media.js checked are portrait; PlayStation: its portrait banner, sonyArt below); else Steam's (its 600×900 library cover) for a game of the same name; else
// the Xbox store's for a game of the same name. Steam before Xbox for a PlayStation game: Xbox covers can carry an "Xbox
// One & Xbox Series" banner, which is why Xbox games whose name says Xbox (a cross-generation bundle) are left out.
// Only the same name (case, punctuation and platform words aside): another edition's or game's art is worse than none.
// With none (or art that turns out not portrait when drawn) the deal has no portrait pictures and skips Instagram and
// Pinterest (jobs/social.js).
const sameName = t => String(t || "").replace(/[™®©]/g, "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
  .replace(/\([^)]*\b(xbox|ps4|ps5|playstation|windows|pc)\b[^)]*\)/gi, " ")
  .replace(/[\s:–—-]*\b(for )?((xbox one|xbox series x ?\| ?s|xbox series x|ps4|ps5|playstation ?[45])( ?(&|and|\/|,) ?)?)+( version)?$/i, "")
  .toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");
let xbPosters = null, xbNames = null;
async function steamArt(title, name) {
  try {
    const r = await fetch("https://store.steampowered.com/api/storesearch/?cc=us&l=english&term=" + encodeURIComponent(title), { signal: AbortSignal.timeout(15000) });
    const app = ((r.ok ? await r.json() : {}).items || []).find(a => a.type === "app" && sameName(a.name) === name);
    if (!app) return "";
    // the double-size cover (1200×1800) when the game has one: the 600×900 one comes out soft on a 1080-wide picture
    for (const f of ["library_600x900_2x.jpg", "library_600x900.jpg"]) {
      const u = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/" + app.id + "/" + f;
      if ((await fetch(u, { method: "HEAD", signal: AbortSignal.timeout(15000) })).ok) return u;
    }
    return "";
  } catch (e) { console.log("Deal card " + title + ": Steam search failed: " + e.message); return ""; }
}
// a PlayStation game's own portrait cover (its "PORTRAIT_BANNER", 2:3, PlayStation's branding), from the store's details
// of the product (metGetProductById, as jobs/media.js); the data jobs keep only its square art. Old PS4 listings have none.
const PS_PRODUCT_HASH = "a128042177bd93dd831164103d53b73ef790d56f51dae647064cb8f9d9fc9d1a";
async function sonyArt(pid) {
  try {
    const r = await fetch("https://web.np.playstation.com/api/graphql/v1/op?operationName=metGetProductById&variables=" + encodeURIComponent(JSON.stringify({ productId: pid })) +
      "&extensions=" + encodeURIComponent(JSON.stringify({ persistedQuery: { version: 1, sha256Hash: PS_PRODUCT_HASH } })),
      { headers: { "x-psn-store-locale-override": "en-US", "content-type": "application/json" }, signal: AbortSignal.timeout(15000) });
    const p = r.ok ? ((await r.json()).data || {}).productRetrieve || {} : {};
    const m = (p.media || []).concat((p.concept || {}).media || []).find(x => x.role === "PORTRAIT_BANNER" && x.type === "IMAGE" && x.url);
    return m ? m.url : "";
  } catch (e) { console.log("Deal card " + pid + ": PlayStation store details failed: " + e.message); return ""; }
}
async function portraitArt(plat, it) {
  if (!xbPosters) xbPosters = load("xbox_posters.json") || {};
  if (plat === "xbox" && xbPosters[it.key]) return [fullImg(xbPosters[it.key]), "the Xbox store"];
  if (plat === "ps") { const u = await sonyArt(it.key); if (u) return [u, "the PlayStation store"]; }
  const title = it.name || String(it.title || "").replace(/ – \d+% off \((Xbox|PlayStation)\)$/, ""), name = sameName(title);
  if (!name) return ["", ""];
  const steam = await steamArt(title, name);
  if (steam) return [steam, "Steam"];
  if (!xbNames) {
    xbNames = {};
    ((load("xbox_catalog_lite.json") || {}).games || []).forEach(r => {
      const k = sameName(r[1]);
      if (k && xbPosters[r[0]] && !/xbox/i.test(r[1]) && !xbNames[k]) xbNames[k] = xbPosters[r[0]];
    });
  }
  if (xbNames[name]) return [fullImg(xbNames[name]), "the Xbox store's same game"];
  return ["", ""];
}
// the store logos on a deal's picture: both stores' (Xbox's first, as in the post's hashtags) when the post names both,
// because the game is on sale on the other store too (jobs/social.js otherDeal and dealOf), else its own store's
const logosOf = (plat, it) => it.other && it.deal && PLAT[it.other.plat] && !(it.other.ends && !(Date.parse(it.other.ends) > Date.now())) ? ["xbox", "ps"] : [plat];
// the label on the portrait pictures (Instagram, Pinterest), where the picture is seen before the text: "$20.99 · 70% off";
// both stores at different prices or editions: "Up to 75% off" (the prices are in the text)
function labelOf(plat, it) {
  const d = it.deal, o = logosOf(plat, it).length > 1 ? it.other : null, pct = o ? Math.max(d.pct, o.pct) : d.pct;
  const off = (o && o.pct !== d.pct ? "Up to " : "") + pct + "% off";
  return o && (o.price.toFixed(2) !== d.price.toFixed(2) || o.edition) ? off : money(d.price, d.currency) + " · " + off.replace("Up", "up");
}
function dealHtml(plat, it, w, h, src, fit) {
  const P = PLAT[plat], s = Math.max(Math.min(w, h), w * .75),   // a landscape picture shows narrower than its width suggests: bigger marks
    r = n => Math.round(s * n), img = esc(sized(src, Math.min(1920, Math.max(w, h))));
  return `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Unbounded:wght@700;800&family=Figtree:wght@700;800&display=block" rel="stylesheet">
<style>
*{box-sizing:border-box;margin:0}
body{width:${w}px;height:${h}px;overflow:hidden;font-family:Figtree,sans-serif;color:#fff;background:${P.bg};position:relative}
.bg{position:absolute;inset:-80px;background:url("${img}") center/cover;filter:blur(40px) brightness(.5) saturate(1.25)}
.art{position:absolute;inset:0;width:100%;height:100%;display:block;object-fit:${fit === "cover" ? "cover;object-position:center " + (h > w ? "top" : "30%") : "contain;filter:drop-shadow(0 20px 50px rgba(0,0,0,.6))"}}
.sh{position:absolute;left:0;right:0;pointer-events:none}
.sh.t{top:0;height:${r(.34)}px;background:linear-gradient(180deg,rgba(0,0,0,.55),rgba(0,0,0,0))}
.sh.b{bottom:0;height:${r(.3)}px;background:linear-gradient(0deg,rgba(0,0,0,.72),rgba(0,0,0,0))}
.plat{position:absolute;left:${r(.045)}px;top:${r(.045)}px;display:flex;align-items:center;padding:${r(.016)}px;
  border-radius:999px;background:rgba(8,12,18,.55);border:1px solid rgba(255,255,255,.18);backdrop-filter:blur(10px);box-shadow:0 8px 26px rgba(0,0,0,.35)}
.plat img{height:${r(.072)}px;width:auto;display:block}
.plat i{width:1px;align-self:stretch;margin:${r(.012)}px ${r(.02)}px;background:rgba(255,255,255,.3)}
.price{position:absolute;left:${r(.045)}px;bottom:${r(.045)}px;padding:${r(.02)}px ${r(.034)}px;border-radius:999px;
  background:rgba(8,12,18,.82);border:1px solid rgba(255,255,255,.18);box-shadow:0 8px 26px rgba(0,0,0,.35);font-weight:800;font-size:${r(.052)}px;line-height:1.1}
</style></head><body>
${fit === "cover" ? "" : `<div class="bg"></div>`}<img class="art" src="${img}">
<div class="sh t"></div><div class="sh b"></div>
<div class="plat">${logosOf(plat, it).map(k => `<img src="${LOGO[k]}" alt="${PLAT[k].name}" onerror="this.parentNode.remove()">`).join("<i></i>")}</div>
${h > w ? `<div class="price">${esc(labelOf(plat, it))}</div>` : ""}
</body></html>`;
}

const SITE = "https://gamedealtrack.com";
// the platforms' logos, as the site shows them (its img/ph-*.png); a picture without it if it doesn't load
const LOGO = { xbox: SITE + "/img/ph-xbox.png?v=2", ps: SITE + "/img/ph-ps.png" };
// each network's picture, in its feed's best shape, and the art it's drawn from first (the other one framed, else)
//   tall    1080×1350 (4:5)    Instagram
//   poster  1000×1500 (2:3)    Pinterest
//   wide    1600×900  (16:9)   X and Facebook; Threads and Bluesky for a game on sale on both stores
//   link    1200×630  (1.91:1) Bluesky (its link card)
const SHAPES = [["tall", 1080, 1350, "poster"], ["poster", 1000, 1500, "poster"], ["wide", 1600, 900, "hero"], ["link", 1200, 630, "hero"]];
async function dealCards(name) {   // name: xbox, ps, or resend (its items say their store)
  const file = "social/" + name + "-queue.json", q = read(file, { items: [] }), items = q.items || [];
  const redraw = process.env.SOCIAL_REDRAW === "1";
  const todo = items.filter(it => it.deal && (redraw || !it.pics));
  const out = path.join(DATA, "social", "img");
  fs.mkdirSync(out, { recursive: true });
  if (todo.length) {
    const b = await browser();
    for (const it of todo) {
      const plat = it.plat === "ps" || it.plat === "xbox" ? it.plat : name;
      if (!it.hero) it.hero = wideArt(plat, it.key) || "";   // the post's own plain picture (jobs/social.js) uses it too
      const base = plat + "-deal-" + new Date().toISOString().slice(0, 10).replace(/-/g, "") + "-" + String(it.key).replace(/[^A-Za-z0-9]/g, "").slice(0, 40)
        + (redraw ? "-r" + Date.now().toString(36) : "");   // a new name: the networks and the site's cache may have the old picture
      const [portrait, from] = await portraitArt(plat, it);
      if (portrait) { it.poster = portrait; console.log("Deal card " + it.title + ": portrait art from " + from); }
      delete it.portrait;   // known once the tall picture is drawn
      const pics = {};
      for (const [shape, w, h, art] of SHAPES) {
        // the portrait shapes: only portrait art, filling the picture (none: no picture, and no Instagram or Pinterest
        // post); the wide ones: the hero art filling it, else the poster whole on a blurred copy of itself
        const tall = art === "poster";
        const tries = (tall ? (it.portrait === false ? [] : [[it.poster, "cover"]]) : [[it.hero, "cover"], [it.poster, "frame"]]).filter(t => t[0]);
        let done = false;
        for (const [src, fit] of tries) {
          try {
            const page = await b.newPage({ viewport: { width: w, height: h } });
            await page.setContent(dealHtml(plat, it, w, h, src, fit), { waitUntil: "networkidle", timeout: 60000 }).catch(() => {});
            await page.evaluate(() => document.fonts.ready);
            const ar = await page.evaluate(() => { const i = document.querySelector(".art"); return i && i.complete && i.naturalWidth ? i.naturalWidth / i.naturalHeight : 0; });
            const name = base + "-" + shape + ".jpg";
            if (ar && tall && ar > .85) { it.portrait = false; console.log("Deal card " + it.title + ": its art isn't portrait (" + ar.toFixed(2) + ":1), no Instagram or Pinterest post"); }
            else if (ar) { await page.screenshot({ path: path.join(out, name), type: "jpeg", quality: 88 }); pics[shape] = { file: "social/img/" + name, url: SITE + "/social-img/" + name }; done = true; if (tall) it.portrait = true; }
            await page.close();
          } catch (e) { console.log("Deal card " + it.title + " (" + shape + ") failed: " + e.message); }
          if (done) break;
        }
        if (!done && tall && it.portrait !== false) { it.portrait = false; console.log("Deal card " + it.title + " (" + shape + "): no portrait art, no Instagram or Pinterest post"); }
        else if (!done && !tall) console.log("Deal card " + it.title + " (" + shape + "): no art loaded, the post keeps the plain picture");
      }
      // without portrait art, no portrait pictures (an old one from before would be the zoomed-in square); a wide shape
      // that failed to redraw keeps its old picture
      it.pics = Object.assign({}, it.pics, pics);
      if (it.portrait === false) { delete it.pics.tall; delete it.pics.poster; }
      if (!Object.keys(it.pics).length) delete it.pics;
      console.log("Deal card: " + base + " (" + it.title + ")");
    }
    await b.close();
    fs.writeFileSync(path.join(DATA, file), JSON.stringify(Object.assign(q, { items })));
  } else console.log("Deal cards " + name + ": nothing new in the queue");
  // keep the deal pictures 14 days (a queued post waits at most a few days)
  const cutoff = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10).replace(/-/g, "");
  fs.readdirSync(out).forEach(f => { const m = f.match(/^(?:xbox|ps)-deal-(\d{8})-/); if (m && m[1] < cutoff) fs.unlinkSync(path.join(out, f)); });
}

async function browser() {
  let pw;
  try { pw = require("playwright-core"); } catch (e) { pw = require("playwright"); }
  const exe = process.env.CHROME_PATH || (fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined);
  return pw.chromium.launch(exe ? { executablePath: exe } : {});
}

if (require.main === module) {
  const [mode, plat] = process.argv.slice(2);
  if (mode !== "deals") { console.log("usage: node jobs/social-card.js deals xbox|ps|resend"); process.exit(1); }
  dealCards(plat === "ps" || plat === "resend" ? plat : "xbox").catch(e => { console.error("Social cards failed: " + e.message); process.exit(0); });
}
module.exports = { PLAT, LOGO, SITE, esc, money, fullImg, browser };
