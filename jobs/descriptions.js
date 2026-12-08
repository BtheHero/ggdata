// Every game's store description in the site's other languages, for its game pages in those languages (the site's
// lib/lang.js shows the language's text in place of the English one).
//
//   data/desc/<plat>-<lang>-<n>.json  {updatedAt, games: {id: text}}: the stores' own text; [text, 1] when it is a
//                                     machine translation (the store has none in that language). n: the game pages'
//                                     64 groups (shardOf). plat: xbox | ps. lang: es pt fr de it pl tr ru ja ko zh.
//   data/desc/<plat>-state.json      {id: [hash of the English text, day looked up (yyyymmdd)]}
//
// The stores first: Xbox from Microsoft's catalog (20 games a request, one language at a time); PlayStation from the
// store's product data (one product and language a request: PS_DESC_MAX requests a run, new games first). A game is
// looked up again when its English description changes, or after STALE_DAYS. A language the store doesn't have is
// machine-translated afterwards by jobs/translate.js (the Translate workflow); the store's own text replaces it when
// there is one.
const fs = require("fs"), path = require("path");

const SHARDS = 64;
const LANGS = ["es", "pt", "fr", "de", "it", "pl", "tr", "ru", "ja", "ko", "zh"];
// Microsoft's catalog: the language asked for (it answers with the closest it has, "neutral" for none)
const XBOX_LANG = { es: "es-es", pt: "pt-br", fr: "fr-fr", de: "de-de", it: "it-it", pl: "pl-pl", tr: "tr-tr", ru: "ru-ru", ja: "ja-jp", ko: "ko-kr", zh: "zh-cn" };
// PlayStation's store: the locale (Russian from the Ukrainian store, simplified Chinese from Hong Kong's), and the store
// whose product it asks for. A product id belongs to one store (UP… is the US one's; Spain's is the European EP…), and a
// store asked about another's product answers "Product not available", so each language asks its own store for the
// game's edition there: the product id the PlayStation regions job saved in ps_prices_<code>.json (jobs/ps-editions.js).
const PS_LOCALE = { es: "es-ES", pt: "pt-BR", fr: "fr-FR", de: "de-DE", it: "it-IT", pl: "pl-PL", tr: "tr-TR", ru: "ru-UA", ja: "ja-JP", ko: "ko-KR", zh: "zh-Hans-HK" };
const PS_STORE = { es: "EU", pt: "BR", fr: "EU", de: "EU", it: "EU", pl: "EU", tr: "TR", ru: "UA", ja: "JP", ko: "KR", zh: "HK" };
const LANG_NAME = { es: "Spanish (Spain)", pt: "Brazilian Portuguese", fr: "French", de: "German", it: "Italian", pl: "Polish", tr: "Turkish",
  ru: "Russian", ja: "Japanese", ko: "Korean", zh: "Simplified Chinese" };
const STALE_DAYS = 30;
const PS_DESC_MAX = Number(process.env.PS_DESC_MAX) || 12000;   // PlayStation requests a run
const PS_GQL = "https://web.np.playstation.com/api/graphql/v1/op";
const PS_PRODUCT_HASH = "a128042177bd93dd831164103d53b73ef790d56f51dae647064cb8f9d9fc9d1a";   // metGetProductById

function shardOf(id) {
  let h = 0;
  const s = String(id).toUpperCase();
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0;
  return h % SHARDS;
}
const today = () => Number(new Date().toISOString().slice(0, 10).replace(/-/g, ""));
const daysAgo = n => Number(new Date(Date.now() - n * 864e5).toISOString().slice(0, 10).replace(/-/g, ""));
const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return fallback; } };
const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
// the same cleaning as the English text (descText_ in gs/xbox.gs: tags, entities, "this edition includes" lists, length)
const clean = (short, long) => (typeof descText_ === "function" ? descText_(short, long) : String(long || short || "").trim()) || "";
const sameText = (a, b) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

// ---------- the files ----------
// the English descriptions: the game pages' data (data/<plat>_games_<n>.json, built by the pages jobs)
function english(dataDir, plat) {
  const out = {};
  for (let n = 0; n < SHARDS; n++) {
    const games = (readJson(path.join(dataDir, `${plat}_games_${n}.json`), {}).games) || {};
    // (not the products only other regions' stores sell, rg: their text is their own store's, often not English)
    Object.keys(games).forEach(id => { const g = games[id]; if (g && !g.a && !g.rg && g.d && String(g.d).trim()) out[id] = { en: String(g.d).trim(), pid: g.pi || id, k: g.k }; });
  }
  return out;
}
function loadLang(dir, plat, lang) {
  const all = {};
  for (let n = 0; n < SHARDS; n++) Object.assign(all, (readJson(path.join(dir, `${plat}-${lang}-${n}.json`), {}).games) || {});
  return all;
}
function saveLang(dir, plat, lang, all) {
  const shards = Array.from({ length: SHARDS }, () => ({}));
  Object.keys(all).forEach(id => { shards[shardOf(id)][id] = all[id]; });
  const now = new Date().toISOString();
  shards.forEach((games, n) => {
    const f = path.join(dir, `${plat}-${lang}-${n}.json`);
    const old = readJson(f, null);
    if (old && JSON.stringify(old.games) === JSON.stringify(games)) return;   // unchanged: not uploaded again
    fs.writeFileSync(f, JSON.stringify({ updatedAt: now, games }));
  });
}
const isMt = v => Array.isArray(v);

// ---------- the stores ----------
// Xbox: Microsoft's catalog, 20 products a request, in one language
function xboxLookup(need, loc, stats) {
  const ids = Object.keys(need);
  for (let i = 0; i < ids.length; i += 200) {
    const groups = [];
    for (let j = i; j < Math.min(i + 200, ids.length); j += 20) groups.push(ids.slice(j, j + 20));
    for (const lang of LANGS) {
      const res = UrlFetchApp.fetchAll(groups.map(g => ({ muteHttpExceptions: true,
        url: "https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=" + g.join(",") + "&market=US&languages=" + XBOX_LANG[lang] + "&MS-CV=DGU1mcuYo0WMMp%2BF.1" })));
      groups.forEach((g, k) => {
        let products = [];
        try { products = JSON.parse(res[k].getContentText()).Products || []; } catch (e) { stats.failed++; return; }
        products.forEach(p => {
          const id = String(p.ProductId || "").toUpperCase(), lp = (p.LocalizedProperties || [])[0];
          if (!need[id] || !lp) return;
          need[id].seen = true;
          // the language asked for ("es", "es-es", "es-019"...); "neutral" or another one: the store has none
          if (!String(lp.Language || "").toLowerCase().startsWith(lang)) return;
          const t = clean(lp.ShortDescription, lp.ProductDescription);
          if (t && !sameText(t, need[id].en)) { loc[lang][id] = t; stats.store++; }
        });
      });
    }
    Utilities.sleep(200);
  }
}
// PlayStation: the store's product data, one product and language a request
// each store's product id of every game it sells ({store code: {game id: product id}})
function psStoreIds(dataDir) {
  const out = {};
  new Set(Object.values(PS_STORE)).forEach(code => {
    const prices = readJson(path.join(dataDir, `ps_prices_${code}.json`), {}).prices || {}, ids = out[code] = {};
    Object.keys(prices).forEach(id => { const rid = prices[id] && prices[id][4]; if (/^[A-Z]{2}\d{4}-/.test(String(rid || ""))) ids[id] = rid; });
  });
  return out;
}
function psLookup(need, loc, stats, budget, storeIds) {
  const jobs = [], done = {};
  // (a store that doesn't sell the game has no text for it: that language is done, and machine-translated)
  Object.keys(need).forEach(id => LANGS.forEach(lang => {
    const rid = storeIds[PS_STORE[lang]][id];
    if (rid) jobs.push([id, lang, rid]); else done[id] = (done[id] || 0) + 1;
  }));
  const todo = jobs.slice(0, budget);
  for (let i = 0; i < todo.length; i += 10) {
    const group = todo.slice(i, i + 10);
    const res = UrlFetchApp.fetchAll(group.map(([id, lang, rid]) => ({ muteHttpExceptions: true,
      url: PS_GQL + "?operationName=metGetProductById&variables=" + encodeURIComponent(JSON.stringify({ productId: rid })) +
        "&extensions=" + encodeURIComponent(JSON.stringify({ persistedQuery: { version: 1, sha256Hash: PS_PRODUCT_HASH } })),
      headers: { "x-psn-store-locale-override": PS_LOCALE[lang], "content-type": "application/json" } })));
    group.forEach(([id, lang], k) => {
      let prod = null;
      try { const j = JSON.parse(res[k].getContentText()); prod = j && j.data && j.data.productRetrieve; } catch (e) {}
      if (!prod) { stats.failed++; return; }
      done[id] = (done[id] || 0) + 1;
      const d = {};
      (prod.descriptions || []).forEach(x => { d[x.type] = x.value; });
      const t = clean(d.SHORT, d.LONG);
      if (t && !sameText(t, need[id].en)) { loc[lang][id] = t; stats.store++; }
    });
    if (stats.failed > 300 && stats.failed > stats.store) { console.log("PlayStation: too many failures, stopping for this run"); break; }
    Utilities.sleep(250);
  }
  // games looked up in every language this run
  Object.keys(done).forEach(id => { if (done[id] === LANGS.length) need[id].seen = true; });
}

// ---------- the job ----------
async function descriptions(dataDir) {
  const dir = path.join(dataDir, "desc");
  fs.mkdirSync(dir, { recursive: true });
  const all = {}, loc = {};
  for (const plat of ["xbox", "ps"]) {
    all[plat] = english(dataDir, plat);
    loc[plat] = {};
    LANGS.forEach(l => { loc[plat][l] = loadLang(dir, plat, l); });
    const state = readJson(path.join(dir, `${plat}-state.json`), {});
    // games that left the store or lost their description
    LANGS.forEach(l => Object.keys(loc[plat][l]).forEach(id => { if (!all[plat][id]) delete loc[plat][l][id]; }));
    Object.keys(state).forEach(id => { if (!all[plat][id]) delete state[id]; });
    // to look up: new games, changed English text, or looked up longest ago (over STALE_DAYS)
    const stale = daysAgo(STALE_DAYS), need = {};
    Object.keys(all[plat]).forEach(id => {
      const s = state[id], h = hash(all[plat][id].en);
      if (!s || s[0] !== h || s[1] < stale) {
        need[id] = all[plat][id];
        if (s && s[0] !== h) LANGS.forEach(l => { delete loc[plat][l][id]; });   // the old text's translations
      } else all[plat][id].seen = true;
    });
    const order = Object.keys(need).sort((a, b) => (state[a] ? state[a][1] : 0) - (state[b] ? state[b][1] : 0));   // never looked up first
    const sorted = {};
    order.forEach(id => { sorted[id] = need[id]; });
    const stats = { store: 0, failed: 0 };
    if (plat === "xbox") xboxLookup(sorted, loc[plat], stats);
    else psLookup(sorted, loc[plat], stats, PS_DESC_MAX, psStoreIds(dataDir));
    let seen = 0;
    Object.keys(sorted).forEach(id => { if (sorted[id].seen) { state[id] = [hash(sorted[id].en), today()]; seen++; } });
    fs.writeFileSync(path.join(dir, `${plat}-state.json`), JSON.stringify(state));
    const have = l => Object.values(loc[plat][l]).filter(v => !isMt(v)).length, mt = l => Object.values(loc[plat][l]).filter(isMt).length;
    console.log(`${plat}: ${Object.keys(all[plat]).length} games with a description; ${seen} of ${order.length} due looked up (${stats.store} store texts, ${stats.failed} failed requests)`);
    console.log(`${plat}: ` + LANGS.map(l => `${l} ${have(l)}+${mt(l)}`).join(", ") + " (store + machine-translated)");
  }
  for (const plat of ["xbox", "ps"]) LANGS.forEach(l => saveLang(dir, plat, l, loc[plat][l]));
}

module.exports = { descriptions, shardOf, LANGS, LANG_NAME, english, loadLang, saveLang, readJson, hash, isMt, sameText };
