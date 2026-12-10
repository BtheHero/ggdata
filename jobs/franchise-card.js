// The week's franchise sale pictures (jobs/franchise.js picks the franchise), for jobs/social.js franchise.
//
//   node jobs/franchise-card.js       both stores: picks each one's franchise and draws its pictures
//   FRANCHISE_STORE=xbox|ps, FRANCHISE_PICK=<name>   (a manual run) one store only, that franchise (jobs/franchise.js)
//
// Writes data/social/img/<plat>-fr-<date>-<shape>.jpg, served by the site at /social-img/<name>:
//   cover     1080×1350  the franchise's covers as a wall, its name, how many games and from what price (Instagram's first)
//   page<N>   1080×1350  its games, oldest first, at most 7 a picture (Instagram's carousel after the cover)
//   wide      1600×900   the name and its games in one picture, 6 and "+N more" past 7 (X, Facebook)
//   wide<N>   1600×900   one per page when there are more than 7 games (Facebook shows them all, in one post)
//   link      1200×630   as wide, Bluesky's link card
//   poster    1000×1500  as wide, Pinterest (the size of the other pins, so the board's grid stays even)
// and data/social/franchise-<plat>.json: the pick (jobs/franchise.js) and its pictures ({ file, url }; the pages' and
// wides' as addresses), or {} when there's none this week.
// No years, Metascores or site address on the pictures: they crowd them, and an address makes the account look like a bot's.
const fs = require("fs"), path = require("path");
const F = require("./franchise.js");
const { PLAT, LOGO, SITE, esc, money, browser } = require("./social-card.js");
const DATA = path.resolve(process.env.DATA_DIR || "data");
const FONTS = `<link href="https://fonts.googleapis.com/css2?family=Unbounded:wght@600;700;800&family=Figtree:wght@500;600;700;800;900&display=block" rel="stylesheet">`;
// store art at the width drawn (PlayStation's server also wants a height, or it sends the full size)
const img = (u, w) => u + (u.includes("?") ? "&" : "?") + "w=" + w + (u.includes("playstation.com") ? "&h=" + w : "");
const pct = g => Math.round((1 - g.price / g.msrp) * 100);
const ratio = plat => plat === "xbox" ? "2/3" : "1/1";   // Xbox's store art is a portrait poster, PlayStation's square
const wallOf = (fr, n) => Array.from({ length: n }, (_, i) => fr.games[i % fr.games.length]);
const badge = plat => `<div class="k"><img src="${LOGO[plat]}" alt="${PLAT[plat].name}" onerror="this.parentNode.remove()"></div>`;
const head = (w, h, P) => `<!doctype html><html><head><meta charset="utf-8">${FONTS}<style>*{box-sizing:border-box;margin:0}
body{width:${w}px;height:${h}px;overflow:hidden;font-family:Figtree,sans-serif;color:#f2f7f4;background:${P.bg};position:relative}
.k{position:absolute;display:flex;padding:16px;border-radius:999px;background:rgba(8,12,18,.55);border:1px solid rgba(255,255,255,.18)}
.k img{height:84px;width:auto;display:block}`;
const row = (plat, g, w) => `<div class="r"><img src="${esc(img(g.image || g.sq, w))}"><div class="n">${esc(g.name)}</div>` +
  `<div class="p"><b>${money(g.price, g.currency)}</b><span>-${pct(g)}%</span></div></div>`;

// the cover: the franchise's covers behind, its name, how many games and from what price
function cover(fr) {
  const P = PLAT[fr.plat];
  return head(1080, 1350, P) + `
.wall{position:absolute;inset:-40px;display:grid;grid-template-columns:repeat(4,1fr);gap:14px;transform:rotate(-8deg) scale(1.25);opacity:.55}
.wall div{aspect-ratio:${ratio(fr.plat)};background-size:cover;background-position:center;border-radius:16px}
.fade{position:absolute;inset:0;background:linear-gradient(180deg,${P.bg}00 0%,${P.bg}cc 45%,${P.bg} 72%)}
.k{left:70px;top:70px}
.t{position:absolute;left:70px;right:70px;bottom:90px}
.t small{display:block;font:800 30px Figtree;letter-spacing:.14em;text-transform:uppercase;color:#ffcf5a}
.t h1{margin:14px 0 22px;font:900 ${fr.name.length > 14 ? 104 : 118}px/.98 Figtree;letter-spacing:-.03em}
.t p{font:700 44px/1.25 Figtree}.t p b{font:800 44px Unbounded;color:${P.c1}}
</style></head><body>
<div class="wall">${wallOf(fr, 12).map(g => `<div style="background-image:url('${esc(img(g.image || g.sq, 400))}')"></div>`).join("")}</div><div class="fade"></div>
${badge(fr.plat)}
<div class="t"><small>Franchise sale</small><h1>${esc(fr.name)}</h1><p>${fr.games.length} games on sale, from <b>${money(fr.from, fr.currency)}</b></p></div>
</body></html>`;
}

// a page of the line-up: its games with price and discount. Rows sized for the first page, so every page looks alike.
function lineup(fr, games, first) {
  const P = PLAT[fr.plat], n = first, h = Math.min(175, Math.floor((1350 - 140 - 90 - (n - 1) * 12) / n));
  return head(1080, 1350, P) + `
body{padding:70px}
h2{font:800 46px/1.1 Figtree;margin-bottom:34px}h2 i{font-style:normal;color:${P.c1}}
.r{display:flex;align-items:center;gap:22px;height:${h}px;margin-bottom:12px;padding:${Math.round(h * .09)}px 22px ${Math.round(h * .09)}px ${Math.round(h * .09)}px;border-radius:20px;background:rgba(255,255,255,.045);border:1px solid ${P.line}}
.r img{height:100%;aspect-ratio:${ratio(fr.plat)};object-fit:cover;border-radius:12px}
.n{flex:1;min-width:0;font:700 ${Math.min(36, h * .3)}px/1.15 Figtree;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.p{text-align:right}.p b{font:800 ${Math.min(36, h * .3)}px Unbounded;color:${P.c1}}.p span{display:block;margin-top:4px;font:700 ${Math.min(24, h * .2)}px Figtree;color:#ffcf5a}
</style></head><body><h2>The <i>${esc(fr.name)}</i> games on sale</h2>
${games.map(g => row(fr.plat, g, 300)).join("")}
</body></html>`;
}

// both in one picture: the covers and name beside (wide) or above (tall) the games
function combo(fr, w, h, games, more) {
  const P = PLAT[fr.plat], wide = w > h, n = games.length + (more ? 1 : 0);
  const hd = wide ? 0 : Math.round(h * .3), pad = wide ? 50 : 56, listW = wide ? Math.round(w * .62) : w;
  const rh = Math.min(wide ? 150 : 178, Math.floor((h - hd - pad * 2 - (n - 1) * 10) / n)), f = k => Math.round(Math.min(k * rh, k * (wide ? 110 : 125)));
  const big = fr.name.length > 14;
  return head(w, h, P) + `
.side{position:absolute;left:0;top:0;${wide ? `bottom:0;width:${w - listW}px` : `right:0;height:${hd + 40}px`};overflow:hidden}
.wall{position:absolute;inset:-60px;display:grid;grid-template-columns:repeat(${wide ? 3 : 4},1fr);gap:12px;transform:rotate(-8deg) scale(1.2);opacity:.5}
.wall div{aspect-ratio:${ratio(fr.plat)};background-size:cover;background-position:center;border-radius:14px}
.fade{position:absolute;inset:0;background:${wide ? `linear-gradient(90deg,${P.bg}00 0%,${P.bg}aa 60%,${P.bg} 100%),linear-gradient(180deg,${P.bg}00 30%,${P.bg} 95%)` : `linear-gradient(180deg,${P.bg}33 0%,${P.bg}cc 60%,${P.bg} 100%)`}}
.k{left:${pad}px;top:${pad}px}
.t{position:absolute;left:${pad}px;right:${pad}px;bottom:${wide ? pad : 40}px}
.t small{display:block;font:800 ${wide ? 26 : 24}px Figtree;letter-spacing:.14em;text-transform:uppercase;color:#ffcf5a}
.t h1{margin:10px 0 14px;font:900 ${wide ? (big ? 74 : 84) : (big ? 84 : 96)}px/.98 Figtree;letter-spacing:-.03em}
.t p{font:700 34px/1.25 Figtree}.t p b{font:800 1em Unbounded;color:${P.c1}}
.ls{position:absolute;${wide ? `right:${pad}px;top:${pad}px;bottom:${pad}px;width:${listW - pad * 1.5}px` : `left:${pad}px;right:${pad}px;top:${hd + 40}px;bottom:${pad}px`};
  display:grid;grid-template-rows:repeat(${n},${rh}px);gap:10px;align-content:center}
.r{display:flex;align-items:center;gap:16px;padding:${Math.round(rh * .09)}px 18px ${Math.round(rh * .09)}px ${Math.round(rh * .09)}px;border-radius:16px;background:rgba(255,255,255,.045);border:1px solid ${P.line};min-width:0}
.r img{height:100%;aspect-ratio:${ratio(fr.plat)};object-fit:cover;border-radius:10px}
.n{flex:1;min-width:0;font:700 ${f(.3)}px/1.15 Figtree;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.r.more{justify-content:center;font:700 ${f(.28)}px Figtree;color:${P.mute}}
.p{text-align:right}.p b{font:800 ${f(.28)}px Unbounded;color:${P.c1}}.p span{display:block;margin-top:3px;font:700 ${f(.2)}px Figtree;color:#ffcf5a}
</style></head><body>
<div class="side"><div class="wall">${wallOf(fr, 12).map(g => `<div style="background-image:url('${esc(img(g.image || g.sq, 300))}')"></div>`).join("")}</div><div class="fade"></div>
${badge(fr.plat)}
<div class="t"><small>Franchise sale</small><h1>${esc(fr.name)}</h1><p>${fr.games.length} games on sale, from <b>${money(fr.from, fr.currency)}</b></p></div></div>
<div class="ls">${games.map(g => row(fr.plat, g, 240)).join("")}${more ? `<div class="r more">+${more} more ${esc(fr.name)} games on sale</div>` : ""}</div>
</body></html>`;
}

async function draw(b, file, w, h, html) {
  const page = await b.newPage({ viewport: { width: w, height: h } });
  await page.setContent(html, { waitUntil: "networkidle", timeout: 60000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: file, type: "jpeg", quality: 88 });
  await page.close();
}

async function main() {
  const out = path.join(DATA, "social", "img"), day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  fs.mkdirSync(out, { recursive: true });
  let b = null;
  // FRANCHISE_STORE (a manual run): one store only; the other's pick isn't drawn or posted this time
  const only = process.env.FRANCHISE_STORE;
  for (const plat of ["xbox", "ps"].filter(p => !only || only === "both" || p === only)) {
    console.log("Franchise " + plat + ":");
    const fr = F.pick(plat, { log: true }), info = path.join(DATA, "social", "franchise-" + plat + ".json");
    if (!fr) { fs.writeFileSync(info, "{}"); console.log("  none this week"); continue; }
    b = b || await browser();
    const pics = {}, pg = F.pages(fr), sh = F.shown(fr);
    const put = async (shape, w, h, html) => {
      const name = plat + "-fr-" + day + "-" + fr.slug + "-" + shape + ".jpg";
      await draw(b, path.join(out, name), w, h, html);
      console.log("  social/img/" + name);
      return { file: "social/img/" + name, url: SITE + "/social-img/" + name };
    };
    pics.tall = await put("cover", 1080, 1350, cover(fr));
    pics.slides = [];
    for (const [i, g] of pg.entries()) pics.slides.push((await put("page" + (i + 1), 1080, 1350, lineup(fr, g, pg[0].length))).url);
    pics.wide = await put("wide", 1600, 900, combo(fr, 1600, 900, sh.games, sh.more));
    if (pg.length > 1) { pics.wides = []; for (const [i, g] of pg.entries()) pics.wides.push((await put("wide" + (i + 1), 1600, 900, combo(fr, 1600, 900, g, 0))).url); }
    pics.link = await put("link", 1200, 630, combo(fr, 1200, 630, sh.games, sh.more));
    pics.poster = await put("poster", 1000, 1500, combo(fr, 1000, 1500, sh.games, sh.more));
    fs.writeFileSync(info, JSON.stringify({ at: new Date().toISOString(), fr, pics }));
    console.log("  " + fr.name + ": " + fr.games.map(g => g.name).join(", "));
  }
  if (b) await b.close();
  // keep the franchise pictures 30 days (posted within the week)
  const cutoff = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10).replace(/-/g, "");
  fs.readdirSync(out).forEach(f => { const m = f.match(/^(?:xbox|ps)-fr-(\d{8})-/); if (m && m[1] < cutoff) fs.unlinkSync(path.join(out, f)); });
}
if (require.main === module) main().catch(e => { console.error("Franchise cards failed: " + e.message); process.exit(0); });
module.exports = { cover, lineup, combo };
