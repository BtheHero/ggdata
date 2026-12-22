// Is a deal worth a post on social media? jobs/social.js asks for every game on sale. A deal must pass every rule below
// (worth() names the one it fails), then the deals that passed are ranked by a score, and one under MIN_SCORE isn't posted
// either: a day with no big deal has no post, rather than a weak one to fill it.
//
//   popular    3,000 ratings on Xbox or 8,000 on PlayStation, or in its selling or most played charts, or 1,000 for a game under 2 years old
//   a big game a full price of $29.99 or more, or in those charts, or a small game nearly everyone loved (Metascore 90, 10,000 ratings)
//   good       a Metascore of 80 or more; none yet is fine for a popular game under 2 years old
//   not old    up to 7 years; up to 10 for a classic (Metascore 85, 20,000 ratings); up to 15 while it's in those charts
//   a big cut  by its age: 30% in the first year, 50% up to 3 years, 55% up to 5, 65% after; 10 points less at a new lowest price, and
//              10 less for a great game (Metascore 90); never under 30%
//   a low price  within 10% of the lowest price it has ever had: no "deal" that was better last month
const env = process.env;
const POPULAR = { xbox: 3000, ps: 8000 }, NEW_POPULAR = 1000;   // players rate more on PlayStation: about the top tenth of each store's sales
// the score's weights in percent: popularity, newness, Metascore, discount, charts, news
const WEIGHTS = (() => {
  const w = String(env.SOCIAL_WEIGHTS || "").split(",").map(Number);
  return (w.length === 6 && w.every(x => x >= 0) ? w : [25, 25, 15, 15, 10, 10]).map(x => x / 100);
})();
const MIN_SCORE = Number(env.SOCIAL_MIN_SCORE || 48) / 100;
const clamp01 = x => Math.max(0, Math.min(1, x));

// how far an edition is from the game's normal one: 0 the normal one, 1 the whole game with its extras ("Game of the Year",
// "Complete") or one for an older console only ("STAR WARS Jedi: Survivor Xbox One"), 2 a bigger or special edition
// ("Ultimate Edition", "Deluxe"), 3 two things in one listing ("Far Cry 4 + Far Cry Primal Bundle", "Deluxe + Vergil")
const editionRank = title => {
  const t = String(title).replace(/\b(digital )?(standard|cross-gen)( digital)?( edition| bundle)?\b/gi, " ");
  if (/\s\+\s|\b(upgrade|season pass)\b/i.test(t)) return 3;
  if (/\b(deluxe|ultimate|premium|gold|legendary|vault|special|collector[’']?s|platinum)\b/i.test(t) || /\bbundle\b/i.test(t)) return 2;
  if (/\b(goty|game of the year|complete|definitive|anniversary|enhanced)\b/i.test(t)) return 1;
  if (/\bedition\b/i.test(t)) return 2;
  return /\b(xbox one|ps4)\b/i.test(t) && !/series x|ps5/i.test(t) ? 1 : 0;
};

// g: { plat, title, price, msrp, lowEver, newLow, mc, rc (store ratings), otherRc (the other store's), age (years, null
// unknown), sells (in the selling or played charts), chart and news (0 to 1), sport }
function worth(g) {
  const pct = (1 - g.price / g.msrp) * 100, age = g.age == null ? 8 : Math.max(0, g.age), rc = Math.max(g.rc || 0, g.otherRc || 0),
    known = (g.rc || 0) >= POPULAR[g.plat] || (g.otherRc || 0) >= POPULAR[g.plat === "ps" ? "xbox" : "ps"];
  // popularity on a log scale: 0 at 1,000 ratings, 1 at 100,000 (Xbox, where games get fewer: 50,000)
  const pop = (n, full) => clamp01(Math.log10(Math.max(1, n) / 1000) / Math.log10(full / 1000)), full = { xbox: 50000, ps: 100000 };
  const popular = Math.max(pop(g.rc || 0, full[g.plat]), pop(g.otherRc || 0, full[g.plat === "ps" ? "xbox" : "ps"]));
  const [wPop, wNew, wMc, wPct, wChart, wNews] = WEIGHTS;
  let score = wPop * popular + wNew * clamp01(1 - (age - 1) / 9) + wMc * (g.mc ? clamp01((g.mc - 75) / 20) : g.sport ? 0 : .4) +
    wPct * clamp01((pct - 30) / 60) + wChart * clamp01(g.chart || 0) + wNews * clamp01(g.news || 0);
  if (editionRank(g.title) >= 2) score *= .85;   // only a Deluxe or Ultimate Edition on sale: a better deal is needed
  const need = (age <= 1 ? 30 : age <= 3 ? 50 : age <= 5 ? 55 : 65) - (g.newLow ? 10 : 0) - (g.mc >= 90 ? 10 : 0);
  const no = !(known || g.sells || (age <= 2 && rc >= NEW_POPULAR)) ? "not popular enough"
    : !(g.msrp >= 29.99 || g.sells || (g.mc >= 90 && rc >= 10000)) ? "a small game"
    : !(g.mc >= 80 || (!g.mc && age <= 2 && (g.sells || known))) ? "Metascore too low or unknown"
    : !(age <= 7 || (age <= 10 && g.mc >= 85 && rc >= 20000) || (age <= 15 && g.sells)) ? "too old"
    : Math.round(pct) < Math.max(30, need) ? "discount too small for its age"
    : g.lowEver > 0 && g.price > g.lowEver * 1.1 + .01 ? "has been cheaper"
    : score < MIN_SCORE ? "under the bar" : "";
  return { no, score };
}

module.exports = { worth, editionRank, WEIGHTS, MIN_SCORE };
