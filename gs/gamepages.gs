// Game pages of both stores (data/xbox_games_<n>.json, data/ps_games_<n>.json), from the files the other jobs save.
// Run by run.js (jobs "pages" and "pspages").
// ---------- Game pages (gamedealtrack.com/game/...) ----------
// A page for every game. The site's Cloudflare function builds each page from small "shard" files written here:
// every game of a platform goes in one of GAME_SHARDS files by its id (shardOf_), so a page only needs one small file.
//
// Run exportGamePages once by hand, then createGamePagesTrigger once: it then runs after the exports, twice a day
// (Xbox, then PlayStation in a second run that starts by itself).
// It only reads files the exports already saved (full game list, deals, ratings, Metacritic, price history),
// so it uses no requests to the stores.

const GAME_SHARDS = 64;

// ---------- Add-ons ----------
// PlayStation lists add-ons with the games on sale; their kind says which is which ("Map", "Costume", "Season Pass"…).
// Xbox's are looked up separately (XboxAddOns.gs), with a kind guessed from the title.
// Each add-on is matched to its game by name (add-on titles start with the game's: "theHunter: Call of the Wild - Yukon
// Valley"), so the game's page can list its add-ons (on sale first) and the add-on's page can link to its game.
const PS_ADDON_KINDS = /^(add-?on|add-on pack|map|level|costume|vehicle|character|item|episode|season pass|virtual currency|weapons?|track|avatar|theme|soundtrack|expansion)$/i;
const ADDONS_MAX = 40;   // add-ons kept for a game's page (on sale first); adn = how many it has in all, ads = how many are on sale
const addOnName_ = t => String(t || "").toLowerCase().replace(/[™®©]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
// A game's name without its edition ("… Ultimate Edition", ": Deluxe Edition", "… - Cross-Gen Bundle") or platform,
// so every edition of a game has the same one (also used for "Other editions": addRelated_)
function edStrip_(t) {
  let s = String(t || "").replace(/[™®©]/g, "").replace(/\s*[([](pc|windows|xbox[^)\]]*|ps[45][^)\]]*)[)\]]\s*$/i, "");
  const parts = s.split(/\s*(?:[:–—|]|\s-\s)\s*/);   // only the part after the last separator can name the edition
  if (parts.length > 1 && /\b(edition|bundle|version)\b/i.test(parts[parts.length - 1])) s = parts.slice(0, -1).join(" ");
  return s.replace(/\s*((standard|deluxe|ultimate|premium|gold|vault|complete|definitive|digital|collector'?s|anniversary|special|enhanced|legendary|launch|cross-gen|game of the year|goty|platinum|limited|super|\d+(st|nd|rd|th))\s+)+(edition|bundle)\b.*$/i, "")
    .replace(/\b(for )?(xbox one|xbox series x\|s|xbox series x|windows( 10)?|pc|ps4|ps5)\b/gi, " ").replace(/\s+/g, " ").trim();
}
// How complete an edition is: 0 standard, 1 deluxe/gold/premium…, 2 ultimate/complete/definitive… (an upgrade add-on
// names the edition it upgrades to)
function edRank_(t) {
  const s = String(t || "");
  if (/\b(ultimate|complete|definitive|collector'?s|legendary|vault|platinum|game of the year|goty)\b/i.test(s)) return 2;
  if (/\b(deluxe|gold|premium|special|enhanced|launch|anniversary|digital deluxe)\b/i.test(s)) return 1;
  return 0;
}
// extra: add-ons that aren't on sale (no page of their own; their card links to the store):
// [{id, t title, a art, m regular price, kd kind, o order}]
//
// Each add-on is listed on every edition of its game (Standard, Deluxe, Ultimate, the PC version…):
// - its game: the one the store says (Xbox: xbox_addon_rel.json, xAddOnRelations_), else the game whose name (without its
//   edition) the add-on's title starts with; never an edition's own name ("GTA VI Ultimate Edition Upgrade" is for GTA VI);
// - an edition that already includes it (the store's bundle list) shows it as included (g.adi: those add-ons' ids);
// - an upgrade ("Upgrade to Ultimate Edition") is only listed on the editions below the one it upgrades to.
// The add-on's own page links to its game's standard edition (g.ao).
function attachAddOns_(games, extra, ps) {
  const rel = ps ? {} : (psReadJson_("XADDON_REL_FILE_ID", { r: {} }).r || {});
  const rc = id => (games[id].ra && games[id].ra[1]) || 0;
  const page = id => { if (!id) return null; const k = games[id] ? id : games[String(id).toUpperCase()] ? String(id).toUpperCase() : null; return !k ? null : games[k].a && games[games[k].a] ? games[k].a : k; };
  // the editions of each game, and its standard (base) edition
  const fam = Object.create(null), famOf = {}, byName = Object.create(null);   // (no built-in keys: a game called "Constructor" is just a name)
  Object.keys(games).forEach(id => {
    const g = games[id];
    if (g.a || g.kd || !g.t || /\b(upgrade|season pass|dlc|soundtrack|add-?on)\b/i.test(g.t)) return;
    const name = addOnName_(edStrip_(g.t));
    if (name.length < 3) return;
    (fam[name] = fam[name] || []).push(id);
    famOf[id] = name;
  });
  // the standard edition: the one named just like the game (or "Standard Edition"), else the least complete edition;
  // the console listing before the Windows one. (A bundle, "Supreme Edition" or "Full Alert Bundle", is never the game
  // when the game itself is there, even when it has more ratings.)
  const platOnly = t => String(t || "").replace(/[™®©]/g, "").replace(/\s*[([](pc|windows|xbox[^)\]]*|ps[45][^)\]]*)[)\]]\s*$/i, "")
    .replace(/\b(for )?(xbox one|xbox series x\|s|xbox series x|windows( 10)?|pc|ps4|ps5)\b/gi, " ");
  // PlayStation: same-named games of different concepts are different games (the 1998 Resident Evil 2, re-released in 2025,
  // and the 2019 remake): a family each ("name\u0001concept"). An add-on goes to the one whose products have its title
  // code (UP0102-PPSA04288_00-…: the remake's), else to the best known; the classic had the remake's 11 add-ons.
  const split = Object.create(null), codesOf = {};
  const code = id => (/-((?:CUSA|PPSA)\d+)_/.exec(String(id || "")) || [])[1] || "";
  if (ps) Object.keys(fam).forEach(n => {
    const by = Object.create(null);
    fam[n].forEach(id => { const c = games[id].cn || id; (by[c] = by[c] || []).push(id); });
    const cs = Object.keys(by);
    if (cs.length < 2) return;
    delete fam[n];
    split[n] = cs.map(c => {
      const k = n + "\u0001" + c;
      fam[k] = by[c];
      fam[k].forEach(id => { famOf[id] = k; });
      codesOf[k] = new Set(by[c].flatMap(id => [id, games[id].pi, games[id].pp].concat(games[id].pe || [])).map(code).filter(Boolean));
      return k;
    });
  });
  const pickFam = (n, id) => {
    if (!split[n]) return n;
    const c = code(id), hit = c && split[n].find(k => codesOf[k].has(c));
    return hit || split[n].slice().sort((a, b) => Math.max.apply(null, fam[b].map(rc)) - Math.max.apply(null, fam[a].map(rc)))[0];
  };
  const stdRank = (id, n) => { n = n.split("\u0001")[0]; const t = games[id].t; return addOnName_(platOnly(t)) === n || /\bstandard\b/i.test(t) ? 0 : 1 + edRank_(t); };
  const winRank = id => /\b(windows|pc)\b/i.test(games[id].t) ? 1 : 0;
  const base = Object.create(null);
  Object.keys(fam).forEach(n => {
    base[n] = fam[n].slice().sort((a, b) => stdRank(a, n) - stdRank(b, n) || winRank(a) - winRank(b) || rc(b) - rc(a) || (games[a].m || 1e9) - (games[b].m || 1e9))[0];
    byName[n] = base[n];
  });
  Object.keys(split).forEach(n => { byName[n] = base[pickFam(n, "")]; });   // (the name alone: the best known game's)
  // An add-on's link to its game (g.ao): [the game's page id, its title, how many store ratings the game has, its release date].
  // The ratings are the most of any of its editions (they can be on any one of them). The site reads the last two to
  // decide which add-on pages search engines are offered (lib/gamepage.js indexable in gtracker): an add-on of a game with
  // few ratings isn't, unless it is new (its game released in the last 6 months). Pages older than these fields have only two.
  const aoOf = b => {
    const eds = famOf[b] && fam[famOf[b]] ? fam[famOf[b]] : [b];
    return [b, games[b].t, Math.max.apply(null, eds.map(rc)), games[b].r || null];
  };
  // the game (its name) an add-on belongs to
  const gameOf = (id, title) => {
    const r = rel[String(id).toUpperCase()], p = r && r[0] ? page(r[0]) : null;
    if (p && famOf[p]) return famOf[p];
    const words = addOnName_(title).split(" ");
    for (let k = words.length - 1; k >= 1; k--) {
      const n = words.slice(0, k).join(" ");
      if (byName[n] && byName[n] !== id) return pickFam(n, id);
    }
    return null;
  };
  const art = u => ps ? String(u || "").replace("https://image.api.playstation.com/vulcan/ap/rnd/", "~") : (u || "");
  const lists = {}, incl = {};
  let matched = 0, more = 0, viaStore = 0;
  const place = (id, title, kd, row) => {
    const n = gameOf(id, title);
    if (!n) return false;
    const r = rel[String(id).toUpperCase()];
    if (r && r[0] && page(r[0])) viaStore++;
    const eds = fam[n].length <= 30 ? fam[n] : [base[n]];   // a very long list is a common name, not one game's editions
    const inBundle = new Set(((r && r[1]) || []).map(page).filter(Boolean));
    const up = /\bupgrade\b/i.test(title), to = edRank_(title.replace(/^.*?\bupgrade\b/i, "") || title) || edRank_(title);
    eds.forEach(e => {
      if (up && (to ? stdRank(e, n) > 0 && edRank_(games[e].t) >= to || /\bupgrade\b/i.test(games[e].t) : e !== base[n])) return;   // an upgrade: the editions below its target only
      (lists[e] = lists[e] || []).push(row);
      if (inBundle.has(e) && !up) (incl[e] = incl[e] || []).push(id);   // (an upgrade isn't "included": the edition is what it upgrades to)
    });
    return base[n];
  };
  Object.keys(games).forEach(id => {
    const g = games[id];
    if (!g.kd) return;
    const b = place(id, g.t, g.kd, [id, g.t, art(g.q || g.i), g.pr || 0, g.m || 0, g.kd, 1, 0]);
    if (!b) return;
    g.ao = aoOf(b);
    matched++;
  });
  (extra || []).forEach(x => {
    if (games[x.id] && games[x.id].kd) return;   // on sale: already listed
    const b = place(x.id, x.t, x.kd, [x.id, x.t, art(x.a), x.m || 0, x.m || 0, x.kd || "Add-on", 0, x.o || 0]);
    if (!b) return;
    more++;
    // every add-on gets a page of its own (not only those on sale), with its game at the top
    if (!games[x.id]) {
      const gm = games[b];
      games[x.id] = { t: x.t, p: gm.p || "", i: x.a || "", q: x.a || undefined, pr: x.m || 0, m: x.m || 0, c: gm.c || "USD", s: [], ti: [],
                      kd: x.kd || "Add-on", ao: aoOf(b), u: ps ? "https://store.playstation.com/en-us/product/" + x.id : undefined };
    }
  });
  // the editions (bundles) that include an add-on, by the store's own add-on relations: its page says "Included in"
  Object.keys(rel).forEach(k => {
    const id = games[k] ? k : null, g = id && games[id];
    if (!g || !g.kd || g.a || /\bupgrade\b/i.test(g.t || "")) return;   // (an upgrade isn't included in the edition it upgrades to)
    const inb = ((rel[k] && rel[k][1]) || []).map(page).filter(x => x && x !== id && games[x] && !games[x].kd);
    if (inb.length) g.inb = Array.from(new Set(inb)).slice(0, 12);
  });
  const off = r => r[4] > r[3] ? 1 - r[3] / r[4] : 0;
  Object.keys(lists).forEach(id => {
    // the Xbox and Windows listings of one add-on ("… - Windows 10") once
    const same = Object.create(null);
    const list = lists[id].sort((a, b) => b[6] - a[6] || off(b) - off(a) || a[7] - b[7] || /windows/i.test(a[1]) - /windows/i.test(b[1]))
      .filter(r => {
        const k = addOnName_(String(r[1]).replace(/[\s\-–:(]*(windows( 10)?|pc|xbox one|xbox series x\|s)\)?\s*$/i, ""));
        return same[k] ? false : (same[k] = 1);
      });
    const g = games[id];
    g.adn = list.length;
    g.ads = list.filter(r => r[6]).length;
    g.ad = list.slice(0, ADDONS_MAX).map(r => r[6] ? r.slice(0, 6) : r.slice(0, 7));   // [id, title, art, price, regular price, kind(, 0 = no page)]
    if (incl[id]) g.adi = incl[id].filter(x => g.ad.some(r => r[0] === x));   // included in this edition
  });
  return matched + " on sale, " + more + " more not on sale (" + viaStore + " placed by the store's own game link)";
}

// PlayStation only lists add-ons that are on sale. Every one seen on sale is remembered here
// (ps_addons_seen.json: {a: {id: [title, art, regular price, kind, last seen ms]}}), so a game's page
// still lists it, at its regular price, once its sale is over.
const PS_ADDONS_KEEP_DAYS = 365;
function psAddOnsSeen_(games) {
  const seen = psReadJson_("PS_ADDONS_SEEN_FILE_ID", { a: {} }).a || {};
  const now = Date.now();
  Object.keys(games).forEach(id => {
    const g = games[id];
    if (g.kd && g.t) seen[id] = [g.t, g.q || g.i || "", g.m || g.pr || 0, g.kd, now];
  });
  Object.keys(seen).forEach(id => { if (now - seen[id][4] > PS_ADDONS_KEEP_DAYS * 864e5) delete seen[id]; });
  try { saveJsonToDrive_({ updatedAt: new Date().toISOString(), a: seen }, "ps_addons_seen.json", "PS_ADDONS_SEEN_FILE_ID"); }
  catch (e) { console.log("Couldn't save the PlayStation add-ons seen: " + e.message); }
  return Object.keys(seen).map(id => ({ id: id, t: seen[id][0], a: seen[id][1], m: seen[id][2], kd: seen[id][3], o: 0 }));
}

// Every Xbox add-on found by exportXboxAllAddOns (XboxAddOns.gs), for the add-ons not on sale
function xAddOnsAll_() {
  const all = psReadJson_("XADDONS_ALL_FILE_ID", { a: {} }).a || {};
  return Object.keys(all).map(id => ({ id: id, t: all[id][0], a: all[id][1], m: all[id][2], kd: all[id][3], o: all[id][6] || 0 }));
}

// ---------- Related games ("Games you may also like") ----------
// Up to RELATED_MAX games for each game page, picked here once per export (so pages stay fast). A game is scored on:
// - what its store description talks about: the distinctive words two descriptions share ("tanks", "aircraft",
//   "farming", "zombies"…), weighted so words most games use count for little (tf-idf, cosine similarity);
// - its genres, weighted the same way: sharing "Simulation" means more than sharing "Action & adventure";
// - the same series (titles that start with the same 2+ words: "Assassin's Creed …"; at most 4), and the same publisher.
// A game needs a similar description, a series, or (for games without a description) closely matching genres to be
// picked at all. The number of store ratings breaks ties and keeps obscure games out. Never another edition of the same
// game, nor add-ons and bundles. Each pick: [id, title, art, price, regular price].
// The site and app show 8; the 4 after them take the place of games a region's store doesn't sell (gtracker lib/gamepage.js ALSO_SHOWN).
const RELATED_MAX = 12;
const REL_TERMS = 25;         // most distinctive words kept per description
const REL_TERM_GAMES = 80;    // best-known games kept per word, to find candidates
// words that say nothing about what a game is like
const REL_STOP = ("about above after again against also among another anyone around available based become becomes before being below best "
  + "better between beyond both bring brings brand build built cannot come comes complete content could create created day days deluxe "
  + "different digital discover each easy edition editions enjoy enter entire epic even ever every everything experience experiences "
  + "explore features feature find first follow friends from full fully game games gameplay gaming get gets give great have here high "
  + "hours include included includes including into journey just keep know last latest level levels like live make makes many more most "
  + "much must need never next only other others over own pack part play played player players playing plus power purchase ready "
  + "real really require required requires right same series several should since some something soon special standard start still "
  + "story such take takes than that their them then there these they thing things this those through time today together total true "
  + "ultimate under unique unlock unlocks upon very want ways well were what when where which while will with within without world "
  + "would year years your yours yourself xbox windows playstation console consoles online offline multiplayer single mode modes "
  + "version versions update updates access bonus bonuses item items original remastered anniversary collection free purchase "
  + "copy store download downloadable additional optional subscription sold separately internet connection account terms "
  + "rated rating esrb pegi license licence trademarks trademark rights reserved inc ltd llc").split(" ")
  .reduce((m, w) => { m[w] = 1; return m; }, {});
function relWords_(text) {
  const out = [];
  String(text || "").toLowerCase().replace(/[™®©]/g, "").replace(/[^a-z' ]+/g, " ").split(/\s+/).forEach(w => {
    w = w.replace(/'s$/, "").replace(/'/g, "");
    if (w.length < 4 || REL_STOP[w]) return;
    if (w.length > 4 && /[^s]s$/.test(w)) w = w.slice(0, -1);   // "tanks" = "tank"
    if (!REL_STOP[w]) out.push(w);
  });
  return out;
}
// One key for every edition of a game, including those named after a colon or dash:
// "Minecraft: Java & Bedrock Edition for PC" and "Disney Dreamlight Valley—Ultimate Edition" are Minecraft and Disney
// Dreamlight Valley (but "Halo 3: ODST" stays its own game)
const REL_EDITION = /\b(edition|collection|bundle|for pc|windows( 10)?|pc|xbox one|xbox series x\|s|ps4|ps5|remaster(ed)?|definitive|deluxe|ultimate|complete|goty|game of the year)\b/i;
function relBase_(t) {
  const m = String(t || "").match(/^(.+?)\s*(?:[:—–]|\s-\s)\s*(.+)$/);
  return editionKey_(m && REL_EDITION.test(m[2]) ? m[1] : t);
}
function addRelated_(games, ps) {
  const STOP = { the: 1, a: 1, an: 1, of: 1, and: 1, "&": 1 };
  const list = Object.keys(games).filter(id => !games[id].a && games[id].t).map(id => {
    const g = games[id];
    const words = String(g.t).toLowerCase().replace(/[™®©]/g, "").replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean);
    const lead = words.filter(w => !STOP[w]);   // "God of War" and "God of Weapons" don't share "god of"
    return { id: id, g: g, ed: relBase_(g.t), ed2: editionKey_(g.t), words: lead, pre: lead.slice(0, 2).join(" "), pop: (g.ra && g.ra[1]) || 0,
             sale: g.pr > 0 && g.m > g.pr ? 1 : 0, gen: g.g || [], pub: String(g.p || "").toLowerCase() };
  });
  // add-ons, upgrades, currency and bundles aren't suggested (they're not games of their own)
  const NOT_GAME = /\b(add-?ons?|upgrade|season pass|dlc|expansion pass|soundtrack|launcher|bundle|pack|credits|currency|points|coins|virtual currency|costume|skins?|purchase bonus|pre-?order bonus)\b/i;
  // nor are pages the store doesn't sell (np: a game sold only in a bundle now, an upcoming one with no price): they have no price
  // to show, and read as "Free" (Diablo II: Resurrected, sold only as its Infernal Edition)
  list.forEach(x => { x.extra = !!x.g.kd || !!x.g.np || NOT_GAME.test(x.g.t); });
  const N = list.length || 1;
  const byPop = (a, b) => b.pop - a.pop;

  // description words: tf-idf vectors (unit length) of the REL_TERMS most distinctive words of each game
  const df = Object.create(null);
  list.forEach(x => {
    x.tok = relWords_(x.g.d);
    const seen = Object.create(null);
    x.tok.forEach(w => { if (!seen[w]) { seen[w] = 1; df[w] = (df[w] || 0) + 1; } });
  });
  const maxDf = Math.max(20, N * 0.06);   // words in more than 6% of descriptions aren't distinctive
  list.forEach(x => {
    if (!x.tok.length) return;
    const tf = {};
    x.tok.forEach(w => { if (df[w] >= 2 && df[w] <= maxDf) tf[w] = Math.min(3, (tf[w] || 0) + 1); });
    const terms = Object.keys(tf).map(w => [w, (1 + Math.log(tf[w])) * Math.log(N / df[w])]).sort((a, b) => b[1] - a[1]).slice(0, REL_TERMS);
    const len = Math.sqrt(terms.reduce((s, t) => s + t[1] * t[1], 0)) || 1;
    if (terms.length >= 3) x.vec = terms.map(t => [t[0], t[1] / len]);
    delete x.tok;
  });
  // genre weights: rarer genres say more
  const gdf = Object.create(null);
  list.forEach(x => x.gen.forEach(gn => { gdf[gn] = (gdf[gn] || 0) + 1; }));
  const gw = gn => Math.log(N / (gdf[gn] || 1)) + 0.1;
  list.forEach(x => { x.glen = Math.sqrt(x.gen.reduce((s, gn) => s + gw(gn) * gw(gn), 0)) || 1; });
  const genreSim = (x, y) => { let s = 0; x.gen.forEach(gn => { if (y.gen.indexOf(gn) >= 0) s += gw(gn) * gw(gn); }); return s / (x.glen * y.glen); };

  // indexes: each description word (its best-known games), series (first two words), each genre, each publisher
  const idx = (key, max) => {
    const m = Object.create(null);
    list.forEach(x => { if (!x.extra) key(x).forEach(k => { if (k) (m[k] = m[k] || []).push(x); }); });
    Object.keys(m).forEach(k => { m[k].sort(byPop); if (max) m[k] = m[k].slice(0, max); });
    return m;
  };
  const termIdx = idx(x => x.vec ? x.vec.map(t => t[0]) : [], REL_TERM_GAMES);
  const series = idx(x => x.words.length >= 2 ? [x.pre] : [], 0);
  const genre = idx(x => x.gen, 200);
  const pub = idx(x => [x.pub], 60);
  list.forEach(x => { if (x.vec) { x.w = {}; x.vec.forEach(t => { x.w[t[0]] = t[1]; }); } });

  const art = g => {
    const u = g.q || g.i || "";
    return ps ? u.replace("https://image.api.playstation.com/vulcan/ap/rnd/", "~") : u;   // shorter (lib/gamepage.js expands "~")
  };
  const shared = (a, b) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; };
  list.forEach(x => {
    // candidates, with their description similarity added up word by word
    const dot = new Map();
    const add = (y, v) => { if (y !== x && y.ed !== x.ed && y.ed2 !== x.ed2) dot.set(y, (dot.get(y) || 0) + v); };
    if (x.vec) x.vec.forEach(([w, v]) => (termIdx[w] || []).forEach(y => add(y, v * y.w[w])));
    (series[x.pre] || []).forEach(y => add(y, 0));
    (pub[x.pub] || []).forEach(y => add(y, 0));
    if (!x.vec) x.gen.forEach(gn => (genre[gn] || []).forEach(y => add(y, 0)));
    const scored = [];
    dot.forEach((dc, y) => {
      const sw = x.words.length >= 2 ? shared(x.words, y.words) : 0;
      const gc = genreSim(x, y);
      const ser = sw >= 2;
      // without a series, a game must be described alike, or (when either has no description) share its genres closely
      if (!ser && dc < 0.06 && !((!x.vec || !y.vec) && gc >= 0.6)) return;
      let s = (ser ? 100 + sw * 5 : 0) + dc * 80 + gc * 20 + (x.pub && y.pub === x.pub ? 5 : 0);
      s += Math.log10(y.pop + 1) * 2.5 + y.sale * 1.5;   // well-known games first among similar ones
      scored.push([s, y, ser]);
    });
    scored.sort((a, b) => b[0] - a[0]);
    const seen = Object.create(null), out = [];
    let fromSeries = 0;
    for (const [s, y, ser] of scored) {
      if (seen[y.ed] || seen[y.ed2]) continue;
      if (ser && ++fromSeries > 4) continue;   // at most 4 from the same series, so other similar games show too
      seen[y.ed] = seen[y.ed2] = 1;
      out.push([y.id, y.g.t, art(y.g), y.g.pr || 0, y.g.m || 0]);
      if (out.length >= RELATED_MAX) break;
    }
    if (out.length) x.g.rl = out;
  });

  // Other editions of the same game (Standard, Deluxe, Ultimate, the PC version…), cheapest first: ed
  // the game a title is an edition of: what's left without a last part naming an edition ("… - Vault Edition",
  // ": Ultimate Edition", "… - Cross-Gen Bundle") or an edition word before "Edition"/"Bundle", and the platform
  const EDW = /\s*((standard|deluxe|ultimate|premium|gold|vault|complete|definitive|digital|collector'?s|anniversary|special|enhanced|legendary|launch|cross-gen|game of the year|goty|platinum|limited|super|\d+(st|nd|rd|th))\s+)+(edition|bundle)\b.*$/i;
  // fine: the same, keeping what's left of that last part once its edition words go ("Legacy of Atlantis" from "Tomb Raider:
  // Legacy of Atlantis Standard Edition"), for telling a subtitle from an edition's name (below)
  const edKey = (t, fine) => {
    let s = String(t || "").replace(/[™®©]/g, "").replace(/\s*[([](pc|windows|xbox[^)\]]*|ps[45][^)\]]*)[)\]]\s*$/i, "");
    const parts = s.split(/\s*(?:[:–—|]|\s-\s)\s*/);   // only the part after the last separator can name the edition
    if (parts.length > 1 && /\b(edition|bundle|version)\b/i.test(parts[parts.length - 1])) {
      const rest = fine ? parts[parts.length - 1].replace(EDW, "").replace(/\s*\b(edition|bundle|version)\b.*$/i, "") : "";
      s = parts.slice(0, -1).concat(rest ? [rest] : []).join(" ");
    }
    return editionKey_(s.replace(EDW, ""));
  };
  const NOT_EDITION = /\b(add-?ons?|upgrade|season pass|dlc|expansion pass|soundtrack|launcher|credits|currency|points|coins|virtual currency|costume|skins?|purchase bonus|pre-?order bonus)\b/i;
  const byKey = Object.create(null);   // (no built-in keys: a game called "Constructor" is just a name)
  list.forEach(x => { const k = edKey(x.g.t); if (!x.g.kd && !NOT_EDITION.test(x.g.t) && k) { x.fk = edKey(x.g.t, true); (byKey[k] = byKey[k] || []).push(x); } });
  // A last part can be an edition's own name ("Fallout 76: Deathclaw Pet Deluxe Edition") or a game's subtitle with the edition
  // after it ("Tomb Raider: Legacy of Atlantis Standard Edition", which isn't an edition of Tomb Raider: Definitive Edition).
  // A subtitle that two titles share, or that is a game's whole name, is a game: those titles move to their own list
  Object.keys(byKey).forEach(k => {
    const n = Object.create(null);
    byKey[k].forEach(x => { if (x.fk !== k) n[x.fk] = (n[x.fk] || 0) + 1; });
    const move = byKey[k].filter(x => x.fk !== k && (n[x.fk] >= 2 || byKey[x.fk]));
    if (!move.length) return;
    byKey[k] = byKey[k].filter(x => move.indexOf(x) < 0);
    move.forEach(x => (byKey[x.fk] = byKey[x.fk] || []).push(x));
  });
  Object.keys(byKey).forEach(k => {
    const eds = byKey[k];
    if (eds.length < 2 || eds.length > 30) return;   // a very long list is a common name, not one game's editions
    eds.forEach(x => {
      // (a page the store doesn't sell, np, isn't an edition to buy: it showed as "Free". Mass Effect Legendary Edition
      // listed Mass Effect: Andromeda Deluxe Edition, a Game Pass entry, that way. Its own page still lists the others)
      // (PlayStation: only products of the same concept, the store's own group of a game's editions. A same-named game of
      // another concept is another game: the 1998 Resident Evil 2, re-released in 2025, read as an edition of the remake,
      // "Resident Evil 2 · 2025"; so did "Big Adventure: Trip to Europe 2" and 3 to 9)
      const others = eds.filter(y => y !== x && !y.g.np && !(ps && x.g.cn && y.g.cn && x.g.cn !== y.g.cn)).sort((a, b) => (a.g.m || a.g.pr || 1e9) - (b.g.m || b.g.pr || 1e9) || b.pop - a.pop).slice(0, 10);
      if (others.length) x.g.ed = others.map(y => [y.id, y.g.t, art(y.g), y.g.pr || 0, y.g.m || 0]);
    });
  });
}

// Which shard a game's id belongs to (the Cloudflare function uses the same formula)
// A full game list row's square art (r[14]) as an image name or address: "~…" is on PlayStation's image server,
// "=<n>.<last>" is the poster's name with those two parts swapped (see sqShort_ in exportXboxCatalog.gs)
function catSquare_(r) {
  const s = String(r[14] || "");
  if (!s) return "";
  if (s[0] === "~") return "https://image.api.playstation.com/vulcan/ap/rnd/" + s.slice(1);
  if (s[0] !== "=") return s;
  const p = String(r[6] || "").split("."), q = s.slice(1).split(".");
  return p.length === 5 && q.length === 2 ? [p[0], q[0], p[2], p[3], q[1]].join(".") : "";
}

// An edition's contents ([[id, title, art, has a page, type]]) as its page lists them: not the edition itself (the store
// lists some editions inside their own contents: Sea of Thieves: 2026 Deluxe Edition), each item once (by id, then by
// name: Fallout 4: Anniversary Edition lists its Creations Bundle twice), the game(s) first
function incTidy_(items, selfId, selfTitle) {
  const key = t => norm_(String(t || "").replace(/[™®©]/g, ""));
  const self = key(selfTitle), ids = new Set(), names = new Set();
  return items.filter(x => {
    const k = key(x[1]);
    if ((x[0] && x[0] === selfId) || (self && k === self) || (x[0] && ids.has(x[0])) || names.has(k)) return false;
    if (x[0]) ids.add(x[0]);
    names.add(k);
    return true;
  }).map((x, i) => [x, i]).sort((a, b) => (/^(game|application)$/i.test(b[0][4] || "") ? 1 : 0) - (/^(game|application)$/i.test(a[0][4] || "") ? 1 : 0) || a[1] - b[1]).map(x => x[0]);
}

function shardOf_(id) {
  let h = 0;
  const s = String(id).toUpperCase();
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0;
  return h % GAME_SHARDS;
}

// PlayStation's game pages. Xbox's are built by the data jobs on GitHub (ggdata) and read by the site from its R2
// bucket, so exportGamePages (the twice-daily trigger) only does PlayStation now. exportXboxGamePages still works by hand.
function exportGamePages() {
  exportPsGamePages();
}
function exportXboxGamePages() { gamePagesRun_("", "Xbox"); }
function exportPsGamePages() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "exportPsGamePages").forEach(t => ScriptApp.deleteTrigger(t));
  gamePagesRun_("PS_", "PlayStation");
}
function gamePagesRun_(pre, name) {
  const t0 = Date.now();
  const n = gamePagesFor_(pre);
  console.log(name + " game pages: " + n + " games in " + GAME_SHARDS + " files (" + Math.round((Date.now() - t0) / 1000) + " s)");
}

function createGamePagesTrigger() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "exportGamePages").forEach(t => ScriptApp.deleteTrigger(t));
  // after the morning and afternoon exports (Pacific time)
  ScriptApp.newTrigger("exportGamePages").timeBased().everyDays(1).atHour(6).inTimezone("America/Los_Angeles").create();
  ScriptApp.newTrigger("exportGamePages").timeBased().everyDays(1).atHour(19).inTimezone("America/Los_Angeles").create();
  Logger.log("Game pages will update every day around 6 AM and 7 PM Pacific.");
}

// Builds and saves the shard files of one platform ("" = Xbox, "PS_" = PlayStation). Returns the number of games.
// Each game: {t title, p publisher, i cover, q square art, pr price, m regular price, c currency, e sale end,
// ds deal score (1-100), lo lowest tracked price, l a new low, s subscriptions, ti tiers, r release date, g genres, u store url, ra [stars, ratings],
// mc [Metascore, Metacritic slug], pc PC only, h price history [[yyyymmdd, price]...], k popularity rank,
// pi a PlayStation game's main product id, d store description}.
// PlayStation product ids that belong to a whole-game page get {a: that page's id}.
function siteScores_(ps) {
  try {
    const r = UrlFetchApp.fetch("https://gamedealtrack.com/api?file=scores" + (ps ? "&platform=ps" : ""), { muteHttpExceptions: true });
    const d = r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : null;
    return d && !d.error && Object.keys(d).length > 50 ? d : null;
  } catch (e) { return null; }
}

// Two names of the same game ("Batman™: Arkham Knight Premium Edition" and "BATMAN™: ARKHAM KNIGHT"), by psGameKey_ (gs/ps.gs);
// names that can't be compared (other scripts) count as the same
function psSameGame_(a, b) {
  const k = t => psGameKey_(cleanTitle_(t).replace(/\s&\s/g, " and "));
  const ka = k(a), kb = k(b);
  return ka.length < 3 || kb.length < 3 || ka.indexOf(kb) === 0 || kb.indexOf(ka) === 0;
}
// a bundle or collection that isn't the game it's sold with
function psOtherGame_(g, title) {
  const bundle = /BUNDLE/.test(String(g.key || "") + " " + String(g.kind || "")) ||
    /\b(collection|bundle|trilogy|double pack|pack|series|anthology)\b|\s[+&]\s/i.test(cleanTitle_(g.title));
  return bundle && !psSameGame_(g.title, title);
}
// The deals and the home page's games link to the game's page by the row's id and title, and the site answers an address
// that isn't a page's own (a PlayStation edition's product id, a name spelled another way) with a redirect. Search engines
// count each of those as a page that redirects, and crawl it as well as the page. So each row whose page has another
// address gets pg: [the page's id, its name], and the site links there (lib/ssr.js and site.js gamePageUrl).
// Mirrors the site's redirects (functions/game/[[path]].js): an edition's {a: id} (one step), then the name.
function linkPages_(games, pre, salesFile) {
  const ps = pre === "PS_";
  const slug = t => String(t || "game").toLowerCase().normalize("NFKD").replace(/[™®©]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "game";
  const pageOf = id => {
    let k = String(id), g = games[k];
    if (!g) { k = k.toUpperCase(); g = games[k]; }
    if (g && g.a) { k = String(g.a); g = games[k]; }
    return g && !g.a && g.t ? [k, g.t] : null;
  };
  let n = 0;
  const mark = e => {
    if (!e || typeof e !== "object") return;
    const id = e.productId || e.id;
    delete e.pg;
    const p = id && pageOf(id);
    if (p && (p[0] !== String(id) || slug(p[1]) !== slug(e.title))) { e.pg = p; n++; }
  };
  (salesFile.games || []).forEach(mark);
  if ((salesFile.games || []).length) saveJsonToDrive_(salesFile, ps ? "ps_sales.json" : JSON_FILE_NAME, pre + "JSON_FILE_ID");
  const home = psReadJson_(pre + "HOME_FILE_ID", null);
  if (home && home.sections) {
    Object.keys(home.sections).forEach(k => {
      const s = home.sections[k];
      if (Array.isArray(s)) s.forEach(mark);
      else if (s && Array.isArray(s.games)) s.games.forEach(mark);
    });
    saveJsonToDrive_(home, ps ? "ps_home.json" : "xbox_home.json", pre + "HOME_FILE_ID");
  }
  console.log((ps ? "PlayStation" : "Xbox") + " deal and home page links sent straight to the game's page: " + n);
}

// Pages kept after they leave the data. A page made only because its game was on sale (a PlayStation bundle or edition sold
// on its own page, an add-on on sale) used to go when the sale ended, and its address answered "not found" after search
// engines had been sent there. Now every page that isn't in the full game list is remembered in <plat>_kept.json
//   {p: {id: {g: the page's lasting fields (or {a: id} for an address that goes to another page), seen: ms last made
//    from the data, chk: ms last checked in the store, pr, m: the store's price then, gone: ms it stopped selling it}}}
// and made again from there for as long as the store sells it, at the store's price, checked every KEPT_CHECK_DAYS
// (checkKept_). Once the store doesn't sell it, its address goes to its game's page ({a: id}) or, with none, answers
// "gone" ({x: 1}: 410 on the site).
const KEPT_FIELDS = ["t", "p", "i", "q", "m", "c", "s", "ti", "pc", "u", "r", "kd", "ao", "cn", "xp", "lo", "pi", "ed", "np"];
const KEPT_CHECK_DAYS = 21, KEPT_CHECK_MAX = 600;
function keepPages_(games, pre, cat, kept, placed) {
  const ps = pre === "PS_", now = Date.now(), inList = new Set(cat.map(r => String(r[0])));
  Object.keys(games).forEach(id => {
    const g = games[id];
    if (inList.has(id)) { delete kept[id]; return; }   // the full list keeps it
    if (placed.has(id) || g.x) return;
    const b = {};
    if (g.a) b.a = g.a;
    else KEPT_FIELDS.forEach(f => { if (g[f] !== undefined) b[f] = g[f]; });
    kept[id] = { g: b, seen: now, chk: kept[id] && !kept[id].gone ? kept[id].chk : undefined };
  });
  saveJsonToDrive_({ updatedAt: new Date().toISOString(), p: kept }, (ps ? "ps_" : "xbox_") + "kept.json", pre + "KEPT_FILE_ID");
  console.log((ps ? "PlayStation" : "Xbox") + " pages remembered: " + Object.keys(kept).length);
}
// Kept pages in the store, the longest unchecked first: their price, or that the store doesn't sell them any more
// (PlayStation: "Product not available", Xbox: not in the US catalog; or no price to buy it at). A request that fails
// says nothing: checked again next run.
function checkKept_(kept, ps, ids) {
  const now = Date.now();
  const due = ids.filter(id => { const k = kept[id]; return k && k.g && !k.g.a && !k.gone && now - (k.chk || 0) > KEPT_CHECK_DAYS * 864e5; })
    .sort((a, b) => (kept[a].chk || 0) - (kept[b].chk || 0)).slice(0, KEPT_CHECK_MAX);
  if (!due.length) return;
  let priced = 0, gone = 0;
  // (a game with no price yet, np: an upcoming game from the lists, isn't sold yet either; it goes only when the store
  // doesn't have it at all)
  const set = (id, price, missing) => {
    const k = kept[id];
    k.chk = now;
    if (price) { k.pr = price[0]; k.m = price[1]; priced++; }
    else if (missing || !k.g.np) { k.gone = now; gone++; }
  };
  const step = ps ? 40 : 20;
  for (let i = 0; i < due.length; i += step) {
    const chunk = due.slice(i, i + step);
    if (ps) {
      let res = [];
      try { res = UrlFetchApp.fetchAll(chunk.map(id => psRequest_("productRetrieveForCtasWithPrice", { productId: id }))); }
      catch (e) { console.log("Kept pages check failed: " + e.message); break; }
      chunk.forEach((id, n) => {
        let j = null;
        try { j = res[n] && JSON.parse(res[n].getContentText()); } catch (e) {}
        const p = j && j.data && j.data.productRetrieve;
        const missing = !p && !!j && (j.errors || []).some(e => /data_not_found/.test(String(e.extensions && e.extensions.error && e.extensions.error.reason)));
        if (p) { const o = psOffer_(p); set(id, o ? [o.price, o.base] : null); }
        else if (missing) set(id, null, true);
      });
      Utilities.sleep(300);
    } else {
      let r = null, d = null;
      try {
        r = UrlFetchApp.fetch("https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=" + chunk.join(",") + "&market=US&languages=en-US&MS-CV=DGU1mcuYo0WMMp%2BF.1", { muteHttpExceptions: true });
        if (r.getResponseCode() === 200) d = JSON.parse(r.getContentText());
      } catch (e) {}
      if (!d) continue;
      const found = {};
      (d.Products || []).forEach(p => { found[String(p.ProductId || "").toUpperCase()] = xKeptPrice_(p); });
      chunk.forEach(id => { const k = String(id).toUpperCase(); set(id, found[k] || null, !(k in found)); });
    }
  }
  console.log((ps ? "PlayStation" : "Xbox") + " kept pages checked in the store: " + priced + " still sold, " + gone + " not any more");
}
// An Xbox product's US price as [price, regular price], from its first purchasable availability now; null: none
function xKeptPrice_(p) {
  const now = Date.now();
  let best = null;
  (p.DisplaySkuAvailabilities || []).forEach(sa => {
    if (sa.Sku && sa.Sku.Properties && sa.Sku.Properties.IsTrial) return;
    (sa.Availabilities || []).forEach(a => {
      // (RemediationRequired: the $0 offers for subscribers, Game Pass and the like)
      if (!(a.Actions || []).includes("Purchase") || a.RemediationRequired) return;
      const c = a.Conditions || {}, st = Date.parse(c.StartDate), en = Date.parse(c.EndDate);
      if (st > now || en <= now) return;
      const pr = a.OrderManagementData && a.OrderManagementData.Price;
      if (!pr || pr.CurrencyCode !== "USD" || !(Number(pr.ListPrice) >= 0)) return;
      if (!best || pr.ListPrice < best[0]) best = [Number(pr.ListPrice), Number(pr.MSRP) || Number(pr.ListPrice)];
    });
  });
  return best;
}

// A PlayStation game's price history from both of its records: its main product's (kept from the first time that product went
// on sale: gs/ps.gs psUpdateHistory_) and the whole game's (kept since it joined the full list: psConceptHistory_). A game
// that goes on sale for the first time has a product record starting that day, with a "full price until now" point and the
// sale price: Sony's Cyber Monday sale started thousands at once, and their pages said tracking started that day. The whole
// game's earlier prices go in front instead (they are the same product's price, the one the full list shows), without that
// made-up first point.
// (A price of 0 for one day between two real ones is a bad read of the full list, as on Nov 13 2026: left out.)
function joinedHist_(prod, whole) {
  const clean = h => h && h.length ? h.filter((p, i) => !(p[1] === 0 && i > 0 && i < h.length - 1 && h[i - 1][1] > 0 && h[i + 1][1] > 0)) : null;
  prod = clean(prod); whole = clean(whole);
  if (!prod) return whole || undefined;
  if (!whole) return prod;
  const start = prod[0][0], before = whole.filter(p => p[0] < start);
  if (!before.length) return prod;
  return before.concat(prod.length > 1 && prod[1][0] === start ? prod.slice(1) : prod);
}

function gamePagesFor_(pre) {
  const ps = pre === "PS_";
  const cat = psReadJson_(pre + "CATALOG_FILE_ID", { games: [] }).games || [];
  const salesFile = psReadJson_(pre + "JSON_FILE_ID", { games: [] }), sales = salesFile.games || [];
  const dups = salesFile.dups || {};   // PlayStation: a PS4 or PS5 version left out of the deals for the other one (gs/ps.gs psMergeVersions_)
  // Metacritic scores: looked up by the data jobs on GitHub now (ggdata), read through the site; the old copy if that fails
  const scores = psReadJson_(pre + "SCORES_FILE_ID", {});   // here the scores job saves them next to the other files
  const hist = (psReadJson_(pre + "HISTORY_FILE_ID", { h: {} }) || {}).h || {};
  const ratings = psReadJson_(ps ? "PS_RATINGS_FILE_ID" : "XRATINGS_FILE_ID", {});
  // genres: Xbox's come with the store listing (xbox_genres.json), PlayStation's from the details the export looked up
  const xGenres = ps ? {} : psReadJson_("XGENRES_FILE_ID", {});
  const psCache = ps ? psReadJson_("PS_CACHE_FILE_ID", { details: {} }) : {};
  const psDetails = psCache.details || {};
  // store descriptions: Xbox's from the store listing (xbox_desc.json), PlayStation's from the store pages (ps_desc.json)
  const descs = ps ? Object.assign({}, psCache.desc || {}, psReadJson_("PS_DESC_FILE_ID", {})) : psReadJson_("XDESC_FILE_ID", {});
  const descOf = (...ids) => {
    for (const id of ids) { const d = id && (descs[id] || descs[String(id).toUpperCase()]); if (d) return d; }
    return undefined;
  };
  // release dates: Xbox's from the store listing (xbox_release.json), PlayStation's from the per-game lookups (ps_cache.json)
  const xRel = ps ? {} : psReadJson_("XRELEASE_FILE_ID", {});
  const relOf = (...ids) => {
    for (const id of ids) {
      if (!id) continue;
      const d = ps ? (psDetails[id] && psDetails[id].rel) : xRel[String(id).toUpperCase()];
      if (d && Number(String(d).slice(0, 4)) < 9000) return d;
    }
    return undefined;
  };
  const genresOf = (...ids) => {
    for (const id of ids) {
      if (!id) continue;
      const g = ps ? (psDetails[id] && psDetails[id].gen) : xGenres[String(id).toUpperCase()];
      if (g && g.length) return g.slice(0, 4);
    }
    return undefined;
  };
  if (!cat.length && !sales.length) return 0;

  const games = {};
  const rating = id => { const r = ratings[id] || ratings[String(id).toUpperCase()]; return r && r[1] ? [r[0], r[1]] : undefined; };
  const score = id => scores[id] || undefined;
  const subsOf = s => String(s || "").split(",").filter(Boolean);
  // the full game list: [id, title, publisher, price, msrp, currency, image, rank, subs, pc, release, tiers, url, product id, square art]
  cat.forEach(r => {
    if (!r[0] || !r[1]) return;
    const pid = r[13] || null;
    games[r[0]] = {
      t: r[1], p: r[2] || "", i: r[6] || "", pr: Number(r[3]) || 0, m: Number(r[4]) || Number(r[3]) || 0, c: r[5] || "USD",
      s: subsOf(r[8]), ti: subsOf(r[11]), pc: r[9] ? 1 : undefined, r: r[10] || relOf(pid, r[0]), u: r[12] || undefined, k: r[7] || undefined,
      ra: rating(pid || r[0]), mc: score(r[0]) || (pid && score(pid)), h: joinedHist_(pid && hist[pid], hist[r[0]]),
      pi: pid && pid !== r[0] ? pid : undefined, g: genresOf(pid, r[0]), d: descOf(pid, r[0]),
      q: catSquare_(r) || undefined,   // square art
      xp: r[15] ? 1 : undefined,   // Xbox Play Anywhere
      pe: ps && r[16] ? String(r[16]).split(",") : undefined,   // PlayStation: the game's editions (product ids), made into ed below
      pp: ps && r[17] ? String(r[17]) : undefined   // PlayStation: the edition whose price the page shows (deleted with pe)
    };
    if (pid && pid !== r[0]) games[pid] = { a: r[0] };
  });
  // games on sale: their deal (and art, genres, sale end) on the game's page; PlayStation editions on sale get their own
  sales.forEach(g => {
    const id = g.productId;
    if (!id) return;
    let target = games[id] && games[id].a ? games[id].a : id;
    // a collection sold on one of its games' page (Batman: Arkham Collection on Arkham Knight's): a page of its own
    if (ps && target !== id && games[target] && psOtherGame_(g, games[target].t)) { delete games[id]; target = id; }
    const e = games[target] || (games[target] = { t: g.title, p: g.publisher || "", i: g.image || "", c: g.currency || "USD", s: [], ti: [] });
    Object.assign(e, {
      pr: Number(g.price) || 0, m: Number(g.msrp) || Number(g.price) || 0, e: g.saleEnds || undefined, l: g.atLow ? 1 : undefined, ds: g.dealScore || undefined, lo: g.lowEver || undefined,
      q: g.sq || e.q, g: (g.genres && g.genres.length) ? g.genres : e.g, u: g.url || e.u,
      r: e.r || g.released || g.releaseDate || relOf(id) || undefined, k: e.k || g.rank || undefined
    });
    if (!e.p && g.publisher) e.p = g.publisher;
    if (g.subs && g.subs.length) e.s = g.subs;
    if (g.tiers && g.tiers.length) e.ti = g.tiers;
    if (!e.ra) e.ra = rating(id);
    if (!e.mc) e.mc = score(id);
    if (!e.h && hist[id]) e.h = hist[id];
    if (!e.g) e.g = genresOf(id);
    if (!e.d) e.d = descOf(id);
    if (ps && PS_ADDON_KINDS.test(String(g.kind || "").trim())) e.kd = String(g.kind).trim();   // an add-on, not a game
  });
  // the left-out version's page: the kept version's (unless it has a page of its own from the full list)
  Object.keys(dups).forEach(id => { if (!games[id] && games[dups[id]]) games[id] = { a: games[dups[id]].a || dups[id] }; });
  // Games the store doesn't sell yet but the site links to (upcoming games, coming to Game Pass, wishlisted...):
  // a page each, from the home page rows and the Game Pass lists; np = no price yet
  const listed = [], home = psReadJson_(pre + "HOME_FILE_ID", { sections: {} }).sections || {};
  Object.keys(home).forEach(k => Array.isArray(home[k]) && home[k].forEach(e => { if (e && e.id) listed.push(e); }));
  if (!ps) { const gpl = psReadJson_("GAMEPASS_FILE_ID", {}); ["coming", "added", "all"].forEach(k => (gpl[k] || []).forEach(e => { if (e && e.id) listed.push(e); })); }
  let unsold = 0, linked = 0;
  // the same game under another store id (Game Pass lists sometimes use one that isn't for sale): that game's page
  const byTitle = ps ? {} : retailEditions_(cat);
  listed.forEach(e => {
    const id = String(e.id);
    if (e.lid && !games[e.lid] && games[id] && !games[id].a) { games[e.lid] = { a: id }; linked++; }   // the list's own id: here
    if (!e.title || !e.image || games[id]) return;
    const same = byTitle[editionKey_(e.title)];
    if (same && same !== id && games[same] && !games[same].a) { games[id] = { a: same }; linked++; return; }
    const priced = Number(e.price) > 0 || Number(e.msrp) > 0;
    games[id] = {
      t: e.title, p: e.publisher || "", i: e.image, q: e.sq || undefined, pr: Number(e.price) || 0, m: Number(e.msrp) || Number(e.price) || 0, c: e.currency || "USD",
      s: (e.gp ? [ps ? "psplus" : "gamepass"] : []).concat(e.xs || []), ti: e.tiers || [], r: e.release || (!e.ends && e.date) || relOf(id) || undefined,
      g: (e.genres && e.genres.length ? e.genres.slice(0, 4) : genresOf(id)) || undefined, u: e.url || undefined,
      ra: rating(id), mc: score(id), d: descOf(id), np: priced || e.f2p ? undefined : 1, xp: e.xpa ? 1 : undefined
    };
    unsold++;
  });
  console.log((ps ? "PlayStation" : "Xbox") + " pages for listed games not in the full list: " + unsold + " (and " + linked + " sent to the same game's page)");
  // Xbox add-ons on sale (looked up by exportXboxAddOns, XboxAddOns.gs): a page each, like PlayStation's
  if (!ps) (psReadJson_("XADDONS_FILE_ID", { games: [] }).games || []).forEach(g => {
    const id = g.productId;
    if (!id || !g.title || (g.saleEnds && Date.parse(g.saleEnds) <= Date.now())) return;
    const e = games[id] || (games[id] = { t: g.title, p: g.publisher || "", i: g.image || "", c: g.currency || "USD", s: [], ti: [] });
    if (e.a) return;
    Object.assign(e, { pr: Number(g.price) || 0, m: Number(g.msrp) || Number(g.price) || 0, e: g.saleEnds || undefined,
                       q: g.sq || e.q, kd: g.kind || "Add-on" });
    if (!e.ra) e.ra = rating(id);
    if (!e.h && hist[id]) e.h = hist[id];
  });
  // pages that left the data: made again (keptPages_ below)
  const kept = (psReadJson_(pre + "KEPT_FILE_ID", { p: {} }) || {}).p || {}, placed = new Set();
  try {
    checkKept_(kept, ps, Object.keys(kept).filter(id => !games[id]));
    Object.keys(kept).forEach(id => {
      const k = kept[id], b = k && k.g;
      if (games[id] || !b) return;
      if (b.a) { if (games[b.a] && !games[b.a].a) { games[id] = { a: b.a }; placed.add(id); } return; }
      if (k.gone) {   // the store doesn't sell it any more: to its game's page, else "gone"
        const to = [b.ao && b.ao[0], b.cn].find(x => x && String(x) !== id && games[x] && !games[x].a);
        games[id] = to ? { a: String(to) } : { x: 1 };
        placed.add(id);
        return;
      }
      const m = k.m != null ? k.m : Number(b.m) || 0;
      games[id] = Object.assign({}, b, { pr: k.pr != null ? k.pr : m, m: m, ra: rating(id), mc: score(id), h: hist[id] || undefined,
        g: genresOf(id), d: descOf(id), r: b.r || relOf(id) });
      placed.add(id);
    });
    console.log((ps ? "PlayStation" : "Xbox") + " pages kept after leaving the data: " + placed.size);
  } catch (e) { console.log("Kept pages failed: " + e.message); }
  // ids instead of names: the publisher's id on Xbox (pb, xPublisherIds_), the game's id (concept) on PlayStation (cn), so a
  // game's editions and a publisher's games are told apart by id (the lists job: jobs/lists.js)
  if (ps) {
    const conOfPid = {};
    cat.forEach(r => { if (!r[0]) return; [r[13]].concat(r[16] ? String(r[16]).split(",") : []).forEach(pid => { if (pid) conOfPid[pid] = String(r[0]); }); });
    Object.keys(games).forEach(id => {
      const g = games[id];
      if (g.a) return;
      const cn = /^\d+$/.test(id) ? id : (psDetails[id] && psDetails[id].con) || conOfPid[id] || "";
      if (cn) g.cn = String(cn);
    });
  } else {
    const pubIds = psReadJson_("XPUBIDS_FILE_ID", { p: {} }).p || {};
    Object.keys(games).forEach(id => {
      const p = pubIds[String(id).toUpperCase()];
      if (p && p[0] && !games[id].a) games[id].pb = p[0];
      if (p && p[3] && !games[id].a) games[id].dv = p[3];   // the developer (studio): jobs/lists.js acclaimed studios
    });
  }
  console.log((ps ? "PlayStation" : "Xbox") + " add-ons matched to their game: " + attachAddOns_(games, ps ? psAddOnsSeen_(games) : xAddOnsAll_(), ps));

  addRelated_(games, ps);
  // Editions are mutual: when a page lists another edition, that edition's page lists this one too (its own lookups can
  // miss it: a page of an edition the store only names under its game, a game with one edition on sale)
  {
    const art = g => { const u = String(g.q || g.i || ""); return ps ? u.replace("https://image.api.playstation.com/vulcan/ap/rnd/", "~") : u; };
    const add = {};
    Object.keys(games).forEach(id => {
      const g = games[id];
      if (g.a || g.kd || g.np || !g.ed) return;   // (an unsold page isn't added to its editions' lists: see addRelated_)
      g.ed.forEach(r => {
        const y = games[r[0]];
        if (!y || y.a || y.kd || r[0] === id || (y.ed || []).some(x => x[0] === id)) return;
        const l = add[r[0]] = add[r[0]] || [];
        if (!l.some(x => x[0] === id)) l.push([id, g.t, art(g), g.pr || 0, g.m || 0]);
      });
    });
    Object.keys(add).forEach(id => { games[id].ed = (games[id].ed || []).concat(add[id]).sort((a, b) => (a[4] || a[3] || 1e9) - (b[4] || b[3] || 1e9)).slice(0, 10); });
  }
  // PlayStation: a game's editions are products of its one store page (concept). Their names and prices come from the
  // edition lookups (ps_cache.json eprice); an edition with a page of its own (on sale) links there. The others get a
  // page here too (the game's details with the edition's name and price), so the row never sends people to the store.
  if (ps) {
    const made = {};   // edition pages made here: id -> [the game's id, its other editions' rows]
    const ep = psCache.eprice || {}, art = g => String(g.q || g.i || "").replace("https://image.api.playstation.com/vulcan/ap/rnd/", "~");
    const NOT_ED = /\b(upgrade|add-?ons?|season pass|expansion|dlc|soundtrack|currency|points|coins|virtual)\b/i;
    const PS_PLUS_COPY = /[(\[]\s*(playstation|ps)\s*plus\s*[)\]]\s*$/i;
    const PS_PLUS_TIER = /^ps(essential|extra|premium|trial)$/;
    Object.keys(games).forEach(id => {
      const g = games[id];
      if (!g.pe) return;
      const shown = { done: false }, list = [], game = psGameKey_(g.t);
      g.pe.forEach(pid => {
        const e = ep[pid];
        // (a franchise page holds several games: "Call of Duty" has Modern Warfare 4, Black Ops 7…; only this game's editions)
        if (!e || !e[3] || e[1] === null || NOT_ED.test(e[3]) || psGameKey_(e[3]) !== game) return;
        // (nor a demo or trial, or a $0 product on a paid game's page: "Free Access", "Friend's Pass", "Free Starter Pack".
        // They read "Free" next to the game's price, as if the game were free)
        if (PS_DEMO.test(e[3]) || (e[1] === 0 && g.m > 0)) return;
        // (nor the copy PS Plus members play from its catalog, "Ghost of Tsushima DIRECTOR'S CUT (PlayStation Plus)": not an
        // edition anyone buys, though Sony gives it the game's full price)
        if (PS_PLUS_COPY.test(psName_(e[3]))) return;
        // the edition the page shows: the one its price is for (pp), else the one with its price
        if (g.pp ? pid === g.pp : !shown.done && e[0] === g.pr && e[1] === g.m) { shown.done = true; return; }
        const was = games[pid], main = !!(was && was.a === id);
        // the page's main product points here, and is usually the edition it shows. Not always: Sony lists Fable's Premium
        // Edition first, the page shows the Standard Edition's price, and the Premium Edition then had no card and no page.
        // (One named like the page is the same game for the other console, Gran Turismo 7 on PS5 next to PS4: no card.)
        if (main && (!g.pp || g.pp === pid || norm_(psName_(e[3])) === norm_(g.t))) return;
        const to = !main && was && was.a && games[was.a] && !games[was.a].a ? was.a : pid;   // another page's product: that page
        if (to !== pid && to === id) return;
        if ((!was || main) && !made[pid]) {
          // (PS Plus has a game's standard edition, rarely its deluxe ones: an edition the store doesn't mark as included
          // isn't in PS Plus, whatever the game's page says. Older cache entries, without the mark, keep the game's.)
          const noPlus = e[4] === 0, s = noPlus ? (g.s || []).filter(x => x !== "psplus") : g.s, ti = noPlus ? (g.ti || []).filter(x => !PS_PLUS_TIER.test(x)) : g.ti;
          games[pid] = { t: psName_(e[3]), p: g.p, i: g.i, q: g.q, pr: e[0] || 0, m: e[1] || e[0] || 0, c: g.c, s, ti, r: g.r, g: g.g,
                         d: g.d, ra: g.ra, mc: g.mc, pc: g.pc, h: hist[pid] || undefined, u: "https://store.playstation.com/en-us/product/" + pid };
          made[pid] = [id];
          if (g.cn || /^\d+$/.test(id)) games[pid].cn = g.cn || id;
        }
        list.push([to, to === pid ? psName_(e[3]) : games[to].t, art(to === pid && !made[pid] ? games[pid] : g), e[0] || 0, e[1] || 0]);
      });
      delete g.pe; delete g.pp;
      if (!list.length) return;
      const have = new Set(list.map(x => x[0]));
      g.ed = list.sort((a, b) => (a[4] || 1e9) - (b[4] || 1e9)).concat((g.ed || []).filter(x => !have.has(x[0]))).slice(0, 10);
      // each edition page made here lists the game and its other editions
      const self = [id, g.t, art(g), g.pr || 0, g.m || 0];
      list.forEach(x => { if (made[x[0]] && made[x[0]][0] === id) games[x[0]].ed = [self].concat(list.filter(y => y[0] !== x[0])).sort((a, b) => (a[4] || 1e9) - (b[4] || 1e9)).slice(0, 10); });
    });
    console.log("PlayStation edition pages made: " + Object.keys(made).length);
  }

  // PlayStation editions: what each includes, as the store lists it (jobs/ps-editions.js: ps_edfeatures.json {f: {product
  // id: [item names]}}): the edition's own page's "What's included" (g.inc), under its card on the game's other pages (g.edi),
  // and the add-ons it includes say so on their pages (g.inb). An item named like the game is the game; one named like one
  // of the game's add-ons ("Master Vacation Bundle": "Like a Dragon: Infinite Wealth - Master Vacation Bundle") is that
  // add-on; the others are listed as the store words them (no link).
  if (ps) {
    const feat = psReadJson_("PS_EDFEAT_FILE_ID", { f: {} }).f || {};
    const page = pid => games[pid] && games[pid].a && games[games[pid].a] ? games[pid].a : pid;
    const nk = t => norm_(psName_(String(t || "")));
    const inb = {};
    let n = 0;
    // the games of the store by name (an item of a collection named like one of them is that game)
    const byName = Object.create(null);
    Object.keys(games).forEach(id => {
      const g = games[id];
      if (g.a || g.kd || !g.t) return;
      const k = nk(g.t);
      if (k && (!byName[k] || ((g.ra && g.ra[1]) || 0) > ((games[byName[k]].ra && games[byName[k]].ra[1]) || 0))) byName[k] = id;
    });
    // how the items an edition or add-on pack names are told apart: the game itself, one of its add-ons, another game, or a name only
    const itemOfFor = (gameId, game) => {
      const gk = nk(game.t), gkey = psGameKey_(game.t), ads = (game.ad || []).filter(r => r && r[0] && r[1]).map(r => [r, nk(r[1])]);
      const gameArt = String(game.q || game.i || "").replace("https://image.api.playstation.com/vulcan/ap/rnd/", "~");
      const itemOf = name => {
        const k = nk(name);
        if (!k) return null;
        if (k === gk || (psGameKey_(name) === gkey && !PS_EDNAME.test(name))) return [gameId, game.t, String(game.q || game.i || "").replace("https://image.api.playstation.com/vulcan/ap/rnd/", "~"), 1, "Game"];
        const hit = ads.find(([r, rk]) => rk === k || (k.length >= 6 && rk.endsWith(k))) || (k.length >= 8 ? ads.find(([r, rk]) => rk.indexOf(k) >= 0) : null);
        if (hit) return [hit[0][0], hit[0][1], hit[0][2] || gameArt, games[hit[0][0]] ? 1 : 0, hit[0][5] || "Add-on"];
        // another game of the store with that name (a collection of several games)
        const og = byName[k];
        if (og && og !== gameId && games[og]) return [og, games[og].t, String(games[og].q || games[og].i || "").replace("https://image.api.playstation.com/vulcan/ap/rnd/", "~"), 1, "Game"];
        // one the store only names ("Specialist Pack"): no page of its own, shown with the game's art
        return ["", String(name), gameArt, 0, ""];
      };
      return itemOf;
    };
    Object.keys(games).forEach(id => {
      const g = games[id];
      if (g.a || !g.ed || !g.ed.length) return;
      // the game itself: this page, or (an edition page) the game's page it was made from
      const gameId = /^\d+$/.test(id) ? id : (g.cn && games[g.cn] && !games[g.cn].a ? g.cn : id), game = games[gameId];
      const itemOf = itemOfFor(gameId, game);
      const edi = {};
      g.ed.concat([[id]]).forEach(r => {
        const pid = r[0], f = feat[pid] || (games[pid] && games[pid].pi && feat[games[pid].pi]);
        if (!f || f.length < 2) return;
        const items = incTidy_(f.map(itemOf).filter(Boolean), page(pid), (games[page(pid)] || {}).t);
        if (items.length < 2) return;
        if (pid !== id) edi[pid] = items.map(x => [x[0] || "", x[1], x[3] ? 1 : 0]).slice(0, 12);
        const e = games[page(pid)];
        if (e && !e.inc) {
          e.inc = incTidy_(items, page(pid), e.t).slice(0, 40);
          if (e.inc.length < 2) { delete e.inc; return; }
          n++;
          items.forEach(x => { if (x[0] && x[0] !== page(pid) && games[x[0]]) (inb[x[0]] = inb[x[0]] || []).push(page(pid)); });
        }
      });
      if (Object.keys(edi).length) g.edi = Object.assign(g.edi || {}, edi);
    });
    // add-on packs and bundles (an expansion pass): what each includes, on its own page and as "Included in" on the add-ons it holds
    Object.keys(games).forEach(id => {
      const g = games[id], f = feat[id], game = g.a && games[g.a];
      if (!g.a || !f || f.length < 2 || g.inc || !game || game.a) return;
      const items = incTidy_(f.map(itemOfFor(g.a, game)).filter(Boolean).filter(x => x[0] !== id), id, g.t);
      if (items.length < 2) return;
      g.inc = items.slice(0, 40);
      n++;
      items.forEach(x => { if (x[0] && x[0] !== id && x[0] !== g.a && games[x[0]]) (inb[x[0]] = inb[x[0]] || []).push(id); });
    });
    Object.keys(inb).forEach(id => { games[id].inb = Array.from(new Set((games[id].inb || []).concat(inb[id]))).slice(0, 12); });
    console.log("PlayStation editions with what they include: " + n + "; add-ons included in an edition: " + Object.keys(inb).length);
  }

  // Xbox editions (bundles): what each includes (g.inc: [[id, title, art, has a page, store product type]], its own page's
  // "What's included"), each add-on's "Included in" (g.inb: edition ids, with the add-on relations' above), and on every
  // page with other editions, what those include (g.edi: {edition id: [[id, title, has a page]]}, under each edition's card)
  if (!ps) {
    const bf = psReadJson_("XBUNDLES_FILE_ID", { b: {}, n: {} }), bb = bf.b || {}, bn = bf.n || {};
    const pg = id => { const k = games[id] ? id : games[String(id).toUpperCase()] ? String(id).toUpperCase() : null; return !k ? null : games[k].a && games[games[k].a] ? games[k].a : k; };
    const inb = {};
    let n = 0;
    Object.keys(bb).forEach(bid => {
      const g = games[bid], items = bb[bid][0] || [];
      // (an add-on that holds other add-ons, an expansion pass, lists them on its page too)
      if (!g || items.length < 2) return;
      // (an "… Edition Upgrade" in an edition's contents is how the store builds that edition, not something it adds)
      const isUp = x => /\bupgrade\b/i.test((pg(x) && games[pg(x)].t) || (bn[x] || [])[0] || "");
      g.inc = incTidy_(items.filter(x => !isUp(x)).map(x => {
        const p = pg(x), nm = bn[x] || [];
        const t = (p && games[p].t) || nm[0];
        return t ? [p || x, t, (p && (games[p].q || games[p].i)) || nm[2] || "", p ? 1 : 0, nm[1] || (p ? games[p].kd || "Game" : "")] : null;
      }).filter(Boolean), bid, g.t).slice(0, 40);
      if (g.inc.length < 2) { delete g.inc; return; }
      n++;
      items.forEach(x => { const p = pg(x); if (p && p !== bid && !isUp(x)) (inb[p] = inb[p] || []).push(bid); });
    });
    Object.keys(inb).forEach(id => { games[id].inb = Array.from(new Set((games[id].inb || []).concat(inb[id]))).slice(0, 12); });
    Object.keys(games).forEach(id => {
      const g = games[id];
      if (!g.ed || g.a) return;
      const m = {};
      g.ed.forEach(r => { const e = games[r[0]]; if (e && e.inc) m[r[0]] = e.inc.map(x => [x[3] ? x[0] : "", x[1], x[3] ? 1 : 0]).slice(0, 12); });
      if (Object.keys(m).length) g.edi = m;
    });
    console.log("Xbox editions with their contents: " + n + "; add-ons included in an edition: " + Object.keys(inb).length);
  }
  // "Included in": the editions' and bundles' titles, art and US prices, for the pages of the add-ons and games they hold
  // (g.inb ids -> [id, title, art, price, full price]; one not sold on its own has no price, rather than 0, 0, which reads as free)
  Object.keys(games).forEach(id => {
    const g = games[id];
    if (!g.inb || !g.inb.length || !Array.isArray(g.inb) || Array.isArray(g.inb[0])) return;
    g.inb = g.inb.filter(x => games[x] && games[x].t).map(x => [x, games[x].t, String(games[x].q || games[x].i || "").replace("https://image.api.playstation.com/vulcan/ap/rnd/", "~")]
      .concat(!games[x].np && (games[x].pr > 0 || games[x].m > 0) ? [games[x].pr || 0, games[x].m || 0] : []));
    if (!g.inb.length) delete g.inb;
  });

  // Home page "Popular add-ons on sale": expansions and season passes on sale, their game's store ratings first
  // (most first), up to 30 (the page shows 15, and hides the row under 7)
  try {
    const big = Object.keys(games).filter(id => { const g = games[id]; return g.kd && /^(season pass|expansion)$/i.test(String(g.kd).trim()) && g.ao && g.pr > 0 && g.m > g.pr && (!g.e || Date.parse(g.e) > Date.now()); })
      .map(id => ({ id: id, g: games[id], main: games[games[id].ao[0]] || {} }))
      .sort((a, b) => ((b.main.ra && b.main.ra[1]) || 0) - ((a.main.ra && a.main.ra[1]) || 0)).slice(0, 30)
      .map(x => ({ id: x.id, title: x.g.t, publisher: x.g.p || x.main.p || "", image: x.g.i || "", sq: x.g.q || null, price: x.g.pr, msrp: x.g.m,
                   currency: x.g.c || "USD", kind: String(x.g.kd).trim(), ends: x.g.e || null, game: [x.g.ao[0], x.g.ao[1]], gp: false, xs: [] }));
    const home = psReadJson_(pre + "HOME_FILE_ID", null);
    if (home && home.sections) {
      home.sections.addonsale = big;
      saveJsonToDrive_(home, ps ? "ps_home.json" : "xbox_home.json", pre + "HOME_FILE_ID");
    }
    console.log((ps ? "PlayStation" : "Xbox") + " expansions and season passes on sale for the home page: " + big.length);
  } catch (e) { console.log("Popular add-ons row failed: " + e.message); }

  // PlayStation: no "PS4 & PS5" after the names (psName_, gs/ps.gs), also on pages built from older saved names
  if (ps) Object.keys(games).forEach(id => {
    const g = games[id];
    if (g.t) g.t = psName_(g.t);
    if (g.ed) g.ed.forEach(r => { if (r[1]) r[1] = psName_(r[1]); });
    if (g.ao && g.ao[1]) g.ao[1] = psName_(g.ao[1]);
  });
  try { linkPages_(games, pre, salesFile); } catch (e) { console.log("Page links failed: " + e.message); }
  try { keepPages_(games, pre, cat, kept, placed); } catch (e) { console.log("Kept pages failed: " + e.message); }
  // pcr: which games of a page's rows (other editions, related games, included in) are the PC version, so the site and the
  // app tag them "PC" (a game's PC and console versions often have the same name). Kept apart from the rows, whose shape
  // the site and the Android app read by position.
  if (!ps) Object.keys(games).forEach(id => {
    const g = games[id];
    if (g.a || g.x) return;
    const pcr = [];
    [g.ed, g.rl, g.inb].forEach(l => (Array.isArray(l) ? l : []).forEach(r => { const x = Array.isArray(r) && r[0]; if (x && games[x] && games[x].pc && !pcr.includes(x)) pcr.push(x); }));
    if (pcr.length) g.pcr = pcr; else delete g.pcr;
  });
  // a Metascore the scores job found wrong for a page (null: a same-named game's, or an older loose match): none, and not
  // the one the saved page had either (keepGoodData_ in xbox.gs keeps a field a run left empty)
  Object.keys(games).forEach(id => {
    const g = games[id];
    if (g.a || g.kd) return;
    if ([id, g.pi, g.pp].some(x => x && scores[x] === null)) { delete g.mc; g.nomc = 1; }
  });
  // edl: what tells apart a page's editions that have the same name ("Star Wars Outlaws Gold Edition" on Xbox and on PC,
  // the two "Prey" of 2010 and 2017), the page's own included: {id: "PC" | "Xbox" | "PS4" | "PS5" | release year}. Only
  // twins get one, and only when something tells them apart (otherwise their prices do). The site and the app add it to the
  // name; kept apart from the rows, which they read by position.
  const yearOf = x => { const r = games[x] && games[x].r; return r ? String(r).slice(0, 4) : ""; };
  const platOf = x => ps ? (/-CUSA\d/.test(x) ? "PS4" : /-PPSA\d/.test(x) ? "PS5" : "") : games[x] ? (games[x].pc ? "PC" : "Xbox") : "";
  Object.keys(games).forEach(id => {
    const g = games[id];
    delete g.edl;
    if (g.a || g.x || !Array.isArray(g.ed) || !g.ed.length) return;
    const rows = [[id, g.t]].concat(g.ed.filter(r => Array.isArray(r) && r[0] && r[1]).map(r => [r[0], r[1]]));
    const groups = {};
    rows.forEach(([x, t]) => { const k = norm_(t); (groups[k] = groups[k] || []).push(x); });
    const edl = {};
    Object.keys(groups).forEach(k => {
      const ids = groups[k];
      if (ids.length < 2) return;
      // (platforms first, then release years; a label only when it differs within the group)
      for (const f of [platOf, yearOf]) {
        const v = ids.map(f);
        if (v.every(Boolean) && new Set(v).size > 1) { ids.forEach((x, i) => { edl[x] = v[i]; }); return; }
      }
    });
    if (Object.keys(edl).length) g.edl = edl;
  });
  const shards = [];
  for (let n = 0; n < GAME_SHARDS; n++) shards.push({});
  Object.keys(games).forEach(id => { shards[shardOf_(id)][id] = games[id]; });
  const now = new Date().toISOString();
  shards.forEach((s, n) => saveJsonToDrive_({ updatedAt: now, games: s }, (ps ? "ps_" : "xbox_") + "games_" + n + ".json", pre + "SHARD_" + n + "_FILE_ID"));
  return Object.keys(games).length;
}
