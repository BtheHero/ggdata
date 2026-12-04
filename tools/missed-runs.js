// Starts a store job the Cloudflare Worker (trigger/worker.js) didn't: for each workflow in trigger/plan.json, its latest
// planned time at least GRACE minutes ago; if no run of that workflow was created since, it is started now (by GitHub's
// own hourly schedule, ".github/workflows/missed-runs.yml"). So a lost token or a Cloudflare outage only makes the runs
// late, as they were on GitHub's schedule, never missing.
// Env: GITHUB_TOKEN (the workflow's own, with actions: write), GITHUB_REPOSITORY.
const plan = require("../trigger/plan.json");
const GRACE = 20, DAY = 864e5;
const repo = process.env.GITHUB_REPOSITORY || plan.repo, api = (process.env.GITHUB_API_URL || "https://api.github.com") + "/repos/" + repo;
const gh = async (p, opt = {}) => {
  const r = await fetch(api + p, Object.assign({ headers: { authorization: "Bearer " + process.env.GITHUB_TOKEN,
    accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json" } }, opt));
  if (!r.ok) throw new Error(p + ": " + r.status + " " + (await r.text()).slice(0, 300));
  return r.status === 204 ? null : r.json();
};
// the last time this planned run was due, at or before t
const lastDue = (at, t) => { const [h, m] = at.split(":").map(Number), d = new Date(t);
  let s = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m); return s <= t ? s : s - DAY; };

(async () => {
  const cutoff = Date.now() - GRACE * 60000;
  let failed = false;
  for (const wf of [...new Set(plan.runs.map(r => r.workflow))]) {
    const run = plan.runs.filter(r => r.workflow === wf).map(r => Object.assign({ due: lastDue(r.at, cutoff) }, r)).sort((a, b) => b.due - a.due)[0];
    const since = new Date(run.due - 2 * 60000).toISOString();
    try {
      const got = await gh(`/actions/workflows/${wf}/runs?per_page=1&created=${encodeURIComponent(">=" + since)}`);
      if (got.total_count) { console.log(`${wf}: the ${run.at} run was started (${got.workflow_runs[0].created_at})`); continue; }
      const inputs = { scheduled: "true" };
      Object.entries(run.inputs || {}).forEach(([k, v]) => { inputs[k] = String(v); });
      await gh(`/actions/workflows/${wf}/dispatches`, { method: "POST", body: JSON.stringify({ ref: plan.ref, inputs }) });
      console.log(`${wf}: the ${run.at} run was MISSED; started it now`);
    } catch (e) { console.log(`${wf} failed: ${e.message}`); failed = true; }
  }
  if (failed) process.exitCode = 1;
})();
