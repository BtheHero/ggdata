// Machine translation of the game descriptions the stores have no text for, free. jobs/descriptions.js asks the stores
// first; this fills the languages they left out, as [text, 1] in data/desc/<plat>-<lang>-<n>.json.
//
//   node jobs/translate.js todo <data dir> <work dir>        what each language still needs: todo-<lang>.json (Argos's
//                                                            languages) and todo-cf.json (Cloudflare's)
//   node jobs/translate.js cloudflare <work dir>             translates todo-cf.json with Workers AI: done-<lang>.json
//   python3 tools/argos.py <lang> <todo> <done> <minutes>    translates an Argos language (the Translate workflow)
//   node jobs/translate.js merge <data dir> <work dir>       puts the done-<lang>.json translations in the desc files
//
// Two free translators, each for the languages it does well:
//   Argos Translate (open source, run on GitHub's machines; ggdata is public, so their minutes cost nothing): es pt fr
//     de it pl tr ru. Its models for Japanese, Korean and Chinese get the meaning wrong too often.
//   Cloudflare Workers AI (Gemma, an open model, within the account's free daily allowance of 10,000 "neurons", about
//     6 a description): ja ko zh. CF_NEURONS a run; secrets CF_AI_TOKEN (Workers AI: Read) and CF_ACCOUNT_ID.
// Only games the stores were asked about, with the same English text as then; the most popular first (the store's rank).
const fs = require("fs"), path = require("path");
const D = require("./descriptions");

const ARGOS_LANGS = ["es", "pt", "fr", "de", "it", "pl", "tr", "ru"];
const CF_LANGS = ["ja", "ko", "zh"];
const TODO_MAX = Number(process.env.TODO_MAX) || 8000;          // descriptions a language is given a run (Argos: ~6000 in 5 hours)
const CF_MODEL = process.env.CF_MODEL || "@cf/google/gemma-4-26b-a4b-it";
const CF_NEURONS = Number(process.env.CF_NEURONS) || 9000;      // a run, under the free 10,000 a day
const CF_PARALLEL = 4;
const PLATS = ["xbox", "ps"];

// ---------- what each language needs ----------
function todo(dataDir, workDir) {
  const dir = path.join(dataDir, "desc"), games = {}, state = {};
  PLATS.forEach(plat => { games[plat] = D.english(dataDir, plat); state[plat] = D.readJson(path.join(dir, `${plat}-state.json`), {}); });
  const needs = lang => {
    const out = [];
    PLATS.forEach(plat => {
      const loc = D.loadLang(dir, plat, lang);
      Object.keys(games[plat]).forEach(id => {
        const g = games[plat][id], h = D.hash(g.en), s = state[plat][id];
        if (s && s[0] === h && !loc[id]) out.push([plat, id, h, g.en, g.k || 1e9]);
      });
    });
    return out.sort((a, b) => a[4] - b[4]);
  };
  fs.mkdirSync(workDir, { recursive: true });
  ARGOS_LANGS.forEach(lang => {
    const n = needs(lang);
    fs.writeFileSync(path.join(workDir, `todo-${lang}.json`), JSON.stringify(n.slice(0, TODO_MAX).map(r => r.slice(0, 4))));
    console.log(`${lang}: ${n.length} to translate (Argos)`);
  });
  // Cloudflare: a game's three languages together, so a popular game gets all three before the next one
  const cf = [];
  CF_LANGS.forEach(lang => { const n = needs(lang); console.log(`${lang}: ${n.length} to translate (Cloudflare)`); n.forEach(r => cf.push([lang].concat(r))); });
  cf.sort((a, b) => a[5] - b[5]);
  fs.writeFileSync(path.join(workDir, "todo-cf.json"), JSON.stringify(cf.slice(0, TODO_MAX).map(r => r.slice(0, 5))));
}

// ---------- Cloudflare Workers AI ----------
const CJK = { ja: /[぀-ヿ㐀-鿿]/g, ko: /[가-힯]/g, zh: /[㐀-鿿]/g };
const system = lang => `Translate this video game store description from English into ${D.LANG_NAME[lang]}, as a natural, ` +
  "fluent store description for players. Keep game titles, names of characters, places, studios and products, and " +
  "trademark signs (™ ®) exactly as they are in English. Keep the line breaks. Translate everything else, without adding, " +
  "leaving out or commenting on anything. Reply with the translation only.";
async function cfTranslate(en, lang) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CF_ACCOUNT_ID}/ai/run/${CF_MODEL}`, {
    method: "POST",
    headers: { authorization: "Bearer " + process.env.CF_AI_TOKEN, "content-type": "application/json" },
    // (thinking off: with it, the model spends most of its answer drafting, at the same price per word)
    body: JSON.stringify({ messages: [{ role: "system", content: system(lang) }, { role: "user", content: en }],
      max_tokens: Math.min(4000, en.length + 300), temperature: 0.2, chat_template_kwargs: { enable_thinking: false }, reasoning_effort: "none" }) });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j || !j.success) {
    const e = new Error(`HTTP ${res.status}: ${JSON.stringify((j && j.errors) || "").slice(0, 300)}`); e.status = res.status; throw e;
  }
  const c = j.result.choices && j.result.choices[0], neurons = (j.result.usage && j.result.usage.neurons) || 0;
  let text = String((c && c.message && c.message.content) || "").trim();
  // an answer cut off, or not in the language (the English back). (A good one can have more Latin letters than its own
  // script's: one character is a word, and titles, names and quoted reviews stay in English.)
  const letters = (text.match(/\p{L}/gu) || []).length, own = (text.match(CJK[lang]) || []).length;
  if (!c || c.finish_reason !== "stop" || !text || D.sameText(text, en) || own < letters * 0.1) text = "";
  return { text, neurons };
}
async function cloudflare(workDir) {
  const list = D.readJson(path.join(workDir, "todo-cf.json"), []), done = {};
  CF_LANGS.forEach(l => { done[l] = []; });
  if (!process.env.CF_AI_TOKEN || !process.env.CF_ACCOUNT_ID) { console.log("Cloudflare: skipped (no CF_AI_TOKEN or CF_ACCOUNT_ID)"); return; }
  let next = 0, neurons = 0, got = 0, bad = 0, failed = 0, inRow = 0, stop = "";
  const worker = async () => {
    while (!stop && next < list.length) {
      if (neurons >= CF_NEURONS) { stop = `the run's ${CF_NEURONS} neurons used`; break; }
      const [lang, plat, id, h, en] = list[next++];
      try {
        const r = await cfTranslate(en, lang);
        neurons += r.neurons; inRow = 0;
        if (r.text) { done[lang].push([plat, id, h, r.text]); got++; } else bad++;
      } catch (e) {
        failed++; inRow++;
        // the free allowance used up for today (code 3036), or too many requests
        if (e.status === 429 || /3036|allocation/i.test(e.message)) stop = "the daily allowance reached (" + e.message + ")";
        else if (e.status === 401 || e.status === 403) stop = "not allowed (" + e.message + "): the token needs Workers AI: Read";
        else if (inRow >= 5) stop = "5 failures in a row (" + e.message + ")";
      }
    }
  };
  await Promise.all(Array.from({ length: CF_PARALLEL }, worker));
  CF_LANGS.forEach(l => fs.writeFileSync(path.join(workDir, `done-${l}.json`), JSON.stringify(done[l])));
  console.log(`Cloudflare (${CF_MODEL}): ${got} translated, ${bad} answers not used, ${failed} failed, ${Math.round(neurons)} neurons` +
    `; ${list.length - next} left for the next runs` + (stop ? "; stopped: " + stop : ""));
}

// ---------- into the desc files ----------
function merge(dataDir, workDir) {
  const dir = path.join(dataDir, "desc"), games = {};
  let saved = 0;
  PLATS.forEach(plat => { games[plat] = D.english(dataDir, plat); });
  D.LANGS.forEach(lang => {
    const done = D.readJson(path.join(workDir, `done-${lang}.json`), []);
    if (!done.length) return;
    let n = 0;
    PLATS.forEach(plat => {
      const loc = D.loadLang(dir, plat, lang);
      done.forEach(([p, id, h, text]) => {
        const g = games[plat][id];
        // the English text unchanged since, and no store text that came meanwhile
        if (p !== plat || !g || D.hash(g.en) !== h || (loc[id] && !D.isMt(loc[id])) || !text) return;
        loc[id] = [text, 1]; n++;
      });
      D.saveLang(dir, plat, lang, loc);
    });
    console.log(`${lang}: ${n} of ${done.length} translations saved`);
    saved += n;
  });
  // for the workflow: the game pages are made again only when something changed
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `saved=${saved}\n`);
}

module.exports = { todo, cloudflare, merge };

if (require.main === module) {
  const [cmd, a, b] = process.argv.slice(2);
  const run = { todo: () => todo(path.resolve(a), path.resolve(b)), cloudflare: () => cloudflare(path.resolve(a)), merge: () => merge(path.resolve(a), path.resolve(b)) }[cmd];
  if (!run) { console.log("usage: node jobs/translate.js todo|cloudflare|merge ..."); process.exit(1); }
  Promise.resolve(run()).catch(e => { console.log("Failed: " + e.message); process.exitCode = 1; });
}
