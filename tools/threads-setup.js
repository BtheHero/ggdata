// Checks a Threads token for the posting job (jobs/social.js), once: run it on your own computer.
//
//   node tools/threads-setup.js
//
// It asks for the token from the Meta app's Threads use case (see SOCIAL.md) and tells which account it posts as. A
// short-lived one (an hour) is swapped for a long-lived one (60 days) with the app's Threads
// secret, and printed for the GitHub secret THREADS_TOKEN. Nothing is saved or posted. Needs Node 18 or newer.
const readline = require("readline");
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = q => new Promise(r => rl.question(q, a => r(a.trim())));
const get = async (p, params) => {
  const r = await fetch("https://graph.threads.net/" + p + "?" + new URLSearchParams(params)), j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(p + " → " + (j.error ? j.error.message : r.status));
  return j;
};
(async () => {
  let token = (await ask("Threads token: ")).replace(/\s+/g, "");
  const me = await get("v1.0/me", { fields: "id,username", access_token: token });
  console.log("\nPosts as @" + me.username + " (id " + me.id + ")");
  // Threads can't tell a token's lifetime: the generator in the app's dashboard makes long-lived ones (60 days); a token
  // from a sign-in lasts an hour and must be swapped, with the app's secret
  const secret = (await ask("Long-lived (from the dashboard's token generator)? Press Enter. Short-lived (an hour)? Paste the app's Threads app secret: ")).replace(/\s+/g, "");
  if (secret) {
    const t = await get("access_token", { grant_type: "th_exchange_token", client_secret: secret, access_token: token });
    token = t.access_token;
    console.log("\nLong-lived token (" + Math.round((t.expires_in || 0) / 86400) + " days). GitHub secret THREADS_TOKEN:\n\n" + token + "\n");
  } else console.log("\nPut it in the GitHub secret THREADS_TOKEN as it is.\n");
  rl.close();
})().catch(e => { console.log("\n" + e.message); rl.close(); process.exit(1); });
