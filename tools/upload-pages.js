// Uploads the game pages made by the site's tools/prerender.mjs (the prerender workflow) to the bucket's pages/ folder,
// where the site reads them (gtracker lib/prerendered.js).
//
//   node tools/upload-pages.js <out dir> <run id>
//
// Shard by shard: its pack goes up, then its index, so an index never points at a pack that isn't there yet, then the
// shard's older packs are deleted. (Keeping the previous one doubled the bucket: 7.6 GB of its 8.6. Uploading every pack
// before deleting any still held both sets, 3.8 GB more, for the length of the upload, several times a day: R2's free plan
// stores 10 GB, averaged over the month. One shard at a time, the extra is one shard's pack, about 30 MB.) The site may
// still hold an index from before for a while; when its pack is gone, it reads the index again (gtracker lib/prerendered.js).
// Needs R2 (endpoint) and the AWS_* keys in the environment, like the aws commands in the workflows.
const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");
const [outDir, run] = process.argv.slice(2);
if (!outDir || !run) { console.log("usage: node tools/upload-pages.js <out dir> <run id>"); process.exit(1); }
// (aws s3 ls refuses --only-show-errors)
const aws = (args, opts) => execFileSync("aws", args.concat(["--endpoint-url", process.env.R2], args[1] === "ls" ? [] : ["--only-show-errors"]), opts || { stdio: "inherit" });
const SRC = path.join(path.resolve(outDir), "pages"), BUCKET = "s3://ggdata/pages";

// R2 now and then loses a part of a large upload (InvalidPart) and the upload gives up: try a few times before failing the run.
const retry = (args, tries) => {
  for (let i = 1; ; i++) {
    try { return aws(args); } catch (e) {
      if (i >= tries) throw e;
      console.log("Upload failed, trying again in " + 30 * i + " s");
      execFileSync("sleep", [String(30 * i)]);
    }
  }
};
// the packs in the bucket now, by shard ("ps/12"): [[run, key], ...]
const old = {};
let listing = "";
try { listing = aws(["s3", "ls", BUCKET + "/", "--recursive"], { encoding: "utf8" }); } catch (e) { /* (none yet: ls fails on an empty folder) */ }
listing.split("\n").map(l => l.trim().split(/\s+/).pop()).filter(Boolean)
  .forEach(k => { const m = /^pages\/(\w+)\/(\d+)\/(\d+)\.bin$/.exec(k); if (m) (old[m[1] + "/" + m[2]] = old[m[1] + "/" + m[2]] || []).push([m[3], k]); });

let shards = 0, removed = 0;
for (const plat of fs.readdirSync(SRC)) {
  for (const f of fs.readdirSync(path.join(SRC, plat)).filter(f => /^\d+\.json$/.test(f))) {
    const n = f.replace(".json", ""), pack = path.join(SRC, plat, n, run + ".bin");
    if (!fs.existsSync(pack)) continue;
    retry(["s3", "cp", pack, `${BUCKET}/${plat}/${n}/${run}.bin`, "--content-type", "application/octet-stream"], 3);
    retry(["s3", "cp", path.join(SRC, plat, f), `${BUCKET}/${plat}/${f}`, "--content-type", "application/json"], 3);
    for (const [r, k] of old[plat + "/" + n] || []) if (r !== run) { aws(["s3", "rm", "s3://ggdata/" + k]); removed++; }
    shards++;
  }
}
console.log(`Uploaded the pages of run ${run} (${shards} shards) and removed ${removed} older packs`);
