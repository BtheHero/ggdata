// The site's traffic for the report, from Cloudflare's GraphQL Analytics API. Read only: it changes nothing.
//
//   node tools/traffic.js [out-dir]      (default report/; TRAFFIC_DAYS, default 30)
//
// Two sources, because they answer different questions:
// - all traffic: the zone's own request counts (every request Cloudflare served: people, bots, the app, crawlers),
//   with bytes, cache share, Cloudflare's "page views" (HTML responses, bots included) and unique visitor IPs;
// - real people: Cloudflare Web Analytics, which counts a page view only when a browser runs its beacon, and leaves out
//   the loads it marks as bots. Visits are page views that came from another site or none (a new arrival). It needs Web
//   Analytics on for the site (Cloudflare → Web Analytics, or the Pages project's Metrics tab).
//
// Writes traffic.json (one row per day), traffic-top.json (top pages, countries, referrers, devices of the real
// people) and traffic-status.json (what was read, and why a part is missing). It never fails the run: a missing token
// or permission is written down in traffic-status.json and shown on the report.
//
// Needs CLOUDFLARE_ANALYTICS_TOKEN (or CLOUDFLARE_API_TOKEN) with Account → Account Analytics → Read and
// Zone → Analytics → Read + Zone → Zone → Read for the site's zone, and CLOUDFLARE_ANALYTICS_ACCOUNT_ID (or
// CLOUDFLARE_ACCOUNT_ID): the account the site is on. TRAFFIC_HOST picks the site (default gamedealtrack.com);
// CLOUDFLARE_ZONE_ID skips looking the zone up.
const fs = require("fs"), path = require("path");
const OUT = process.argv[2] || "report";
const DAYS = Number(process.env.TRAFFIC_DAYS || 30);
const HOST = process.env.TRAFFIC_HOST || "gamedealtrack.com";
const clean = s => (s || "").replace(/\s+/g, "");   // secrets pasted with a space or a line break around them
const TOKEN = clean(process.env.CLOUDFLARE_ANALYTICS_TOKEN || process.env.CLOUDFLARE_API_TOKEN);
const ACCOUNT = clean(process.env.CLOUDFLARE_ANALYTICS_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID);
const CF = "https://api.cloudflare.com/client/v4";
const headers = { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json", "User-Agent": "ggdata-report" };

async function api(p) {
  const r = await fetch(CF + p, { headers }), j = await r.json().catch(() => ({}));
  if (!j.success) throw new Error("Cloudflare " + r.status + ": " + (j.errors || []).map(e => e.message).join("; "));
  return j.result;
}
async function gql(query, variables) {
  for (let i = 0; ; i++) {
    const r = await fetch(CF + "/graphql", { method: "POST", headers, body: JSON.stringify({ query, variables }) }).catch(e => ({ ok: false, status: 0 }));
    const j = r.ok ? await r.json().catch(() => null) : null;
    if (j && !j.errors) return j.data;
    if (j && j.errors) throw new Error(j.errors.map(e => e.message).join("; "));
    if (i >= 3) throw new Error("Cloudflare GraphQL " + r.status);
    await new Promise(res => setTimeout(res, 1500 * (i + 1)));
  }
}

const ZONE_Q = `query($zone: String!, $from: Date!, $to: Date!) { viewer { zones(filter: { zoneTag: $zone }) {
  httpRequests1dGroups(limit: 400, filter: { date_geq: $from, date_leq: $to }, orderBy: [date_ASC]) {
    dimensions { date } uniq { uniques }
    sum { requests cachedRequests bytes cachedBytes pageViews threats }
  } } } }`;
// bot: 0 leaves out the page loads Cloudflare marks as bots
const RUM_Q = `query($acct: String!, $b: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!, $f: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!) { viewer { accounts(filter: { accountTag: $acct }) {
  days: rumPageloadEventsAdaptiveGroups(limit: 400, filter: $f, orderBy: [date_ASC]) { count sum { visits } dimensions { date } }
  pages: rumPageloadEventsAdaptiveGroups(limit: 25, filter: $f, orderBy: [count_DESC]) { count sum { visits } dimensions { requestPath } }
  countries: rumPageloadEventsAdaptiveGroups(limit: 15, filter: $f, orderBy: [count_DESC]) { count sum { visits } dimensions { countryName } }
  referrers: rumPageloadEventsAdaptiveGroups(limit: 15, filter: $f, orderBy: [count_DESC]) { count sum { visits } dimensions { refererHost } }
  devices: rumPageloadEventsAdaptiveGroups(limit: 10, filter: $f, orderBy: [count_DESC]) { count sum { visits } dimensions { deviceType } }
  bots: rumPageloadEventsAdaptiveGroups(limit: 1, filter: $b) { count }
} } }`;

(async () => {
  const now = new Date(), at = now.toISOString();
  const to = at.slice(0, 10), from = new Date(now - (DAYS - 1) * 864e5).toISOString().slice(0, 10);
  const status = { host: HOST, from, to, days: DAYS, generatedAt: at, zone: null, zoneError: "", people: false, peopleError: "", botViews: null };
  const byDay = {};
  const day = d => byDay[d] || (byDay[d] = { date: d, requests: null, cachedRequests: null, bytes: null, cachedBytes: null, pageViews: null,
    uniques: null, threats: null, views: null, visits: null });
  const top = [];
  if (!TOKEN || !ACCOUNT) {
    status.zoneError = status.peopleError = "No Cloudflare token or account id: set the CLOUDFLARE_ANALYTICS_TOKEN and CLOUDFLARE_ANALYTICS_ACCOUNT_ID secrets.";
  } else {
    // all traffic, from the zone
    try {
      let zone = clean(process.env.CLOUDFLARE_ZONE_ID);
      if (!zone) {
        const z = await api("/zones?name=" + encodeURIComponent(HOST));
        if (!z.length) throw new Error("the token sees no zone named " + HOST + " (it needs Zone → Zone → Read for it, or set CLOUDFLARE_ZONE_ID)");
        zone = z[0].id;
      }
      status.zone = zone;
      const d = await gql(ZONE_Q, { zone, from, to });
      const rows = (d.viewer.zones[0] || {}).httpRequests1dGroups || [];
      rows.forEach(r => Object.assign(day(r.dimensions.date), r.sum, { uniques: r.uniq.uniques }));
      console.log("All traffic: " + rows.length + " days, " + rows.reduce((s, r) => s + r.sum.requests, 0) + " requests");
    } catch (e) { status.zoneError = e.message; console.log("All traffic not read: " + e.message); }
    // real people, from Web Analytics
    try {
      const hosts = [HOST, "www." + HOST];
      const base = { date_geq: from, date_leq: to, requestHost_in: hosts };
      const d = (await gql(RUM_Q, { acct: ACCOUNT, f: Object.assign({ bot: 0 }, base), b: Object.assign({ bot_neq: 0 }, base) })).viewer.accounts[0];
      if (!d) throw new Error("the token can't read analytics of account " + ACCOUNT.slice(0, 4) + "…");
      d.days.forEach(r => Object.assign(day(r.dimensions.date), { views: r.count, visits: r.sum.visits }));
      const add = (kind, rows, key, blank) => rows.forEach(r => top.push({ kind, name: r.dimensions[key] || blank, views: r.count, visits: r.sum.visits }));
      add("page", d.pages, "requestPath", "/"); add("country", d.countries, "countryName", "Unknown");
      add("referrer", d.referrers, "refererHost", "Direct or none"); add("device", d.devices, "deviceType", "Unknown");
      status.botViews = d.bots[0] ? d.bots[0].count : 0;
      status.people = d.days.length > 0;
      if (!d.days.length) status.peopleError = "Web Analytics has no page views for " + HOST + ": turn it on for the site (Cloudflare → Web Analytics → Add a site, or the Pages project's Metrics tab).";
      console.log("Real people: " + d.days.reduce((s, r) => s + r.count, 0) + " page views, " + d.days.reduce((s, r) => s + r.sum.visits, 0) + " visits");
    } catch (e) { status.peopleError = e.message; console.log("Real people not read: " + e.message); }
  }
  // every day of the window, even the ones with nothing
  for (let t = Date.parse(from); t <= Date.parse(to); t += 864e5) day(new Date(t).toISOString().slice(0, 10));
  const days = Object.values(byDay).sort((a, b) => a.date.localeCompare(b.date));
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "traffic.json"), JSON.stringify(days));
  fs.writeFileSync(path.join(OUT, "traffic-top.json"), JSON.stringify(top.map((r, k) => Object.assign({ key: r.kind + "-" + k }, r))));
  fs.writeFileSync(path.join(OUT, "traffic-status.json"), JSON.stringify([status]));
  console.log("Traffic " + from + " to " + to + " → " + OUT + "/");
})().catch(e => { console.error(e); process.exit(1); });
