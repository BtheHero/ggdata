# ggdata

Scheduled jobs that collect game store data (prices, sales, add-ons) and publish it as JSON files.

- `gs/`: the jobs, written for Google Apps Script and run here unchanged
- `runtime/appsscript.js`: stand-ins for the Apps Script services (web requests, files, settings)
- `jobs/media.js`: screenshots, trailers, key art and genres of every game (links only)
- `jobs/descriptions.js`: every game's store description in the site's other languages (`desc/<xbox|ps>-<lang>-<n>.json`), from each
  store in that language. `node run.js desc`, in the Media workflow
- `jobs/translate.js` and `tools/argos.py`: machine translation of the descriptions no store has in a language, free: Argos
  Translate (open source, run in the Translate workflow) for es pt fr de it pl tr ru, Cloudflare Workers AI (Gemma, within the
  free daily allowance; secret `CF_AI_TOKEN`, a token with Workers AI: Read) for ja ko zh. Saved as `[text, 1]`; a store's own
  text replaces it. The Translate workflow, after each Media run
- `jobs/dealcounts.js`: how many game deals the site's deals page lists in each region (`<xbox|ps>_dealcounts.json`), counted
  as that page counts them and with when they end, so the home pages show the same number without loading the deals list.
  Written after every job that changes a store's deals or its regions' prices
- `jobs/deal-worth.js`: which deals are worth a social post (SOCIAL.md)
- `jobs/lists.js`: the site's list pages (best games of the year, kept for every year; upcoming and recent releases; publishers; free games; top Metacritic; most wanted; PS Plus new and announced) and the home page's publisher rows
- `run.js`: runs one job (`node run.js xbox`, `node run.js media`). The Xbox job also looks up, in each region's own store,
  the prices its browse list leaves out (`xbox_gaps_<code>.json`, merged into the region's price file, with `na`: games not
  sold there) and keeps each region's price history (`rhist/<xbox|ps>-<code>.json`) for the game pages
- `xbox_announced.json` (`gs/xbox.gs` saveAnnounced_): games announced in the Xbox store that can't be bought or pre-ordered yet
  (no price: only wishlisted), for the site's search. Kept out of `xbox_catalog.json`, which the other jobs read as games for sale.
  Games the store stopped selling look the same; they're left out by their store ratings (mostly old ones)
- `jobs/ps-editions.js`: PlayStation regional prices, edition by edition. Every game page and deal gets the price of the
  same edition in each region's store (a PS4 game never gets its PS5 remaster's price), or is listed as not sold there
  (`na`); never the US price converted. Each region's editions are kept in `psed/<code>.json`, looked up a part at a time
  by the daily run and by `node run.js psregions` (`ps-regions.yml`, twice a day). The regions' deal lists are read once a
  day; `node run.js psends` (`ps-ends.yml`, after the stores' sales end: 08:05, 15:05 and 00:05 UTC) reads again only the
  regions whose sale has ended since, so their ended sales leave the site then
- `jobs/members.js` (Xbox) and `gs/ps.gs` `psMemberDeals_` (PlayStation): member deals, discounts only Game Pass / PS Plus
  members get on games to buy and keep (`<xbox|ps>_members.json`, and each region's own members' prices as `mem` in its price
  file). Not the standing Game Pass discount (20% off a Game Pass game's other editions, 10% off its add-ons) nor other
  subscriptions' offers (EA Play, Ubisoft+, GTA+). Xbox: every game's product data in the US, then the deals' in each region
- Game pages are kept after their sale ends (`gs/gamepages.gs` keepPages_): every page not in the full game list is remembered
  in `<plat>_kept.json` and made again at the store's own price, checked every 21 days; once the store stops selling it,
  its address goes to its game's page, or answers "gone" (410)
- `gs/addons.gs`: Xbox add-ons, and what each edition includes (`xbox_bundles.json`); every add-on gets a game page
- `jobs/images.js`: the site's own copies of the game art (covers and square art 200 and 400 px wide, key art 960 px, as WebP),
  so pages don't wait on the stores' image servers (PlayStation's sends phones pictures several times too big). Only art not
  copied yet is fetched, `IMG_MAX` pictures a run (12000); `data/img_<plat>.json` lists what's done. `images.yml`, after each
  Xbox, PlayStation and Media run. The copies are in the `ggimg` bucket (the repository variable `IMG_BUCKET` can name another),
  public at `img.gamedealtrack.com` (the site's `IMG_HOST`); the R2 keys must be able to write to it
- `jobs/social-card.js`: the deal posts' pictures (the game's art with the store's logo, in each network's shape), served by the site at /social-img/
- `jobs/franchise.js`: the week's franchise sale on each store (a series with 3+ games on sale), `jobs/franchise-card.js` draws its pictures (`social-franchise.yml`, Wednesdays); `jobs/series.js`: a title's series, shared with `jobs/social.js`
- `jobs/social.js`: posts big deals and deals on games in the store charts or the news (3 a day on each store) and the week's franchise sale (Wednesdays) to Bluesky, Facebook, Instagram, Pinterest and X, one at a time through the day (`social-queue.yml`, hourly); setup in `SOCIAL.md`
- `tools/report.js`: a report on the automatic jobs (`node tools/report.js report/`): every run of the last 7 days, its
  result and failed steps, what its log says it did, the files it uploaded, and each social post network by network.
  `report.yml` publishes it every 6 hours to Cloudflare Pages (`report-site/`, project `ggdata-report`), behind a password.
  Secrets: `CLOUDFLARE_API_TOKEN` (Account → Cloudflare Pages → Edit), `CLOUDFLARE_ACCOUNT_ID`, `REPORT_PASSWORD`
- `tools/traffic.js`: the site's traffic for the report, from Cloudflare (`node tools/traffic.js report/`): all requests, data
  served and cache share per day from the zone, and visits and page views by real people (Web Analytics, bots left out),
  with top pages, referrers, countries and devices, over the last 30 days. Secrets: `CLOUDFLARE_ANALYTICS_TOKEN` (Account
  Analytics → Read; Zone → Analytics → Read and Zone → Zone → Read for gamedealtrack.com), `CLOUDFLARE_ANALYTICS_ACCOUNT_ID`
  (the account the site is on); optional `CLOUDFLARE_ZONE_ID`. Web Analytics must be on for the site.
- `jobs/news-games.js`: the well-known games a headline can name, with their US price (`data/<xbox|ps>_newsgames.json`), after each store run:
  the site's news page shows a story's game while it's on sale.
- `jobs/bsky-replies.js`: Bluesky posts worth answering by hand (is it worth it, what to buy), with the game's sale price: the "To answer" tab of the
  site's `/stats`. Once a day (`bsky-replies.yml`), kept in R2 at `private/bsky-replies.json`. It only reads Bluesky.
- `.github/workflows/prerender.yml` (Game pages): after each Xbox, PlayStation and Media run, makes every game page in every language
  with the site's own code (gtracker `tools/prerender.mjs`) and uploads them to the bucket's `pages/` folder (`tools/upload-pages.js`),
  where the site serves them from. Secret: `SITE_REPO_TOKEN` (fine-grained token, read access to the gtracker repository's contents)
- `jobs/indexnow.mjs`: tells Bing and the other IndexNow search engines which English game pages changed price, after each Game
  pages run: only the pages the sitemaps offer, at most 500 a day (repository variable `INDEXNOW_DAILY`; 0 stops it), the best
  known games first. The key is the site's (`<key>.txt` in gtracker); what was sent is in R2 at `private/indexnow.json`
- `tools/site-files.js`: smaller copies of each region's price file for the site, made by `tools/upload.js push` whenever a
  price file changes (only the copies that differ from the bucket's are uploaded; the jobs never download them):
  `site/<plat>_prices_<code>.json` (without `ed`, `was`, `xwas`, `gap`, which only these jobs read) for the list pages, and
  `rp/<plat>-<code>/<n>.json`, the region's prices split into 64 groups by the site's `shardOf` of each key, so a game page reads
  ~15 KB instead of the whole file; and `site/<plat>_top_<code>.json`, the deals page's first screen in that region (its first 120 deals, with
  their prices), so the page shows it while the whole lists load. Made again when the region's prices or the store's deals change
- `seed.js`: copies files the jobs build on from the site's data service
- `.github/workflows/`: the schedules
- `trigger/`: the Cloudflare Worker `ggdata-trigger` that starts the Xbox, PlayStation and PlayStation sale ends workflows on
  time, at the times in `trigger/plan.json` (set by when the stores start and end their sales). GitHub's own schedule started
  them 40 minutes to 2.5 hours late and sometimes not at all. It also starts the traffic watchdog (`traffic-watch.yml`,
  `jobs/traffic-watch.js`) every 15 minutes and the social queue (`social-queue.yml`) every hour (plan.json's `repeat` list). Deploy with `npx wrangler deploy` in `trigger/`; its secret
  `GITHUB_TOKEN` is a fine-grained token with Actions: Read and write on this repository (`npx wrangler secret put GITHUB_TOKEN`).
  The hourly Missed runs workflow (`tools/missed-runs.js`) starts any planned run the Worker didn't, late but not lost

Files are kept in a Cloudflare R2 bucket. Repository secrets: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `SOURCE_API`.
