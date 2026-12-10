// Game titles and headlines read the same way, and a game's series from its title: jobs/social.js (a deal's news) and
// jobs/franchise.js (the franchise sales) share them.
// titles and headlines alike: lower case, words only; "GTA" is Grand Theft Auto, "KOTOR" Knights of the Old Republic,
// roman numerals after a word are numbers ("Grand Theft Auto V" = "GTA 5"), Ⅲ is III
const ROMAN = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 }, UNIROMAN = "ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ";
const words = s => " " + String(s).replace(/[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]/g, c => " " + ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"][UNIROMAN.indexOf(c)]).toLowerCase()
  .replace(/[’']s\b/g, "").replace(/[^a-z0-9]+/g, " ").replace(/\bgta\b/g, "grand theft auto").replace(/\bkotor\b/g, "knights of the old republic")
  .replace(/(\w) (ii|iii|iv|v|vi|vii|viii|ix|x)\b/g, (m, a, r) => a + " " + ROMAN[r]).replace(/\s+/g, " ").trim() + " ";
const EDITION_WORDS = /\b(standard|deluxe|ultimate|premium|gold|complete|definitive|digital|special|game of the year|goty|enhanced|anniversary|cross-gen|legendary|director'?s cut|remastered)\b( edition| bundle)?|\bedition\b|\bbundle\b|\(pc\)|\bfor (windows|pc)\b|\bwindows\b|\bpc\b|\b(for )?(xbox series x\|s|xbox series x|xbox one|ps4|ps5)( version)?\b/gi;
const newsTitle = t => words(String(t).replace(/[™®©]/g, "").replace(EDITION_WORDS, " ").replace(/[:–—-]/g, " ")).trim();
// brands too wide to stand for one series ("Star Wars: Knights of the Old Republic" is the Knights of the Old Republic
// series), and one-word series names that are ordinary words in headlines
const BRANDS = new Set(["star wars", "marvel", "lego", "disney", "tom clancy", "warhammer", "warhammer 40 000", "ea sports", "dc", "sonic", "nickelodeon"]);
const NOT_SERIES = new Set(["blood", "season", "chapter", "part", "episode", "life", "world", "control", "inside", "origins", "legends", "survivor", "portal", "game"]);
const seriesOf = title => {
  const parts = String(title).replace(/[™®©]/g, "").replace(EDITION_WORDS, " ").split(/:| - | – | — /).map(p => words(p).trim()).filter(Boolean);
  let s = parts[0] || "";
  if (BRANDS.has(s) && parts[1]) s = parts[1];
  s = s.replace(/ \d+( .*)?$/, "").replace(/^the /, "");
  return s && !BRANDS.has(s) && !NOT_SERIES.has(s) && (s.includes(" ") || s.length >= 4) ? s : "";
};

module.exports = { ROMAN, words, EDITION_WORDS, newsTitle, BRANDS, NOT_SERIES, seriesOf };
