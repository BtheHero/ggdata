// Traffic watchdog for gamedealtrack.com (run every 15 minutes by .github/workflows/traffic-watch.yml, which the Cloudflare
// Worker in trigger/ starts: GitHub's own schedule ran it 2 times in 24 hours).
//
// The site runs on Cloudflare Pages' free plan: every /api call and game page that Cloudflare's cache can't answer runs a
// server function, and the plan allows about 100,000 a day. Scrapers posing as browsers have used most of that in a few
// hours (Dec 4: 55,000 game pages from home connections in Latin America; Dec 6: ~60,000 an hour from Singapore cloud
// servers), and when it runs out, /api, the game pages and the Android app stop working until midnight UTC.
//
// Each run: if the last hour used more than HOURLY_LIMIT function calls, the address ranges (IPv4 /16, IPv6 /48) that
// sent at least MIN_RANGE uncached page or /api requests in that hour go into the account's "scrapers" IP list. The
// Cloudflare rule "Cloud and hosting networks" gives everything in that list a check page: people pass it once, scripts
// don't. No person makes 1,000 page requests an hour, and the site's real visitors make a few hundred a day in all, so a
// range that busy is a scraper. Ranges the watchdog added leave the list after EXPIRE_DAYS (ranges added by hand stay).
//
// It also watches the free plan's 1,000 KV writes a day (functions/api.js keeps the shared /api data in KV): scrapers used
// them all on Dec 6, and Cloudflare then refuses writes until midnight UTC.
//
// And it watches R2, whose free plan stores 10 GB (averaged over the month) and allows 1 million writes ("Class A"
// operations) a month: the game pages, the data and the image copies were 8.9 GB in December 2026. It reports both and
// alerts when the stored total goes over STORAGE_WARN or the month's writes over WRITES_WARN.
//
// It alerts when it adds ranges, or when since the last run (RUN_MIN minutes before) the last hour's function calls went
// over HOURLY_LIMIT, the day's went over DAILY_WARN, the day's KV writes went over KV_WARN, or R2 went over one of its lines: only when something changes,
// so a busy day isn't an email every 15 minutes. An alert fails the run (GitHub emails a failed run to whoever started it,
// and to the owner) and, with RESEND_API_KEY and WATCH_EMAIL set, sends an email too.
//
// Secrets: CF_WATCH_TOKEN, a Cloudflare API token with Account > Account Analytics: Read, Account > Account Filter Lists:
// Edit and Zone > Analytics: Read (gamedealtrack.com); R2_ACCOUNT_ID (the Cloudflare account, already set for the bucket).
// Optional: RESEND_API_KEY (already set for alerts) and WATCH_EMAIL (who gets the email). WATCH_DRY=1: only report.
const API = "https://api.cloudflare.com/client/v4";
const env = process.env;
const TOKEN = env.CF_WATCH_TOKEN, ACCOUNT = env.CF_ACCOUNT_ID, ZONE = env.CF_ZONE_ID || "95713dbb91f70483bd64c3fd9ab2782f";
const LIST_NAME = env.WATCH_LIST || "scrapers";
const HOURLY_LIMIT = Number(env.HOURLY_LIMIT || 8000);   // function calls in the last hour before looking for ranges (a normal hour: 500-2,000)
const DAILY_WARN = Number(env.DAILY_WARN || 70000);      // function calls today (UTC) that are worth an email on their own
const MIN_RANGE = Number(env.MIN_RANGE || 1000);         // uncached page or /api requests in an hour from one range
const EXPIRE_DAYS = Number(env.EXPIRE_DAYS || 7);
const KV_WARN = Number(env.KV_WARN || 700);              // KV writes today (UTC): the free plan blocks them after 1,000
const STORAGE_WARN = Number(env.STORAGE_WARN || 9.3e9);  // bytes stored in R2, all buckets (free: 10 GB)
const WRITES_WARN = Number(env.WRITES_WARN || 800000);   // R2 writes this month (free: 1,000,000)
const RUN_MIN = Number(env.RUN_MIN || 15);               // minutes between runs (trigger/plan.json)
const DRY = env.WATCH_DRY === "1";
const TAG = "watchdog";

async function cf(method, path, body) {
  const r = await fetch(API + path, { method, headers: { authorization: "Bearer " + TOKEN, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.success === false || (j.errors && j.errors.length && !j.data))
    throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(j && (j.errors || j)).slice(0, 400)}`);
  return j;
}
const gql = async (query, variables) => (await cf("POST", "/graphql", { query, variables })).data.viewer;

// the range an address belongs to: a.b.0.0/16, or the first 48 bits of an IPv6 address
function rangeOf(ip) {
  if (!ip.includes(":")) { const p = ip.split("."); return p.length === 4 ? `${p[0]}.${p[1]}.0.0/16` : null; }
  let [head, tail] = ip.split("::");
  const h = head ? head.split(":") : [], t = tail !== undefined && tail ? tail.split(":") : [];
  const full = tail === undefined ? h : h.concat(Array(8 - h.length - t.length).fill("0"), t);
  if (full.length !== 8) return null;
  return full.slice(0, 3).map(x => parseInt(x || "0", 16).toString(16)).join(":") + "::/48";
}

async function functionCalls(from, to) {
  const v = await gql(`query($a:String!,$t0:Time!,$t1:Time!){viewer{accounts(filter:{accountTag:$a}){
    x:pagesFunctionsInvocationsAdaptiveGroups(limit:100,filter:{datetime_geq:$t0,datetime_lt:$t1}){sum{requests}}}}}`,
    { a: ACCOUNT, t0: from.toISOString(), t1: to.toISOString() });
  return v.accounts[0].x.reduce((n, g) => n + g.sum.requests, 0);
}

async function kvWrites(from, to) {
  const v = await gql(`query($a:String!,$t0:Time!,$t1:Time!){viewer{accounts(filter:{accountTag:$a}){
    x:kvOperationsAdaptiveGroups(limit:100,filter:{datetime_geq:$t0,datetime_lt:$t1,actionType:"write"}){sum{requests}}}}}`,
    { a: ACCOUNT, t0: from.toISOString(), t1: to.toISOString() });
  return v.accounts[0].x.reduce((n, g) => n + g.sum.requests, 0);
}

// bytes stored in R2 at a time, all buckets: each bucket's last reading before it (they come every 10 to 30 minutes)
async function r2Stored(at) {
  const v = await gql(`query($a:String!,$t0:Time!,$t1:Time!){viewer{accounts(filter:{accountTag:$a}){
    x:r2StorageAdaptiveGroups(limit:1000,filter:{datetime_geq:$t0,datetime_leq:$t1},orderBy:[datetime_DESC]){max{payloadSize metadataSize} dimensions{bucketName datetime}}}}}`,
    { a: ACCOUNT, t0: new Date(at - 864e5).toISOString(), t1: at.toISOString() });
  const last = {};
  for (const g of v.accounts[0].x) if (!(g.dimensions.bucketName in last)) last[g.dimensions.bucketName] = g.max.payloadSize + g.max.metadataSize;
  return last;
}

// R2 writes (Class A operations) in the window, all buckets
const CLASS_A = ["ListBuckets", "PutBucket", "ListObjects", "PutObject", "CopyObject", "CompleteMultipartUpload", "CreateMultipartUpload",
  "UploadPart", "UploadPartCopy", "ListMultipartUploads", "ListParts", "PutBucketEncryption", "PutBucketCors", "PutBucketLifecycleConfiguration"];
async function r2Writes(from, to) {
  const v = await gql(`query($a:String!,$t0:Time!,$t1:Time!){viewer{accounts(filter:{accountTag:$a}){
    x:r2OperationsAdaptiveGroups(limit:1000,filter:{datetime_geq:$t0,datetime_lt:$t1}){sum{requests} dimensions{actionType}}}}}`,
    { a: ACCOUNT, t0: from.toISOString(), t1: to.toISOString() });
  return v.accounts[0].x.reduce((n, g) => n + (CLASS_A.includes(g.dimensions.actionType) ? g.sum.requests : 0), 0);
}

// requests that reached the site's functions in the window, by range: not verified bots, not answered from the cache,
// not blocked or challenged, pages and /api answers only (not scripts or pictures)
async function busyRanges(from, to) {
  const v = await gql(`query($z:String!,$t0:Time!,$t1:Time!){viewer{zones(filter:{zoneTag:$z}){
    x:httpRequestsAdaptiveGroups(limit:10000,filter:{datetime_geq:$t0,datetime_lt:$t1,requestSource:"eyeball",verifiedBotCategory:"",
      cacheStatus_in:["dynamic","miss","expired","bypass"],edgeResponseStatus_lt:400,edgeResponseContentTypeName_in:["html","json"]},
      orderBy:[count_DESC]){count dimensions{clientIP clientCountryName}}}}}`,
    { z: ZONE, t0: from.toISOString(), t1: to.toISOString() });
  const ranges = new Map();
  for (const g of v.zones[0].x) {
    const r = rangeOf(g.dimensions.clientIP);
    if (!r) continue;
    const e = ranges.get(r) || { range: r, requests: 0, ips: 0, countries: new Set() };
    e.requests += g.count; e.ips++; e.countries.add(g.dimensions.clientCountryName);
    ranges.set(r, e);
  }
  return [...ranges.values()].sort((a, b) => b.requests - a.requests);
}

async function listOf() {
  const lists = (await cf("GET", `/accounts/${ACCOUNT}/rules/lists`)).result;
  const list = lists.find(l => l.name === LIST_NAME);
  if (!list) throw new Error(`No "${LIST_NAME}" list in the Cloudflare account (Manage Account > Configurations > Lists)`);
  const items = [];
  let cursor = "";
  do {
    const j = await cf("GET", `/accounts/${ACCOUNT}/rules/lists/${list.id}/items?per_page=500${cursor ? "&cursor=" + cursor : ""}`);
    items.push(...j.result);
    cursor = j.result_info && j.result_info.cursors && j.result_info.cursors.after || "";
  } while (cursor);
  return { id: list.id, items };
}

async function email(subject, text) {
  if (!env.RESEND_API_KEY || !env.WATCH_EMAIL || DRY) return;
  const r = await fetch("https://api.resend.com/emails", { method: "POST",
    headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ from: env.WATCH_FROM || "GameDealTrack <alerts@gamedealtrack.com>", to: [env.WATCH_EMAIL], subject, text }) });
  if (!r.ok) console.log("Email not sent: " + r.status + " " + (await r.text()).slice(0, 200));
}

async function main() {
  if (!TOKEN || !ACCOUNT) { console.log("Secrets CF_WATCH_TOKEN and R2_ACCOUNT_ID are needed."); process.exit(1); }
  const now = new Date(), hourAgo = new Date(now - 3600e3), midnight = new Date(now.toISOString().slice(0, 10) + "T00:00:00Z");
  // the same numbers as of the last run, to alert only when one has just gone over its line
  const prev = new Date(now - RUN_MIN * 60e3), sameDay = prev > midnight;
  const [hour, hourBefore, today, todayBefore, kv, kvBefore] = await Promise.all([
    functionCalls(hourAgo, now), functionCalls(new Date(prev - 3600e3), prev),
    functionCalls(midnight, now), sameDay ? functionCalls(midnight, prev) : 0,
    kvWrites(midnight, now), sameDay ? kvWrites(midnight, prev) : 0]);
  const n = x => x.toLocaleString("en");
  const report = [`Function calls: ${n(hour)} in the last hour (limit for action ${n(HOURLY_LIMIT)}), ${n(today)} today (UTC) of about 100,000.`,
    `KV writes: ${n(kv)} today of 1,000 (warning at ${n(KV_WARN)}).`];
  const crossed = [];
  if (hour > HOURLY_LIMIT && hourBefore <= HOURLY_LIMIT) crossed.push(`the last hour went over ${n(HOURLY_LIMIT)} function calls`);
  if (today > DAILY_WARN && todayBefore <= DAILY_WARN) crossed.push(`today went over ${n(DAILY_WARN)} function calls`);
  if (kv > KV_WARN && kvBefore <= KV_WARN) crossed.push(`today went over ${n(KV_WARN)} KV writes: at 1,000, uncached /api answers can't be kept until midnight UTC`);

  // R2 (a failure here is reported, not fatal: the watchdog's main job is the function calls)
  try {
    const monthStart = new Date(now.toISOString().slice(0, 8) + "01T00:00:00Z"), sameMonth = prev > monthStart;
    const [stored, storedBefore, writes, writesBefore] = await Promise.all([r2Stored(now), r2Stored(prev),
      r2Writes(monthStart, now), sameMonth ? r2Writes(monthStart, prev) : 0]);
    const sum = o => Object.values(o).reduce((a, b) => a + b, 0), gb = x => (x / 1e9).toFixed(2) + " GB";
    const total = sum(stored), totalBefore = sum(storedBefore);
    report.push(`R2: ${gb(total)} stored of 10 GB (${Object.entries(stored).map(([b, x]) => b + " " + gb(x)).join(", ")}; warning at ${gb(STORAGE_WARN)}), ` +
      `${n(writes)} writes this month of 1,000,000 (warning at ${n(WRITES_WARN)}).`);
    if (total > STORAGE_WARN && totalBefore <= STORAGE_WARN) crossed.push(`R2 storage went over ${gb(STORAGE_WARN)}: past 10 GB it's billed ($0.015 per GB a month)`);
    if (writes > WRITES_WARN && writesBefore <= WRITES_WARN) crossed.push(`R2 writes this month went over ${n(WRITES_WARN)}: past 1,000,000 they're billed ($4.50 a million)`);
  } catch (e) { report.push("R2 usage not read: " + (e.message || e)); }
  if (crossed.length) report.push("Just now: " + crossed.join("; ") + ".");

  // ranges the watchdog added more than EXPIRE_DAYS ago leave the list
  const list = await listOf();
  const old = list.items.filter(i => String(i.comment || "").startsWith(TAG) && now - Date.parse(i.created_on) > EXPIRE_DAYS * 864e5);
  if (old.length) {
    report.push(`${DRY ? "Would remove" : "Removed"} after ${EXPIRE_DAYS} days: ${old.map(i => i.ip).join(", ")}`);
    if (!DRY) await cf("DELETE", `/accounts/${ACCOUNT}/rules/lists/${list.id}/items`, { items: old.map(i => ({ id: i.id })) });
  }

  let added = [];
  if (hour > HOURLY_LIMIT) {
    const listed = new Set(list.items.map(i => i.ip));
    const ranges = await busyRanges(hourAgo, now);
    report.push("Busiest ranges (uncached page and /api requests in the last hour):",
      ...ranges.slice(0, 10).map(r => `  ${r.range}: ${r.requests} requests from ${r.ips} addresses (${[...r.countries].join(", ")})${listed.has(r.range) ? " [already listed]" : ""}`));
    added = ranges.filter(r => r.requests >= MIN_RANGE && !listed.has(r.range));
    if (added.length) {
      const day = now.toISOString().slice(0, 16).replace("T", " ");
      report.push(`${DRY ? "Would add" : "Added"} to the "${LIST_NAME}" list (a check page from now on): ${added.map(r => r.range).join(", ")}`);
      if (!DRY) await cf("POST", `/accounts/${ACCOUNT}/rules/lists/${list.id}/items`,
        added.map(r => ({ ip: r.range, comment: `${TAG} ${day} UTC: ${r.requests} requests/hour from ${r.ips} addresses (${[...r.countries].join(",")})` })));
    } else report.push(`No range sent ${MIN_RANGE} or more: the traffic is spread out (look at it in Cloudflare's analytics).`);
  }

  const text = report.join("\n") + (DRY ? "\n[dry run: nothing changed]" : "");
  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) require("fs").appendFileSync(env.GITHUB_STEP_SUMMARY, "```\n" + text + "\n```\n");
  const alarm = added.length || crossed.length;
  // (a dry run, started by hand, only reports: it neither emails nor fails)
  if (alarm && !DRY) {
    await email(added.length ? `GameDealTrack: ${added.length} scraper range(s) put behind a check`
      : kv > KV_WARN && kvBefore <= KV_WARN ? "GameDealTrack: KV writes are running out"
      : crossed.some(c => c.startsWith("R2")) && !crossed.some(c => !c.startsWith("R2")) ? "GameDealTrack: R2 is near its free limits"
      : "GameDealTrack: server function use is high", text);
    // a failed run is GitHub's own email to the owner
    process.exitCode = 1;
  }
}

if (require.main === module) main().catch(e => { console.error(e.message || e); process.exit(1); });
module.exports = { rangeOf };
