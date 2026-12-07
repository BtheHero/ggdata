// Starts the store jobs (BtheHero/ggdata's Xbox, PlayStation and PlayStation sale ends workflows) on time.
// GitHub's own schedule started them 40 minutes to 2.5 hours late and sometimes not at all (a whole day of Xbox runs was
// lost on Dec 3, 2026), so new sales reached the site hours after the stores started them. Cloudflare's cron wakes this
// Worker every 5 minutes; it asks GitHub to run each workflow in plan.json due at that time (workflow_dispatch,
// with scheduled: true so the run also posts to social media like a scheduled one). GitHub then starts it within a minute.
// plan.json's repeat list: jobs started every N minutes all day (the traffic watchdog every 15, the social queue hourly).
// Secret: GITHUB_TOKEN, a fine-grained token with Actions: Read and write on BtheHero/ggdata only.
// A run this Worker fails to start is started by the hourly "Missed runs" workflow instead (tools/missed-runs.js).
import plan from "./plan.json";

const hhmm = t => new Date(t).toISOString().slice(11, 16);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function dispatch(env, run) {
  const url = `https://api.github.com/repos/${plan.repo}/actions/workflows/${run.workflow}/dispatches`;
  const inputs = { scheduled: "true" };
  Object.entries(run.inputs || {}).forEach(([k, v]) => { inputs[k] = String(v); });
  let last = "";
  // a few tries: GitHub's API now and then answers 5xx for a moment
  for (const wait of [0, 15000, 45000]) {
    if (wait) await sleep(wait);
    const r = await fetch(url, {
      method: "POST",
      headers: { authorization: "Bearer " + env.GITHUB_TOKEN, accept: "application/vnd.github+json",
                 "x-github-api-version": "2022-11-28", "user-agent": "ggdata-trigger", "content-type": "application/json" },
      body: JSON.stringify({ ref: plan.ref, inputs }),
    });
    if (r.ok) { console.log(`started ${run.workflow} ${JSON.stringify(inputs)} (${run.at || "every " + run.every + " min" + (run.offset ? " at +" + run.offset : "")} UTC: ${run.why})`); return; }
    last = r.status + " " + (await r.text()).slice(0, 300);
    if (r.status < 500 && r.status !== 429) break;   // a wrong token or input won't fix itself
  }
  throw new Error(`could not start ${run.workflow}: ${last}`);
}

export default {
  async scheduled(event, env, ctx) {
    const now = hhmm(event.scheduledTime), min = new Date(event.scheduledTime).getUTCHours() * 60 + new Date(event.scheduledTime).getUTCMinutes();
    const due = plan.runs.filter(r => r.at === now).concat((plan.repeat || []).filter(r => (min - (r.offset || 0)) % r.every === 0));
    if (!due.length) return;
    if (!env.GITHUB_TOKEN) throw new Error("the GITHUB_TOKEN secret is not set");
    const res = await Promise.allSettled(due.map(r => dispatch(env, r)));
    const failed = res.filter(r => r.status === "rejected").map(r => r.reason.message);
    if (failed.length) throw new Error(failed.join("; "));   // marks the invocation as failed in the Worker's logs
  },
};
