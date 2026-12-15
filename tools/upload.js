// Uploads only what a job changed, so jobs can run at the same time without one putting back another's old copies.
//
//   node tools/upload.js snapshot   right after downloading: notes every file's checksum (data/.snapshot.json)
//   node tools/upload.js push       at the end: uploads the files that are new or changed since the snapshot, and
//                                   merges _props.json (which file is which) with the bucket's current copy:
//                                   the keys this job added or changed win, everyone else's stay.
//                                   A region's price file or a store's deals that changed also get their smaller copies for the site made again
//                                   (tools/site-files.js); only those that came out different are uploaded.
//                                   The Android app gets its own smaller copies of those (app/, tools/site-files.js).
// Needs R2 (endpoint) and the AWS_* keys in the environment, like the aws commands in the workflows.
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { execFileSync } = require("child_process");
const DATA = path.resolve(process.env.DATA_DIR || "data"), SNAP = path.join(DATA, ".snapshot.json"), BUCKET = "s3://ggdata/data";
const aws = args => execFileSync("aws", args.concat(["--endpoint-url", process.env.R2, "--only-show-errors"]), { stdio: "inherit" });

function files(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, base, out);
    else if (e.isFile() && !e.name.startsWith(".")) out.push(path.relative(base, p));
  });
  return out;
}
const md5 = f => crypto.createHash("md5").update(fs.readFileSync(path.join(DATA, f))).digest("hex");
const siteFiles = require("./site-files");
// The md5 of each file the bucket has under these folders ({path in data/: md5}: the ETag of a file uploaded in one part,
// as aws s3 sync uploads files under 8 MB)
function remoteSums(prefixes) {
  const sums = {};
  prefixes.forEach(p => {
    let list = [];
    try {
      const out = execFileSync("aws", ["s3api", "list-objects-v2", "--bucket", "ggdata", "--prefix", "data/" + p, "--query", "Contents[].[Key,ETag]",
        "--output", "json", "--endpoint-url", process.env.R2], { encoding: "utf8", maxBuffer: 64 << 20 });
      list = JSON.parse(out || "null") || [];
    } catch (e) { console.log("Couldn't list " + p + " in the bucket: its files are all uploaded"); }
    list.forEach(([k, etag]) => { sums[k.replace(/^data\//, "")] = String(etag || "").replace(/"/g, ""); });
  });
  return sums;
}
// The site's /api passes the data files through as they are (reading and cleaning them cost more CPU than a request
// gets), so the Xbox store's "no date" year (9998-12-31) is taken out here instead: none, as the site's pages expect
const noEnds = f => {
  if (!f.endsWith(".json")) return;
  const s = fs.readFileSync(f, "utf8");
  if (s.includes('"9998-12-')) fs.writeFileSync(f, s.replace(/"9998-12-\d\d[^"]*"/g, "null"));
};
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return d; } };

if (process.argv[2] === "snapshot") {
  const sums = {};
  files(DATA).forEach(f => { sums[f] = md5(f); });
  fs.writeFileSync(SNAP, JSON.stringify({ sums, props: readJson(path.join(DATA, "_props.json"), {}) }));
  console.log("Snapshot: " + Object.keys(sums).length + " files");
} else if (process.argv[2] === "push") {
  const snap = readJson(SNAP, { sums: {}, props: {} });
  const changed = files(DATA).filter(f => f !== "_props.json" && snap.sums[f] !== md5(f));
  // the changed files, staged with their paths, then one sync
  const stage = path.join(path.dirname(DATA), ".upload");
  fs.rmSync(stage, { recursive: true, force: true });
  changed.forEach(f => { const to = path.join(stage, f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(DATA, f), to); noEnds(to); });
  // the site's copies of the region price files that changed, or of every region of a store whose deals changed (staged only:
  // they aren't kept in data/, and the jobs don't download them): those that differ from the bucket's. A price file the bucket
  // has no newest copy of yet (markerOf), or no copy for the app (appSaleOf), gets them too, changed or not.
  const all = files(DATA), prices = all.filter(f => siteFiles.isPriceFile(f)), remote = prices.length || all.some(f => siteFiles.appSalesOf(f)) ? remoteSums(["site/", "rp/", "app/"]) : {};
  const todo = [...new Set(all.filter(f => siteFiles.isSource(f) && changed.includes(f)).flatMap(f => siteFiles.priceFilesOf(f, prices))
    .concat(prices.filter(f => (!remote[siteFiles.markerOf(f)] || !remote[siteFiles.appSaleOf(f)]) && all.includes(siteFiles.salesOf(f)))))];   // (a job without the deals file can't make them)
  const read = f => { try { return fs.readFileSync(path.join(DATA, f), "utf8"); } catch (e) { return null; } };
  let derived = 0;
  todo.forEach(f => {
    const out = siteFiles.derive(f, fs.readFileSync(path.join(DATA, f), "utf8"), read);
    Object.keys(out).forEach(k => {
      if (remote[k] === crypto.createHash("md5").update(out[k]).digest("hex")) return;
      const to = path.join(stage, k);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, out[k]);
      derived++;
    });
  });
  if (todo.length) console.log("Site copies of " + todo.length + " price files: " + derived + " changed");
  // the app's copy of a store's deals that changed, or that the bucket doesn't have yet
  all.filter(f => siteFiles.appSalesOf(f) && (changed.includes(f) || !remote[siteFiles.appSalesOf(f)])).forEach(f => {
    const out = siteFiles.appSales(f, fs.readFileSync(path.join(DATA, f), "utf8"), read);
    Object.keys(out).forEach(k => {
      if (remote[k] === crypto.createHash("md5").update(out[k]).digest("hex")) return;
      const to = path.join(stage, k);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, out[k]);
      derived++;
    });
  });
  if (changed.length || derived) aws(["s3", "sync", stage, BUCKET, "--content-type", "application/json"]);
  console.log("Uploaded " + changed.length + " changed files" + (changed.length ? ": " + changed.slice(0, 12).join(", ") + (changed.length > 12 ? "…" : "") : ""));
  // for the report (tools/report.js): the changes by folder, and the files that are new
  const byFolder = {}, added = changed.filter(f => !snap.sums[f]);
  changed.forEach(f => { const d = f.includes("/") ? f.split("/")[0] + "/" : "(top)", b = byFolder[d] || (byFolder[d] = { new: 0, updated: 0 }); b[snap.sums[f] ? "updated" : "new"]++; });
  if (changed.length) console.log("Changes: " + JSON.stringify({ byFolder, new: added.slice(0, 40) }));
  // _props.json: the bucket's current copy, with this job's new or changed keys on top
  const mine = readJson(path.join(DATA, "_props.json"), {}), was = snap.props || {};
  const keys = Object.keys(mine).filter(k => was[k] !== mine[k]);
  if (keys.length) {
    const tmp = path.join(path.dirname(DATA), ".props-remote.json");
    try { aws(["s3", "cp", BUCKET + "/_props.json", tmp]); } catch (e) { fs.writeFileSync(tmp, "{}"); }
    const merged = Object.assign(readJson(tmp, {}), ...keys.map(k => ({ [k]: mine[k] })));
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 1));
    aws(["s3", "cp", tmp, BUCKET + "/_props.json", "--content-type", "application/json"]);
    console.log("Settings: " + keys.length + " keys updated (" + keys.slice(0, 8).join(", ") + (keys.length > 8 ? "…" : "") + ")");
  }
} else {
  console.log("usage: node tools/upload.js snapshot|push");
  process.exit(1);
}
