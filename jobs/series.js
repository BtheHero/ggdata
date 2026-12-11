// Game titles and headlines read the same way, a game's series from its title and one key for all its editions:
// jobs/social.js (a deal's news), jobs/franchise.js (the franchise sales) and jobs/lists.js share them.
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

// one key per game, whatever its edition or platform version ("METRO 2033 Redux (XBOX One)" and "METRO 2033 Redux",
// "Forza Horizon 5 Standard Edition" and "Forza Horizon 5 Deluxe Edition"), as the game pages' "Other editions" do:
// jobs/lists.js (the same game on the other store), jobs/social.js (a deal on sale on the other store too)
const editionKey = t => {
  let s = String(t || "").replace(/[™®©]/g, "").replace(/\s*[([](pc|windows|xbox[^)\]]*|ps[45][^)\]]*|pre-?order)[)\]]\s*$/i, "").replace(/\s*[-–:]?\s*pre-?order\s*$/i, "");
  const parts = s.split(/\s*(?:[:–—|]|\s-\s)\s*/);   // only the part after the last separator can name the edition
  // (a short last part only, "Vault Edition" / "Cross-Gen Bundle": "Legacy of Atlantis Deluxe Edition" keeps its subtitle)
  if (parts.length > 1 && /\b(edition|bundle|version)\b/i.test(parts[parts.length - 1]) && parts[parts.length - 1].split(/\s+/).length <= 3) s = parts.slice(0, -1).join(" ");
  s = s.replace(/\s*((standard|deluxe|ultimate|premium|gold|vault|complete|definitive|digital|collector'?s|anniversary|special|enhanced|legendary|launch|cross-gen|game of the year|goty|platinum|limited|super|plus|\d+(st|nd|rd|th))\s+)+(edition|bundle|version)\b.*$/i, "");
  return s.toLowerCase().replace(/\b(xbox one|xbox series x\|s|xbox series x|for xbox series x\|s|windows( 10)?|for pc|pc|ps4|ps5)\b/g, " ")
    .replace(/\s*(game of the year|goty)\b.*$/, "").replace(/\s*[\(\[].*?[\)\]]/g, "").replace(/[^a-z0-9]+/g, "");
};

module.exports = { ROMAN, words, EDITION_WORDS, newsTitle, BRANDS, NOT_SERIES, seriesOf, editionKey };
